from __future__ import annotations
import uuid

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel

from app.core.fastjson import FastRoute
from app.core.config import CONFIG_FILE, FILE_TYPES
from app.core.db import save as _db_save
from app.core.authz import require_role
from app.core.oplog import log_op
from app.core.validators import clean_name, clean_ip, check_port, ensure_unique
from app.services.scale_protocol import open_session
from app.stores import state

router = APIRouter(route_class=FastRoute, tags=["devices"])


class DeviceIn(BaseModel):
    name: str
    ip: str
    port: int = 5001


@router.get("/api/devices")
def get_devices(request: Request):
    # Админ видит все; оператору — только из allowed (id через запятую).
    allowed = request.query_params.get("allowed", "")
    if allowed:
        ids = set(allowed.split(","))
        return [d for d in state.devices_db if d["id"] in ids]
    return state.devices_db


@router.post("/api/devices")
def add_device(d: DeviceIn, actor: str = ""):
    require_role(actor, "admin")
    d.name, d.ip, d.port = clean_name(d.name), clean_ip(d.ip), check_port(d.port)
    ensure_unique(state.devices_db, d.name, d.ip, d.port, None, "Весы")
    dev = {"id": str(uuid.uuid4()), "name": d.name, "ip": d.ip, "port": d.port}
    state.devices_db.append(dev)
    _db_save(CONFIG_FILE, state.devices_db)
    log_op(actor, "Добавлено устройство", f"{d.name} ({d.ip}:{d.port})")
    return dev


@router.put("/api/devices/{did}")
def upd_device(did: str, d: DeviceIn, actor: str = ""):
    require_role(actor, "admin")
    d.name, d.ip, d.port = clean_name(d.name), clean_ip(d.ip), check_port(d.port)
    ensure_unique(state.devices_db, d.name, d.ip, d.port, did, "Весы")
    for dev in state.devices_db:
        if dev["id"] == did:
            dev.update(name=d.name, ip=d.ip, port=d.port)
            _db_save(CONFIG_FILE, state.devices_db)
            log_op(actor, "Изменено устройство", f"{d.name} ({d.ip}:{d.port})")
            return dev
    raise HTTPException(404)


@router.delete("/api/devices/{did}")
def del_device(did: str, actor: str = ""):
    require_role(actor, "admin")
    removed = next((d for d in state.devices_db if d["id"] == did), None)
    state.devices_db[:] = [d for d in state.devices_db if d["id"] != did]
    _db_save(CONFIG_FILE, state.devices_db)
    if removed:
        log_op(actor, "Удалено устройство", removed.get("name", did))
    return {"ok": True}


@router.get("/api/devices/{did}/connect")
def test_conn(did: str):
    dev = next((d for d in state.devices_db if d["id"] == did), None)
    if not dev:
        raise HTTPException(404)
    s = open_session(dev["ip"], dev["port"])
    if s:
        s.close()
        return {"ok": True}
    return JSONResponse({"ok": False, "error": "Нет соединения"})


@router.get("/api/devices/{did}/ping")
def ping_device(did: str):
    """Быстрая проверка «весы в сети» для плиток: TCP-подключение с таймаутом 2 с,
    без протокола (/connect может идти до 30 с)."""
    import socket
    dev = next((d for d in state.devices_db if d["id"] == did), None)
    if not dev:
        raise HTTPException(404)
    if state.get_device_lock(did).locked():
        return {"ok": True, "busy": True}
    try:
        with socket.create_connection((dev["ip"], int(dev["port"])), timeout=2.0):
            return {"ok": True, "busy": False}
    except OSError:
        return {"ok": False, "busy": False}


@router.get("/api/devices/{did}/status")
def device_status(did: str):
    """Проверка занятости устройства другим пользователем"""
    lock = state.get_device_lock(did)
    busy = lock.locked()
    return {"busy": busy}


@router.get("/api/file_types")
def get_ft():
    return [{"id": k, "label": v.label} for k, v in FILE_TYPES.items()]
