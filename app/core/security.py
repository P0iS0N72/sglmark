"""
Хэширование паролей и шифрование секретов (токенов СУЗ) при хранении в БД.

Пароли — bcrypt с солью; несолёные sha256-хэши только проверяются и при
успешном входе переписываются на bcrypt (users.py).
"""
from __future__ import annotations
import hashlib
import os

import bcrypt
from cryptography.fernet import Fernet, InvalidToken

from app.core.config import DATA_DIR


def sha256(s: str) -> str:
    """Оставлено только для сверки со старыми (до-bcrypt) хэшами."""
    # noinspection PyTypeChecker
    return hashlib.sha256(s.encode()).hexdigest()


def hash_password(password: str) -> str:
    """Новый формат хранения паролей — bcrypt с солью."""
    # noinspection PyTypeChecker
    return bcrypt.hashpw(password.encode(), bcrypt.gensalt()).decode()


def _is_bcrypt_hash(value: str) -> bool:
    return isinstance(value, str) and value.startswith(("$2a$", "$2b$", "$2y$"))


def verify_password(password: str, stored_hash: str) -> bool:
    """Проверяет пароль против хэша bcrypt или легаси sha256."""
    if not stored_hash:
        return False
    if _is_bcrypt_hash(stored_hash):
        try:
            # noinspection PyTypeChecker
            return bcrypt.checkpw(password.encode(), stored_hash.encode())
        except ValueError:
            return False
    return stored_hash == sha256(password)


# ── Шифрование токенов СУЗ/True API при хранении в БД ──
# Ключ — файл рядом с БД, создаётся при первом запуске. В памяти токены
# открытые, шифруются только при записи в kv_store.
_KEY_PATH = os.path.join(DATA_DIR, ".secret_key")
_ENC_PREFIX = "enc:"


def _get_fernet() -> Fernet:
    if os.path.exists(_KEY_PATH):
        with open(_KEY_PATH, "rb") as f:
            key = f.read()
    else:
        key = Fernet.generate_key()
        with open(_KEY_PATH, "wb") as f:
            # noinspection PyTypeChecker
            f.write(key)
        try:
            os.chmod(_KEY_PATH, 0o600)
        except OSError:
            pass  # некритично (например, ФС без поддержки chmod)
    # noinspection PyTypeChecker
    return Fernet(key)


def encrypt_secret(value: str) -> str:
    if not value:
        return value
    # noinspection PyTypeChecker
    return _ENC_PREFIX + _get_fernet().encrypt(value.encode()).decode()


def decrypt_secret(value: str) -> str:
    """Расшифровывает значение encrypt_secret().

    Значение без префикса enc: возвращается как есть; при ошибке — ""."""
    if not value or not value.startswith(_ENC_PREFIX):
        return value
    try:
        # noinspection PyTypeChecker
        return _get_fernet().decrypt(value[len(_ENC_PREFIX):].encode()).decode()
    except (InvalidToken, ValueError, TypeError):
        # Испорченные данные, сменённый ключ или неверный тип.
        return ""
