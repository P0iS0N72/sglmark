"""ТСД (терминалы сбора данных Urovo DT40/DT50): валидация без сети.

Приложение для ТСД (tsd-android/, страница static/tsd/) хранит отчёты на
устройстве и передаёт их сюда, когда появляется сеть:

  GET  /api/tsd/bootstrap    — пользователь, его функции и каталог (GTIN, тип
                               веса, границы веса, масса штуки, цена) для
                               проверок без сети;
  POST /api/tsd/sync         — отчёты валидации (оператор, администратор);
  POST /api/tsd/shop-sync    — отчёты магазина о выводе из оборота;
  GET  /api/tsd/shop-reports — статусы отчётов магазина (передан, отправлен, выбыл);
  POST /api/tsd/check        — проверка КМ в ГИС МТ (магазин, администратор; онлайн).
Повторная передача безопасна: отчёт узнаётся по tsdId и второй раз не создаётся.

Каждый запрос отмечает устройство (app/core/tsd_devices.py) — список для
администратора: «Настройки → Устройства → ТСД» (GET /api/tsd-devices).
Приложение само предлагает обновиться, когда APK_VERSION новее установленной.

Функции ТСД — по роли пользователя, чей ключ введён (FEATURES):
оператор — валидация; магазин — вывод из оборота и проверка КМ;
администратор — валидация, проверка КМ и «Панель» (GET /api/tsd/admin:
сводка за день, устройства, отчёты магазинов, остаток КМ; переименование
устройства — POST /api/tsd/admin/device-name; отчёты валидации, ВСД,
запросы на отправку и поиск по коду — app/routers/tsd_admin.py).

Вход — ключ автовхода пользователя (выдаётся в карточке пользователя,
заголовок X-TSD-Key). Отчёт сохраняется тем же путём, что и из браузера
(val_sessions._add_val_session): журнал, события КМ, лимиты — общие.
"""
from __future__ import annotations

import hashlib
import json
import re
import threading
import time
from datetime import datetime

from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.concurrency import run_in_threadpool

from app.core import tsd_devices, unit_mass, val_codes
from app.core.authz import require_role
from app.core import withdraw_rules as wr
from app.core.marking_rules import PG_NAMES
from app.core.config import TZ
from app.core.logging_setup import get_logger
from app.core.oplog import log_op
from app.stores import state

log = get_logger("sglmark.tsd")
router = APIRouter(prefix="/api/tsd", tags=["tsd"])
# Список устройств — для программы (вход по сессии администратора, не по ключу ТСД).
admin_router = APIRouter(prefix="/api/tsd-devices", tags=["tsd"])

APK_VERSION = "1.11.28"
_SYNC_MAX = 200                  # отчётов за один запрос
_CODES_MAX = 50000               # кодов в одном отчёте
_RE_CODE = re.compile(r"^01(\d{14})")
_RE_W = re.compile(r"3103(\d{6})")


FEATURES = {"operator": ["val", "upd", "agg"], "admin": ["val", "upd", "agg", "wd", "check", "admin"], "shop": ["wd", "check"]}
_shop_lock = threading.Lock()


def auth(request: Request, *roles: str) -> dict:
    """Пользователь по ключу ТСД (для других модулей API ТСД, см. tsd_admin.py)."""
    return _user(request, *roles)


def _user(request: Request, *roles: str) -> dict:
    key = (request.headers.get("x-tsd-key") or request.query_params.get("key") or "").strip()
    if not key:
        raise HTTPException(401, "Нет ключа ТСД")
    user = next((u for u in state.users_db if u.get("loginKey") and u["loginKey"] == key), None)
    if not user:
        raise HTTPException(401, "Ключ недействителен — выдайте новый в карточке пользователя")
    if user.get("role") not in FEATURES:
        raise HTTPException(403, "ТСД доступен оператору, магазину и администратору")
    if roles and user.get("role") not in roles:
        raise HTTPException(403, "Эта функция недоступна вашей роли — переподключите ТСД под нужным пользователем")
    tsd_devices.touch(request, user)
    return user


def _price(v) -> float:
    try:
        return float(str(v or "").replace(" ", "").replace(",", "."))
    except ValueError:
        return 0.0


def _card_row(c: dict) -> dict:
    gtin = str(c.get("gtin") or "").zfill(14)
    return {
        "gtin": gtin, "name": c.get("name", ""),
        "variableWeight": c.get("variableWeight") in (True, "true"),
        "weightMin": c.get("weightMin") or 0, "weightMax": c.get("weightMax") or 0,
        "productGroup": c.get("productGroup", ""),
        "unitG": unit_mass.unit_g(gtin) or 0,
        "priceKg": _price(c.get("retailPricePerKg")), "priceUnit": _price(c.get("retailPricePerUnit")),
        # для карточки товара на ТСД (вкладка «Товары» у администратора)
        "weight": c.get("weight") or "", "unit": c.get("unit") or "г",
        "rangeUnit": c.get("weightRangeUnit") or "г", "shelfLife": c.get("shelfLife") or "",
        "tnved": c.get("tnved") or "", "brand": c.get("brand") or "",
    }


_cat_cache = {"at": 0.0, "ver": -1, "hash": "", "rows": []}
_cat_cache_lock = threading.Lock()


def _tsd_catalog_cached() -> tuple[str, list]:
    """Кэшированный каталог товаров и его короткий хэш для быстрого /api/tsd/bootstrap."""
    now = time.monotonic()
    src = state.catalog_db or []
    ver = len(src)
    with _cat_cache_lock:
        if _cat_cache["hash"] and _cat_cache["ver"] == ver and now - _cat_cache["at"] < 15.0:
            return _cat_cache["hash"], _cat_cache["rows"]
        rows = [_card_row(c) for c in src if c.get("gtin")]
        raw = json.dumps(rows, ensure_ascii=False, separators=(",", ":"), sort_keys=True).encode("utf-8")
        h = hashlib.sha1(raw).hexdigest()[:12]
        _cat_cache["at"] = now
        _cat_cache["ver"] = ver
        _cat_cache["hash"] = h
        _cat_cache["rows"] = rows
        return h, rows


@router.get("/bootstrap")
def tsd_bootstrap(request: Request, cat_hash: str = Query(default="", alias="catHash")):
    u = _user(request)
    cur_cat_hash, cat_rows = _tsd_catalog_cached()
    same_cat = bool(cat_hash and cat_hash == cur_cat_hash)
    out = {
        "ok": True, "serverTime": datetime.now(TZ).isoformat(), "apkVersion": APK_VERSION,
        "catHash": cur_cat_hash,
        "user": {"id": u["id"], "login": u["login"], "name": u.get("name", ""), "role": u["role"]},
        "features": FEATURES[u["role"]],
    }
    if same_cat:
        out["catalogUnchanged"] = True
    else:
        out["catalog"] = cat_rows
    # имя, заданное администратором в программе, — устройство переименуется само
    dev_id = (request.headers.get("x-tsd-id") or "").strip()[:64]
    dev_name = tsd_devices.name_for(dev_id)
    if dev_name:
        out["deviceName"] = dev_name
        tsd_devices.applied(dev_id, dev_name)
    if u["role"] == "shop":
        out["shop"] = {"name": u.get("shopName") or "", "kpp": u.get("kpp") or "", "fiasId": u.get("fiasId") or ""}
    if u["role"] in ("operator", "admin"):
        from app.routers import tsd_agg
        out["aggPrint"] = tsd_agg.print_options(u)
    if u["role"] == "admin":
        # Вывод из оборота администратором — от имени магазина (место деятельности:
        # КПП и ФИАС ID берутся из учётной записи выбранного магазина).
        out["shops"] = _shop_places()
    if u["role"] in ("shop", "admin") and not same_cat:
        out["rules"] = {"actionGroups": wr.RULES["actionGroups"], "actions": wr.ACTIONS, "avail": wr.AVAIL,
                        "alternatives": wr.ALTERNATIVES, "priceActions": wr.PRICE_ACTIONS, "groups": PG_NAMES}
    return out


def _num(v, default=0):
    try:
        return int(v)
    except (TypeError, ValueError):
        return default


def _build_session(src: dict, user: dict, device: str, ids_in_use: set) -> dict:
    """Отчёт ТСД → запись отчёта валидации (формат, как у valSave в браузере)."""
    rows = []
    for r in (src.get("report") or [])[:_CODES_MAX]:
        if not isinstance(r, dict):
            continue
        full = str(r.get("scanned") or r.get("code") or "")
        m = _RE_CODE.match(full.replace("\x1d", ""))
        if not m:
            continue
        gtin = m.group(1)
        wm = _RE_W.search(full)
        gt = r.get("goodsType") if r.get("goodsType") in ("weight", "unit") else ("weight" if wm else "unit")
        rows.append({"code": str(r.get("code") or full), "name": str(r.get("name") or ""),
                     "weight": _num(wm.group(1)) if wm else 0, "gtin": gtin, "goodsType": gt, "scanned": full})
    if not rows:
        raise ValueError("в отчёте нет кодов")
    from app.core.guards import unknown_error
    err = unknown_error([r["gtin"] for r in rows])
    if err:
        raise ValueError(err)
    card = next((c for c in state.catalog_db if str(c.get("gtin") or "").zfill(14) == rows[0]["gtin"]), None) or {}
    unit = rows[0]["goodsType"] == "unit"
    mass_g = sum(r["weight"] or (unit_mass.unit_g(r["gtin"]) if r["goodsType"] == "unit" else 0) for r in rows)
    sid = _num(src.get("id"))
    if not sid or sid in ids_in_use:
        sid = int(datetime.now(TZ).timestamp() * 1000)
        while sid in ids_in_use:
            sid += 1
    ids_in_use.add(sid)
    fails = [str(x) for x in (src.get("fails") or [])][:5000]
    when = str(src.get("date") or "") or datetime.now(TZ).isoformat()
    return {
        "id": sid, "date": when, "dlId": "", "dlName": "Устройство " + (device or ""), "task_id": None,
        "method": "unit" if unit else "standalone", "source": "tsd",
        "tsdId": str(src.get("tsdId") or ""), "tsdDevice": device,
        "total": len(rows), "okCount": len(rows), "failCount": len(fails),
        "dupCount": _num(src.get("dupCount")), "pendingCount": 0,
        "totalWgtKg": f"{mass_g / 1000:.3f}", "productGroup": card.get("productGroup", ""),
        "productionDate": str(src.get("productionDate") or "")[:10],
        "user_id": user["id"], "user_login": user["login"], "device": "",
        "scanned": [r["scanned"] for r in rows] + fails,
        "okMap": {str(i): r["scanned"] for i, r in enumerate(rows)},
        "fails": fails,
        "report": [{"code": r["code"], "name": r["name"] or card.get("name", ""), "weight": r["weight"],
                    "gtin": r["gtin"], "goodsType": r["goodsType"], "scanned": r["scanned"]} for r in rows],
    }


def _key24(code: str) -> str:
    return str(code or "").replace("\x1d", "")[:24]


def _sync(body: dict, user: dict) -> dict:
    from app.routers import val_sessions
    device = str(body.get("device") or "")[:60]
    items = [x for x in (body.get("sessions") or []) if isinstance(x, dict)][:_SYNC_MAX]
    by_tsd = {s.get("tsdId"): s for s in state.val_sessions if s.get("tsdId")}
    ids_in_use = {_num(s.get("id")) for s in state.val_sessions}
    out = []
    for src in items:
        tid = str(src.get("tsdId") or "").strip()
        if not tid:
            out.append({"tsdId": "", "ok": False, "error": "нет tsdId"})
            continue
        if tid in by_tsd:
            out.append({"tsdId": tid, "ok": True, "id": by_tsd[tid].get("id"), "already": True})
            continue
        try:
            sess = _build_session(src, user, device, ids_in_use)
        except ValueError as e:
            out.append({"tsdId": tid, "ok": False, "error": str(e)})
            continue
        # Коды, которые уже есть в других отчётах (например, сняты вторым ТСД) —
        # отчёт всё равно сохраняется, оператор видит предупреждение.
        if val_codes.ready():      # индекс кодов — без перебора всех отчётов
            seen = val_codes.count_codes([r["scanned"] for r in sess["report"]])
        else:
            mine = {_key24(r["scanned"]) for r in sess["report"]}
            seen = 0
            for s in state.val_sessions:
                for r in s.get("report") or []:
                    if r.get("scanned") and _key24(r["scanned"]) in mine:
                        seen += 1
        res = val_sessions.add_session(sess)
        if isinstance(res, dict) and res.get("ok"):
            by_tsd[tid] = sess
            out.append({"tsdId": tid, "ok": True, "id": sess["id"], "inOther": seen,
                        "prior": str(res.get("priorText") or "")})
        else:
            out.append({"tsdId": tid, "ok": False, "error": "сервер не принял отчёт"})
    sent = sum(1 for r in out if r.get("ok") and not r.get("already"))
    if sent:
        log_op(user["login"], "Отчёты валидации с устройства переданы", f"{device or 'устройство'}: {sent} шт.")
    return {"ok": True, "results": out, "serverTime": datetime.now(TZ).isoformat()}


@router.post("/sync")
async def tsd_sync(request: Request):
    user = _user(request, "operator", "admin")
    body = await request.json()
    body = body if isinstance(body, dict) else {}
    res = await run_in_threadpool(_sync, body, user)
    await run_in_threadpool(tsd_devices.touch, request, user, True, str(body.get("device") or ""))
    return res


# ── магазин: вывод из оборота ──

def _shop_places() -> list:
    """Магазины с заполненными КПП и ФИАС ID — места деятельности для вывода
    из оборота администратором с ТСД."""
    return [{"login": u.get("login"), "name": u.get("shopName") or u.get("name") or u.get("login"),
             "kpp": u.get("kpp") or "", "fiasId": u.get("fiasId") or ""}
            for u in state.users_db if u.get("role") == "shop" and u.get("kpp") and u.get("fiasId")]


def _as_shop(user: dict, shop_login: str) -> tuple[dict | None, str]:
    """Отчёт администратора — с местом деятельности выбранного магазина."""
    if user.get("role") != "admin":
        return user, ""
    places = _shop_places()
    p = next((x for x in places if x["login"] == shop_login), None) or (places[0] if len(places) == 1 else None)
    if not p:
        return None, "Выберите магазин (место деятельности) для отчёта" if places else \
            "Нет магазина с КПП и ФИАС ID — заполните их в учётной записи магазина"
    return dict(user, kpp=p["kpp"], fiasId=p["fiasId"], shopName=p["name"]), ""


def _shop_sync(body: dict, user: dict) -> dict:
    from app.routers import shop_reports
    device = str(body.get("device") or "")[:60]
    items = [x for x in (body.get("reports") or []) if isinstance(x, dict)][:_SYNC_MAX]
    out = []
    for src in items:
        tid = str(src.get("tsdId") or "").strip()
        if not tid:
            out.append({"tsdId": "", "ok": False, "error": "нет tsdId"})
            continue
        with _shop_lock:
            prev = shop_reports.find_by_tsd(tid)
            if prev:
                out.append({"tsdId": tid, "ok": True, "id": prev.get("id"), "already": True, "status": prev.get("status")})
                continue
            body1 = {"action": src.get("action"), "other": src.get("other") or "", "actionDate": src.get("actionDate"),
                     "codes": [{"code": c.get("code"), "name": c.get("name"), "weightG": c.get("weightG") or 0,
                                "costKop": c.get("costKop") or 0}
                               for c in (src.get("codes") or [])[:_CODES_MAX] if isinstance(c, dict)]}
            owner, err = _as_shop(user, str(src.get("shop") or ""))
            if owner is None:
                out.append({"tsdId": tid, "ok": False, "error": err})
                continue
            res = shop_reports.create_for(owner, body1, {"tsdId": tid, "tsdDevice": device, "source": "tsd"})
        if res.get("ok"):
            out.append({"tsdId": tid, "ok": True, "id": res.get("id"), "status": "new"})
        else:
            out.append({"tsdId": tid, "ok": False, "error": res.get("error") or "сервер не принял отчёт",
                        "dups": res.get("dups") or []})
    sent = sum(1 for r in out if r.get("ok") and not r.get("already"))
    if sent:
        log.info("[TSD] %s (%s): отчётов о выводе из оборота %d", user["login"], device, sent)
    return {"ok": True, "results": out, "serverTime": datetime.now(TZ).isoformat()}


@router.post("/shop-sync")
async def tsd_shop_sync(request: Request):
    user = _user(request, "shop", "admin")
    body = await request.json()
    body = body if isinstance(body, dict) else {}
    res = await run_in_threadpool(_shop_sync, body, user)
    await run_in_threadpool(tsd_devices.touch, request, user, True, str(body.get("device") or ""))
    return res


@router.get("/shop-reports")
def tsd_shop_reports(request: Request):
    from app.routers import shop_reports
    user = _user(request, "shop", "admin")
    return {"ok": True, "reports": [{"tsdId": r.get("tsdId"), "id": r.get("id"), "status": r.get("status"),
                                     "count": r.get("count"), "outCount": r.get("outCount")}
                                    for r in shop_reports.list_for(user) if r.get("tsdId")]}


@router.get("/find-weight")
def tsd_find_weight(request: Request, code: str = ""):
    """Вес кода весового товара без AI 3103 — как в «Выводе из оборота» в программе:
    из выгрузок с весов, отчётов о нанесении и отчётов валидации."""
    from app.routers.downloads import find_code_weight
    _user(request, "shop", "admin")
    return find_code_weight(code)


# ── проверка КМ (онлайн) ──

@router.post("/check")
async def tsd_check(request: Request):
    from app.services import cz_check
    _user(request, "shop", "admin")
    body = await request.json()
    code = str((body or {}).get("code") or "")[:400]
    return await run_in_threadpool(cz_check.full_check, code)


# ── устройства (для администратора в программе) ──

@admin_router.get("")
def tsd_devices_list(actor: str = ""):
    require_role(actor, "admin")
    return {"ok": True, "apkVersion": APK_VERSION, "serverTime": datetime.now(TZ).isoformat(),
            "items": tsd_devices.all_rows()}


@admin_router.post("/{dev_id}/name")
def tsd_devices_rename(dev_id: str, body: dict, actor: str = ""):
    require_role(actor, "admin")
    name = tsd_devices.rename(dev_id, (body or {}).get("name") or "")
    log_op(actor, "Устройство переименовано" if name else "Имя устройства сброшено", f"{dev_id}: {name or '—'}")
    return {"ok": True, "name": name}


@admin_router.delete("/{dev_id}")
def tsd_devices_delete(dev_id: str, actor: str = ""):
    require_role(actor, "admin")
    ok = tsd_devices.delete(dev_id)
    if ok:
        log_op(actor, "Удалено устройство из списка", dev_id)
    return {"ok": ok}


# ── панель администратора на устройстве ──

def _today_iso() -> str:
    return datetime.now(TZ).strftime("%Y-%m-%d")


def _admin_panel() -> dict:
    from app.core import pool_store
    from app.routers import shop_reports
    now = datetime.now(TZ)
    day = _today_iso()
    names = {u.get("login"): (u.get("name") or u.get("login")) for u in state.users_db}
    # валидация за сегодня: всего, с устройств, по сотрудникам
    with state.val_sessions_lock:
        today = [x for x in state.val_sessions if str(x.get("date") or "")[:10] == day]
    by_user: dict = {}
    val = {"count": 0, "km": 0, "kg": 0.0, "tsd": 0}
    for x in today:
        km = _num(x.get("total")) or _num(x.get("okCount")) or len(x.get("report") or [])
        try:
            kg = float(str(x.get("totalWgtKg") or 0).replace(",", "."))
        except ValueError:
            kg = 0.0
        val["count"] += 1
        val["km"] += km
        val["kg"] += kg
        if x.get("source") == "tsd":
            val["tsd"] += 1
        lg = str(x.get("user_login") or "")
        u = by_user.setdefault(lg, {"name": names.get(lg, lg or "—"), "count": 0, "km": 0, "kg": 0.0})
        u["count"] += 1
        u["km"] += km
        u["kg"] += kg
    val["kg"] = round(val["kg"], 3)
    users = sorted(by_user.values(), key=lambda row: -row["km"])
    for u in users:
        u["kg"] = round(u["kg"], 3)
    # отчёты магазинов: ждут отправки в ГИС МТ, и итоги за сегодня
    shop_all = shop_reports.all_light()
    waiting = [r for r in shop_all if r.get("status") == "new"]
    shop_today = [r for r in shop_all if str(r.get("createdAt") or "")[:10] == day]
    shops = [{"id": r.get("id"), "shop": r.get("shopName") or r.get("login") or "", "createdAt": r.get("createdAt"),
              "action": wr.ACTIONS.get(r.get("action"), r.get("action") or ""), "count": r.get("count") or 0,
              "weightG": r.get("weightG") or 0, "names": r.get("productNames") or [], "source": r.get("source") or "",
              "actionDate": r.get("actionDate") or "", "sendReq": r.get("sendReq") or None}
             for r in sorted(waiting, key=lambda w: str(w.get("createdAt") or ""), reverse=True)[:60]]
    # устройства
    devs = tsd_devices.all_rows()
    for d in devs:
        try:
            age = (now - datetime.fromisoformat(d["last_seen"])).total_seconds()
        except (TypeError, ValueError):
            age = 1e9
        d["online"] = age < 180
        d["outdated"] = not d["version"] or _ver(d["version"]) < _ver(APK_VERSION)
    # остаток КМ по товарам — сначала заканчивающиеся
    cat = {str(c.get("gtin") or "").zfill(14): c.get("name", "") for c in state.catalog_db}
    pool: dict = {}
    for b in pool_store.batch_stats():
        item = pool.setdefault(b["gtin"], {"gtin": b["gtin"], "name": cat.get(b["gtin"], ""), "avail": 0, "reserved": 0})
        item["avail"] += b["count"]
        item["reserved"] += b["reserved"]
    pool_rows = sorted(pool.values(), key=lambda row: (row["avail"], row["name"]))
    return {
        "ok": True, "serverTime": now.isoformat(), "apkVersion": APK_VERSION,
        "today": {"val": val, "shop": {"count": len(shop_today), "km": sum(r.get("count") or 0 for r in shop_today)},
                  "waiting": len(waiting), "valWait": _val_wait()},
        "users": users[:20], "shops": shops, "devices": devs, "pool": pool_rows[:60],
        "poolTotal": sum(row["avail"] for row in pool.values()),
        "sys": _sys_brief(),
    }


def _sys_brief() -> dict | None:
    """Итог «Состояния системы» для плитки панели (подробно — /admin/system)."""
    from app.routers import system
    try:
        d = system.status_data()
    except Exception as e:  # noqa: BLE001 — панель открывается и без этой плитки
        log.warning("ТСД: состояние системы не собрано: %s", e)
        return None
    return {"state": d["state"], "counts": d["counts"]}


def _val_wait() -> int:
    """Отчёты валидации «Ждут отправки с ВСД» — для сводки администратора."""
    from app.routers import val_sessions
    try:
        return int(val_sessions.page_val_sessions(role="admin", limit=1)["counts"].get("vsd") or 0)
    except (KeyError, TypeError, ValueError):
        return 0


def _ver(v: str) -> tuple:
    return tuple(_num(x) for x in str(v or "0").split("."))


@router.get("/admin")
def tsd_admin(request: Request):
    _user(request, "admin")
    return _admin_panel()


@router.get("/admin/system")
def tsd_admin_system(request: Request):
    """«Состояние системы» в панели администратора на ТСД — как на ПК."""
    from app.routers import system
    _user(request, "admin")
    return system.status_data()


@router.post("/admin/device-name")
async def tsd_admin_device_name(request: Request):
    u = _user(request, "admin")
    body = await request.json()
    dev_id = str((body or {}).get("id") or "")[:64]
    if not dev_id:
        raise HTTPException(400, "Нет устройства")
    name = await run_in_threadpool(tsd_devices.rename, dev_id, (body or {}).get("name") or "")
    log_op(u["login"], "Устройство переименовано с ТСД" if name else "Имя устройства сброшено с ТСД", f"{dev_id}: {name or '—'}")
    return {"ok": True, "name": name}
