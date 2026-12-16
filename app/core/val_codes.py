"""Индекс кодов отчётов валидации: «код маркировки → отчёт».

Таблица val_codes ведётся вместе с отчётами (db.on_rows_write — в той же
транзакции, что и запись отчёта), поэтому всегда совпадает с ними. По ней:
- поиск отчётов по коду (ТСД, проверка кода, вес по коду) — без перебора
  всех кодов всех отчётов;
- связь отчётов с документами «Нанесение» / «Ввод в оборот» по составу —
  одним запросом-соединением с doc_history_codes вместо тысяч сравнений.

km_key — общая часть кода («01» + GTIN + «21» + серийник, до GS, ≤ 31 символа,
см. doc_link.km_key); k24 — первые 24 символа (как ищут вес по коду).
"""
from __future__ import annotations

import re
import threading

from sqlalchemy import text as _sql

from app.core import db
from app.core.config import VAL_SESS_F
from app.core.logging_setup import get_logger

log = get_logger("sglmark.val_codes")

_GS = "\x1d"
_ready = threading.Event()


def km_key(code) -> str:
    """Как doc_link.km_key (здесь — без встречного импорта)."""
    c = str(code or "").strip()
    if not c.startswith("01"):
        return ""
    head = c[:31]
    gs = head.find(_GS)
    if gs >= 0:
        head = head[:gs]
    return head if len(head) > 16 else ""


_W_AFTER_GTIN = re.compile(r"^(01\d{14})3103\d{6}(21.*)$")


def key24(code) -> str:
    """Первые 24 символа кода без GS («01» + GTIN + «21» + 6 знаков серии);
    вес 3103 сразу после GTIN убирается — код с весом и без совпадут."""
    c = str(code or "").replace(_GS, "").strip()
    m = _W_AFTER_GTIN.match(c)
    if m:
        c = m.group(1) + m.group(2)
    return c[:24]


def keys_of(sess: dict) -> list:
    """[(km_key, k24)] отчёта — по строкам (отсканированный код, иначе код)."""
    out, seen = [], set()
    for r in (sess.get("report") or []) if isinstance(sess, dict) else ():
        for field in ("scanned", "code"):
            c = r.get(field)
            k = km_key(c)
            if k:
                if k not in seen:
                    seen.add(k)
                    out.append((k, key24(c)))
                break
    return out


def _ensure_schema() -> None:
    # noinspection PyTypeChecker
    with db.pg_engine.begin() as conn:
        conn.execute(_sql("""
            CREATE TABLE IF NOT EXISTS val_codes (
                session_id TEXT NOT NULL,
                km_key     TEXT NOT NULL,
                k24        TEXT NOT NULL,
                PRIMARY KEY (session_id, km_key)
            )
        """))
        conn.execute(_sql("CREATE INDEX IF NOT EXISTS idx_val_codes_key ON val_codes (km_key)"))
        conn.execute(_sql("CREATE INDEX IF NOT EXISTS idx_val_codes_k24 ON val_codes (k24)"))


_ensure_schema()


def _insert(conn, pairs: list) -> None:
    rows = [{"session_id": sid, "km_key": k, "k24": k24} for sid, (k, k24) in pairs]
    for j in range(0, len(rows), 20000):
        db.bulk_insert(conn, "val_codes", {"session_id": "text", "km_key": "text", "k24": "text"},
                       rows[j:j + 20000], "ON CONFLICT DO NOTHING")


def _on_write(conn, changed: list, gone: list) -> None:
    """Отчёты записаны (db._rows_write): их коды — заново, удалённые — убрать."""
    drop = [str(i) for i in gone] + [str(rid) for rid, _it in changed]
    for j in range(0, len(drop), 500):
        params: dict = {}
        conn.execute(_sql(f"DELETE FROM val_codes WHERE session_id {db.in_list('s', drop[j:j + 500], params)}"),
                     params)
    pairs = [(str(rid), k) for rid, it in changed for k in keys_of(it or {})]
    if pairs:
        _insert(conn, pairs)


db.on_rows_write(VAL_SESS_F, _on_write)


def ensure(get_sessions, force: bool = False) -> None:
    """Построить индекс, если он не совпадает с отчётами (первый запуск после
    обновления, восстановление из старой копии). Сверка — по числу отчётов с
    кодами; расхождение — пересобрать целиком. get_sessions() — текущий список
    отчётов (читается под замком записи — новые отчёты не потеряются).
    force — пересобрать без сверки (база восстановлена из копии)."""
    try:
        _ensure_schema()
        with db.write_lock("kv:" + VAL_SESS_F):
            want = {}
            for s in list(get_sessions()):
                sid = str(s.get("id") or "")
                ks = keys_of(s) if sid else []
                if ks:
                    want[sid] = ks
            # noinspection PyTypeChecker
            with db.pg_engine.begin() as conn:
                have = int(conn.execute(_sql("SELECT COUNT(DISTINCT session_id) FROM val_codes")).scalar() or 0)
                if have == len(want) and not force:
                    _ready.set()
                    return
                log.info("Индекс кодов отчётов валидации: перестройка (%d отчётов, в индексе %d)",
                         len(want), have)
                conn.execute(_sql("DELETE FROM val_codes"))
                _insert(conn, [(sid, k) for sid, ks in want.items() for k in ks])
        _ready.set()
    except Exception as e:  # индекс — ускорение; без него работает прежний путь
        log.error("Индекс кодов отчётов валидации не построен: %s", e)


def ready() -> bool:
    return _ready.is_set()


def sessions_by_code(code) -> list:
    """id отчётов, где есть этот код (по первым 24 символам, см. key24)."""
    k = key24(code)
    if len(k) < 24:
        return []
    # noinspection PyTypeChecker
    with db.db_read() as conn:
        return [r[0] for r in conn.execute(_sql("SELECT DISTINCT session_id FROM val_codes WHERE k24 = :k"),
                                           {"k": k}).fetchall()]


def count_codes(codes) -> int:
    """Сколько из этих кодов (по первым 24 символам) уже есть в отчётах."""
    keys = list({key24(c) for c in codes if c})
    if not keys:
        return 0
    # noinspection PyTypeChecker
    with db.db_read() as conn:
        return int(conn.execute(_sql("SELECT COUNT(*) FROM val_codes WHERE k24 = ANY(CAST(:k AS text[]))"),
                                {"k": keys}).scalar() or 0)


def sessions_by_keys(keys: list) -> set:
    """id отчётов, где есть хотя бы один из этих кодов."""
    out: set = set()
    keys = [k for k in keys if k]
    # noinspection PyTypeChecker
    with db.db_read() as conn:
        for j in range(0, len(keys), 5000):
            out.update(r[0] for r in conn.execute(_sql(
                "SELECT DISTINCT session_id FROM val_codes WHERE km_key = ANY(CAST(:k AS text[]))"),
                {"k": keys[j:j + 5000]}).fetchall())
    return out


def common_with_docs(kind: str, session_ids: list | None) -> dict:
    """Пересечение отчётов с документами истории по составу:
    {id отчёта: {row_id документа: число общих кодов}} — одним соединением в базе.
    session_ids=None — по всем отчётам."""
    out: dict = {}
    sql = ("SELECT v.session_id, h.row_id, COUNT(*) FROM val_codes v "
           "JOIN doc_history_codes h ON h.km_key = v.km_key AND h.kind = :k")
    # noinspection PyTypeChecker
    with db.db_read() as conn:
        if session_ids is None:
            parts = [None]
        else:
            ids = list(session_ids)
            parts = [ids[j:j + 2000] for j in range(0, len(ids), 2000)]
        for part in parts:
            params: dict = {"k": kind}
            where = ""
            if part is not None:
                if not part:
                    continue
                where = " WHERE v.session_id = ANY(CAST(:s AS text[]))"
                params["s"] = part
            for sid, rid, n in conn.execute(_sql(sql + where + " GROUP BY v.session_id, h.row_id"),
                                            params).fetchall():
                out.setdefault(sid, {})[rid] = int(n)
    return out


def counts(session_ids: list) -> dict:
    """{id отчёта: число кодов в индексе}."""
    out: dict = {}
    # noinspection PyTypeChecker
    with db.db_read() as conn:
        for j in range(0, len(session_ids), 5000):
            for sid, n in conn.execute(_sql(
                    "SELECT session_id, COUNT(*) FROM val_codes WHERE session_id = ANY(CAST(:s AS text[])) "
                    "GROUP BY session_id"), {"s": list(session_ids[j:j + 5000])}).fetchall():
                out[sid] = int(n)
    return out
