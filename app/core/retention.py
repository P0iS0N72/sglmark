"""Очистка рабочих данных по возрасту (DATA_RETENTION_DAYS).

Срок дольше, чем у журнала операций: данные нужны для подтверждения перед
контролирующими органами. Запас КМ чистится в SQL (pool_store.prune)."""
from __future__ import annotations
from datetime import datetime, timedelta

from app.core.config import DATA_RETENTION_DAYS, TZ


def parse_ts(value) -> datetime | None:
    """ISO-время из записи → datetime с часовым поясом.

    Понимает «Z» (от браузера); время без пояса считается местным — иначе
    сравнение с aware-датой падает с TypeError."""
    s = str(value or "").strip()
    if not s:
        return None
    try:
        ts = datetime.fromisoformat(s.replace("Z", "+00:00"))
    except ValueError:
        return None
    if ts.tzinfo is None:
        ts = ts.replace(tzinfo=TZ)
    return ts


def prune_by_age(items: list, date_field: str, days: int = DATA_RETENTION_DAYS) -> list:
    """Убирает записи старше `days` дней по полю `date_field` (ISO-строка).

    Запись без валидной даты не удаляется, чтобы не терять данные молча."""
    cutoff = datetime.now(TZ) - timedelta(days=days)
    kept = []
    for entry in items:
        ts = parse_ts(entry.get(date_field, "")) if isinstance(entry, dict) else None
        if ts is None or ts >= cutoff:
            kept.append(entry)
    return kept
