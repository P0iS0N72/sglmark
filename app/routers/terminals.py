"""Весовые терминалы «Тензо-М» серии ТВ по сети (app/services/tenso_m.py).

Терминал: {id, name, ip, port, addr, gross, baud, templateId, printerId, tares, minGrams}.
  * addr — сетевой адрес терминала в протоколе (как в его настройках RS-232/RS-485);
  * gross — читать брутто, а не нетто (в окне терминала не выбирается, всегда нетто);
  * tares — тары [{name, grams}]: на экране взвешивания выбранная тара вычитается из веса;
  * minGrams — минимальный вес для печати, г (легче — «на весах пусто»);
Оператору терминалы выдаются в «Пользователях» (users.terminals), как весы и принтеры.
  * port 950…965 — MOXA NPort в режиме «Real COM» (сервер опрашивает терминал сам,
    как ещё один хост рядом с драйвером на ПК); baud — скорость, с которой сервер
    открывает порт (как у терминала);
  * templateId / printerId — шаблон этикетки и принтер для печати с этого терминала
    (экран «Взвешивание и печать» берёт их по умолчанию; пусто — выбрать на экране).
Вес читает экран «Взвешивание и печать» (static/js/weigh.js): живое табло и
вес для этикетки (fresh — без кэша).
"""
from __future__ import annotations

import asyncio
import uuid

from fastapi import APIRouter, HTTPException, WebSocket, WebSocketDisconnect
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel, Field

from app.core.authz import require_role
from app.core.config import TERMINALS_F
from app.core.db import save as _db_save
from app.core.fastjson import FastRoute
from app.core.oplog import log_op
from app.core.validators import check_port, clean_ip, clean_name, ensure_unique
from app.services import tenso_m
from app.stores import state

router = APIRouter(route_class=FastRoute, prefix="/api/terminals", tags=["terminals"])


class TareIn(BaseModel):
    name: str
    grams: int = 0


class TerminalIn(BaseModel):
    name: str
    ip: str
    port: int = 4001
    addr: int = 1
    gross: bool = False
    templateId: str = ""
    baud: int = 9600
    minGrams: int = 50
    tares: list[TareIn] = Field(default_factory=list)
    printerId: str = ""


def _check_tares(items: list[TareIn]) -> list[dict]:
    """Тары терминала: [{name, grams}] — вычитаются из веса на экране взвешивания."""
    out = []
    for x in items or []:
        name = " ".join((x.name or "").split())[:40]
        if not name:
            raise HTTPException(400, detail="У тары должно быть название")
        if not 0 < int(x.grams) < 1_000_000:
            raise HTTPException(400, detail=f"Вес тары «{name}» — от 0,001 до 999,999 кг")
        out.append({"name": name, "grams": int(x.grams)})
    if len(out) > 30:
        raise HTTPException(400, detail="Не больше 30 тар на терминал")
    return out


def _check_min(g: int) -> int:
    """Минимальный вес для печати, г: легче — «на весах пусто» (и для автопечати)."""
    if not 1 <= int(g) <= 999_999:
        raise HTTPException(400, detail="Минимальный вес для печати — от 0,001 до 999,999 кг")
    return int(g)


def _check_baud(b: int) -> int:
    if b not in tenso_m.BAUDS:
        raise HTTPException(400, detail="Скорость порта — одна из: " + ", ".join(map(str, tenso_m.BAUDS)))
    return b


def _check_addr(a: int) -> int:
    if not isinstance(a, int) or not (1 <= a <= 0x9F):
        raise HTTPException(400, detail="Сетевой адрес терминала — число от 1 до 159")
    return a


def _check_print(t: TerminalIn) -> tuple[str, str]:
    """Шаблон и принтер для этикеток с этого терминала (пусто — выбрать на экране)."""
    tpl, prn = (t.templateId or "").strip(), (t.printerId or "").strip()
    if tpl and not any(x.get("id") == tpl for x in state.labels_db):
        raise HTTPException(400, detail="Шаблон этикетки не найден")
    if prn and not any(x.get("id") == prn for x in state.printers_db):
        raise HTTPException(400, detail="Принтер не найден")
    return tpl, prn


def _find(tid: str) -> dict:
    t = next((x for x in state.terminals_db if x.get("id") == tid), None)
    if not t:
        raise HTTPException(404, detail="Терминал не найден")
    return t


@router.get("")
def get_terminals(user_id: str = ""):
    """Все терминалы; с user_id оператора — только выданные ему (users.terminals)."""
    if user_id:
        u = next((x for x in state.users_db if str(x.get("id")) == str(user_id)), None)
        if u and u.get("role") == "operator":
            allowed = set(u.get("terminals") or [])
            return [t for t in state.terminals_db if t.get("id") in allowed]
    return state.terminals_db


@router.post("")
def add_terminal(t: TerminalIn, actor: str = ""):
    require_role(actor, "admin")
    t.name, t.ip, t.port = clean_name(t.name), clean_ip(t.ip), check_port(t.port)
    ensure_unique(state.terminals_db, t.name, t.ip, t.port, None, "Терминал")
    tpl, prn = _check_print(t)
    dev = {"id": str(uuid.uuid4()), "name": t.name, "ip": t.ip, "port": t.port,
           "addr": _check_addr(t.addr), "gross": bool(t.gross), "templateId": tpl, "printerId": prn,
           "baud": _check_baud(t.baud), "tares": _check_tares(t.tares), "minGrams": _check_min(t.minGrams)}
    state.terminals_db.append(dev)
    _db_save(TERMINALS_F, state.terminals_db)
    log_op(actor, "Добавлен весовой терминал", f"{t.name} ({t.ip}:{t.port}, адрес {t.addr})")
    return dev


@router.put("/{tid}")
def upd_terminal(tid: str, t: TerminalIn, actor: str = ""):
    require_role(actor, "admin")
    t.name, t.ip, t.port = clean_name(t.name), clean_ip(t.ip), check_port(t.port)
    ensure_unique(state.terminals_db, t.name, t.ip, t.port, tid, "Терминал")
    dev = _find(tid)
    tenso_m.forget(dev.get("ip", ""), int(dev.get("port") or 0))
    tpl, prn = _check_print(t)
    dev.update(name=t.name, ip=t.ip, port=t.port, addr=_check_addr(t.addr), gross=bool(t.gross),
               templateId=tpl, printerId=prn, baud=_check_baud(t.baud), tares=_check_tares(t.tares),
               minGrams=_check_min(t.minGrams))
    _db_save(TERMINALS_F, state.terminals_db)
    log_op(actor, "Изменён весовой терминал", f"{t.name} ({t.ip}:{t.port}, адрес {t.addr})")
    return dev


@router.delete("/{tid}")
def del_terminal(tid: str, actor: str = ""):
    require_role(actor, "admin")
    removed = next((d for d in state.terminals_db if d.get("id") == tid), None)
    state.terminals_db[:] = [d for d in state.terminals_db if d.get("id") != tid]
    _db_save(TERMINALS_F, state.terminals_db)
    if removed:
        tenso_m.forget(removed.get("ip", ""), int(removed.get("port") or 0))
        log_op(actor, "Удалён весовой терминал", removed.get("name", tid))
    return {"ok": True}


@router.get("/{tid}/weight")
def terminal_weight(tid: str, fresh: bool = False):
    """Вес на терминале: {ok, kg, grams, stable, overload, negative} или {ok:False, error}."""
    t = _find(tid)
    return tenso_m.read_weight(t["ip"], t["port"], int(t.get("addr") or 1), bool(t.get("gross")), fresh,
                               int(t.get("baud") or 9600))


@router.websocket("/{tid}/ws")
async def terminal_weight_ws(ws: WebSocket, tid: str):
    """Потоковая передача веса терминала через WebSocket (вместо частого HTTP-поллинга)."""
    await ws.accept()
    try:
        while True:
            t = next((x for x in state.terminals_db if x.get("id") == tid), None)
            if not t:
                await ws.send_json({"ok": False, "error": "Терминал не найден"})
                await ws.close(code=4404)
                return
            r = await run_in_threadpool(
                tenso_m.read_weight,
                t["ip"],
                t["port"],
                int(t.get("addr") or 1),
                bool(t.get("gross")),
                False,
                int(t.get("baud") or 9600),
            )
            await ws.send_json(r)
            await asyncio.sleep(0.3 if r.get("ok") else 1.5)
    except (WebSocketDisconnect, RuntimeError):
        return


@router.post("/test")
def test_terminal(t: TerminalIn, actor: str = ""):
    """Проверка связи по параметрам из окна (до сохранения): один свежий запрос веса."""
    require_role(actor, "admin")
    tenso_m.forget(clean_ip(t.ip), check_port(t.port))  # без паузы после прошлой неудачи
    return tenso_m.read_weight(clean_ip(t.ip), check_port(t.port), _check_addr(t.addr), bool(t.gross), True,
                               _check_baud(t.baud))


@router.post("/detect-baud")
def detect_terminal_baud(t: TerminalIn, actor: str = ""):
    """Подбор скорости порта (Real COM): {ok, baud, kg…} или {ok:False, error}."""
    require_role(actor, "admin")
    return tenso_m.detect_baud(clean_ip(t.ip), check_port(t.port), _check_addr(t.addr), bool(t.gross))
