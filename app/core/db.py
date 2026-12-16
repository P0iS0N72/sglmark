"""
Хранилище на PostgreSQL (SQLAlchemy Core + psycopg). Каждый стор — строка
kv_store (key + JSON) или построчный список в kv_rows; бизнес-код работает
с обычными list/dict через load()/save().

База задаётся обязательной переменной DATABASE_URL, например
postgresql://sglmark:пароль@db:5432/sglmark.
"""
from __future__ import annotations
import os
import threading
import time
from contextlib import contextmanager
from typing import Callable
from datetime import datetime

import sqlalchemy as _sa
from sqlalchemy import text as _sql
from sqlalchemy.exc import SQLAlchemyError

from app.core.config import TZ
from app.core.fastjson import dumps as _dumps, loads as _loads
from app.core.logging_setup import get_logger

log = get_logger("sglmark.db")

def _normalize_url(url: str) -> str:
    """postgres:// и postgresql:// → драйвер psycopg 3 (пакет psycopg)."""
    for pfx in ("postgres://", "postgresql://"):
        if url.startswith(pfx):
            return "postgresql+psycopg://" + url[len(pfx):]
    return url


DATABASE_URL = _normalize_url(os.environ.get("DATABASE_URL", "").strip())
if not DATABASE_URL.startswith("postgresql"):
    raise RuntimeError("Не задана база PostgreSQL: переменная DATABASE_URL, "
                       "например postgresql://sglmark:пароль@db:5432/sglmark")
# Несколько рабочих процессов (SGL_WORKERS, задаёт serve.py): процессы
# согласуют замки и данные в памяти через базу (app/core/cluster.py).
try:
    WORKERS = max(1, int(os.environ.get("SGL_WORKERS", "1") or 1))
except ValueError:
    WORKERS = 1
CLUSTER = WORKERS > 1
WORKER_ID = f"{os.uname().nodename if hasattr(os, 'uname') else 'host'}:{os.getpid()}:{int(time.time())}"

# Соединений на процесс (основной пул, затем запас сверх него): при
# нескольких процессах пул делится, чтобы не выйти за max_connections сервера.
_POOL = (max(4, 10 // WORKERS), max(8, 20 // WORKERS))


def _connect_with_retry(url, attempts=90, delay=1.0):
    """Подключение с повторами: сервер PostgreSQL может ещё запускаться
    (в Docker он стартует вместе с приложением)."""
    last_err = None
    for _ in range(attempts):
        try:
            # Пул соединений: чтения идут параллельно, запись — под замками
            # областей; pre_ping переподключает после рестарта сервера БД.
            eng = _sa.create_engine(url, future=True, pool_size=_POOL[0], max_overflow=_POOL[1],
                                    pool_timeout=30, pool_pre_ping=True, pool_recycle=1800)
            with eng.connect() as c:
                c.execute(_sql("SELECT 1"))
            return eng
        except Exception as e:
            last_err = e
            time.sleep(delay)
    raise RuntimeError(f"Не удалось подключиться к БД после {attempts} попыток: {last_err}")


_pg_engine = _connect_with_retry(DATABASE_URL)
log.info("БД: PostgreSQL %s", _pg_engine.url.render_as_string(hide_password=True))


class _MaintLock:
    """Замок «работа — общая, обслуживание — монопольно».

    Чтения и записи идут параллельно. Монопольно база
    нужна только VACUUM и восстановлению из копии. Повторный вход того же
    потока не ждёт — иначе поток, уже держащий доступ, встал бы в очередь за
    обслуживанием, которое ждёт его самого."""

    def __init__(self):
        self._cv = threading.Condition()
        self._readers = 0
        self._excl = False
        self._owner = None
        self._local = threading.local()

    def acquire_read(self):
        depth = getattr(self._local, "depth", 0)
        if depth or self._owner == threading.get_ident():
            self._local.depth = depth + 1
            return
        with self._cv:
            while self._excl:
                self._cv.wait()
            self._readers += 1
        self._local.depth = 1

    def release_read(self):
        depth = getattr(self._local, "depth", 0)
        self._local.depth = max(depth - 1, 0)
        if depth != 1 or self._owner == threading.get_ident():
            return
        with self._cv:
            self._readers -= 1
            if not self._readers:
                self._cv.notify_all()

    def acquire_excl(self):
        with self._cv:
            while self._excl:
                self._cv.wait()
            self._excl = True
            while self._readers:
                self._cv.wait()
            self._owner = threading.get_ident()

    def release_excl(self):
        with self._cv:
            self._excl = False
            self._owner = None
            self._cv.notify_all()


_maint = _MaintLock()


# ── Межпроцессные замки (несколько процессов) ──
# Рекомендательные замки сервера (pg_advisory_lock) на отдельных соединениях
# из своего пула: замок держится, пока открыто соединение, и снимается сам,
# если процесс упал. Обслуживание (VACUUM, восстановление) — монопольный
# замок _MAINT_KEY; записи берут его же в общем режиме и ждут обслуживания.
_lock_engine = None
if CLUSTER:
    _lock_engine = _sa.create_engine(DATABASE_URL, future=True, isolation_level="AUTOCOMMIT", pool_size=2,
                                     max_overflow=40, pool_timeout=60, pool_pre_ping=True, pool_recycle=1800)


# Запуск процессов — по очереди: создание таблиц и сборка
# статики не идут одновременно в нескольких процессах. Замок снимает
# startup_done() в конце main.py (или закрытие соединения при падении).
_startup_conn: "_sa.engine.Connection | None" = None


def _startup_lock() -> None:
    global _startup_conn
    if not CLUSTER:
        return
    _startup_conn = _lock_engine.connect()
    _startup_conn.execute(_sql("SELECT pg_advisory_lock(:k)"), {"k": adv_key("sglmark:startup")})


def startup_done() -> None:
    global _startup_conn
    conn: "_sa.engine.Connection | None" = _startup_conn
    _startup_conn = None
    if conn is not None:
        try:
            conn.execute(_sql("SELECT pg_advisory_unlock(:k)"), {"k": adv_key("sglmark:startup")})
        finally:
            conn.close()


def adv_key(name: str) -> int:
    """64-битный ключ рекомендательного замка по имени."""
    import hashlib
    return int.from_bytes(hashlib.blake2b(name.encode("utf-8"), digest_size=8).digest(), "big", signed=True)


_MAINT_KEY = adv_key("sglmark:maintenance")
_startup_lock()


def lock_connection():
    """Соединение для замков (отдельный пул, AUTOCOMMIT). Только при CLUSTER."""
    return _lock_engine.connect()


# Синхронизация данных в памяти перед работой с ними под замком; задаёт
# app/core/cluster.py. Вызывается с ключами kv, которые охраняет замок.
_sync_hooks: list[Callable[[tuple], None]] = []
_tls = threading.local()


def set_sync_hook(fn: Callable[[tuple], None]) -> None:
    _sync_hooks[:] = [fn]


def _held_keys() -> set:
    hk = getattr(_tls, "keys", None)
    if hk is None:
        hk = _tls.keys = set()
    return hk


class ClusterLock:
    """Замок, общий для всех потоков процесса и (при CLUSTER) для всех
    процессов: threading-замок + рекомендательный замок PostgreSQL.

    reentrant — повторный вход того же потока (как RLock); keys — ключи
    kv, которые замок охраняет: при первом входе они сверяются с базой
    (изменения из других процессов), чтобы работать со свежими данными.
    gate — запись в базу: ждёт монопольного обслуживания (VACUUM, восстановление)."""

    def __init__(self, name: str, reentrant: bool = True, keys: tuple = (), gate: bool = False):
        self.name = name
        self.keys = tuple(keys)
        self.gate = gate
        self._local = threading.RLock() if reentrant else threading.Lock()
        self._reentrant = reentrant
        self._owner = None
        self._depth = 0
        self._conn = None
        self._key = adv_key("sglmark:" + name)
        self._synced: tuple = ()

    # Только локальная часть — для применения изменений из других процессов.
    @property
    def local(self):
        return self._local

    def acquire(self, blocking: bool = True, timeout: float = -1) -> bool:
        me = threading.get_ident()
        if self._reentrant and self._owner == me:
            self._local.acquire()
            self._depth += 1
            return True
        if not self._local.acquire(blocking, timeout if blocking else -1):
            return False
        gated = False
        try:
            if self.gate:
                _maint.acquire_read()
                gated = True
            if CLUSTER and not self._cluster_acquire(blocking, timeout):
                if gated:
                    _maint.release_read()
                self._local.release()
                return False
        except BaseException:
            if gated:
                _maint.release_read()
            self._local.release()
            raise
        self._owner = me
        self._depth = 1
        if CLUSTER and _sync_hooks and self.keys:
            held = _held_keys()
            fresh = tuple(k for k in self.keys if k not in held)
            if fresh:
                held.update(fresh)
                self._synced = fresh
                try:
                    for hook in _sync_hooks:
                        hook(fresh)
                except Exception as e:  # noqa: BLE001 — сверка не должна ломать запись
                    log.warning("Синхронизация %s не выполнена: %s", fresh, e)
        return True

    def _cluster_acquire(self, blocking: bool, timeout: float) -> bool:
        conn = lock_connection()
        try:
            if self.gate:
                conn.execute(_sql("SELECT pg_advisory_lock_shared(:m)"), {"m": _MAINT_KEY})
            if blocking and timeout < 0:
                conn.execute(_sql("SELECT pg_advisory_lock(:k)"), {"k": self._key})
            else:
                deadline = time.monotonic() + (timeout if blocking else 0)
                while True:
                    if conn.execute(_sql("SELECT pg_try_advisory_lock(:k)"), {"k": self._key}).scalar():
                        break
                    if time.monotonic() >= deadline:
                        if self.gate:
                            conn.execute(_sql("SELECT pg_advisory_unlock_shared(:m)"), {"m": _MAINT_KEY})
                        conn.close()
                        return False
                    time.sleep(0.05)
        except BaseException:
            conn.close()   # закрытое соединение снимает его замки
            raise
        self._conn = conn
        return True

    def release(self) -> None:
        self._depth -= 1
        if self._depth:
            self._local.release()
            return
        self._owner = None
        if self._synced:
            _held_keys().difference_update(self._synced)
            self._synced = ()
        conn, self._conn = self._conn, None
        if conn is not None:
            try:
                conn.execute(_sql("SELECT pg_advisory_unlock(:k)"), {"k": self._key})
                if self.gate:
                    conn.execute(_sql("SELECT pg_advisory_unlock_shared(:m)"), {"m": _MAINT_KEY})
                conn.close()
            except Exception as e:  # noqa: BLE001 — замок снимется с закрытием соединения
                log.warning("Замок %s: ошибка снятия (%s) — соединение закрыто", self.name, e)
                try:
                    conn.invalidate()
                except SQLAlchemyError:
                    pass
        if self.gate:
            _maint.release_read()
        self._local.release()

    def locked(self) -> bool:
        """Занят ли замок кем-то (этим или другим процессом)."""
        if self._owner is not None:
            return True
        if not CLUSTER:
            if self._reentrant:
                return False
            return self._local.locked()
        with lock_connection() as conn:
            if conn.execute(_sql("SELECT pg_try_advisory_lock(:k)"), {"k": self._key}).scalar():
                conn.execute(_sql("SELECT pg_advisory_unlock(:k)"), {"k": self._key})
                return False
            return True

    def __enter__(self):
        self.acquire()
        return self

    def __exit__(self, *_exc):
        self.release()
        return False


_write_locks: dict = {}
_write_locks_guard = threading.Lock()


def write_lock(name: str):
    """Замок записи области name: `with write_lock("pool"), pg_engine.begin() as conn`.

    Свой замок на область (остаток КМ, журнал кодов, ключ kv…): запись
    черновика не ждёт брони кодов, а внутри области порядок сохраняется
    (счётчики, бронь FIFO); при нескольких процессах — общий для них."""
    lk = _write_locks.get(name)
    if lk is None:
        with _write_locks_guard:
            lk = _write_locks.get(name)
            if lk is None:
                lk = ClusterLock(name, keys=(name[3:],) if name.startswith("kv:") else (), gate=True)
                _write_locks[name] = lk
    return lk


_cluster_locks: dict = {}


def cluster_lock(name: str, reentrant: bool = True, keys: tuple = ()) -> ClusterLock:
    """Именованный замок «для всех процессов» (весы, отправка документа…)."""
    lk = _cluster_locks.get(name)
    if lk is None:
        with _write_locks_guard:
            lk = _cluster_locks.setdefault(name, ClusterLock(name, reentrant=reentrant, keys=keys))
    return lk


def _make_read_engine():
    """Пул соединений только для чтения — не ждёт замка записи. Режим
    AUTOCOMMIT — без BEGIN/ROLLBACK вокруг каждого чтения (одно обращение
    к серверу вместо трёх)."""
    return _sa.create_engine(DATABASE_URL, future=True, isolation_level="AUTOCOMMIT",
                             pool_size=_POOL[0], max_overflow=_POOL[1], pool_timeout=30,
                             pool_pre_ping=True, pool_recycle=1800)


# noinspection PyTypeChecker
with _pg_engine.begin() as _conn:
    _conn.execute(_sql("""
        CREATE TABLE IF NOT EXISTS kv_store (
            key TEXT PRIMARY KEY,
            data TEXT NOT NULL,
            updated_at TEXT NOT NULL
        )
    """))
    _conn.execute(_sql("CREATE INDEX IF NOT EXISTS idx_kv_store_updated_at ON kv_store (updated_at DESC)"))


def _now_iso():
    return datetime.now(TZ).isoformat()


_read_engine = _make_read_engine()


@contextmanager
def db_read():
    """Соединение для чтения, без замка записи.

    Для изменений — `with write_lock("область"), pg_engine.begin() as conn`."""
    _maint.acquire_read()
    try:
        with _read_engine.connect() as conn:
            yield conn
    finally:
        _maint.release_read()


@contextmanager
def db_exclusive():
    """Монопольный доступ к базе — для VACUUM и восстановления из копии:
    ждёт окончания начатых чтений, новые чтения и записи ждут его."""
    _maint.acquire_excl()
    conn = None
    try:
        if CLUSTER:
            # Записи всех процессов берут этот замок в общем режиме — ждём их.
            conn = lock_connection()
            conn.execute(_sql("SELECT pg_advisory_lock(:m)"), {"m": _MAINT_KEY})
        yield                # записи ждут через _maint
    finally:
        if conn is not None:
            try:
                conn.execute(_sql("SELECT pg_advisory_unlock(:m)"), {"m": _MAINT_KEY})
            finally:
                conn.close()
        _maint.release_excl()


# ── Списки, которые хранятся построчно ──
# Каждый элемент — строка таблицы; save() пишет только изменившиеся элементы.
# Отчёты валидации, выгрузки и заказы — в собственных таблицах (ENTITY_TABLES)
# с колонками для поиска и индексами; прочие списки — в общей kv_rows.
# Тяжёлые поля элементов (коды, записи выгрузки, отчёт валидации) лежат
# отдельно в kv_heavy: смена статуса не переписывает тысячи кодов.
ROW_KEYS = {"orders", "downloads", "val_sessions", "val_sessions_trash", "operations_log", "shop_reports"}
_SESSION_HEAVY = ("report", "scanned", "okMap", "fails")
HEAVY_FIELDS = {
    "orders": ("codes",),
    "downloads": ("records",),
    "val_sessions": _SESSION_HEAVY,
    "val_sessions_trash": _SESSION_HEAVY,
    "shop_reports": ("codes",),
}
# Таблица = ключ; колонка: поля элемента, первое непустое из которых в неё пишется.
ENTITY_TABLES = {
    "val_sessions": {"at": ("date", "createdAt"), "user_id": ("user_id",), "login": ("user_login",),
                     "gtin": ("gtin",), "dl_id": ("dlId",)},
    "downloads": {"at": ("createdAt",), "login": ("user_login",), "gtin": ("gtin",), "device": ("device",)},
    "orders": {"at": ("createdAt",), "gtin": ("gtin",), "status": ("status",), "order_id": ("orderId",)},
}

# noinspection PyTypeChecker
with _pg_engine.begin() as _conn:
    _conn.execute(_sql("""
        CREATE TABLE IF NOT EXISTS kv_rows (
            key        TEXT NOT NULL,
            id         TEXT NOT NULL,
            pos        INTEGER NOT NULL,
            data       TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            PRIMARY KEY (key, id)
        )
    """))
    _conn.execute(_sql("CREATE INDEX IF NOT EXISTS idx_kv_rows_pos ON kv_rows (key, pos)"))
    _conn.execute(_sql("""
        CREATE TABLE IF NOT EXISTS kv_heavy (
            key   TEXT NOT NULL,
            id    TEXT NOT NULL,
            field TEXT NOT NULL,
            data  TEXT NOT NULL,
            PRIMARY KEY (key, id, field)
        )
    """))
    for _ent_t, _ent_cols in ENTITY_TABLES.items():
        _conn.execute(_sql(
            f"CREATE TABLE IF NOT EXISTS {_ent_t} (id TEXT PRIMARY KEY, pos BIGINT NOT NULL, data TEXT NOT NULL, "
            f"updated_at TEXT NOT NULL, " + ", ".join(f"{c} TEXT NOT NULL DEFAULT ''" for c in _ent_cols) + ")"))
        _conn.execute(_sql(f"CREATE INDEX IF NOT EXISTS idx_{_ent_t}_pos ON {_ent_t} (pos)"))
        for _ent_c in _ent_cols:
            _conn.execute(_sql(f"CREATE INDEX IF NOT EXISTS idx_{_ent_t}_{_ent_c} ON {_ent_t} ({_ent_c})"))
    # Журнал изменений — для процессов, держащих данные в памяти (CLUSTER).
    _conn.execute(_sql("""
        CREATE TABLE IF NOT EXISTS sync_log (
            seq  BIGSERIAL PRIMARY KEY,
            key  TEXT NOT NULL,
            ids  TEXT,
            src  TEXT NOT NULL,
            at   TIMESTAMPTZ NOT NULL DEFAULT now()
        )
    """))
    _conn.execute(_sql("CREATE INDEX IF NOT EXISTS idx_sync_log_key ON sync_log (key, seq)"))
    _conn.execute(_sql("""
        CREATE TABLE IF NOT EXISTS ephemeral (
            name TEXT PRIMARY KEY,
            data TEXT NOT NULL,
            at   TIMESTAMPTZ NOT NULL DEFAULT now()
        )
    """))


# Номер последнего изменения на момент запуска: данные в памяти читаются
# после него, всё более позднее этот процесс подтянет из sync_log.
START_SEQ = 0
if CLUSTER:
    with _pg_engine.connect() as _conn:
        START_SEQ = int(_conn.execute(_sql("SELECT COALESCE(MAX(seq), 0) FROM sync_log")).scalar() or 0)


# ── Журнал изменений (несколько процессов) ──
# Каждая запись в kv_store/таблицы списков отмечается строкой sync_log в той
# же транзакции; другие процессы по ней перечитывают изменённое
# (app/core/cluster.py). Без CLUSTER ничего не пишется.
_LOG_IDS_MAX = 300


def log_change(conn, key: str, ids=None) -> None:
    """Отметить изменение ключа key (ids — изменённые строки; None — всё значение)."""
    if not CLUSTER:
        return
    if ids is not None:
        ids = sorted({str(i) for i in ids})
        if not ids:
            return
        ids = None if len(ids) > _LOG_IDS_MAX else "\n".join(ids)
    conn.execute(
        _sql(
            "WITH ins AS ("
            "  INSERT INTO sync_log (key, ids, src) VALUES (:k, :i, :s) RETURNING seq"
            ") SELECT pg_notify('sgl_sync', CAST(ins.seq AS TEXT) || ':' || :s) FROM ins"
        ),
        {"k": key, "i": ids, "s": WORKER_ID},
    )


def changed(key: str, ids=None, conn=None) -> None:
    """Отметить изменение не-kv данных (история документов, черновики…), чтобы
    другие процессы сбросили свои кэши. conn — текущая транзакция записи."""
    if not CLUSTER:
        return
    if conn is not None:
        log_change(conn, key, ids)
        return
    with _pg_engine.begin() as c:
        log_change(c, key, ids)


# ── Временные значения, общие для процессов ──
# Итог автовыгрузки, результат получения КМ по заказу и т.п. — то, что один
# процесс записывает, а другой (куда придёт опрос браузера) читает.
# Один процесс — словарь в памяти, как раньше.
_eph_mem: dict = {}


def eph_get(name: str, default=None):
    if not CLUSTER:
        v = _eph_mem.get(name)
        return v[1] if v is not None else default
    with db_read() as conn:
        row = conn.execute(_sql("SELECT data FROM ephemeral WHERE name = :n"), {"n": name}).fetchone()
    return _loads(row[0]) if row else default


def eph_set(name: str, value) -> None:
    if not CLUSTER:
        now = time.time()
        if value is None:
            _eph_mem.pop(name, None)
        else:
            _eph_mem[name] = (now, value)
        if len(_eph_mem) > 200:   # старше суток — не нужны
            for k in [k for k, v in list(_eph_mem.items()) if now - v[0] > 86400]:
                _eph_mem.pop(k, None)
        return
    with _pg_engine.begin() as conn:
        if value is None:
            conn.execute(_sql("DELETE FROM ephemeral WHERE name = :n"), {"n": name})
        else:
            conn.execute(_sql("INSERT INTO ephemeral (name, data, at) VALUES (:n, :d, now()) "
                              "ON CONFLICT (name) DO UPDATE SET data = excluded.data, at = now()"),
                         {"n": name, "d": _dumps(value)})


def eph_prune(max_age_sec: int = 86400) -> None:
    if CLUSTER:
        with _pg_engine.begin() as conn:
            conn.execute(_sql("DELETE FROM ephemeral WHERE at < now() - make_interval(secs => :s)"),
                         {"s": int(max_age_sec)})


# key -> {row_id: (pos, json лёгкой части, {поле: json})} — что сейчас лежит
# в базе. Это же и кэш чтения: load() собирает список отсюда, без запроса.
# Словарь по ключу только заменяется целиком (под write_lock ключа), не правится.
_row_state: dict = {}


def _row_ids(items: list) -> list:
    """Ключ строки для каждого элемента: его id; повтор id — с суффиксом
    (#2, #3…); без id — номер с КОНЦА списка (новые записи добавляются в
    начало, так у старых номер не сдвигается)."""
    out, seen, n = [], {}, len(items)
    for i, it in enumerate(items):
        rid = it.get("id") if isinstance(it, dict) else None
        rid = ("#" + str(n - i)) if rid in (None, "") else str(rid)
        k = seen.get(rid, 0) + 1
        seen[rid] = k
        out.append(rid if k == 1 else f"{rid}#{k}")
    return out


def row_ids(items: list) -> list:
    return _row_ids(items)


def _split(key: str, it) -> tuple:
    """Элемент → (json лёгкой части, {тяжёлое поле: json})."""
    hv = HEAVY_FIELDS.get(key, ())
    if not hv or not isinstance(it, dict):
        return _dumps(it), {}
    light = {k: v for k, v in it.items() if k not in hv}
    return _dumps(light), {f: _dumps(it[f]) for f in hv if f in it}


def _tbl(key: str) -> tuple:
    """(таблица, условие «строки этого ключа», колонки поиска)."""
    ex = ENTITY_TABLES.get(key)
    if ex is None:
        return "kv_rows", "key = :k", {}
    return key, "1 = 1", ex


def _extras(key: str, it) -> dict:
    ex = ENTITY_TABLES.get(key) or {}
    if not ex:
        return {}
    d = it if isinstance(it, dict) else {}
    return {c: str(next((d.get(f) for f in fields if d.get(f) not in (None, "")), "") or "")
            for c, fields in ex.items()}


def _upsert_sql(key: str) -> str:
    t, _cond, ex = _tbl(key)
    if not ex:
        return ("INSERT INTO kv_rows (key, id, pos, data, updated_at) VALUES (:k, :i, :p, :d, :t) "
                "ON CONFLICT (key, id) DO UPDATE SET pos = excluded.pos, data = excluded.data, "
                "updated_at = excluded.updated_at")
    cols = list(ex)
    return (f"INSERT INTO {t} (id, pos, data, updated_at, {', '.join(cols)}) "
            f"VALUES (:i, :p, :d, :t, {', '.join(':' + c for c in cols)}) "
            f"ON CONFLICT (id) DO UPDATE SET pos = excluded.pos, data = excluded.data, "
            f"updated_at = excluded.updated_at, " + ", ".join(f"{c} = excluded.{c}" for c in cols))


def _state_read(conn, key: str) -> dict:
    t, cond, _ex = _tbl(key)
    rows = conn.execute(_sql(f"SELECT id, pos, data FROM {t} WHERE {cond}"), {"k": key}).fetchall()
    heavy: dict = {}
    for rid, field, data in conn.execute(_sql("SELECT id, field, data FROM kv_heavy WHERE key=:k"),
                                         {"k": key}).fetchall():
        heavy.setdefault(rid, {})[field] = data
    return {r[0]: (r[1], r[2], heavy.get(r[0], {})) for r in rows}


# Подписчики записи построчных списков: fn(conn, [(id, элемент)], [id удалённых]) —
# в той же транзакции, для строк, у которых сменились тяжёлые поля или которые
# появились. Так индекс кодов (val_codes) всегда совпадает с отчётами.
_ROW_HOOKS: dict = {}


def on_rows_write(key: str, fn) -> None:
    _ROW_HOOKS.setdefault(key, []).append(fn)


def _rows_write(key: str, items: list, only: set | None = None) -> None:
    """Пишет только изменившееся. Вызывать под write_lock("kv:" + key).

    Позиция — отсчёт от конца списка (0 у последнего, −1 у предпоследнего…):
    запись в начало (журнал, новые выгрузки) не сдвигает остальные строки.

    only — id строк, которые могли измениться (save_rows): остальные строки,
    уже записанные в базу, не сериализуются и не сравниваются — сверяются
    только их места в списке. None — сравнить всё."""
    ids = _row_ids(items)
    n = len(items)
    prev = _row_state.get(key) if only is not None else None
    new = {}
    for i, (rid, it) in enumerate(zip(ids, items)):
        o = prev.get(rid) if prev is not None and rid not in only else None
        if o is not None:
            new[rid] = (i - n + 1, o[1], o[2])
            continue
        light, heavy = _split(key, it)
        new[rid] = (i - n + 1, light, heavy)
    t, cond, ex = _tbl(key)
    hooks = _ROW_HOOKS.get(key) or ()
    with _pg_engine.begin() as conn:
        old = _row_state.get(key)
        if old is None:
            # Первая запись ключа в этом процессе: убрать тяжёлые поля без строки
            # (например, после восстановления SQL-дампа без kv_heavy).
            conn.execute(_sql(f"DELETE FROM kv_heavy WHERE key=:k AND id NOT IN "
                              f"(SELECT id FROM {t} WHERE {cond})"), {"k": key})
            old = _state_read(conn, key)
        ts = _now_iso()
        ups, moved, h_ups, h_del = [], [], [], []
        by_id = dict(zip(ids, items)) if (ex or hooks) else {}
        hooked: list = []
        for rid, (p, light, heavy) in new.items():
            o = old.get(rid)
            if hooks and (o is None or o[2] != heavy):
                hooked.append((rid, by_id.get(rid)))
            if o is None or o[1] != light:
                row = {"k": key, "i": rid, "p": p, "d": light, "t": ts}
                if ex:
                    row.update(_extras(key, by_id.get(rid)))
                ups.append(row)
            elif o[0] != p:
                moved.append({"k": key, "i": rid, "p": p})
            oh = o[2] if o else {}
            for f, d in heavy.items():
                if oh.get(f) != d:
                    h_ups.append({"k": key, "i": rid, "f": f, "d": d})
            for f in oh:
                if f not in heavy:
                    h_del.append({"k": key, "i": rid, "f": f})
        gone = [{"k": key, "i": rid} for rid in old if rid not in new]
        if gone:
            conn.execute(_sql(f"DELETE FROM {t} WHERE {cond} AND id=:i"), gone)
            conn.execute(_sql("DELETE FROM kv_heavy WHERE key=:k AND id=:i"), gone)
        if ups:
            conn.execute(_sql(_upsert_sql(key)), ups)
        if moved:
            conn.execute(_sql(f"UPDATE {t} SET pos=:p WHERE {cond} AND id=:i"), moved)
        if h_del:
            conn.execute(_sql("DELETE FROM kv_heavy WHERE key=:k AND id=:i AND field=:f"), h_del)
        if h_ups:
            conn.execute(_sql("""
                INSERT INTO kv_heavy (key, id, field, data) VALUES (:k, :i, :f, :d)
                ON CONFLICT (key, id, field) DO UPDATE SET data = :d
            """), h_ups)
        conn.execute(_sql("DELETE FROM kv_store WHERE key=:k"), {"k": key})
        for fn in hooks:
            if hooked or gone:
                fn(conn, hooked, [g["i"] for g in gone])
        if CLUSTER:
            log_change(conn, key, [r["i"] for r in ups + moved + gone + h_ups + h_del])
    _row_state[key] = new


def save_rows(key: str, items: list, ids) -> None:
    """Сохранить список, зная, какие строки поменялись (ids — их id): записываются
    они, новые и удалённые строки и сдвиги мест. Остальные не сериализуются —
    на тысячах отчётов с сотнями кодов это главная цена сохранения.

    Строка, изменённая, но не названная в ids, НЕ запишется — передавайте все."""
    if key not in ROW_KEYS or not isinstance(items, list):
        _save(key, items)
        return
    with write_lock("kv:" + key):
        if key not in _row_state:          # снимка базы ещё нет — сравнить всё
            _rows_write(key, items)
            return
        _rows_write(key, items, only={str(i) for i in ids})


def rows_prepend(key: str, item: dict, max_len: int = 0, drop_tail=None) -> None:
    """Добавить запись в начало построчного списка (журнал операций) одной
    вставкой — без чтения и перезаписи всего списка.

    max_len — сколько записей оставить; drop_tail(запись) → True — запись с
    конца устарела и удаляется (свежие — в начале списка)."""
    with write_lock("kv:" + key):
        rid = str(item.get("id") or "")
        if CLUSTER and rid and "#" not in rid:
            # Несколько процессов: список в памяти другого процесса мог устареть —
            # позиция и хвост считаются в базе, свой кэш сбрасывается.
            _prepend_sql(key, rid, item, max_len, drop_tail)
            return
        st = _row_state.get(key)
        if st is None or not rid or rid in st or "#" in rid:
            # Список ещё не прочитан или id неподходящий — обычным путём.
            items = _rows_load(key, [])
            items.insert(0, item)
            _rows_write(key, items[:max_len] if max_len else items)
            return
        pos = (min(v[0] for v in st.values()) - 1) if st else 0
        light, heavy = _split(key, item)
        new = dict(st)
        new[rid] = (pos, light, heavy)
        # Хвост: самые «старые» позиции — у последних элементов списка.
        order = sorted(new, key=lambda x: new[x][0], reverse=True)
        gone = []
        for r in order:
            if max_len and len(new) - len(gone) > max_len:
                gone.append(r)
                continue
            if drop_tail is not None and r != rid:
                try:
                    old_item = _loads(new[r][1])
                except ValueError:
                    break
                if drop_tail(old_item):
                    gone.append(r)
                    continue
            break
        t, cond, _ex = _tbl(key)
        row = {"k": key, "i": rid, "p": pos, "d": light, "t": _now_iso(), **_extras(key, item)}
        with _pg_engine.begin() as conn:
            conn.execute(_sql(_upsert_sql(key)), row)
            if heavy:
                conn.execute(_sql("INSERT INTO kv_heavy (key, id, field, data) VALUES (:k, :i, :f, :d) "
                                  "ON CONFLICT (key, id, field) DO UPDATE SET data = :d"),
                             [{"k": key, "i": rid, "f": f, "d": d} for f, d in heavy.items()])
            if gone:
                g = [{"k": key, "i": r} for r in gone]
                conn.execute(_sql(f"DELETE FROM {t} WHERE {cond} AND id=:i"), g)
                conn.execute(_sql("DELETE FROM kv_heavy WHERE key=:k AND id=:i"), g)
            if CLUSTER:
                log_change(conn, key, [rid] + gone)
        for r in gone:
            new.pop(r, None)
        _row_state[key] = new


def _prepend_sql(key: str, rid: str, item: dict, max_len: int, drop_tail) -> None:
    t, cond, _ex = _tbl(key)
    light, heavy = _split(key, item)
    with _pg_engine.begin() as conn:
        lo = conn.execute(_sql(f"SELECT MIN(pos) FROM {t} WHERE {cond}"), {"k": key}).scalar()
        pos = (int(lo) - 1) if lo is not None else 0
        conn.execute(_sql(_upsert_sql(key)),
                     {"k": key, "i": rid, "p": pos, "d": light, "t": _now_iso(), **_extras(key, item)})
        if heavy:
            conn.execute(_sql("INSERT INTO kv_heavy (key, id, field, data) VALUES (:k, :i, :f, :d) "
                              "ON CONFLICT (key, id, field) DO UPDATE SET data = :d"),
                         [{"k": key, "i": rid, "f": f, "d": d} for f, d in heavy.items()])
        gone: list = []
        if max_len:
            n = int(conn.execute(_sql(f"SELECT COUNT(*) FROM {t} WHERE {cond}"), {"k": key}).scalar() or 0)
            if n > max_len:
                gone += [r[0] for r in conn.execute(_sql(
                    f"SELECT id FROM {t} WHERE {cond} ORDER BY pos DESC LIMIT :n"),
                    {"k": key, "n": n - max_len}).fetchall()]
        if drop_tail is not None:
            for gid, data in conn.execute(_sql(f"SELECT id, data FROM {t} WHERE {cond} AND id <> :i "
                                               f"ORDER BY pos DESC LIMIT 200"), {"k": key, "i": rid}).fetchall():
                if gid in gone:
                    continue
                try:
                    if not drop_tail(_loads(data)):
                        break
                except ValueError:
                    break
                gone.append(gid)
        if gone:
            g = [{"k": key, "i": r} for r in gone]
            conn.execute(_sql(f"DELETE FROM {t} WHERE {cond} AND id=:i"), g)
            conn.execute(_sql("DELETE FROM kv_heavy WHERE key=:k AND id=:i"), g)
        log_change(conn, key, [rid] + gone)
    _row_state.pop(key, None)


def drop_rows_cache(key: str) -> None:
    """Сбросить кэш списка — прочитается из базы при следующем обращении."""
    _row_state.pop(key, None)


def refresh_key(key: str, ids=None):
    """Перечитать из базы то, что поменял другой процесс.

    Возвращает ("value", значение) для kv_store; ("rows", {id: элемент|None},
    порядок id) для списков; ("full", список) — список перечитан целиком;
    None — ключ в этом процессе ещё не читался (прочтётся свежим при обращении)."""
    if key not in ROW_KEYS:
        _read_cache.pop(key, None)
        return "value", _load(key, None)
    if key not in _row_state:
        return None
    if ids is None:
        with _pg_engine.connect() as conn:
            st = _state_read(conn, key)
        _row_state[key] = st
        return "full", _rows_build(st)
    t, cond, _ex = _tbl(key)
    params: dict = {"k": key}
    with db_read() as conn:
        rows = conn.execute(_sql(f"SELECT id, pos, data FROM {t} WHERE {cond} AND id {in_list('r', ids, params)}"),
                            params).fetchall()
        params2: dict = {"k": key}
        heavy: dict = {}
        for rid, field, data in conn.execute(_sql(
                f"SELECT id, field, data FROM kv_heavy WHERE key = :k AND id {in_list('r', ids, params2)}"),
                params2).fetchall():
            heavy.setdefault(rid, {})[field] = data
    st = dict(_row_state.get(key) or {})
    found = {r[0]: r for r in rows}
    out: dict = {}
    for rid in ids:
        r = found.get(rid)
        if r is None:
            st.pop(rid, None)
            out[rid] = None
            continue
        st[rid] = (r[1], r[2], heavy.get(rid, {}))
        out[rid] = _rows_build({rid: st[rid]})[0]
    _row_state[key] = st
    return "rows", out, sorted(st, key=lambda x: st[x][0])


def row_from_state(key: str, rid: str):
    st = (_row_state.get(key) or {}).get(rid)
    return _rows_build({rid: st})[0] if st else None


def _rows_build(st: dict) -> list:
    out = []
    for _p, light, heavy in sorted(st.values(), key=lambda v: v[0]):
        it = _loads(light)
        if heavy and isinstance(it, dict):
            for f, d in heavy.items():
                it[f] = _loads(d)
        out.append(it)
    return out


def _rows_load(key: str, default):
    """Читает построчный список: из _row_state, при первом обращении — из базы.

    Если ключ лежит в kv_store целым списком (восстановленный SQL-дамп,
    /api/db/backup-sql) — раскладывает его по строкам."""
    global _cache_hits, _cache_misses
    st = _row_state.get(key)
    if st is not None:
        _cache_hits += 1
        return _rows_build(st) if st else (default if default is not None else [])
    _cache_misses += 1
    # Под замком записи ключа: снимок не окажется старее базы.
    with write_lock("kv:" + key):
        st = _row_state.get(key)
        if st is None:
            with _pg_engine.connect() as conn:
                blob = conn.execute(_sql("SELECT data FROM kv_store WHERE key=:k"), {"k": key}).fetchone()
                if blob is None:
                    st = _state_read(conn, key)
            if blob is not None:
                data = _loads(blob[0])
                if not isinstance(data, list):
                    return data
                _rows_write(key, data)
                log.info("«%s» загружен из SQL-дампа (%d записей)", key, len(data))
                return data
            _row_state[key] = st
    return _rows_build(st) if st else (default if default is not None else [])


def invalidate_cache() -> None:
    """Сбросить кэши чтения — когда данные поменялись в обход save()."""
    _read_cache.clear()
    _row_state.clear()


# Кэш kv_store: key -> JSON-строка. Каждое чтение разбирает её заново —
# вызывающий получает свою копию (дешевле, чем deepcopy). Счётчики — метрика "Cache hit".
_read_cache: dict = {}
_cache_hits = 0
_cache_misses = 0


def _load(key, default=None):
    global _cache_hits, _cache_misses
    if key in ROW_KEYS:
        try:
            return _rows_load(key, default)
        except Exception as e:
            log.error(f"⚠️  _load('{key}') ошибка чтения из БД: {e}")
            return default if default is not None else []
    text = _read_cache.get(key)
    if text is not None:
        _cache_hits += 1
        return _loads(text)
    _cache_misses += 1
    try:
        # noinspection PyTypeChecker
        with db_read() as conn:
            row = conn.execute(_sql("SELECT data FROM kv_store WHERE key=:k"), {"k": key}).fetchone()
            if row is not None:
                _read_cache[key] = row[0]
                return _loads(row[0])
    except Exception as e:
        log.error(f"⚠️  _load('{key}') ошибка чтения из БД: {e}")
    return default if default is not None else []


def _save(path, data):
    if path in ROW_KEYS and isinstance(data, list):
        with write_lock("kv:" + path):
            _rows_write(path, data)
        return
    payload = _dumps(data)
    # noinspection PyTypeChecker
    with write_lock("kv:" + path), _pg_engine.begin() as conn:
        conn.execute(_sql("""
            INSERT INTO kv_store (key, data, updated_at) VALUES (:k, :d, :t)
            ON CONFLICT (key) DO UPDATE SET data = :d, updated_at = :t
        """), {"k": path, "d": payload, "t": _now_iso()})
        log_change(conn, path)
        _read_cache[path] = payload


def save(path, data):
    """Публичный alias для _save()."""
    _save(path, data)


def load(path, default=None):
    """Публичный alias для _load()."""
    return _load(path, default)


# Публичные alias'ы — для низкоуровневых операций (backup/restore/vacuum).
pg_engine = _pg_engine
# Прежнее общее имя: прочие записи без своей области.
db_lock = write_lock("misc")


def get_cache_stats():
    return _cache_hits, _cache_misses


# ── Служебные запросы ──

def table_exists(conn, name: str) -> bool:
    q = "SELECT 1 FROM information_schema.tables WHERE table_schema = current_schema() AND table_name = :n"
    return conn.execute(_sql(q), {"n": name}).fetchone() is not None


def table_columns(conn, name: str) -> list:
    return [r[0] for r in conn.execute(_sql(
        "SELECT column_name FROM information_schema.columns "
        "WHERE table_schema = current_schema() AND table_name = :n ORDER BY ordinal_position"),
        {"n": name}).fetchall()]


def app_tables(conn) -> list:
    """Все таблицы программы в текущей базе."""
    q = ("SELECT table_name FROM information_schema.tables WHERE table_schema = current_schema() "
         "AND table_type = 'BASE TABLE' ORDER BY table_name")
    return [r[0] for r in conn.execute(_sql(q)).fetchall()]


def column_types(conn, table: str) -> dict:
    """{колонка: тип для CAST} — text, bigint, integer, double precision."""
    return {r[0]: r[1] for r in conn.execute(_sql(
        "SELECT column_name, data_type FROM information_schema.columns "
        "WHERE table_schema = current_schema() AND table_name = :n ORDER BY ordinal_position"),
        {"n": table}).fetchall()}


def in_list(name: str, values, params: dict) -> str:
    """Условие «колонка из списка»: = ANY(:name) одним массивом (текст запроса
    не зависит от длины списка, сервер кэширует его план)."""
    params[name] = list(values)
    return f"= ANY(:{name})"


def bulk_insert(conn, table: str, cols: dict, rows: list, suffix: str = "") -> int:
    """Вставка многих строк. cols — {колонка: тип PostgreSQL (text/bigint)},
    rows — словари с этими ключами; suffix — например «ON CONFLICT … DO NOTHING».

    Одна команда INSERT … SELECT FROM unnest(массивы) — тысячи кодов за одно
    обращение к серверу, а не построчно. Возвращает число вставленных строк."""
    if not rows:
        return 0
    names = ", ".join(cols)
    if len(rows) < 8:
        res = conn.execute(_sql(f"INSERT INTO {table} ({names}) VALUES ("
                                + ", ".join(f":{c}" for c in cols) + f") {suffix}"), rows)
        return res.rowcount if res.rowcount is not None and res.rowcount >= 0 else len(rows)
    params = {c: [r.get(c) for r in rows] for c in cols}
    arrays = ", ".join(f"CAST(:{c} AS {t}[])" for c, t in cols.items())
    res = conn.execute(_sql(f"INSERT INTO {table} ({names}) SELECT * FROM unnest({arrays}) {suffix}"), params)
    return res.rowcount or 0


def create_triggers(conn, sql: list) -> None:
    """Триггеры счётчиков (функции и сами триггеры по порядку)."""
    for q in sql:
        conn.execute(_sql(q))


def db_size_bytes() -> int:
    """Размер базы на сервере PostgreSQL."""
    try:
        with db_read() as conn:
            return int(conn.execute(_sql("SELECT pg_database_size(current_database())")).scalar() or 0)
    except SQLAlchemyError:
        return 0


def db_version() -> str:
    with db_read() as conn:
        v = str(conn.execute(_sql("SHOW server_version")).scalar() or "").split(" ")[0]
        return f"PostgreSQL {v}"
