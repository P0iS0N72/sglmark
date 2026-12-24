from __future__ import annotations
import re
import requests as http_req
from fastapi import APIRouter

from app.core.fastjson import FastRoute
from app.services.suz_client import suz_call
from app.stores import state
from app.core.logging_setup import get_logger

log = get_logger("sglmark.suz_auth")

router = APIRouter(route_class=FastRoute, prefix="/api/suz", tags=["suz-auth"])


@router.get("/config")
def get_suz_cfg():
    return state.suz_config


# Токены и их сроки пишет только вход по ЭЦП (/auth-complete). Через
# сохранение настроек их не принимаем: браузер присылает копию настроек со
# страницы, и старые значения затирали только что полученный токен и его срок.
_TOKEN_KEYS = {"clientToken", "trueApiToken", "clientUuidToken", "trueApiUuidToken",
               "clientTokenExpire", "trueApiTokenExpire"}

_UUID_RE = re.compile(r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$")
_JWT_RE = re.compile(r"^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$")
_INN_RE = re.compile(r"^\d{10}(?:\d{2})?$")


def _token_format(token: str) -> str:
    """Определяет формат токена ГИС МТ / СУЗ: UUID, JWT или OTHER."""
    t = str(token or "").strip()
    if not t:
        return ""
    if _UUID_RE.match(t):
        return "UUID"
    if _JWT_RE.match(t):
        return "JWT"
    return "OTHER"


def _validate_inn(inn: str) -> str | None:
    """Проверяет формат ИНН организации (True API v767.0 п. 1.5.2: 10 или 12 цифр)."""
    if inn and not _INN_RE.match(inn):
        return "ИНН организации должен состоять из 10 или 12 цифр"
    return None


@router.post("/config")
def set_suz_cfg(body: dict):
    clean = {k: v for k, v in body.items() if k not in _TOKEN_KEYS}
    if "inn" in clean:
        inn = str(clean.get("inn") or "").strip()
        err = _validate_inn(inn)
        if err:
            return {"ok": False, "error": err}
        clean["inn"] = inn
    state.suz_config.update(clean)
    state.save_suz_config()
    return {"ok": True}


@router.post("/token-clear")
def suz_token_clear(body: dict):
    """Сброс токенов СУЗ и True API вместе со сроками (только администратор).

    Новые токены — снова через «Проверить подключение» (вход по ЭЦП)."""
    from app.core.authz import require_role
    from app.core.oplog import log_op
    actor = str(body.get("actor") or "")
    require_role(actor, "admin")
    had = [k for k in ("trueApiToken", "clientToken") if state.suz_config.get(k)]
    for k in _TOKEN_KEYS:
        state.suz_config.pop(k, None)
    state.save_suz_config()
    log_op(actor, "Сброс токенов СУЗ / True API",
           ("сброшены: " + ", ".join("True API" if k == "trueApiToken" else "СУЗ" for k in had)) if had else "токенов не было")
    log.info(f"[SUZ] токены сброшены пользователем {actor}")
    return {"ok": True, "cleared": len(had)}

#  СУЗ — ЭЦП через Browser plug-in (подпись на клиенте, сервер = прокси)

@router.post("/auth-data")
def suz_auth_data():
    """Шаг 1 авторизации: GET /api/v3/true-api/auth/key на ГИС МТ.

    Возвращает {uuid, data} — data подписывается ЭЦП в браузере.
    """
    base = state.suz_config.get("trueApiUrl", "https://markirovka.crpt.ru").rstrip("/")
    url = f"{base}/api/v3/true-api/auth/key"
    try:
        r = http_req.get(url, headers={"Accept": "application/json"}, timeout=15)
        log.info(f"[AUTH] GET {url} → {r.status_code}")
        if r.status_code == 200:
            return {"ok": True, "data": r.json()}
        return {"ok": False, "error": f"HTTP {r.status_code}: {r.text[:300]}"}
    except Exception as e:
        return {"ok": False, "error": str(e)}


@router.post("/auth-complete")
def suz_auth_complete(body: dict):
    """Шаг 2: получить токен.

    С connectionId — clientToken для СУЗ (заказы КМ); без него — токен True API.
    """
    auth_uuid = body.get("uuid", "")
    signature = body.get("signature", "")
    conn_id = body.get("connectionId", "")  # НЕ берём из конфига — пусто = True API токен
    # ИНН организации — обязателен, если сертификат ЭЦП выпущен по МЧД
    # (иначе ГИС МТ отвечает 400). В остальных случаях необязателен.
    inn = str(body.get("inn", "")).strip()
    if not auth_uuid or not signature:
        return {"ok": False, "error": "uuid и signature обязательны"}
    inn_err = _validate_inn(inn)
    if inn_err:
        return {"ok": False, "error": inn_err}

    base = state.suz_config.get("trueApiUrl", "https://markirovka.crpt.ru").rstrip("/")

    try:
        if conn_id:
            url = f"{base}/api/v3/true-api/auth/simpleSignIn/{conn_id}"
        else:
            url = f"{base}/api/v3/true-api/auth/simpleSignIn"
        # unitedToken:true — без него СУЗ не возвращает expireDate
        # (API СУЗ 3.0, ред. 63, п. 9.3.2.2, Таблица 384).
        req_body = {"uuid": auth_uuid, "data": signature, "unitedToken": True}
        if inn:
            req_body["inn"] = inn
        r = http_req.post(url,
            headers={"Content-Type": "application/json", "Accept": "application/json"},
            json=req_body,
            timeout=15)
        log.info(f"[AUTH] POST {url} → {r.status_code} {r.text[:300]}")
        if r.status_code != 200:
            return {"ok": False, "error": f"simpleSignIn: HTTP {r.status_code}: {r.text[:300]}"}
        td = r.json()
        jwt_token = td.get("token", "")
        uuid_token = td.get("uuidToken", "")
        # При unitedToken:true может прийти только uuidToken, без token
        # (API СУЗ 3.0, Рисунок 254).
        token = uuid_token or jwt_token
        expire_date = td.get("expireDate", "")
        life_time = td.get("life_time")
        if not token:
            return {"ok": False, "error": "simpleSignIn не вернул ни token, ни uuidToken"}
    except Exception as e:
        return {"ok": False, "error": f"simpleSignIn: {e}"}

    if conn_id:
        state.suz_config["clientToken"] = token
        state.suz_config["clientUuidToken"] = uuid_token
        token_type = "clientToken"
    else:
        state.suz_config["trueApiToken"] = token
        state.suz_config["trueApiUuidToken"] = uuid_token
        token_type = "trueApiToken"
    expires_at = _store_token_expiry(token_type, expire_date, life_time)
    state.save_suz_config()
    from datetime import datetime as _dt, timezone as _tz
    try:
        hours = max(0, int((_dt.fromisoformat(expires_at) - _dt.now(_tz.utc)).total_seconds() // 3600))
    except (ValueError, TypeError):
        hours = 10
    return {"ok": True, "token": token, "tokenFormat": _token_format(token),
            "lifeTime": f"{hours} ч.", "tokenType": token_type, "expiresAt": expires_at}


# Максимальный срок жизни токена — 10 часов (True API v718.0 п.1.5.2,
# API СУЗ 3.0 Таблица 385); используется как потолок.
_TOKEN_MAX_SECONDS = 10 * 3600


def _store_token_expiry(token_type: str, expire_date: str, life_time) -> str:
    """Записывает в конфиг момент истечения токена (ISO, UTC) и возвращает его.

    Приоритет — expireDate (yyyy-MM-ddTHH:mm:ss[.SSS]Z), иначе life_time.
    В API СУЗ 3.0 (п. 9.3.1.2) life_time — в МИНУТАХ: значение ≤ 600 трактуем
    как минуты, большее — как секунды. Всегда не больше 10 часов."""
    from datetime import datetime as _dt, timedelta as _td, timezone as _tz
    exp = None
    if expire_date:
        try:
            exp = _dt.fromisoformat(str(expire_date).replace("Z", "+00:00"))
        except (ValueError, TypeError):
            exp = None
    if exp is None:
        if isinstance(life_time, (int, float)) and life_time > 0:
            secs = int(life_time) * 60 if life_time <= 600 else int(life_time)
        else:
            secs = _TOKEN_MAX_SECONDS
        exp = _dt.now(_tz.utc) + _td(seconds=max(60, min(secs, _TOKEN_MAX_SECONDS)))
    else:
        # expireDate тоже ограничиваем потолком — на случай расхождения часов.
        cap = _dt.now(_tz.utc) + _td(seconds=_TOKEN_MAX_SECONDS)
        if exp > cap:
            exp = cap
    iso = exp.astimezone(_tz.utc).isoformat()
    state.suz_config[token_type + "Expire"] = iso
    return iso


@router.get("/token-status")
def suz_token_status():
    """Сколько ещё живут токены — чтобы обновить их до операции с ЭЦП, а не после 401.

    needsRefresh=true — токена нет, он истёк или истекает в пределах margin.
    Фронтенд вызывает это перед каждой операцией, требующей ЭЦП."""
    from datetime import datetime as _dt, timezone as _tz
    margin = 30 * 60  # обновляем, если осталось меньше получаса
    now = _dt.now(_tz.utc)
    out: dict[str, object] = {"ok": True, "marginSeconds": margin}
    for key in ("trueApiToken", "clientToken"):
        tok_val = str(state.suz_config.get(key) or "")
        has = bool(tok_val)
        raw = state.suz_config.get(key + "Expire", "")
        left = None
        if has and raw:
            try:
                left = int((_dt.fromisoformat(raw) - now).total_seconds())
            except (ValueError, TypeError):
                left = None
        fmt = _token_format(tok_val)
        out[key] = {
            "present": has,
            "format": fmt,
            "expiresAt": raw,
            "secondsLeft": left,
            # Срок неизвестен или старый JWT (отключается 01.01.2027, True API v775.0) — нужно обновить.
            "needsRefresh": (not has) or fmt == "JWT" or left is None or left <= margin,
            "unknownExpiry": has and left is None,
        }
    # Без connectionId (установка без заказов КМ) токен СУЗ не требуется.
    if not state.suz_config.get("connectionId"):
        client_status = out["clientToken"]
        assert isinstance(client_status, dict)
        client_status["needsRefresh"] = False
        client_status["notConfigured"] = True
    return out


@router.post("/register")
def suz_register(body: dict):
    """Регистрация установки в СУЗ: POST /api/v3/integration/connection?omsId=…

    Подпись приходит из браузера.
    """
    oms_id = body.get("omsId", state.suz_config.get("omsId", ""))
    signature = body.get("signature", "")
    reg_key = body.get("registrationKey", "")
    if not oms_id:
        return {"ok": False, "error": "omsId не указан"}
    if not signature:
        return {"ok": False, "error": "signature не передана"}
    if not reg_key:
        return {"ok": False, "error": "Укажите Registration Key"}

    base = state.suz_config.get("apiUrl", "https://suzgrid.crpt.ru").rstrip("/")
    reg_body = {"name": "МАССА-К СУЗ", "address": ""}
    url = f"{base}/api/v3/integration/connection?omsId={oms_id}"
    try:
        resp = http_req.post(url, headers={
            "Content-Type": "application/json", "Accept": "application/json",
            "X-Signature": signature,
            "X-RegistrationKey": reg_key,
        }, json=reg_body, timeout=30)
        log.info(f"[REG] POST {url} → {resp.status_code}")
        if resp.status_code == 200:
            d = resp.json()
            cid = d.get("connectionId", d.get("omsConnectionId", ""))
            if cid:
                state.suz_config["connectionId"] = cid
                state.save_suz_config()
            return {"ok": True, "connectionId": cid}
        try:
            em = resp.json().get("error_message") or resp.text[:300]
        except (ValueError, AttributeError):
            # ValueError — тело не JSON; AttributeError — JSON, но не dict.
            em = resp.text[:300]
        return {"ok": False, "error": f"HTTP {resp.status_code}: {em}"}
    except Exception as e:
        return {"ok": False, "error": str(e)}


@router.post("/test")
def suz_test():
    result = {}
    r1 = suz_call("GET", "/api/v3/ping")
    sc1 = r1.get("status_code", 0)
    result["ping"] = {"ok": r1["ok"] or sc1 == 400, "error": "" if r1["ok"] or sc1 == 400 else r1.get("error", "")}

    r2 = suz_call("GET", "/api/v3/order/status", params={"orderId": "00000000-0000-0000-0000-000000000000", "gtin": "0"})
    sc2 = r2.get("status_code", 0)
    if r2["ok"] or sc2 == 400 or sc2 == 404:
        result["orders"] = {"ok": True, "error": ""}
    elif sc2 in (401, 403):
        result["orders"] = {"ok": False, "error": f"Токен невалиден (HTTP {sc2})"}
    else:
        result["orders"] = {"ok": r2["ok"], "error": r2.get("error", "")}

    return result
