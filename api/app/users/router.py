"""Listing user accounts — 02-api-surface.md §5.

Keyset-paginated, newest first. The cursor is the last row's (created_at, id),
so a page boundary never skips or repeats an account the way an OFFSET does
when rows arrive while somebody is paging.

FAILS CLOSED for scopes it cannot yet express. A level-scoped administrator
does not receive every account in the institution because the narrowing for
that scope has not been written: answering everything "for now" is exactly
how a scoping bug ships.
"""

from __future__ import annotations

import base64
import binascii
import datetime as dt
import json
import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import and_, or_, select

from app.auth.dependencies import SessionDep, require_permission
from app.auth.scope import AccessScope
from app.common.problem import FieldError, ProblemError
from app.common.schemas import CamelModel
from app.models.enums import AccessCondition, ScopeType
from app.models.identity import User

router = APIRouter(prefix="/users", tags=["users"])


class UserSummaryOut(CamelModel):
    id: uuid.UUID
    first_name: str = Field(serialization_alias="firstName")
    middle_name: str | None = Field(serialization_alias="middleName")
    last_name: str = Field(serialization_alias="lastName")
    email: str | None
    mobile_e164: str | None = Field(serialization_alias="mobileE164")
    status: str
    mfa_enabled: bool = Field(serialization_alias="mfaEnabled")
    last_login_at: dt.datetime | None = Field(serialization_alias="lastLoginAt")
    created_at: dt.datetime = Field(serialization_alias="createdAt")


class PageInfo(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    #: Pass back as ``cursor`` for the next page; null on the last one.
    next_cursor: str | None = Field(serialization_alias="nextCursor")
    has_more: bool = Field(serialization_alias="hasMore")
    limit: int


class UserPage(BaseModel):
    data: list[UserSummaryOut]
    page: PageInfo


def _encode(user: User) -> str:
    raw = json.dumps([user.created_at.isoformat(), str(user.id)]).encode()
    return base64.urlsafe_b64encode(raw).decode().rstrip("=")


def _decode(cursor: str) -> tuple[dt.datetime, uuid.UUID]:
    try:
        padded = cursor + "=" * (-len(cursor) % 4)
        created_at, user_id = json.loads(base64.urlsafe_b64decode(padded))
        return dt.datetime.fromisoformat(created_at), uuid.UUID(user_id)
    except (ValueError, TypeError, binascii.Error) as error:
        raise ProblemError.validation(
            [FieldError("cursor", "That page reference is not valid.")]
        ) from error


@router.get("")
async def list_users(
    session: SessionDep,
    scope: Annotated[
        AccessScope, Depends(require_permission("users.read", AccessCondition.ANY_IN_SCOPE))
    ],
    limit: Annotated[int, Query(ge=1, le=100)] = 25,
    cursor: Annotated[str | None, Query(max_length=200)] = None,
) -> UserPage:
    if scope.scope_type is not ScopeType.INSTITUTION:
        raise ProblemError(
            "UNPROCESSABLE",
            "Listing users for a specific level or department is not available yet. An "
            "institution-wide administrator can do this today.",
        )

    stmt = select(User).where(User.deleted_at.is_(None))
    if cursor:
        at, last_id = _decode(cursor)
        # Strict keyset continuation: everything ordered after (created_at, id).
        stmt = stmt.where(
            or_(User.created_at < at, and_(User.created_at == at, User.id < last_id))
        )
    # One extra row decides has_more without a second count query.
    rows = list(
        (
            await session.scalars(
                stmt.order_by(User.created_at.desc(), User.id.desc()).limit(limit + 1)
            )
        ).all()
    )
    has_more = len(rows) > limit
    page = rows[:limit]
    return UserPage(
        data=[UserSummaryOut.model_validate(u) for u in page],
        page=PageInfo(
            next_cursor=_encode(page[-1]) if has_more and page else None,
            has_more=has_more,
            limit=limit,
        ),
    )
