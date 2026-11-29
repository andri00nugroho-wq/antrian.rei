import base64
import hashlib

from cryptography.fernet import Fernet, InvalidToken

from ..config import get_settings

_PREFIX = "fernet:"


def _fernet() -> Fernet:
    secret = get_settings().jwt_secret
    key = base64.urlsafe_b64encode(hashlib.sha256(f"antrian-secrets:{secret}".encode()).digest())
    return Fernet(key)


def encrypt_secret(value: str | None) -> str | None:
    if not value:
        return value
    return _PREFIX + _fernet().encrypt(value.encode()).decode()


def decrypt_secret(value: str | None) -> str | None:
    if not value or not value.startswith(_PREFIX):
        return value
    try:
        return _fernet().decrypt(value[len(_PREFIX):].encode()).decode()
    except InvalidToken:
        raise RuntimeError("Rahasia cabang tidak dapat didekripsi; periksa SECRET_KEY") from None
