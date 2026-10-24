"""Hashing, and why each kind is different — schema §4.

THREE DIFFERENT JOBS, THREE DIFFERENT ALGORITHMS. Using one everywhere is the
common mistake and it is wrong in both directions: argon2 on a session lookup
adds 50ms to the hottest path in the system, and SHA-256 on a password makes a
stolen database a wordlist away from every account.

  passwords        argon2id   slow on purpose; the attacker has the hash
  short codes      HMAC       peppered, so a stolen DB alone cannot brute
                              force a six-digit OTP's tiny keyspace
  long tokens      SHA-256    already 256 bits of entropy; stretching adds
                              latency and no security

The argon2 parameters match the Node application's exactly, which is what lets
Python verify hashes @node-rs/argon2 wrote and vice versa. Changing them here
would silently lock out every existing account, so they are stated as
constants rather than left to a library default that may shift between
versions.
"""

from __future__ import annotations

import asyncio
import hashlib
import hmac
import secrets

from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerifyMismatchError
from argon2.low_level import Type

from app.config import get_settings

# OWASP's second recommended configuration, and the one the Node application
# used. 19 MiB and two passes.
_ARGON2_MEMORY_KIB = 19_456
_ARGON2_TIME_COST = 2
_ARGON2_PARALLELISM = 1

_hasher = PasswordHasher(
    memory_cost=_ARGON2_MEMORY_KIB,
    time_cost=_ARGON2_TIME_COST,
    parallelism=_ARGON2_PARALLELISM,
    type=Type.ID,
)

# A real argon2id hash of a random value, verified against when no account
# matched. Argon2 is deliberately slow, so returning early without verifying
# would make "no such account" measurably faster than "wrong password" — and
# that difference is enough to enumerate who has an account.
DUMMY_HASH = (
    "$argon2id$v=19$m=19456,t=2,p=1$c21zLWR1bW15LXNhbHQtdg$0HqM1cFq1Zz3Lp8sJ3eG4vQ0m5rWxYk2tN6bH9dC1aE"
)


def hash_password(plaintext: str) -> str:
    return _hasher.hash(plaintext)


def verify_password(stored_hash: str, plaintext: str) -> bool:
    """Constant-ish time by construction; never raises on a wrong password."""
    try:
        _hasher.verify(stored_hash, plaintext)
        return True
    except (VerifyMismatchError, InvalidHashError):
        return False


async def verify_password_async(stored_hash: str, plaintext: str) -> bool:
    """``verify_password`` on a worker thread.

    Argon2 is 50-150 ms of CPU by design. Run on the event loop, every sign-in
    attempt froze every other request for that long, which made a burst of
    sign-ins a cheap way to stall the whole API. The C library releases the
    GIL, so on a thread the hashing runs alongside other requests.
    """
    return await asyncio.to_thread(verify_password, stored_hash, plaintext)


async def hash_password_async(plaintext: str) -> str:
    return await asyncio.to_thread(hash_password, plaintext)


def needs_rehash(stored_hash: str) -> bool:
    """True when a hash was made with weaker parameters than we use now.

    Called after a SUCCESSFUL verification, which is the only moment the
    plaintext is available to re-hash with.
    """
    try:
        return _hasher.check_needs_rehash(stored_hash)
    except InvalidHashError:
        return False


def hash_identifier(identifier: str) -> bytes:
    """For ``login_attempts``, which must not become a phone-number list.

    Peppered, so the table cannot be mined by hashing candidate numbers even
    with the database in hand.
    """
    pepper = get_settings().code_hash_pepper.encode()
    return hmac.new(pepper, identifier.strip().lower().encode(), hashlib.sha256).digest()


def hash_short_code(code: str) -> bytes:
    """Six-digit OTPs and link codes.

    A million possibilities is nothing to a GPU, so the SECRET is what
    protects it, not the work factor. HMAC with a server-side pepper means an
    attacker holding only the database cannot test a single guess.
    """
    pepper = get_settings().code_hash_pepper.encode()
    return hmac.new(pepper, code.strip().encode(), hashlib.sha256).digest()


def hash_long_token(token: str) -> bytes:
    """Refresh tokens and similar.

    Already 256 bits of entropy from a CSPRNG, so there is no keyspace to
    protect: a plain digest is the right tool, and this runs on every token
    refresh.
    """
    return hashlib.sha256(token.encode()).digest()


def generate_token(byte_length: int = 32) -> str:
    """A URL-safe random token. 32 bytes is 256 bits."""
    return secrets.token_urlsafe(byte_length)


def generate_numeric_code(digits: int = 6) -> str:
    """A zero-padded numeric code from a CSPRNG, never ``random``."""
    upper = 10**digits
    return str(secrets.randbelow(upper)).zfill(digits)


def constant_time_equals(left: bytes, right: bytes) -> bool:
    return hmac.compare_digest(left, right)
