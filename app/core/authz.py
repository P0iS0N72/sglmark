"""
Проверка роли для опасных, необратимых эндпоинтов (напр. /api/db/restore-sql).

Серверных сессий нет: логин (`actor`) присылает фронтенд, поэтому это не
замена аутентификации, если сервис доступен вне доверенной сети.
"""
from __future__ import annotations
from fastapi import HTTPException

from app.stores import state


def require_role(actor: str, *allowed_roles: str) -> None:
    user = next((u for u in state.users_db if u["login"] == actor), None)
    if not user or user.get("role") not in allowed_roles:
        raise HTTPException(status_code=403, detail=f"Требуется роль: {'/'.join(allowed_roles)}")
