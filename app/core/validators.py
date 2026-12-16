"""Проверка вводимых адресов и имён устройств (весы, принтеры).

Имена уникальны, чтобы устройства различались в списках выбора."""
from __future__ import annotations

import ipaddress

from fastapi import HTTPException


def clean_name(name: str) -> str:
    n = " ".join((name or "").split())
    if not n:
        raise HTTPException(400, detail="Введите название")
    return n


def clean_ip(ip: str) -> str:
    s = (ip or "").strip()
    try:
        addr = ipaddress.IPv4Address(s)
    except ValueError:
        raise HTTPException(400, detail=f"Неверный IP-адрес «{s}». Пример: 192.168.0.10")
    if addr.is_unspecified or addr.is_multicast or str(addr).endswith(".255"):
        raise HTTPException(400, detail=f"Неверный IP-адрес «{s}»")
    return str(addr)


def check_port(port: int) -> int:
    if not isinstance(port, int) or not (1 <= port <= 65535):
        raise HTTPException(400, detail="Порт должен быть числом от 1 до 65535")
    return port


def ensure_unique(items: list, name: str, ip: str, port: int, self_id: str | None, what: str) -> None:
    """Имя — без учёта регистра; адрес ip:port тоже не должен совпадать."""
    key = name.casefold()
    for it in items:
        if self_id and it.get("id") == self_id:
            continue
        if " ".join(str(it.get("name", "")).split()).casefold() == key:
            raise HTTPException(400, detail=f"{what} с названием «{name}» уже есть")
        if str(it.get("ip", "")).strip() == ip and int(it.get("port") or 0) == port:
            raise HTTPException(400, detail=f"{what} с адресом {ip}:{port} уже есть («{it.get('name', '')}»)")
