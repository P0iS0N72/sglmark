"""Рендер DataMatrix/QR/штрихкодов в 1-битный растр через treepoem (Ghostscript + BWIPP,
тот же движок, что bwip-js в браузере) и упаковка в TSPL-команду BITMAP.

Растр, а не встроенная DMATRIX: на используемом принтере она не печатает,
а BITMAP работает на любой прошивке."""
from __future__ import annotations
import io
import re
import subprocess
from collections import OrderedDict
from functools import lru_cache

import treepoem
from PIL import Image, ImageOps
import hashlib
import os

from app.core.config import DATA_DIR
from app.services import gs_server
from app.core.logging_setup import get_logger

log = get_logger("sglmark.dm_bitmap")
from treepoem import TreepoemError

# Размер lru_cache растров. Изображения из кэша общие — не изменять на месте,
# только rotate/convert/resize (они возвращают новый объект).
_RENDER_CACHE_SIZE = 512

# Пакетный рендер DataMatrix: сетка ячеек _DM_CELL×_DM_CELL точек (1 точка = 1 модуль).
_DM_CELL = 160
_DM_CELL_PAD = 4
_DM_SHEET_COLS = 8

# «Родные» растры DataMatrix (1 пиксель = 1 модуль), до масштабирования.
_DM_NATIVE_CACHE: "OrderedDict[str, Image.Image]" = OrderedDict()
_DM_NATIVE_CACHE_SIZE = 4096


# ── Дисковый кэш «родных» растров (DataMatrix и штрихкоды) ──
# Переживает перезапуск контейнера. PNG на символ, имя = sha1 ключа (коды
# маркировки в имени не храним). Best-effort: ошибка диска не роняет печать.
_DISK_CACHE_DIR = os.path.join(DATA_DIR, "raster-cache")
_DISK_CACHE_MAX_FILES = 20000


def _disk_key(kind: str, key) -> str:
    return kind + "-" + hashlib.sha1(repr(key).encode("utf-8")).hexdigest()


def _disk_cache_get(kind: str, key):
    path = os.path.join(_DISK_CACHE_DIR, _disk_key(kind, key) + ".png")
    try:
        if os.path.exists(path):
            img = Image.open(path)
            img.load()
            return img.convert("1")
    except (OSError, ValueError):
        pass
    return None


def _disk_cache_put(kind: str, key, img) -> None:
    try:
        os.makedirs(_DISK_CACHE_DIR, exist_ok=True)
        path = os.path.join(_DISK_CACHE_DIR, _disk_key(kind, key) + ".png")
        if os.path.exists(path):
            return
        # Через временный файл: оборванная запись не должна оставить битый PNG в кэше.
        tmp = path + ".tmp"
        img.save(tmp, "PNG", optimize=False)
        os.replace(tmp, path)
        _disk_cache_trim()
    except (OSError, ValueError) as e:
        log.debug("дисковый кэш растров недоступен: %s", e)


_disk_trim_counter = 0


def _disk_cache_trim() -> None:
    """Раз в 1000 записей удаляет самые старые файлы сверх лимита (перебор каталога дорог)."""
    global _disk_trim_counter
    _disk_trim_counter += 1
    if _disk_trim_counter % 1000:
        return
    try:
        files = [os.path.join(_DISK_CACHE_DIR, f) for f in os.listdir(_DISK_CACHE_DIR)]
        if len(files) <= _DISK_CACHE_MAX_FILES:
            return
        files.sort(key=os.path.getmtime)
        for f in files[:len(files) - _DISK_CACHE_MAX_FILES]:
            try:
                os.remove(f)
            except OSError:
                pass
    except OSError:
        pass


def _dm_native_cache_put(value: str, img: "Image.Image", to_disk: bool = False) -> None:
    """Кэш «родных» DataMatrix в RAM (уникальные КМ на диск не пишем — они одноразовые)."""
    _DM_NATIVE_CACHE[value] = img
    _DM_NATIVE_CACHE.move_to_end(value)
    while len(_DM_NATIVE_CACHE) > _DM_NATIVE_CACHE_SIZE:
        _DM_NATIVE_CACHE.popitem(last=False)
    if to_disk:
        _disk_cache_put(_dm_kind(value), value, img)


# «Родные» растры штрихкодов (scale=1, только штрихи, без подписи).
_BC_NATIVE_CACHE: "OrderedDict[tuple, Image.Image]" = OrderedDict()
_BC_NATIVE_CACHE_SIZE = 4096
# Ячейка пакетного рендера штрихкодов: Code128 на 30 символов ≈ 500 модулей,
# EAN-13 — 113; высота штрихов BWIPP при scale=1 ≈ 72 пт.
_BC_CELL_W = 900
_BC_CELL_H = 110
_BC_CELL_PAD = 4
_BC_SHEET_ROWS = 8


def _bc_native_cache_put(key: tuple, img: "Image.Image", to_disk: bool = True) -> None:
    _BC_NATIVE_CACHE[key] = img
    _BC_NATIVE_CACHE.move_to_end(key)
    while len(_BC_NATIVE_CACHE) > _BC_NATIVE_CACHE_SIZE:
        _BC_NATIVE_CACHE.popitem(last=False)
    if to_disk:
        _disk_cache_put("bc", key, img)

# Image.Resampling.* — с Pillow 9.1+, фолбэк для старых версий.
_NEAREST = getattr(Image, "Resampling", Image).NEAREST
_LANCZOS = getattr(Image, "Resampling", Image).LANCZOS
# Рендер текста — в text_render.py; имена ре-экспортируются для tspl.py и тестов.
from app.services.text_render import (          # noqa: E402
    DataMatrixRenderError,
    render_text_bitmap,
    _load_text_font,
    _resolve_font_path,
    _wrap_text_lines,
    _TEXT_SUPERSAMPLE,
    _TEXT_THRESHOLD,
)

# Часть имён здесь не используется — их импортируют отсюда tspl.py, main.py и тесты.
__all__ = [
    "DataMatrixRenderError",
    "render_text_bitmap", "render_datamatrix_bitmap", "render_barcode_bitmap",
    "render_qr_bitmap", "render_image_bitmap", "image_to_tspl_bitmap",
    "datamatrix_plan", "ean13_check_digit",
    "prewarm_datamatrix_batch", "prewarm_barcode_batch",
    "resolve_font_path", "gs_binary_path",
    "_NEAREST",
    "_load_text_font", "_resolve_font_path", "_wrap_text_lines",
    "_TEXT_SUPERSAMPLE", "_TEXT_THRESHOLD",
]

# Разбор кода маркировки на AI-группы (как в static/js/validation.js).
# BWIPP "gs1datamatrix" ставит второй FNC1 вместо GS между "21" и "93", что не
# совпадает с ЦРПТ, поэтому собираем вручную для "datamatrix" с parse+parsefnc:
# ^FNC1 — в начале, ^029 — GS между AI-группами.
# Структура: "01"+GTIN(14) [+ "3103"+вес(6)] + "21"+серия + "93"+4 | "91"+4+"92"+44.
_SHORT_RE = re.compile(r"^01(\d{14})(?:3103(\d{6}))?21(.+?)93(.{4})(?:3103(\d{6}))?$")
_FULL_RE = re.compile(r"^01(\d{14})(?:3103(\d{6}))?21(.+?)91(.{4})92(.{44})(?:3103(\d{6}))?$")


_WEIGHT_TAIL_RE = re.compile(r"3103\d{6}$")
# Не \s: в Python он включает и сам GS (\x1d).
_JUNK_RE = re.compile(r"[ \t\r\n\v\f\xa0\ufeff\x00-\x1c\x1e\x1f\x7f]")
_GS1_HEAD_RE = re.compile(r"^01\d{14}")


def _dm_kind(value: str) -> str:
    """Ключ дискового кэша: у кодов с весом в конце — свой (раньше перед 3103 не было GS)."""
    return "dmw2" if _WEIGHT_TAIL_RE.search(value.replace("\x1d", "")) else "dm"


def _to_fnc1_gs_string(raw: str) -> str | None:
    """Строка с ^FNC1 в начале и ^029 (GS) между AI-группами для parse+parsefnc.

    None, если код не подходит под форматы ЧЗ или содержит "^" (escape-символ
    parsefnc) — тогда печатаются сырые данные без FNC1."""
    # Пробелы, перевод строки и прочие управляющие символы (кроме GS) в код
    # не входят: из-за «хвоста» \r или пробела у кода из остатка разбор не
    # находил группы, и символ уходил без FNC1/GS.
    raw = _JUNK_RE.sub("", raw)
    clean = raw.replace("\x1d", "")
    if "^" in clean:
        return None
    m = _SHORT_RE.match(clean)
    if m:
        gtin, w1, serial, crypto, w2 = m.groups()
        # GS нужен только после серии — единственного поля переменной длины.
        head = f"01{gtin}" + (f"3103{w1}" if w1 else "") + f"21{serial}"
        # Вес после крипто-хвоста — своя AI-группа: перед ней тоже GS.
        tail = f"93{crypto}" + (f"^0293103{w2}" if w2 else "")
        return f"^FNC1{head}^029{tail}"
    m = _FULL_RE.match(clean)
    if m:
        gtin, w1, serial, key91, sig92, w2 = m.groups()
        head = f"01{gtin}" + (f"3103{w1}" if w1 else "") + f"21{serial}"
        tail = f"91{key91}92{sig92}" + (f"^0293103{w2}" if w2 else "")
        return f"^FNC1{head}^029{tail}"
    # Структура не распознана, но это GS1 (01 + GTIN) с разделителями — всё
    # равно GS1: FNC1 в начале, GS там, где он есть в коде.
    if _GS1_HEAD_RE.match(clean) and "\x1d" in raw:
        return "^FNC1" + raw.replace("\x1d", "^029")
    return None


def _generate(value: str) -> Image.Image:
    """«Родной» растр DataMatrix для value (кэш в памяти → диск → рендер).

    Коды ЧЗ кодируются в GS1-формате, прочие данные — сырыми байтами как есть."""
    cached = _DM_NATIVE_CACHE.get(value)
    if cached is not None:
        _DM_NATIVE_CACHE.move_to_end(value)
        return cached
    img = _generate_uncached(value)
    _dm_native_cache_put(value, img, to_disk=False)
    return img


def _dm_options_encoder(value: str) -> str:
    """PostScript-фрагмент для BWIPP с теми же аргументами, что у _generate_uncached(),
    чтобы пакетный рендер давал побитово тот же символ."""
    fnc1_gs = _to_fnc1_gs_string(value)
    # Внутренний API treepoem: публичного способа собрать несколько символов
    # в один запуск Ghostscript нет.
    if fnc1_gs:
        # noinspection PyProtectedMember
        return treepoem._format_data_options_encoder(fnc1_gs, {"parse": True, "parsefnc": True}, "datamatrix")
    # noinspection PyProtectedMember
    return treepoem._format_data_options_encoder(value, {}, "datamatrix")


def prewarm_datamatrix_batch(values) -> None:
    """Строит много символов DataMatrix за один запуск Ghostscript и кладёт в кэш.

    treepoem запускает gs дважды на каждый символ; здесь символы рисуются сеткой
    на одной странице, а рамка находится обрезкой в Pillow (побитово тот же результат).
    Best-effort: при ошибке символы построятся по одному обычным путём."""
    todo = [v for v in dict.fromkeys(values) if v and v not in _DM_NATIVE_CACHE]
    if not todo:
        return
    try:
        _render_dm_sheet(todo)
    except (subprocess.CalledProcessError, OSError, TreepoemError):
        pass


def _bc_key(value: str, symbology: str) -> tuple:
    return symbology, value


def _bc_options_encoder(data: str, bc_type: str) -> str:
    """PostScript-фрагмент для BWIPP с теми же аргументами, что в render_barcode_bitmap."""
    # noinspection PyProtectedMember
    return treepoem._format_data_options_encoder(data, {"includetext": False}, bc_type)


def _render_sheet_image(body_ps: str, page_w: int, page_h: int) -> "Image.Image":
    """Рисует страницу с символами и отдаёт её растром.

    Сначала постоянный процесс Ghostscript (gs_server, BWIPP уже разобран),
    иначе — отдельный запуск gs на страницу.
    """
    img = gs_server.render_page(body_ps, page_w, page_h)
    if img is not None:
        return img
    proc = subprocess.run(
        [
            _gs_binary_path(), "-dSAFER", "-dQUIET", "-dNOPAUSE", "-dBATCH",
            "-sDEVICE=pngmono", f"-dDEVICEWIDTHPOINTS={page_w}", f"-dDEVICEHEIGHTPOINTS={page_h}",
            # -r72: 1 pt = 1 пиксель — тот же масштаб, что scale=1 у treepoem.
            "-r72", "-sOutputFile=-", "-",
        ],
        input=("%!PS\n" + treepoem.load_bwipp() + "\n/Helvetica findfont 10 scalefont setfont\n"
               + body_ps + "\nshowpage\n").encode(),
        capture_output=True, check=True,
    )
    return Image.open(io.BytesIO(proc.stdout)).convert("1")


def _render_single_symbol(bc_type: str, data: str, options: dict, scale: int = 1) -> "Image.Image | None":
    """Один символ через листовой путь (постоянный gs). None — откат на treepoem.

    scale должен совпадать с запасным путём через treepoem (там по умолчанию 2),
    иначе разбор сетки модулей разойдётся. Символ, упёршийся в границу ячейки,
    обрезан и нечитаем — тоже None."""
    cell = 640
    pad = 4
    # noinspection PyProtectedMember
    body = (f"gsave {pad} {pad} translate {int(scale)} {int(scale)} scale 0 0 moveto\n"
            f"{treepoem._format_data_options_encoder(data, options, bc_type)} "
            f"/uk.co.terryburton.bwipp findresource exec\ngrestore")
    try:
        sheet = _render_sheet_image(body, cell, cell)
    except (subprocess.CalledProcessError, OSError, TreepoemError):
        return None
    bbox = ImageOps.invert(sheet.convert("L")).getbbox()
    if not bbox or bbox[2] >= cell or bbox[3] >= cell:
        return None
    return sheet.crop(bbox)


def _render_bc_sheet(items: list[tuple]) -> None:
    """Рисует много штрихкодов (только штрихи, scale=1) на одной странице в _BC_NATIVE_CACHE.

    items — список (value, symbology, bc_type, data); для EAN-13 data — payload с контрольной цифрой.
    """
    rows = min(_BC_SHEET_ROWS, len(items))
    cols = (len(items) + rows - 1) // rows
    page_w, page_h = cols * _BC_CELL_W, rows * _BC_CELL_H
    body = []
    for i, (_value, _sym, bc_type, data) in enumerate(items):
        col, row = i // rows, i % rows
        x = col * _BC_CELL_W + _BC_CELL_PAD
        y = page_h - (row + 1) * _BC_CELL_H + _BC_CELL_PAD
        body.append(
            f"gsave {x} {y} translate 0 0 moveto\n"
            f"{_bc_options_encoder(data, bc_type)} /uk.co.terryburton.bwipp findresource exec\ngrestore"
        )
    sheet = _render_sheet_image("\n".join(body), page_w, page_h)
    for i, (value, sym, _bc_type, _data) in enumerate(items):
        col, row = i // rows, i % rows
        cell = sheet.crop((col * _BC_CELL_W, row * _BC_CELL_H,
                           (col + 1) * _BC_CELL_W, (row + 1) * _BC_CELL_H))
        bbox = ImageOps.invert(cell.convert("L")).getbbox()
        if not bbox:
            continue  # пусто — символ не построился, обычный путь сообщит об ошибке
        # Упёрся в границу ячейки — обрезан; обычный путь построит его целиком.
        if bbox[0] <= 0 or bbox[1] <= 0 or bbox[2] >= _BC_CELL_W or bbox[3] >= _BC_CELL_H:
            continue
        _bc_native_cache_put(_bc_key(value, sym), cell.crop(bbox))


def prewarm_barcode_batch(items) -> None:
    """Строит много штрихкодов за один запуск Ghostscript и кладёт в кэш.

    items — пары (value, symbology). Best-effort, как prewarm_datamatrix_batch.
    """
    todo = []
    seen = set()
    for value, symbology in items:
        key = _bc_key(value, symbology)
        if not value or key in seen or key in _BC_NATIVE_CACHE:
            continue
        seen.add(key)
        spec = _bc_spec(value, symbology)
        if spec is None:
            continue
        todo.append((value, symbology, spec[0], spec[1]))
    if not todo:
        return
    try:
        _render_bc_sheet(todo)
    except (subprocess.CalledProcessError, OSError, TreepoemError):
        pass


def _gs_binary_path() -> str:
    """Путь к Ghostscript, который использует treepoem (внутренний API).
    Отдельная функция — чтобы noinspection работал (внутри многострочного вызова PyCharm его не видит)."""
    # noinspection PyProtectedMember
    return treepoem._ghostscript_binary()


def _render_dm_sheet(values: list[str]) -> None:
    cols = min(_DM_SHEET_COLS, len(values))
    rows = (len(values) + cols - 1) // cols
    page_w, page_h = cols * _DM_CELL, rows * _DM_CELL
    body = []
    for i, value in enumerate(values):
        col, row = i % cols, i // cols
        # Отступ: касание границы ячейки означает «не поместился» (проверка bbox ниже).
        x = col * _DM_CELL + _DM_CELL_PAD
        y = page_h - (row + 1) * _DM_CELL + _DM_CELL_PAD
        body.append(
            f"gsave {x} {y} translate 0 0 moveto\n"
            f"{_dm_options_encoder(value)} /uk.co.terryburton.bwipp findresource exec\ngrestore"
        )
    sheet = _render_sheet_image("\n".join(body), page_w, page_h)
    for i, value in enumerate(values):
        col, row = i % cols, i // cols
        cell = sheet.crop((col * _DM_CELL, row * _DM_CELL, (col + 1) * _DM_CELL, (row + 1) * _DM_CELL))
        bbox = ImageOps.invert(cell.convert("L")).getbbox()
        if not bbox:
            continue  # пусто — символ не построился, пусть обычный путь сообщит об ошибке
        # Упёрся в границу — обрезанный DataMatrix нечитаем; обычный путь построит целиком.
        if bbox[0] <= 0 or bbox[1] <= 0 or bbox[2] >= _DM_CELL or bbox[3] >= _DM_CELL:
            continue
        _dm_native_cache_put(value, cell.crop(bbox))


def _generate_uncached(value: str) -> Image.Image:
    # Сначала листовой путь (постоянный gs, ~35 мс против ~1,3 с у treepoem).
    # Не поместился в ячейку или лист не построился — treepoem, он рисует любой размер.
    try:
        _render_dm_sheet([value])
        cached = _DM_NATIVE_CACHE.get(value)
        if cached is not None:
            return cached
    except (subprocess.CalledProcessError, OSError, TreepoemError):
        pass
    fnc1_gs = _to_fnc1_gs_string(value)
    # scale=1 — «родной» размер; масштаб модуля задаётся в render_datamatrix_bitmap.
    try:
        if fnc1_gs:
            return treepoem.generate_barcode(
                barcode_type="datamatrix", data=fnc1_gs, options={"parse": True, "parsefnc": True}, scale=1
            )
        return treepoem.generate_barcode(barcode_type="datamatrix", data=value, scale=1)
    except TreepoemError as e:
        if "ghostscript" in str(e).lower():
            raise DataMatrixRenderError(
                "Не найден Ghostscript — установите его (ghostscript.com/releases/gsdnld.html), "
                "добавьте путь к gswin64c.exe в PATH и перезапустите PyCharm целиком (не только "
                "конфигурацию запуска — иначе он не увидит обновлённый PATH)."
            ) from e
        raise DataMatrixRenderError(f"Ошибка генерации DataMatrix: {e}") from e


def _dm_grid(img: "Image.Image") -> tuple["Image.Image", int]:
    """«Родной» растр BWIPP → сетка 1 пиксель = 1 модуль и сколько пикселей было на модуль.

    BWIPP рисует модуль квадратом 2×2 пикселя; верхний ряд символа — шкала
    синхронизации (чередование по одному модулю), по ней и узнаём шаг."""
    img = img.convert("1")
    w, h = img.size
    px = img.load()
    ppm, run = w, 1
    for i in range(1, w):
        if px[i, 0] == px[i - 1, 0]:
            run += 1
        else:
            ppm, run = min(ppm, run), 1
    ppm = max(1, min(ppm, run, w))
    if ppm > 1 and w % ppm == 0 and h % ppm == 0:
        img = img.resize((w // ppm, h // ppm), _NEAREST)
    else:
        ppm = 1
    return img, ppm


def datamatrix_module(modules_w: int, modules_h: int, target_dots: int, max_width_dots: int = 0,
                      max_height_dots: int = 0, min_dots: int = 1) -> int:
    """Размер модуля DataMatrix в точках принтера с учётом места до края этикетки.

    Поместиться должны левая/верхняя тихая зона (1 модуль) и сам символ; правая/
    нижняя может уйти за край этикетки (там и так пусто). Шаг — одна точка: код
    с весом (на 2 модуля больше штучного) в шаблоне «впритык» становится мельче
    на точку модуля, а не на две. Ниже min_dots не опускаемся."""
    k = max(1, target_dots)
    if max_width_dots:
        k = min(k, max(1, max_width_dots // (modules_w + 1)))
    if max_height_dots:
        k = min(k, max(1, max_height_dots // (modules_h + 1)))
    return max(k, max(1, min_dots))


_WEIGHT_GROUP_RE = re.compile(r"\x1d?3103\d{6}$")


def _unit_twin(value: str) -> str:
    """Тот же код без группы веса (AI 3103) — «штучный» двойник, по которому
    настроен размер DataMatrix в шаблоне. Без веса — сам код."""
    return _WEIGHT_GROUP_RE.sub("", value)


def datamatrix_plan(value: str, module_dots: int, max_width_dots: int = 0, max_height_dots: int = 0,
                    min_module_dots: int = 1) -> tuple[int, int, int]:
    """(модулей, размер символа в точках, пикселей BWIPP на модуль).

    Размер — как в шаблоне: целый модуль module_dots × ppm для штучного кода.
    Код с весом (на 2 модуля больше) печатается тем же размером, что его штучный
    двойник: модули по 3–4 точки вперемешку (неравномерность сетки ~10%, класс A
    по ISO/IEC 15415), а не крупнее на целых два модуля."""
    grid, ppm = _dm_grid(_generate(value))
    mw = grid.size[0]
    twin = _unit_twin(value)
    ref = _dm_grid(_generate(twin))[0].size[0] if twin != value else mw
    k_ref = datamatrix_module(ref, ref, module_dots * ppm, max_width_dots, max_height_dots, min_module_dots * ppm)
    size = ref * k_ref
    # Модуль кода с весом — не меньше 2 точек (0,25 мм при 203 dpi — минимум ЧЗ):
    # «пол» автоуменьшения штучного (min_module_dots × ppm, 0,5 мм) здесь не нужен —
    # он раздувал весовой код на 2 модуля относительно штучного.
    floor = max(2, min_module_dots)
    if mw != ref and size < mw * floor:
        size = mw * floor
    return mw, size, ppm


@lru_cache(maxsize=_RENDER_CACHE_SIZE)
def render_datamatrix_bitmap(value: str, module_dots: int, max_width_dots: int = 0, max_height_dots: int = 0,
                             min_module_dots: int = 1) -> Image.Image:
    """1-битный растр DataMatrix с тихой зоной (без неё сканер ЧЗ символ не находит).

    module_dots — масштаб из шаблона (moduleMm в точках) на пиксель «родного»
    растра BWIPP (в нём модуль — 2×2 пикселя), т.е. модуль печатается как
    module_dots × 2 точки — так шаблоны и настраивались. Если символ не помещается
    в max_width_dots/max_height_dots (>0), модуль уменьшается по точке (не ниже
    min_module_dots × 2), а не обрезается — обрезанный DataMatrix нечитаем.
    Код с весом — того же размера, что штучный (datamatrix_plan)."""
    grid, _ppm = _dm_grid(_generate(value))
    mw, mh = grid.size
    _, size, _ = datamatrix_plan(value, module_dots, max_width_dots, max_height_dots, min_module_dots)
    sh = round(size * mh / mw)
    img = grid.resize((size, sh), _NEAREST) if (size, sh) != (mw, mh) else grid
    quiet_zone = max(round(size / mw), 4)  # тихая зона — модуль
    img = ImageOps.expand(img, border=quiet_zone, fill=255)
    # Правую/нижнюю тихую зону за краем этикетки обрезаем (сам символ не трогаем).
    w, h = img.size
    cw = max(min(w, max_width_dots), quiet_zone + size) if max_width_dots else w
    ch = max(min(h, max_height_dots), quiet_zone + sh) if max_height_dots else h
    if (cw, ch) != (w, h):
        img = img.crop((0, 0, cw, ch))
    return img


@lru_cache(maxsize=_RENDER_CACHE_SIZE)
def render_qr_bitmap(value: str, module_dots: int) -> Image.Image | None:
    """Рендер QR-кода в растр по схеме DataMatrix; None, если value пустое.

    Коррекция ошибок фиксирована — M (~15%). Тихая зона по стандарту — 4 модуля."""
    if not value:
        return None
    # Сначала постоянный gs, при неудаче — treepoem.
    img = _render_single_symbol("qrcode", value, {"eclevel": "M"}, scale=2)
    if img is None:
        try:
            img = treepoem.generate_barcode(barcode_type="qrcode", data=value, options={"eclevel": "M"}).convert("1")
        except TreepoemError:
            return None
    # BWIPP рисует QR крупнее 1:1 (~4 пикселя на модуль) — пересобираем
    # «родную» сетку, беря цвет из центра каждой клетки.
    modules = _detect_module_grid(img)
    # Сторона QR — 17 + 4×версия; на нецелом масштабе детектор ошибается на
    # модуль-другой, поэтому округляем до ближайшего допустимого размера.
    valid = [17 + 4 * v for v in range(1, 41)]
    if modules:
        modules = min(valid, key=lambda m: abs(m - modules))
    else:
        # Детектор не сработал — оцениваем по ширине при масштабе BWIPP 4.
        modules = min(valid, key=lambda m: abs(m - img.width / 4))
    module = max(1, module_dots)
    grid = Image.new("1", (modules, modules), 1)
    gpx, spx = grid.load(), img.load()
    cell_w, cell_h = img.width / modules, img.height / modules
    for j in range(modules):
        sy = min(img.height - 1, int((j + 0.5) * cell_h))
        for i in range(modules):
            sx = min(img.width - 1, int((i + 0.5) * cell_w))
            gpx[i, j] = spx[sx, sy]
    img = grid.resize((modules * module, modules * module), _NEAREST)
    quiet = 4 * module
    return ImageOps.expand(img, border=quiet, fill=255)


def _detect_module_grid(img: "Image.Image") -> int:
    """Число модулей в стороне символа: самая короткая серия пикселей в первой
    строке с краской = один модуль."""
    px = img.load()
    row = next((y for y in range(img.height) if any(px[x, y] == 0 for x in range(img.width))), None)
    if row is None:
        return 0
    shortest, cur, run = img.width, None, 0
    for x in range(img.width):
        v = px[x, row]
        if v == cur:
            run += 1
        else:
            if cur is not None:
                shortest = min(shortest, run)
            cur, run = v, 1
    shortest = min(shortest, run)
    if shortest < 1:
        return 0
    return max(1, round(img.width / shortest))


def render_image_bitmap(png_bytes: bytes, width_dots: int, height_dots: int, threshold: int = 128) -> Image.Image | None:
    """Готовит пользовательскую картинку к термопечати: размер + чёрно-белый без полутонов.

    Порог вместо дизеринга: на 203 dpi дизеринг даёт грязь. Прозрачность
    подкладывается на белый, иначе стала бы чёрной."""
    if not png_bytes:
        return None
    try:
        src = Image.open(io.BytesIO(png_bytes))
    except (OSError, ValueError):
        # Битый файл — пропускаем поле, не роняя задание.
        return None
    if src.mode in ("RGBA", "LA", "P"):
        src = src.convert("RGBA")
        white = Image.new("RGBA", src.size, (255, 255, 255, 255))
        src = Image.alpha_composite(white, src)
    w = max(1, width_dots)
    h = max(1, height_dots)
    # LANCZOS (сглаживание картинкам полезно), затем жёсткий порог.
    return src.convert("L").resize((w, h), _LANCZOS).point(lambda p: 255 if p > threshold else 0).convert("1")


def _ean13_payload(value: str) -> str | None:
    """Строка для EAN-13 из произвольного значения или None.

    14 цифр с ведущим 0 — ноль убирается; 13 — контрольный разряд пересчитывается;
    12 — дописывается; иная длина — None (лучше без штрихкода, чем чужой номер)."""
    digits = "".join(c for c in str(value or "") if c.isdigit())
    if len(digits) == 14 and digits[0] == "0":
        digits = digits[1:]
    if len(digits) == 13:
        body = digits[:12]
        return body + ean13_check_digit(body)
    if len(digits) == 12:
        return digits + ean13_check_digit(digits)
    return None


def _gs1_128_data(value: str) -> str | None:
    """Данные для GS1-128 (EAN-128) в синтаксисе BWIPP «(AI)значение».

    Значение берётся как есть: GTIN не урезается (в отличие от EAN-13).
    14 цифр — (01)GTIN; 13 — GTIN-13, дополняется ведущим 0 до 14;
    20 цифр с «00» — SSCC коробки, (00)…; уже размеченное «(AI)…» — без изменений;
    прочее — None."""
    v = str(value or "").strip()
    if v.startswith("("):
        return v
    if v.isdigit() and len(v) in (13, 14):
        return "(01)" + v.zfill(14)
    # SSCC коробки (КИТУ): «00» + 18 цифр.
    if v.isdigit() and len(v) == 20 and v.startswith("00"):
        return "(00)" + v[2:]
    return None


def _bc_spec(value: str, symbology: str) -> tuple | None:
    """(тип BWIPP, данные, подпись) для символики или None."""
    if symbology == "ean13":
        payload = _ean13_payload(value)
        return ("ean13", payload, payload) if payload else None
    if symbology == "ean128":
        data = _gs1_128_data(value)
        if data:
            return "gs1-128", data, data
        # Не GS1 (например, КИТУ своего формата) — Code128, а не пустое место на этикетке.
    return "code128", value, value


def ean13_check_digit(body12: str) -> str:
    """Контрольный разряд EAN-13 по алгоритму GS1 (веса 1/3)."""
    total = sum(int(d) * (3 if i % 2 else 1) for i, d in enumerate(body12))
    return str((10 - total % 10) % 10)


def _barcode_caption(data: str, target_h: int, min_font_px: int = 14) -> "Image.Image | None":
    """Человекочитаемая подпись под штрихкодом шрифтом этикетки.

    Кегль подбирается только под высоту target_h, не ниже min_font_px
    (14 точек ≈ 1,7 мм при 203 dpi — порог разборчивости; при явном captionMm
    граница — заданное значение). По ширине не ужимается: холст расширяется."""
    text = str(data or "")
    if not text:
        return None
    min_font_px = max(1, int(min_font_px))
    font_px = max(min_font_px, target_h)
    img = render_text_bitmap(text, font_px, "", None, 0.0)
    while img.height > target_h and font_px > min_font_px:
        font_px -= 1
        img = render_text_bitmap(text, font_px, "", None, 0.0)
    return img


@lru_cache(maxsize=_RENDER_CACHE_SIZE)
def render_barcode_bitmap(value: str, symbology: str, module_dots: int, height_dots: int,
                          caption_dots: int = 0, show_caption: bool = True) -> Image.Image | None:
    """Рендер 1D-штрихкода (Code128/EAN-13/EAN-128) в растр; None, если value пустое.

    Растр, а не TSPL BARCODE: привязка x, y при повороте у BARCODE неоднозначна,
    поворот растра делает PIL. Подпись рисуется своим render_text_bitmap
    (_barcode_caption), а не берётся из рендера BWIPP (там EAN-13 выносит цифру
    левее символа). Тихая зона — не менее 10 узких модулей по бокам (GS1/Code128)."""
    if not value:
        return None
    try:
        spec = _bc_spec(value, symbology)
        if spec is None:
            return None
        bc_type, data, caption = spec
        # Кэш пакетного рендера (память → диск), иначе treepoem.
        bars_only = _BC_NATIVE_CACHE.get(_bc_key(value, symbology))
        if bars_only is None:
            bars_only = _disk_cache_get("bc", _bc_key(value, symbology))
            if bars_only is not None:
                _bc_native_cache_put(_bc_key(value, symbology), bars_only, to_disk=False)
        if bars_only is None:
            bars_only = treepoem.generate_barcode(barcode_type=bc_type, data=data, options={"includetext": False}, scale=1).convert("1")
            _bc_native_cache_put(_bc_key(value, symbology), bars_only)
    except TreepoemError:
        return None

    native_w, _bars_native_h = bars_only.size
    target_w = max(1, round(native_w * module_dots))
    bars_h = max(1, height_dots)
    bars_img = bars_only.resize((target_w, bars_h), _NEAREST)

    # caption_dots — высота подписи от оператора (0 = от высоты штрихов).
    if not show_caption:
        digits_img = None
    elif caption_dots > 0:
        digits_img = _barcode_caption(caption, caption_dots, min_font_px=caption_dots)
    else:
        digits_img = _barcode_caption(caption, max(8, min(28, round(bars_h * 0.32))))
    if digits_img is None:
        canvas = bars_img
    else:
        # Холст по большей ширине: у длинного Code128 подпись бывает шире штрихов.
        canvas_w = max(target_w, digits_img.width)
        canvas = Image.new("1", (canvas_w, bars_h + digits_img.height), 1)
        canvas.paste(bars_img, (max(0, (canvas_w - target_w) // 2), 0))
        canvas.paste(digits_img, (max(0, (canvas_w - digits_img.width) // 2), bars_h))

    # Тихая зона слева/справа: BWIPP рисует вплотную, сканеру нужно ≥10 модулей.
    quiet_zone_w = max(module_dots * 10, 6)
    return ImageOps.expand(canvas, border=(quiet_zone_w, 0, quiet_zone_w, 0), fill=255)


def image_to_tspl_bitmap(img: Image.Image, x: int, y: int, mode: int = 0) -> bytes:
    """Упаковывает 1-битное изображение в TSPL "BITMAP x,y,ширина_в_байтах,высота,mode,<данные>\n".

    Полярность: бит 0 — точка печатается (чёрная), бит 1 — белая. Хвост строки
    (ширина не кратна 8) добивается единицами, иначе справа чёрная полоска."""
    img = img.convert("1")
    w, h = img.size
    width_bytes = (w + 7) // 8
    # PIL mode "1" — MSB-first, 1 = белый, как у TSPL; хвост PIL заполняет нулями.
    rows = bytearray(img.tobytes())
    pad_bits = width_bytes * 8 - w
    if pad_bits:
        pad_mask = (1 << pad_bits) - 1
        for r in range(h):
            rows[r * width_bytes + width_bytes - 1] |= pad_mask
    header = f"BITMAP {x},{y},{width_bytes},{h},{mode},".encode("ascii")
    return header + bytes(rows) + b"\n"


# ── Публичные имена для диагностики (/api/health) ──
resolve_font_path = _resolve_font_path
gs_binary_path = _gs_binary_path
