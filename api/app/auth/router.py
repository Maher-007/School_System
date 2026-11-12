"""Auth routes — 02-api-surface.md §4.1.

The sign-in endpoints are the ones a caller reaches BEFORE holding a session,
so they take no identity dependency.

TWO APPS SIGN IN HERE: the school's website (teachers, parents, pupils) and
the admin dashboard (administrators). Each says which it is (``portal``), and
an account is refused at the one it does not belong to, before any code is
asked for. Each keeps its own refresh cookie. A client that names no portal
(scripts, the tests) is not checked and uses the website's cookie. ``/auth/step-up`` is the opposite: it
only means anything for a caller who already has one, and it raises that
session's privilege — so it declares ``current_identity`` explicitly rather
than sitting under a blanket exemption for this router.
"""

from __future__ import annotations

from typing import Annotated, Literal

from fastapi import APIRouter, Cookie, Depends, Query, Request, Response, status
from pydantic import BaseModel, Field, model_validator

from app.auth import mfa, service, tokens
from app.auth.dependencies import IdentityDep, SessionDep
from app.auth.service import MfaChallenge, RequestContext
from app.common import ratelimit
from app.common.problem import ProblemError
from app.config import get_settings
from app.models.enums import SessionRevokeReason

router = APIRouter(prefix="/auth", tags=["auth"])

#: Which app is signing in: the school's website, or the admin dashboard.
Portal = Literal["SCHOOL", "ADMIN"]
PortalQuery = Annotated[Portal | None, Query()]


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
    portal: Portal | None = None


class TokenResponse(BaseModel):
    access_token: str = Field(serialization_alias="accessToken")
    expires_in: int = Field(serialization_alias="expiresIn")

    model_config = {"populate_by_name": True}


class MfaChallengeResponse(BaseModel):
    """The password was right; a code is needed to finish signing in."""

    mfa_required: Literal[True] = Field(default=True, serialization_alias="mfaRequired")
    #: Single use, five minutes, and NOT an access token.
    challenge_token: str = Field(serialization_alias="challengeToken")
    methods: list[Literal["TOTP", "RECOVERY_CODE"]]
    expires_in: int = Field(serialization_alias="expiresIn")

    model_config = {"populate_by_name": True}


class MfaLoginRequest(BaseModel):
    model_config = {"extra": "forbid", "populate_by_name": True}
    challenge_token: str = Field(alias="challengeToken", min_length=1, max_length=2000)
    method: Literal["TOTP", "RECOVERY_CODE"]
    code: str = Field(min_length=6, max_length=20)
    #: Skip the code on this browser for 30 days. Never skips a step-up.
    trust_device: bool = Field(default=False, alias="trustDevice")
    portal: Portal | None = None


class LogoutAllResponse(BaseModel):
    sessions_ended: int = Field(alias="sessionsEnded")

    model_config = {"populate_by_name": True}


def _set_refresh_cookie(response: Response, value: str, portal: Portal | None) -> None:
    response.set_cookie(tokens.refresh_cookie_name(portal), value, **tokens.refresh_cookie_settings())  # type: ignore[arg-type]


def _set_trusted_device_cookie(response: Response, value: str) -> None:
    """HttpOnly and sent only to /auth, like the refresh cookie: script on the
    page cannot read it, and no other route ever receives it."""
    settings = {**tokens.refresh_cookie_settings(), "max_age": int(mfa.TRUST_FOR.total_seconds())}
    response.set_cookie(mfa.TRUSTED_DEVICE_COOKIE, value, **settings)  # type: ignore[arg-type]


def _clear_refresh_cookie(response: Response, portal: Portal | None) -> None:
    """Cleared with the attributes it was set with, not the framework defaults."""
    settings = tokens.refresh_cookie_settings()
    response.delete_cookie(
        tokens.refresh_cookie_name(portal),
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
    sms_trusted: Annotated[str | None, Cookie()] = None,
) -> TokenResponse | MfaChallengeResponse:
    """Either signed in, or — with two-factor on — asked for a code next."""
    result = await service.login(
        session,
        identifier=body.identifier,
        password=body.password,
        context=context_from(request),
        trusted_device_token=sms_trusted,
        portal=body.portal,
    )
    if isinstance(result, MfaChallenge):
        return MfaChallengeResponse(
            challenge_token=result.token,
            methods=list(result.methods),  # type: ignore[arg-type]
            expires_in=result.expires_in,
        )
    # The refresh token goes in an HTTP-ONLY cookie so script on the page
    # cannot read it; the access token is returned in the body because the
    # client must attach it to every call.
    _set_refresh_cookie(response, result.refresh_token, body.portal)
    return TokenResponse(access_token=result.access_token, expires_in=result.expires_in)


@router.post(
    "/login/mfa", status_code=status.HTTP_200_OK, dependencies=[Depends(ratelimit.limit_mfa)]
)
async def login_mfa(
    body: MfaLoginRequest,
    request: Request,
    response: Response,
    session: SessionDep,
) -> TokenResponse:
    issued, device_token = await service.complete_mfa_login(
        session,
        challenge_token=body.challenge_token,
        method=body.method,
        code=body.code,
        trust_device=body.trust_device,
        context=context_from(request),
        portal=body.portal,
    )
    _set_refresh_cookie(response, issued.refresh_token, body.portal)
    if device_token:
        _set_trusted_device_cookie(response, device_token)
    return TokenResponse(access_token=issued.access_token, expires_in=issued.expires_in)


@router.post(
    "/refresh", status_code=status.HTTP_200_OK, dependencies=[Depends(ratelimit.limit_refresh)]
)
async def refresh(
    request: Request,
    response: Response,
    session: SessionDep,
    portal: PortalQuery = None,
    sms_refresh: Annotated[str | None, Cookie()] = None,
    sms_refresh_admin: Annotated[str | None, Cookie()] = None,
) -> TokenResponse:
    """Renews the session of the app that asks: each keeps its own cookie."""
    _require_known_origin(request)
    presented = sms_refresh_admin if portal == "ADMIN" else sms_refresh
    if not presented:
        raise ProblemError("NOT_AUTHENTICATED", "Please sign in to continue.")

    issued = await service.rotate_refresh_token(
        session, presented=presented, context=context_from(request)
    )
    _set_refresh_cookie(response, issued.refresh_token, portal)
    return TokenResponse(access_token=issued.access_token, expires_in=issued.expires_in)


@router.post("/logout", status_code=status.HTTP_204_NO_CONTENT)
async def logout(
    session: SessionDep,
    identity: IdentityDep,
    portal: PortalQuery = None,
) -> Response:
    await service.revoke_session(
        session, session_id=identity.session_id, reason=SessionRevokeReason.LOGOUT
    )
    # The cookie is cleared on the response actually returned. Clearing it on
    # an injected ``Response`` and then returning a new one, as this used to,
    # drops the header: the session ended but the browser kept the cookie.
    response = Response(status_code=status.HTTP_204_NO_CONTENT)
    _clear_refresh_cookie(response, portal)
    return response


@router.post("/logout-all", status_code=status.HTTP_200_OK)
async def logout_all(
    response: Response,
    session: SessionDep,
    identity: IdentityDep,
    portal: PortalQuery = None,
) -> LogoutAllResponse:
    """Signs out everywhere, including sessions this device never saw.

    Bumps ``token_version`` as well as revoking the sessions, so outstanding
    ACCESS tokens die immediately rather than lingering until they expire.
    """
    count = await service.revoke_all_for_user(
        session, user_id=identity.user_id, reason=SessionRevokeReason.LOGOUT_ALL
    )
    _clear_refresh_cookie(response, portal)
    return {"sessionsEnded": count}


class StepUpRequest(BaseModel):
    """The password if no second factor is set up; otherwise a code.

    ``{method: "PASSWORD", password}`` is the shape clients sent before
    two-factor existed, and it still works for accounts without it.
    """

    model_config = {"extra": "forbid"}
    method: Literal["PASSWORD", "TOTP", "RECOVERY_CODE"]
    password: str | None = Field(default=None, min_length=1, max_length=200)
    code: str | None = Field(default=None, min_length=6, max_length=20)

    @model_validator(mode="after")
    def _right_secret_for_method(self) -> "StepUpRequest":
        if self.method == "PASSWORD" and not self.password:
            raise ValueError("Enter your password.")
        if self.method != "PASSWORD" and not self.code:
            raise ValueError("Enter the code.")
        return self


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
        method=body.method,
        secret=(body.password if body.method == "PASSWORD" else body.code) or "",
        context=context_from(request),
    )
    return StepUpResponse(
        verified_at=verified_at.isoformat().replace("+00:00", "Z"),
        expires_in_seconds=int(STEP_UP_WINDOW.total_seconds()),
    )
