"""Термопринтеры этикеток по IP: задание (TSPL/ZPL) уходит raw-сокетом на порт
принтера (обычно 9100), в обход спулера. Модель как у весов (id/name/ip/port)
плюс параметры этикетки и калибровка."""
from __future__ import annotations
import uuid

from fastapi import APIRouter, HTTPException
from fastapi.responses import JSONResponse
from pydantic import BaseModel

from app.core.fastjson import FastRoute
from app.core.config import PRINTERS_F
from app.core.db import save as _db_save
from app.core.authz import require_role
from app.core.oplog import log_op
from app.core.validators import clean_name, clean_ip, check_port, ensure_unique
from app.services import printer_autocal
from app.services.printer_io import send_raw_parts, test_connection
from app.services.tspl import build_tspl_parts
from app.stores import state
from app.core.logging_setup import get_logger

log = get_logger("sglmark.printers")

router = APIRouter(route_class=FastRoute, prefix="/api/printers", tags=["printers"])


class PrinterIn(BaseModel):
    name: str
    ip: str
    port: int = 9100
    dpi: int = 203
    widthMm: float = 58
    heightMm: float = 40
    # Непечатаемые края рулона, мм: левый сдвигает поля вправо, правый сужает
    # область для динамических размеров (DataMatrix).
    marginLeftMm: float = 0
    marginRightMm: float = 0
    # Сохранённые рулоны {name, widthMm, heightMm, marginLeftMm, marginRightMm};
    # поля выше — умолчания, если рулон не выбран.
    media: list = []
    # "tspl" (TSC) или "zpl" (Zebra).
    language: str = "tspl"
    # Только ZPL: неизменная графика уходит один раз (~DG) и вызывается по имени
    # (^XG). Выключено: не все Zebra-совместимые прошивки понимают ~DG — тогда
    # вместо текста будет пусто.
    cacheGraphics: bool = False
    # Ручное смещение печати, мм: минус по X — влево, по Y — вверх.
    # Скорость и плотность не задаются: берутся из принтера.
    offsetXMm: float = 0
    offsetYMm: float = 0
    # Калибровка датчика перед первой печатью после включения/простоя принтера.
    autoCalibrate: bool = False


@router.get("")
def get_printers(allowed: str = ""):
    """Список принтеров, отфильтрованный по allowed (id через запятую).

    Доступ хранится в профиле пользователя (printers[]); админ allowed не передаёт.
    """
    if allowed:
        ids = set(allowed.split(","))
        return [p for p in state.printers_db if p["id"] in ids]
    return state.printers_db


@router.post("")
def add_printer(p: PrinterIn, actor: str = ""):
    require_role(actor, "admin")
    p.name, p.ip, p.port = clean_name(p.name), clean_ip(p.ip), check_port(p.port)
    ensure_unique(state.printers_db, p.name, p.ip, p.port, None, "Принтер")
    dev = {"id": str(uuid.uuid4()), "name": p.name, "ip": p.ip, "port": p.port,
           "dpi": p.dpi, "widthMm": p.widthMm, "heightMm": p.heightMm,
           "marginLeftMm": p.marginLeftMm, "marginRightMm": p.marginRightMm,
           "media": p.media, "language": (p.language or "tspl"),
           "cacheGraphics": bool(p.cacheGraphics),
           "offsetXMm": p.offsetXMm, "offsetYMm": p.offsetYMm, "autoCalibrate": bool(p.autoCalibrate)}
    state.printers_db.append(dev)
    _db_save(PRINTERS_F, state.printers_db)
    log_op(actor, "Добавлен принтер этикеток", f"{p.name} ({p.ip}:{p.port})")
    return dev


# Поля, влияющие на отпечаток: их изменения пишем в журнал.
_LOGGED_FIELDS = ("offsetXMm", "offsetYMm", "autoCalibrate", "cacheGraphics", "marginLeftMm",
                  "marginRightMm", "language", "dpi", "ip", "port")
_FIELD_TITLES = {
    "offsetXMm": "смещение X", "offsetYMm": "смещение Y", "autoCalibrate": "автокалибровка датчика",
    "cacheGraphics": "кэш графики в принтере",
    "marginLeftMm": "поле слева", "marginRightMm": "поле справа",
    "language": "язык", "dpi": "DPI", "ip": "адрес", "port": "порт",
}


def _describe_changes(before: dict, after: dict) -> str:
    """«поле слева 0 → 2, DPI 203 → 300» — читаемый список правок."""
    parts = []
    for k in _LOGGED_FIELDS:
        old_v, new_v = before.get(k), after.get(k)
        if k == "autoCalibrate":
            # У старых записей поля нет — было выключено.
            old_v, new_v = old_v is True, new_v is True
        if old_v != new_v:
            parts.append(f"{_FIELD_TITLES.get(k, k)} {old_v} → {new_v}")
    return ", ".join(parts)


@router.put("/{pid}")
def upd_printer(pid: str, p: PrinterIn, actor: str = ""):
    require_role(actor, "admin")
    p.name, p.ip, p.port = clean_name(p.name), clean_ip(p.ip), check_port(p.port)
    ensure_unique(state.printers_db, p.name, p.ip, p.port, pid, "Принтер")
    for dev in state.printers_db:
        if dev["id"] == pid:
            # Что поменялось — в журнал (чтобы найти, когда «поехала» печать).
            before = {k: dev.get(k) for k in _LOGGED_FIELDS}
            dev.update(name=p.name, ip=p.ip, port=p.port, dpi=p.dpi, widthMm=p.widthMm, heightMm=p.heightMm,
                       marginLeftMm=p.marginLeftMm, marginRightMm=p.marginRightMm, media=p.media,
                       language=(p.language or "tspl"), cacheGraphics=p.cacheGraphics,
                       offsetXMm=p.offsetXMm, offsetYMm=p.offsetYMm, autoCalibrate=bool(p.autoCalibrate))
            # Скорость и плотность из программы больше не используются.
            for k in ("printSpeed", "darkness"):
                dev.pop(k, None)
            _db_save(PRINTERS_F, state.printers_db)
            diff = _describe_changes(before, dev)
            log_op(actor, "Изменён принтер этикеток",
                   f"{p.name} ({p.ip}:{p.port})" + (f" — {diff}" if diff else " — без изменений настроек"))
            return dev
    raise HTTPException(404)


@router.delete("/{pid}")
def del_printer(pid: str, actor: str = ""):
    require_role(actor, "admin")
    removed = next((d for d in state.printers_db if d["id"] == pid), None)
    state.printers_db[:] = [d for d in state.printers_db if d["id"] != pid]
    _db_save(PRINTERS_F, state.printers_db)
    if removed:
        log_op(actor, "Удалён принтер этикеток", removed.get("name", pid))
    return {"ok": True}


@router.get("/{pid}/connect")
def printer_connect(pid: str):
    dev = next((d for d in state.printers_db if d["id"] == pid), None)
    if not dev:
        raise HTTPException(404)
    ok = test_connection(dev["ip"], dev["port"])
    return {"ok": ok} if ok else JSONResponse({"ok": False, "error": "Нет соединения"})


def _calibration_fields(w: float, h: float) -> list:
    """Пробная этикетка-линейка: рамка по краю и риски каждый миллиметр от
    верхнего и левого края. По ним видно, на сколько мм сдвинута печать —
    это значение вводится в «Смещение» карточки принтера."""
    t = 0.25   # толщина линии, мм (2 точки при 203 dpi)
    f = [
        {"type": "line", "xMm": 0, "yMm": 0, "widthMm": w, "heightMm": t},
        {"type": "line", "xMm": 0, "yMm": h - t, "widthMm": w, "heightMm": t},
        {"type": "line", "xMm": 0, "yMm": 0, "widthMm": t, "heightMm": h},
        {"type": "line", "xMm": w - t, "yMm": 0, "widthMm": t, "heightMm": h},
    ]
    for i in range(1, 6):   # риски 1..5 мм сверху (по левому краю) и слева (по верхнему краю)
        ln = 2.0 if i == 5 else 1.0
        f.append({"type": "line", "xMm": 0, "yMm": i - t / 2, "widthMm": ln + (1 if i == 5 else 0), "heightMm": t})
        f.append({"type": "line", "xMm": i - t / 2, "yMm": 0, "widthMm": t, "heightMm": ln + (1 if i == 5 else 0)})
    f += [
        {"type": "text", "xMm": 7, "yMm": 2.5, "fontMm": 3.2, "binding": "static", "text": "ПРОБНАЯ ПЕЧАТЬ"},
        {"type": "text", "xMm": 7, "yMm": 6.5, "fontMm": 2.2, "binding": "static",
         "text": "Рамка должна идти ровно по краю"},
        {"type": "text", "xMm": 7, "yMm": 9.5, "fontMm": 2.2, "binding": "static",
         "text": "Риски — 1 мм от края"},
        {"type": "datamatrix", "xMm": 7, "yMm": 13, "moduleMm": 0.375, "binding": "static",
         "text": "0100000000000011\x1d21TEST00123\x1d93XYZ1"},
    ]
    return f


@router.post("/{pid}/calibrate")
def printer_calibrate(pid: str, actor: str = ""):
    """Калибровка датчика зазора (TSPL GAPDETECT, ZPL ~JC): принтер прогоняет
    несколько этикеток и заново находит их начало — убирает сдвиг печати после
    смены рулона или сбитой калибровки. Доступна и оператору — с экрана печати."""
    require_role(actor, "admin", "operator")
    dev = next((d for d in state.printers_db if d["id"] == pid), None)
    if not dev:
        raise HTTPException(404)
    r = send_raw_parts(dev["ip"], dev["port"], [printer_autocal.calibrate_cmd(dev)])
    printer_autocal.mark(dev, bool(r.get("ok")))
    if r.get("ok"):
        log_op(actor, "Калибровка датчика принтера", dev.get("name", pid))
    return r


@router.post("/{pid}/test-print")
def printer_test_print(pid: str, actor: str = ""):
    """Пробная этикетка без шаблона — проверка печати и калибровки принтера."""
    dev = next((d for d in state.printers_db if d["id"] == pid), None)
    if not dev:
        raise HTTPException(404)
    # Скорость и плотность — как настроено в самом принтере, смещение — ручное.
    test_template = {
        "widthMm": dev.get("widthMm", 58), "heightMm": dev.get("heightMm", 40), "dpi": dev.get("dpi", 203),
        "offsetXMm": dev.get("offsetXMm") or 0,
        "offsetYMm": dev.get("offsetYMm") or 0,
        "marginLeftMm": dev.get("marginLeftMm") or 0,
        "marginRightMm": dev.get("marginRightMm") or 0,
        "fields": _calibration_fields(float(dev.get("widthMm", 58) or 58), float(dev.get("heightMm", 40) or 40)),
    }
    # Язык — по принтеру: TSPL на ZPL-принтере не напечатается.
    if str(dev.get("language") or "tspl").lower() == "zpl":
        from app.services.zpl import build_zpl
        data = [build_zpl(test_template, [{}], 1)]
    else:
        data = build_tspl_parts(test_template, [{}], 1)
    auto_cal = printer_autocal.needed(dev)
    if auto_cal:
        data = [printer_autocal.calibrate_cmd(dev)] + list(data)
    r = send_raw_parts(dev["ip"], dev["port"], data)
    printer_autocal.mark(dev, bool(r.get("ok")))
    if auto_cal and r.get("ok"):
        log_op(actor, "Автокалибровка датчика принтера", dev.get("name", pid))
    if r["ok"]:
        log_op(actor, "Пробная печать этикетки", dev.get("name", pid))
    return r
