"""Единая настройка логирования: консоль (`docker logs`) и файл с ротацией.

Файл: <каталог данных>/logs/sglmark.log, 5 файлов по 2 МБ — переживает
перезапуск контейнера. Уровень — LOG_LEVEL из окружения (по умолчанию INFO).
"""
from __future__ import annotations
import logging
import os
from logging.handlers import RotatingFileHandler

from app.core.config import DATA_DIR

LOG_DIR = os.path.join(DATA_DIR, "logs")
LOG_FILE = os.path.join(LOG_DIR, "sglmark.log")
_MAX_BYTES = 2 * 1024 * 1024
_BACKUPS = 5

_configured = False


def setup_logging() -> None:
    """Вызывается один раз при старте приложения (см. main.py)."""
    global _configured
    if _configured:
        return
    level = getattr(logging, os.environ.get("LOG_LEVEL", "INFO").upper(), logging.INFO)
    fmt = logging.Formatter("%(asctime)s %(levelname)-7s %(name)-22s %(message)s",
                            datefmt="%Y-%m-%d %H:%M:%S")
    root = logging.getLogger()
    root.setLevel(level)

    console = logging.StreamHandler()
    console.setFormatter(fmt)
    root.addHandler(console)

    # Файл — best-effort: без доступа на запись работаем без файлового лога.
    try:
        os.makedirs(LOG_DIR, exist_ok=True)
        fileh = RotatingFileHandler(LOG_FILE, maxBytes=_MAX_BYTES,
                                    backupCount=_BACKUPS, encoding="utf-8")
        fileh.setFormatter(fmt)
        root.addHandler(fileh)
    except OSError as e:
        root.warning("файловый лог недоступен (%s), пишем только в консоль", e)

    # uvicorn заводит свои обработчики — иначе каждая строка задваивается.
    for name in ("uvicorn", "uvicorn.error", "uvicorn.access"):
        lg = logging.getLogger(name)
        lg.handlers = []
        lg.propagate = True
    _configured = True


def get_logger(name: str) -> logging.Logger:
    return logging.getLogger(name)
