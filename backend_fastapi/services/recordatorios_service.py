# backend_fastapi/services/recordatorios_service.py
import logging
from datetime import timedelta, time
from uuid import UUID
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from models import Cita, Paciente, Usuario, MetaWhatsappCuenta
from services.meta_whatsapp_service import (
    enviar_plantilla_meta,
    descifrar_token_meta,
    es_bsuid_meta,
)
from services.bot_engine_service import (
    verificar_suscripcion_activa_bot,
    registrar_historial_db,
)
from utils.fechas import hoy_local, ahora_naive

logger = logging.getLogger("recordatorios_service")

NOMBRE_PLANTILLA_RECORDATORIO = "recordatorio_cita_dental"
IDIOMA_PLANTILLA_RECORDATORIO = "es_CO"
ETIQUETA_HISTORIAL_RECORDATORIO = "[Recordatorio Automático]"

MESES_ES = {
    1: "enero",
    2: "febrero",
    3: "marzo",
    4: "abril",
    5: "mayo",
    6: "junio",
    7: "julio",
    8: "agosto",
    9: "septiembre",
    10: "octubre",
    11: "noviembre",
    12: "diciembre",
}


def normalizar_telefono_meta(telefono_raw: str | None) -> str | None:
    """Normaliza teléfonos para Meta Cloud API (antepone 57 a celulares colombianos de 10 dígitos)."""
    raw = str(telefono_raw or "").strip()
    if not raw:
        return None

    if es_bsuid_meta(raw):
        return raw

    digitos = "".join(filter(str.isdigit, raw))
    if len(digitos) < 10:
        return None

    if raw.startswith("+"):
        return digitos

    if len(digitos) == 10 and digitos.startswith("3"):
        return f"57{digitos}"

    return digitos


def formatear_fecha_recordatorio(fecha_cita) -> str:
    """Formatea la fecha para encajar en 'programada para el {{3}}'."""
    mes_nombre = MESES_ES.get(fecha_cita.month, "")
    return f"día de mañana {fecha_cita.day} de {mes_nombre}".strip()


def formatear_hora_12h(hora_cita: time) -> str:
    """Formatea la hora en formato legible 12h (ej: '3:00 pm')."""
    hora_24 = hora_cita.hour
    minuto = hora_cita.minute
    sufijo = "am" if hora_24 < 12 else "pm"
    hora_12 = hora_24 % 12
    if hora_12 == 0:
        hora_12 = 12
    return f"{hora_12}:{minuto:02d} {sufijo}"


def construir_nombre_paciente(cita: Cita, paciente: Paciente | None) -> str:
    """Obtiene el nombre limpio del paciente en Title Case para la variable {{1}}."""
    if paciente:
        raw = f"{paciente.nombres or ''} {paciente.apellidos or ''}".strip()
    else:
        raw = str(cita.nombre_provisional or "").strip()

    limpio = " ".join(raw.split())
    if not limpio:
        return "Paciente"
    return " ".join(p.capitalize() for p in limpio.split(" "))


def construir_nombre_consultorio(doctor: Usuario) -> str:
    """Obtiene el nombre del consultorio o un respaldo limpio para la variable {{2}}."""
    consultorio = " ".join(str(doctor.nombre_consultorio or "").split())
    if consultorio:
        return consultorio

    nombre_doc = " ".join(f"{doctor.nombres or ''} {doctor.apellidos or ''}".split()).strip()
    if nombre_doc:
        return f"Consultorio Dr(a). {nombre_doc}"

    return "nuestro consultorio"


async def ejecutar_recordatorios_citas_manana(
    db: AsyncSession,
    solo_cita_id: UUID | None = None
) -> dict:
    """
    Envía recordatorios automáticos por Meta Cloud API (plantilla UTILITY)
    para todas las citas pendientes programadas para mañana (hora Colombia).
    """
    fecha_objetivo = hoy_local("America/Bogota") + timedelta(days=1)

    query = (
        select(Cita, Usuario, MetaWhatsappCuenta, Paciente)
        .join(Usuario, Cita.odontologo_id == Usuario.id)
        .join(MetaWhatsappCuenta, MetaWhatsappCuenta.odontologo_id == Usuario.id)
        .outerjoin(Paciente, Cita.paciente_id == Paciente.id)
        .where(
            Cita.fecha == fecha_objetivo,
            Cita.is_deleted.is_(False),
            Cita.estado == "pendiente",
            Cita.recordatorio_enviado.is_(False),
            MetaWhatsappCuenta.activo.is_(True),
        )
        .order_by(Cita.odontologo_id, Cita.hora)
    )

    if solo_cita_id is not None:
        query = query.where(Cita.id == solo_cita_id)

    result = await db.execute(query)
    filas = result.all()

    resumen = {
        "fecha_objetivo": fecha_objetivo.strftime("%Y-%m-%d"),
        "evaluadas": len(filas),
        "enviados": 0,
        "omitidos_sin_suscripcion": 0,
        "omitidos_telefono_invalido": 0,
        "omitidos_token_invalido": 0,
        "fallidos_meta": 0,
    }

    cache_suscripcion: dict[str, bool] = {}
    cache_tokens: dict[str, str] = {}

    for cita, doctor, cuenta_meta, paciente in filas:
        doctor_id_str = str(doctor.id)

        if paciente and paciente.is_deleted:
            continue

        if doctor_id_str not in cache_suscripcion:
            cache_suscripcion[doctor_id_str] = await verificar_suscripcion_activa_bot(doctor_id_str)

        if not cache_suscripcion[doctor_id_str]:
            resumen["omitidos_sin_suscripcion"] += 1
            continue

        if doctor_id_str not in cache_tokens:
            cache_tokens[doctor_id_str] = descifrar_token_meta(cuenta_meta.access_token)

        access_token = cache_tokens[doctor_id_str]
        if not access_token:
            resumen["omitidos_token_invalido"] += 1
            continue

        telefono_raw = paciente.telefono if paciente else cita.telefono_provisional
        destinatario = normalizar_telefono_meta(telefono_raw)
        if not destinatario:
            resumen["omitidos_telefono_invalido"] += 1
            continue

        nombre_paciente = construir_nombre_paciente(cita, paciente)
        nombre_consultorio = construir_nombre_consultorio(doctor)
        fecha_texto = formatear_fecha_recordatorio(cita.fecha)
        hora_texto = formatear_hora_12h(cita.hora)

        parametros = [nombre_paciente, nombre_consultorio, fecha_texto, hora_texto]

        try:
            resultado_meta = await enviar_plantilla_meta(
                phone_number_id=cuenta_meta.phone_number_id,
                access_token=access_token,
                destinatario=destinatario,
                nombre_plantilla=NOMBRE_PLANTILLA_RECORDATORIO,
                idioma=IDIOMA_PLANTILLA_RECORDATORIO,
                parametros_body=parametros,
                retornar_detalle=True,
            )

            if not resultado_meta.get("success"):
                resumen["fallidos_meta"] += 1
                logger.warning(
                    f"⚠️ [Recordatorios] Falló envío para cita {cita.id} ({destinatario}): {resultado_meta.get('error')}"
                )
                continue

            cita.recordatorio_enviado = True
            cita.recordatorio_enviado_at = ahora_naive("America/Bogota")
            await db.commit()
            resumen["enviados"] += 1

            texto_renderizado = (
                f"Hola {nombre_paciente}, te recordamos tu cita en {nombre_consultorio} "
                f"programada para el {fecha_texto} a las {hora_texto}. "
                f"Si deseas confirmar o reprogramar tu asistencia, por favor respóndenos por este medio."
            )
            instance_name = f"doctor_{doctor_id_str.replace('-', '_')}"
            await registrar_historial_db(
                numero=destinatario,
                mensaje=ETIQUETA_HISTORIAL_RECORDATORIO,
                respuesta=texto_renderizado,
                instance=instance_name,
            )
        except Exception as e:
            await db.rollback()
            resumen["fallidos_meta"] += 1
            logger.exception(f"❌ [Recordatorios] Error procesando cita {cita.id}: {e}")

    print(f"📅 [Recordatorios Cron] Resumen: {resumen}", flush=True)
    return resumen