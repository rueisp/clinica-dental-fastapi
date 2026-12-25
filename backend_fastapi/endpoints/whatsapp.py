# backend_fastapi/endpoints/whatsapp.py
import hmac
import time
import logging
from database import get_db
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from dependencies.limites import verificar_permiso
from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request
from fastapi.responses import PlainTextResponse
from pydantic import BaseModel, Field
from services.meta_whatsapp_service import (
    verificar_firma_meta,
    extraer_eventos_mensaje_meta,
    extraer_ecos_coexistencia_meta,
    enviar_mensaje_meta,
    enviar_plantilla_meta,
    listar_plantillas_aprobadas_meta,
    completar_onboarding_meta,
    cifrar_token_meta,
    descifrar_token_meta,
    es_bsuid_meta,
    MENSAJES_ENVIADOS_POR_BOT,
)
from typing import Optional
from dependencies.auth import get_current_user
from models import Usuario, MetaWhatsappCuenta
from services.bot_engine_service import (
    verificar_silencio_humano,
    registrar_historial_db,
    obtener_respuesta_faq_db,
    consultar_gemini_ia,
    poblar_plantilla_bot_doctor,
    verificar_suscripcion_activa_bot,
    consultar_ventana_24h_paciente
)
from services.recordatorios_service import ejecutar_recordatorios_citas_manana

logger = logging.getLogger("whatsapp")

router = APIRouter()

from config import Config

# 🌐 Configuración oficial centralizada desde Config
VENTANA_SILENCIO_HORAS = Config.VENTANA_SILENCIO_HORAS

# 🛡️ MEMORIAS VOLÁTILES CON TTL (Deduplicación de webhooks Meta)
MENSAJES_PROCESADOS: dict[str, float] = {}

class EnviarMensajeRequest(BaseModel):
    numero: str = Field(..., min_length=7, max_length=150)
    texto: str = Field(..., min_length=1, max_length=4096)
    imagen: Optional[str] = None

class NotaInternaRequest(BaseModel):
    numero: str = Field(..., min_length=5, max_length=150)
    texto: str = Field(..., min_length=1, max_length=4096)    

class MetaConectarRequest(BaseModel):
    code: str = Field(..., min_length=5)
    waba_id: Optional[str] = Field(None, max_length=64)
    phone_number_id: Optional[str] = Field(None, max_length=64)
    redirect_uri: Optional[str] = None
    es_coexistencia: bool = False

class EnviarPlantillaMetaRequest(BaseModel):
    numero: str = Field(..., min_length=5, max_length=150)
    nombre_plantilla: str = Field(..., min_length=1, max_length=128)
    idioma: str = Field("es", min_length=2, max_length=20)
    parametros_body: list[str] = Field(default_factory=list)
    texto_renderizado: Optional[str] = Field(None, max_length=4096)    

def obtener_nombre_instancia(usuario: Usuario) -> str:
    return f"doctor_{str(usuario.id).replace('-', '_')}"

@router.post("/enviar-mensaje")
async def enviar_mensaje_manual(
    datos: EnviarMensajeRequest,
    current_user: Usuario = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    """Despacho manual del Doctor desde Next.js vía Meta Cloud API y registro de intervención humana"""
    await verificar_permiso("can_use_bot", current_user, db)
    instance_name = obtener_nombre_instancia(current_user)
    numero_destino = datos.numero.strip()

    res_meta = await db.execute(
        select(MetaWhatsappCuenta).where(
            MetaWhatsappCuenta.odontologo_id == current_user.id,
            MetaWhatsappCuenta.activo.is_(True)
        )
    )
    cuenta_meta = res_meta.scalar_one_or_none()
    if not cuenta_meta:
        raise HTTPException(
            status_code=400,
            detail="Debes vincular tu línea oficial de Meta WhatsApp antes de enviar mensajes."
        )

    access_token = descifrar_token_meta(cuenta_meta.access_token)
    if not access_token:
        raise HTTPException(status_code=500, detail="Token de Meta inválido o no descifrable.")

    ventana = await consultar_ventana_24h_paciente(numero_destino, instance=instance_name)
    if ventana.get("consulta_ok") and not ventana.get("abierta"):
        raise HTTPException(
            status_code=403,
            detail="Han pasado más de 24 horas desde el último mensaje del paciente (o aún no ha escrito). Envía una plantilla aprobada de Meta para reabrir la conversación."
        )

    resultado_meta = await enviar_mensaje_meta(
        phone_number_id=cuenta_meta.phone_number_id,
        access_token=access_token,
        destinatario=numero_destino,
        texto=datos.texto,
        imagen_url=datos.imagen,
        retornar_detalle=True
    )
    if not resultado_meta.get("success"):
        status_code_meta = resultado_meta.get("status_code")
        status_http = 400 if status_code_meta and 400 <= status_code_meta < 500 else 502
        raise HTTPException(
            status_code=status_http,
            detail=resultado_meta.get("error") or "No se pudo despachar el mensaje por Meta Cloud API."
        )

    await registrar_historial_db(numero_destino, "[Intervención Doctor/Humano]", datos.texto, instance=instance_name)
    return {"success": True, "mensaje": "Mensaje enviado exitosamente"}

@router.post("/nota-interna")
async def guardar_nota_interna(
    datos: NotaInternaRequest,
    current_user: Usuario = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    """Guarda una nota privada en Supabase historial sin enviarla por WhatsApp ni alterar el silencio humano."""
    await verificar_permiso("can_use_bot", current_user, db)

    numero_limpio = datos.numero.strip()
    texto_limpio = datos.texto.strip()
    if not numero_limpio or not texto_limpio:
        raise HTTPException(status_code=400, detail="El número y el texto de la nota interna son obligatorios.")

    instance_name = obtener_nombre_instancia(current_user)
    guardado = await registrar_historial_db(
        numero=numero_limpio,
        mensaje="[Nota Interna]",
        respuesta=texto_limpio,
        instance=instance_name,
        is_internal=True
    )
    if not guardado:
        raise HTTPException(status_code=500, detail="No se pudo guardar la nota interna en el historial.")

    return {"success": True, "mensaje": "Nota interna guardada exitosamente"}

@router.get("/meta/estado")
async def consultar_estado_meta(
    current_user: Usuario = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    """Consulta ligera del estado de vinculación Meta Cloud API del odontólogo."""
    await verificar_permiso("can_use_bot", current_user, db)

    res = await db.execute(
        select(MetaWhatsappCuenta).where(
            MetaWhatsappCuenta.odontologo_id == current_user.id,
            MetaWhatsappCuenta.activo.is_(True)
        )
    )
    cuenta = res.scalar_one_or_none()
    return {
        "conectado": bool(cuenta),
        "motor": "meta" if cuenta else None,
        "waba_id": cuenta.waba_id if cuenta else None,
        "phone_number_id": cuenta.phone_number_id if cuenta else None,
        "display_phone_number": cuenta.display_phone_number if cuenta else None,
    }


@router.post("/meta/conectar")
async def conectar_whatsapp_meta(
    datos: MetaConectarRequest,
    current_user: Usuario = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    """Canjea el code de Embedded Signup v4, descubre/suscribe el WABA y guarda credenciales cifradas."""
    await verificar_permiso("can_use_bot", current_user, db)

    await poblar_plantilla_bot_doctor(
        user_id=str(current_user.id),
        doctor_nombre=f"{current_user.nombres} {current_user.apellidos or ''}".strip(),
        consultorio_nombre=current_user.nombre_consultorio,
        telefono=current_user.telefono
    )

    resultado = await completar_onboarding_meta(
        code=datos.code,
        waba_id=(datos.waba_id or "").strip() or None,
        phone_number_id=(datos.phone_number_id or "").strip() or None,
        redirect_uri=datos.redirect_uri,
        es_coexistencia=datos.es_coexistencia
    )
    if not resultado.get("success"):
        raise HTTPException(status_code=400, detail=resultado.get("error", "No se pudo conectar con Meta."))

    res_otro = await db.execute(
        select(MetaWhatsappCuenta).where(
            MetaWhatsappCuenta.phone_number_id == resultado["phone_number_id"],
            MetaWhatsappCuenta.odontologo_id != current_user.id
        )
    )
    if res_otro.scalar_one_or_none():
        raise HTTPException(
            status_code=409,
            detail="Este número de WhatsApp ya se encuentra vinculado a otro consultorio."
        )

    token_cifrado = cifrar_token_meta(resultado["access_token"])

    res_existente = await db.execute(
        select(MetaWhatsappCuenta).where(MetaWhatsappCuenta.odontologo_id == current_user.id)
    )
    cuenta = res_existente.scalar_one_or_none()

    if cuenta:
        cuenta.waba_id = resultado["waba_id"]
        cuenta.phone_number_id = resultado["phone_number_id"]
        cuenta.display_phone_number = resultado.get("display_phone_number") or None
        cuenta.access_token = token_cifrado
        cuenta.activo = True
    else:
        cuenta = MetaWhatsappCuenta(
            odontologo_id=current_user.id,
            waba_id=resultado["waba_id"],
            phone_number_id=resultado["phone_number_id"],
            display_phone_number=resultado.get("display_phone_number") or None,
            access_token=token_cifrado,
            activo=True
        )
        db.add(cuenta)

    await db.commit()
    return {
        "success": True,
        "conectado": True,
        "waba_id": cuenta.waba_id,
        "phone_number_id": cuenta.phone_number_id,
        "display_phone_number": cuenta.display_phone_number,
    }


@router.post("/meta/desconectar")
async def desconectar_whatsapp_meta(
    current_user: Usuario = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    """Desvincula la línea Meta Cloud API del odontólogo (libre de validación de plan)."""
    res = await db.execute(
        select(MetaWhatsappCuenta).where(MetaWhatsappCuenta.odontologo_id == current_user.id)
    )
    cuenta = res.scalar_one_or_none()
    if cuenta:
        cuenta.activo = False
        cuenta.access_token = ""
        await db.commit()
    return {"success": True}

@router.get("/meta/ventana/{numero}")
async def consultar_ventana_meta(
    numero: str,
    current_user: Usuario = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    """Informa si el doctor opera con Meta Cloud API y el estado de la ventana de 24h para un paciente."""
    await verificar_permiso("can_use_bot", current_user, db)

    res = await db.execute(
        select(MetaWhatsappCuenta).where(
            MetaWhatsappCuenta.odontologo_id == current_user.id,
            MetaWhatsappCuenta.activo.is_(True)
        )
    )
    cuenta = res.scalar_one_or_none()
    if not cuenta:
        return {
            "motor": None,
            "ventana_abierta": False,
            "consulta_ok": True,
            "segundos_restantes": 0,
            "horas_transcurridas": None,
            "ultimo_mensaje_paciente_at": None,
        }

    instance_name = obtener_nombre_instancia(current_user)
    ventana = await consultar_ventana_24h_paciente(numero.strip(), instance=instance_name)
    return {
        "motor": "meta",
        "ventana_abierta": bool(ventana.get("abierta")),
        "consulta_ok": bool(ventana.get("consulta_ok")),
        "segundos_restantes": ventana.get("segundos_restantes", 0),
        "horas_transcurridas": ventana.get("horas_transcurridas"),
        "ultimo_mensaje_paciente_at": ventana.get("ultimo_mensaje_at"),
    }


@router.get("/meta/plantillas")
async def obtener_plantillas_meta(
    refrescar: bool = Query(False),
    current_user: Usuario = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    """Lista las plantillas en estado APPROVED del WABA del doctor (con caché RAM TTL)."""
    await verificar_permiso("can_use_bot", current_user, db)

    res = await db.execute(
        select(MetaWhatsappCuenta).where(
            MetaWhatsappCuenta.odontologo_id == current_user.id,
            MetaWhatsappCuenta.activo.is_(True)
        )
    )
    cuenta = res.scalar_one_or_none()
    if not cuenta:
        raise HTTPException(status_code=400, detail="No tienes una cuenta oficial de Meta WhatsApp vinculada.")

    access_token = descifrar_token_meta(cuenta.access_token)
    if not access_token:
        raise HTTPException(status_code=500, detail="Token de Meta inválido o no descifrable.")

    resultado = await listar_plantillas_aprobadas_meta(
        waba_id=cuenta.waba_id,
        access_token=access_token,
        forzar_recarga=refrescar
    )
    if not resultado.get("success"):
        raise HTTPException(
            status_code=502,
            detail=resultado.get("error") or "No se pudieron consultar las plantillas en Meta."
        )

    return {
        "success": True,
        "plantillas": resultado.get("plantillas", []),
        "desde_cache": resultado.get("desde_cache", False),
    }


@router.post("/meta/enviar-plantilla")
async def enviar_plantilla_manual_meta(
    datos: EnviarPlantillaMetaRequest,
    current_user: Usuario = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    """Envía una plantilla aprobada por Meta Cloud API y registra el texto en historial."""
    await verificar_permiso("can_use_bot", current_user, db)

    res = await db.execute(
        select(MetaWhatsappCuenta).where(
            MetaWhatsappCuenta.odontologo_id == current_user.id,
            MetaWhatsappCuenta.activo.is_(True)
        )
    )
    cuenta = res.scalar_one_or_none()
    if not cuenta:
        raise HTTPException(status_code=400, detail="No tienes una cuenta oficial de Meta WhatsApp vinculada.")

    access_token = descifrar_token_meta(cuenta.access_token)
    if not access_token:
        raise HTTPException(status_code=500, detail="Token de Meta inválido o no descifrable.")

    numero_destino = datos.numero.strip()
    resultado = await enviar_plantilla_meta(
        phone_number_id=cuenta.phone_number_id,
        access_token=access_token,
        destinatario=numero_destino,
        nombre_plantilla=datos.nombre_plantilla,
        idioma=datos.idioma,
        parametros_body=datos.parametros_body,
        retornar_detalle=True
    )

    if not resultado.get("success"):
        status_code_meta = resultado.get("status_code")
        status_http = 400 if status_code_meta and 400 <= status_code_meta < 500 else 502
        raise HTTPException(
            status_code=status_http,
            detail=resultado.get("error") or "No se pudo enviar la plantilla por Meta Cloud API."
        )

    texto_historial = (datos.texto_renderizado or "").strip()
    if not texto_historial:
        extras = f" ({', '.join(datos.parametros_body)})" if datos.parametros_body else ""
        texto_historial = f"[Plantilla: {datos.nombre_plantilla}]{extras}"

    instance_name = obtener_nombre_instancia(current_user)
    await registrar_historial_db(numero_destino, "[Intervención Doctor/Humano]", texto_historial, instance=instance_name)

    return {
        "success": True,
        "wamid": resultado.get("wamid"),
        "mensaje": "Plantilla enviada exitosamente",
    }


@router.get("/webhook/meta")
async def verificar_webhook_meta(
    hub_mode: str = Query(..., alias="hub.mode"),
    hub_verify_token: str = Query(..., alias="hub.verify_token"),
    hub_challenge: str = Query(..., alias="hub.challenge"),
):
    """Verificación oficial de Webhook exigida por Meta (hub.challenge)."""
    token_esperado = Config.META_WEBHOOK_VERIFY_TOKEN
    if hub_mode == "subscribe" and token_esperado and hub_verify_token == token_esperado:
        return PlainTextResponse(content=hub_challenge, status_code=200)
    raise HTTPException(status_code=403, detail="Token de verificación inválido")


@router.post("/webhook/meta")
async def recibir_webhook_meta(request: Request, db: AsyncSession = Depends(get_db)):
    """Receptor oficial de mensajes entrantes y ecos de coexistencia desde Meta WhatsApp Cloud API."""
    raw_body = await request.body()
    firma = request.headers.get("X-Hub-Signature-256")

    if not verificar_firma_meta(raw_body, firma):
        raise HTTPException(status_code=403, detail="Firma X-Hub-Signature-256 inválida")

    try:
        body = await request.json()
    except Exception:
        return {"status": "ignored_invalid_json"}

    ahora_ts = time.time()

    # 1. Procesar ecos de Coexistencia (mensajes enviados por el doctor desde WhatsApp Business App)
    ecos = extraer_ecos_coexistencia_meta(body)
    for eco in ecos:
        msg_id = eco.get("message_id")
        if msg_id and msg_id in MENSAJES_ENVIADOS_POR_BOT:
            continue

        if msg_id:
            if len(MENSAJES_PROCESADOS) > 300:
                expirados = [k for k, ts in MENSAJES_PROCESADOS.items() if ahora_ts - ts > 300]
                for k in expirados:
                    MENSAJES_PROCESADOS.pop(k, None)
            if msg_id in MENSAJES_PROCESADOS:
                continue
            MENSAJES_PROCESADOS[msg_id] = ahora_ts

        phone_number_id = eco.get("phone_number_id", "")
        raw_to = (eco.get("to") or "").strip()
        raw_bsuid = (eco.get("to_user_id") or "").strip()

        if raw_to:
            identificador_paciente = raw_to if es_bsuid_meta(raw_to) else "".join(filter(str.isdigit, raw_to))
        elif es_bsuid_meta(raw_bsuid):
            identificador_paciente = raw_bsuid
        else:
            identificador_paciente = "".join(filter(str.isdigit, raw_bsuid))

        texto_eco = eco.get("texto", "")
        if not phone_number_id or not identificador_paciente or not texto_eco:
            continue

        res_cuenta = await db.execute(
            select(MetaWhatsappCuenta).where(
                MetaWhatsappCuenta.phone_number_id == phone_number_id,
                MetaWhatsappCuenta.activo.is_(True)
            )
        )
        cuenta = res_cuenta.scalar_one_or_none()
        if not cuenta:
            continue

        instance = f"doctor_{str(cuenta.odontologo_id).replace('-', '_')}"
        await registrar_historial_db(
            identificador_paciente,
            "[Intervención Doctor/Humano]",
            texto_eco,
            instance=instance,
            contacto_nombre=eco.get("profile_name"),
            contacto_username=eco.get("profile_username")
        )
        print(f"📱 [Webhook Meta Coexistencia] Eco del doctor en {instance} hacia {identificador_paciente}: '{texto_eco[:50]}'", flush=True)

    # 2. Procesar mensajes entrantes de pacientes
    eventos = extraer_eventos_mensaje_meta(body)
    for ev in eventos:
        msg_id = ev.get("message_id")
        if msg_id:
            if len(MENSAJES_PROCESADOS) > 300:
                expirados = [k for k, ts in MENSAJES_PROCESADOS.items() if ahora_ts - ts > 300]
                for k in expirados:
                    MENSAJES_PROCESADOS.pop(k, None)
            if msg_id in MENSAJES_PROCESADOS:
                continue
            MENSAJES_PROCESADOS[msg_id] = ahora_ts

        phone_number_id = ev.get("phone_number_id", "")
        raw_from = (ev.get("from") or "").strip()
        raw_bsuid = (ev.get("from_user_id") or "").strip()

        if raw_from:
            identificador_paciente = raw_from if es_bsuid_meta(raw_from) else "".join(filter(str.isdigit, raw_from))
        elif es_bsuid_meta(raw_bsuid):
            identificador_paciente = raw_bsuid
        else:
            identificador_paciente = "".join(filter(str.isdigit, raw_bsuid))

        texto_paciente = ev.get("texto", "")
        es_audio = ev.get("es_audio", False)

        if not phone_number_id or not identificador_paciente or (not texto_paciente and not es_audio):
            print(
                f"⚠️ [Webhook Meta] Evento omitido: phone_number_id='{phone_number_id}', "
                f"from='{raw_from}', from_user_id='{raw_bsuid}', type='{ev.get('type')}'",
                flush=True
            )
            continue

        res_cuenta = await db.execute(
            select(MetaWhatsappCuenta).where(
                MetaWhatsappCuenta.phone_number_id == phone_number_id,
                MetaWhatsappCuenta.activo.is_(True)
            )
        )
        cuenta = res_cuenta.scalar_one_or_none()
        if not cuenta:
            logger.warning(f"⚠️ [Webhook Meta] phone_number_id no vinculado o inactivo: {phone_number_id}")
            continue

        odontologo_id = str(cuenta.odontologo_id)
        instance = f"doctor_{odontologo_id.replace('-', '_')}"
        access_token = descifrar_token_meta(cuenta.access_token)
        if not access_token:
            logger.warning(f"⚠️ [Webhook Meta] Token vacío/inválido para doctor {odontologo_id}")
            continue

        if not await verificar_suscripcion_activa_bot(odontologo_id):
            print(f"🔒 [Webhook Meta] Doctor ID {odontologo_id} con plan vencido. Bot no responde.", flush=True)
            continue

        print(f"📩 [Webhook Meta] Mensaje recibido de {identificador_paciente} en {instance}: '{texto_paciente}'", flush=True)

        if await verificar_silencio_humano(identificador_paciente, ventana_horas=VENTANA_SILENCIO_HORAS, instance=instance):
            print(f"🤫 [Webhook Meta] Silencio activo para {identificador_paciente}.", flush=True)
            await registrar_historial_db(
                identificador_paciente,
                texto_paciente,
                "",
                instance=instance,
                contacto_nombre=ev.get("profile_name"),
                contacto_username=ev.get("profile_username")
            )
            continue

        if es_audio:
            respuesta = {
                "texto": "¡Hola! 👋 Danos un momento, por favor.\nLos doctores revisarán tu caso para darte una solución personalizada a la brevedad. ¡Ya te escribimos! 🦷✨",
                "imagen": None
            }
        else:
            respuesta = await obtener_respuesta_faq_db(texto_paciente, odontologo_id=odontologo_id)
            if not respuesta:
                respuesta = await consultar_gemini_ia(texto_paciente, identificador_paciente, instance=instance, odontologo_id=odontologo_id)
            if not respuesta:
                respuesta = {
                    "texto": "¡Hola! 👋 Danos un momento, por favor.\nLos doctores revisarán tu caso para darte una solución personalizada a la brevedad. ¡Ya te escribimos! 🦷✨",
                    "imagen": None
                }

        exito_envio = await enviar_mensaje_meta(
            phone_number_id=phone_number_id,
            access_token=access_token,
            destinatario=identificador_paciente,
            texto=respuesta["texto"],
            imagen_url=respuesta.get("imagen")
        )
        print(f"🏁 [Webhook Meta] Resultado de envío a WhatsApp: {exito_envio}", flush=True)

        if exito_envio:
            await registrar_historial_db(
                identificador_paciente,
                texto_paciente,
                respuesta["texto"],
                instance=instance,
                contacto_nombre=ev.get("profile_name"),
                contacto_username=ev.get("profile_username")
            )
        else:
            logger.warning(f"⚠️ [Webhook Meta] No se registró en historial: falló el despacho a {identificador_paciente}")

    return {"status": "ok"}

@router.post("/cron/recordatorios-citas")
async def cron_recordatorios_citas(
    x_cron_secret: Optional[str] = Header(None, alias="X-Cron-Secret"),
    db: AsyncSession = Depends(get_db)
):
    """Endpoint ejecutado por Google Cloud Scheduler a las 6:00 PM para enviar recordatorios de citas de mañana."""
    if not Config.CRON_SECRET:
        raise HTTPException(
            status_code=500,
            detail="CRON_SECRET no está configurado en el servidor."
        )

    if not x_cron_secret or not hmac.compare_digest(x_cron_secret.strip(), Config.CRON_SECRET):
        raise HTTPException(
            status_code=401,
            detail="No autorizado para ejecutar tareas programadas."
        )

    resumen = await ejecutar_recordatorios_citas_manana(db)
    return {
        "success": True,
        **resumen,
    }