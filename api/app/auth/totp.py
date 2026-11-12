"""Time-based one-time codes — RFC 6238, as every authenticator app speaks it.

Six digits, a new one every 30 seconds, HMAC-SHA1 over the step count. SHA-1
is what the apps support universally; in an HMAC it is not the weakness it is
as a plain hash.

The apps show a new code every 30 seconds, and most of them cannot be told
otherwise, so the period stays 30 seconds. What is longer is how long a code
is ACCEPTED: for two minutes after the app moves on, for someone slow to
type it, and one step ahead for a phone clock running fast. A step at or
before the last one used is refused, so each code still works once: the
factor stores ``totp_last_used_step``.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import os
import struct
import time
from urllib.parse import quote, urlencode

STEP_SECONDS = 30
DIGITS = 6
#: How long a code is still accepted after the app has moved on.
ACCEPTED_FOR_SECONDS = 120
#: Steps accepted before now, and after it (a phone clock a little fast).
PAST_STEPS = ACCEPTED_FOR_SECONDS // STEP_SECONDS
FUTURE_STEPS = 1


def new_secret() -> str:
    """160 random bits, base32 as the apps expect, without padding."""
    return base64.b32encode(os.urandom(20)).decode().rstrip("=")


def _key(secret: str) -> bytes:
    padded = secret.upper() + "=" * (-len(secret) % 8)
    return base64.b32decode(padded)


def current_step(now: float | None = None) -> int:
    return int((time.time() if now is None else now) // STEP_SECONDS)


def code_at(secret: str, step: int) -> str:
    digest = hmac.new(_key(secret), struct.pack(">Q", step), hashlib.sha1).digest()
    offset = digest[-1] & 0x0F
    number = struct.unpack(">I", digest[offset : offset + 4])[0] & 0x7FFFFFFF
    return str(number % 10**DIGITS).zfill(DIGITS)


def matching_step(
    secret: str, code: str, *, last_used_step: int | None, now: float | None = None
) -> int | None:
    """The step this code belongs to, if it is valid and not yet used; else None."""
    code = code.strip().replace(" ", "")
    if len(code) != DIGITS or not code.isdigit():
        return None
    centre = current_step(now)
    for step in range(centre - PAST_STEPS, centre + FUTURE_STEPS + 1):
        if last_used_step is not None and step <= last_used_step:
            continue
        # Compared in constant time, though six digits are hardly a secret
        # worth timing: the lockout is what stops guessing.
        if hmac.compare_digest(code_at(secret, step), code):
            return step
    return None


def provisioning_uri(secret: str, *, account: str, issuer: str) -> str:
    """The otpauth:// address a QR code carries."""
    label = quote(f"{issuer}:{account}")
    query = urlencode(
        {"secret": secret, "issuer": issuer, "algorithm": "SHA1", "digits": DIGITS, "period": STEP_SECONDS}
    )
    return f"otpauth://totp/{label}?{query}"
