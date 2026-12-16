"""Остаток КМ (запас кодов маркировки) — отдельная таблица БД.

Не kv_store: записей сотни тысяч, а бронь/списание идут из разных потоков.
Каждая операция — одна транзакция под замком записи остатка, поэтому один код не выдаётся
дважды; code — первичный ключ, дубль в запас не попадёт.
"""
from __future__ import annotations

import uuid
from datetime import datetime, timedelta

from sqlalchemy import text as _sql

from app.core.config import POOL_RETENTION_DAYS, TZ
from app.core.db import bulk_insert, create_triggers, db_read, write_lock, pg_engine
from app.core.logging_setup import get_logger

log = get_logger("sglmark.pool_store")


def _now_iso() -> str:
    return datetime.now(TZ).isoformat()


def _ensure_schema() -> None:
    # noinspection PyTypeChecker
    with write_lock("pool"), pg_engine.begin() as conn:
        conn.execute(_sql("""
            CREATE TABLE IF NOT EXISTS pool_codes (
                code          TEXT PRIMARY KEY,
                gtin          TEXT NOT NULL,
                product_group TEXT NOT NULL DEFAULT '',
                ordered_at    TEXT NOT NULL DEFAULT '',
                reserved_by   TEXT,
                reserved_at   TEXT
            )
        """))
        # Выдача FIFO по товару, разбивка по партиям, сводка.
        conn.execute(_sql("CREATE INDEX IF NOT EXISTS idx_pool_gtin_ordered "
                          "ON pool_codes (gtin, ordered_at)"))
        # Снятие/подтверждение брони ищет строки по её идентификатору.
        conn.execute(_sql("CREATE INDEX IF NOT EXISTS idx_pool_reserved "
                          "ON pool_codes (reserved_by)"))
        # Чистка по сроку хранения идёт по дате заказа.
        conn.execute(_sql("CREATE INDEX IF NOT EXISTS idx_pool_ordered "
                          "ON pool_codes (ordered_at)"))
        _ensure_batches(conn)


# ── Счётчики по партиям ──
# pool_batches — сколько кодов в каждой партии (товар, группа, дата заказа)
# свободно и забронировано. Ведут триггеры на pool_codes, поэтому сводка
# остатка не перебирает коды: при миллионе кодов это секунды на запрос.
_BATCH_TABLE = """CREATE TABLE IF NOT EXISTS pool_batches (
        gtin          TEXT NOT NULL,
        product_group TEXT NOT NULL DEFAULT '',
        ordered_at    TEXT NOT NULL DEFAULT '',
        avail         INTEGER NOT NULL DEFAULT 0,
        reserved      INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (gtin, product_group, ordered_at)
    )"""
# Триггеры на команду, а не на строку: коды из таблицы переходов (new_rows/old_rows) сворачиваются по партиям, и вставка
# 20 000 кодов заказа — одно обновление счётчиков, а не 20 000.
_PG_AGG = """SELECT gtin, product_group, ordered_at,
                 SUM(CASE WHEN reserved_by IS NULL THEN 1 ELSE 0 END) AS a,
                 SUM(CASE WHEN reserved_by IS NULL THEN 0 ELSE 1 END) AS r
          FROM {t} GROUP BY gtin, product_group, ordered_at"""
_PG_BATCH_ADD = f"""
        INSERT INTO pool_batches (gtin, product_group, ordered_at, avail, reserved)
        {_PG_AGG.format(t="new_rows")}
        ON CONFLICT (gtin, product_group, ordered_at) DO UPDATE
        SET avail = pool_batches.avail + excluded.avail, reserved = pool_batches.reserved + excluded.reserved;"""
_PG_BATCH_SUB = f"""
        UPDATE pool_batches b SET avail = b.avail - o.a, reserved = b.reserved - o.r
        FROM ({_PG_AGG.format(t="old_rows")}) o
        WHERE b.gtin = o.gtin AND b.product_group = o.product_group AND b.ordered_at = o.ordered_at;
        DELETE FROM pool_batches b USING (SELECT DISTINCT gtin, product_group, ordered_at FROM old_rows) o
        WHERE b.gtin = o.gtin AND b.product_group = o.product_group AND b.ordered_at = o.ordered_at
          AND b.avail <= 0 AND b.reserved <= 0;"""
_BATCH_PG = [
    f"""CREATE OR REPLACE FUNCTION trg_pool_ins_f() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN {_PG_BATCH_ADD}
        RETURN NULL;
    END $$""",
    f"""CREATE OR REPLACE FUNCTION trg_pool_del_f() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN {_PG_BATCH_SUB}
        RETURN NULL;
    END $$""",
    f"""CREATE OR REPLACE FUNCTION trg_pool_upd_f() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN {_PG_BATCH_SUB}{_PG_BATCH_ADD}
        RETURN NULL;
    END $$""",
    "DROP TRIGGER IF EXISTS trg_pool_ins ON pool_codes",
    "CREATE TRIGGER trg_pool_ins AFTER INSERT ON pool_codes REFERENCING NEW TABLE AS new_rows "
    "FOR EACH STATEMENT EXECUTE FUNCTION trg_pool_ins_f()",
    "DROP TRIGGER IF EXISTS trg_pool_del ON pool_codes",
    "CREATE TRIGGER trg_pool_del AFTER DELETE ON pool_codes REFERENCING OLD TABLE AS old_rows "
    "FOR EACH STATEMENT EXECUTE FUNCTION trg_pool_del_f()",
    "DROP TRIGGER IF EXISTS trg_pool_upd ON pool_codes",
    "CREATE TRIGGER trg_pool_upd AFTER UPDATE ON pool_codes REFERENCING OLD TABLE AS old_rows "
    "NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION trg_pool_upd_f()",
]


def _rebuild_batches(conn) -> None:
    conn.execute(_sql("DELETE FROM pool_batches"))
    conn.execute(_sql(
        "INSERT INTO pool_batches (gtin, product_group, ordered_at, avail, reserved) "
        "SELECT gtin, product_group, ordered_at, "
        "       SUM(CASE WHEN reserved_by IS NULL THEN 1 ELSE 0 END), "
        "       SUM(CASE WHEN reserved_by IS NULL THEN 0 ELSE 1 END) "
        "FROM pool_codes GROUP BY gtin, product_group, ordered_at"))


def _ensure_batches(conn) -> None:
    """Таблица и триггеры счётчиков; счётчики пересобираются, если не сходятся
    с числом кодов (восстановление дампа без счётчиков)."""
    conn.execute(_sql(_BATCH_TABLE))
    create_triggers(conn, _BATCH_PG)
    total = conn.execute(_sql("SELECT COUNT(*) FROM pool_codes")).scalar_one()
    counted = conn.execute(_sql("SELECT COALESCE(SUM(avail + reserved), 0) FROM pool_batches")).scalar_one()
    if int(total) != int(counted):
        _rebuild_batches(conn)
        log.info("Остаток КМ: счётчики по партиям пересобраны (%d кодов)", total)


def ensure_schema() -> None:
    """После восстановления из дампа: таблица могла быть пересоздана без триггеров."""
    _ensure_schema()


def _row_to_dict(r) -> dict:
    """Строка таблицы в формате записи списка (бэкапы, внешний API)."""
    d = {"code": r[0], "gtin": r[1], "productGroup": r[2], "orderedAt": r[3]}
    if r[4]:
        d["reservedBy"] = r[4]
        d["reservedAt"] = r[5] or ""
    return d


def import_rows(rows: list) -> int:
    """Массовая вставка записей в формате списка (бэкап, SQL-дамп).
    Дубликаты по коду игнорируются."""
    payload = []
    for e in rows:
        if not isinstance(e, dict) or not e.get("code"):
            continue
        payload.append({
            "code": str(e["code"]),
            "gtin": str(e.get("gtin", "") or ""),
            "pg": str(e.get("productGroup", "") or ""),
            "ord": str(e.get("orderedAt", "") or ""),
            "rby": e.get("reservedBy") or None,
            "rat": e.get("reservedAt") or None,
        })
    if not payload:
        return 0
    # noinspection PyTypeChecker
    with write_lock("pool"), pg_engine.begin() as conn:
        bulk_insert(conn, "pool_codes",
                    {"code": "text", "gtin": "text", "product_group": "text", "ordered_at": "text",
                     "reserved_by": "text", "reserved_at": "text"},
                    [{"code": r["code"], "gtin": r["gtin"], "product_group": r["pg"], "ordered_at": r["ord"],
                      "reserved_by": r["rby"], "reserved_at": r["rat"]} for r in payload],
                    "ON CONFLICT (code) DO NOTHING")
    return len(payload)


def add_codes(gtin: str, product_group: str, codes: list, ordered_at: str) -> int:
    """Кладёт коды в запас. Возвращает, сколько строк реально добавилось
    (уже имеющиеся коды игнорируются)."""
    payload = [{"code": str(c), "gtin": gtin, "product_group": product_group, "ordered_at": ordered_at}
               for c in codes if c]
    if not payload:
        return 0
    cols = {"code": "text", "gtin": "text", "product_group": "text", "ordered_at": "text"}
    # noinspection PyTypeChecker
    with write_lock("pool"), pg_engine.begin() as conn:
        # Одна команда на весь заказ; число вставленных — точное.
        return bulk_insert(conn, "pool_codes", cols, payload, "ON CONFLICT (code) DO NOTHING")


def count(available_only: bool = False) -> int:
    q = "SELECT COALESCE(SUM(avail), 0) FROM pool_batches" if available_only else \
        "SELECT COALESCE(SUM(avail + reserved), 0) FROM pool_batches"
    # noinspection PyTypeChecker
    with db_read() as conn:
        return int(conn.execute(_sql(q)).scalar_one())


def batch_stats(gtin: str = "") -> list[dict]:
    """Разбивка запаса по партиям (товар, дата заказа): доступно/забронировано.

    Из счётчиков pool_batches — без перебора кодов."""
    q = "SELECT gtin, product_group, ordered_at, avail, reserved FROM pool_batches "
    params = {}
    if gtin:
        q += "WHERE gtin = :g "
        params["g"] = gtin
    q += "ORDER BY ordered_at, gtin, product_group"
    # noinspection PyTypeChecker
    with db_read() as conn:
        rows = conn.execute(_sql(q), params).fetchall()
    return [{"gtin": r[0], "productGroup": r[1], "orderedAt": r[2],
             "count": int(r[3] or 0), "reserved": int(r[4] or 0)} for r in rows]


def reserve(gtin: str, quantity: int) -> tuple[str, list, int]:
    """Бронирует `quantity` самых старых доступных кодов товара (FIFO).

    Возвращает (reservationId, коды, доступно). Если кодов не хватает —
    ("", [], сколько_есть) без изменений: частичной выдачи нет.
    Выбор и пометка — одна транзакция под замком записи остатка.
    """
    rid = str(uuid.uuid4())
    ts = _now_iso()
    # noinspection PyTypeChecker
    with write_lock("pool"), pg_engine.begin() as conn:
        return _reserve(conn, gtin, int(quantity), rid, ts)


def _reserve(conn, gtin: str, quantity: int, rid: str, ts: str) -> tuple[str, list, int]:
    """Бронь одной командой UPDATE … RETURNING. Счётчики партий точны (все
    записи остатка — под замком "pool"), поэтому «хватит ли» видно заранее."""
    available = int(conn.execute(_sql(
        "SELECT COALESCE(SUM(avail), 0) FROM pool_batches WHERE gtin = :g"), {"g": gtin}).scalar_one())
    if quantity <= 0:
        return rid, [], 0
    if available < quantity:
        return "", [], available
    rows = conn.execute(_sql(
        "UPDATE pool_codes SET reserved_by = :rid, reserved_at = :ts WHERE code IN ("
        "  SELECT code FROM pool_codes WHERE gtin = :g AND reserved_by IS NULL "
        "  ORDER BY ordered_at, code LIMIT :n) "
        "RETURNING code, ordered_at"), {"rid": rid, "ts": ts, "g": gtin, "n": quantity}).fetchall()
    if len(rows) < quantity:
        raise RuntimeError("остаток КМ: счётчики партий не сходятся с кодами")
    rows.sort(key=lambda r: (r[1] or "", r[0]))
    return rid, [r[0] for r in rows], len(rows)


def commit(rid: str) -> tuple[int, str]:
    """Окончательное списание забронированных кодов. Возвращает
    (сколько списано, gtin)."""
    if not rid:
        return 0, ""
    # noinspection PyTypeChecker
    with write_lock("pool"), pg_engine.begin() as conn:
        row = conn.execute(_sql(
            "SELECT gtin, COUNT(*) FROM pool_codes WHERE reserved_by = :rid GROUP BY gtin"
        ), {"rid": rid}).fetchone()
        if not row:
            return 0, ""
        res = conn.execute(_sql("DELETE FROM pool_codes WHERE reserved_by = :rid"), {"rid": rid})
        return (res.rowcount or 0), row[0]


def release(rid: str) -> int:
    """Снятие брони — коды снова доступны."""
    if not rid:
        return 0
    # noinspection PyTypeChecker
    with write_lock("pool"), pg_engine.begin() as conn:
        res = conn.execute(_sql(
            "UPDATE pool_codes SET reserved_by = NULL, reserved_at = NULL WHERE reserved_by = :rid"
        ), {"rid": rid})
    return res.rowcount or 0


def release_stale(ttl_minutes: int) -> int:
    """Снимает брони старше ttl_minutes — страховка на случай, когда
    загрузка оборвалась так, что ни commit, ни release не вызвались."""
    cutoff = (datetime.now(TZ) - timedelta(minutes=ttl_minutes)).isoformat()
    # noinspection PyTypeChecker
    with write_lock("pool"), pg_engine.begin() as conn:
        # Броней нет (так почти всегда) — таблицу не трогаем.
        if not conn.execute(_sql("SELECT 1 FROM pool_batches WHERE reserved > 0 LIMIT 1")).fetchone():
            return 0
        # «reserved_by > ''» — по индексу брони (идентификатор не бывает пустым).
        res = conn.execute(_sql(
            "UPDATE pool_codes SET reserved_by = NULL, reserved_at = NULL "
            "WHERE reserved_by > '' AND (reserved_at IS NULL OR reserved_at < :c)"
        ), {"c": cutoff})
    return res.rowcount or 0


def prune(days: int = POOL_RETENTION_DAYS) -> int:
    """Удаляет коды, пролежавшие в запасе дольше срока хранения.

    Сравнение строковое: все отметки — ISO в одной таймзоне. Записи с
    пустой датой не удаляются: лучше лишний код, чем потерянный.
    """
    cutoff = (datetime.now(TZ) - timedelta(days=days)).isoformat()
    # noinspection PyTypeChecker
    with write_lock("pool"), pg_engine.begin() as conn:
        res = conn.execute(_sql(
            "DELETE FROM pool_codes WHERE ordered_at != '' AND ordered_at < :c"
        ), {"c": cutoff})
    return res.rowcount or 0


def clear_gtin(gtin: str) -> int:
    # noinspection PyTypeChecker
    with write_lock("pool"), pg_engine.begin() as conn:
        res = conn.execute(_sql("DELETE FROM pool_codes WHERE gtin = :g"), {"g": gtin})
    return res.rowcount or 0


def delete_batch(gtin: str, ordered_at: str) -> int:
    # noinspection PyTypeChecker
    with write_lock("pool"), pg_engine.begin() as conn:
        res = conn.execute(_sql(
            "DELETE FROM pool_codes WHERE gtin = :g AND ordered_at = :o"
        ), {"g": gtin, "o": ordered_at})
    return res.rowcount or 0


def remove_codes(codes: list) -> int:
    """Убирает конкретные коды из запаса — подстраховка от двойной выдачи
    на путях без брони (загрузка КМ из файла, см. downloads.py)."""
    payload = [{"code": str(c)} for c in codes if c]
    if not payload:
        return 0
    # noinspection PyTypeChecker
    with write_lock("pool"), pg_engine.begin() as conn:
        return conn.execute(_sql("DELETE FROM pool_codes WHERE code = ANY(:codes)"),
                            {"codes": [p["code"] for p in payload]}).rowcount or 0


def all_rows() -> list[dict]:
    """Весь запас в прежнем формате списка — для резервной копии."""
    # noinspection PyTypeChecker
    with db_read() as conn:
        rows = conn.execute(_sql(
            "SELECT code, gtin, product_group, ordered_at, reserved_by, reserved_at "
            "FROM pool_codes ORDER BY ordered_at, code"
        )).fetchall()
    return [_row_to_dict(r) for r in rows]


def replace_all(rows: list) -> int:
    """Полная замена запаса (восстановление из бэкапа)."""
    # noinspection PyTypeChecker
    with write_lock("pool"), pg_engine.begin() as conn:
        conn.execute(_sql("DELETE FROM pool_codes"))
    return import_rows(rows)


def table_bytes() -> int:
    """Приблизительный объём данных таблицы — для статистики БД."""
    # noinspection PyTypeChecker
    with db_read() as conn:
        return int(conn.execute(_sql(
            "SELECT COALESCE(SUM(LENGTH(code) + LENGTH(gtin) + LENGTH(product_group) "
            "+ LENGTH(ordered_at) + LENGTH(COALESCE(reserved_by, '')) "
            "+ LENGTH(COALESCE(reserved_at, ''))), 0) FROM pool_codes"
        )).scalar_one())


def last_updated() -> str | None:
    # noinspection PyTypeChecker
    with db_read() as conn:
        return conn.execute(_sql(
            "SELECT MAX(COALESCE(reserved_at, ordered_at)) FROM pool_codes"
        )).scalar_one()


_ensure_schema()