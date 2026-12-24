"""Партионный учёт «Честного знака»: номера партий (batchNumber) для отчёта о нанесении.

Номер генерируется в ГИС МТ (/generate) или резервируется свой (/reserve), True API п. 4.4.
Формат: 14 цифр GTIN + 6 цифр даты ГГММДД + серия 1–12 символов. Лимиты: 50 за запрос,
резерв ≤ 1000, удалить из резерва — только через поддержку ЦРПТ; проверяем заранее.
"""
from __future__ import annotations

import re
import threading
import time
from datetime import date

from fastapi import APIRouter
from fastapi.responses import JSONResponse

from app.core.cluster import is_leader
from app.core.db import cluster_lock
from app.core.fastjson import FastRoute
from app.core import party_store
from app.core.marking_rules import BATCH_SELF_GROUPS, PARTY_NUMBER_GROUPS, PG_NAMES
from app.core.logging_setup import get_logger
from app.core.oplog import log_op
from app.services.suz_client import true_api_call
from app.stores import state

log = get_logger("sglmark.party")

router = APIRouter(route_class=FastRoute, prefix="/api/party-numbers", tags=["party-numbers"])

# Группа по умолчанию — первая из поддержанных ЦРПТ.
PARTY_PG = PARTY_NUMBER_GROUPS[0]

# Максимум партий в одном запросе (generate и reserve).
MAX_PER_REQUEST = 50

# Предельный размер резерва на участника оборота.
RESERVE_LIMIT = 1000

# Номер партии целиком: 14 цифр GTIN + 6 цифр даты + серия 1..12 символов.
_PARTY_RE = re.compile(r"^\d{20}[0-9A-Za-z/.,\-]{1,12}$")


def _pg_for_gtin(gtin: str, fallback: str = "") -> str:
    """Товарная группа GTIN из карточки каталога.

    ГИС МТ сверяет pg с группой самого GTIN и иначе отвечает HTTP 400.
    """
    g = (gtin or "").strip()
    if not g:
        return fallback
    card = next((c for c in state.catalog_db if c.get("gtin") == g), None)
    return (card or {}).get("productGroup") or fallback


def _pg_error(pg: str) -> str:
    """Текст отказа по товарной группе (с русскими названиями групп)."""
    allowed = ", ".join(f"«{PG_NAMES.get(a, a)}»" for a in PARTY_NUMBER_GROUPS)
    picked = PG_NAMES.get(pg, pg)
    return f"Партионный учёт доступен только для {allowed}, а выбрано «{picked}»"


def _valid_party_number(value: str) -> bool:
    """Проверка формата номера партии (длина 21..32 следует из шаблона)."""
    return bool(_PARTY_RE.fullmatch(value or ""))


def _iso_production_date(raw: str) -> str:
    """Дата производства в формате ГИС МТ yyyy-MM-ddTHH:mm:ss.SSSZ.

    Из «2026-09-15» дописываем нулевое время: на номер оно не влияет, формат строгий.
    """
    s = (raw or "").strip()
    if not s:
        return ""
    if "T" in s:
        return s if s.endswith("Z") else s + "Z"
    try:
        d = date.fromisoformat(s)
    except ValueError:
        return ""
    return f"{d.isoformat()}T00:00:00.000Z"


def _party_date_matches(party_number: str, production_date: str) -> bool:
    """Совпадает ли дата внутри номера партии с датой производства.

    ГИС МТ проверяет это сама; у себя — чтобы ошибка всплыла до подписи.
    """
    if len(party_number) < 20:
        return False
    try:
        d = date.fromisoformat((production_date or "")[:10])
    except ValueError:
        return False
    return party_number[14:20] == d.strftime("%y%m%d")


def _parse_reserved(data: dict) -> list:
    """Разбор ответа /party-numbers/list (группа приходит как «pg» или «productGroups»)."""
    rows = []
    for item in ((data or {}).get("partyNumberInfo") or []):
        if not isinstance(item, dict):
            continue
        groups = item.get("productGroups") or item.get("pg") or []
        if isinstance(groups, str):
            groups = [groups]
        rows.append({
            "partyNumber": item.get("partyNumber", ""),
            "gtin": item.get("gtin", ""),
            "productGroups": groups,
            "createdDateTime": item.get("createdDateTime", ""),
            "productionDate": item.get("productionDate", ""),
            # Срок действия, если ГИС МТ его отдаёт (поле зависит от версии API).
            "expirationDate": item.get("expirationDate") or item.get("expireDate") or item.get("validTo") or "",
        })
    return rows


def _fetch_reserved() -> dict:
    """Список зарезервированных партий из ГИС МТ.

    Без pg метод отдаёт не все группы, поэтому дозапрашиваем по каждой и
    склеиваем по номеру партии (в пределах лимита 10 запросов/с).
    """
    first = true_api_call("GET", "/api/v3/true-api/party-numbers/list")
    if not first.get("ok"):
        return {"ok": False, "error": first.get("error", "")}

    seen, rows = set(), []
    for row in _parse_reserved(first.get("data") or {}):
        if row["partyNumber"] and row["partyNumber"] not in seen:
            seen.add(row["partyNumber"])
            rows.append(row)

    for pg in PARTY_NUMBER_GROUPS:
        r = true_api_call("GET", "/api/v3/true-api/party-numbers/list", params={"pg": pg})
        if not r.get("ok"):
            continue
        for row in _parse_reserved(r.get("data") or {}):
            n = row["partyNumber"]
            if n and n not in seen:
                seen.add(n)
                if not row["productGroups"]:
                    row["productGroups"] = [pg]
                rows.append(row)

    # Свежие партии сверху.
    rows.sort(key=lambda x: x.get("createdDateTime", ""), reverse=True)
    return {"ok": True, "rows": rows}


def _with_names(rows: list) -> list:
    """Подставляет наименование товара из каталога к каждой партии."""
    for row in rows:
        row["name"] = state.catalog_name(row.get("gtin", ""), "")
    return rows


# Резерв хранится в базе и обновляется из ГИС МТ раз в сутки, после
# генерации/резервирования и по кнопке «Обновить».
SYNC_EVERY_MINUTES = 24 * 60

_sync_lock = cluster_lock("party-sync", reentrant=False)   # один на все процессы


def _sync() -> dict:
    """Забирает резерв из ГИС МТ и приводит к нему таблицу в базе."""
    if not _sync_lock.acquire(blocking=False):
        return {"ok": True, "skipped": True}
    try:
        r = _fetch_reserved()
        if not r.get("ok"):
            log.warning("Партии: обновление из ГИС МТ не удалось: %s", r.get("error", ""))
            return {"ok": False, "error": r.get("error", "")}
        saved, removed = party_store.replace_all(r["rows"])
        party_store.mark_sync()
        log.info("Партии: из ГИС МТ %d, записано %d, удалено %d", len(r["rows"]), saved, removed)
        return {"ok": True, "fetched": len(r["rows"])}
    finally:
        _sync_lock.release()


def _sync_async() -> None:
    threading.Thread(target=_sync, daemon=True).start()


def start_party_sync() -> None:
    """Планировщик: раз в сутки обновляет резерв номеров партий в базе."""
    def loop() -> None:
        time.sleep(120)
        while True:
            try:
                if is_leader() and party_store.sync_age_minutes() >= SYNC_EVERY_MINUTES:
                    _sync()
            except Exception as e:  # noqa: BLE001 — поток не должен падать
                log.warning("Партии: плановое обновление не удалось: %s", e)
            time.sleep(600)

    threading.Thread(target=loop, daemon=True, name="party-sync").start()


@router.get("")
def list_party_numbers(refresh: bool = False):
    """Зарезервированные номера партий и остаток резерва — из базы.

    refresh=true или первый запуск — сначала синхронизация с ГИС МТ.
    """
    if refresh or not party_store.last_sync():
        r = _sync()
        if not r.get("ok") and not party_store.count():
            return JSONResponse({"ok": False, "error": r.get("error", "")}, 200)
    elif party_store.sync_age_minutes() >= SYNC_EVERY_MINUTES:
        _sync_async()
    rows = _with_names(party_store.select_all())
    return {
        "ok": True,
        "rows": rows,
        "used": len(rows),
        "limit": RESERVE_LIMIT,
        "free": max(0, RESERVE_LIMIT - len(rows)),
        "maxPerRequest": MAX_PER_REQUEST,
        "lastSync": party_store.last_sync(),
    }


@router.post("/generate")
def generate_party_numbers(body: dict):
    """Сгенерировать номера партий в ГИС МТ (True API, п. 4.4.1).

    Тело: {"gtin", "productionDate": "YYYY-MM-DD", "count"} или {"items": [...]}.
    """
    items = body.get("items")
    if not isinstance(items, list) or not items:
        items = [body]

    payload, total, groups = [], 0, set()
    for it in items:
        if not isinstance(it, dict):
            continue
        gtin = str(it.get("gtin") or "").strip()
        if not re.fullmatch(r"\d{14}", gtin):
            return {"ok": False, "error": f"GTIN должен состоять из 14 цифр (получено: «{gtin}»)"}
        groups.add(_pg_for_gtin(gtin, str(body.get("pg") or "").strip()))
        prod = _iso_production_date(str(it.get("productionDate") or ""))
        if not prod:
            return {"ok": False, "error": f"Укажите дату производства для товара {gtin}"}
        try:
            count = int(it.get("count") or 0)
        except (TypeError, ValueError):
            count = 0
        if count < 1:
            return {"ok": False, "error": f"Количество партий для товара {gtin} должно быть от 1"}
        if count > MAX_PER_REQUEST:
            return {"ok": False, "error": f"За один запрос можно сгенерировать не более {MAX_PER_REQUEST} партий"}
        total += count
        payload.append({"gtin": gtin, "productionDate": prod, "count": count})

    if not payload:
        return {"ok": False, "error": "Не указано, какие партии генерировать"}

    groups.discard("")
    if len(groups) > 1:
        # pg в теле один на весь запрос.
        return {"ok": False, "error": "Товары в запросе относятся к разным товарным группам — "
                                      "сгенерируйте партии по каждой отдельно"}
    pg = next(iter(groups), "") or PARTY_PG
    if pg not in PARTY_NUMBER_GROUPS:
        return {"ok": False, "error": _pg_error(pg)}
    if total > MAX_PER_REQUEST:
        return {"ok": False, "error": f"Суммарно за один запрос — не более {MAX_PER_REQUEST} партий (запрошено {total})"}

    # Место в резерве — до отправки: удалить партию можно только через поддержку ЦРПТ.
    current = _fetch_reserved()
    if current["ok"]:
        free = RESERVE_LIMIT - len(current["rows"])
        if total > free:
            return {"ok": False, "error": f"В резерве осталось мест: {free}. "
                                          f"Удалить партии из резерва можно только через поддержку ЦРПТ."}

    r = true_api_call("POST", "/api/v3/true-api/party-numbers/generate",
                      body={"pg": pg, "partyNumberInfo": payload})
    if not r.get("ok"):
        return {"ok": False, "error": r.get("error", "")}
    data = r.get("data") or {}
    created = [x for x in (data.get("partyNumberInfo") or []) if isinstance(x, dict)]
    if data.get("errorMessage"):
        # При частичной неудаче метод отвечает 200 с ошибкой в теле.
        return {"ok": False, "error": data["errorMessage"], "created": created}
    names = ", ".join(sorted({state.catalog_name(x.get("gtin", ""), x.get("gtin", "")) for x in created})) or "—"
    log_op(body.get("actor", ""), "Генерация номеров партий",
           f"{names}: {len(created)} партий (ГИС МТ)")
    _sync()   # новые номера — сразу в базу (синхронно: список ниже сразу их покажет)
    return {"ok": True, "created": _with_names(created), "count": len(created)}


@router.post("/reserve")
def reserve_party_numbers(body: dict):
    """Зарезервировать собственные номера партий (True API, п. 4.4.2).

    Формат проверяем сами: ГИС МТ не говорит, какой из номеров неверен.
    """
    raw = body.get("partyNumber")
    if isinstance(raw, str):
        # Текст из поля: делим по пробелам и «;» (запятая допустима в номере).
        raw = [p for p in re.split(r"[\s;]+", raw) if p]
    numbers = [str(x).strip() for x in (raw or []) if str(x).strip()]
    if not numbers:
        return {"ok": False, "error": "Укажите хотя бы один номер партии"}
    if len(numbers) > MAX_PER_REQUEST:
        return {"ok": False, "error": f"За один запрос можно зарезервировать не более {MAX_PER_REQUEST} номеров"}

    bad = [n for n in numbers if not _valid_party_number(n)]
    if bad:
        return {"ok": False, "error": "Не соответствуют формату (14 цифр GTIN + 6 цифр даты ГГММДД + "
                                      f"серия 1–12 символов): {', '.join(bad[:5])}"
                                      + (f" и ещё {len(bad) - 5}" if len(bad) > 5 else "")}
    dupes = {n for n in numbers if numbers.count(n) > 1}
    if dupes:
        return {"ok": False, "error": f"Повторяются в списке: {', '.join(sorted(dupes)[:5])}"}

    # Группа — по GTIN из первых 14 цифр номера.
    groups = {_pg_for_gtin(n[:14], str(body.get("pg") or "").strip()) for n in numbers}
    groups.discard("")
    if len(groups) > 1:
        return {"ok": False, "error": "Номера относятся к товарам из разных товарных групп — "
                                      "зарезервируйте их отдельными списками"}
    pg = next(iter(groups), "") or PARTY_PG
    if pg not in PARTY_NUMBER_GROUPS:
        return {"ok": False, "error": _pg_error(pg)}

    current = _fetch_reserved()
    if current["ok"]:
        free = RESERVE_LIMIT - len(current["rows"])
        if len(numbers) > free:
            return {"ok": False, "error": f"В резерве осталось мест: {free}. "
                                          f"Удалить партии из резерва можно только через поддержку ЦРПТ."}
        already = {row["partyNumber"] for row in current["rows"]} & set(numbers)
        if already:
            return {"ok": False, "error": f"Уже в резерве: {', '.join(sorted(already)[:5])}"}

    r = true_api_call("POST", "/api/v3/true-api/party-numbers/reserve",
                      body={"pg": pg, "partyNumber": numbers})
    if not r.get("ok"):
        return {"ok": False, "error": r.get("error", "")}
    data = r.get("data") or {}
    if data.get("errorMessage"):
        bad_result = (data.get("errorResult") or {}).get("partyNumber") or []
        suffix = f": {', '.join(map(str, bad_result[:5]))}" if bad_result else ""
        return {"ok": False, "error": f"{data['errorMessage']}{suffix}"}
    created = [x for x in (data.get("partyNumberInfo") or []) if isinstance(x, dict)]
    names = ", ".join(sorted({state.catalog_name(x.get("gtin", ""), x.get("gtin", "")) for x in created})) or "—"
    log_op(body.get("actor", ""), "Резервирование номеров партий",
           f"{names}: {len(created) or len(numbers)} партий")
    _sync()   # новые номера — сразу в базу (синхронно: список ниже сразу их покажет)
    return {"ok": True, "created": _with_names(created), "count": len(created) or len(numbers)}


@router.post("/check")
def check_party_number(body: dict):
    """Проверка номера партии перед отчётом о нанесении: формат, GTIN, дата, наличие в резерве."""
    number = str(body.get("partyNumber") or "").strip()
    production_date = str(body.get("productionDate") or "").strip()
    gtin = str(body.get("gtin") or "").strip()
    if not number:
        return {"ok": True, "valid": True, "warnings": []}
    if not _valid_party_number(number):
        return {"ok": True, "valid": False,
                "error": "Неверный формат: нужно 14 цифр GTIN + 6 цифр даты ГГММДД + серия 1–12 символов"}
    warnings = []
    if production_date and not _party_date_matches(number, production_date):
        return {"ok": True, "valid": False,
                "error": "Дата производства в номере партии не совпадает с датой производства в отчёте — "
                         "ГИС МТ отклонит такой отчёт"}
    if gtin and not number.startswith(gtin):
        return {"ok": True, "valid": False,
                "error": f"Номер партии начинается с чужого GTIN (в отчёте {gtin})"}
    # Мясные изделия: резерва нет, номер собирает участник — проверяем только формат.
    pg = str(body.get("pg") or "").strip() or _pg_for_gtin(gtin)
    if pg in BATCH_SELF_GROUPS:
        return {"ok": True, "valid": True, "warnings": warnings}
    # Проверяем сначала локальный резерв (без лишнего сетевого запроса).
    local_nums = {row["partyNumber"] for row in party_store.select_all()}
    if number in local_nums:
        return {"ok": True, "valid": True, "warnings": warnings, "source": "reserve"}

    # Официальный метод True API v770.0: проверка по реестру выпущенных партий.
    r = true_api_call("POST", "/api/v3/true-api/party-numbers/check", body={"partyNumbers": [number]})
    if r.get("ok"):
        info_list = (r.get("data") or {}).get("partyNumberInfo") or []
        item = next((x for x in info_list if isinstance(x, dict) and x.get("partyNumber") == number), None)
        if item:
            err_code = item.get("errorCode")
            if not err_code:
                return {
                    "ok": True, "valid": True, "warnings": warnings, "source": "registry",
                    "info": {
                        "gtin": item.get("gtin", ""),
                        "productionDate": item.get("productionDate", ""),
                        "expirationDate": item.get("expirationDate", ""),
                        "productGroup": item.get("productGroup", ""),
                        "productionVsd": item.get("productionVsd", ""),
                    },
                }
            if err_code == 422:
                return {"ok": True, "valid": True, "warnings": warnings, "source": "reserve"}
            if err_code == 404:
                reserved = _fetch_reserved()
                if reserved["ok"] and number in {row["partyNumber"] for row in reserved["rows"]}:
                    return {"ok": True, "valid": True, "warnings": warnings, "source": "reserve"}
                warnings.append("Партия не найдена ни в резерве, ни в реестре ГИС МТ — проверьте номер")
                return {"ok": True, "valid": True, "warnings": warnings, "notFound": True}

    # Мягкий фолбэк при недоступности /check: сверяем с резервом.
    reserved = _fetch_reserved()
    if reserved["ok"] and number not in {row["partyNumber"] for row in reserved["rows"]}:
        warnings.append("Номер не найден в резерве ГИС МТ — при отправке отчёта он будет проверен по реестру партий")
    return {"ok": True, "valid": True, "warnings": warnings}
