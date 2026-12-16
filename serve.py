"""Запуск сервера: uvicorn с нужным числом рабочих процессов.

Переменные окружения:
  PORT     — порт (по умолчанию 8000);
  WORKERS  — число рабочих процессов (по умолчанию 2): процессы согласуют
             данные через базу PostgreSQL (app/core/cluster.py).
"""
from __future__ import annotations

import os

import uvicorn


def _workers() -> int:
    try:
        n = int(os.environ.get("WORKERS", "2") or 2)
    except ValueError:
        n = 2
    return max(1, min(n, 16))


def main() -> None:
    workers = _workers()
    os.environ["SGL_WORKERS"] = str(workers)   # видят рабочие процессы (app/core/db.py)
    uvicorn.run("main:app", host=os.environ.get("HOST", "0.0.0.0"),
                port=int(os.environ.get("PORT", "8000")), workers=workers)


if __name__ == "__main__":
    main()
