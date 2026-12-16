"""
Константы и пути приложения: каталоги данных, коды протокола весов,
типы файлов обмена, ключи хранилищ БД.
"""
from __future__ import annotations
import os
from datetime import timezone, timedelta
from typing import Dict, NamedTuple

APP_DIR     = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
DATA_DIR    = os.path.join(APP_DIR, "data")
os.makedirs(DATA_DIR, exist_ok=True)

TZ = timezone(timedelta(hours=5))  # Екатеринбург UTC+5

# ── Ключи хранилищ (таблица kv_store) ──
CONFIG_FILE  = "devices"
SUZ_CFG_F    = "suz_config"
VETIS_CFG_F  = "vetis_config"   # реквизиты подключения к ВетИС.API («Меркурий»)
VSD_DOCS_F   = "vsd_docs"       # ветеринарные документы — своя таблица (app/core/vsd_store.py)
VSD_KEEP_DAYS = 21              # глубина хранения ВСД: и запроса, и кэша (отчёты валидации живут 20 дней — ВСД к ним должен находиться)
PARTY_NUMBERS_F = "party_numbers"  # резерв номеров партий — своя таблица (app/core/party_store.py)
ORDERS_F     = "orders"
POOL_F       = "pool"
CATALOG_F    = "catalog"
DOWNLOADS_F  = "downloads"
UTIL_HIST_F  = "util_history"
CIRC_HIST_F  = "circ_history"
WITHDRAW_HIST_F = "withdraw_history"
USERS_F      = "users"
VAL_SESS_F   = "val_sessions"
OPS_LOG_F    = "operations_log"
LABELS_F     = "labels"         # шаблоны этикеток (визуальный редактор) — app/routers/labels.py
PRINTERS_F   = "printers"       # термопринтеры этикеток (по IP) — app/routers/printers.py
TERMINALS_F  = "terminals"      # весовые терминалы «Тензо-М» (по IP) — app/routers/terminals.py
SHOP_REPORTS_F = "shop_reports" # отчёты магазинов о выводе из оборота — app/routers/shop_reports.py

_OPS_LOG_MAX = 2000
_OPS_LOG_RETENTION_DAYS = 10
# Срок хранения рабочих данных (выгрузки, отчёты, ввод/вывод из оборота,
# отчёты валидации); у журнала операций свой срок.
DATA_RETENTION_DAYS = 20
# Отчёты магазинов о выводе из оборота (роль «Магазин») — 10 дней с создания.
SHOP_REPORTS_KEEP_DAYS = 10
# Последний номер «Акта» в документах вывода из оборота — app/routers/withdraw_seq.py
WITHDRAW_SEQ_F = "withdraw_doc_seq"
# Сколько кодов заказано по дням — для графика «Заказано» на главной; не зависит
# от удаления заказов из списка (app/routers/suz_orders.py, insights.py).
ORDERS_DAILY_F = "orders_daily"

# Запись о еженедельном обслуживании БД (ANALYZE + VACUUM)
DB_MAINT_F = "db_maintenance"

# Срок хранения кодов в запасе (пуле) КМ.
POOL_RETENTION_DAYS = 25

# Публичные alias'ы для модулей за пределами config.py.
OPS_LOG_MAX = _OPS_LOG_MAX
OPS_LOG_RETENTION_DAYS = _OPS_LOG_RETENTION_DAYS

_LOG_STORE_KEYS = [CONFIG_FILE, SUZ_CFG_F, ORDERS_F, POOL_F, CATALOG_F, DOWNLOADS_F,
                   UTIL_HIST_F, CIRC_HIST_F, WITHDRAW_HIST_F, USERS_F, "val_sessions", OPS_LOG_F,
                   LABELS_F, PRINTERS_F, TERMINALS_F, VSD_DOCS_F, SHOP_REPORTS_F, WITHDRAW_SEQ_F, ORDERS_DAILY_F]

# Публичный alias для db_admin.py.
LOG_STORE_KEYS = _LOG_STORE_KEYS

# ── Протокол обмена с весами ──
HEADER = b'\xF8\x55\xCE'
CMD_SET_MODE = 0x91; CMD_RESET_FILES = 0x81; CMD_DATA_FILE = 0x82; CMD_REQ_UFILES = 0x85
ACK_WORK_MODE = 0x51; ACK_DATA_FILE = 0x42
UFILE = 0x45; ERR_UFILE = 0x46; ERR_USB_ABSENT = 0x4B; ERR_FILE_EXISTS = 0x4C; ERR_OUT_NOT_READ = 0x4D
DATA_FILE_ERRORS = {
    ERR_USB_ABSENT: "USB отсутствует",
    ERR_FILE_EXISTS: "файл ЧЗ уже есть",
    ERR_OUT_NOT_READ: "_out не выгружен",
}


class FileTypeInfo(NamedTuple):
    dat_name: str
    out_name: str
    label: str
    del_mask: int


# noinspection SpellCheckingInspection
FILE_TYPES: Dict[int, FileTypeInfo] = {
    13: FileTypeInfo("dmfspure.dat", "dmfspure_out.dat", "КМ без массы", 1 << 12),
    14: FileTypeInfo("dmfsmass.dat", "dmfsmass_out.dat", "КМ с массой", 1 << 13),
    15: FileTypeInfo("dmfsgsmass.dat", "dmfsgsmass_out.dat", "КМ GS+масса", 1 << 14),
}
MASK_ALL_OUT = 0x10000000 | 0x20000000 | 0x40000000

