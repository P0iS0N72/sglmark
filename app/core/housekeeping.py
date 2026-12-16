"""Автоочистка данных по срокам хранения — одним местом.

run_cleanup() проходит по всем хранилищам; вызывается планировщиком
(start_db_maintenance в app/routers/db_admin.py) и кнопкой «Запустить сейчас».
"""
from __future__ import annotations

from datetime import datetime, timedelta

from app.core.config import (DATA_RETENTION_DAYS, DOWNLOADS_F, OPS_LOG_F, ORDERS_F,
                             OPS_LOG_RETENTION_DAYS, POOL_RETENTION_DAYS, TZ, VAL_SESS_F)
from app.core.db import load as _db_load, save as _db_save
from app.core.logging_setup import get_logger
from app.core.retention import parse_ts, prune_by_age

log = get_logger("sglmark.housekeeping")


def _safe(name: str, fn, out: dict) -> None:
    try:
        out[name] = int(fn() or 0)
    except Exception as e:  # noqa: BLE001 — один сбойный шаг не должен останавливать остальные
        out[name] = 0
        out.setdefault("errors", []).append(f"{name}: {e}")
        log.warning("Автоочистка: шаг %s не выполнен: %s", name, e)


def run_cleanup() -> dict:
    """Удаляет всё старше срока хранения; возвращает число удалённых по хранилищам."""
    from app.stores import state
    from app.core import hist_store, pool_store, km_events, vsd_store, tmpfiles
    from app.core.oplog import _prune_old_logs

    out: dict = {}

    def _ops():
        old = _db_load(OPS_LOG_F, [])
        new = _prune_old_logs(old)
        if len(new) != len(old):
            _db_save(OPS_LOG_F, new)
        return len(old) - len(new)

    def _downloads():
        with state.downloads_lock:
            n0 = len(state.downloads_db)
            state.downloads_db[:] = prune_by_age(state.downloads_db, "createdAt")
            if len(state.downloads_db) != n0:
                _db_save(DOWNLOADS_F, state.downloads_db)
            return n0 - len(state.downloads_db)

    def _val():
        with state.val_sessions_lock:
            n0 = len(state.val_sessions)
            before = list(state.val_sessions)
            state.val_sessions[:] = prune_by_age(state.val_sessions, "date")
            left = {id(x) for x in state.val_sessions}
            aged = [x for x in before if id(x) not in left]
            if aged:
                from app.core.oplog import log_op
                log_op("система", "Автоочистка: удалены отчёты валидации старше срока хранения",
                       f"{len(aged)} шт.: " + ", ".join(str(x.get("dlName") or x.get("id")) for x in aged[:10]))
            if len(state.val_sessions) != n0:
                _db_save(VAL_SESS_F, state.val_sessions)
            return n0 - len(state.val_sessions)

    def _orders():
        # Коды в заказе живут столько же, сколько в остатке; сам заказ остаётся.
        cutoff = datetime.now(TZ) - timedelta(days=POOL_RETENTION_DAYS)
        n = 0
        with state.orders_lock:
            for o in state.orders_db:
                ts = parse_ts(o.get("createdAt"))
                if ts and ts < cutoff and o.get("codes"):
                    n += len(o["codes"])
                    o["codesCleared"] = len(o["codes"])
                    o["codes"] = []
            if n:
                _db_save(ORDERS_F, state.orders_db)
        return n

    def _pool():
        from app.routers.pool import RESERVATION_TTL_MIN
        return (pool_store.prune() or 0) + (pool_store.release_stale(RESERVATION_TTL_MIN) or 0)

    _safe("opsLog", _ops, out)
    _safe("downloads", _downloads, out)
    _safe("valSessions", _val, out)
    _safe("documents", lambda: hist_store.prune(), out)
    _safe("orderCodes", _orders, out)
    _safe("pool", _pool, out)
    _safe("kmEvents", lambda: km_events.prune(), out)
    _safe("vsd", lambda: vsd_store.prune(), out)
    _safe("tmpFiles", lambda: tmpfiles.cleanup(), out)
    total = sum(v for k, v in out.items() if isinstance(v, int))
    out["total"] = total
    log.info("Автоочистка: удалено %d (%s)", total,
             ", ".join(f"{k}={v}" for k, v in out.items() if isinstance(v, int) and v and k != "total") or "нечего")
    return out


RETENTION_INFO = [
    {"what": "Журнал операций", "days": OPS_LOG_RETENTION_DAYS},
    {"what": "Выгрузки с весов, отчёты валидации, документы ГИС МТ", "days": DATA_RETENTION_DAYS},
    {"what": "Коды в остатке и в заказах", "days": POOL_RETENTION_DAYS},
]


def retention_info() -> list:
    from app.core.km_events import KEEP_DAYS, STATS_KEEP_DAYS
    from app.core.vsd_store import VSD_KEEP_DAYS
    return RETENTION_INFO + [
        {"what": "Ветеринарные документы", "days": VSD_KEEP_DAYS},
        {"what": "Журнал кодов (весы, масса документов, повторная проверка)", "days": KEEP_DAYS},
        {"what": "Статистика и графики главной (итоги по дням)", "days": STATS_KEEP_DAYS},
    ]
