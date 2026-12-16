"""Журнал событий по кодам маркировки — отдельная таблица БД.

Историю (движение) кода программа больше не показывает, поэтому по-кодовые
строки пишутся только для событий, которые нужны работе:
  scale_up / scale_down — где коды на весах, автоматическая выгрузка;
  val — масса по отчётам валидации и поиск повторной проверки кода;
  util / circ / withdraw — масса документов ГИС МТ.
Печать этикеток (print) учитывается только счётчиком в km_daily — без строк
по кодам. Ключ — km_key() (GTIN + серийный), т.к. КМ встречается с
криптохвостом и без.
"""
from __future__ import annotations

import time
from datetime import datetime, timedelta

from sqlalchemy import text as _sql
from sqlalchemy.exc import SQLAlchemyError

from app.core.config import TZ
from app.core.db import bulk_insert, create_triggers, db_read, in_list, pg_engine, write_lock
from app.core.logging_setup import get_logger

log = get_logger("sglmark.km_events")

# Журнал по кодам (весы, масса документов, повторная проверка) — 10 дней.
KEEP_DAYS = 10
# Итоги по дням (km_daily — статистика и графики главной) — год: это сотни
# строк в месяц, а не события по каждому коду; чистка журнала их не уменьшает.
STATS_KEEP_DAYS = 365
# События без строк по кодам — только итоги по дням.
COUNT_ONLY = ("print",)


def _now_iso() -> str:
    return datetime.now(TZ).isoformat()


def _ensure_schema() -> None:
    # noinspection PyTypeChecker
    with write_lock("km"), pg_engine.begin() as conn:
        conn.execute(_sql("""
            CREATE TABLE IF NOT EXISTS km_events (
                km_key  TEXT NOT NULL,
                gtin    TEXT NOT NULL DEFAULT '',
                event   TEXT NOT NULL,
                at      TEXT NOT NULL,
                login   TEXT NOT NULL DEFAULT '',
                detail  TEXT NOT NULL DEFAULT '',
                weight  INTEGER NOT NULL DEFAULT 0
            )
        """))
        conn.execute(_sql("CREATE INDEX IF NOT EXISTS idx_kme_key ON km_events (km_key)"))
        # Покрывающий индекс для daily().
        conn.execute(_sql("CREATE INDEX IF NOT EXISTS idx_kme_cov ON km_events (event, at, gtin, weight)"))
        # События одного документа или отчёта: масса документа, delete_detail().
        conn.execute(_sql("CREATE INDEX IF NOT EXISTS idx_kme_doc ON km_events (event, detail)"))
        _ensure_daily(conn)
        _ensure_doc_weight(conn)


# ── Итоги по дням (km_daily) ──
# Сколько кодов и какая масса за день — по событию, товару и пользователю.
# Ведут триггеры на km_events, поэтому графики главной читают сотни строк,
# а не миллионы событий.
_DAILY_TABLE = [
    """CREATE TABLE IF NOT EXISTS km_daily (
        day    TEXT NOT NULL,
        event  TEXT NOT NULL,
        gtin   TEXT NOT NULL DEFAULT '',
        login  TEXT NOT NULL DEFAULT '',
        n      INTEGER NOT NULL DEFAULT 0,
        weight BIGINT  NOT NULL DEFAULT 0,
        PRIMARY KEY (event, day, gtin, login)
    )""",
    # Чистка по сроку и удаление строк печати не трогают итоги: флаг keep_daily.
    "CREATE TABLE IF NOT EXISTS km_flags (k TEXT PRIMARY KEY)",
]
# Триггеры на команду: события из таблицы переходов сворачиваются по дням,
# и запись 5 000 кодов — одно обновление итогов.
_PG_DAILY_AGG = """SELECT substr(at, 1, 10) AS day, event, gtin, login,
                          COUNT(*) AS n, COALESCE(SUM(weight), 0) AS w
                   FROM {t} GROUP BY 1, 2, 3, 4"""
_PG_DAILY_ADD = f"""
        INSERT INTO km_daily (day, event, gtin, login, n, weight)
        {_PG_DAILY_AGG.format(t="new_rows")}
        ON CONFLICT (event, day, gtin, login) DO UPDATE
        SET n = km_daily.n + excluded.n, weight = km_daily.weight + excluded.weight;"""
_PG_DAILY_SUB = f"""
        UPDATE km_daily d SET n = d.n - o.n, weight = d.weight - o.w
        FROM ({_PG_DAILY_AGG.format(t="old_rows")}) o
        WHERE d.day = o.day AND d.event = o.event AND d.gtin = o.gtin AND d.login = o.login;
        DELETE FROM km_daily d USING (SELECT DISTINCT substr(at, 1, 10) AS day, event, gtin, login
                                      FROM old_rows) o
        WHERE d.day = o.day AND d.event = o.event AND d.gtin = o.gtin AND d.login = o.login AND d.n <= 0;"""
_DAILY_PG = [
    f"""CREATE OR REPLACE FUNCTION trg_kme_ins_f() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN {_PG_DAILY_ADD}
        RETURN NULL;
    END $$""",
    f"""CREATE OR REPLACE FUNCTION trg_kme_del_f() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
        IF EXISTS (SELECT 1 FROM km_flags WHERE k = 'keep_daily') THEN RETURN NULL; END IF;{_PG_DAILY_SUB}
        RETURN NULL;
    END $$""",
    f"""CREATE OR REPLACE FUNCTION trg_kme_upd_f() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN {_PG_DAILY_SUB}{_PG_DAILY_ADD}
        RETURN NULL;
    END $$""",
    "DROP TRIGGER IF EXISTS trg_kme_ins ON km_events",
    "CREATE TRIGGER trg_kme_ins AFTER INSERT ON km_events REFERENCING NEW TABLE AS new_rows "
    "FOR EACH STATEMENT EXECUTE FUNCTION trg_kme_ins_f()",
    "DROP TRIGGER IF EXISTS trg_kme_del ON km_events",
    "CREATE TRIGGER trg_kme_del AFTER DELETE ON km_events REFERENCING OLD TABLE AS old_rows "
    "FOR EACH STATEMENT EXECUTE FUNCTION trg_kme_del_f()",
    "DROP TRIGGER IF EXISTS trg_kme_upd ON km_events",
    "CREATE TRIGGER trg_kme_upd AFTER UPDATE ON km_events REFERENCING OLD TABLE AS old_rows "
    "NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION trg_kme_upd_f()",
]


def _ensure_daily(conn) -> None:
    """Таблица и триггеры.

    Итоги живут своим сроком: печать пишется только в них, а чистка журнала
    их не уменьшает, поэтому сверять их с журналом по числу строк нельзя."""
    for q in _DAILY_TABLE:
        conn.execute(_sql(q))
    create_triggers(conn, _DAILY_PG)


# ── Масса документов (km_doc_weight) ──
# Масса документа ГИС МТ по отчётам валидации: сумма по его кодам наибольшей
# массы из событий val (повторно проверенный код — один раз). Хранится и
# пересчитывается только для затронутых документов: при отправке документа,
# пересохранении отчёта валидации, чистке журнала.
DOC_EVENTS = ("util", "circ", "withdraw")
_DOC_IN = "('util', 'circ', 'withdraw')"


def _ensure_doc_weight(conn) -> None:
    conn.execute(_sql("""
        CREATE TABLE IF NOT EXISTS km_doc_weight (
            event TEXT NOT NULL,
            doc   TEXT NOT NULL,
            grams BIGINT NOT NULL DEFAULT 0,
            PRIMARY KEY (event, doc)
        )
    """))


def _delete_keep_daily(conn, sql: str, params: dict | None = None) -> int:
    """DELETE из km_events без уменьшения итогов km_daily."""
    conn.execute(_sql("INSERT INTO km_flags (k) VALUES ('keep_daily') ON CONFLICT (k) DO NOTHING"))
    try:
        return conn.execute(_sql(sql), params or {}).rowcount or 0
    finally:
        conn.execute(_sql("DELETE FROM km_flags WHERE k = 'keep_daily'"))


def _count_only(conn, rows) -> None:
    """Событие без строк по кодам — сразу в итоги по дням."""
    agg: dict = {}
    for r in rows:
        k = (r["a"][:10], r["e"], r["g"], r["u"])
        a = agg.setdefault(k, [0, 0])
        a[0] += 1
        a[1] += r["w"]
    conn.execute(_sql(
        "INSERT INTO km_daily (day, event, gtin, login, n, weight) VALUES (:d, :e, :g, :u, :n, :w) "
        "ON CONFLICT (event, day, gtin, login) DO UPDATE SET n = km_daily.n + excluded.n, weight = km_daily.weight + excluded.weight"),
        [{"d": d, "e": e, "g": g, "u": u, "n": n, "w": w} for (d, e, g, u), (n, w) in agg.items()])


def _docs_of_keys(conn, keys) -> set:
    """Документы, в которые входят эти коды."""
    out = set()
    keys = list(keys)
    step = 20000
    for i in range(0, len(keys), step):
        params: dict = {}
        cond = in_list("k", keys[i:i + step], params)
        for e, d in conn.execute(_sql(
                f"SELECT DISTINCT event, detail FROM km_events WHERE km_key {cond} "
                f"AND event IN {_DOC_IN} AND detail <> ''"), params).fetchall():
            out.add((e, d))
    return out


def _recalc_docs(conn, docs) -> None:
    for e, d in docs:
        if not d:
            continue
        grams = conn.execute(_sql(
            "SELECT SUM(w) FROM ("
            "  SELECT v.km_key, MAX(v.weight) AS w FROM km_events u "
            "  JOIN km_events v ON v.km_key = u.km_key AND v.event = 'val' "
            "  WHERE u.event = :e AND u.detail = :d GROUP BY v.km_key) t"), {"e": e, "d": d}).scalar()
        if grams is None:
            conn.execute(_sql("DELETE FROM km_doc_weight WHERE event = :e AND doc = :d"), {"e": e, "d": d})
        else:
            conn.execute(_sql(
                "INSERT INTO km_doc_weight (event, doc, grams) VALUES (:e, :d, :g) "
                "ON CONFLICT (event, doc) DO UPDATE SET grams = :g"), {"e": e, "d": d, "g": int(grams or 0)})


def ensure_schema() -> None:
    _ensure_schema()


try:
    _ensure_schema()
except SQLAlchemyError as _schema_err:  # журнал вспомогательный, без него приложение работает
    log.warning("km_events: таблица не создана: %s", _schema_err)


def _key(code) -> str:
    from app.services.doc_link import km_key
    return km_key(code)


def add_many(codes, event: str, user: str = "", detail: str = "", weights: dict | None = None,
             at: str = "") -> int:
    """Записывает событие для списка кодов.

    Не бросает исключений: сбой журнала не должен ломать загрузку в весы или печать."""
    try:
        ts = at or _now_iso()
        rows, seen = [], set()
        for c in codes or []:
            k = _key(c)
            if not k or k in seen:
                continue
            seen.add(k)
            w = 0
            if weights:
                try:
                    w = int(weights.get(c) or 0)
                except (TypeError, ValueError):
                    w = 0
            rows.append({"k": k, "g": k[2:16], "e": event, "a": ts, "u": user or "", "d": detail or "", "w": w})
        if not rows:
            return 0
        # noinspection PyTypeChecker
        with write_lock("km"), pg_engine.begin() as conn:
            if event in COUNT_ONLY:
                _count_only(conn, rows)
                return len(rows)
            bulk_insert(conn, "km_events",
                        {"km_key": "text", "gtin": "text", "event": "text", "at": "text",
                         "login": "text", "detail": "text", "weight": "bigint"},
                        [{"km_key": r["k"], "gtin": r["g"], "event": r["e"], "at": r["a"],
                          "login": r["u"], "detail": r["d"], "weight": r["w"]} for r in rows])
            if event in DOC_EVENTS:
                _recalc_docs(conn, {(event, detail or "")})
            elif event == "val":
                _recalc_docs(conn, _docs_of_keys(conn, seen))
        _maybe_prune()
        return len(rows)
    except (SQLAlchemyError, TypeError, ValueError, AttributeError) as e:
        log.warning("km_events: не записано событие %s: %s", event, e)
        return 0


_last_prune = [0.0]


def prune() -> int:
    """Удаляет события старше KEEP_DAYS и итоги по дням старше STATS_KEEP_DAYS.
    Возвращает, сколько событий удалено.

    Масса документов (km_doc_weight) при чистке не пересчитывается — остаётся
    посчитанной, пока документ есть в истории (документы живут дольше журнала);
    удаляется вместе с документом."""
    cutoff = (datetime.now(TZ) - timedelta(days=KEEP_DAYS)).isoformat()
    stats_cutoff = (datetime.now(TZ) - timedelta(days=STATS_KEEP_DAYS)).date().isoformat()
    # noinspection PyTypeChecker
    with write_lock("km"), pg_engine.begin() as conn:
        n = _delete_keep_daily(conn, "DELETE FROM km_events WHERE at < :c", {"c": cutoff})
        conn.execute(_sql("DELETE FROM km_daily WHERE day < :d"), {"d": stats_cutoff})
        try:
            # Точка сохранения: в PostgreSQL ошибка иначе отменила бы всю транзакцию.
            with conn.begin_nested():
                conn.execute(_sql(
                    "DELETE FROM km_doc_weight WHERE NOT EXISTS (SELECT 1 FROM doc_history h "
                    "WHERE h.kind = km_doc_weight.event AND h.doc_id = km_doc_weight.doc)"))
        except SQLAlchemyError as e:  # нет таблицы истории (старая база) — массы не трогаем
            log.warning("km_events: масса документов не почищена: %s", e)
    return n


def _maybe_prune() -> None:
    if time.time() - _last_prune[0] < 3600:
        return
    _last_prune[0] = time.time()
    prune()


def scale_state(codes) -> dict:
    """Где эти коды на весах: {"device", "uploaded", "downloaded", "total"}.

    uploaded — сколько кодов загружали в весы (scale_up); device — весы, куда
    ушло больше всего; downloaded — сколько из загруженных уже выгружено
    (scale_down позже последней загрузки).
    """
    keys = list({k for k in (_key(c) for c in (codes or [])) if k})
    out = {"device": "", "uploaded": 0, "downloaded": 0, "total": len(keys)}
    if not keys:
        return out
    up, down = {}, {}
    # noinspection PyTypeChecker
    with db_read() as conn:
        step = 20000
        for i in range(0, len(keys), step):
            params: dict = {}
            cond = in_list("k", keys[i:i + step], params)
            rows = conn.execute(_sql(
                f"SELECT km_key, event, at, detail FROM km_events WHERE event IN ('scale_up','scale_down') "
                f"AND km_key {cond}"), params).fetchall()
            for k, ev, at, det in rows:
                d = up if ev == "scale_up" else down
                if k not in d or at > d[k][0]:
                    d[k] = (at, det or "")
    by_dev: dict = {}
    for k, (at, det) in up.items():
        if det:
            by_dev[det] = by_dev.get(det, 0) + 1
        if k in down and down[k][0] >= at:
            out["downloaded"] += 1
    out["uploaded"] = len(up)
    out["device"] = max(by_dev, key=by_dev.get) if by_dev else ""
    return out


def device_has_results(device_name: str) -> bool:
    """На весах, вероятно, лежит файл результатов: последняя загрузка кодов
    в эти весы позже последней выгрузки с них (или выгрузок не было)."""
    if not device_name:
        return False
    # noinspection PyTypeChecker
    with db_read() as conn:
        up = conn.execute(_sql("SELECT MAX(at) FROM km_events WHERE event = 'scale_up' "
                               "AND (detail = :d OR detail LIKE :f)"),
                          {"d": device_name, "f": device_name + " (%"}).scalar()
        down = conn.execute(_sql("SELECT MAX(at) FROM km_events WHERE event = 'scale_down' AND detail = :d"),
                            {"d": device_name}).scalar()
    return bool(up) and (not down or str(up) > str(down))


def daily(event: str, since_iso: str, user: str = "") -> list[dict]:
    """Количество кодов по дням и товарам: [{day, gtin, n, weight}] — из km_daily."""
    sql = ("SELECT day, gtin, SUM(n), COALESCE(SUM(weight), 0) FROM km_daily "
           "WHERE event = :e AND day >= :s" + (" AND login = :u" if user else "") +
           " GROUP BY day, gtin")
    params = {"e": event, "s": str(since_iso or "")[:10]}
    if user:
        params["u"] = user
    # noinspection PyTypeChecker
    with db_read() as conn:
        rows = conn.execute(_sql(sql), params).fetchall()
    return [{"day": r[0], "gtin": r[1], "n": int(r[2]), "weight": int(r[3] or 0)} for r in rows]


def keys_of_detail(event: str, detail: str) -> list:
    """Ключи КМ одного документа (событие + номер документа), по порядку записи."""
    if not detail:
        return []
    try:
        with db_read() as conn:
            return [r[0] for r in conn.execute(_sql(
                "SELECT km_key FROM km_events WHERE event = :e AND detail = :d ORDER BY at"),
                {"e": event, "d": str(detail)}).fetchall()]
    except SQLAlchemyError as e:
        log.warning("km_events: ключи документа %s/%s не прочитаны: %s", event, detail, e)
        return []


def delete_detail(event: str, detail: str) -> int:
    """Убирает события одного источника (напр. отчёта валидации перед пересохранением)."""
    if not detail:
        return 0
    try:
        # noinspection PyTypeChecker
        with write_lock("km"), pg_engine.begin() as conn:
            if event == "val":
                keys = [r[0] for r in conn.execute(_sql(
                    "SELECT km_key FROM km_events WHERE event = 'val' AND detail = :d"), {"d": str(detail)}).fetchall()]
                docs = _docs_of_keys(conn, keys)
            else:
                docs = {(event, str(detail))} if event in DOC_EVENTS else set()
            res = conn.execute(_sql("DELETE FROM km_events WHERE event = :e AND detail = :d"),
                               {"e": event, "d": str(detail)})
            _recalc_docs(conn, docs)
        return res.rowcount or 0
    except SQLAlchemyError as e:
        log.warning("km_events: не удалены события %s/%s: %s", event, detail, e)
        return 0


def record_val_session(sess: dict) -> int:
    """Коды отчёта валидации (только отсканированные) с массой по отчёту."""
    rows = sess.get("report") or []
    if not rows:
        return 0
    sid = str(sess.get("id") or "")
    codes, weights = [], {}
    for r in rows:
        c = r.get("scanned") or ""
        if not c:
            continue
        if not isinstance(c, str):
            c = r.get("code") or ""
        codes.append(c)
        try:
            weights[c] = int(float(r.get("weight") or 0))
        except (TypeError, ValueError):
            weights[c] = 0
    delete_detail("val", sid)
    at = str(sess.get("date") or "")
    try:
        if at:
            at = datetime.fromisoformat(at.replace("Z", "+00:00")).astimezone(TZ).isoformat()
    except ValueError:
        at = ""
    return add_many(codes, "val", sess.get("user_login", ""), sid, weights=weights, at=at)


def val_weight_by_doc(event: str = "util") -> dict:
    """Масса по отчётам валидации для документов ГИС МТ: {id документа: граммы}.

    Повторно проверенный код считается один раз (см. km_doc_weight)."""
    try:
        # noinspection PyTypeChecker
        with db_read() as conn:
            rows = conn.execute(_sql("SELECT doc, grams FROM km_doc_weight WHERE event = :e"),
                                {"e": event}).fetchall()
        return {r[0]: int(r[1] or 0) for r in rows}
    except SQLAlchemyError as e:
        log.warning("km_events: масса по документам не прочитана: %s", e)
        return {}


