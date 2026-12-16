"""Агрегация: коробки (КИТУ) и их состав — отдельная таблица БД.

Коробка — запись со статусом и составом (коды в payload). Номер КИТУ берётся
из последовательности PostgreSQL: уникален при нескольких процессах.
"""
from __future__ import annotations

from datetime import datetime

from sqlalchemy import text as _sql

from app.core.config import TZ
from app.core.db import db_read, pg_engine, write_lock
from app.core.fastjson import dumps as _jdumps, loads as _jloads

# Статусы коробки:
#   open     — собирается;
#   closed   — собран, готов к отправке в ГИС МТ;
#   sent     — документ «Формирование упаковки» отправлен, ждём обработку;
#   done     — ГИС МТ сформировал упаковку;
#   error    — ГИС МТ отклонил документ (можно поправить и отправить снова);
#   unpacking / unpacked — расформирование отправлено / выполнено;
#   reagg    — отправлена трансформация (изъятие / добавление кодов), ждём обработку.
STATUSES = ("open", "closed", "sent", "done", "error", "unpacking", "unpacked", "reagg")
# Коробки, коды которых нельзя положить в другую коробку.
ACTIVE = ("open", "closed", "sent", "done", "error", "unpacking", "reagg")


def _ensure_schema() -> None:
    # noinspection PyTypeChecker
    with write_lock("agg"), pg_engine.begin() as conn:
        conn.execute(_sql("""
            CREATE TABLE IF NOT EXISTS agg_boxes (
                id          TEXT PRIMARY KEY,
                kitu        TEXT NOT NULL UNIQUE,
                status      TEXT NOT NULL DEFAULT 'open',
                pg          TEXT NOT NULL DEFAULT '',
                terminal_id TEXT NOT NULL DEFAULT '',
                created_at  TEXT NOT NULL DEFAULT '',
                updated_at  TEXT NOT NULL DEFAULT '',
                payload     TEXT NOT NULL DEFAULT '{}'
            )
        """))
        conn.execute(_sql("CREATE INDEX IF NOT EXISTS idx_agg_status ON agg_boxes (status, created_at)"))
        conn.execute(_sql("CREATE SEQUENCE IF NOT EXISTS agg_kitu_seq START 1"))


_ensure_schema()


def next_seq() -> int:
    """Следующий номер для КИТУ (общий для всех процессов)."""
    # noinspection PyTypeChecker
    with pg_engine.begin() as conn:
        return int(conn.execute(_sql("SELECT nextval('agg_kitu_seq')")).scalar())


def _now() -> str:
    return datetime.now(TZ).isoformat()


def save(box: dict) -> dict:
    """Записать коробку целиком (новый или изменённый)."""
    box["updatedAt"] = _now()
    # noinspection PyTypeChecker
    with write_lock("agg"), pg_engine.begin() as conn:
        conn.execute(_sql("""
            INSERT INTO agg_boxes (id, kitu, status, pg, terminal_id, created_at, updated_at, payload)
            VALUES (:id, :k, :s, :pg, :t, :c, :u, :p)
            ON CONFLICT(id) DO UPDATE SET
                kitu=:k, status=:s, pg=:pg, terminal_id=:t, updated_at=:u, payload=:p
        """), {"id": box["id"], "k": box["kitu"], "s": box.get("status", "open"), "pg": box.get("pg", ""),
               "t": box.get("terminalId", ""), "c": box.get("createdAt", ""), "u": box["updatedAt"],
               "p": _jdumps(box)})
    return box


def get(box_id: str) -> dict | None:
    with db_read() as conn:
        row = conn.execute(_sql("SELECT payload FROM agg_boxes WHERE id = :id"), {"id": box_id}).fetchone()
    return _jloads(row[0]) if row else None


def get_many(ids: list) -> list:
    ids = [str(i) for i in ids or [] if i]
    if not ids:
        return []
    with db_read() as conn:
        rows = conn.execute(_sql("SELECT payload FROM agg_boxes WHERE id = ANY(:ids)"), {"ids": ids}).fetchall()
    by_id = {b["id"]: b for b in (_jloads(r[0]) for r in rows)}
    return [by_id[i] for i in ids if i in by_id]


def list_boxes(statuses: tuple[str, ...] = (), terminal_id: str = "", limit: int = 500) -> list:
    """Коробки, новые сверху."""
    q = "SELECT payload FROM agg_boxes"
    cond = []
    params: dict[str, int | list[str] | str] = {"lim": int(limit)}
    if statuses:
        cond.append("status = ANY(:st)")
        params["st"] = list(statuses)
    if terminal_id:
        cond.append("terminal_id = :t")
        params["t"] = terminal_id
    if cond:
        q += " WHERE " + " AND ".join(cond)
    q += " ORDER BY created_at DESC LIMIT :lim"
    with db_read() as conn:
        rows = conn.execute(_sql(q), params).fetchall()
    return [_jloads(r[0]) for r in rows]


def by_doc(doc_id: str) -> list:
    with db_read() as conn:
        rows = conn.execute(_sql("SELECT payload FROM agg_boxes WHERE payload LIKE :d ESCAPE ''"),
                            {"d": "%" + _jdumps(str(doc_id)) + "%"}).fetchall()
    out = [_jloads(r[0]) for r in rows]
    return [b for b in out if doc_id in (b.get("docId"), b.get("unpackDocId"))]


def find_code(ki: str) -> dict | None:
    """Активная коробка, в которой уже лежит код (КИ без крипто-хвоста)."""
    with db_read() as conn:
        # Строка в JSON-виде (с экранированием), ESCAPE '' — «\» в ней не спецсимвол.
        rows = conn.execute(_sql("SELECT payload FROM agg_boxes WHERE status = ANY(:st) AND payload LIKE :k ESCAPE ''"),
                            {"st": list(ACTIVE), "k": "%" + _jdumps(str(ki)) + "%"}).fetchall()
    for r in rows:
        b = _jloads(r[0])
        if any(c.get("ki") == ki for c in (b.get("codes") or []) + (b.get("pendingAdd") or [])):
            return b
    return None


def find_by_client_id(client_id: str) -> dict | None:
    """Коробка, созданная на ТСД офлайн с этим clientId (для идемпотентной синхронизации)."""
    cid = str(client_id or "").strip()
    if not cid:
        return None
    with db_read() as conn:
        rows = conn.execute(
            _sql("SELECT payload FROM agg_boxes WHERE payload LIKE :cid ESCAPE ''"),
            {"cid": "%" + _jdumps(cid) + "%"},
        ).fetchall()
    for r in rows:
        b = _jloads(r[0])
        if b.get("clientId") == cid:
            return b
    return None


def delete(box_id: str) -> None:
    # noinspection PyTypeChecker
    with write_lock("agg"), pg_engine.begin() as conn:
        conn.execute(_sql("DELETE FROM agg_boxes WHERE id = :id"), {"id": box_id})
