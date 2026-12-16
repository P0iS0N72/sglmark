"""Временные файлы для отдачи браузеру (экспорт CSV, резервные копии, журнал).

Лежат в DATA_DIR/tmp и удаляются сразу после отправки; пережившее
перезапуск подбирается чисткой по возрасту. Не системный /tmp: копия
базы с кодами маркировки не должна лежать в общем для всех месте.
"""
from __future__ import annotations

import os
import time

from fastapi.responses import FileResponse

from app.core.config import DATA_DIR
from app.core.logging_setup import get_logger

log = get_logger("sglmark.tmpfiles")

TMP_DIR = os.path.join(DATA_DIR, "tmp")

# Срок жизни файла, не удалённого сразу (оборванная загрузка, перезапуск).
TMP_MAX_AGE_SEC = 3600

_CLEANUP_EVERY_SEC = 600
_last_cleanup = 0.0


def _ensure_dir() -> None:
    os.makedirs(TMP_DIR, exist_ok=True)


def tmp_path(name: str) -> str:
    """Путь для нового временного файла с именем `name` внутри `tmp`.

    Заодно, не чаще раза в _CLEANUP_EVERY_SEC, подбирает залежавшееся.
    """
    _ensure_dir()
    _maybe_cleanup()
    return os.path.join(TMP_DIR, os.path.basename(name))


def remove_quietly(path: str) -> None:
    try:
        os.remove(path)
    except OSError:
        # Уже удалён или занят — доберёт чистка по возрасту.
        pass


class _RemoveAfterResponse:
    """Фоновая задача ответа: удалить файл, когда тело уже ушло клиенту.

    Вместо starlette BackgroundTask — без прямого импорта из starlette;
    ответу достаточно awaitable-вызываемого объекта.
    """

    def __init__(self, path: str) -> None:
        self.path = path

    async def __call__(self) -> None:
        remove_quietly(self.path)


def temp_file_response(path: str, filename: str, media_type: str) -> FileResponse:
    """FileResponse, который удаляет файл после отправки."""
    # noinspection PyTypeChecker
    # Аннотация требует BackgroundTask, но вызывается он лишь как `await background()`.
    return FileResponse(path, filename=filename, media_type=media_type,
                        background=_RemoveAfterResponse(path))


def cleanup(max_age_sec: int = TMP_MAX_AGE_SEC) -> int:
    """Удаляет из `tmp` всё старше max_age_sec. Возвращает число файлов."""
    removed = 0
    try:
        entries = os.listdir(TMP_DIR)
    except OSError:
        return 0
    now = time.time()
    for name in entries:
        path = os.path.join(TMP_DIR, name)
        try:
            if os.path.isfile(path) and now - os.path.getmtime(path) > max_age_sec:
                os.remove(path)
                removed += 1
        except OSError:
            continue
    return removed


def _maybe_cleanup() -> None:
    global _last_cleanup
    now = time.monotonic()
    if now - _last_cleanup < _CLEANUP_EVERY_SEC:
        return
    _last_cleanup = now
    cleanup()


def startup_cleanup() -> None:
    """Чистка при старте: каталог tmp целиком."""
    _ensure_dir()
    removed = cleanup(max_age_sec=0)
    if removed:
        log.info("Временные файлы прибраны: %d в tmp", removed)
