from __future__ import annotations
from fastapi import APIRouter, WebSocket, WebSocketDisconnect

from app.services.ws_manager import ws_mgr

router = APIRouter()


@router.websocket("/ws/{sid}")
async def ws_endpoint(ws: WebSocket, sid: str):
    await ws_mgr.connect(sid, ws)
    try:
        while True:
            await ws.receive_text()
    except WebSocketDisconnect:
        ws_mgr.disconnect(sid)
