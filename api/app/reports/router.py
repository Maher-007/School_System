"""Terminal reports — 02-api-surface.md §13.

ONE ROUTE PER ACCESS CONDITION, deliberately. ``reports.read`` is held by
several roles under different conditions: ANY_IN_SCOPE for an administrator,
SELF for a student, LINKED_CHILD for a parent. The permission dependency
requires the condition DECLARED BY THE ROUTE to match the grant, so a single
/report-cards/{id} serving everybody is not possible — and that is the design
working. Each path states exactly whose data it is willing to return, and the
service states it again.
"""

from __future__ import annotations

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, Path, Query, status

from app.auth.dependencies import IdentityDep, SessionDep, require_permission
from app.auth.scope import AccessScope
from app.common.schemas import DataList
from app.models.enums import AccessCondition
from app.reports import schemas, service

ANY = AccessCondition.ANY_IN_SCOPE

router = APIRouter(tags=["report cards"])


async def _cards(session: SessionDep, rows) -> DataList[schemas.ReportCardSummaryOut]:
    return DataList(data=await service.describe(session, rows))


# ── Administrators ──────────────────────────────────────────────────────────


@router.post("/report-card-batches", status_code=status.HTTP_201_CREATED)
async def build_batch(
    body: schemas.BuildBatch,
    session: SessionDep,
    scope: Annotated[AccessScope, Depends(require_permission("reports.review", ANY))],
) -> schemas.BuiltOut:
    """Builds, or rebuilds while still DRAFT, every card for a class in one term."""
    return await service.build_batch(session, scope, body)


@router.get("/report-card-batches")
async def list_batches(
    session: SessionDep,
    scope: Annotated[AccessScope, Depends(require_permission("reports.read", ANY))],
    academic_period_id: Annotated[uuid.UUID | None, Query(alias="academicPeriodId")] = None,
    class_group_id: Annotated[uuid.UUID | None, Query(alias="classGroupId")] = None,
) -> DataList[schemas.BatchOut]:
    rows = await service.list_batches(
        session, scope, academic_period_id=academic_period_id, class_group_id=class_group_id
    )
    return DataList(data=[schemas.BatchOut.model_validate(r) for r in rows])


@router.get("/report-card-batches/{batch_id}/report-cards")
async def list_in_batch(
    batch_id: uuid.UUID,
    session: SessionDep,
    scope: Annotated[AccessScope, Depends(require_permission("reports.read", ANY))],
) -> DataList[schemas.ReportCardSummaryOut]:
    return await _cards(session, await service.list_for_batch(session, scope, batch_id))


@router.post("/report-card-batches/{batch_id}/review")
async def review_batch(
    batch_id: uuid.UUID,
    session: SessionDep,
    identity: IdentityDep,
    scope: Annotated[AccessScope, Depends(require_permission("reports.review", ANY))],
) -> schemas.BatchOut:
    batch = await service.review_batch(session, scope, batch_id, identity.user_id)
    return schemas.BatchOut.model_validate(batch)


@router.post("/report-card-batches/{batch_id}/publish")
async def publish_batch(
    batch_id: uuid.UUID,
    session: SessionDep,
    identity: IdentityDep,
    scope: Annotated[AccessScope, Depends(require_permission("reports.publish", ANY))],
) -> schemas.PublishedOut:
    """Publishing needs a DIFFERENT administrator from the one who reviewed."""
    published = await service.publish_batch(session, scope, batch_id, identity.user_id)
    return schemas.PublishedOut(published=published)


@router.post("/report-card-batches/{batch_id}/signoff", status_code=status.HTTP_201_CREATED)
async def sign_off(
    batch_id: uuid.UUID,
    body: schemas.SignOff,
    session: SessionDep,
    identity: IdentityDep,
    scope: Annotated[AccessScope, Depends(require_permission("reports.sign", ANY))],
) -> schemas.SignedOut:
    await service.sign_off(session, scope, batch_id, body, identity.user_id)
    return schemas.SignedOut(signed=True)


@router.get("/report-cards/{card_id}")
async def read_as_admin(
    card_id: uuid.UUID,
    session: SessionDep,
    scope: Annotated[AccessScope, Depends(require_permission("reports.read", ANY))],
) -> schemas.ReportCardOut:
    """An administrator may read a card at any status, drafts included."""
    return await service.read_as_admin(session, scope, card_id)


# ── Students and parents ────────────────────────────────────────────────────
#
# PUBLISHED cards only, and an unpublished card is reported as missing rather
# than forbidden — so a parent probing ids cannot learn a draft exists.


#
# AND NO INTERNAL IDS (decision E1): cards and pupils are named by opaque
# references, in what these routes return and in the paths they take.

Ref = Annotated[str, Path(min_length=4, max_length=64)]


async def _public(session: SessionDep, rows) -> DataList[schemas.PublicCardSummaryOut]:
    return DataList(data=[service.public_summary(s) for s in await service.describe(session, rows)])


@router.get("/me/report-cards")
async def my_report_cards(
    session: SessionDep,
    scope: Annotated[
        AccessScope, Depends(require_permission("reports.read", AccessCondition.SELF))
    ],
) -> DataList[schemas.PublicCardSummaryOut]:
    return await _public(session, await service.list_own(session, scope))


@router.get("/me/report-cards/{card_ref}")
async def my_report_card(
    card_ref: Ref,
    session: SessionDep,
    scope: Annotated[
        AccessScope, Depends(require_permission("reports.read", AccessCondition.SELF))
    ],
) -> schemas.PublicReportCardOut:
    card = await service.read_own_card(session, scope, service.card_id_from(card_ref))
    return service.public_card(card)


@router.get("/me/children/{student_ref}/report-cards")
async def child_report_cards(
    student_ref: Ref,
    session: SessionDep,
    scope: Annotated[
        AccessScope, Depends(require_permission("reports.read", AccessCondition.LINKED_CHILD))
    ],
) -> DataList[schemas.PublicCardSummaryOut]:
    rows = await service.list_for_child(session, scope, service.student_id_from(student_ref))
    return await _public(session, rows)


@router.get("/me/children/report-cards/{card_ref}")
async def child_report_card(
    card_ref: Ref,
    session: SessionDep,
    scope: Annotated[
        AccessScope, Depends(require_permission("reports.read", AccessCondition.LINKED_CHILD))
    ],
) -> schemas.PublicReportCardOut:
    card = await service.read_own_card(session, scope, service.card_id_from(card_ref))
    return service.public_card(card)
