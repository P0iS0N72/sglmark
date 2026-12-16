from __future__ import annotations
import json
import os
import threading
import time
from datetime import datetime, timedelta

from fastapi import APIRouter, File, UploadFile
from fastapi.responses import FileResponse, JSONResponse
from fastapi.concurrency import run_in_threadpool

from app.core.fastjson import FastRoute, dumps
from app.core.config import (
    TZ, LOG_STORE_KEYS, POOL_F, UTIL_HIST_F, CIRC_HIST_F, WITHDRAW_HIST_F, VSD_DOCS_F,
    PARTY_NUMBERS_F, DB_MAINT_F,
)
from app.core import backups, cluster, hist_store, vsd_store, pool_store, party_store
from app.core.authz import require_role
from app.core.db import (ENTITY_TABLES, ROW_KEYS, db_exclusive, db_read, db_size_bytes, db_version,
                         pg_engine, get_cache_stats, load, save as _db_save)
from app.core.oplog import log_op
from app.core.diskspace import disk_info
from app.core.tmpfiles import temp_file_response, tmp_path
from app.stores import state

router = APIRouter(route_class=FastRoute, prefix="/api/db", tags=["db-admin"])

from sqlalchemy import text as _sql
from sqlalchemy.exc import SQLAlchemyError
from app.core.logging_setup import get_logger

log = get_logger("sglmark.db_admin")


@router.get("/stats")
def db_stats():
    """Общая статистика БД + разбивка по сторам (логическим таблицам приложения)."""
    try:
        # noinspection PyTypeChecker
        with db_read() as conn:
            stores = []
            for key in LOG_STORE_KEYS:
                row = conn.execute(_sql(
                    "SELECT data, length(data) AS sz, updated_at FROM kv_store WHERE key=:k"
                ), {"k": key}).fetchone()
                if row is None:
                    stores.append({"key": key, "rows": 0, "size": 0, "updated_at": None})
                else:
                    data_text, sz, upd = row
                    try:
                        parsed = json.loads(data_text)
                        rows = len(parsed) if isinstance(parsed, list) else 1
                    except (json.JSONDecodeError, TypeError):
                        rows = 0
                    stores.append({"key": key, "rows": rows, "size": sz, "updated_at": upd})

        db_size = db_size_bytes()
        cache_hits, cache_misses = get_cache_stats()
        cache_total = cache_hits + cache_misses
        cache_hit_pct = round(100.0 * cache_hits / cache_total, 1) if cache_total > 0 else None

        # Сторы в собственных таблицах (не kv_store) — цифры берём из них.
        # Остаток КМ.
        pool_row = {"key": POOL_F, "rows": pool_store.count(),
                    "size": pool_store.table_bytes(), "updated_at": pool_store.last_updated()}
        stores = [pool_row if st["key"] == POOL_F else st for st in stores]
        if not any(st["key"] == POOL_F for st in stores):
            stores.append(pool_row)

        # Ветеринарные документы «Меркурия».
        vsd_row = {"key": VSD_DOCS_F, "rows": vsd_store.count(),
                   "size": vsd_store.table_bytes(), "updated_at": vsd_store.last_updated()}
        stores = [vsd_row if st["key"] == VSD_DOCS_F else st for st in stores]
        if not any(st["key"] == VSD_DOCS_F for st in stores):
            stores.append(vsd_row)

        # Резерв номеров партий.
        party_row = {"key": PARTY_NUMBERS_F, "rows": party_store.count(),
                     "size": party_store.table_bytes(), "updated_at": party_store.last_updated()}
        stores = [party_row if st["key"] == PARTY_NUMBERS_F else st for st in stores]
        if not any(st["key"] == PARTY_NUMBERS_F for st in stores):
            stores.append(party_row)

        # Истории документов ГИС МТ.
        for kind, key in (("util", UTIL_HIST_F), ("circ", CIRC_HIST_F),
                          ("withdraw", WITHDRAW_HIST_F)):
            row = {"key": key, "rows": hist_store.count(kind),
                   "size": hist_store.table_bytes(kind),
                   "updated_at": hist_store.last_updated(kind)}
            stores = [row if st["key"] == key else st for st in stores]
            if not any(st["key"] == key for st in stores):
                stores.append(row)

        # Построчные списки — таблица kv_rows.
        try:
            # noinspection PyTypeChecker
            with db_read() as conn:
                heavy = dict(conn.execute(_sql(
                    "SELECT key, COALESCE(SUM(length(data)), 0) FROM kv_heavy GROUP BY key")).fetchall())
                rows_stats = list(conn.execute(_sql(
                    "SELECT key, COUNT(*), COALESCE(SUM(length(data)), 0), MAX(updated_at) "
                    "FROM kv_rows GROUP BY key")).fetchall())
                # Отчёты, выгрузки, заказы — в собственных таблицах.
                for t in ENTITY_TABLES:
                    n, sz, upd = conn.execute(_sql(
                        f"SELECT COUNT(*), COALESCE(SUM(length(data)), 0), MAX(updated_at) FROM {t}")).fetchone()
                    rows_stats.append((t, n, sz, upd))
                for key, n, sz, upd in rows_stats:
                    row = {"key": key, "rows": int(n or 0), "size": int(sz or 0) + int(heavy.get(key) or 0),
                           "updated_at": upd}
                    stores = [row if st["key"] == key else st for st in stores]
                    if not any(st["key"] == key for st in stores):
                        stores.append(row)
        except SQLAlchemyError:
            pass

        # Журнал событий кодов.
        try:
            # noinspection PyTypeChecker
            with db_read() as conn:
                n, sz, upd = conn.execute(_sql(
                    "SELECT COUNT(*), COALESCE(SUM(length(km_key) + length(gtin) + length(event) + length(at)"
                    " + length(login) + length(detail) + 8), 0), MAX(at) FROM km_events")).fetchone()
                stores.append({"key": "km_events", "rows": int(n or 0), "size": int(sz or 0), "updated_at": upd})
                # Черновики проверки сканером (таблица val_drafts) — app/routers/val_drafts.py.
                try:
                    n, sz, upd = conn.execute(_sql(
                        "SELECT COUNT(*), COALESCE(SUM(length(data) + length(label) + length(login) + 16), 0),"
                        " MAX(updated_at) FROM val_drafts")).fetchone()
                    stores.append({"key": "val_drafts", "rows": int(n or 0), "size": int(sz or 0), "updated_at": upd})
                except SQLAlchemyError:
                    pass
                # Корзина отчётов валидации и служебные настройки обслуживания — в kv_store.
                for key in ("val_sessions_trash", DB_MAINT_F):
                    if any(st["key"] == key for st in stores):
                        continue
                    row = conn.execute(_sql("SELECT data, length(data), updated_at FROM kv_store WHERE key=:k"),
                                       {"k": key}).fetchone()
                    if row is None:
                        stores.append({"key": key, "rows": 0, "size": 0, "updated_at": None})
                        continue
                    try:
                        parsed = json.loads(row[0])
                        rows_n = len(parsed) if isinstance(parsed, list) else 1
                    except (json.JSONDecodeError, TypeError):
                        rows_n = 0
                    stores.append({"key": key, "rows": rows_n, "size": row[1], "updated_at": row[2]})
        except SQLAlchemyError:
            pass

        return {
            "ok": True,
            "db_size": db_size,
            "cache_hit_pct": cache_hit_pct,
            "cache_hits": cache_hits,
            "cache_misses": cache_misses,
            "version": db_version(),
            "stores": stores,
        }
    except Exception as e:
        return {"ok": False, "error": str(e)}


def _run_vacuum(full: bool = False) -> None:
    """Обслуживание БД: full=False — ANALYZE (статистика планировщика),
    full=True — VACUUM (место удалённых строк освобождается для новых записей)."""
    with db_exclusive():
        raw_conn = pg_engine.connect().execution_options(isolation_level="AUTOCOMMIT")
        try:
            if full:
                raw_conn.execute(_sql("VACUUM (ANALYZE)"))
            else:
                raw_conn.execute(_sql("ANALYZE"))
        finally:
            raw_conn.close()


@router.post("/vacuum")
def db_vacuum(full: bool = False, actor: str = ""):
    """Ручной запуск обслуживания БД кнопками из раздела "Настройки → БД"."""
    require_role(actor, "admin")
    try:
        _run_vacuum(full)
        return {"ok": True}
    except Exception as e:
        return {"ok": False, "error": str(e)}


# ── Автообслуживание БД ──
# ANALYZE + VACUUM раз в 2 дня в 00:00 (ночью база свободна): после удалений
# PostgreSQL копит «мёртвые» строки. Время запуска хранится в БД — рестарт не
# сбрасывает график; если сервер был выключен в полночь — в следующую полночь.
_MAINTENANCE_KEY = "db_maintenance"
_MAINTENANCE_INTERVAL_DAYS = 2
_MAINTENANCE_HOUR = 0             # час запуска (местное время)
_MAINTENANCE_CHECK_SEC = 300      # как часто просыпается планировщик
_CLEANUP_INTERVAL_HOURS = 3       # автоочистка по срокам хранения


def _cleanup_now(trigger: str) -> dict:
    """Автоочистка по срокам хранения с сохранением результата для «Настройки → БД»."""
    from app.core.housekeeping import run_cleanup
    started = datetime.now(TZ)
    res = run_cleanup()
    state.db_maintenance["lastCleanup"] = started.isoformat()
    state.db_maintenance["lastCleanupResult"] = res
    _db_save(_MAINTENANCE_KEY, state.db_maintenance)
    if res.get("total"):
        log_op("system" if trigger == "auto" else "", "Автоочистка данных",
               f"Удалено записей: {res['total']}")
    return res


def _cleanup_due() -> bool:
    last = state.db_maintenance.get("lastCleanup", "")
    if not last:
        return True
    try:
        return (datetime.now(TZ) - datetime.fromisoformat(last)).total_seconds() >= _CLEANUP_INTERVAL_HOURS * 3600 - 60
    except (ValueError, TypeError):
        return True


def _next_maintenance(now: datetime | None = None) -> datetime:
    """Ближайший запуск: полночь через _MAINTENANCE_INTERVAL_DAYS дней после
    прошлого; пропущенный (сервер был выключен) — в ближайшую полночь."""
    now = now or datetime.now(TZ)
    midnight = now.replace(hour=_MAINTENANCE_HOUR, minute=0, second=0, microsecond=0)
    last = state.db_maintenance.get("lastRun", "")
    try:
        ld = datetime.fromisoformat(last).astimezone(TZ) if last else None
    except (ValueError, TypeError):
        ld = None
    at = (ld.replace(hour=_MAINTENANCE_HOUR, minute=0, second=0, microsecond=0)
          + timedelta(days=_MAINTENANCE_INTERVAL_DAYS)) if ld else midnight
    if at < midnight:
        at = midnight
    if at <= now and now.hour != _MAINTENANCE_HOUR:
        at = midnight + timedelta(days=1)
    return at


def _maintenance_due() -> bool:
    now = datetime.now(TZ)
    return now.hour == _MAINTENANCE_HOUR and _next_maintenance(now) <= now


def _backup_once() -> None:
    """Ежедневная резервная копия (app/core/backups.py). Мало места — пропуск."""
    if not backups.auto_due():
        return
    if disk_info().get("level") == "error":
        state.db_maintenance["lastBackupResult"] = "error: мало места на диске"
        _db_save(_MAINTENANCE_KEY, state.db_maintenance)
        return
    try:
        meta = backups.make_backup("auto")
        state.db_maintenance["lastBackupResult"] = "ok"
        log_op("system", "Резервная копия БД", f"{meta['name']} — {meta['rows']} строк")
    except Exception as e:  # noqa: BLE001 — сбой копии не должен останавливать обслуживание
        state.db_maintenance["lastBackupResult"] = f"error: {e}"
        log.error(f"[DB] Резервная копия не создана: {e}")
    _db_save(_MAINTENANCE_KEY, state.db_maintenance)


def _maintenance_once() -> None:
    _backup_once()
    if _cleanup_due():
        try:
            _cleanup_now("auto")
        except Exception as e:  # noqa: BLE001
            log.error(f"[DB] Автоочистка не выполнена: {e}")
    d = disk_info()   # ошибки перехватывает сама (ok=False)
    if d.get("ok") and d["level"] != "ok":
        log.warning(f"[DISK] мало места: свободно {d['free'] // 1024 ** 2} МБ ({d['freePct']}%)")
    if not _maintenance_due():
        return
    started = datetime.now(TZ)
    try:
        _run_vacuum(False)   # ANALYZE — статистика планировщика
        _run_vacuum(True)    # VACUUM  — место удалённых строк под новые записи
        state.db_maintenance["lastRun"] = started.isoformat()
        state.db_maintenance["lastResult"] = "ok"
        _db_save(_MAINTENANCE_KEY, state.db_maintenance)
        log_op("system", "Автообслуживание БД", "ANALYZE + VACUUM выполнены")
        log.info(f"[DB] Автообслуживание выполнено за {(datetime.now(TZ) - started).total_seconds():.1f} с")
    except Exception as e:
        # lastRun не обновляем, чтобы повторить при следующей проверке.
        state.db_maintenance["lastResult"] = f"error: {e}"
        _db_save(_MAINTENANCE_KEY, state.db_maintenance)
        log.info(f"[DB] Автообслуживание не выполнено: {e}")
def start_db_maintenance() -> None:
    """Фоновый поток обслуживания: проверка раз в _MAINTENANCE_CHECK_SEC секунд."""
    def _loop():
        time.sleep(120)  # не нагружаем старт приложения
        while True:
            try:
                # Несколько процессов: обслуживание и копии — только у ведущего.
                if cluster.is_leader():
                    _maintenance_once()
            except Exception as e:
                log.error(f"[DB] Ошибка планировщика обслуживания: {e}")
            time.sleep(_MAINTENANCE_CHECK_SEC)

    threading.Thread(target=_loop, daemon=True).start()


@router.get("/maintenance")
def db_maintenance_status():
    """Когда последний раз выполнялось автообслуживание и когда следующее."""
    last = state.db_maintenance.get("lastRun", "")
    nxt = _next_maintenance().isoformat()
    from app.core.housekeeping import retention_info
    lc = state.db_maintenance.get("lastCleanup", "")
    nc = ""
    if lc:
        try:
            nc = (datetime.fromisoformat(lc) + timedelta(hours=_CLEANUP_INTERVAL_HOURS)).isoformat()
        except (ValueError, TypeError):
            nc = ""
    return {"ok": True, "lastRun": last, "nextRun": nxt,
            "lastResult": state.db_maintenance.get("lastResult", ""),
            "intervalDays": _MAINTENANCE_INTERVAL_DAYS, "hour": _MAINTENANCE_HOUR,
            "lastCleanup": lc, "nextCleanup": nc,
            "cleanupHours": _CLEANUP_INTERVAL_HOURS,
            "lastCleanupResult": state.db_maintenance.get("lastCleanupResult") or {},
            "retention": retention_info(),
            "disk": disk_info()}


@router.post("/maintenance/run")
def db_maintenance_run(actor: str = ""):
    """Принудительный запуск обслуживания сейчас (сбрасывает недельный отсчёт)."""
    require_role(actor, "admin")
    try:
        started = datetime.now(TZ)
        cleaned = _cleanup_now("manual")
        _run_vacuum(False)
        _run_vacuum(True)
        state.db_maintenance["lastRun"] = started.isoformat()
        state.db_maintenance["lastResult"] = "ok"
        _db_save(_MAINTENANCE_KEY, state.db_maintenance)
        log_op(actor, "Обслуживание БД вручную", f"Очистка: удалено {cleaned.get('total', 0)}; ANALYZE + VACUUM выполнены")
        return {"ok": True, "cleaned": cleaned}
    except Exception as e:
        return {"ok": False, "error": str(e)}


@router.get("/backup-sql")
# noinspection SpellCheckingInspection
def db_backup_sql():
    """Бэкап в .sql: DROP + CREATE + INSERT.

    Накатывается через /api/db/restore-sql (или `psql -f файл.sql`)."""
    # noinspection PyTypeChecker
    with db_read() as conn:
        rows = conn.execute(_sql("SELECT key, data, updated_at FROM kv_store ORDER BY key")).fetchall()
    # Построчные списки (kv_rows) идут в дамп целиком в kv_store; при загрузке разложатся.
    _have = {r[0] for r in rows}
    _now = datetime.now(TZ).isoformat()
    rows = list(rows) + [(k, dumps(load(k, [])), _now)
                         for k in sorted(ROW_KEYS) if k not in _have]
    # Остаток КМ и история документов — свои таблицы, тоже в дамп, иначе откат
    # дампа рассогласует их с остальными данными.
    pool_rows = pool_store.all_rows()

    def _sql_quote(s):
        # Экранирование одинарных кавычек удвоением.
        return s.replace("'", "''")

    lines = [
        "-- SglMark database dump (PostgreSQL)",
        f"-- Создан: {datetime.now(TZ).isoformat()}",
        f"-- Строк: {len(rows)}",
        "",
        "BEGIN TRANSACTION;",
        "",
        "DROP TABLE IF EXISTS kv_store;",
        "CREATE TABLE kv_store (",
        "    key TEXT PRIMARY KEY,",
        "    data TEXT NOT NULL,",
        "    updated_at TEXT NOT NULL",
        ");",
        "CREATE INDEX idx_kv_store_updated_at ON kv_store (updated_at DESC);",
        # Построчные списки — из kv_store выше; старые строки убираем.
        "CREATE TABLE IF NOT EXISTS kv_rows (key TEXT NOT NULL, id TEXT NOT NULL, pos INTEGER NOT NULL,",
        "    data TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (key, id));",
        "DELETE FROM kv_rows;",
        "CREATE TABLE IF NOT EXISTS kv_heavy (key TEXT NOT NULL, id TEXT NOT NULL, field TEXT NOT NULL,",
        "    data TEXT NOT NULL, PRIMARY KEY (key, id, field));",
        "DELETE FROM kv_heavy;",
        "",
        "DROP TABLE IF EXISTS pool_codes;",
        "CREATE TABLE pool_codes (",
        "    code          TEXT PRIMARY KEY,",
        "    gtin          TEXT NOT NULL,",
        "    product_group TEXT NOT NULL DEFAULT '',",
        "    ordered_at    TEXT NOT NULL DEFAULT '',",
        "    reserved_by   TEXT,",
        "    reserved_at   TEXT",
        ");",
        "CREATE INDEX idx_pool_gtin_ordered ON pool_codes (gtin, ordered_at);",
        "CREATE INDEX idx_pool_reserved ON pool_codes (reserved_by);",
        "CREATE INDEX idx_pool_ordered ON pool_codes (ordered_at);",
        "",
        "DROP TABLE IF EXISTS doc_history;",
        "DROP TABLE IF EXISTS doc_history_codes;",
        "CREATE TABLE doc_history (",
        "    kind           TEXT NOT NULL,",
        "    row_id         TEXT NOT NULL,",
        "    doc_id         TEXT NOT NULL DEFAULT '',",
        "    created_at     TEXT NOT NULL DEFAULT '',",
        "    status         TEXT NOT NULL DEFAULT '',",
        "    user_id        TEXT NOT NULL DEFAULT '',",
        "    dl_id          TEXT NOT NULL DEFAULT '',",
        "    task_id        TEXT NOT NULL DEFAULT '',",
        "    val_session_id TEXT NOT NULL DEFAULT '',",
        "    gtin           TEXT NOT NULL DEFAULT '',",
        "    data           TEXT NOT NULL,",
        "    PRIMARY KEY (kind, row_id)",
        ");",
        "CREATE TABLE doc_history_codes (",
        "    kind    TEXT NOT NULL,",
        "    row_id  TEXT NOT NULL,",
        "    km_key  TEXT NOT NULL",
        ");",
        "CREATE INDEX idx_dh_kind_created ON doc_history (kind, created_at DESC);",
        "CREATE INDEX idx_dh_doc ON doc_history (kind, doc_id);",
        "CREATE INDEX idx_dh_vs ON doc_history (val_session_id);",
        "CREATE INDEX idx_dh_dl ON doc_history (dl_id);",
        "CREATE INDEX idx_dh_status ON doc_history (kind, status);",
        "CREATE INDEX idx_dhc_key ON doc_history_codes (km_key);",
        "CREATE INDEX idx_dhc_row ON doc_history_codes (kind, row_id);",
        "",
    ]
    for r in rows:
        key, data_text, updated_at = r
        ts = updated_at or datetime.now(TZ).isoformat()
        lines.append(
            f"INSERT INTO kv_store (key, data, updated_at) VALUES "
            f"('{_sql_quote(key)}', '{_sql_quote(data_text)}', '{_sql_quote(ts)}');"
        )
    for e in pool_rows:
        lines.append(
            "INSERT INTO pool_codes (code, gtin, product_group, ordered_at, reserved_by, reserved_at) "
            f"VALUES ('{_sql_quote(e['code'])}', '{_sql_quote(e.get('gtin', ''))}', "
            f"'{_sql_quote(e.get('productGroup', ''))}', '{_sql_quote(e.get('orderedAt', ''))}', "
            + (f"'{_sql_quote(e['reservedBy'])}'" if e.get("reservedBy") else "NULL") + ", "
            + (f"'{_sql_quote(e['reservedAt'])}'" if e.get("reservedAt") else "NULL") + ");"
        )
    hist_total = 0
    for kind in ("util", "circ", "withdraw"):
        for rec in hist_store.all_rows(kind):
            vals = hist_store.row_values_for_dump(kind, rec)
            lines.append(
                "INSERT INTO doc_history (kind, row_id, doc_id, created_at, status, user_id, "
                "dl_id, task_id, val_session_id, gtin, data) VALUES ("
                + ", ".join(f"'{_sql_quote(str(vals[c]))}'" for c in
                            ("kind", "row_id", "doc_id", "created_at", "status", "user_id",
                             "dl_id", "task_id", "val_session_id", "gtin", "data"))
                + ");")
            for key in hist_store.km_keys_for_dump(rec):
                lines.append("INSERT INTO doc_history_codes (kind, row_id, km_key) VALUES "
                             f"('{_sql_quote(kind)}', '{_sql_quote(str(vals['row_id']))}', "
                             f"'{_sql_quote(key)}');")
            hist_total += 1
    lines.append("")
    lines.append(f"-- Кодов в остатке КМ: {len(pool_rows)}")
    lines.append(f"-- Документов в истории ГИС МТ: {hist_total}")
    lines.append("COMMIT;")
    sql_text = "\n".join(lines)

    # noinspection SpellCheckingInspection
    fname = f"sglmark_backup_{datetime.now(TZ).strftime('%Y%m%d_%H%M%S')}.sql"
    path = tmp_path(fname)
    with open(path, "w", encoding="utf-8") as f:
        f.write(sql_text)
    return temp_file_response(path, fname, "application/sql")


@router.post("/restore-sql")
async def db_restore_sql(file: UploadFile = File(...), actor: str = ""):
    """Восстановление из .sql-файла (/api/db/backup-sql): весь файл одним
    запросом без параметров (несколько команд разрешены).

    Безопасность: выполняет произвольный SQL из файла; доступ — только admin
    (ограничения проверки — в app/core/authz.py).
    """
    require_role(actor, "admin")
    try:
        raw = await file.read()
        sql_text = raw.decode("utf-8")
        if not sql_text.strip():
            return {"ok": False, "error": "Файл пуст"}
        backups.make_backup("restore")   # текущее состояние — чтобы можно было вернуть
        with db_exclusive():
            raw_conn = pg_engine.raw_connection()
            try:
                cur = raw_conn.cursor()
                # NUL в тексте PostgreSQL не принимает; в дампе его быть не должно.
                cur.execute(sql_text.replace("\x00", ""))
                raw_conn.commit()
                cur.close()
            except Exception:
                raw_conn.rollback()
                raise
            finally:
                raw_conn.close()

        backups.after_restore()
        cluster.full_reload_everywhere()
        log_op(actor, "Восстановление БД из SQL-дампа", file.filename)
        return {"ok": True}
    except Exception as e:
        return {"ok": False, "error": str(e)}


# ── Резервные копии (app/core/backups.py) ──

@router.get("/backups")
def db_backups(actor: str = ""):
    require_role(actor, "admin")
    return {"ok": True, "items": backups.list_backups(), "keepHours": backups.KEEP_HOURS,
            "autoHour": backups.AUTO_HOUR,
            "lastResult": state.db_maintenance.get("lastBackupResult", ""),
            "dir": backups.BACKUP_DIR}


@router.post("/backups")
def db_backup_create(actor: str = ""):
    require_role(actor, "admin")
    try:
        meta = backups.make_backup("manual")
    except Exception as e:  # noqa: BLE001 — ответ с текстом ошибки, а не 500
        return {"ok": False, "error": str(e)}
    log_op(actor, "Резервная копия БД вручную", f"{meta['name']} — {meta['rows']} строк")
    return {"ok": True, "backup": meta}


@router.get("/backups/{name}/download")
def db_backup_download(name: str, actor: str = ""):
    require_role(actor, "admin")
    try:
        path = backups.path_of(name)
    except ValueError as e:
        return JSONResponse({"ok": False, "error": str(e)}, status_code=400)
    if not os.path.isfile(path):
        return JSONResponse({"ok": False, "error": "Копия не найдена"}, status_code=404)
    return FileResponse(path, filename=name, media_type="application/gzip")


@router.delete("/backups/{name}")
def db_backup_delete(name: str, actor: str = ""):
    require_role(actor, "admin")
    try:
        ok = backups.delete(name)
    except ValueError as e:
        return {"ok": False, "error": str(e)}
    if ok:
        log_op(actor, "Удалена резервная копия БД", name)
    return {"ok": ok} if ok else {"ok": False, "error": "Копия не найдена"}


@router.post("/backups/{name}/restore")
def db_backup_restore(name: str, actor: str = ""):
    require_role(actor, "admin")
    try:
        res = backups.restore(backups.path_of(name), actor)
    except Exception as e:  # noqa: BLE001 — транзакция откатилась, база прежняя
        return {"ok": False, "error": str(e)}
    log_op(actor, "Восстановление БД из резервной копии", f"{name} — {res['rows']} строк")
    return {"ok": True, **res}


@router.post("/restore-file")
async def db_restore_file(file: UploadFile = File(...), actor: str = ""):
    """Восстановление из скачанного ранее файла копии (.json.gz)."""
    require_role(actor, "admin")
    path = tmp_path(f"upload_{int(time.time())}.json.gz")
    res: dict = {}
    try:
        with open(path, "wb") as f:
            while True:
                chunk = await file.read(1 << 20)
                if not chunk:
                    break
                f.write(chunk)
        res = await run_in_threadpool(backups.restore, path, actor)
    except Exception as e:  # noqa: BLE001 — транзакция откатилась, база прежняя
        return {"ok": False, "error": str(e)}
    finally:
        try:
            os.remove(path)
        except OSError:
            pass
    log_op(actor, "Восстановление БД из файла копии", f"{file.filename} — {res['rows']} строк")
    return {"ok": True, **res}
