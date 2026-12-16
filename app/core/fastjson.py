"""
Быстрый JSON: orjson, если установлен, иначе стандартный json.

dumps()/loads() — для хранилищ; FastJSONResponse и FastRoute — для ответов
API: FastRoute отдаёт результат обработчика сразу через orjson, минуя
jsonable_encoder (на больших списках он в десятки раз медленнее).
"""
from __future__ import annotations
import functools
import inspect
import json
from typing import Any

from fastapi.encoders import jsonable_encoder
from fastapi.routing import APIRoute
from fastapi.responses import JSONResponse, Response   # те же классы Starlette, через FastAPI

try:
    import orjson as _orjson
except ImportError:  # pragma: no cover — запасной путь без orjson
    _orjson = None

_OPT = _orjson.OPT_NON_STR_KEYS if _orjson else 0


def dumps(obj: Any) -> str:
    """JSON-строка (UTF-8 как есть, без \\uXXXX)."""
    if _orjson:
        try:
            return _orjson.dumps(obj, option=_OPT).decode("utf-8")
        except TypeError:
            pass   # число больше 64 бит, set и т.п. — как раньше, через json
    return json.dumps(obj, ensure_ascii=False)


def loads(s: str | bytes) -> Any:
    if _orjson:
        try:
            return _orjson.loads(s)
        except _orjson.JSONDecodeError:
            pass   # NaN/Infinity из старых записей json понимает, orjson — нет
    return json.loads(s)


class FastJSONResponse(JSONResponse):
    def render(self, content: Any) -> bytes:
        if _orjson:
            try:
                return _orjson.dumps(content, option=_OPT)
            except TypeError:
                content = jsonable_encoder(content)
                try:
                    return _orjson.dumps(content, option=_OPT)
                except TypeError:
                    pass
        else:
            content = jsonable_encoder(content)
        return json.dumps(content, ensure_ascii=False, allow_nan=True, separators=(",", ":")).encode("utf-8")


def _wrap(endpoint):
    """Результат обработчика (dict/list) — сразу в FastJSONResponse."""
    if inspect.iscoroutinefunction(endpoint):
        @functools.wraps(endpoint)
        async def awrapper(*args, **kwargs):
            res = await endpoint(*args, **kwargs)
            return res if isinstance(res, Response) else FastJSONResponse(res)
        return awrapper

    @functools.wraps(endpoint)
    def wrapper(*args, **kwargs):
        res = endpoint(*args, **kwargs)
        return res if isinstance(res, Response) else FastJSONResponse(res)
    return wrapper


def _wrappable(endpoint, kwargs) -> bool:
    """Без response_model, своего status_code и параметра Response —
    иначе FastAPI сам собирает ответ, и обёртка изменила бы поведение."""
    if kwargs.get("response_model") not in (None,) and not _is_default(kwargs.get("response_model")):
        return False
    if kwargs.get("status_code") not in (None, 200):
        return False
    if inspect.isgeneratorfunction(endpoint) or inspect.isasyncgenfunction(endpoint):
        return False
    for p in inspect.signature(endpoint).parameters.values():
        ann = p.annotation
        if inspect.isclass(ann) and issubclass(ann, Response):
            return False
    return True


def _is_default(v) -> bool:
    # fastapi.datastructures.Default(None) — значение «не задано»
    return type(v).__name__ == "DefaultPlaceholder" and getattr(v, "value", None) is None


class FastRoute(APIRoute):
    def __init__(self, path: str, endpoint, **kwargs):
        if _wrappable(endpoint, kwargs):
            endpoint = _wrap(endpoint)
        super().__init__(path, endpoint, **kwargs)
