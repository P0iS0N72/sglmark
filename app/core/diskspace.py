"""Свободное место на диске с базой.

Если место кончится, база перестанет записывать: сканы, отчёты и
документы не сохранятся. Поэтому место проверяется заранее и показывается
в «Настройки → БД» и в колокольчике уведомлений.
"""
from __future__ import annotations

import shutil

from app.core.config import DATA_DIR

GB = 1024 ** 3
# Пороги: «мало» — пора освободить место; «критично» — запись вот-вот
# остановится. Процент нужен для маленьких дисков, гигабайты — для больших.
WARN_GB, WARN_PCT = 5, 10
CRIT_GB, CRIT_PCT = 1, 3


def _db_size() -> int:
    from app.core.db import db_size_bytes
    return db_size_bytes()


def disk_info() -> dict:
    """free/total/used — байты; level: ok | warn | error; dbSize — размер базы."""
    try:
        du = shutil.disk_usage(DATA_DIR)
    except OSError as e:
        return {"ok": False, "error": str(e)}
    pct = (du.free / du.total * 100) if du.total else 0
    if du.free < CRIT_GB * GB or pct < CRIT_PCT:
        level = "error"
    elif du.free < WARN_GB * GB or pct < WARN_PCT:
        level = "warn"
    else:
        level = "ok"
    dbs = _db_size()
    return {"ok": True, "free": du.free, "total": du.total, "used": du.total - du.free,
            "freePct": round(pct, 1), "level": level, "dbSize": dbs}


def fmt_gb(n: int) -> str:
    return f"{n / GB:.1f} ГБ".replace(".", ",")
