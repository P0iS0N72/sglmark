"""История документов ГИС МТ (нанесение, ввод и вывод из оборота) — таблица БД.

Не kv_store: записи тяжёлые (productDoc, коды, сырой ответ), а правки идут
из разных потоков; построчные операции под замком записи атомарны и не затирают друг друга.
doc_history_codes — ключи КМ документов для связи с отчётами валидации
(app/services/doc_link.py) без перебора всех документов.
"""
from __future__ import annotations

import binascii
import threading
from collections import deque
from datetime import datetime, timedelta

from sqlalchemy import text as _sql

from app.core.fastjson import dumps as _jdumps, loads as _jloads
from app.core.config import TZ, DATA_RETENTION_DAYS
from app.core import cluster
from app.core.db import bulk_insert, changed as _db_changed, in_list, db_read, write_lock, pg_engine
from app.core.logging_setup import get_logger

log = get_logger("sglmark.hist_store")

# Вид документа → имя поля с идентификатором документа в ГИС МТ.
KINDS = {
    "util":     {"id_field": "reportId"},
    "circ":     {"id_field": "docId"},
    "withdraw": {"id_field": "docId"},
}

# Поля, нужные только при просмотре одного документа, — в список не попадают.
_HEAVY_FIELDS = ("productDoc", "codes", "sntins", "reportBody", "createRaw", "data")


# Версия истории: растёт при каждом изменении документов. По ней
# doc_link понимает, что найденные для отчётов документы устарели.
_version = [0]


def version() -> int:
    return _version[0]


_version_lock = threading.Lock()
# Журнал изменений истории: (версия, (kind, row_id) | None). По нему doc_link
# пересчитывает связи только у отчётов, которых касается новый документ;
# None — изменилось неизвестно что (удаление, восстановление) — пересчёт всех.
_journal: deque = deque(maxlen=2000)


def _bump(publish: bool = True, change: tuple | None = None) -> None:
    with _version_lock:   # записи на PostgreSQL идут из нескольких потоков сразу
        _version[0] += 1
        _journal.append((_version[0], change))
    if publish:
        # другие процессы сбросят свои кэши связей (или только задетые — по id)
        _db_changed("hist", ids=[f"a\t{change[0]}\t{change[1]}"] if change else None)


def changes_since(ver: int) -> list | None:
    """Изменения истории после версии ver: [(kind, row_id)]; None — журнал их
    не покрывает или среди них есть «неизвестное» (тогда пересчитать всё)."""
    with _version_lock:
        cur = _version[0]
        if ver >= cur:
            return []
        items = [x for x in _journal if x[0] > ver]
    if len(items) != cur - ver or any(c is None for _v, c in items):
        return None
    return [c for _v, c in items]


def _remote_change(ids) -> None:
    """Изменение в другом процессе. Смена статуса — точечная правка кэша связей
    (без пересчёта); новый документ — пересчёт только задетых отчётов."""
    if not ids:
        _bump(publish=False)
        return
    for x in ids:
        p = str(x).split("\t")
        if p[0] == "s" and len(p) == 4:
            for fn in list(_status_listeners):
                try:
                    fn(p[1], p[2], p[3])
                except (AttributeError, KeyError, TypeError, ValueError, RuntimeError):
                    _bump(publish=False)
        elif p[0] == "a" and len(p) == 3:
            _bump(publish=False, change=(p[1], p[2]))
        else:
            _bump(publish=False)


cluster.on_change("hist", _remote_change)
cluster.on_full_reload(lambda: _bump(publish=False))


def invalidate() -> None:
    """История заменена целиком (восстановление БД) — сбросить зависящие кэши."""
    _bump()


# Подписчики на смену статуса документа: (kind, doc_id, status). Смена статуса
# связей отчётов с документами не меняет — кэш правится точечно, без пересчёта.
_status_listeners: list = []


def on_status(fn) -> None:
    _status_listeners.append(fn)


def _notify_status(kind: str, doc_id: str, status: str) -> None:
    for fn in list(_status_listeners):
        try:
            fn(kind, doc_id, status)
        except (AttributeError, KeyError, TypeError, ValueError, RuntimeError):
            _bump()   # подписчик не должен ломать запись — просто сбросить кэш


def _now_iso() -> str:
    return datetime.now(TZ).isoformat()


def _ensure_schema() -> None:
    # noinspection PyTypeChecker
    with write_lock("hist"), pg_engine.begin() as conn:
        conn.execute(_sql("""
            CREATE TABLE IF NOT EXISTS doc_history (
                kind           TEXT NOT NULL,
                row_id         TEXT NOT NULL,
                doc_id         TEXT NOT NULL DEFAULT '',
                created_at     TEXT NOT NULL DEFAULT '',
                status         TEXT NOT NULL DEFAULT '',
                user_id        TEXT NOT NULL DEFAULT '',
                dl_id          TEXT NOT NULL DEFAULT '',
                task_id        TEXT NOT NULL DEFAULT '',
                val_session_id TEXT NOT NULL DEFAULT '',
                gtin           TEXT NOT NULL DEFAULT '',
                data           TEXT NOT NULL,
                PRIMARY KEY (kind, row_id)
            )
        """))
        # Список истории всегда идёт «свежие сверху» в пределах одного вида.
        conn.execute(_sql("CREATE INDEX IF NOT EXISTS idx_dh_kind_created "
                          "ON doc_history (kind, created_at DESC)"))
        # Поиск документа по его идентификатору в ГИС МТ и по связям с
        # отчётом валидации/выгрузкой (см. app/services/doc_link.py).
        conn.execute(_sql("CREATE INDEX IF NOT EXISTS idx_dh_doc ON doc_history (kind, doc_id)"))
        conn.execute(_sql("CREATE INDEX IF NOT EXISTS idx_dh_vs ON doc_history (val_session_id)"))
        conn.execute(_sql("CREATE INDEX IF NOT EXISTS idx_dh_dl ON doc_history (dl_id)"))
        conn.execute(_sql("CREATE INDEX IF NOT EXISTS idx_dh_task ON doc_history (task_id)"))
        # Незавершённые документы для фонового опроса статусов.
        conn.execute(_sql("CREATE INDEX IF NOT EXISTS idx_dh_status ON doc_history (kind, status)"))
        conn.execute(_sql("""
            CREATE TABLE IF NOT EXISTS doc_history_codes (
                kind    TEXT NOT NULL,
                row_id  TEXT NOT NULL,
                km_key  TEXT NOT NULL
            )
        """))
        # Главный запрос по этой таблице — «в каких документах есть вот эти
        # коды», поэтому индекс начинается с самого ключа.
        conn.execute(_sql("CREATE INDEX IF NOT EXISTS idx_dhc_key ON doc_history_codes (km_key)"))
        conn.execute(_sql("CREATE INDEX IF NOT EXISTS idx_dhc_row ON doc_history_codes (kind, row_id)"))


def codes_of(record: dict) -> list:
    """Коды маркировки документа: поле codes / sntins, иначе — из самого
    документа (products: uit_code / uitu_code / cis)."""
    codes = record.get("codes") or record.get("sntins") or []
    if codes:
        return list(codes)
    products = record.get("products") or []
    if not products and record.get("productDoc"):
        # Документы, сохранённые до появления поля codes: достаём коды из самого документа.
        try:
            import base64
            products = _jloads(base64.b64decode(record["productDoc"]).decode("utf-8")).get("products") or []
        except (ValueError, TypeError, AttributeError, binascii.Error, UnicodeDecodeError):
            # Испорченный productDoc — коды пусты, историю не роняем.
            products = []
    out = []
    for p in products:
        if isinstance(p, dict):
            c = p.get("uit_code") or p.get("uitu_code") or p.get("cis") or ""
            if c:
                out.append(str(c))
    return out


def codes_by_doc(kind: str, doc_id: str) -> list:
    """Коды документа по его номеру в ГИС МТ (первая найденная запись)."""
    # noinspection PyTypeChecker
    with db_read() as conn:
        r = conn.execute(_sql("SELECT data FROM doc_history WHERE kind=:k AND doc_id=:d LIMIT 1"),
                         {"k": kind, "d": str(doc_id)}).fetchone()
    return codes_of(_jloads(r[0])) if r else []


def _km_keys_of(record: dict) -> list:
    """Ключи КМ документа — то, по чему документы сопоставляются с отчётами.

    Импорт внутри функции: doc_link читает данные отсюда, и встречный
    импорт на уровне файла замкнул бы модули друг на друга.
    """
    from app.services.doc_link import km_key
    out, seen = [], set()
    for c in codes_of(record):
        k = km_key(c)
        if k and k not in seen:
            seen.add(k)
            out.append(k)
    return out


def _row_values(kind: str, record: dict) -> dict:
    idf = KINDS[kind]["id_field"]
    return {
        "kind": kind,
        "row_id": str(record.get("id") or record.get(idf) or ""),
        "doc_id": str(record.get(idf) or ""),
        "created_at": str(record.get("createdAt") or ""),
        "status": str(record.get("status") or ""),
        "user_id": str(record.get("user_id") or ""),
        "dl_id": str(record.get("dl_id") or ""),
        "task_id": str(record.get("task_id") or ""),
        "val_session_id": str(record.get("val_session_id") or ""),
        "gtin": str(record.get("gtin") or ""),
        "data": _jdumps(record),
    }


def row_values_for_dump(kind: str, record: dict) -> dict:
    """Значения колонок строки — для .sql-дампа (см. db_admin.py)."""
    return _row_values(kind, record)


def km_keys_for_dump(record: dict) -> list:
    """Ключи КМ документа — для .sql-дампа."""
    return _km_keys_of(record)


def _light(record: dict) -> dict:
    """Запись без тяжёлых полей — для списка.

    gtinCount отдаётся готовым, чтобы браузеру не раскодировать productDoc.
    """
    out = {k: v for k, v in record.items() if k not in _HEAVY_FIELDS}
    out["gtinCount"] = int(record.get("gtinCount") or 0)
    out["hasDetails"] = any(record.get(f) for f in _HEAVY_FIELDS)
    return out


def _count_gtins(record: dict) -> int:
    gtins = set()
    for k in _km_keys_of(record):
        if len(k) >= 16:
            gtins.add(k[2:16])
    return len(gtins)


def add(kind: str, record: dict) -> dict:
    """Добавить документ в историю. Одна вставка, а не перезапись списка."""
    rec = dict(record)
    rec.setdefault("createdAt", _now_iso())
    rec["gtinCount"] = _count_gtins(rec)
    vals = _row_values(kind, rec)
    keys = _km_keys_of(rec)
    # noinspection PyTypeChecker
    with write_lock("hist"), pg_engine.begin() as conn:
        conn.execute(_sql("""
            INSERT INTO doc_history (kind, row_id, doc_id, created_at, status, user_id,
                                     dl_id, task_id, val_session_id, gtin, data)
            VALUES (:kind, :row_id, :doc_id, :created_at, :status, :user_id,
                    :dl_id, :task_id, :val_session_id, :gtin, :data)
            ON CONFLICT (kind, row_id) DO UPDATE SET
                doc_id=excluded.doc_id, created_at=excluded.created_at,
                status=excluded.status, user_id=excluded.user_id, dl_id=excluded.dl_id,
                task_id=excluded.task_id, val_session_id=excluded.val_session_id,
                gtin=excluded.gtin, data=excluded.data
        """), vals)
        conn.execute(_sql("DELETE FROM doc_history_codes WHERE kind=:k AND row_id=:r"),
                     {"k": kind, "r": vals["row_id"]})
        if keys:
            bulk_insert(conn, "doc_history_codes", {"kind": "text", "row_id": "text", "km_key": "text"},
                        [{"kind": kind, "row_id": vals["row_id"], "km_key": x} for x in keys])
    _bump(change=(kind, vals["row_id"]) if vals["row_id"] and "\t" not in vals["row_id"] else None)
    return rec


def keys_of_row(kind: str, row_id: str) -> list:
    """Ключи КМ документа из таблицы кодов."""
    # noinspection PyTypeChecker
    with db_read() as conn:
        return [r[0] for r in conn.execute(_sql(
            "SELECT km_key FROM doc_history_codes WHERE kind = :k AND row_id = :r"),
            {"k": kind, "r": str(row_id)}).fetchall()]


def list_docs(kind: str, user_id: str = "", light: bool = True, limit: int = 0) -> list:
    sql = "SELECT data FROM doc_history WHERE kind=:k"
    params: dict = {"k": kind}
    if user_id:
        sql += " AND user_id=:u"
        params["u"] = user_id
    sql += " ORDER BY created_at DESC"
    if limit:
        sql += " LIMIT :lim"
        params["lim"] = int(limit)
    # noinspection PyTypeChecker
    with db_read() as conn:
        rows = conn.execute(_sql(sql), params).fetchall()
    out = [_jloads(r[0]) for r in rows]
    return [_light(r) for r in out] if light else out


def get(kind: str, row_id: str) -> dict | None:
    # noinspection PyTypeChecker
    with db_read() as conn:
        r = conn.execute(_sql("SELECT data FROM doc_history WHERE kind=:k AND row_id=:r"),
                         {"k": kind, "r": str(row_id)}).fetchone()
    return _jloads(r[0]) if r else None


def set_status(kind: str, row_id: str, status: str) -> bool:
    """Обновить статус одного документа — одна ячейка, а не весь список."""
    rec = get(kind, row_id)
    if rec is None:
        return False
    if rec.get("status") == status:
        return True            # не изменился — ни записи, ни сброса кэша связей
    rec["status"] = status
    # noinspection PyTypeChecker
    with write_lock("hist"), pg_engine.begin() as conn:
        conn.execute(_sql("UPDATE doc_history SET status=:s, data=:d WHERE kind=:k AND row_id=:r"),
                     {"s": status, "d": _jdumps(rec),
                      "k": kind, "r": str(row_id)})
        # Другие процессы правят статус в своём кэше связей точечно.
        doc_id = str(rec.get(KINDS[kind]["id_field"]) or "")
        _db_changed("hist", ids=[f"s\t{kind}\t{doc_id}\t{status}"] if doc_id and "\t" not in status
                    else None, conn=conn)
    _notify_status(kind, str(rec.get(KINDS[kind]["id_field"]) or ""), status)
    return True


def set_errors_by_doc(kind: str, doc_id: str, errors: list) -> int:
    """Сохранить ошибки ГИС МТ по документу (поле errors — до 1000 строк):
    по ним «Историю» объясняет, что не так и что сделать."""
    errs = [str(e)[:500] for e in errors if str(e).strip()][:1000]
    # noinspection PyTypeChecker
    with db_read() as conn:
        rows = conn.execute(_sql("SELECT row_id FROM doc_history WHERE kind=:k AND doc_id=:d"),
                            {"k": kind, "d": str(doc_id)}).fetchall()
    n = 0
    for (rid,) in rows:
        rec = get(kind, rid)
        if rec is None or (rec.get("errors") or []) == errs:
            continue
        rec["errors"] = errs
        # noinspection PyTypeChecker
        with write_lock("hist"), pg_engine.begin() as conn:
            conn.execute(_sql("UPDATE doc_history SET data=:d WHERE kind=:k AND row_id=:r"),
                         {"d": _jdumps(rec), "k": kind, "r": str(rid)})
        _bump(change=(kind, str(rid)) if "\t" not in str(rid) else None)
        n += 1
    return n


def set_status_by_doc(kind: str, doc_id: str, status: str) -> int:
    """Обновить статус по идентификатору документа в ГИС МТ.

    Именно так статус приходит от проверки: в ответе есть docId/reportId,
    а не наш внутренний идентификатор строки.
    """
    # noinspection PyTypeChecker
    with db_read() as conn:
        rows = conn.execute(_sql("SELECT row_id FROM doc_history WHERE kind=:k AND doc_id=:d"),
                            {"k": kind, "d": str(doc_id)}).fetchall()
    n = 0
    for r in rows:
        if set_status(kind, r[0], status):
            n += 1
    return n


def delete(kind: str, row_id: str) -> bool:
    # noinspection PyTypeChecker
    with write_lock("hist"), pg_engine.begin() as conn:
        res = conn.execute(_sql("DELETE FROM doc_history WHERE kind=:k AND row_id=:r"),
                           {"k": kind, "r": str(row_id)})
        conn.execute(_sql("DELETE FROM doc_history_codes WHERE kind=:k AND row_id=:r"),
                     {"k": kind, "r": str(row_id)})
    _bump()
    return bool(res.rowcount)


def clear(kind: str) -> int:
    # noinspection PyTypeChecker
    with write_lock("hist"), pg_engine.begin() as conn:
        n = conn.execute(_sql("SELECT COUNT(*) FROM doc_history WHERE kind=:k"), {"k": kind}).scalar() or 0
        conn.execute(_sql("DELETE FROM doc_history WHERE kind=:k"), {"k": kind})
        conn.execute(_sql("DELETE FROM doc_history_codes WHERE kind=:k"), {"k": kind})
    _bump()
    return int(n)


def count(kind: str = "") -> int:
    sql = "SELECT COUNT(*) FROM doc_history" + (" WHERE kind=:k" if kind else "")
    # noinspection PyTypeChecker
    with db_read() as conn:
        return int(conn.execute(_sql(sql), ({"k": kind} if kind else {})).scalar() or 0)


def last_updated(kind: str = "") -> str:
    sql = "SELECT MAX(created_at) FROM doc_history" + (" WHERE kind=:k" if kind else "")
    # noinspection PyTypeChecker
    with db_read() as conn:
        return conn.execute(_sql(sql), ({"k": kind} if kind else {})).scalar() or ""


def table_bytes(kind: str = "") -> int:
    sql = "SELECT COALESCE(SUM(LENGTH(data)), 0) FROM doc_history" + (" WHERE kind=:k" if kind else "")
    # noinspection PyTypeChecker
    with db_read() as conn:
        return int(conn.execute(_sql(sql), ({"k": kind} if kind else {})).scalar() or 0)


def pending(kind: str, final_statuses: tuple, max_age_days: int, limit: int) -> list:
    """Незавершённые документы для фонового опроса статусов."""
    cutoff = (datetime.now(TZ) - timedelta(days=max_age_days)).isoformat()
    placeholders = ", ".join(f":s{i}" for i in range(len(final_statuses))) or "''"
    params: dict = {"k": kind, "c": cutoff, "lim": int(limit)}
    for i, st in enumerate(final_statuses):
        params[f"s{i}"] = st
    sql = (f"SELECT data FROM doc_history WHERE kind=:k AND doc_id != '' "
           f"AND created_at >= :c AND status NOT IN ({placeholders}) "
           f"ORDER BY created_at DESC LIMIT :lim")
    # noinspection PyTypeChecker
    with db_read() as conn:
        return [_jloads(r[0]) for r in conn.execute(_sql(sql), params).fetchall()]


def find_candidates(kind: str, *, session_id: str = "", saved_doc_id: str = "",
                    dl_id: str = "", task_id: str = "", km_keys: list | None = None) -> list:
    """Документы, которые могут относиться к отчёту валидации.

    Каждая связь ищется своим индексом, найденные строки объединяются (UNION),
    затем читаются по первичному ключу.
    """
    parts = []
    params: dict = {"k": kind}
    if session_id:
        parts.append("SELECT row_id FROM doc_history WHERE val_session_id = :vs AND kind = :k")
        params["vs"] = str(session_id)
    if saved_doc_id:
        parts.append("SELECT row_id FROM doc_history WHERE kind = :k AND doc_id = :did")
        params["did"] = str(saved_doc_id)
    if dl_id:
        parts.append("SELECT row_id FROM doc_history WHERE dl_id = :dl AND kind = :k")
        params["dl"] = str(dl_id)
    if task_id:
        parts.append("SELECT row_id FROM doc_history WHERE task_id = :tk AND kind = :k")
        params["tk"] = str(task_id)
    keys = [k for k in (km_keys or []) if k][:50]
    if keys:
        cond = in_list("c", keys, params)
        parts.append(f"SELECT row_id FROM doc_history_codes WHERE km_key {cond} AND kind = :k")
    if not parts:
        return []
    # Строки — по первичному ключу (kind, row_id); свежие первыми сортируем
    # здесь: ORDER BY в SQL заставил бы перебрать все документы вида.
    sql = ("SELECT created_at, data FROM doc_history WHERE kind = :k AND row_id IN ("
           + " UNION ".join(parts) + ")")
    # noinspection PyTypeChecker
    with db_read() as conn:
        rows = conn.execute(_sql(sql), params).fetchall()
    rows.sort(key=lambda r: str(r[0] or ""), reverse=True)
    return [_jloads(r[1]) for r in rows]


def find_candidates_bulk(kind: str, reqs: list) -> list:
    """find_candidates() сразу для многих отчётов — несколько запросов на весь
    список вместо двух-трёх на каждый отчёт (с PostgreSQL каждый запрос —
    обращение к серверу по сети).

    reqs — [{session_id, saved_doc_id, dl_id, task_id, km_keys}]; ответ —
    списки кандидатов в том же порядке, свежие первыми."""
    links = [set() for _ in reqs]
    by_col: dict = {"val_session_id": {}, "doc_id": {}, "dl_id": {}, "task_id": {}}
    by_key: dict = {}
    for i, r in enumerate(reqs):
        for col, f in (("val_session_id", "session_id"), ("doc_id", "saved_doc_id"),
                       ("dl_id", "dl_id"), ("task_id", "task_id")):
            v = str(r.get(f) or "")
            if v:
                by_col[col].setdefault(v, []).append(i)
        for k in [k for k in (r.get("km_keys") or []) if k][:50]:
            by_key.setdefault(k, []).append(i)

    def _chunks(vals):
        vals = list(vals)
        for j in range(0, len(vals), 500):
            yield vals[j:j + 500]

    rows: dict = {}
    # noinspection PyTypeChecker
    with db_read() as conn:
        for col, m in by_col.items():
            for part in _chunks(m):
                params: dict = {"k": kind}
                cond = in_list("v", part, params)
                for v, rid in conn.execute(_sql(
                        f"SELECT {col}, row_id FROM doc_history WHERE {col} {cond} AND kind = :k"),
                        params).fetchall():
                    for i in m.get(v, ()):
                        links[i].add(rid)
        for part in _chunks(by_key):
            params = {"k": kind}
            cond = in_list("v", part, params)
            for v, rid in conn.execute(_sql(
                    f"SELECT km_key, row_id FROM doc_history_codes WHERE km_key {cond} AND kind = :k"),
                    params).fetchall():
                for i in by_key.get(v, ()):
                    links[i].add(rid)
        for part in _chunks(set().union(*links) if links else ()):
            params = {"k": kind}
            cond = in_list("v", part, params)
            for rid, created, data in conn.execute(_sql(
                    f"SELECT row_id, created_at, data FROM doc_history WHERE kind = :k AND row_id {cond}"),
                    params).fetchall():
                rows[rid] = (str(created or ""), _jloads(data))
    out = []
    for ln in links:
        found = [rows[r] for r in ln if r in rows]
        found.sort(key=lambda x: x[0], reverse=True)
        out.append([x[1] for x in found])
    return out


def link_rows_bulk(kind: str, reqs: list) -> list:
    """Связи отчётов с документами по полям (без состава): для каждого запроса
    {session_id, saved_doc_id, dl_id, task_id} — множество row_id документов."""
    links = [set() for _ in reqs]
    by_col: dict = {"val_session_id": {}, "doc_id": {}, "dl_id": {}, "task_id": {}}
    for i, r in enumerate(reqs):
        for col, f in (("val_session_id", "session_id"), ("doc_id", "saved_doc_id"),
                       ("dl_id", "dl_id"), ("task_id", "task_id")):
            v = str(r.get(f) or "")
            if v:
                by_col[col].setdefault(v, []).append(i)
    # noinspection PyTypeChecker
    with db_read() as conn:
        for col, m in by_col.items():
            vals = list(m)
            for j in range(0, len(vals), 2000):
                for v, rid in conn.execute(_sql(
                        f"SELECT {col}, row_id FROM doc_history WHERE kind = :k AND {col} = ANY(CAST(:v AS text[]))"),
                        {"k": kind, "v": vals[j:j + 2000]}).fetchall():
                    for i in m.get(v, ()):
                        links[i].add(rid)
    return links


def light_rows(kind: str, row_ids) -> dict:
    """{row_id: документ без тяжёлых полей} — только колонки и «count»; сам
    документ (с кодами) не разбирается."""
    idf = KINDS[kind]["id_field"]
    ids = list(row_ids)
    out: dict = {}
    # noinspection PyTypeChecker
    with db_read() as conn:
        for j in range(0, len(ids), 2000):
            for rid, doc_id, created, status, dl, task, vs, cnt in conn.execute(_sql(
                    "SELECT row_id, doc_id, created_at, status, dl_id, task_id, val_session_id, "
                    "(data::jsonb)->>'count' FROM doc_history "
                    "WHERE kind = :k AND row_id = ANY(CAST(:r AS text[]))"),
                    {"k": kind, "r": ids[j:j + 2000]}).fetchall():
                try:
                    n = int(float(cnt or 0))
                except (TypeError, ValueError):
                    n = 0
                out[rid] = {"_rid": rid, idf: doc_id, "createdAt": created, "status": status,
                            "dl_id": dl, "task_id": task, "val_session_id": vs, "count": n}
    return out


def find_by_codes(km_keys: list, kinds: tuple = ("util", "circ")) -> dict:
    """Где ещё встречались эти коды. {kind: [документы]} — свежие первыми.

    На этом стоит предупреждение о повторной отправке партии (см.
    app/routers/suz_reports.py).
    """
    keys = [k for k in (km_keys or []) if k][:200]
    if not keys:
        return {}
    ph = ", ".join(f":c{i}" for i in range(len(keys)))
    out: dict = {}
    for kind in kinds:
        params: dict = {"k": kind}
        for i, k in enumerate(keys):
            params[f"c{i}"] = k
        sql = (f"SELECT data FROM doc_history WHERE kind = :k AND row_id IN "
               f"(SELECT row_id FROM doc_history_codes WHERE kind = :k AND km_key IN ({ph})) "
               f"ORDER BY created_at DESC")
        # noinspection PyTypeChecker
        with db_read() as conn:
            rows = [_jloads(r[0]) for r in conn.execute(_sql(sql), params).fetchall()]
        if rows:
            out[kind] = rows
    return out


def matching_keys(kind: str, row_id: str, km_keys: list) -> int:
    """Сколько кодов из списка есть в конкретном документе."""
    keys = [k for k in (km_keys or []) if k][:200]
    if not keys:
        return 0
    ph = ", ".join(f":c{i}" for i in range(len(keys)))
    params: dict = {"k": kind, "r": str(row_id)}
    for i, k in enumerate(keys):
        params[f"c{i}"] = k
    # noinspection PyTypeChecker
    with db_read() as conn:
        return int(conn.execute(_sql(
            f"SELECT COUNT(*) FROM doc_history_codes WHERE kind=:k AND row_id=:r "
            f"AND km_key IN ({ph})"), params).scalar() or 0)


def prune(days: int = DATA_RETENTION_DAYS) -> int:
    """Удалить документы старше срока хранения."""
    cutoff = (datetime.now(TZ) - timedelta(days=days)).isoformat()
    # noinspection PyTypeChecker
    with write_lock("hist"), pg_engine.begin() as conn:
        conn.execute(_sql("DELETE FROM doc_history_codes WHERE row_id IN "
                          "(SELECT row_id FROM doc_history WHERE created_at < :c)"),
                     {"c": cutoff})
        res = conn.execute(_sql("DELETE FROM doc_history WHERE created_at < :c"), {"c": cutoff})
    if res.rowcount:
        _bump()
    return int(res.rowcount or 0)


def all_rows(kind: str) -> list:
    """Все записи вида целиком — для резервной копии."""
    return list_docs(kind, light=False)


_ensure_schema()
