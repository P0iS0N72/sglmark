"""Менеджер WebSocket-соединений: один сокет на session_id (sid).

При нескольких рабочих процессах сокет браузера открыт в одном из них, а
задача (загрузка в весы, выгрузка) может идти в другом: сообщение для чужого
сокета уходит через базу (app/core/cluster.py, NOTIFY sgl_ws) и доставляется
тем процессом, где сокет открыт."""
from __future__ import annotations

import asyncio

from sqlalchemy.exc import SQLAlchemyError


class WsManager:
    def __init__(self):
        self._c = {}
        self._loop_bound = False

    async def connect(self, sid, ws):
        await ws.accept()
        self._c[sid] = ws
        if not self._loop_bound:
            self._loop_bound = True
            from app.core import cluster
            cluster.set_ws_delivery(cluster.ws_loop_runner(asyncio.get_running_loop()))

    def disconnect(self, sid):
        self._c.pop(sid, None)

    def has(self, sid) -> bool:
        return sid in self._c

    async def send_local(self, sid, msg):
        ws = self._c.get(sid)
        if ws:
            try:
                await ws.send_json(msg)
            except (RuntimeError, ConnectionError, OSError):
                # RuntimeError — сокет уже закрыт (Starlette), прочее — обрыв сети.
                self.disconnect(sid)

    async def send(self, sid, msg):
        if sid in self._c:
            await self.send_local(sid, msg)
            return
        from app.core import cluster, db
        if db.CLUSTER and sid:
            try:
                # Один поток на отправку — сообщения приходят в том же порядке.
                await asyncio.get_running_loop().run_in_executor(cluster.ws_executor(), cluster.publish_ws, sid, msg)
            except (SQLAlchemyError, OSError, RuntimeError, ValueError):
                pass   # сообщение о ходе задачи не должно ронять задачу


ws_mgr = WsManager()
