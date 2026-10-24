"""Auth routes — 02-api-surface.md §4.1.

The sign-in endpoints are the ones a caller reaches BEFORE holding a session,
so they take no identity dependency. ``/auth/step-up`` is the opposite: it
only means anything for a caller who already has one, and it raises that
session's privilege — so it declares ``current_identity`` explicitly rather
than sitting under a blanket exemption for this router.
"""

from __future__ import annotations

from typing import Annotated, Literal

from fastapi import APIRouter, Cookie, Depends, Request, Response, status
from pydantic import BaseModel, Field

from app.auth import service, tokens
from app.auth.dependencies import IdentityDep, SessionDep
from app.auth.service import RequestContext
from app.common import ratelimit
from app.common.problem import ProblemError
from app.config import get_settings
from app.models.enums import SessionRevokeReason

router = APIRouter(prefix="/auth", tags=["auth"])


def context_from(request: Request) -> RequestContext:
    """The request facts recorded against a session or a login attempt.

    The client host is trusted only as far as the proxy configuration allows;
    a raw ``X-Forwarded-For`` is never read here (schema §9).
    """
    return RequestContext(
        ip=request.client.host if request.client else "0.0.0.0",
        user_agent=request.headers.get("user-agent", "unknown"),
    )


class LoginRequest(BaseModel):
    model_config = {"extra": "forbid"}
    identifier: str = Field(min_length=1, max_length=320)
    password: str = Field(min_length=1, max_length=200)


class TokenResponse(BaseModel):
    access_token: str = Field(serialization_alias="accessToken")
    expires_in: int = Field(serialization_alias="expiresIn")

    model_config = {"populate_by_name": True}


class LogoutAllResponse(BaseModel):
    sessions_ended: int = Field(alias="sessionsEnded")

    model_config = {"populate_by_name": True}


def _set_refresh_cookie(response: Response, value: str) -> None:
    response.set_cookie(tokens.REFRESH_COOKIE, value, **tokens.refresh_cookie_settings())  # type: ignore[arg-type]


def _clear_refresh_cookie(response: Response) -> None:
    """Cleared with the attributes it was set with, not the framework defaults."""
    settings = tokens.refresh_cookie_settings()
    response.delete_cookie(
        tokens.REFRESH_COOKIE,
        path=settings["path"],  # type: ignore[arg-type]
        secure=settings["secure"],  # type: ignore[arg-type]
        httponly=settings["httponly"],  # type: ignore[arg-type]
        samesite=settings["samesite"],  # type: ignore[arg-type]
    )


def _require_known_origin(request: Request) -> None:
    """Refresh is the one route authenticated by a cookie alone.

    SameSite=strict already stops another site's page from sending that
    cookie. Checking ``Origin`` as well covers browsers that do not honour
    SameSite. A request with no Origin is not from a browser page at all, and
    has no cookie to borrow, so it is allowed.
    """
    origin = request.headers.get("origin")
    if origin is not None and origin not in get_settings().cors_origin_list:
        raise ProblemError("PERMISSION_DENIED", "This request did not come from the school's app.")


@router.post(
    "/login", status_code=status.HTTP_200_OK, dependencies=[Depends(ratelimit.limit_login)]
)
async def login(
    body: LoginRequest,
    request: Request,
    response: Response,
    session: SessionDep,
) -> TokenResponse:
    issued = await service.login(
        session,
        identifier=body.identifier,
        password=body.password,
        context=context_from(request),
    )
    # The refresh token goes in an HTTP-ONLY cookie so script on the page
    # cannot read it; the access token is returned in the body because the
    # client must attach it to every call.
    _set_refresh_cookie(response, issued.refresh_token)
    return TokenResponse(access_token=issued.access_token, expires_in=issued.expires_in)


@router.post(
    "/refresh", status_code=status.HTTP_200_OK, dependencies=[Depends(ratelimit.limit_refresh)]
)
async def refresh(
    request: Request,
    response: Response,
    session: SessionDep,
    sms_refresh: Annotated[str | None, Cookie()] = None,
) -> TokenResponse:
    _require_known_origin(request)
    if not sms_refresh:
        raise ProblemError("NOT_AUTHENTICATED", "Please sign in to continue.")

    issued = await service.rotate_refresh_token(
        session, presented=sms_refresh, context=context_from(request)
    )
    _set_refresh_cookie(response, issued.refresh_token)
    return TokenResponse(access_token=issued.access_token, expires_in=issued.expires_in)


@router.post("/logout", status_code=status.HTTP_204_NO_CONTENT)
async def logout(
    session: SessionDep,
    identity: IdentityDep,
) -> Response:
    await service.revoke_session(
        session, session_id=identity.session_id, reason=SessionRevokeReason.LOGOUT
    )
    # The cookie is cleared on the response actually returned. Clearing it on
    # an injected ``Response`` and then returning a new one, as this used to,
    # drops the header: the session ended but the browser kept the cookie.
    response = Response(status_code=status.HTTP_204_NO_CONTENT)
    _clear_refresh_cookie(response)
    return response


@router.post("/logout-all", status_code=status.HTTP_200_OK)
async def logout_all(
    response: Response,
    session: SessionDep,
    identity: IdentityDep,
) -> LogoutAllResponse:
    """Signs out everywhere, including sessions this device never saw.

    Bumps ``token_version`` as well as revoking the sessions, so outstanding
    ACCESS tokens die immediately rather than lingering until they expire.
    """
    count = await service.revoke_all_for_user(
        session, user_id=identity.user_id, reason=SessionRevokeReason.LOGOUT_ALL
    )
    _clear_refresh_cookie(response)
    return {"sessionsEnded": count}


class StepUpRequest(BaseModel):
    """PASSWORD ONLY, for now.

    ``method`` is present so that adding TOTP later widens the union without
    changing the shape clients already send.
    """

    model_config = {"extra": "forbid"}
    method: Literal["PASSWORD"]
    password: str = Field(min_length=1, max_length=200)


class StepUpResponse(BaseModel):
    verified_at: str = Field(serialization_alias="verifiedAt")
    expires_in_seconds: int = Field(serialization_alias="expiresInSeconds")

    model_config = {"populate_by_name": True}


@router.post(
    "/step-up", status_code=status.HTTP_200_OK, dependencies=[Depends(ratelimit.limit_step_up)]
)
async def step_up(
    body: StepUpRequest,
    request: Request,
    session: SessionDep,
    identity: IdentityDep,
) -> StepUpResponse:
    from app.auth.dependencies import STEP_UP_WINDOW

    verified_at = await service.step_up(
        session,
        user_id=identity.user_id,
        session_id=identity.session_id,
        password=body.password,
        context=context_from(request),
    )
    return StepUpResponse(
        verified_at=verified_at.isoformat().replace("+00:00", "Z"),
        expires_in_seconds=int(STEP_UP_WINDOW.total_seconds()),
    )
