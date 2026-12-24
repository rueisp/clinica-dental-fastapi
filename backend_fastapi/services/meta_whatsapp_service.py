# backend_fastapi/services/meta_whatsapp_service.py
import base64
import hmac
import hashlib
import logging
import re
import time
import httpx
from cryptography.fernet import Fernet, InvalidToken
from config import Config

logger = logging.getLogger("meta_whatsapp_service")

# Caché en RAM de plantillas APPROVED por WABA (TTL: 5 minutos)
CACHE_PLANTILLAS_META: dict[str, dict] = {}

# Memoria volátil de wamids despachados por Cloud API/bot con TTL para evitar falsos ecos en Coexistencia
MENSAJES_ENVIADOS_POR_BOT: dict[str, float] = {}


def verificar_firma_meta(raw_body: bytes, signature_header: str | None) -> bool:
    """Valida la firma X-Hub-Signature-256 enviada por Meta usando META_APP_SECRET."""
    app_secret = Config.META_APP_SECRET
    if not app_secret:
        logger.warning("⚠️ META_APP_SECRET no configurada; omitiendo validación de firma.")
        return True

    if not signature_header or not signature_header.startswith("sha256="):
        return False

    firma_recibida = signature_header.split("sha256=", 1)[1].strip()
    firma_esperada = hmac.new(
        app_secret.encode("utf-8"),
        raw_body,
        hashlib.sha256
    ).hexdigest()
    return hmac.compare_digest(firma_esperada, firma_recibida)


def es_bsuid_meta(valor: str | None) -> bool:
    """Detecta si el identificador es un BSUID de Meta (ej: CO.1823389312269001) en lugar de un teléfono."""
    v = str(valor or "").strip()
    if "." not in v:
        return False
    prefijo, sufijo = v.split(".", 1)
    return len(prefijo) == 2 and prefijo.isalpha() and len(sufijo) > 0


def extraer_eventos_mensaje_meta(body: dict) -> list[dict]:
    """Extrae mensajes entrantes de pacientes desde el payload oficial de Meta Cloud API (teléfono o BSUID)."""
    eventos = []
    for entry in body.get("entry", []):
        for change in entry.get("changes", []):
            if change.get("field") != "messages":
                continue

            value = change.get("value", {})
            metadata = value.get("metadata", {})
            phone_number_id = metadata.get("phone_number_id", "")
            display_phone = metadata.get("display_phone_number", "")

            contacts = value.get("contacts") or []
            mapa_user_a_wa_id = {}
            mapa_perfil_contacto = {}
            perfil_default = {"name": "", "username": ""}

            for idx, c in enumerate(contacts):
                if not isinstance(c, dict):
                    continue
                uid = (c.get("user_id") or "").strip()
                wid = (c.get("wa_id") or "").strip()
                profile = c.get("profile") if isinstance(c.get("profile"), dict) else {}
                perfil_info = {
                    "name": (profile.get("name") or "").strip(),
                    "username": (profile.get("username") or "").strip().lstrip("@"),
                }
                if idx == 0:
                    perfil_default = perfil_info
                if uid and wid:
                    mapa_user_a_wa_id[uid] = wid
                if wid:
                    mapa_perfil_contacto[wid] = perfil_info
                if uid:
                    mapa_perfil_contacto[uid] = perfil_info

            for msg in value.get("messages", []):
                msg_type = msg.get("type", "")
                texto = ""
                es_audio = msg_type == "audio"

                if msg_type == "text":
                    texto = (msg.get("text", {}).get("body") or "").strip()
                elif msg_type == "image":
                    texto = (msg.get("image", {}).get("caption") or "").strip()
                elif msg_type == "button":
                    texto = (msg.get("button", {}).get("text") or "").strip()
                elif msg_type == "interactive":
                    interactive = msg.get("interactive", {})
                    if interactive.get("type") == "button_reply":
                        texto = (interactive.get("button_reply", {}).get("title") or "").strip()
                    elif interactive.get("type") == "list_reply":
                        texto = (interactive.get("list_reply", {}).get("title") or "").strip()
                elif es_audio:
                    texto = "[Nota de voz / Audio]"

                from_phone = (msg.get("from") or "").strip()
                from_user_id = (msg.get("from_user_id") or "").strip()
                if not from_phone and from_user_id and from_user_id in mapa_user_a_wa_id:
                    from_phone = mapa_user_a_wa_id[from_user_id]
                if not from_phone and not from_user_id and contacts and isinstance(contacts[0], dict):
                    from_phone = (contacts[0].get("wa_id") or "").strip()
                    from_user_id = (contacts[0].get("user_id") or "").strip()

                perfil = (
                    mapa_perfil_contacto.get(from_phone)
                    or mapa_perfil_contacto.get(from_user_id)
                    or (perfil_default if len(contacts) == 1 else {"name": "", "username": ""})
                )

                eventos.append({
                    "phone_number_id": phone_number_id,
                    "display_phone": display_phone,
                    "message_id": msg.get("id", ""),
                    "from": from_phone,
                    "from_user_id": from_user_id,
                    "profile_name": perfil.get("name", ""),
                    "profile_username": perfil.get("username", ""),
                    "type": msg_type,
                    "es_audio": es_audio,
                    "texto": texto,
                })
    return eventos

def extraer_ecos_coexistencia_meta(body: dict) -> list[dict]:
    """Extrae mensajes salientes enviados por el doctor desde WhatsApp Business App (smb_message_echoes)."""
    ecos = []
    for entry in body.get("entry", []):
        for change in entry.get("changes", []):
            if change.get("field") not in ("smb_message_echoes", "message_echoes"):
                continue

            value = change.get("value", {})
            metadata = value.get("metadata", {})
            phone_number_id = metadata.get("phone_number_id", "")

            contacts = value.get("contacts") or []
            mapa_user_a_wa_id = {}
            mapa_perfil_contacto = {}
            perfil_default = {"name": "", "username": ""}

            for idx, c in enumerate(contacts):
                if not isinstance(c, dict):
                    continue
                uid = (c.get("user_id") or "").strip()
                wid = (c.get("wa_id") or "").strip()
                profile = c.get("profile") if isinstance(c.get("profile"), dict) else {}
                perfil_info = {
                    "name": (profile.get("name") or "").strip(),
                    "username": (profile.get("username") or "").strip().lstrip("@"),
                }
                if idx == 0:
                    perfil_default = perfil_info
                if uid and wid:
                    mapa_user_a_wa_id[uid] = wid
                if wid:
                    mapa_perfil_contacto[wid] = perfil_info
                if uid:
                    mapa_perfil_contacto[uid] = perfil_info

            for msg in value.get("message_echoes", []):
                msg_type = msg.get("type", "")
                if msg_type == "revoke":
                    continue

                if msg_type == "edit":
                    msg_interno = msg.get("edit", {}).get("message", {})
                    msg_type = msg_interno.get("type", "")
                else:
                    msg_interno = msg

                texto = ""
                if msg_type == "text":
                    texto = (msg_interno.get("text", {}).get("body") or "").strip()
                elif msg_type == "image":
                    texto = (msg_interno.get("image", {}).get("caption") or "[Imagen enviada desde WhatsApp Business]").strip()
                elif msg_type == "video":
                    texto = (msg_interno.get("video", {}).get("caption") or "[Video enviado desde WhatsApp Business]").strip()
                elif msg_type == "document":
                    texto = (msg_interno.get("document", {}).get("caption") or "[Documento enviado desde WhatsApp Business]").strip()
                elif msg_type == "audio":
                    texto = "[Nota de voz enviada desde WhatsApp Business]"
                elif msg_type == "sticker":
                    texto = "[Sticker enviado desde WhatsApp Business]"

                to_phone = (msg.get("to") or "").strip()
                to_user_id = (msg.get("to_user_id") or "").strip()
                if not to_phone and to_user_id and to_user_id in mapa_user_a_wa_id:
                    to_phone = mapa_user_a_wa_id[to_user_id]
                if not to_phone and not to_user_id and contacts and isinstance(contacts[0], dict):
                    to_phone = (contacts[0].get("wa_id") or "").strip()
                    to_user_id = (contacts[0].get("user_id") or "").strip()

                perfil = (
                    mapa_perfil_contacto.get(to_phone)
                    or mapa_perfil_contacto.get(to_user_id)
                    or (perfil_default if len(contacts) == 1 else {"name": "", "username": ""})
                )

                ecos.append({
                    "phone_number_id": phone_number_id,
                    "message_id": msg.get("id", ""),
                    "to": to_phone,
                    "to_user_id": to_user_id,
                    "profile_name": perfil.get("name", ""),
                    "profile_username": perfil.get("username", ""),
                    "type": msg_type,
                    "texto": texto,
                })
    return ecos


def _registrar_wamid_bot(wamid: str | None) -> None:
    """Registra el wamid saliente en memoria volátil para evitar falsos ecos en Coexistencia."""
    if not wamid:
        return
    ahora_ts = time.time()
    if len(MENSAJES_ENVIADOS_POR_BOT) > 300:
        expirados = [k for k, ts in MENSAJES_ENVIADOS_POR_BOT.items() if ahora_ts - ts > 300]
        for k in expirados:
            MENSAJES_ENVIADOS_POR_BOT.pop(k, None)
    MENSAJES_ENVIADOS_POR_BOT[wamid] = ahora_ts


def _extraer_error_meta(res: httpx.Response) -> tuple[int | None, str]:
    """Extrae el código y detalle real de error devuelto por Meta Graph API."""
    try:
        data = res.json() if res.content else {}
    except Exception:
        data = {}

    err = data.get("error", {}) if isinstance(data, dict) else {}
    if not isinstance(err, dict) or not err:
        texto = (res.text or "").strip()
        return None, texto[:200] if texto else f"Error HTTP {res.status_code} en Meta Graph API"

    codigo = err.get("code")
    user_msg = (err.get("error_user_msg") or "").strip()
    msg = (err.get("message") or "").strip()
    details = (err.get("error_data", {}).get("details") or "").strip() if isinstance(err.get("error_data"), dict) else ""

    base_msg = user_msg or msg or f"Error HTTP {res.status_code} en Meta Graph API"
    if details and details not in base_msg:
        base_msg = f"{base_msg} ({details})"
    if codigo is not None:
        base_msg = f"Meta #{codigo}: {base_msg}"

    return codigo, base_msg[:300]


async def enviar_mensaje_meta(
    phone_number_id: str,
    access_token: str,
    destinatario: str,
    texto: str,
    imagen_url: str | None = None,
    retornar_detalle: bool = False
) -> bool | dict:
    """Despacha texto libre o imagen por Meta WhatsApp Cloud API (soporta teléfono estándar o BSUID)."""
    dest_str = str(destinatario or "").strip()
    es_bsuid = es_bsuid_meta(dest_str)
    destino_final = dest_str if es_bsuid else "".join(filter(str.isdigit, dest_str))
    if not destino_final or not phone_number_id or not access_token:
        res_inv = {
            "success": False,
            "wamid": None,
            "status_code": 400,
            "error_code": None,
            "error": "Destinatario o credenciales de Meta incompletas.",
        }
        return res_inv if retornar_detalle else False

    texto_formateado = (
        str(texto or "")
        .replace("\r\n", "\n")
        .replace("\r", "\n")
        .replace("<br>", "\n")
        .replace("<br/>", "\n")
        .replace("<br />", "\n")
        .strip()
    )

    if not texto_formateado and not imagen_url:
        res_vacio = {
            "success": False,
            "wamid": None,
            "status_code": 400,
            "error_code": None,
            "error": "El mensaje no puede estar vacío.",
        }
        return res_vacio if retornar_detalle else False

    url = f"https://graph.facebook.com/{Config.META_GRAPH_VERSION}/{phone_number_id}/messages"
    headers = {
        "Authorization": f"Bearer {access_token}",
        "Content-Type": "application/json",
    }
    campo_destino = {"recipient": destino_final} if es_bsuid else {"to": destino_final}

    if imagen_url:
        caption_seguro = texto_formateado[:1020] + "..." if len(texto_formateado) > 1024 else texto_formateado
        payload = {
            "messaging_product": "whatsapp",
            "recipient_type": "individual",
            **campo_destino,
            "type": "image",
            "image": {
                "link": imagen_url,
                **({"caption": caption_seguro} if caption_seguro else {}),
            },
        }
    else:
        payload = {
            "messaging_product": "whatsapp",
            "recipient_type": "individual",
            **campo_destino,
            "type": "text",
            "text": {
                "preview_url": False,
                "body": texto_formateado,
            },
        }

    async with httpx.AsyncClient(timeout=20.0) as client:
        try:
            res = await client.post(url, json=payload, headers=headers)
            resumen_log = (res.text[:120] + "...") if len(res.text) > 120 else res.text
            print(f"📡 [Meta Cloud API ({res.status_code})]: {resumen_log}", flush=True)
            if res.status_code in (200, 201):
                wamid = None
                try:
                    data_res = res.json() if res.content else {}
                    wamid = (data_res.get("messages") or [{}])[0].get("id")
                    _registrar_wamid_bot(wamid)
                except Exception:
                    pass
                res_ok = {
                    "success": True,
                    "wamid": wamid,
                    "status_code": res.status_code,
                    "error_code": None,
                    "error": None,
                }
                return res_ok if retornar_detalle else True

            error_code, error_msg = _extraer_error_meta(res)
            res_err = {
                "success": False,
                "wamid": None,
                "status_code": res.status_code,
                "error_code": error_code,
                "error": error_msg,
            }
            return res_err if retornar_detalle else False
        except Exception as e:
            print(f"❌ [Meta Cloud API Error]: {e}", flush=True)
            res_exc = {
                "success": False,
                "wamid": None,
                "status_code": None,
                "error_code": None,
                "error": f"Error de red al conectar con Meta: {e}",
            }
            return res_exc if retornar_detalle else False


async def enviar_plantilla_meta(
    phone_number_id: str,
    access_token: str,
    destinatario: str,
    nombre_plantilla: str,
    idioma: str = "es",
    parametros_body: list[str] | None = None,
    retornar_detalle: bool = False
) -> bool | dict:
    """Despacha una plantilla UTILITY aprobada por Meta (ej: recordatorio_cita_dental)."""
    dest_str = str(destinatario or "").strip()
    es_bsuid = es_bsuid_meta(dest_str)
    destino_final = dest_str if es_bsuid else "".join(filter(str.isdigit, dest_str))
    if not destino_final or not phone_number_id or not access_token or not nombre_plantilla:
        res_inv = {
            "success": False,
            "wamid": None,
            "status_code": 400,
            "error_code": None,
            "error": "Datos incompletos para enviar la plantilla de Meta.",
        }
        return res_inv if retornar_detalle else False

    url = f"https://graph.facebook.com/{Config.META_GRAPH_VERSION}/{phone_number_id}/messages"
    headers = {
        "Authorization": f"Bearer {access_token}",
        "Content-Type": "application/json",
    }
    campo_destino = {"recipient": destino_final} if es_bsuid else {"to": destino_final}

    template_obj: dict = {
        "name": nombre_plantilla.strip(),
        "language": {"code": idioma.strip() or "es"},
    }
    if parametros_body:
        template_obj["components"] = [
            {
                "type": "body",
                "parameters": [{"type": "text", "text": str(p).strip() or "-"} for p in parametros_body],
            }
        ]

    payload = {
        "messaging_product": "whatsapp",
        **campo_destino,
        "type": "template",
        "template": template_obj,
    }

    async with httpx.AsyncClient(timeout=20.0) as client:
        try:
            res = await client.post(url, json=payload, headers=headers)
            resumen_log = (res.text[:120] + "...") if len(res.text) > 120 else res.text
            print(f"📡 [Meta Template API ({res.status_code})]: {resumen_log}", flush=True)
            if res.status_code in (200, 201):
                wamid = None
                try:
                    data_res = res.json() if res.content else {}
                    wamid = (data_res.get("messages") or [{}])[0].get("id")
                    _registrar_wamid_bot(wamid)
                except Exception:
                    pass
                res_ok = {
                    "success": True,
                    "wamid": wamid,
                    "status_code": res.status_code,
                    "error_code": None,
                    "error": None,
                }
                return res_ok if retornar_detalle else True

            error_code, error_msg = _extraer_error_meta(res)
            res_err = {
                "success": False,
                "wamid": None,
                "status_code": res.status_code,
                "error_code": error_code,
                "error": error_msg,
            }
            return res_err if retornar_detalle else False
        except Exception as e:
            print(f"❌ [Meta Template API Error]: {e}", flush=True)
            res_exc = {
                "success": False,
                "wamid": None,
                "status_code": None,
                "error_code": None,
                "error": f"Error de red al enviar plantilla a Meta: {e}",
            }
            return res_exc if retornar_detalle else False


async def listar_plantillas_aprobadas_meta(
    waba_id: str,
    access_token: str,
    forzar_recarga: bool = False
) -> dict:
    """Lista las plantillas en estado APPROVED del WABA del doctor usando caché en RAM (TTL 5 min)."""
    if not waba_id or not access_token:
        return {"success": False, "plantillas": [], "error": "Credenciales WABA incompletas."}

    ahora_ts = time.time()
    cache_entry = CACHE_PLANTILLAS_META.get(waba_id)
    if not forzar_recarga and cache_entry and (ahora_ts - cache_entry["timestamp"] < 300):
        return {
            "success": True,
            "plantillas": cache_entry["datos"],
            "desde_cache": True,
        }

    url = f"https://graph.facebook.com/{Config.META_GRAPH_VERSION}/{waba_id}/message_templates"
    headers = {"Authorization": f"Bearer {access_token}"}
    params = {
        "fields": "id,name,status,language,category,components",
        "limit": "50",
    }

    async with httpx.AsyncClient(timeout=20.0) as client:
        try:
            res = await client.get(url, params=params, headers=headers)
            if res.status_code != 200:
                _, error_msg = _extraer_error_meta(res)
                return {"success": False, "plantillas": [], "error": error_msg}

            data = res.json() if res.content else {}
            raw_list = data.get("data", [])
            plantillas_aprobadas = []

            for tpl in raw_list:
                if str(tpl.get("status", "")).upper() != "APPROVED":
                    continue

                componentes = tpl.get("components") or []
                body_text = ""
                ejemplos_body = []
                header_text = ""
                footer_text = ""

                for comp in componentes:
                    ctype = str(comp.get("type", "")).upper()
                    if ctype == "BODY":
                        body_text = (comp.get("text") or "").strip()
                        ex_obj = comp.get("example") or {}
                        ej_lista = ex_obj.get("body_text") or []
                        if ej_lista and isinstance(ej_lista[0], list):
                            ejemplos_body = [str(v) for v in ej_lista[0]]
                    elif ctype == "HEADER" and str(comp.get("format", "")).upper() == "TEXT":
                        header_text = (comp.get("text") or "").strip()
                    elif ctype == "FOOTER":
                        footer_text = (comp.get("text") or "").strip()

                indices = sorted({int(x) for x in re.findall(r"\{\{(\d+)\}\}", body_text)})
                plantillas_aprobadas.append({
                    "id": str(tpl.get("id") or ""),
                    "name": tpl.get("name") or "",
                    "language": tpl.get("language") or "es",
                    "category": tpl.get("category") or "UTILITY",
                    "header_text": header_text,
                    "body_text": body_text,
                    "footer_text": footer_text,
                    "variables": indices,
                    "ejemplos": ejemplos_body,
                })

            if len(CACHE_PLANTILLAS_META) > 100:
                expirados = [k for k, v in CACHE_PLANTILLAS_META.items() if ahora_ts - v["timestamp"] > 300]
                for k in expirados:
                    CACHE_PLANTILLAS_META.pop(k, None)
                if len(CACHE_PLANTILLAS_META) > 100:
                    CACHE_PLANTILLAS_META.pop(next(iter(CACHE_PLANTILLAS_META)), None)

            CACHE_PLANTILLAS_META[waba_id] = {
                "datos": plantillas_aprobadas,
                "timestamp": ahora_ts,
            }

            return {
                "success": True,
                "plantillas": plantillas_aprobadas,
                "desde_cache": False,
            }
        except Exception as e:
            return {"success": False, "plantillas": [], "error": f"Error consultando plantillas en Meta: {e}"}


def _obtener_fernet() -> Fernet:
    """Deriva una llave Fernet de 32 bytes a partir de SECRET_KEY para cifrar tokens en reposo."""
    clave_bytes = hashlib.sha256(Config.SECRET_KEY.encode("utf-8")).digest()
    return Fernet(base64.urlsafe_b64encode(clave_bytes))


def cifrar_token_meta(token: str) -> str:
    """Cifra el access_token de Meta antes de persistirlo en PostgreSQL."""
    if not token:
        return ""
    return _obtener_fernet().encrypt(token.encode("utf-8")).decode("utf-8")


def descifrar_token_meta(token_cifrado: str) -> str:
    """Descifra el access_token de Meta almacenado en PostgreSQL."""
    if not token_cifrado:
        return ""
    try:
        return _obtener_fernet().decrypt(token_cifrado.encode("utf-8")).decode("utf-8")
    except InvalidToken:
        logger.warning("⚠️ No se pudo descifrar el token de Meta (InvalidToken).")
        return ""


async def canjear_codigo_meta(code: str, redirect_uri: str | None = None) -> dict:
    """Canjea el authorization code de Embedded Signup v4 por un token de acceso."""
    if not Config.META_APP_ID or not Config.META_APP_SECRET:
        return {"success": False, "error": "META_APP_ID o META_APP_SECRET no configurados."}

    url = f"https://graph.facebook.com/{Config.META_GRAPH_VERSION}/oauth/access_token"
    params = {
        "client_id": Config.META_APP_ID,
        "client_secret": Config.META_APP_SECRET,
        "code": code.strip(),
    }
    if redirect_uri:
        params["redirect_uri"] = redirect_uri.strip()

    async with httpx.AsyncClient(timeout=20.0) as client:
        try:
            res = await client.get(url, params=params)
            data = res.json() if res.content else {}
            if res.status_code == 200 and data.get("access_token"):
                return {"success": True, "access_token": data["access_token"]}
            error_msg = data.get("error", {}).get("message") or res.text[:150]
            return {"success": False, "error": f"Error canjeando código Meta: {error_msg}"}
        except Exception as e:
            return {"success": False, "error": f"Error de red en oauth/access_token: {e}"}


async def suscribir_waba_meta(waba_id: str, access_token: str) -> dict:
    """Suscribe la app de CloudentApp al WABA del odontólogo para recibir webhooks."""
    url = f"https://graph.facebook.com/{Config.META_GRAPH_VERSION}/{waba_id}/subscribed_apps"
    headers = {"Authorization": f"Bearer {access_token}"}

    async with httpx.AsyncClient(timeout=20.0) as client:
        try:
            res = await client.post(url, headers=headers)
            data = res.json() if res.content else {}
            if res.status_code in (200, 201) and data.get("success", True):
                return {"success": True}
            error_msg = data.get("error", {}).get("message") or res.text[:150]
            return {"success": False, "error": f"Error suscribiendo WABA: {error_msg}"}
        except Exception as e:
            return {"success": False, "error": f"Error de red suscribiendo WABA: {e}"}


async def obtener_info_numero_meta(phone_number_id: str, access_token: str) -> dict:
    """Obtiene el número visible (display_phone_number) y estado del phone_number_id."""
    url = f"https://graph.facebook.com/{Config.META_GRAPH_VERSION}/{phone_number_id}"
    headers = {"Authorization": f"Bearer {access_token}"}
    params = {"fields": "display_phone_number,verified_name,code_verification_status"}

    async with httpx.AsyncClient(timeout=20.0) as client:
        try:
            res = await client.get(url, params=params, headers=headers)
            data = res.json() if res.content else {}
            if res.status_code == 200:
                return {
                    "success": True,
                    "display_phone_number": data.get("display_phone_number", ""),
                    "verified_name": data.get("verified_name", ""),
                }
            error_msg = data.get("error", {}).get("message") or res.text[:150]
            return {"success": False, "error": error_msg}
        except Exception as e:
            return {"success": False, "error": str(e)}


async def registrar_numero_meta(phone_number_id: str, access_token: str, pin: str = "000000") -> dict:
    """Registra el número en Cloud API para habilitar mensajería si está pendiente."""
    url = f"https://graph.facebook.com/{Config.META_GRAPH_VERSION}/{phone_number_id}/register"
    headers = {
        "Authorization": f"Bearer {access_token}",
        "Content-Type": "application/json",
    }
    payload = {"messaging_product": "whatsapp", "pin": pin}

    async with httpx.AsyncClient(timeout=20.0) as client:
        try:
            res = await client.post(url, json=payload, headers=headers)
            resumen_log = (res.text[:120] + "...") if len(res.text) > 120 else res.text
            print(f"📡 [Meta Register ({res.status_code})]: {resumen_log}", flush=True)
            return {"success": res.status_code in (200, 201)}
        except Exception as e:
            logger.warning(f"⚠️ Advertencia en registro de número Meta: {e}")
            return {"success": False}


async def descubrir_waba_y_numero_meta(
    access_token: str,
    waba_id: str | None = None,
    phone_number_id: str | None = None
) -> dict:
    """Descubre waba_id (vía /debug_token) y phone_number_id (vía /{waba_id}/phone_numbers) cuando no vienen del popup."""
    candidatos_waba: list[str] = [waba_id.strip()] if waba_id and waba_id.strip() else []

    async with httpx.AsyncClient(timeout=20.0) as client:
        if not candidatos_waba:
            if not Config.META_APP_ID or not Config.META_APP_SECRET:
                return {"success": False, "error": "META_APP_ID o META_APP_SECRET no configurados."}

            url_debug = f"https://graph.facebook.com/{Config.META_GRAPH_VERSION}/debug_token"
            params_debug = {
                "input_token": access_token,
                "access_token": f"{Config.META_APP_ID}|{Config.META_APP_SECRET}",
            }
            try:
                res_debug = await client.get(url_debug, params=params_debug)
                data_debug = res_debug.json() if res_debug.content else {}
                if res_debug.status_code != 200:
                    error_msg = data_debug.get("error", {}).get("message") or res_debug.text[:150]
                    return {"success": False, "error": f"Error consultando debug_token: {error_msg}"}

                granular_scopes = data_debug.get("data", {}).get("granular_scopes", [])
                for scope_obj in granular_scopes:
                    if scope_obj.get("scope") in ("whatsapp_business_management", "whatsapp_business_messaging"):
                        for tid in scope_obj.get("target_ids", []):
                            tid_str = str(tid).strip()
                            if tid_str and tid_str not in candidatos_waba:
                                candidatos_waba.append(tid_str)
            except Exception as e:
                return {"success": False, "error": f"Error de red en debug_token: {e}"}

        if not candidatos_waba:
            return {
                "success": False,
                "error": "No se encontró ninguna cuenta de WhatsApp Business (WABA) autorizada en Meta."
            }

        waba_resuelto = candidatos_waba[0]
        phone_resuelto = phone_number_id.strip() if phone_number_id and phone_number_id.strip() else ""
        display_phone = ""

        if not phone_resuelto:
            headers = {"Authorization": f"Bearer {access_token}"}
            params_nums = {"fields": "id,display_phone_number,verified_name,code_verification_status"}
            for wid in candidatos_waba:
                url_nums = f"https://graph.facebook.com/{Config.META_GRAPH_VERSION}/{wid}/phone_numbers"
                try:
                    res_nums = await client.get(url_nums, params=params_nums, headers=headers)
                    data_nums = res_nums.json() if res_nums.content else {}
                    if res_nums.status_code == 200:
                        lista_nums = data_nums.get("data", [])
                        if lista_nums:
                            waba_resuelto = wid
                            phone_resuelto = str(lista_nums[0].get("id") or "").strip()
                            display_phone = str(lista_nums[0].get("display_phone_number") or "").strip()
                            break
                except Exception as e:
                    logger.warning(f"⚠️ Error consultando números para WABA {wid}: {e}")

        if not phone_resuelto:
            return {
                "success": False,
                "error": "No se encontró ningún número de teléfono vinculado en la cuenta de WhatsApp Business."
            }

        return {
            "success": True,
            "waba_id": waba_resuelto,
            "phone_number_id": phone_resuelto,
            "display_phone_number": display_phone,
        }


async def completar_onboarding_meta(
    code: str,
    waba_id: str | None = None,
    phone_number_id: str | None = None,
    redirect_uri: str | None = None,
    es_coexistencia: bool = False
) -> dict:
    """Orquesta el flujo completo de Embedded Signup v4: canje, descubrimiento opcional, suscripción y registro opcional."""
    res_token = await canjear_codigo_meta(code, redirect_uri=redirect_uri)
    if not res_token.get("success"):
        return res_token

    access_token = res_token["access_token"]
    waba_final = waba_id.strip() if waba_id and waba_id.strip() else ""
    phone_final = phone_number_id.strip() if phone_number_id and phone_number_id.strip() else ""
    display_phone = ""

    if not waba_final or not phone_final:
        res_desc = await descubrir_waba_y_numero_meta(
            access_token=access_token,
            waba_id=waba_final or None,
            phone_number_id=phone_final or None
        )
        if not res_desc.get("success"):
            return res_desc
        waba_final = res_desc["waba_id"]
        phone_final = res_desc["phone_number_id"]
        display_phone = res_desc.get("display_phone_number", "")

    res_sub = await suscribir_waba_meta(waba_final, access_token)
    if not res_sub.get("success"):
        return res_sub

    if not display_phone:
        res_num = await obtener_info_numero_meta(phone_final, access_token)
        display_phone = res_num.get("display_phone_number", "") if res_num.get("success") else ""

    if not es_coexistencia:
        await registrar_numero_meta(phone_final, access_token)

    return {
        "success": True,
        "access_token": access_token,
        "waba_id": waba_final,
        "phone_number_id": phone_final,
        "display_phone_number": display_phone,
    }   