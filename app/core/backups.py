"""Резервные копии базы: полная копия всех таблиц программы в один файл.

Файл — data/backups/sglmark_ГГГГММДД_ЧЧММСС_<вид>.json.gz: сжатые строки JSON
(заголовок, затем по каждой таблице — описание колонок и строки, в конце —
итог). Копия снимается одним снимком базы (все таблицы на один момент),
запись в базу при этом не останавливается.

Автоматически — каждый день после AUTO_HOUR часов (app/routers/db_admin.py).
Хранятся только копии за последние сутки (KEEP_HOURS), но всегда хотя бы
одна — самая свежая. Перед восстановлением всегда снимается копия текущего
состояния — восстановление можно откатить.
"""
from __future__ import annotations

import gzip
import os
import re
import time
from datetime import datetime

from sqlalchemy import text as _sql

from app.core import db
from app.core.config import DATA_DIR, TZ
from app.core.fastjson import dumps as _dumps, loads as _loads
from app.core.logging_setup import get_logger

log = get_logger("sglmark.backups")

BACKUP_DIR = os.path.join(DATA_DIR, "backups")
FORMAT = "sglmark-backup"
VERSION = 1
KEEP_HOURS = 24          # копии старше суток удаляются (самая свежая — всегда остаётся)
AUTO_HOUR = 23           # с этого часа (местное время) — ежедневная копия
_CHUNK = 2000
# Служебные таблицы — не копируются.
_SKIP = {"km_flags", "sync_log", "ephemeral", "circ_queue"}
# Ведут триггеры: восстанавливаются последними, поверх насчитанного при вставке.
_DERIVED = ("pool_batches", "km_daily")
_NAME_RE = re.compile(r"^sglmark_\d{8}_\d{6}_(auto|manual|restore)\.json\.gz$")
KINDS = {"auto": "автоматически", "manual": "вручную", "restore": "перед восстановлением"}

# Одна копия или восстановление за раз — на все процессы.
_lock = db.cluster_lock("backups")


def _ensure_dir() -> None:
    os.makedirs(BACKUP_DIR, exist_ok=True)


def valid_name(name: str) -> bool:
    return bool(_NAME_RE.match(str(name or "")))


def path_of(name: str) -> str:
    if not valid_name(name):
        raise ValueError("Неверное имя файла копии")
    return os.path.join(BACKUP_DIR, name)


def _meta_path(path: str) -> str:
    return path[:-len(".json.gz")] + ".meta.json"


def _order(tables: list) -> list:
    return ([t for t in tables if t not in _SKIP and t not in _DERIVED]
            + [t for t in _DERIVED if t in tables])


# ── снятие копии ──

def _iter_pg():
    """(таблица, колонки, итератор пачек строк) — одним снимком REPEATABLE READ."""
    with db.pg_engine.connect() as conn:
        conn = conn.execution_options(isolation_level="REPEATABLE READ")
        with conn.begin():
            for t in _order(db.app_tables(conn)):
                res = conn.execution_options(yield_per=_CHUNK).execute(_sql(f'SELECT * FROM "{t}"'))
                yield t, list(res.keys()), res.partitions()


def _line(obj) -> bytes:
    return _dumps(obj).encode("utf-8") + b"\n"


def _json_value(v):
    if isinstance(v, (bytes, bytearray, memoryview)):
        return bytes(v).decode("utf-8", "replace")
    return v


def make_backup(kind: str = "manual", protect: tuple = ()) -> dict:
    """Снять копию. Возвращает описание файла (как в list_backups).
    protect — имена копий, которые чистка сейчас не трогает (восстанавливаемая)."""
    if kind not in KINDS:
        kind = "manual"
    _ensure_dir()
    with _lock:
        started = time.time()
        now = datetime.now(TZ)
        name = f"sglmark_{now.strftime('%Y%m%d_%H%M%S')}_{kind}.json.gz"
        path = os.path.join(BACKUP_DIR, name)
        tmp = path + ".part"
        counts: dict = {}
        engine = db.db_version()
        try:
            with gzip.open(tmp, "wb", compresslevel=5) as f:
                f.write(_line({"format": FORMAT, "version": VERSION, "created": now.isoformat(),
                               "kind": kind, "engine": engine}))
                for t, cols, parts in _iter_pg():
                    f.write(_line({"table": t, "columns": cols}))
                    n = 0
                    for rows in parts:
                        for r in rows:
                            f.write(_line([_json_value(v) for v in r]))
                        n += len(rows)
                    counts[t] = n
                f.write(_line({"end": True, "tables": counts}))
            os.replace(tmp, path)
        except BaseException:
            try:
                os.remove(tmp)
            except OSError:
                pass
            raise
        meta = {"name": name, "created": now.isoformat(), "kind": kind, "engine": engine,
                "size": os.path.getsize(path), "rows": sum(counts.values()), "tables": counts,
                "seconds": round(time.time() - started, 1)}
        with open(_meta_path(path), "wb") as mf:
            mf.write(_dumps(meta).encode("utf-8"))
    log.info("Резервная копия %s: %d строк, %.1f МБ за %.1f с", name, meta["rows"],
             meta["size"] / 1048576, meta["seconds"])
    prune(protect)
    return meta


# ── список и хранение ──

def list_backups() -> list:
    _ensure_dir()
    out = []
    for fn in os.listdir(BACKUP_DIR):
        if not valid_name(fn):
            continue
        p = os.path.join(BACKUP_DIR, fn)
        meta = {}
        try:
            with open(_meta_path(p), "rb") as mf:
                meta = _loads(mf.read())
        except (OSError, ValueError):
            pass
        st = os.stat(p)
        kind = fn.rsplit("_", 1)[-1].split(".")[0]
        created = meta.get("created") or datetime.strptime(fn[8:23], "%Y%m%d_%H%M%S").replace(tzinfo=TZ).isoformat()
        out.append({"name": fn, "created": created, "kind": kind, "kindText": KINDS.get(kind, kind),
                    "size": st.st_size, "rows": meta.get("rows"), "engine": meta.get("engine", "")})
    out.sort(key=lambda x: x["created"], reverse=True)
    return out


def prune(protect: tuple = ()) -> int:
    """Оставить копии за последние KEEP_HOURS часов (и всегда самую свежую);
    недописанные файлы — удалить."""
    _ensure_dir()
    removed = 0
    for fn in os.listdir(BACKUP_DIR):
        if fn.endswith(".part") and time.time() - os.path.getmtime(os.path.join(BACKUP_DIR, fn)) > 3600:
            try:
                os.remove(os.path.join(BACKUP_DIR, fn))
            except OSError:
                pass
    now = datetime.now(TZ)
    for b in list_backups()[1:]:
        if b["name"] in protect:
            continue
        try:
            age_h = (now - datetime.fromisoformat(b["created"])).total_seconds() / 3600
        except (TypeError, ValueError):
            age_h = KEEP_HOURS + 1
        if age_h > KEEP_HOURS and delete(b["name"]):
            removed += 1
    return removed


def delete(name: str) -> bool:
    p = path_of(name)
    ok = False
    for x in (p, _meta_path(p)):
        try:
            os.remove(x)
            ok = ok or x == p
        except OSError:
            pass
    return ok


def last_auto() -> str:
    for b in list_backups():
        if b["kind"] == "auto":
            return b["created"]
    return ""


def auto_due(now: datetime | None = None) -> bool:
    """Пора ли ежедневной копии: после AUTO_HOUR и сегодня её ещё не было.
    Сервер был выключен в это время — копия снимется при следующей проверке."""
    now = now or datetime.now(TZ)
    last = last_auto()
    if last[:10] == now.date().isoformat():
        return False
    if not last:
        return True
    return now.hour >= AUTO_HOUR or (now - datetime.fromisoformat(last)).total_seconds() > 36 * 3600


# ── восстановление ──

def check_file(path: str) -> dict:
    """Заголовок копии; ValueError — не копия программы или файл оборван."""
    try:
        with gzip.open(path, "rb") as f:
            head = _loads(f.readline() or b"{}")
            if head.get("format") != FORMAT:
                raise ValueError("Это не файл резервной копии SglMark")
            last = b""
            for line in f:
                last = line
            end = _loads(last or b"{}")
    except (OSError, EOFError) as e:
        raise ValueError(f"Файл копии повреждён: {e}") from None
    if not end.get("end"):
        raise ValueError("Файл копии неполный (оборван при записи или передаче)")
    head["tables"] = end.get("tables") or {}
    return head


def restore(path: str, actor: str = "") -> dict:
    """Заменить данные таблиц содержимым копии. Перед этим снимается копия
    текущего состояния. Всё — одной транзакцией: при ошибке база не меняется."""
    head = check_file(path)
    safety = make_backup("restore", protect=(os.path.basename(path),))
    done: dict = {}
    with _lock, db.db_exclusive():
        with db.pg_engine.begin() as conn, gzip.open(path, "rb") as f:
            existing = set(db.app_tables(conn))
            f.readline()
            table, use, idx, types, batch = None, [], [], {}, []

            def flush():
                if table and batch:
                    db.bulk_insert(conn, f'"{table}"', {c: types[c] for c in use},
                                   [{c: _cast(r[j], types[c]) for c, j in zip(use, idx)} for r in batch])
                    done[table] = done.get(table, 0) + len(batch)
                batch.clear()

            for line in f:
                obj = _loads(line)
                if isinstance(obj, list):
                    if table:
                        batch.append(obj)
                        if len(batch) >= _CHUNK:
                            flush()
                    continue
                flush()
                if obj.get("end"):
                    break
                t, cols = obj["table"], obj["columns"]
                if t not in existing or t in _SKIP:
                    table = None
                    continue
                table = t
                types = db.column_types(conn, t)
                use = [c for c in cols if c in types]
                idx = [cols.index(c) for c in use]
                conn.execute(_sql(f'DELETE FROM "{t}"'))
                done[t] = 0
    after_restore()
    from app.core import cluster
    cluster.full_reload_everywhere()
    log.warning("База восстановлена из копии %s (%s), %s: %d строк", os.path.basename(path),
                head.get("created", ""), actor or "—", sum(done.values()))
    return {"tables": done, "rows": sum(done.values()), "safety": safety["name"],
            "created": head.get("created", "")}


def _cast(v, t: str):
    if v is None:
        return None
    if t in ("integer", "bigint", "smallint"):
        try:
            return int(v)
        except (TypeError, ValueError):
            return 0
    if t in ("double precision", "real", "numeric"):
        try:
            return float(v)
        except (TypeError, ValueError):
            return 0.0
    v = v if isinstance(v, str) else str(v)
    return v.replace("\x00", "")


def after_restore() -> None:
    """Данные поменялись в обход программы: перечитать всё в память."""
    from app.stores import state
    from app.core import hist_store, km_events
    db.invalidate_cache()
    state.reload_all_stores()
    km_events.ensure_schema()
    hist_store.invalidate()
    from app.routers import shop_reports
    shop_reports.reload()
