"""Two-factor sign-in — 02-api-surface.md §4.1.2, §4.1.4 and §5.2.

An authenticator app (TOTP) and one-time recovery codes. SMS codes wait on a
provider being chosen (D4); the schema already has room for them.

WHAT EACH PIECE IS FOR, because each one is easy to "simplify" wrongly:

* A code is accepted ONCE. Using it moves ``totp_last_used_step`` forward in
  a conditional UPDATE, so two requests racing with the same code cannot both
  win, and a code read over someone's shoulder is already spent.
* Wrong codes count toward the same lockout as wrong passwords. A password
  alone opens the door to the code prompt, and without the shared counter the
  prompt would be a guessing game with a million-to-one odds per try and no
  limit on tries.
* The sign-in challenge is a short-lived signed token, NOT an access token: it
  is signed with a key derived for that purpose alone, so it can never be
  presented as one.
* A trusted device skips the code at sign-in for up to 30 days (capped by a
  CHECK constraint). It never satisfies a step-up: a sensitive action asks
  for a fresh code whatever the device.
* Changing the factors themselves needs a fresh step-up. Otherwise anyone
  holding a stolen session could swap in their own phone and keep the account.
"""

from __future__ import annotations

import datetime as dt
import hashlib
import hmac
import secrets
import time
import uuid
from dataclasses import dataclass
from typing import Literal

import jwt
from jwt.exceptions import InvalidTokenError
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth import hashing, totp
from app.common import crypto
from app.common.problem import FieldError, ProblemError
from app.config import get_settings
from app.models.enums import MfaFactorType
from app.models.identity import AuthSession, MfaFactor, MfaRecoveryCode, Role, TrustedDevice, User

ISSUER = "School Management System"
RECOVERY_CODE_COUNT = 10
#: No 0/O or 1/I: these get read off paper and typed in.
_RECOVERY_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
CHALLENGE_TTL = dt.timedelta(minutes=5)
TRUST_FOR = dt.timedelta(days=30)
#: How long a role that requires two-factor may be used without it, counted
#: from the first sign-in after the requirement applies.
ENROLMENT_GRACE = dt.timedelta(days=14)
TRUSTED_DEVICE_COOKIE = "sms_trusted"

Method = Literal["TOTP", "RECOVERY_CODE"]


# ── Factors ─────────────────────────────────────────────────────────────────


def _secret_context(user_id: uuid.UUID) -> str:
    return f"mfa_factors.totp_secret_enc:{user_id}"


def _secret(factor: MfaFactor) -> str:
    assert factor.totp_secret_enc is not None and factor.totp_key_version is not None
    return crypto.decrypt(
        factor.totp_secret_enc,
        context=_secret_context(factor.user_id),
        version=factor.totp_key_version,
    ).decode()


async def live_factors(session: AsyncSession, user_id: uuid.UUID) -> list[MfaFactor]:
    """Confirmed factors that have not been removed."""
    rows = await session.scalars(
        select(MfaFactor)
        .where(
            MfaFactor.user_id == user_id,
            MfaFactor.verified_at.is_not(None),
            MfaFactor.disabled_at.is_(None),
        )
        .order_by(MfaFactor.created_at)
    )
    return list(rows.all())


async def start_totp(session: AsyncSession, user: User) -> str:
    """A new secret for an authenticator app, waiting for its first code.

    Starting again replaces an unconfirmed secret: a QR code scanned into the
    wrong phone, or never scanned, is simply abandoned.
    """
    current = await session.scalar(
        select(MfaFactor).where(
            MfaFactor.user_id == user.id,
            MfaFactor.type == MfaFactorType.TOTP,
            MfaFactor.disabled_at.is_(None),
        )
    )
    if current is not None and current.verified_at is not None:
        raise ProblemError(
            "STATE_INVALID",
            "An authenticator app is already set up. Remove it first to set up a different one.",
        )

    secret = totp.new_secret()
    sealed = crypto.encrypt(secret.encode(), context=_secret_context(user.id))
    if current is None:
        session.add(
            MfaFactor(
                user_id=user.id,
                type=MfaFactorType.TOTP,
                label="Authenticator app",
                totp_secret_enc=sealed,
                totp_key_version=crypto.current_version(),
            )
        )
    else:
        current.totp_secret_enc = sealed
        current.totp_key_version = crypto.current_version()
        current.totp_last_used_step = None
    await session.flush()
    return secret


def provisioning_uri(user: User, secret: str) -> str:
    account = user.mobile_e164 or user.email or user.username or f"{user.first_name} {user.last_name}"
    return totp.provisioning_uri(secret, account=account, issuer=ISSUER)


async def confirm_totp(
    session: AsyncSession, user: User, auth_session: AuthSession, code: str
) -> list[str]:
    """The first code proves the app holds the secret. Returns recovery codes, once."""
    factor = await session.scalar(
        select(MfaFactor).where(
            MfaFactor.user_id == user.id,
            MfaFactor.type == MfaFactorType.TOTP,
            MfaFactor.disabled_at.is_(None),
            MfaFactor.verified_at.is_(None),
        )
    )
    if factor is None:
        raise ProblemError("STATE_INVALID", "Start setting up an authenticator app first.")

    step = totp.matching_step(_secret(factor), code, last_used_step=factor.totp_last_used_step)
    if step is None:
        raise ProblemError.validation(
            [
                FieldError(
                    "code",
                    "That code is not right. Check the app is showing this school, and enter "
                    "the newest code.",
                )
            ]
        )

    now = dt.datetime.now(dt.UTC)
    factor.verified_at = now
    factor.last_used_at = now
    factor.totp_last_used_step = step
    user.mfa_enabled = True
    # The code was just proven, so this session has passed both checks.
    auth_session.mfa_verified_at = now
    auth_session.step_up_verified_at = now
    return await new_recovery_codes(session, user.id)


async def remove_factor(
    session: AsyncSession, user: User, role: Role, factor_id: uuid.UUID
) -> None:
    factor = await session.scalar(
        select(MfaFactor).where(
            MfaFactor.id == factor_id,
            MfaFactor.user_id == user.id,
            MfaFactor.disabled_at.is_(None),
        )
    )
    if factor is None:
        raise ProblemError.not_found("That sign-in method")

    others = [f for f in await live_factors(session, user.id) if f.id != factor.id]
    if role.requires_mfa and factor.verified_at is not None and not others:
        raise ProblemError(
            "STATE_INVALID",
            "Your role needs two-factor sign-in, so your only method cannot be removed. "
            "Set up another first, or ask an administrator if you have lost your phone.",
        )

    factor.disabled_at = dt.datetime.now(dt.UTC)
    if not others:
        user.mfa_enabled = False
        await _invalidate_recovery_codes(session, user.id)


# ── Recovery codes ──────────────────────────────────────────────────────────


def _normalise_recovery(code: str) -> str:
    return code.upper().replace("-", "").replace(" ", "")


def _new_recovery_code() -> str:
    raw = "".join(secrets.choice(_RECOVERY_ALPHABET) for _ in range(8))
    return f"{raw[:4]}-{raw[4:]}"


async def _invalidate_recovery_codes(session: AsyncSession, user_id: uuid.UUID) -> None:
    await session.execute(
        update(MfaRecoveryCode)
        .where(
            MfaRecoveryCode.user_id == user_id,
            MfaRecoveryCode.used_at.is_(None),
            MfaRecoveryCode.invalidated_at.is_(None),
        )
        .values(invalidated_at=dt.datetime.now(dt.UTC))
    )


async def new_recovery_codes(session: AsyncSession, user_id: uuid.UUID) -> list[str]:
    """A fresh batch, shown once. The previous batch stops working."""
    await _invalidate_recovery_codes(session, user_id)
    batch = uuid.uuid4()
    codes = [_new_recovery_code() for _ in range(RECOVERY_CODE_COUNT)]
    for code in codes:
        session.add(
            MfaRecoveryCode(
                user_id=user_id,
                batch_id=batch,
                code_hash=hashing.hash_short_code(_normalise_recovery(code)),
            )
        )
    await session.flush()
    return codes


async def recovery_codes_left(session: AsyncSession, user_id: uuid.UUID) -> int:
    count = await session.scalar(
        select(func.count())
        .select_from(MfaRecoveryCode)
        .where(
            MfaRecoveryCode.user_id == user_id,
            MfaRecoveryCode.used_at.is_(None),
            MfaRecoveryCode.invalidated_at.is_(None),
        )
    )
    return count or 0


# ── Checking a code ─────────────────────────────────────────────────────────


async def verify(session: AsyncSession, user_id: uuid.UUID, method: Method, code: str) -> bool:
    """True if the code is right AND this request is the one that spends it."""
    now = dt.datetime.now(dt.UTC)

    if method == "TOTP":
        factor = next(
            (f for f in await live_factors(session, user_id) if f.type == MfaFactorType.TOTP), None
        )
        if factor is None:
            return False
        step = totp.matching_step(_secret(factor), code, last_used_step=factor.totp_last_used_step)
        if step is None:
            return False
        claimed = await session.execute(
            update(MfaFactor)
            .where(
                MfaFactor.id == factor.id,
                MfaFactor.totp_last_used_step.is_(None) | (MfaFactor.totp_last_used_step < step),
            )
            .values(totp_last_used_step=step, last_used_at=now)
            .execution_options(synchronize_session=False)
        )
        return claimed.rowcount == 1

    digest = hashing.hash_short_code(_normalise_recovery(code))
    claimed = await session.execute(
        update(MfaRecoveryCode)
        .where(
            MfaRecoveryCode.user_id == user_id,
            MfaRecoveryCode.code_hash == digest,
            MfaRecoveryCode.used_at.is_(None),
            MfaRecoveryCode.invalidated_at.is_(None),
        )
        .values(used_at=now)
        .execution_options(synchronize_session=False)
    )
    return claimed.rowcount == 1


# ── The sign-in challenge ───────────────────────────────────────────────────


def _challenge_key() -> bytes:
    """Derived for this one purpose, so a challenge can never pass as an access token."""
    return hmac.new(get_settings().jwt_access_secret.encode(), b"mfa-challenge", hashlib.sha256).digest()


@dataclass(frozen=True, slots=True)
class Challenge:
    user_id: uuid.UUID
    token_version: int
    jti: str


#: Challenges already used to sign in, until they would have expired anyway.
#: In memory, like the rate limits: one API process today. Across processes
#: the code itself is still single-use, which is the guarantee that matters.
_spent: dict[str, float] = {}


def issue_challenge(user: User) -> str:
    now = dt.datetime.now(dt.UTC)
    payload = {
        "purpose": "mfa-login",
        "sub": str(user.id),
        "tv": user.token_version,
        "jti": secrets.token_urlsafe(16),
        "iat": int(now.timestamp()),
        "exp": int((now + CHALLENGE_TTL).timestamp()),
    }
    return jwt.encode(payload, _challenge_key(), algorithm="HS256")


def read_challenge(token: str) -> Challenge:
    expired = ProblemError(
        "NOT_AUTHENTICATED", "That sign-in took too long. Please enter your password again."
    )
    try:
        payload = jwt.decode(
            token,
            _challenge_key(),
            algorithms=["HS256"],
            options={"require": ["exp", "iat", "sub", "jti", "purpose"]},
        )
        if payload["purpose"] != "mfa-login" or payload["jti"] in _spent:
            raise expired
        return Challenge(uuid.UUID(payload["sub"]), int(payload["tv"]), str(payload["jti"]))
    except (InvalidTokenError, KeyError, ValueError, TypeError, RecursionError) as error:
        raise expired from error


def spend_challenge(challenge: Challenge) -> None:
    now = time.time()
    for jti, until in list(_spent.items()):
        if until < now:
            del _spent[jti]
    _spent[challenge.jti] = now + CHALLENGE_TTL.total_seconds()


# ── Trusted devices ─────────────────────────────────────────────────────────


def device_label(user_agent: str) -> str:
    """"Chrome on Windows", near enough, for a person to recognise their device."""
    ua = user_agent.lower()
    browser = next(
        (name for key, name in (("edg/", "Edge"), ("opr/", "Opera"), ("firefox", "Firefox"),
                                ("chrome", "Chrome"), ("safari", "Safari")) if key in ua),
        "A browser",
    )
    system = next(
        (name for key, name in (("android", "Android"), ("iphone", "iPhone"), ("ipad", "iPad"),
                                ("windows", "Windows"), ("mac os", "Mac"), ("linux", "Linux")) if key in ua),
        "an unknown device",
    )
    return f"{browser} on {system}"


async def trust_device(
    session: AsyncSession, user_id: uuid.UUID, *, ip: str, user_agent: str
) -> tuple[TrustedDevice, str]:
    token = hashing.generate_token()
    now = dt.datetime.now(dt.UTC)
    device = TrustedDevice(
        user_id=user_id,
        token_hash=hashing.hash_long_token(token),
        label=device_label(user_agent),
        user_agent=user_agent[:500],
        first_ip=ip,
        # Set here, not left to the database clock: the CHECK compares the two,
        # and the database's "now" is when the transaction began.
        created_at=now,
        expires_at=now + TRUST_FOR,
    )
    session.add(device)
    await session.flush()
    return device, token


async def trusted_device(
    session: AsyncSession, user_id: uuid.UUID, token: str | None, *, ip: str
) -> TrustedDevice | None:
    if not token:
        return None
    now = dt.datetime.now(dt.UTC)
    device = await session.scalar(
        select(TrustedDevice).where(
            TrustedDevice.token_hash == hashing.hash_long_token(token),
            TrustedDevice.user_id == user_id,
            TrustedDevice.revoked_at.is_(None),
            TrustedDevice.expires_at > now,
        )
    )
    if device is not None:
        device.last_used_at = now
        device.last_ip = ip
    return device


async def list_trusted_devices(session: AsyncSession, user_id: uuid.UUID) -> list[TrustedDevice]:
    rows = await session.scalars(
        select(TrustedDevice)
        .where(
            TrustedDevice.user_id == user_id,
            TrustedDevice.revoked_at.is_(None),
            TrustedDevice.expires_at > dt.datetime.now(dt.UTC),
        )
        .order_by(TrustedDevice.created_at.desc())
    )
    return list(rows.all())


async def forget_devices(
    session: AsyncSession, user_id: uuid.UUID, device_id: uuid.UUID | None = None
) -> int:
    stmt = update(TrustedDevice).where(
        TrustedDevice.user_id == user_id, TrustedDevice.revoked_at.is_(None)
    )
    if device_id is not None:
        stmt = stmt.where(TrustedDevice.id == device_id)
    result = await session.execute(stmt.values(revoked_at=dt.datetime.now(dt.UTC)))
    return result.rowcount


# ── The policy ──────────────────────────────────────────────────────────────


def start_grace(user: User, role: Role | None) -> None:
    """The clock starts at the first sign-in in a role that needs two-factor."""
    if role is not None and role.requires_mfa and not user.mfa_enabled and user.mfa_grace_until is None:
        user.mfa_grace_until = dt.datetime.now(dt.UTC) + ENROLMENT_GRACE


def enrolment_overdue(user: User, role: Role) -> bool:
    return (
        role.requires_mfa
        and not user.mfa_enabled
        and user.mfa_grace_until is not None
        and user.mfa_grace_until <= dt.datetime.now(dt.UTC)
    )
