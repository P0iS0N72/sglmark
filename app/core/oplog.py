"""Журнал операций пользователей (создание/изменение/удаление сущностей)."""
from __future__ import annotations
import uuid
from datetime import datetime, timedelta

from sqlalchemy.exc import SQLAlchemyError

from app.core.config import OPS_LOG_F, OPS_LOG_MAX, OPS_LOG_RETENTION_DAYS, TZ
from app.core.db import rows_prepend
from app.core.logging_setup import get_logger

log = get_logger("sglmark.oplog")


def _prune_old_logs(entries: list) -> list:
    """Убирает записи журнала старше OPS_LOG_RETENTION_DAYS."""
    cutoff = datetime.now(TZ) - timedelta(days=OPS_LOG_RETENTION_DAYS)
    kept = []
    from app.core.retention import parse_ts
    for entry in entries:
        ts = parse_ts(entry.get("ts", "")) if isinstance(entry, dict) else None
        # Запись без валидной даты — не удаляем на всякий случай.
        if ts is None or ts >= cutoff:
            kept.append(entry)
    return kept


# Публичный alias: logs.py вызывает эту функцию извне пакета.
prune_old_logs = _prune_old_logs


def log_op(user_login: str, action: str, details: str = ""):
    """Пишет запись в журнал операций и чистит устаревшие.

    Не бросает исключений — журнал не должен ронять основной запрос."""
    # Не называть локальную переменную log — это имя логгера модуля.
    try:
        # Одна вставка в начало журнала; устаревшие и лишние записи срезаются
        # с конца там же (под замком журнала — одновременные записи от разных
        # пользователей не затирают друг друга).
        cutoff = datetime.now(TZ) - timedelta(days=OPS_LOG_RETENTION_DAYS)
        from app.core.retention import parse_ts

        def _old(entry) -> bool:
            ts = parse_ts(entry.get("ts", "")) if isinstance(entry, dict) else None
            return ts is not None and ts < cutoff

        rows_prepend(OPS_LOG_F, {
            # id — для построчного хранения (ROW_KEYS в app/core/db.py).
            "id": uuid.uuid4().hex[:16],
            "ts": datetime.now(TZ).isoformat(),
            "user": user_login or "—",
            "action": action,
            "details": details,
        }, max_len=OPS_LOG_MAX, drop_tail=_old)
    except (TypeError, ValueError, SQLAlchemyError) as e:
        log.error(f"⚠️  log_op ошибка записи журнала: {e}")