"""Security settings: two-factor sign-in and trusted devices — 02-api-surface.md §5.2.

Signed-in only, no permission: every account manages its own. That is also
why these routes keep working for an administrator whose two-factor grace
period has run out — this is where it gets set up.

ANYTHING THAT CHANGES HOW THE ACCOUNT SIGNS IN NEEDS A FRESH STEP-UP. A
stolen session must not be able to put its own phone on the account, take
the owner's off, or print new recovery codes.
"""

from __future__ import annotations

import datetime as dt
import uuid

import segno
from fastapi import APIRouter, Depends, Response, status
from pydantic import BaseModel, Field

from app.auth import mfa
from app.auth.dependencies import IdentityDep, SessionDep, has_fresh_step_up
from app.common import ratelimit
from app.common.problem import ProblemError
from app.common.schemas import CamelModel, DataList

router = APIRouter(prefix="/me", tags=["me"])


def _require_fresh_step_up(identity) -> None:
    if not has_fresh_step_up(identity.session):
        raise ProblemError.step_up_required()


class FactorOut(CamelModel):
    id: uuid.UUID
    type: str
    label: str
    verified_at: dt.datetime | None = Field(serialization_alias="verifiedAt")
    last_used_at: dt.datetime | None = Field(serialization_alias="lastUsedAt")


class SecurityOut(BaseModel):
    model_config = {"populate_by_name": True}

    mfa_enabled: bool = Field(serialization_alias="mfaEnabled")
    #: The active role needs two-factor sign-in.
    mfa_required: bool = Field(serialization_alias="mfaRequired")
    #: Until when the role works without it; null once set up, or not yet started.
    mfa_grace_until: dt.datetime | None = Field(serialization_alias="mfaGraceUntil")
    factors: list[FactorOut]
    recovery_codes_left: int = Field(serialization_alias="recoveryCodesLeft")


class EnrolmentOut(BaseModel):
    model_config = {"populate_by_name": True}

    #: For typing into an app by hand when a QR code cannot be scanned.
    secret: str
    otpauth_uri: str = Field(serialization_alias="otpauthUri")
    #: The same address as a QR code: an SVG image as a data: URI, for an
    #: <img>, where an SVG cannot run script.
    qr_image: str = Field(serialization_alias="qrImage")


class ConfirmRequest(BaseModel):
    model_config = {"extra": "forbid"}
    code: str = Field(min_length=6, max_length=10)


class RecoveryCodesOut(BaseModel):
    model_config = {"populate_by_name": True}

    #: Shown once. Only their hashes are kept.
    recovery_codes: list[str] = Field(serialization_alias="recoveryCodes")


class TrustedDeviceOut(CamelModel):
    id: uuid.UUID
    label: str
    created_at: dt.datetime = Field(serialization_alias="createdAt")
    last_used_at: dt.datetime | None = Field(serialization_alias="lastUsedAt")
    expires_at: dt.datetime = Field(serialization_alias="expiresAt")


class ForgottenOut(BaseModel):
    forgotten: int


@router.get("/security")
async def security(session: SessionDep, identity: IdentityDep) -> SecurityOut:
    user = identity.user
    factors = await mfa.live_factors(session, user.id)
    return SecurityOut(
        mfa_enabled=user.mfa_enabled,
        mfa_required=identity.role.requires_mfa,
        mfa_grace_until=None if user.mfa_enabled else user.mfa_grace_until,
        factors=[FactorOut.model_validate(f) for f in factors],
        recovery_codes_left=await mfa.recovery_codes_left(session, user.id) if factors else 0,
    )


@router.post("/mfa/totp/enrol")
async def enrol_totp(session: SessionDep, identity: IdentityDep) -> EnrolmentOut:
    _require_fresh_step_up(identity)
    secret = await mfa.start_totp(session, identity.user)
    uri = mfa.provisioning_uri(identity.user, secret)
    qr = segno.make(uri, error="m").svg_data_uri(scale=5, border=2)
    return EnrolmentOut(secret=secret, otpauth_uri=uri, qr_image=qr)


@router.post("/mfa/totp/confirm", dependencies=[Depends(ratelimit.limit_step_up)])
async def confirm_totp(
    body: ConfirmRequest, session: SessionDep, identity: IdentityDep
) -> RecoveryCodesOut:
    codes = await mfa.confirm_totp(session, identity.user, identity.session, body.code)
    return RecoveryCodesOut(recovery_codes=codes)


@router.delete("/mfa/factors/{factor_id}", status_code=status.HTTP_204_NO_CONTENT)
async def remove_factor(
    factor_id: uuid.UUID, session: SessionDep, identity: IdentityDep
) -> Response:
    _require_fresh_step_up(identity)
    await mfa.remove_factor(session, identity.user, identity.role, factor_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/mfa/recovery-codes")
async def new_recovery_codes(session: SessionDep, identity: IdentityDep) -> RecoveryCodesOut:
    _require_fresh_step_up(identity)
    if not await mfa.live_factors(session, identity.user_id):
        raise ProblemError("STATE_INVALID", "Set up an authenticator app first.")
    return RecoveryCodesOut(recovery_codes=await mfa.new_recovery_codes(session, identity.user_id))


@router.get("/trusted-devices")
async def trusted_devices(session: SessionDep, identity: IdentityDep) -> DataList[TrustedDeviceOut]:
    rows = await mfa.list_trusted_devices(session, identity.user_id)
    return DataList(data=[TrustedDeviceOut.model_validate(d) for d in rows])


@router.delete("/trusted-devices/{device_id}", status_code=status.HTTP_204_NO_CONTENT)
async def forget_device(
    device_id: uuid.UUID, session: SessionDep, identity: IdentityDep
) -> Response:
    if not await mfa.forget_devices(session, identity.user_id, device_id):
        raise ProblemError.not_found("That device")
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.delete("/trusted-devices")
async def forget_all_devices(session: SessionDep, identity: IdentityDep) -> ForgottenOut:
    return ForgottenOut(forgotten=await mfa.forget_devices(session, identity.user_id))
