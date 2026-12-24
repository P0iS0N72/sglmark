"""Интеграция с «Меркурием» через ВетИС.API.

Только реквизиты подключения и список производственных ВСД для ввода в оборот;
оформление ВСД здесь не делается. Шлюз — app/services/vetis_client.py.
"""
from __future__ import annotations

import re
import threading
import time
from datetime import date, timedelta

from fastapi import APIRouter

from app.core.cluster import is_leader
from app.core.db import cluster_lock
from app.core.fastjson import FastRoute
from app.core import vsd_store
from app.core.config import VSD_KEEP_DAYS
from app.core.logging_setup import get_logger
from app.core.oplog import log_op
from app.services import vetis_client
from app.services.suz_client import true_api_call
from app.stores import state

log = get_logger("sglmark.vetis")

router = APIRouter(route_class=FastRoute, prefix="/api/vetis", tags=["vetis"])

# UUID предприятия в «Цербере» и номер ВСД имеют один формат.
_GUID_RE = re.compile(r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-"
                      r"[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$")

# Поля, отдаваемые наружу. Пароль не отдаётся никогда — только hasPassword.
_PUBLIC_FIELDS = ("login", "issuerId", "apiKey", "vetisLogin",
                  "endpoint", "apiVersion", "demo")


@router.get("/config")
def get_config():
    c = state.vetis_config or {}
    out = {k: c.get(k, "") for k in _PUBLIC_FIELDS}
    out["demo"] = bool(c.get("demo"))
    out["hasPassword"] = bool(c.get("vetisPassword"))
    out["sites"] = vetis_client.sites()
    out["apiVersion"] = c.get("apiVersion") or vetis_client.DEFAULT_PROFILE
    out["configured"] = vetis_client.configured()
    out["endpointInUse"] = vetis_client.endpoint()
    return {"ok": True, "config": out}


@router.post("/config")
def save_config(body: dict):
    # Площадки производства: «имя + GUID».
    sites, seen = [], set()
    for item in (body.get("sites") or []):
        if not isinstance(item, dict):
            continue
        g = str(item.get("guid") or "").strip()
        n = str(item.get("name") or "").strip()
        if not g and not n:
            continue
        if not _GUID_RE.match(g):
            return {"ok": False, "error": f"«{n or g}»: идентификатор площадки должен быть GUID вида "
                                          "xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"}
        if g in seen:
            return {"ok": False, "error": f"Площадка {g} указана дважды"}
        seen.add(g)
        sites.append({"name": n or g, "guid": g})
    guid = sites[0]["guid"] if sites else ""
    cfg = state.vetis_config
    cfg["sites"] = sites
    # Первая площадка — та, что подставляется по умолчанию.
    cfg["enterpriseGuid"] = guid
    cfg["login"] = str(body.get("login") or "").strip()
    cfg["issuerId"] = str(body.get("issuerId") or "").strip()
    cfg["apiKey"] = str(body.get("apiKey") or "").strip()
    cfg["vetisLogin"] = str(body.get("vetisLogin") or "").strip()
    # Адрес шлюза из письма Россельхознадзора (у контуров разный).
    cfg["endpoint"] = str(body.get("endpoint") or "").strip()
    # Профиль всегда 3.0 — перезаписываем старые «2.1».
    cfg["apiVersion"] = vetis_client.DEFAULT_PROFILE
    cfg["demo"] = bool(body.get("demo"))
    # Пустой пароль — «не меняли».
    pwd = str(body.get("vetisPassword") or "")
    if pwd:
        cfg["vetisPassword"] = pwd

    # Предупреждения о типовых ошибках заполнения (сохранение не блокируют).
    warnings = []
    if cfg["login"] and cfg["login"] == cfg["vetisLogin"]:
        warnings.append(
            "«Логин пользователя ХС» совпадает с «Ветис логином». Это разные учётные записи: "
            "в «Ветис логин» идёт логин из письма о доступе к шлюзу, а в «Логин пользователя ХС» — "
            "пользователь «Меркурия» (в 1С это поле «Администратор ХС» или логин ветврача). "
            "«Меркурий» отклонит заявку с ошибкой MERC31369 / MERC36369."
        )
    if guid and guid == cfg["issuerId"]:
        warnings.append(
            "«Идентификатор предприятия (GUID)» совпадает с issuerId. issuerId — идентификатор "
            "организации, а здесь нужен идентификатор площадки в «Цербере»: «Меркурий» ответит "
            "MERC31180 «Предприятие с указанным идентификатором не найдено в реестре РСХН». "
            "Поле можно вообще оставить пустым — тогда запрашиваются все ВСД хозяйствующего субъекта."
        )

    state.save_vetis_config()
    log_op(body.get("actor", ""), "Настройки Меркурия",
           f"контур: {'тестовый' if cfg['demo'] else 'боевой'}, "
           f"версия API: {cfg['apiVersion']}, площадок: {len(sites)}")
    return {"ok": True, "configured": vetis_client.configured(), "warnings": warnings}


@router.post("/test")
def test_connection():
    """Проверка подключения (пинга у ВетИС.API нет — дешёвый запрос, vetis_client.ping)."""
    r = vetis_client.ping()
    if r.get("ok"):
        return {"ok": True, "message": r.get("message", "Связь есть")}
    return {"ok": False, "error": r.get("error", "Не удалось подключиться")}


@router.get("/enterprises")
def enterprises():
    """Площадки для переключения в разделе ВСД — имя плюс GUID."""
    return {"ok": True, "rows": vetis_client.sites()}


# Синхронизация с «Меркурием» не чаще раза в час: каждая заявка — секунды.
SYNC_EVERY_MINUTES = 60

_sync_lock = cluster_lock("vsd-sync", reentrant=False)   # один на все процессы
# «Меркурий» обрабатывает заявку асинхронно: на большой период он не успевает
# ответить за время ожидания. Поэтому ВСД забираются окнами по WINDOW_DAYS
# дней (по дате оформления): свежее окно — сразу, более старые — следом.
WINDOW_DAYS = 7
_backfill_lock = threading.Lock()


def _windows(date_from: str = "", date_to: str = "") -> list:
    """Окна [(с, по)] от свежих к старым; без дат — вся глубина хранения."""
    today = date.today()
    try:
        d_to = min(today, date.fromisoformat(date_to[:10])) if date_to else today
    except ValueError:
        d_to = today
    try:
        d_from = date.fromisoformat(date_from[:10]) if date_from else today - timedelta(days=VSD_KEEP_DAYS)
    except ValueError:
        d_from = today - timedelta(days=VSD_KEEP_DAYS)
    d_from = max(d_from, today - timedelta(days=VSD_KEEP_DAYS))
    out = []
    end: date = d_to
    while end >= d_from:
        lo: date = end - timedelta(days=WINDOW_DAYS - 1)
        start: date = lo if lo > d_from else d_from
        out.append((start.isoformat(), end.isoformat()))
        end = start - timedelta(days=1)
    return out


def _fetch_window(site_guid: str, d1: str, d2: str) -> dict:
    r = vetis_client.get_vet_documents(enterprise_guid=site_guid, doc_type="PRODUCTIVE", status="CONFIRMED",
                                       date_from=d1, date_to=d2)
    if not r.get("ok"):
        return {"ok": False, "error": r.get("error", "")}
    saved = vsd_store.upsert(r["rows"], site_guid)
    return {"ok": True, "fetched": len(r["rows"]), "saved": saved}


def _sync(site_guid: str, windows: list | None = None, wait: float = 0) -> dict:
    """Забирает производственные оформленные ВСД площадки в базу окнами.

    Для ввода в оборот годятся только они. Отбора по дате выработки в «Меркурии»
    нет — берём по дате оформления. Успех — если загрузилось самое свежее окно;
    сбой более старых окон пишется в журнал и в ответ (warning).
    wait — сколько секунд ждать, если обновление уже идёт в другом потоке/процессе.
    """
    if not _sync_lock.acquire(blocking=wait > 0, timeout=wait if wait > 0 else -1):
        return {"ok": True, "skipped": True}
    try:
        windows = windows or _windows()
        fetched, errors = 0, []
        for i, (d1, d2) in enumerate(windows):
            r = _fetch_window(site_guid, d1, d2)
            if not r.get("ok"):
                log.warning("ВСД: окно %s…%s не загружено: %s", d1, d2, r.get("error", ""))
                if i == 0:
                    vsd_store.set_sync_error(str(r.get("error", "") or "нет ответа")[:300])
                    return {"ok": False, "error": r.get("error", "")}
                errors.append(f"{d1}…{d2}: {r.get('error', '')}")
                continue
            fetched += r["fetched"]
        removed = vsd_store.prune()
        vsd_store.mark_sync()
        vsd_store.set_sync_error("")
        _cand_cache.clear()
        _stamp[0] = 0.0
        log.info("ВСД: из «Меркурия» %d (окон %d), удалено устаревших %d%s", fetched, len(windows), removed,
                 f", ошибок окон: {len(errors)}" if errors else "")
        return {"ok": True, "fetched": fetched, "warning": "; ".join(errors)}
    finally:
        _sync_lock.release()


def _sync_all(windows: list | None = None, wait: float = 0) -> dict:
    """Обновление по всем заведённым площадкам."""
    last = {"ok": True, "fetched": 0}
    for site in vetis_client.sites():
        r = _sync(site["guid"], windows, wait)
        if not r.get("ok"):
            return r
        if r.get("skipped"):
            last["skipped"] = True
        if r.get("warning"):
            last["warning"] = r["warning"]
        last["fetched"] = last.get("fetched", 0) + r.get("fetched", 0)
    return last


def _sync_async(windows: list | None = None) -> None:
    """Фоновое обновление по всем площадкам."""
    threading.Thread(target=_sync_all, args=(windows,), daemon=True).start()


def _backfill_async() -> None:
    """Старые окна (дальше первой недели) — в фоне, после быстрого обновления."""
    if not _backfill_lock.acquire(blocking=False):
        return

    def run():
        try:
            _sync_all(_windows()[1:], wait=300)
        except Exception as e:  # noqa: BLE001
            log.warning("ВСД: догрузка старых окон не удалась: %s", e)
        finally:
            _backfill_lock.release()
    threading.Thread(target=run, daemon=True, name="vsd-backfill").start()


def start_vsd_sync() -> None:
    """Планировщик: раз в час обновляет ВСД по всем площадкам (вся глубина
    хранения окнами по неделе)."""
    def loop() -> None:
        # Не мешаем инициализации приложения.
        time.sleep(90)
        while True:
            try:
                if (is_leader() and vetis_client.configured()
                        and (vsd_store.sync_age_minutes() >= SYNC_EVERY_MINUTES or vsd_store.depth_changed())):
                    _sync_all()
            except Exception as e:  # noqa: BLE001 — поток не должен падать
                log.warning("ВСД: плановое обновление не удалось: %s", e)
            time.sleep(300)

    threading.Thread(target=loop, daemon=True, name="vsd-sync").start()


@router.get("/vsd")
def list_vsd(enterprise: str = "", date_from: str = "", date_to: str = ""):
    """Производственные оформленные ВСД из локальной базы.

    Даты — по дате выработки (как в таблице). Данные старше часа — фоновое обновление.
    """
    site = enterprise or vetis_client.current_site_guid()
    rows = vsd_store.select(site_guid=site, doc_type="PRODUCTIVE", status="CONFIRMED",
                            date_from=date_from, date_to=date_to)
    stale = vsd_store.sync_age_minutes() > SYNC_EVERY_MINUTES
    if stale and vetis_client.configured():
        _sync_async()
    return {"ok": True, "rows": rows, "count": len(rows),
            "lastSync": vsd_store.last_sync(), "syncing": stale}


def _norm_gtin(value: str) -> str:
    """GTIN к 14 цифрам с ведущими нулями («Меркурий» отдаёт 13)."""
    digits = "".join(ch for ch in (value or "") if ch.isdigit())
    return digits.zfill(14) if digits else ""


_UNIT_KG = {"кг": 1.0, "килограмм": 1.0, "kg": 1.0, "г": 0.001, "грамм": 0.001, "g": 0.001,
            "т": 1000.0, "тонна": 1000.0, "t": 1000.0}


def _volume(r: dict) -> tuple:
    """(количество, вид): вид "kg" — масса в кг, "pcs" — штуки, "" — не разобрано."""
    try:
        v = float(str(r.get("volume") or "").replace(",", ".").replace(" ", ""))
    except ValueError:
        return 0.0, ""
    unit = str(r.get("unit") or "").strip().lower().rstrip(".")
    if unit in _UNIT_KG:
        return v * _UNIT_KG[unit], "kg"
    if unit.startswith(("шт", "упак", "pcs")):
        return v, "pcs"
    return v, ""


# Кандидаты по (площадка, товар, дата) — подбор ВСД идёт для каждой карточки
# списка отчётов; база ВСД меняется раз в час (кэш сбрасывает _sync).
_cand_cache: dict = {}
_CAND_TTL = 120.0
_stamp = [0.0, ""]


def sync_stamp() -> str:
    """Время последней загрузки ВСД; читается из базы не чаще раза в 3 секунды
    (подбор ВСД идёт для сотен карточек за один запрос списка)."""
    now = time.monotonic()
    if now - _stamp[0] > 3:
        _stamp[0], _stamp[1] = now, vsd_store.last_sync()
    return _stamp[1]


def _norm_name(v: str) -> str:
    return " ".join(re.findall(r"[0-9a-zа-яё]+", str(v or "").lower().replace("ё", "е")))


def _same_product(vsd_name: str, card_name: str) -> bool:
    """ВСД без GTIN — сверка по наименованию с карточкой каталога."""
    a, b = _norm_name(vsd_name), _norm_name(card_name)
    if not a or not b:
        return False
    if a == b or (len(a) >= 12 and len(b) >= 12 and (a in b or b in a)):
        return True
    ta, tb = set(a.split()), set(b.split())
    return len(ta & tb) / max(1, len(ta | tb)) >= 0.8


def _candidates(gtin: str, day: str, enterprise: str = "") -> list:
    # Время последней загрузки в ключе: после обновления ВСД (по расписанию или
    # кнопкой — в любом процессе) кандидаты пересчитываются сразу.
    key = (gtin, day, enterprise, sync_stamp())
    hit = _cand_cache.get(key)
    now = time.monotonic()
    if hit and now - hit[0] < _CAND_TTL:
        return [dict(r) for r in hit[1]]
    card = next((c for c in state.catalog_db if _norm_gtin(c.get("gtin", "")) == gtin), None)
    card_name = (card or {}).get("name", "")
    rows = []
    for site in (vetis_client.sites() or [{"guid": enterprise}]):
        if enterprise and site.get("guid") != enterprise:
            continue
        for r in vsd_store.select(site_guid=site.get("guid", ""), doc_type="PRODUCTIVE",
                                  status="CONFIRMED", date_from=day, date_to=day):
            g = _norm_gtin(r.get("gtin", ""))
            if g == gtin:
                rows.append(r)
            elif not g and card_name and _same_product(r.get("product", ""), card_name):
                r["byName"] = True
                rows.append(r)
    if len(_cand_cache) > 2000:
        _cand_cache.clear()
    _cand_cache[key] = (now, rows)
    return [dict(r) for r in rows]


def prefetch_candidates(pairs) -> None:
    """Кандидаты ВСД сразу для многих (GTIN, дата выработки) — одним запросом к
    базе на площадку вместо запроса на каждую пару. Список отчётов валидации
    после загрузки ВСД подбирал их для сотен карточек по одной — долго."""
    want = {(_norm_gtin(g), str(d or "")[:10]) for g, d in pairs if g and d}
    if not want:
        return
    stamp, now = sync_stamp(), time.monotonic()
    todo = set()
    for g, d in want:
        hit = _cand_cache.get((g, d, "", stamp))
        if not (g and d and hit and now - hit[0] < _CAND_TTL):
            todo.add((g, d))
    todo = {(g, d) for g, d in todo if g and d}
    if len(todo) < 3:          # единицы — обычным путём
        return
    days = sorted({d for _g, d in todo})
    names = {}
    for c in state.catalog_db:
        ng = _norm_gtin(c.get("gtin", ""))
        if ng:
            names[ng] = c.get("name", "")
    found: dict = {k: [] for k in todo}
    for site in (vetis_client.sites() or [{"guid": ""}]):
        for r in vsd_store.select(site_guid=site.get("guid", ""), doc_type="PRODUCTIVE",
                                  status="CONFIRMED", date_from=days[0], date_to=days[-1]):
            d = str(r.get("productionDate") or "")[:10]
            g = _norm_gtin(r.get("gtin", ""))
            if g:
                if (g, d) in found:
                    found[(g, d)].append(r)
                continue
            for (wg, wd), lst in found.items():
                if wd == d and names.get(wg) and _same_product(r.get("product", ""), names[wg]):
                    lst.append(dict(r, byName=True))
    if len(_cand_cache) + len(found) > 2000:
        _cand_cache.clear()
    for (g, d), lst in found.items():
        _cand_cache[(g, d, "", stamp)] = (now, lst)


def match_rows(gtin: str, production_date: str, enterprise: str = "",
               weight_kg: float = 0.0, count: int = 0) -> list:
    """ВСД строго по GTIN (в ВСД без GTIN — по наименованию товара) и дате
    выработки. Если их несколько — первым идёт ближайший по объёму партии к
    массе (или количеству) отчёта."""
    want = _norm_gtin(gtin)
    day = (production_date or "")[:10]
    if not want or not day:
        return []
    rows = _candidates(want, day, enterprise)
    for r in rows:
        v, kind = _volume(r)
        target = weight_kg if kind == "kg" else count if kind == "pcs" else 0
        r["volumeKg"] = round(v, 3) if kind == "kg" else None
        r["diff"] = round(abs(v - target), 3) if target and kind else None
    if len(rows) > 1:
        # Сначала совпавшие по GTIN, затем — ближайшие по весу.
        rows.sort(key=lambda x: (bool(x.get("byName")), x["diff"] is None, x["diff"] or 0))
    return rows


@router.get("/sync-state")
def vsd_sync_state():
    """Когда последний раз обновлялись ВСД — страницы по нему перечитывают данные."""
    return {"ok": True, "lastSync": vsd_store.last_sync()}


@router.get("/vsd/match")
def match_vsd(gtin: str = "", production_date: str = "", enterprise: str = "",
              weight_kg: float = 0.0, count: int = 0):
    """Производственный ВСД для ввода в оборот — строго по GTIN и дате выработки;
    при нескольких — ближайший по весу (weight_kg) или количеству (count) первым."""
    rows = match_rows(gtin, production_date, enterprise, weight_kg, count)
    return {"ok": True, "rows": rows, "count": len(rows)}


@router.post("/vsd/refresh")
def refresh_vsd(body: dict = None):
    """Кнопка «Обновить»: сразу — последняя неделя (или выбранный период), более
    старые окна — следом в фоне. Если обновление уже идёт (по расписанию) —
    дождаться его, а не возвращать старые данные."""
    body = body or {}
    df, dt = str(body.get("date_from") or ""), str(body.get("date_to") or "")
    wins = _windows(df, dt) if (df or dt) else _windows()[:1]
    r = _sync_all(wins, wait=120)
    if not r.get("ok"):
        return {"ok": False, "error": r.get("error", "")}
    if not (df or dt):
        _backfill_async()
    site = str(body.get("enterprise") or "") or vetis_client.current_site_guid()
    rows = vsd_store.select(site_guid=site, doc_type="PRODUCTIVE", status="CONFIRMED", date_from=df, date_to=dt)
    return {"ok": True, "rows": rows, "count": len(rows), "lastSync": vsd_store.last_sync(),
            "fetched": r.get("fetched", 0), "busy": bool(r.get("skipped")), "warning": r.get("warning", "")}


# ── Проверка статуса ВСД и превышения объёмов (True API /api/v3/true-api/vsd/excess) ──
_excess_cache: dict = {}
_excess_lock = threading.Lock()
_EXCESS_TTL = 300


def check_vsd_excess(uuids: list) -> dict:
    """Статус ВСД в ГИС МТ (CONFIRMED / WITHDRAWN / ...) и флаг превышения объёмов."""
    norm, seen = [], set()
    for raw in uuids or []:
        u = str(raw or "").strip()
        if not u or u == "-" or not _GUID_RE.match(u):
            continue
        k = u.lower()
        if k not in seen:
            seen.add(k)
            norm.append(u)
    if not norm:
        return {"ok": True, "items": {}}

    now = time.monotonic()
    items: dict = {}
    todo = []
    with _excess_lock:
        for u in norm:
            hit = _excess_cache.get(u.lower())
            if hit and now - hit[0] < _EXCESS_TTL:
                items[u] = hit[1]
            else:
                todo.append(u)

    err = ""
    for i in range(0, len(todo), 100):
        chunk = todo[i:i + 100]
        r = true_api_call("POST", "/api/v3/true-api/vsd/excess",
                          body={"vsdList": chunk},
                          extra_headers={"X-Source-App": "TAPI"})
        if not r.get("ok"):
            err = str(r.get("error") or "Не удалось проверить ВСД в ГИС МТ")
            log.warning("vsd/excess: %s", err)
            continue
        results = (r.get("data") or {}).get("results") or []
        with _excess_lock:
            if len(_excess_cache) > 2000:
                _excess_cache.clear()
            for row in results:
                if not isinstance(row, dict):
                    continue
                vid = str(row.get("vsd") or "").strip()
                if not vid:
                    continue
                rec = {
                    "vsd": vid,
                    "vsdStatus": str(row.get("vsdStatus") or ""),
                    "productGroup": str(row.get("productGroup") or ""),
                    "gtin": str(row.get("gtin") or ""),
                    "isOverproduction": bool(row.get("isOverproduction")),
                    "overproductionPercent": row.get("overproductionPercent"),
                }
                _excess_cache[vid.lower()] = (now, rec)
                items[vid] = rec
    return {"ok": not err or bool(items), "items": items, "error": err}


@router.post("/vsd/excess")
def check_vsd_excess_api(body: dict = None):
    body = body or {}
    return check_vsd_excess(body.get("uuids") or [])
