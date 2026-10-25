"""Encryption for secrets the database has to hold — schema §2.1.

A TOTP secret must be READ back to check a code, so it cannot be hashed the
way a password is. It is encrypted instead, with AES-256-GCM, which also
authenticates: a ciphertext edited in the database fails to decrypt rather
than decrypting to something else.

THE KEY IS DERIVED, NOT USED RAW. ``ENCRYPTION_KEY`` is any long random
string; HKDF turns it into a 32-byte key, a different one for each key
version. Each stored value records the version it was written with, so the
key can be rotated: new writes use the new version, and old rows are
re-encrypted at leisure. Only the current version is configured today.

THE ASSOCIATED DATA BINDS A CIPHERTEXT TO ITS PLACE. A secret copied from one
user's row into another's will not decrypt there, because the context string
(which names the row) no longer matches the one it was sealed with.
"""

from __future__ import annotations

import functools
import os

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

from app.config import get_settings

_NONCE_BYTES = 12


class DecryptionError(Exception):
    """A value that cannot be decrypted with the configured key."""


@functools.lru_cache(maxsize=8)
def _derive(material: str, version: int) -> bytes:
    return HKDF(
        algorithm=hashes.SHA256(),
        length=32,
        salt=None,
        info=f"school-management field encryption v{version}".encode(),
    ).derive(material.encode())


def current_version() -> int:
    return get_settings().encryption_key_version


def _key(version: int) -> bytes:
    settings = get_settings()
    if version != settings.encryption_key_version:
        raise DecryptionError(
            f"This value was encrypted with key version {version}, which is not configured."
        )
    return _derive(settings.encryption_key, version)


def encrypt(plaintext: bytes, *, context: str) -> bytes:
    """Nonce + ciphertext, sealed to ``context``. Uses the current key version."""
    nonce = os.urandom(_NONCE_BYTES)
    return nonce + AESGCM(_key(current_version())).encrypt(nonce, plaintext, context.encode())


def decrypt(blob: bytes, *, context: str, version: int) -> bytes:
    if len(blob) <= _NONCE_BYTES:
        raise DecryptionError("That value is too short to be an encrypted secret.")
    nonce, sealed = blob[:_NONCE_BYTES], blob[_NONCE_BYTES:]
    try:
        return AESGCM(_key(version)).decrypt(nonce, sealed, context.encode())
    except InvalidTag as error:
        raise DecryptionError("That value was altered, or belongs somewhere else.") from error
