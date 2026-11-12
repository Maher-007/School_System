"""Access and refresh tokens — 02-api-surface.md §4.1.

TWO TOKENS WITH DIFFERENT JOBS AND DIFFERENT LIFETIMES.

The access token is a signed JWT, short-lived and never stored: it is checked
by verifying a signature, so an authenticated request costs no database read
for the token itself. The refresh token is opaque and long-lived, and is
stored HASHED so a leaked database cannot mint sessions.

The claims and the secrets match the Node application exactly, so a token
issued by either stack verifies in the other. That is what makes a gradual
cutover possible rather than a flag-day switch.
"""

from __future__ import annotations

import datetime as dt
import uuid
from dataclasses import dataclass

import jwt
from jwt.exceptions import InvalidTokenError

from app.common.problem import ProblemError
from app.config import get_settings

_ALGORITHM = "HS256"


@dataclass(frozen=True, slots=True)
class AccessTokenClaims:
    user_id: uuid.UUID
    session_id: uuid.UUID
    #: Bumping ``users.token_version`` invalidates every outstanding token at
    #: once, without having to find and revoke each one.
    token_version: int
    role_assignment_id: uuid.UUID | None


def issue_access_token(
    *,
    user_id: uuid.UUID,
    session_id: uuid.UUID,
    token_version: int,
    role_assignment_id: uuid.UUID | None,
    base_role: str = "",
) -> str:
    settings = get_settings()
    now = dt.datetime.now(dt.UTC)

    # THE CLAIM NAMES MATCH THE NODE APPLICATION EXACTLY. Abbreviating them
    # saved a few bytes and broke interoperability: a token from one stack was
    # simply unreadable by the other, which defeats running them side by side
    # during the changeover. Verified by presenting each stack's token to the
    # other, not assumed.
    payload = {
        "sub": str(user_id),
        "sessionId": str(session_id),
        "tokenVersion": token_version,
        "baseRole": base_role,
        "activeRoleAssignmentId": str(role_assignment_id) if role_assignment_id else None,
        "iat": int(now.timestamp()),
        "exp": int((now + dt.timedelta(seconds=settings.access_token_seconds)).timestamp()),
    }
    return jwt.encode(payload, settings.jwt_access_secret, algorithm=_ALGORITHM)


def read_access_token(token: str) -> AccessTokenClaims:
    """Verifies the signature and expiry, and nothing else.

    Whether the SESSION is still live, and whether the token version still
    matches, are database questions answered by the dependency that calls
    this. A valid signature means the token was issued by us and has not
    expired — it does not mean the session was not revoked a minute ago.
    """
    settings = get_settings()
    try:
        payload = jwt.decode(
            token,
            settings.jwt_access_secret,
            algorithms=[_ALGORITHM],
            # PyJWT checks ``exp`` only when it is PRESENT. Without this, a
            # token signed with our secret but carrying no expiry would be
            # accepted for ever.
            options={"require": ["exp", "iat", "sub"]},
        )
    except InvalidTokenError as exc:
        raise ProblemError("NOT_AUTHENTICATED", "Please sign in to continue.") from exc
    except (RecursionError, ValueError, TypeError) as exc:
        # A header nested thousands of levels deep escapes PyJWT as a
        # RecursionError (PYSEC-2026-4141). Whatever a broken token does, the
        # answer is a 401, never a 500.
        raise ProblemError("NOT_AUTHENTICATED", "Please sign in to continue.") from exc

    try:
        assignment = payload.get("activeRoleAssignmentId")
        return AccessTokenClaims(
            user_id=uuid.UUID(payload["sub"]),
            session_id=uuid.UUID(payload["sessionId"]),
            token_version=int(payload["tokenVersion"]),
            role_assignment_id=uuid.UUID(assignment) if assignment else None,
        )
    except (KeyError, ValueError, TypeError) as exc:
        # A well-signed token with the wrong shape means something is issuing
        # tokens with our secret that is not this application.
        raise ProblemError("NOT_AUTHENTICATED", "Please sign in to continue.") from exc


def access_token_expires_in() -> int:
    return get_settings().access_token_seconds


def refresh_token_expires_at() -> dt.datetime:
    settings = get_settings()
    return dt.datetime.now(dt.UTC) + dt.timedelta(seconds=settings.refresh_token_seconds)


REFRESH_COOKIE = "sms_refresh"
#: The admin dashboard's own: two apps on one host (localhost, on two ports)
#: would otherwise share one cookie, and so one session.
ADMIN_REFRESH_COOKIE = "sms_refresh_admin"


def refresh_cookie_name(portal: str | None) -> str:
    return ADMIN_REFRESH_COOKIE if portal == "ADMIN" else REFRESH_COOKIE


def refresh_cookie_settings() -> dict[str, object]:
    """How the refresh cookie is set.

    HTTP-ONLY so script on the page cannot read it, which is the whole reason
    the refresh token is a cookie rather than a JSON field. SameSite=strict,
    as 02-api-surface.md §4.1 specifies and the Node application sets: the
    cookie is only ever sent by the app's own fetch calls, never by following
    a link, so strict costs nothing and refuses every cross-site send.
    ``secure`` follows the environment so local HTTP still works while
    production never sends it in the clear.
    """
    settings = get_settings()
    return {
        "httponly": True,
        "secure": settings.is_production,
        "samesite": "strict",
        "path": "/api/v1/auth",
        "max_age": settings.refresh_token_seconds,
    }
