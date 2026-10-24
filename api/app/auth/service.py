"""Sign-in, sessions and step-up — 02-api-surface.md §4.1.

The security decisions that are easy to get subtly wrong are all in here, each
with the reason attached, because the reason is what stops the next person
"simplifying" it away.
"""

from __future__ import annotations

import datetime as dt
import re
import uuid
from dataclasses import dataclass

from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth import hashing, tokens
from app.common.problem import ProblemError
from app.models.enums import LoginOutcome, SessionRevokeReason, UserStatus
from app.models.identity import (
    AuthSession,
    LoginAttempt,
    RefreshToken,
    Role,
    User,
    UserRoleAssignment,
)

#: After this many consecutive failures the account is locked for a while.
#: Back-off rather than a permanent lock: a permanent one turns a guessing
#: attempt into a denial of service against the real person.
MAX_FAILED_ATTEMPTS = 5
LOCKOUT = dt.timedelta(minutes=15)

#: How long after a refresh token is used a second use is taken for the same
#: browser racing itself rather than for theft. See ``_refuse_reuse``.
REFRESH_REUSE_GRACE = dt.timedelta(seconds=30)


async def _persist_then_raise(session: AsyncSession, problem: ProblemError) -> None:
    """Commits the audit trail, THEN raises.

    A failed sign-in writes two things that must outlive the failure: the
    ``login_attempts`` row, and the incremented lockout counter. The request
    runs in one transaction and raising rolls it back, so without this commit
    the attempt is never recorded and the account never locks — the back-off
    silently does nothing, and the only symptom is that brute force works.

    Prisma did not have this problem because each call auto-committed. It is
    the one behavioural difference in the port that could have shipped
    unnoticed.
    """
    await session.commit()
    raise problem


@dataclass(frozen=True, slots=True)
class RequestContext:
    ip: str
    user_agent: str


@dataclass(frozen=True, slots=True)
class IssuedSession:
    session_id: uuid.UUID
    access_token: str
    refresh_token: str
    refresh_expires_at: dt.datetime
    expires_in: int


async def _record_attempt(
    session: AsyncSession,
    *,
    identifier: str,
    user_id: uuid.UUID | None,
    context: RequestContext,
    outcome: LoginOutcome,
) -> None:
    session.add(
        LoginAttempt(
            identifier_hash=hashing.hash_identifier(identifier),
            user_id=user_id,
            ip=context.ip,
            user_agent=context.user_agent,
            outcome=outcome,
        )
    )


_GHANA_LOCAL = re.compile(r"0(\d{9})")
_GHANA_INTERNATIONAL = re.compile(r"(?:\+|00)?233(\d{9})")
_E164 = re.compile(r"\+\d{8,15}")


def normalise_phone(identifier: str) -> str | None:
    """A phone number as people type it, in the E.164 form it is stored in.

    "020 000 0002", "0200000002", "233200000002" and "+233200000002" are one
    number; only the last was accepted before. None when it is not phone-shaped.
    """
    compact = re.sub(r"[\s().-]", "", identifier.strip())
    for pattern in (_GHANA_LOCAL, _GHANA_INTERNATIONAL):
        if match := pattern.fullmatch(compact):
            return "+233" + match.group(1)
    return compact if _E164.fullmatch(compact) else None


def canonical_identifier(identifier: str) -> str:
    """The form lockouts are counted against.

    Normalised for phone numbers, so switching between "0200000002" and
    "+233200000002" does not buy a second set of five guesses.
    """
    return normalise_phone(identifier) or identifier.strip()


async def _find_by_identifier(session: AsyncSession, identifier: str) -> User | None:
    """One account, found by phone, email or username.

    A filtered query rather than a key lookup, because all three are unique
    only through PARTIAL indexes scoped to ``deleted_at IS NULL``. The phone
    is compared NORMALISED; email and username exactly as typed, so a
    username that happens to look like a number still works.
    """
    value = identifier.strip()
    phone = normalise_phone(value) or value
    return await session.scalar(
        select(User).where(
            User.deleted_at.is_(None),
            (User.mobile_e164 == phone) | (User.email == value) | (User.username == value),
        )
    )


async def _apply_failed_attempt(session: AsyncSession, user: User) -> None:
    count = user.failed_login_count + 1
    user.failed_login_count = count
    if count >= MAX_FAILED_ATTEMPTS:
        user.locked_until = dt.datetime.now(dt.UTC) + LOCKOUT
        user.failed_login_count = 0


async def _recent_failures(session: AsyncSession, identifier: str) -> int:
    """Failed sign-ins for this IDENTIFIER in the lockout window.

    Counted whether or not an account exists. Locking only real accounts made
    the lock itself an oracle: six wrong passwords, and ACCOUNT_LOCKED meant
    the phone number was registered while BAD_CREDENTIALS meant it was not.
    Now an unknown number locks after the same five failures.

    Only failures SINCE the last successful sign-in count, as with the
    per-account counter: two typos, a sign-in, and three more typos later is
    a person, not an attack. An unknown number never has a success, so this
    takes nothing away from the point above.
    """
    digest = hashing.hash_identifier(identifier)
    since = dt.datetime.now(dt.UTC) - LOCKOUT
    last_success = await session.scalar(
        select(func.max(LoginAttempt.created_at)).where(
            LoginAttempt.identifier_hash == digest,
            LoginAttempt.outcome == LoginOutcome.SUCCESS,
            LoginAttempt.created_at > since,
        )
    )
    if last_success is not None:
        since = last_success
    count = await session.scalar(
        select(func.count())
        .select_from(LoginAttempt)
        .where(
            LoginAttempt.identifier_hash == digest,
            LoginAttempt.outcome == LoginOutcome.BAD_CREDENTIALS,
            LoginAttempt.created_at > since,
        )
    )
    return count or 0


async def login(
    session: AsyncSession, *, identifier: str, password: str, context: RequestContext
) -> IssuedSession:
    user = await _find_by_identifier(session, identifier)
    identifier = canonical_identifier(identifier)

    locked = await _recent_failures(session, identifier) >= MAX_FAILED_ATTEMPTS or (
        user is not None and user.is_locked
    )
    if locked:
        # The same slow check as a real attempt, so a locked account and a
        # locked unknown number take the same time to refuse.
        await hashing.verify_password_async(hashing.DUMMY_HASH, password)
        await _record_attempt(
            session,
            identifier=identifier,
            user_id=user.id if user else None,
            context=context,
            outcome=LoginOutcome.LOCKED,
        )
        await _persist_then_raise(
            session,
            ProblemError("ACCOUNT_LOCKED", "Too many failed sign-in attempts. Please wait a few minutes and try again."),
        )

    if user is None or user.password_hash is None:
        await _record_attempt(
            session,
            identifier=identifier,
            user_id=None,
            context=context,
            outcome=LoginOutcome.BAD_CREDENTIALS,
        )
        # Argon2 is deliberately slow, so returning here without verifying
        # would make "no such account" measurably faster than "wrong
        # password" — and that difference alone enumerates who has an account.
        await hashing.verify_password_async(hashing.DUMMY_HASH, password)
        await _persist_then_raise(
            session,
            ProblemError("BAD_CREDENTIALS", "That phone number or password is not correct."),
        )

    if not await hashing.verify_password_async(user.password_hash, password):
        await _record_attempt(
            session,
            identifier=identifier,
            user_id=user.id,
            context=context,
            outcome=LoginOutcome.BAD_CREDENTIALS,
        )
        await _apply_failed_attempt(session, user)
        await _persist_then_raise(
            session,
            ProblemError("BAD_CREDENTIALS", "That phone number or password is not correct."),
        )

    if user.status in (UserStatus.SUSPENDED, UserStatus.DEACTIVATED):
        await _record_attempt(
            session,
            identifier=identifier,
            user_id=user.id,
            context=context,
            outcome=LoginOutcome.SUSPENDED,
        )
        await _persist_then_raise(
            session,
            ProblemError("PERMISSION_DENIED", "This account is not active. Please contact an administrator."),
        )

    # The password was right, so this is the one moment the plaintext is
    # available to re-hash with if the parameters have since been raised.
    if hashing.needs_rehash(user.password_hash):
        user.password_hash = await hashing.hash_password_async(password)

    user.failed_login_count = 0
    user.locked_until = None
    user.last_login_at = dt.datetime.now(dt.UTC)

    await _record_attempt(
        session,
        identifier=identifier,
        user_id=user.id,
        context=context,
        outcome=LoginOutcome.SUCCESS,
    )

    return await create_session(session, user=user, context=context)


async def create_session(
    session: AsyncSession, *, user: User, context: RequestContext
) -> IssuedSession:
    now = dt.datetime.now(dt.UTC)
    refresh_expires = tokens.refresh_token_expires_at()

    # A LIVE assignment of an ACTIVE role: the same test the request
    # dependency applies, so a fresh token never names an assignment that the
    # very next request would refuse.
    assignment = await session.scalar(
        select(UserRoleAssignment)
        .join(Role, Role.id == UserRoleAssignment.role_id)
        .where(
            UserRoleAssignment.user_id == user.id,
            UserRoleAssignment.revoked_at.is_(None),
            UserRoleAssignment.expires_at.is_(None) | (UserRoleAssignment.expires_at > now),
            Role.is_active.is_(True),
        )
        .order_by(UserRoleAssignment.created_at.asc())
    )

    auth_session = AuthSession(
        user_id=user.id,
        last_seen_at=now,
        expires_at=refresh_expires,
        ip=context.ip,
        user_agent=context.user_agent,
        active_role_assignment_id=assignment.id if assignment else None,
    )
    session.add(auth_session)
    await session.flush()

    refresh_value = hashing.generate_token()
    session.add(
        RefreshToken(
            session_id=auth_session.id,
            token_hash=hashing.hash_long_token(refresh_value),
            expires_at=refresh_expires,
        )
    )

    access = tokens.issue_access_token(
        user_id=user.id,
        session_id=auth_session.id,
        token_version=user.token_version,
        role_assignment_id=assignment.id if assignment else None,
        base_role=str(assignment.role.base_role) if assignment else "",
    )

    return IssuedSession(
        session_id=auth_session.id,
        access_token=access,
        refresh_token=refresh_value,
        refresh_expires_at=refresh_expires,
        expires_in=tokens.access_token_expires_in(),
    )


async def rotate_refresh_token(
    session: AsyncSession, *, presented: str, context: RequestContext
) -> IssuedSession:
    """Rotation, with REUSE TREATED AS THEFT.

    A token that has already been used means the chain was copied. At that
    point the attacker and the real user are indistinguishable, so the whole
    session is revoked rather than just that token — one of them is going to
    be signed out, and it must not be a coin toss.
    """
    digest = hashing.hash_long_token(presented)
    now = dt.datetime.now(dt.UTC)

    stored = await session.scalar(select(RefreshToken).where(RefreshToken.token_hash == digest))
    if stored is None:
        raise ProblemError("NOT_AUTHENTICATED", "Please sign in to continue.")

    if stored.used_at is not None or stored.revoked_at is not None:
        await _refuse_reuse(session, stored, now)

    if stored.expires_at <= now:
        raise ProblemError("NOT_AUTHENTICATED", "Your session has expired. Please sign in again.")

    # CLAIM THE TOKEN ATOMICALLY. Checking ``used_at`` and setting it later let
    # two refreshes sent at the same moment both pass the check and both mint
    # a new token: two live chains from one, and reuse detection never fired.
    # The conditional UPDATE lets exactly one of them win.
    claimed = await session.execute(
        update(RefreshToken)
        .where(
            RefreshToken.id == stored.id,
            RefreshToken.used_at.is_(None),
            RefreshToken.revoked_at.is_(None),
        )
        .values(used_at=now)
        .execution_options(synchronize_session=False)
    )
    if claimed.rowcount == 0:
        await session.refresh(stored)
        await _refuse_reuse(session, stored, now)

    auth_session = await session.scalar(
        select(AuthSession).where(AuthSession.id == stored.session_id)
    )
    if auth_session is None or auth_session.revoked_at is not None:
        raise ProblemError("NOT_AUTHENTICATED", "Your session has ended. Please sign in again.")

    user = await session.scalar(
        select(User).where(User.id == auth_session.user_id, User.deleted_at.is_(None))
    )
    if user is None:
        raise ProblemError("NOT_AUTHENTICATED", "Please sign in to continue.")

    replacement = hashing.generate_token()
    new_token = RefreshToken(
        session_id=auth_session.id,
        token_hash=hashing.hash_long_token(replacement),
        expires_at=auth_session.expires_at,
    )
    session.add(new_token)
    await session.flush()
    stored.replaced_by_id = new_token.id

    auth_session.last_seen_at = now

    access = tokens.issue_access_token(
        user_id=user.id,
        session_id=auth_session.id,
        token_version=user.token_version,
        role_assignment_id=auth_session.active_role_assignment_id,
    )

    return IssuedSession(
        session_id=auth_session.id,
        access_token=access,
        refresh_token=replacement,
        refresh_expires_at=auth_session.expires_at,
        expires_in=tokens.access_token_expires_in(),
    )


async def _refuse_reuse(session: AsyncSession, stored: RefreshToken, now: dt.datetime) -> None:
    """A token presented twice. Theft, unless it is the same browser twice.

    Two tabs of one browser refreshing at the same moment both send the same
    cookie; the first rotates it and the browser keeps the new one. The second
    is refused WITHOUT ending the session, and its next attempt carries the
    new cookie. Outside that short window a second use means the token was
    copied, and the whole session ends: the attacker and the real user cannot
    be told apart, so both are signed out.
    """
    if (
        stored.revoked_at is None
        and stored.used_at is not None
        and now - stored.used_at <= REFRESH_REUSE_GRACE
    ):
        # Its own code, so a client can tell "retry once" from "signed out"
        # without matching on the wording of a sentence.
        raise ProblemError(
            "REFRESH_IN_PROGRESS",
            "Another tab refreshed this session a moment ago. Please try again.",
        )

    await revoke_session(
        session,
        session_id=stored.session_id,
        reason=SessionRevokeReason.REFRESH_REUSE_DETECTED,
    )
    # The revocation MUST outlive this exception. Raising without committing
    # would mean theft was detected and then undone by the rollback — the
    # loudest possible signal, acted on by nobody.
    await _persist_then_raise(
        session,
        ProblemError(
            "NOT_AUTHENTICATED",
            "Your session has ended for security reasons. Please sign in again.",
        ),
    )


async def revoke_session(
    session: AsyncSession, *, session_id: uuid.UUID, reason: SessionRevokeReason
) -> None:
    now = dt.datetime.now(dt.UTC)
    await session.execute(
        update(AuthSession)
        .where(AuthSession.id == session_id, AuthSession.revoked_at.is_(None))
        .values(revoked_at=now, revoke_reason=reason)
    )
    await session.execute(
        update(RefreshToken)
        .where(RefreshToken.session_id == session_id, RefreshToken.revoked_at.is_(None))
        .values(revoked_at=now)
    )


async def revoke_all_for_user(
    session: AsyncSession, *, user_id: uuid.UUID, reason: SessionRevokeReason
) -> int:
    now = dt.datetime.now(dt.UTC)
    rows = await session.scalars(
        select(AuthSession.id).where(
            AuthSession.user_id == user_id, AuthSession.revoked_at.is_(None)
        )
    )
    ids = list(rows.all())
    for session_id in ids:
        await revoke_session(session, session_id=session_id, reason=reason)

    # Bumping the version invalidates every outstanding ACCESS token too,
    # which revoking sessions alone would not do until each one expired.
    await session.execute(
        update(User).where(User.id == user_id).values(token_version=User.token_version + 1)
    )
    _ = now
    return len(ids)


async def step_up(
    session: AsyncSession,
    *,
    user_id: uuid.UUID,
    session_id: uuid.UUID,
    password: str,
    context: RequestContext,
) -> dt.datetime:
    """A fresh challenge before a destructive or retroactive action (§4.1.4).

    PASSWORD ONLY for now. The schema carries ``mfa_factors`` ready for TOTP,
    but no enrolment flow exists and the SMS provider is undecided (D4). A
    TOTP branch here would be unreachable code guarding the most sensitive
    operations in the system — worse than an honest password re-confirmation,
    because it would LOOK like two factors while being none.

    THIS IS A PASSWORD ORACLE IF IT IS NOT RATE LIMITED. A caller with a
    stolen access token already holds the session and skips everything that
    protects the sign-in form, so a failure here counts toward exactly the
    same lockout and is written to ``login_attempts`` with its own outcome.

    It raises THIS SESSION ONLY. Re-confirming in one browser must not raise
    every session the account has open, including one an attacker is holding.
    """
    user = await session.scalar(
        select(User).where(User.id == user_id, User.deleted_at.is_(None))
    )
    if user is None or user.password_hash is None:
        raise ProblemError.permission_denied("confirm your identity")

    identifier = user.mobile_e164 or user.username or user.email or str(user.id)

    if user.is_locked:
        await _record_attempt(
            session,
            identifier=identifier,
            user_id=user.id,
            context=context,
            outcome=LoginOutcome.LOCKED,
        )
        await _persist_then_raise(
            session,
            ProblemError("ACCOUNT_LOCKED", "Too many failed attempts. Please wait a few minutes and try again."),
        )

    if not await hashing.verify_password_async(user.password_hash, password):
        await _record_attempt(
            session,
            identifier=identifier,
            user_id=user.id,
            context=context,
            outcome=LoginOutcome.BAD_CREDENTIALS,
        )
        await _apply_failed_attempt(session, user)
        await _persist_then_raise(
            session, ProblemError("BAD_CREDENTIALS", "That password is not correct.")
        )

    if user.status in (UserStatus.SUSPENDED, UserStatus.DEACTIVATED):
        await _record_attempt(
            session,
            identifier=identifier,
            user_id=user.id,
            context=context,
            outcome=LoginOutcome.SUSPENDED,
        )
        await _persist_then_raise(
            session,
            ProblemError("PERMISSION_DENIED", "This account is not active. Please contact an administrator."),
        )

    verified_at = dt.datetime.now(dt.UTC)
    result = await session.execute(
        update(AuthSession)
        .where(
            AuthSession.id == session_id,
            AuthSession.user_id == user.id,
            AuthSession.revoked_at.is_(None),
        )
        .values(step_up_verified_at=verified_at)
    )
    if result.rowcount == 0:
        raise ProblemError.permission_denied("confirm your identity")

    user.failed_login_count = 0
    await _record_attempt(
        session,
        identifier=identifier,
        user_id=user.id,
        context=context,
        outcome=LoginOutcome.SUCCESS,
    )
    return verified_at
