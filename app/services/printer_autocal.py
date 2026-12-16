"""Автокалибровка датчика зазора перед печатью.

Перед первым заданием после включения принтера в начало задания добавляется
калибровка датчика (TSPL GAPDETECT, ZPL ~JC): принтер прогоняет 2–3 этикетки
и заново находит их начало. Включение принтера напрямую не узнать, поэтому
калибруем, если с принтером ещё не работали после запуска программы, если
прошлая отправка не дошла (принтер был выключен) или он простаивал дольше
IDLE_S (выключали на ночь/перерыв).
"""
from __future__ import annotations

import threading
import time

IDLE_S = 2 * 3600

_lock = threading.Lock()
# id принтера -> {"t": время последней удачной отправки, "failed": прошлая не дошла}
_state: dict[str, dict] = {}


def calibrate_cmd(dev: dict) -> str:
    return "~JC\n" if str(dev.get("language") or "tspl").lower() == "zpl" else "GAPDETECT\r\n"


def enabled(dev: dict) -> bool:
    # По умолчанию выключено (у старых записей поля нет).
    return dev.get("autoCalibrate") is True


def needed(dev: dict) -> bool:
    if not enabled(dev):
        return False
    with _lock:
        st = _state.get(dev.get("id", ""))
    return st is None or st["failed"] or time.time() - st["t"] > IDLE_S


def mark(dev: dict, ok: bool) -> None:
    pid = dev.get("id", "")
    with _lock:
        if ok:
            _state[pid] = {"t": time.time(), "failed": False}
        else:
            st = _state.setdefault(pid, {"t": 0.0, "failed": True})
            st["failed"] = True
