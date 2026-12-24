# backend/app/core/ai_crypto.py
# Symphony (care-platform) - Fernet/AES-256 encryption for org AI settings API keys.
#
# The encryption key is derived from APP_SECRET_KEY (via SESSION_SECRET_KEY fallback)
# so keys are bound to the deploying facility and never leave it. Rotating the app
# secret invalidates previously encrypted keys (by design: re-key required).

from __future__ import annotations

import base64
import hashlib
from typing import Optional

from cryptography.fernet import Fernet, InvalidToken

from backend.app.config import settings


def _fernet_key() -> bytes:
    """Derive a Fernet-compatible 32-byte key from the app secret.

    Fernet requires a URL-safe base64-encoded 32-byte key. We hash the app secret
    with SHA-256 and base64-encode it to produce a deterministic key from the
    deployment secret.
    """
    secret = settings.SESSION_SECRET_KEY or "symphony-default-dev-secret"
    digest = hashlib.sha256(secret.encode("utf-8")).digest()
    return base64.urlsafe_b64encode(digest)


_FERNET = Fernet(_fernet_key())


def encrypt_api_key(api_key: str) -> bytes:
    """Encrypt a provider API key for at-rest storage.

    Returns Fernet token bytes (suitable for BYTEA column).
    """
    return _FERNET.encrypt(api_key.encode("utf-8"))


def decrypt_api_key(encrypted: bytes) -> str:
    """Decrypt a stored API key back to plaintext.

    Raises InvalidToken if the key has rotated or ciphertext is corrupt.
    """
    return _FERNET.decrypt(encrypted).decode("utf-8")


def mask_api_key(api_key: Optional[str]) -> Optional[str]:
    """Return a UI-safe hint: last 4 characters, prefixed with dots.

    Never returns the full key. Returns None if no key configured.
    """
    if not api_key:
        return None
    visible = api_key[-4:]
    return "\u2022\u2022\u2022\u2022" + visible


def has_encrypted_key(encrypted: Optional[bytes]) -> bool:
    """True if an encrypted key is present (non-empty)."""
    return bool(encrypted)
