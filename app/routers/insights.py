"""Аналитика: /api/insights/dashboard — главная администратора;
/api/insights/consumption — расход кодов по товарам за N дней.
События — app/core/km_events.py. Проверка кода маркировки в ГИС МТ —
app/services/cis_info.py (/api/suz/cises/info).
"""
from __future__ import annotations

import threading
import time
from datetime import datetime, timedelta

from fastapi import APIRouter, Query
from sqlalchemy import text as _sql
from sqlalchemy.exc import SQLAlchemyError

from app.core.fastjson import FastRoute, loads as _jloads
from app.core import km_events, unit_mass
from app.core.authz import require_role
from app.core.config import TZ
from app.core.db import db_read
from app.services.doc_link import km_key
from app.stores import state

router = APIRouter(route_class=FastRoute)

_FINAL_BAD = ("REJECTED", "ERROR", "FAILED", "CANCELLED", "CHECKED_NOT_OK", "PARSE_ERROR")


def _today() -> datetime:
    return datetime.now(TZ)


def _card(gtin: str) -> dict:
    return next((c for c in state.catalog_db if c.get("gtin") == gtin), None) or {}


# ───────────────────────────── ряды по дням ──
def _days(n: int) -> list[str]:
    t = _today().date()
    return [(t - timedelta(days=i)).isoformat() for i in range(n - 1, -1, -1)]


def _day_of(iso: str) -> str:
    """Местный день по ISO-времени (отчёты валидации из браузера — в UTC)."""
    s = str(iso or "")
    if len(s) > 10 and ("Z" in s or "+" in s[10:] or s[10:].count("-")):
        try:
            return datetime.fromisoformat(s.replace("Z", "+00:00")).astimezone(TZ).date().isoformat()
        except ValueError:
            pass
    return s[:10]


def _is_fixed(gtin: str, has_weight: bool) -> bool:
    """Товар с фиксированным весом (штучный) — по карточке; карточки нет —
    по коду: вес в коде (AI 3103) — переменный."""
    gt = unit_mass.goods_type(gtin)
    if gt:
        return gt == "unit"
    return not has_weight


def _row_mass(r: dict) -> tuple:
    """(граммы, фиксированный ли вес) строки отчёта валидации."""
    try:
        w = int(float(r.get("weight") or 0))
    except (TypeError, ValueError):
        w = 0
    gtin = r.get("gtin") or unit_mass.gtin_of(r.get("scanned") or r.get("code") or "")
    fixed = _is_fixed(gtin, bool(w))
    return (w or (int(unit_mass.unit_g(gtin)) if fixed else 0)), fixed


def _row_weight_g(r: dict) -> int:
    """Масса строки отчёта валидации, г: из кода/весов, у штучного — из карточки."""
    try:
        w = int(float(r.get("weight") or 0))
    except (TypeError, ValueError):
        w = 0
    if w:
        return w
    gtin = r.get("gtin") or unit_mass.gtin_of(r.get("scanned") or r.get("code") or "")
    return int(unit_mass.unit_g(gtin))


_CONS_TTL = 20.0
_cons_cache: dict[int, tuple[float, dict]] = {}
_cons_lock = threading.Lock()


@router.get("/api/insights/consumption")
def consumption(days: int = Query(7, ge=1, le=90)):
    """Сколько кодов ушло на весы и на принтер — по товарам и дням (с коротким кэшем)."""
    now = time.monotonic()
    hit = _cons_cache.get(days)
    if hit and now - hit[0] < _CONS_TTL:
        return hit[1]
    with _cons_lock:
        hit = _cons_cache.get(days)
        if hit and time.monotonic() - hit[0] < _CONS_TTL:
            return hit[1]
        ds = _days(days)
        idx = {d: i for i, d in enumerate(ds)}
        since = ds[0]
        out: dict[str, list[int]] = {}
        for ev in ("scale_up", "print"):
            for r in km_events.daily(ev, since):
                pos = idx.get(r["day"])
                if pos is not None:
                    arr = out.setdefault(r["gtin"], [0] * len(ds))
                    arr[pos] += r["n"]
        res = {"days": ds, "items": out}
        if len(_cons_cache) > 16:
            _cons_cache.clear()
        _cons_cache[days] = (time.monotonic(), res)
        return res


def _compute_series(ds: list) -> dict:
    """Ряды по дням ds: заказано, выдано, выгружено, нанесено, проверено,
    масса по валидации."""
    idx = {d: i for i, d in enumerate(ds)}
    z = lambda: [0] * len(ds)  # noqa: E731
    ordered, issued, downloaded, applied = z(), z(), z(), z()

    # Заказано: заказы в списке; их могли удалить — тогда счётчик по дням
    # (orders_daily) и коды в остатке по дате заказа. По дню берём большее.
    for o in state.orders_db:
        i = idx.get(_day_of(o.get("createdAt") or o.get("created") or o.get("date")))
        if i is not None:
            try:
                ordered[i] += int(o.get("quantity") or len(o.get("codes") or []) or 0)
            except (TypeError, ValueError):
                ordered[i] += len(o.get("codes") or [])
    try:
        from app.core.config import ORDERS_DAILY_F
        from app.core.db import load as _db_load
        led = _db_load(ORDERS_DAILY_F, {}) or {}
        pool_by_day = {}
        # noinspection PyTypeChecker
        with db_read() as conn:
            for d, n in conn.execute(_sql("SELECT substr(ordered_at, 1, 10) AS d, SUM(avail + reserved) "
                                          "FROM pool_batches WHERE ordered_at >= :s GROUP BY d"),
                                     {"s": ds[0]}).fetchall():
                pool_by_day[str(d)] = int(n or 0)
        for d, i in idx.items():
            ordered[i] = max(ordered[i], int((led or {}).get(d) or 0), pool_by_day.get(d, 0))
    except (SQLAlchemyError, TypeError, ValueError, AttributeError):
        pass
    for ev in ("scale_up", "print"):
        for r in km_events.daily(ev, ds[0]):
            i = idx.get(r["day"])
            if i is not None:
                issued[i] += r["n"]
    # Выгрузки: из журнала событий и самих выгрузок (хранится 50) — большее.
    ev_down = z()
    for r in km_events.daily("scale_down", ds[0]):
        i = idx.get(r["day"])
        if i is not None:
            ev_down[i] += r["n"]
    st_down = z()
    for d in state.downloads_db:
        i = idx.get(_day_of(d.get("createdAt")))
        if i is not None:
            st_down[i] += int(d.get("count") or 0)
    for i in range(len(ds)):
        downloaded[i] = max(ev_down[i], st_down[i])

    # «Проверено» и масса — только по сохранённым отчётам валидации.
    # Масса — отдельно товары с фиксированным и с переменным весом.
    st_fix, st_var, st_chk = [0.0] * len(ds), [0.0] * len(ds), z()
    for sv in state.val_sessions:
        i = idx.get(_day_of(sv.get("date") or sv.get("createdAt")))
        if i is None:
            continue
        rows_v = sv.get("report") or []
        if rows_v:
            for rr in rows_v:
                if rr.get("scanned"):
                    st_chk[i] += 1
                    g, fixed = _row_mass(rr)
                    if fixed:
                        st_fix[i] += g / 1000
                    else:
                        st_var[i] += g / 1000
        else:
            st_chk[i] += int(sv.get("okCount") or 0)
            try:
                kg = float(sv.get("totalWgtKg") or 0)
            except (TypeError, ValueError):
                kg = 0.0
            gt = str(sv.get("gtin") or "")
            if _is_fixed(gt, not unit_mass.goods_type(gt)):
                st_fix[i] += kg
            else:
                st_var[i] += kg
    # Отчёты валидации хранятся DATA_RETENTION_DAYS; за более старые дни — итоги
    # по дням (km_daily, событие val). По дню берём источник с большей массой.
    ev_chk, ev_fix, ev_var = z(), [0.0] * len(ds), [0.0] * len(ds)
    for r in km_events.daily("val", ds[0]):
        i = idx.get(r["day"])
        if i is not None:
            ev_chk[i] += r["n"]
            if _is_fixed(r["gtin"], r["weight"] > 0):
                ev_fix[i] += max(r["weight"], r["n"] * unit_mass.unit_g(r["gtin"])) / 1000
            else:
                ev_var[i] += r["weight"] / 1000
    checked = [max(a, b) for a, b in zip(st_chk, ev_chk)]
    val_fix, val_var = [], []
    for i in range(len(ds)):
        use_st = st_fix[i] + st_var[i] >= ev_fix[i] + ev_var[i]
        val_fix.append(round(st_fix[i] if use_st else ev_fix[i], 3))
        val_var.append(round(st_var[i] if use_st else ev_var[i], 3))
    val_kg = [round(a + b, 3) for a, b in zip(val_fix, val_var)]
    # noinspection PyTypeChecker
    with db_read() as conn:
        rows = conn.execute(_sql("SELECT created_at, data FROM doc_history WHERE kind = 'util' AND created_at >= :s"),
                            {"s": ds[0]}).fetchall()
    for r in rows:
        i = idx.get(_day_of(r[0]))
        try:
            rec = _jloads(r[1])
        except (TypeError, ValueError):
            rec = {}
        if i is not None:
            applied[i] += int(rec.get("count") or 0)
    ev_util = z()
    for r in km_events.daily("util", ds[0]):
        i = idx.get(r["day"])
        if i is not None:
            ev_util[i] += r["n"]
    applied = [max(a, b) for a, b in zip(applied, ev_util)]
    # Ввод в оборот: документы и журнал событий — большее за день.
    circ, ev_circ = z(), z()
    # noinspection PyTypeChecker
    with db_read() as conn:
        rows_c = conn.execute(_sql("SELECT created_at, data FROM doc_history WHERE kind = 'circ' AND created_at >= :s"),
                              {"s": ds[0]}).fetchall()
    for r in rows_c:
        i = idx.get(_day_of(r[0]))
        if i is None:
            continue
        try:
            rec = _jloads(r[1])
        except (TypeError, ValueError):
            rec = {}
        if str(rec.get("status") or "").upper() in _FINAL_BAD:
            continue
        circ[i] += int(rec.get("count") or 0)
    for r in km_events.daily("circ", ds[0]):
        i = idx.get(r["day"])
        if i is not None:
            ev_circ[i] += r["n"]
    circ = [max(a, b) for a, b in zip(circ, ev_circ)]
    return {"ordered": ordered, "issued": issued, "downloaded": downloaded, "applied": applied, "circ": circ,
            "checked": checked, "valKg": val_kg, "valKgFix": val_fix, "valKgVar": val_var}


def _range_days(date_from: str, date_to: str, days: int) -> list:
    """Дни графика: заданный вручную период (с … по …) или N последних дней."""
    if date_from and date_to:
        try:
            d1 = datetime.fromisoformat(date_from[:10]).date()
            d2 = datetime.fromisoformat(date_to[:10]).date()
            if d1 > d2:
                d1, d2 = d2, d1
            d1 = max(d1, d2 - timedelta(days=365))
            return [(d1 + timedelta(days=i)).isoformat() for i in range((d2 - d1).days + 1)]
        except ValueError:
            pass
    return _days(days)


def _breakdown(ds: list) -> dict:
    """Разбивка за период по товарам: выдано (весы + принтер), проверено и масса
    (по сохранённым отчётам валидации)."""
    days = set(ds)
    by: dict = {}

    def row(gt):
        if gt not in by:
            c = _card(gt)
            by[gt] = {"gtin": gt, "name": c.get("name", "") or gt, "productGroup": c.get("productGroup", ""),
                      "issued": 0, "checked": 0, "kg": 0.0}
        return by[gt]

    for ev in ("scale_up", "print"):
        for r in km_events.daily(ev, ds[0]):
            if r["day"] in days and r["gtin"]:
                row(r["gtin"])["issued"] += r["n"]
    st_chk, st_kg = {}, {}
    for sv in state.val_sessions:
        if _day_of(sv.get("date") or sv.get("createdAt")) not in days:
            continue
        for rr in sv.get("report") or []:
            if not rr.get("scanned"):
                continue
            k = km_key(rr.get("scanned") or rr.get("code"))
            g = k[2:16] if k else (rr.get("gtin") or "")
            if not g:
                continue
            st_chk[g] = st_chk.get(g, 0) + 1
            st_kg[g] = st_kg.get(g, 0.0) + _row_weight_g(rr) / 1000
    # Старше срока хранения отчётов — из итогов по дням; по товару берём большее.
    ev_chk, ev_kg = {}, {}
    for r in km_events.daily("val", ds[0]):
        if r["day"] in days and r["gtin"]:
            ev_chk[r["gtin"]] = ev_chk.get(r["gtin"], 0) + r["n"]
            ev_kg[r["gtin"]] = ev_kg.get(r["gtin"], 0.0) + r["weight"] / 1000
    for g in set(st_chk) | set(ev_chk):
        x = row(g)
        x["checked"] = max(st_chk.get(g, 0), ev_chk.get(g, 0))
        x["kg"] = round(max(st_kg.get(g, 0.0), ev_kg.get(g, 0.0)), 3)
    return {"items": sorted(by.values(), key=lambda v: -(v["issued"] + v["checked"]))}


# Сводка главной считается по всем отчётам, выгрузкам и документам — это
# самый тяжёлый запрос программы. Несколько открытых главных (админы,
# обновление по таймеру) получают один и тот же расчёт: он живёт _DASH_TTL
# секунд, а одновременные запросы ждут один расчёт, а не считают каждый свой.
_DASH_TTL = 15.0
_dash_cache: dict = {}
_dash_locks: dict = {}
_dash_guard = threading.Lock()


@router.get("/api/insights/dashboard")
def dashboard(actor: str = Query(""), days: int = Query(14, ge=1, le=366),
              date_from: str = Query("", alias="from"), date_to: str = Query("", alias="to")):
    require_role(actor, "admin")
    ds = _range_days(date_from, date_to, days)
    key = (ds[0], ds[-1], len(ds), _today().date().isoformat())
    hit = _dash_cache.get(key)
    if hit and time.monotonic() - hit[0] < _DASH_TTL:
        return hit[1]
    with _dash_guard:
        lk = _dash_locks.setdefault(key, threading.Lock())
    with lk:
        hit = _dash_cache.get(key)
        if hit and time.monotonic() - hit[0] < _DASH_TTL:
            return hit[1]
        res = _dashboard(ds)
        with _dash_guard:
            if len(_dash_cache) > 32:
                _dash_cache.clear()
                _dash_locks.clear()
            _dash_cache[key] = (time.monotonic(), res)
        return res


def _dashboard(ds: list) -> dict:
    ser = _compute_series(ds)
    today_iso = _today().date().isoformat()
    tod = ser if ds[-1] == today_iso else _compute_series([today_iso])
    t_issued, t_down, t_chk, t_kg = tod["issued"][-1], tod["downloaded"][-1], tod["checked"][-1], tod["valKg"][-1]
    days = len(ds)

    # Плитки и «требует внимания» — из той же сводки, что видит «Остаток КМ».
    from app.routers.pool import pool_summary
    summary = pool_summary(user_id="", role="admin")
    rows_s = summary if isinstance(summary, list) else (summary.get("items") or [])
    total_codes = sum(int(x.get("count") or 0) for x in rows_s)
    below = [x for x in rows_s if int(x.get("count") or 0) < (int(x.get("minStock") or 0) or 500)]
    expiring = [x for x in rows_s if int(x.get("expiringCount") or 0) > 0]
    unproc = [d for d in state.downloads_db if not d.get("processed")]
    val_today = [s for s in state.val_sessions if _day_of(s.get("date") or s.get("createdAt")) == today_iso]
    # noinspection PyTypeChecker
    with db_read() as conn:
        pend = conn.execute(_sql("SELECT kind, COUNT(*) FROM doc_history WHERE status IN "
                                 "('PENDING','SENT','IN_PROGRESS','CHECKING','') GROUP BY kind")).fetchall()
        bad = conn.execute(_sql("SELECT kind, COUNT(*) FROM doc_history WHERE created_at >= :s AND status IN "
                                "('REJECTED','ERROR','FAILED','CHECKED_NOT_OK','PARSE_ERROR') GROUP BY kind"),
                           {"s": ds[0]}).fetchall()
    util_wait = sum(int(r[1]) for r in pend)

    attention = []
    from app.routers.pool import expiring_batches
    for b in expiring_batches()[:5]:
        d = b["daysLeft"]
        when = "сегодня" if d <= 0 else ("завтра" if d == 1 else f"через {d} дн.")
        exp = b["expiresAt"][:10]
        attention.append({"tone": "bad" if b["stage"] <= 3 else "warn", "icon": "clock", "go": "stock",
                          "stage": b["stage"], "days": d,
                          "title": f"Сгорают {when}: {b['name']}",
                          "sub": f"{b['count']} шт. из заказа от {str(b['orderedAt'])[8:10]}.{str(b['orderedAt'])[5:7]}"
                                 + (f" · срок до {exp[8:10]}.{exp[5:7]}" if len(exp) == 10 else "")})
    for x in sorted(below, key=lambda x: int(x.get("count") or 0))[:4]:
        have = int(x.get("count") or 0)
        mn = int(x.get("minStock") or 0) or 500
        attention.append({
            "tone": "warn", "icon": "stack", "go": "stock",
            "gtin": x.get("gtin") or "",
            "productGroup": x.get("productGroup") or "",
            "count": have,
            "minStock": mn,
            "title": f"Мало кодов: {x.get('name') or x.get('gtin')}",
            "sub": f"осталось {have} из {mn}",
        })
    if unproc:
        attention.append({"tone": "warn", "icon": "download", "go": "hist-dl",
                          "title": f"Необработанные выгрузки с весов: {len(unproc)}",
                          "sub": "отметьте обработанными или отправьте отчёт о нанесении"})
    names = {"util": "нанесение", "circ": "ввод в оборот", "withdraw": "вывод из оборота"}
    for k, n in bad:
        attention.append({"tone": "bad", "icon": "close", "go": {"util": "hist-util", "circ": "hist-circ"}.get(k, "hist-withdraw"),
                          "title": f"Отклонены документы ({names.get(k, k)}): {int(n)}",
                          "sub": f"за выбранный период ({days} дн.)"})

    return {
        "days": ds,
        "breakdown": _breakdown(ds),
        "series": ser,
        "tiles": {
            "stock": total_codes, "positions": len(rows_s), "below": len(below),
            "expiring": sum(int(x.get("expiringCount") or 0) for x in expiring),
            "unprocessed": len(unproc), "valToday": len(val_today),
            "pendingDocs": util_wait,
            "issuedToday": t_issued, "downloadedToday": t_down,
            "checkedToday": t_chk, "valKgToday": t_kg,
        },
        "attention": attention,
    }
