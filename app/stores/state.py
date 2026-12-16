"""
In-memory сторы поверх БД (kv_store): загружаются при старте и
синхронизируются с БД через _save() при каждой мутации.

Импортировать модуль целиком (`from app.stores import state`, затем
state.orders_db), иначе переприсваивание state.X в одном роутере не будет видно в другом.
"""
from __future__ import annotations
from datetime import datetime
import threading

from sqlalchemy.exc import SQLAlchemyError

from app.core import hist_store, pool_store, val_codes
from app.core.config import (
    CONFIG_FILE, SUZ_CFG_F, ORDERS_F, CATALOG_F, DOWNLOADS_F,
    USERS_F, VAL_SESS_F, OPS_LOG_F, TZ, DB_MAINT_F,
    LABELS_F, PRINTERS_F, TERMINALS_F, VETIS_CFG_F,
)
# noinspection PyProtectedMember
from app.core.db import _load, _save, cluster_lock
# noinspection PyProtectedMember
from app.core.oplog import _prune_old_logs
from app.core.retention import prune_by_age
from app.core.security import hash_password, verify_password, encrypt_secret, decrypt_secret
from app.core.logging_setup import get_logger

log = get_logger("sglmark.state")

_APP_STARTED_AT = datetime.now(TZ)

_DEFAULT_ADMIN_PASSWORD = "D38eCyCFUwZdBwvZuPRo"

# При пустой базе автоматически создаётся только admin — операторские
# учётные записи администратор заводит сам, в «Настройки → Пользователи».
_default_users = [
    {"id": "1", "login": "admin", "password": hash_password(_DEFAULT_ADMIN_PASSWORD), "name": "Администратор", "role": "admin"},
]

users_db = _load(USERS_F, _default_users)
if not users_db:
    users_db = _default_users
_save(USERS_F, users_db)  # чтобы запись появилась в БД с первого запуска

for _u, _default_pwd in (("admin", _DEFAULT_ADMIN_PASSWORD),):
    _match = next((u for u in users_db if u["login"] == _u), None)
    if _match and verify_password(_default_pwd, _match["password"]):
        log.warning(f"пользователь «{_u}» всё ещё использует пароль по умолчанию. "
              f"Смените его в разделе «Пользователи» перед вводом системы в эксплуатацию.")

devices_db = _load(CONFIG_FILE, [])
suz_config = _load(SUZ_CFG_F, {
    "omsId": "", "clientToken": "", "apiUrl": "https://suzgrid.crpt.ru",
    "trueApiUrl": "https://markirovka.crpt.ru", "connectionId": "", "productGroup": "milk", "inn": "",
})


def _decrypt_suz_tokens(cfg: dict) -> dict:
    """Расшифровывает токены СУЗ/True API (в т.ч. uuid-токены ЦРПТ).

    В БД они зашифрованы (см. save_suz_config), в памяти — открытые."""
    for _k in ("clientToken", "trueApiToken", "clientUuidToken", "trueApiUuidToken"):
        if cfg.get(_k):
            cfg[_k] = decrypt_secret(cfg[_k])
    return cfg


suz_config = _decrypt_suz_tokens(suz_config)


def save_suz_config() -> None:
    """Сохраняет suz_config в БД, шифруя токены.

    Вызывать вместо прямого _save(SUZ_CFG_F, state.suz_config)."""
    to_persist = dict(suz_config)
    for _k in ("clientToken", "trueApiToken", "clientUuidToken", "trueApiUuidToken"):
        if to_persist.get(_k):
            to_persist[_k] = encrypt_secret(to_persist[_k])
    _save(SUZ_CFG_F, to_persist)
# ── ВетИС.API («Меркурий») ──
# Пароль ВетИС шифруем тем же ключом, что и токены СУЗ: по последствиям
# утечки он не легче токена ИСМП.
# Пароль ВетИС сохранён, но не расшифровался (база перенесена с другого
# сервера — другой ключ шифрования): «Меркурий» считается не настроенным.
vetis_pwd_lost = False


def _decrypt_vetis(cfg: dict) -> dict:
    """Пароль ВетИС открытым в памяти. При сменённом ключе/порче decrypt_secret
    вернёт "", а не шифротекст, который иначе ушёл бы в ВетИС как пароль."""
    global vetis_pwd_lost
    cfg = dict(cfg or {})
    enc = cfg.get("vetisPassword") or ""
    if enc:
        cfg["vetisPassword"] = decrypt_secret(enc)
    vetis_pwd_lost = bool(enc and not cfg["vetisPassword"])
    return cfg


vetis_config = _decrypt_vetis(_load(VETIS_CFG_F, {}))


def save_vetis_config() -> None:
    """Сохраняет vetis_config, шифруя пароль. Вызывать вместо прямого _save."""
    to_persist = dict(vetis_config)
    if to_persist.get("vetisPassword"):
        to_persist["vetisPassword"] = encrypt_secret(to_persist["vetisPassword"])
    _save(VETIS_CFG_F, to_persist)


orders_db    = _load(ORDERS_F, [])
# Остаток КМ живёт в своей таблице (app/core/pool_store.py).
catalog_db   = _load(CATALOG_F, [])
downloads_db = _load(DOWNLOADS_F, [])
# Еженедельное обслуживание БД: {"lastRun": iso, "lastResult": "ok"|"error: ..."}
db_maintenance = _load(DB_MAINT_F, {})
# Истории документов ГИС МТ живут в своей таблице (app/core/hist_store.py).
val_sessions = _load(VAL_SESS_F, [])
labels_db    = _load(LABELS_F, [])     # шаблоны этикеток — app/routers/labels.py
printers_db  = _load(PRINTERS_F, [])   # термопринтеры этикеток (по IP) — app/routers/printers.py
terminals_db = _load(TERMINALS_F, [])  # весовые терминалы «Тензо-М» — app/routers/terminals.py

# Подстраховка на старте: чистка журнала операций (старше OPS_LOG_RETENTION_DAYS).
try:
    _old_log = _load(OPS_LOG_F, [])
    _pruned_log = _prune_old_logs(_old_log)
    if len(_pruned_log) != len(_old_log):
        _save(OPS_LOG_F, _pruned_log)
except (SQLAlchemyError, TypeError, ValueError):
    # Сбой чистки не должен ронять запуск.
    pass

# Подстраховка на старте: рабочие данные старше DATA_RETENTION_DAYS
# (обычно чистятся при создании новой записи).
try:
    downloads_db[:] = prune_by_age(downloads_db, "createdAt")
    val_sessions[:] = prune_by_age(val_sessions, "date")
    _save(DOWNLOADS_F, downloads_db)
    _save(VAL_SESS_F, val_sessions)
    hist_store.prune()
except (SQLAlchemyError, TypeError, ValueError):
    pass

# Индекс кодов отчётов валидации (val_codes): сверка, при расхождении —
# перестройка в фоне (запуск не ждёт; до готовности работает прежний поиск).
threading.Thread(target=val_codes.ensure, args=(lambda: val_sessions,), daemon=True,
                 name="val-codes-index").start()

# Подстраховка на старте: коды запаса старше POOL_RETENTION_DAYS
# (основная чистка — при каждом обращении к пулу).
try:
    pool_store.prune()
except (SQLAlchemyError, TypeError, ValueError):
    pass

# ── Замки на списки, которые меняются из разных потоков ──
# downloads_db и val_sessions правятся и из event loop, и из рабочих потоков
# выгрузки/загрузки с весов по схеме «поправил → сохранил целиком»; без
# замка последний сохранивший затирает чужую запись.
# RLock: под замком вызываются prune_by_age и сохранение.
# При нескольких процессах замки общие для всех (ClusterLock): при входе
# список сверяется с базой — правим всегда свежие данные.
downloads_lock = cluster_lock("state:downloads", keys=(DOWNLOADS_F,))
val_sessions_lock = cluster_lock("state:val_sessions", keys=(VAL_SESS_F,))
orders_lock = cluster_lock("state:orders", keys=(ORDERS_F,))


def catalog_name(gtin: str, fallback: str = "") -> str:
    """Наименование товара по GTIN из каталога — для журналов и уведомлений.

    fallback — что подставить, когда карточки нет (GTIN, номер заказа).
    """
    g = str(gtin or "").strip()
    if g:
        card = next((c for c in catalog_db if c.get("gtin") == g), None)
        name = (card or {}).get("name") or ""
        if name:
            return name
    return fallback or g or "—"


def get_device_lock(device_id: str):
    """Блокировка по устройству: двум пользователям нельзя одновременно слать
    команды на одни и те же весы (конфликт TCP-сокетов и порча данных).
    Общая для всех процессов; как threading.Lock: acquire/release/locked."""
    return cluster_lock(f"device:{device_id}", reentrant=False)


def reload_all_stores():
    """Перечитывает все сторы из БД в память — после restore-sql."""
    global users_db, devices_db, suz_config, orders_db, catalog_db
    global downloads_db, val_sessions, db_maintenance
    global labels_db, printers_db, terminals_db
    from app.core.db import invalidate_cache
    invalidate_cache()   # данные в базе поменялись в обход save()
    # Дамп пересоздаёт таблицы без триггеров и счётчиков — вернуть и пересчитать.
    pool_store.ensure_schema()
    users_db = _load(USERS_F, _default_users)
    devices_db = _load(CONFIG_FILE, [])
    suz_config = _decrypt_suz_tokens(_load(SUZ_CFG_F, suz_config))
    _set_global("vetis_config", _decrypt_vetis(_load(VETIS_CFG_F, {})))
    orders_db = _load(ORDERS_F, [])
    catalog_db = _load(CATALOG_F, [])
    downloads_db = _load(DOWNLOADS_F, [])
    val_sessions = _load(VAL_SESS_F, [])
    db_maintenance = _load(DB_MAINT_F, {})
    labels_db = _load(LABELS_F, [])
    printers_db = _load(PRINTERS_F, [])
    terminals_db = _load(TERMINALS_F, [])
    # Индекс кодов отчётов валидации — заново под восстановленные отчёты.
    val_codes.ensure(lambda: val_sessions, force=True)


# ── Несколько процессов: данные в памяти следуют за изменениями из других ──
# (app/core/cluster.py; при одном процессе привязки ничего не делают).
def _set_global(name: str, value) -> None:
    globals()[name] = value


def _bind_cluster() -> None:
    from app.core import cluster
    cluster.bind_list(VAL_SESS_F, lambda: val_sessions, (val_sessions_lock,))
    cluster.bind_list(DOWNLOADS_F, lambda: downloads_db, (downloads_lock,))
    cluster.bind_list(ORDERS_F, lambda: orders_db, (orders_lock,))
    cluster.bind_value(USERS_F, lambda v: _set_global("users_db", v or _default_users))
    cluster.bind_value(CONFIG_FILE, lambda v: _set_global("devices_db", v or []))
    cluster.bind_value(SUZ_CFG_F, lambda v: _set_global("suz_config", _decrypt_suz_tokens(v or {})))
    # Из базы пароль приходит зашифрованным — как при запуске, расшифровать.
    cluster.bind_value(VETIS_CFG_F, lambda v: _set_global("vetis_config", _decrypt_vetis(v or {})))
    cluster.bind_value(CATALOG_F, lambda v: _set_global("catalog_db", v or []))
    cluster.bind_value(DB_MAINT_F, lambda v: _set_global("db_maintenance", v or {}))
    cluster.bind_value(LABELS_F, lambda v: _set_global("labels_db", v or []))
    cluster.bind_value(PRINTERS_F, lambda v: _set_global("printers_db", v or []))
    cluster.bind_value(TERMINALS_F, lambda v: _set_global("terminals_db", v or []))
    cluster.on_full_reload(reload_all_stores)


_bind_cluster()
