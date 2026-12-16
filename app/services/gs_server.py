"""Постоянный процесс Ghostscript для рендера символики BWIPP.

Разбор BWIPP (~0,3 с) делается один раз; дальше в stdin идут страницы,
а после каждой gs печатает в stdout маркер «PNG записан».
Best-effort: при любом сбое возвращается None, и вызывающий код рисует
одноразовым запуском gs на страницу.
"""
from __future__ import annotations

import io
import os
import shutil
import subprocess
import tempfile
import threading

import treepoem
from PIL import Image

from app.core.logging_setup import get_logger

log = get_logger("sglmark.gs_server")

# Маркер конца страницы; gs запущен с -dQUIET, посторонних строк в stdout нет.
_PAGE_MARK = b"#PAGE-DONE\n"

# Таймаут страницы, после которого процесс считается зависшим (с большим запасом).
_PAGE_TIMEOUT_S = 60.0

_lock = threading.Lock()
_proc: subprocess.Popen | None = None
_out_dir: str = ""
_page_no = 0
# Процесс не поднялся — больше не пробуем, чтобы не платить за каждую страницу.
_disabled = False


def _gs_binary() -> str:
    # noinspection PyProtectedMember
    return treepoem._ghostscript_binary()


def _stop_locked() -> None:
    """Останавливает процесс и убирает временный каталог. Под _lock."""
    global _proc, _out_dir, _page_no
    if _proc is not None:
        try:
            _proc.kill()
        except OSError:
            pass
        for stream in (_proc.stdin, _proc.stdout):
            try:
                if stream:
                    stream.close()
            except OSError:
                pass
        _proc = None
    if _out_dir:
        shutil.rmtree(_out_dir, ignore_errors=True)
        _out_dir = ""
    _page_no = 0


def _start_locked() -> bool:
    """Поднимает процесс и скармливает ему BWIPP. Уже под _lock."""
    global _proc, _out_dir, _page_no, _disabled
    _stop_locked()
    try:
        _out_dir = tempfile.mkdtemp(prefix="sglmark-gs-")
        # Страницы пишутся в файлы по шаблону %d, stdout свободен под маркеры.
        _proc = subprocess.Popen(
            [
                _gs_binary(), "-dSAFER", "-dQUIET", "-dNOPAUSE", "-dBATCH",
                "-sDEVICE=pngmono", "-r72",
                f"-sOutputFile={os.path.join(_out_dir, 'p%08d.png')}", "-",
            ],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
        )
        _page_no = 0
        _proc.stdin.write(("%!PS\n" + treepoem.load_bwipp() + "\n"
                           "/Helvetica findfont 10 scalefont setfont\n").encode())
        _proc.stdin.flush()
        return True
    except (OSError, ValueError, treepoem.TreepoemError) as e:
        log.warning("Постоянный процесс Ghostscript не запустился (%s) — "
                    "рендер пойдёт прежним путём, по запуску на страницу", e)
        _stop_locked()
        _disabled = True
        return False


def render_page(body_ps: str, width_pt: int, height_pt: int) -> "Image.Image | None":
    """Рисует одну страницу и возвращает её как изображение PIL.

    body_ps — PostScript-тело страницы (без showpage).
    None — не получилось, рисовать одноразовым запуском gs.
    """
    global _page_no
    if _disabled:
        return None
    with _lock:
        if _proc is None or _proc.poll() is not None:
            if not _start_locked():
                return None
        page_file = ""
        # Сторож: зависший gs убиваем, иначе поток печати встанет навсегда.
        watchdog = threading.Timer(_PAGE_TIMEOUT_S, lambda: _proc and _proc.kill())
        watchdog.start()
        try:
            _page_no += 1
            page_file = os.path.join(_out_dir, f"p{_page_no:08d}.png")
            _proc.stdin.write(
                (f"<</PageSize [{int(width_pt)} {int(height_pt)}]>> setpagedevice\n"
                 f"{body_ps}\nshowpage\n({_PAGE_MARK.decode()}) print flush\n").encode()
            )
            _proc.stdin.flush()
            line = _proc.stdout.readline()
            if line != _PAGE_MARK:
                # Пустая строка — процесс умер (EOF); иное — состояние недостоверно.
                raise OSError(f"неожиданный ответ Ghostscript: {line[:80]!r}")
            with open(page_file, "rb") as f:
                data = f.read()
        except (OSError, ValueError) as e:
            log.warning("Постоянный процесс Ghostscript сбоит (%s) — перезапуск, "
                        "эта страница рисуется прежним путём", e)
            _stop_locked()
            return None
        finally:
            watchdog.cancel()
            if page_file:
                try:
                    os.remove(page_file)
                except OSError:
                    pass
    try:
        return Image.open(io.BytesIO(data)).convert("1")
    except (OSError, ValueError):
        return None


def warmup() -> None:
    """Заранее поднимает процесс и разбирает BWIPP, чтобы не тормозить первую этикетку."""
    img = render_page("", 8, 8)
    log.info("Ghostscript прогрет%s", "" if img is not None else " (не удалось, работаем прежним путём)")


