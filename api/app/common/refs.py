"""Opaque references — 02-api-surface.md §3 "Identifiers", decision E1.

Parents and pupils never see an internal UUID. Every id they are given is a
reference like ``stu_Xq3…``: the API turns it back into the UUID, and the
route then checks the record is theirs exactly as before.

WHAT ONE IS. The UUID's 16 bytes go through AES-256 as a single block — a
keyed permutation, so the result reveals nothing about the UUID, and each
UUID always gives the same reference (links and bookmarks keep working). A
short HMAC tag over the kind and that block follows, so a reference that was
not issued here is refused before anything is looked up, and a pupil's
reference cannot be passed off as a report card's. Each kind has its own key,
so the same UUID gives unrelated references in different places.

Both keys come from OPAQUE_REF_SECRET by HKDF. Changing that secret changes
every reference: old links stop working, nothing else does.

WHAT IT IS NOT. A permission check. Decoding only says the reference is
genuine; whether this caller may see the record is still the route's
question, answered the same way it was for a raw id.
"""

from __future__ import annotations

import base64
import functools
import hashlib
import hmac
import uuid
from typing import Literal

from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

from app.config import get_settings

#: The kinds of record a parent or pupil is handed a reference to.
#: stu pupils, rpc report cards, inv invoices.
Kind = Literal["stu", "rpc", "inv"]
_TAG_BYTES = 6


@functools.lru_cache(maxsize=16)
def _keys(secret: str, kind: str) -> tuple[bytes, bytes]:
    material = HKDF(
        algorithm=hashes.SHA256(), length=64, salt=None, info=f"opaque reference {kind}".encode()
    ).derive(secret.encode())
    return material[:32], material[32:]


def _cipher(kind: str) -> tuple[Cipher, bytes]:
    encryption_key, mac_key = _keys(get_settings().opaque_ref_secret, kind)
    # ECB over exactly one block is AES used as the permutation it is.
    return Cipher(algorithms.AES(encryption_key), modes.ECB()), mac_key


def _tag(mac_key: bytes, kind: str, block: bytes) -> bytes:
    return hmac.new(mac_key, kind.encode() + block, hashlib.sha256).digest()[:_TAG_BYTES]


def encode(kind: Kind, value: uuid.UUID) -> str:
    cipher, mac_key = _cipher(kind)
    encryptor = cipher.encryptor()
    block = encryptor.update(value.bytes) + encryptor.finalize()
    token = base64.urlsafe_b64encode(block + _tag(mac_key, kind, block)).decode().rstrip("=")
    return f"{kind}_{token}"


def decode(kind: Kind, ref: str) -> uuid.UUID | None:
    """The UUID behind a genuine reference of this kind, or None for anything else."""
    prefix = f"{kind}_"
    if not ref.startswith(prefix) or len(ref) > 64:
        return None
    try:
        raw = base64.urlsafe_b64decode(ref[len(prefix) :] + "=" * (-len(ref[len(prefix) :]) % 4))
    except (ValueError, TypeError):
        return None
    if len(raw) != 16 + _TAG_BYTES:
        return None
    block, tag = raw[:16], raw[16:]
    cipher, mac_key = _cipher(kind)
    if not hmac.compare_digest(tag, _tag(mac_key, kind, block)):
        return None
    decryptor = cipher.decryptor()
    return uuid.UUID(bytes=decryptor.update(block) + decryptor.finalize())
