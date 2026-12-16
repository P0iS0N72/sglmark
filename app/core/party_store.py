"""Номера партий («Партионный учёт») — отдельная таблица БД.

Кэш резерва (как vsd_store): синхронизация с ГИС МТ в фоне — раз в сутки,
по кнопке «Обновить» и после резервирования. Резерв в ГИС МТ — полный
снимок (до 1000 номеров), таблица приводится к нему целиком.
"""
from __future__ import annotations

from datetime import datetime

from sqlalchemy import text as _sql

from app.core.fastjson import dumps as _jdumps, loads as _jloads
from app.core.config import TZ
from app.core.db import db_read, write_lock, pg_engine, load as _kv_load, save as _kv_save

_SYNC_KEY = "party_last_sync"


def _ensure_schema() -> None:
    # noinspection PyTypeChecker
    with write_lock("party"), pg_engine.begin() as conn:
        conn.execute(_sql("""
            CREATE TABLE IF NOT EXISTS party_numbers (
                party_number    TEXT PRIMARY KEY,
                gtin            TEXT NOT NULL DEFAULT '',
                production_date TEXT NOT NULL DEFAULT '',
                created_at      TEXT NOT NULL DEFAULT '',
                payload         TEXT NOT NULL DEFAULT '{}',
                fetched_at      TEXT NOT NULL DEFAULT ''
            )
        """))
        conn.execute(_sql("CREATE INDEX IF NOT EXISTS idx_party_gtin ON party_numbers (gtin, production_date)"))


_ensure_schema()


def replace_all(rows: list) -> tuple[int, int]:
    """Приводит таблицу к снимку резерва из ГИС МТ; возвращает (записано, удалено)."""
    now = datetime.now(TZ).isoformat()
    keep = [r for r in rows if r.get("partyNumber")]
    numbers = {r["partyNumber"] for r in keep}
    # noinspection PyTypeChecker
    with write_lock("party"), pg_engine.begin() as conn:
        existing = {x[0] for x in conn.execute(_sql("SELECT party_number FROM party_numbers")).fetchall()}
        gone = existing - numbers
        for n in gone:
            conn.execute(_sql("DELETE FROM party_numbers WHERE party_number = :n"), {"n": n})
        for r in keep:
            conn.execute(_sql("""
                INSERT INTO party_numbers (party_number, gtin, production_date, created_at, payload, fetched_at)
                VALUES (:n, :g, :pd, :c, :pl, :f)
                ON CONFLICT(party_number) DO UPDATE SET
                    gtin=:g, production_date=:pd, created_at=:c, payload=:pl, fetched_at=:f
            """), {"n": r["partyNumber"], "g": r.get("gtin", ""), "pd": r.get("productionDate", ""),
                   "c": r.get("createdDateTime", ""), "pl": _jdumps(r), "f": now})
    return len(keep), len(gone)


def select_all() -> list:
    """Весь резерв, свежие партии сверху."""
    # noinspection PyTypeChecker
    with db_read() as conn:
        rows = conn.execute(_sql(
            "SELECT payload FROM party_numbers ORDER BY created_at DESC, party_number DESC")).fetchall()
    out = []
    for (payload,) in rows:
        try:
            out.append(_jloads(payload))
        except (ValueError, TypeError):
            continue
    return out


def count() -> int:
    # noinspection PyTypeChecker
    with db_read() as conn:
        return conn.execute(_sql("SELECT COUNT(*) FROM party_numbers")).scalar() or 0


def last_sync() -> str:
    return _kv_load(_SYNC_KEY, "") or ""


def mark_sync() -> str:
    now = datetime.now(TZ).isoformat()
    _kv_save(_SYNC_KEY, now)
    return now


def sync_age_minutes() -> float:
    """Минут с последней синхронизации; очень большое число, если её не было."""
    ts = last_sync()
    if not ts:
        return 10 ** 6
    try:
        return (datetime.now(TZ) - datetime.fromisoformat(ts)).total_seconds() / 60
    except ValueError:
        return 10 ** 6


def table_bytes() -> int:
    # noinspection PyTypeChecker
    with db_read() as conn:
        return int(conn.execute(_sql(
            "SELECT COALESCE(SUM(LENGTH(payload)), 0) FROM party_numbers")).scalar_one())


def last_updated() -> str | None:
    # noinspection PyTypeChecker
    with db_read() as conn:
        return conn.execute(_sql("SELECT MAX(fetched_at) FROM party_numbers")).scalar_one()
