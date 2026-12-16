"""Ветеринарные документы «Меркурия» — кэш в отдельной таблице БД.

ВетИС.API заявочный и медленный, поэтому раздел читает из таблицы, а
синхронизация идёт в фоне (не чаще раза в час или по кнопке «Обновить»).
Таблица, а не kv_store: фильтры по индексу и upsert по одному документу.
Хранятся VSD_KEEP_DAYS суток по дате выработки.
"""
from __future__ import annotations

from datetime import datetime, timedelta

from sqlalchemy import text as _sql

from app.core.fastjson import dumps as _jdumps, loads as _jloads
from app.core.config import TZ, VSD_KEEP_DAYS
from app.core.db import db_read, write_lock, pg_engine, load as _kv_load, save as _kv_save
from app.core.logging_setup import get_logger

log = get_logger("sglmark.vsd_store")

# Время последней синхронизации с «Меркурием» (в kv_store).
_SYNC_KEY = "vsd_last_sync"


def _ensure_schema() -> None:
    # noinspection PyTypeChecker
    with write_lock("vsd"), pg_engine.begin() as conn:
        conn.execute(_sql("""
            CREATE TABLE IF NOT EXISTS vsd_docs (
                uuid            TEXT PRIMARY KEY,
                site_guid       TEXT NOT NULL DEFAULT '',
                doc_type        TEXT NOT NULL DEFAULT '',
                doc_status      TEXT NOT NULL DEFAULT '',
                gtin            TEXT NOT NULL DEFAULT '',
                product         TEXT NOT NULL DEFAULT '',
                production_date TEXT NOT NULL DEFAULT '',
                issue_date      TEXT NOT NULL DEFAULT '',
                payload         TEXT NOT NULL DEFAULT '{}',
                fetched_at      TEXT NOT NULL DEFAULT ''
            )
        """))
        # Фильтр по площадке и типу, сортировка по дате выработки, чистка по сроку.
        conn.execute(_sql("CREATE INDEX IF NOT EXISTS idx_vsd_site_type_date "
                          "ON vsd_docs (site_guid, doc_type, production_date DESC)"))


_ensure_schema()


def _edge() -> str:
    return (datetime.now(TZ).date() - timedelta(days=VSD_KEEP_DAYS)).isoformat()


def upsert(rows: list, site_guid: str) -> int:
    """Записывает документы, перекрывая уже сохранённые с тем же UUID."""
    if not rows:
        return 0
    now = datetime.now(TZ).isoformat()
    # noinspection PyTypeChecker
    with write_lock("vsd"), pg_engine.begin() as conn:
        for r in rows:
            if not r.get("uuid"):
                continue
            conn.execute(_sql("""
                INSERT INTO vsd_docs (uuid, site_guid, doc_type, doc_status, gtin, product,
                                      production_date, issue_date, payload, fetched_at)
                VALUES (:u, :s, :t, :st, :g, :p, :pd, :idt, :pl, :f)
                ON CONFLICT(uuid) DO UPDATE SET
                    site_guid=:s, doc_type=:t, doc_status=:st, gtin=:g, product=:p,
                    production_date=:pd, issue_date=:idt, payload=:pl, fetched_at=:f
            """), {"u": r["uuid"], "s": site_guid, "t": r.get("type", ""),
                   "st": r.get("status", ""), "g": r.get("gtin", ""),
                   "p": r.get("product", ""), "pd": r.get("productionDate", ""),
                   "idt": r.get("issueDate", ""), "pl": _jdumps(r),
                   "f": now})
    return len(rows)


def prune() -> int:
    """Удаляет документы старше срока хранения."""
    # noinspection PyTypeChecker
    with write_lock("vsd"), pg_engine.begin() as conn:
        res = conn.execute(_sql("DELETE FROM vsd_docs WHERE production_date < :e "
                                "AND issue_date < :e"), {"e": _edge()})
    return res.rowcount or 0


def select(site_guid: str = "", doc_type: str = "", status: str = "",
           date_from: str = "", date_to: str = "") -> list:
    """Документы из базы с фильтрами.

    Даты — по дате выработки (её видит оператор). «Меркурий» фильтрует
    только по дате оформления, поэтому точный отбор делается здесь.
    """
    where, params = ["1=1"], {}
    if site_guid:
        where.append("site_guid = :s"); params["s"] = site_guid
    if doc_type:
        where.append("doc_type = :t"); params["t"] = doc_type
    if status:
        where.append("doc_status = :st"); params["st"] = status
    if date_from:
        where.append("production_date >= :df"); params["df"] = date_from[:10]
    if date_to:
        where.append("production_date <= :dt"); params["dt"] = date_to[:10]
    # noinspection PyTypeChecker
    with db_read() as conn:
        rows = conn.execute(_sql(
            "SELECT payload FROM vsd_docs WHERE " + " AND ".join(where) +
            " ORDER BY production_date DESC, issue_date DESC"), params).fetchall()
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
        return conn.execute(_sql("SELECT COUNT(*) FROM vsd_docs")).scalar() or 0


def last_sync() -> str:
    return _kv_load(_SYNC_KEY, "") or ""


def mark_sync() -> str:
    now = datetime.now(TZ).isoformat()
    _kv_save(_SYNC_KEY, now)
    _kv_save(_SYNC_KEY + "_depth", VSD_KEEP_DAYS)
    return now


def set_sync_error(text: str) -> None:
    """Ошибка последней загрузки из «Меркурия» ("" — загрузилось) — для полосы
    над отчётами валидации: видно, почему ВСД не обновляются."""
    if (_kv_load(_SYNC_KEY + "_error", "") or "") != text:
        _kv_save(_SYNC_KEY + "_error", text)


def sync_error() -> str:
    return _kv_load(_SYNC_KEY + "_error", "") or ""


def depth_changed() -> bool:
    """Глубина хранения выросла после обновления программы — нужна полная загрузка."""
    try:
        return int(_kv_load(_SYNC_KEY + "_depth", 0) or 0) != VSD_KEEP_DAYS
    except (TypeError, ValueError):
        return True


def sync_age_minutes() -> float:
    """Минут с последней синхронизации; большое число, если её не было."""
    ts = last_sync()
    if not ts:
        return 10 ** 6
    try:
        return (datetime.now(TZ) - datetime.fromisoformat(ts)).total_seconds() / 60
    except ValueError:
        return 10 ** 6


def table_bytes() -> int:
    """Приблизительный объём данных — для статистики БД."""
    # noinspection PyTypeChecker
    with db_read() as conn:
        return int(conn.execute(_sql(
            "SELECT COALESCE(SUM(LENGTH(payload)), 0) FROM vsd_docs")).scalar_one())


def last_updated() -> str | None:
    # noinspection PyTypeChecker
    with db_read() as conn:
        return conn.execute(_sql("SELECT MAX(fetched_at) FROM vsd_docs")).scalar_one()
