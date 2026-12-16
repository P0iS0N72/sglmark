from __future__ import annotations
import re
import secrets
from fastapi import APIRouter, HTTPException, Request

from app.core.fastjson import FastRoute
from app.core.config import USERS_F
from app.core.db import save as _db_save
from app.core.authz import require_role
from app.core.oplog import log_op
from app.core.security import hash_password, verify_password
from app.stores import state

router = APIRouter(route_class=FastRoute, tags=["users"])

# Роли: администратор, оператор (весы, печать, валидация) и магазин — только
# отчёты о выводе из оборота, без устройств и без подписи.
_ROLES = ("admin", "operator", "shop")
_UI_STYLES = ("strict", "light-blue", "emerald", "ocean", "warm", "indigo")
_UI_THEMES = ("light", "dark")
_KPP_RE = re.compile(r"^\d{9}$")
_FIAS_RE = re.compile(r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$")


def _user_ui_prefs(user: dict) -> dict:
    """Возвращает сохранённые стиль и тему пользователя с проверкой допустимых значений."""
    st = user.get("uiStyle") if user.get("role") == "admin" else "strict"
    th = user.get("uiTheme")
    return {
        "uiStyle": st if st in _UI_STYLES else "strict",
        "uiTheme": th if th in _UI_THEMES else "light",
    }


def _shop_fields(body: dict, current: dict | None = None) -> tuple[dict, str]:
    """КПП и ФИАС ID места деятельности магазина (обязательны), название — по желанию.

    Возвращает (поля, ошибка). Значения подставляются в отчёт о выводе из оборота."""
    cur = current or {}
    kpp = str(body.get("kpp", cur.get("kpp", "")) or "").strip()
    fias = str(body.get("fiasId", cur.get("fiasId", "")) or "").strip().lower()
    name = str(body.get("shopName", cur.get("shopName", "")) or "").strip()[:200]
    if not _KPP_RE.match(kpp):
        return {}, "КПП места деятельности — 9 цифр (обязательно для магазина)"
    if not _FIAS_RE.match(fias):
        return {}, "ФИАС ID места деятельности — в формате 00000000-0000-0000-0000-000000000000 (обязательно для магазина)"
    return {"kpp": kpp, "fiasId": fias, "shopName": name}, ""


@router.post("/api/login")
async def api_login(request: Request):
    body = await request.json()
    login = body.get("login", "").strip()
    password = body.get("password", "")
    # Логин без учёта регистра (ввод на весах/сканере с Caps Lock), пароль — с учётом.
    user = next((u for u in state.users_db if u["login"].lower() == login.lower()), None)
    if not user or not verify_password(password, user["password"]):
        log_op(login or "—", "Неудачный вход", "неверный логин или пароль")
        return {"ok": False, "error": "Неверный логин или пароль"}
    # Миграция "на лету": если пароль ещё хранится в старом sha256-формате,
    # переписываем его на bcrypt сразу после успешного входа.
    if not user["password"].startswith(("$2a$", "$2b$", "$2y$")):
        user["password"] = hash_password(password)
        _db_save(USERS_F, state.users_db)
    log_op(user["login"], "Вход в систему", user.get("role", ""))
    return _user_public(user)


def _user_public(user: dict) -> dict:
    """Поля пользователя, которые уходят на фронтенд после входа."""
    return {"ok": True, "id": user["id"], "name": user["name"], "role": user["role"],
            "login": user["login"], "devices": user.get("devices", []),
            "printers": user.get("printers", []), "terminals": user.get("terminals", []),
            "kpp": user.get("kpp", ""), "fiasId": user.get("fiasId", ""), "shopName": user.get("shopName", ""),
            **_user_ui_prefs(user)}


@router.post("/api/login-key")
async def api_login_key(request: Request):
    """Вход по ключу из ссылки — для ярлыка с автовходом на рабочем месте.

    Пароль в ссылке осел бы открытым текстом в истории и логах прокси; ключ —
    отдельный секрет, выдаётся и перевыпускается администратором, не трогая пароль.
    """
    body = await request.json()
    key = str(body.get("key") or "").strip()
    if not key:
        return {"ok": False, "error": "Ключ не передан"}
    user = next((u for u in state.users_db if u.get("loginKey") and u["loginKey"] == key), None)
    if not user:
        log_op("—", "Неудачный вход по ключу", "ключ не найден или отозван")
        return {"ok": False, "error": "Ключ недействителен — обратитесь к администратору"}
    log_op(user["login"], "Вход в систему", "по ключу (ярлык)")
    return _user_public(user)


@router.post("/api/users/{uid}/login-key")
def api_gen_login_key(uid: str, actor: str = ""):
    """Выдать/перевыпустить ключ автовхода. Старый сразу перестаёт работать."""
    require_role(actor, "admin")
    user = next((u for u in state.users_db if str(u["id"]) == str(uid)), None)
    if not user:
        raise HTTPException(404)
    user["loginKey"] = secrets.token_urlsafe(24)
    _db_save(USERS_F, state.users_db)
    log_op(actor, "Выдан ключ автовхода", user["login"])
    return {"ok": True, "key": user["loginKey"]}


@router.get("/api/users/{uid}/login-key")
def api_get_login_key(uid: str, actor: str = ""):
    """Текущий ключ автовхода — чтобы показать уже выданную ссылку."""
    require_role(actor, "admin")
    user = next((u for u in state.users_db if str(u["id"]) == str(uid)), None)
    if not user:
        raise HTTPException(404)
    return {"ok": True, "key": user.get("loginKey") or ""}


@router.delete("/api/users/{uid}/login-key")
def api_del_login_key(uid: str, actor: str = ""):
    require_role(actor, "admin")
    user = next((u for u in state.users_db if str(u["id"]) == str(uid)), None)
    if not user:
        raise HTTPException(404)
    user.pop("loginKey", None)
    _db_save(USERS_F, state.users_db)
    log_op(actor, "Отозван ключ автовхода", user["login"])
    return {"ok": True}


@router.get("/api/users")
def api_users():
    # Имя не-админа должно совпадать с логином — выравниваем и сохраняем.
    stale = [u for u in state.users_db if u.get("role") != "admin" and u.get("name") != u.get("login")]
    if stale:
        for u in stale:
            u["name"] = u["login"]
        _db_save(USERS_F, state.users_db)
    # Сам ключ в общем списке не отдаём (его видит любой вошедший) — только признак.
    return [{"id": u["id"], "login": u["login"], "name": u["name"], "role": u["role"], "devices": u.get("devices", []),
             "printers": u.get("printers", []), "terminals": u.get("terminals", []),
             "hasLoginKey": bool(u.get("loginKey")),
             "kpp": u.get("kpp", ""), "fiasId": u.get("fiasId", ""), "shopName": u.get("shopName", ""),
             **_user_ui_prefs(u)}
            for u in state.users_db]


@router.post("/api/users")
async def api_create_user(request: Request):
    body = await request.json()
    # Только администратор: иначе оператор создал бы себе учётку admin прямым запросом.
    require_role(str(body.get("actor") or ""), "admin")
    login = body.get("login", "").strip()
    if not login:
        return {"ok": False, "error": "Логин обязателен"}
    # Логины, отличающиеся только регистром, запрещены — вход регистронезависимый.
    if any(u["login"].lower() == login.lower() for u in state.users_db):
        return {"ok": False, "error": "Логин уже занят"}
    password = body.get("password", "")
    if not password:
        return {"ok": False, "error": "Пароль обязателен"}
    role = body.get("role", "operator")
    if role not in _ROLES:
        return {"ok": False, "error": "Неизвестная роль"}
    shop = {}
    if role == "shop":
        shop, err = _shop_fields(body)
        if err:
            return {"ok": False, "error": err}
    # max(id) + 1, а не len()+1: после удалений длина совпала бы с живым id.
    existing_ids = [int(u["id"]) for u in state.users_db if str(u.get("id", "")).isdigit()]
    new_id = str((max(existing_ids) + 1) if existing_ids else 1)
    new_user = {
        "id": new_id, "login": login,
        "password": hash_password(password),
        "name": body.get("name", login),
        "role": role,
        # Магазину устройства не выдаются.
        "devices": body.get("devices", []) if role == "operator" else [],
        # Доступные принтеры этикеток — список id, как devices.
        "printers": body.get("printers", []) if role == "operator" else [],
        # Весовые терминалы «Тензо-М» (экран «Взвешивание и печать») — список id.
        "terminals": body.get("terminals", []) if role == "operator" else [],
        **shop,
    }
    state.users_db.append(new_user)
    _db_save(USERS_F, state.users_db)
    log_op(body.get("actor", ""), "Создан пользователь", f"{login} ({new_user['role']})")
    return {"ok": True, "id": new_user["id"]}


@router.put("/api/users/{uid}")
async def api_update_user(uid: str, request: Request):
    body = await request.json()
    require_role(str(body.get("actor") or ""), "admin")
    user = next((u for u in state.users_db if u["id"] == uid), None)
    if not user:
        raise HTTPException(404)
    if "name" in body and user.get("role") == "admin":
        user["name"] = body["name"]
    if "role" in body:
        if body["role"] not in _ROLES:
            return {"ok": False, "error": "Неизвестная роль"}
        if user.get("login") == "admin" and body["role"] != "admin":
            return {"ok": False, "error": "Встроенной учётной записи admin роль не меняется"}
    new_role = body.get("role", user.get("role"))
    shop = {}
    if new_role == "shop":
        shop, err = _shop_fields(body, user)
        if err:
            return {"ok": False, "error": err}
    if "role" in body:
        user["role"] = body["role"]
    if "login" in body:
        login = body["login"].strip()
        if any(u["login"].lower() == login.lower() and u["id"] != uid for u in state.users_db):
            return {"ok": False, "error": "Логин уже занят"}
        user["login"] = login
    # Имя всегда равно логину (кроме админа): отдельного поля имени в форме нет.
    if user.get("role") != "admin":
        user["name"] = user["login"]
    if body.get("password"):
        user["password"] = hash_password(body["password"])
    if "devices" in body:
        user["devices"] = body["devices"]
    if "printers" in body:
        user["printers"] = body["printers"]
    if "terminals" in body:
        user["terminals"] = body["terminals"]
    if user.get("role") == "shop":
        user.update(shop)
        user["devices"], user["printers"], user["terminals"] = [], [], []
    else:
        for k in ("kpp", "fiasId", "shopName"):
            user.pop(k, None)
    _db_save(USERS_F, state.users_db)
    log_op(body.get("actor", ""), "Изменён пользователь", user["login"])
    return {"ok": True}


@router.delete("/api/users/{uid}")
def api_delete_user(uid: str, actor: str = ""):
    require_role(actor, "admin")
    removed = next((u for u in state.users_db if u["id"] == uid), None)
    if removed and removed["login"] == "admin":
        return {"ok": False, "error": "Встроенную учётную запись admin удалить нельзя"}
    state.users_db[:] = [u for u in state.users_db if u["id"] != uid]
    _db_save(USERS_F, state.users_db)
    if removed:
        log_op(actor, "Удалён пользователь", removed["login"])
    return {"ok": True}


@router.put("/api/users/{uid}/prefs")
async def api_update_user_prefs(uid: str, request: Request):
    """Сохраняет выбранный стиль оформления и тему в профиле пользователя."""
    body = await request.json()
    user = next((u for u in state.users_db if str(u.get("id", "")) == str(uid)), None)
    if not user:
        raise HTTPException(404)
    login = str(body.get("login") or "").strip()
    if not login or user["login"].lower() != login.lower():
        raise HTTPException(403, detail="Нельзя менять настройки другого пользователя")
    changed = False
    if "uiStyle" in body and user.get("role") == "admin":
        st = str(body.get("uiStyle") or "strict").strip()
        if st not in _UI_STYLES:
            return {"ok": False, "error": "Неизвестный стиль оформления"}
        if user.get("uiStyle") != st:
            user["uiStyle"] = st
            changed = True
    if "uiTheme" in body:
        th = str(body.get("uiTheme") or "light").strip()
        if th not in _UI_THEMES:
            return {"ok": False, "error": "Неизвестная тема"}
        if user.get("uiTheme") != th:
            user["uiTheme"] = th
            changed = True
    if changed:
        _db_save(USERS_F, state.users_db)
    return {"ok": True, **_user_ui_prefs(user)}
