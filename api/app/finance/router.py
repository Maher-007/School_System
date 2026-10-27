"""Fees — 02-api-surface.md §20, stages 1 and 2: the price list, bills,
discounts and scholarships, instalment plans, offline payments, accounts and
the reports a bursar reads.

Every staff permission here is FINANCIAL: its holder must have two-factor
sign-in set up (enforced in ``require_permission``). Voiding a bill and
approving a discount also need a fresh step-up; a discount is approved by
somebody other than whoever asked for it (A31). Parents and pupils read their own fees through the
/me routes, by reference (E1).
"""

from __future__ import annotations

import uuid
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Path, Query, status
from sqlalchemy import select

from app.auth.dependencies import IdentityDep, SessionDep, has_fresh_step_up, require_permission
from app.auth.scope import AccessScope
from app.common import refs
from app.common.problem import ProblemError
from app.common.schemas import DataList
from app.finance import schemas, service
from app.models.enums import AccessCondition, AwardStatus, InvoiceStatus
from app.models.people import Student

ANY = AccessCondition.ANY_IN_SCOPE

router = APIRouter(tags=["fees"])

ItemsScope = Annotated[AccessScope, Depends(require_permission("fee_items.manage", ANY))]
IssueScope = Annotated[AccessScope, Depends(require_permission("invoices.issue", ANY))]
ReadScope = Annotated[AccessScope, Depends(require_permission("fees.read", ANY))]
ReportScope = Annotated[AccessScope, Depends(require_permission("finance.reports.read", ANY))]
DiscountScope = Annotated[AccessScope, Depends(require_permission("discounts.manage", ANY))]


# ── The price list ──────────────────────────────────────────────────────────


@router.get("/fee-categories")
async def list_categories(session: SessionDep, scope: ItemsScope) -> DataList[schemas.CategoryOut]:
    rows = await service.list_categories(session, scope)
    return DataList(data=[schemas.CategoryOut.model_validate(r) for r in rows])


@router.post("/fee-categories", status_code=status.HTTP_201_CREATED)
async def create_category(
    body: schemas.CreateCategory, session: SessionDep, scope: ItemsScope
) -> schemas.CategoryOut:
    return schemas.CategoryOut.model_validate(await service.create_category(session, scope, body))


@router.get("/fee-items")
async def list_items(
    session: SessionDep,
    scope: ItemsScope,
    academic_period_id: Annotated[uuid.UUID | None, Query(alias="academicPeriodId")] = None,
    include_inactive: Annotated[bool, Query(alias="includeInactive")] = False,
) -> DataList[schemas.FeeItemOut]:
    rows = await service.list_items(
        session, scope, academic_period_id=academic_period_id, include_inactive=include_inactive
    )
    return DataList(data=[schemas.FeeItemOut.model_validate(r) for r in rows])


@router.post("/fee-items", status_code=status.HTTP_201_CREATED)
async def create_item(
    body: schemas.CreateFeeItem, session: SessionDep, identity: IdentityDep, scope: ItemsScope
) -> schemas.FeeItemOut:
    return schemas.FeeItemOut.model_validate(
        await service.create_item(session, scope, body, identity.user_id)
    )


@router.patch("/fee-items/{item_id}")
async def update_item(
    item_id: uuid.UUID, body: schemas.UpdateFeeItem, session: SessionDep, scope: ItemsScope
) -> schemas.FeeItemOut:
    return schemas.FeeItemOut.model_validate(await service.update_item(session, scope, item_id, body))


# ── Bills ───────────────────────────────────────────────────────────────────


@router.post("/invoices/generate")
async def generate(body: schemas.GenerateBills, session: SessionDep, scope: IssueScope) -> schemas.GenerateOut:
    """A dry run by default: shows every bill and changes nothing."""
    return await service.generate(session, scope, body)


@router.post("/invoices/issue")
async def issue(
    body: schemas.IssueBills, session: SessionDep, identity: IdentityDep, scope: IssueScope
) -> schemas.IssuedOut:
    return await service.issue(session, scope, body, identity.user_id)


@router.get("/invoices")
async def list_invoices(
    session: SessionDep,
    scope: ReadScope,
    academic_period_id: Annotated[uuid.UUID | None, Query(alias="academicPeriodId")] = None,
    class_group_id: Annotated[uuid.UUID | None, Query(alias="classGroupId")] = None,
    invoice_status: Annotated[
        Literal["DRAFT", "ISSUED", "PARTIALLY_PAID", "PAID", "VOID"] | None, Query(alias="status")
    ] = None,
) -> DataList[schemas.InvoiceOut]:
    return DataList(
        data=await service.list_invoices(
            session,
            scope,
            academic_period_id=academic_period_id,
            class_group_id=class_group_id,
            status=InvoiceStatus(invoice_status) if invoice_status else None,
        )
    )


@router.post("/invoices/{invoice_id}/void")
async def void_invoice(
    invoice_id: uuid.UUID,
    body: schemas.VoidInvoice,
    session: SessionDep,
    identity: IdentityDep,
    scope: Annotated[AccessScope, Depends(require_permission("invoices.void", ANY))],
) -> schemas.InvoiceOut:
    return await service.void(session, scope, invoice_id, body.reason, identity.user_id)


@router.post("/invoices/{invoice_id}/instalments")
async def reschedule(
    invoice_id: uuid.UUID, body: schemas.Reschedule, session: SessionDep, scope: IssueScope
) -> schemas.InvoiceOut:
    """New instalments for a bill nothing is paid on yet: by plan, or part by part."""
    return await service.reschedule(session, scope, invoice_id, body)


# ── Instalment plans ────────────────────────────────────────────────────────


@router.get("/instalment-plans")
async def list_plans(
    session: SessionDep,
    scope: IssueScope,
    include_inactive: Annotated[bool, Query(alias="includeInactive")] = False,
) -> DataList[schemas.PlanOut]:
    return DataList(data=await service.list_plans(session, scope, include_inactive=include_inactive))


@router.post("/instalment-plans", status_code=status.HTTP_201_CREATED)
async def create_plan(
    body: schemas.CreatePlan, session: SessionDep, identity: IdentityDep, scope: ItemsScope
) -> schemas.PlanOut:
    return await service.create_plan(session, scope, body, identity.user_id)


@router.patch("/instalment-plans/{plan_id}")
async def update_plan(
    plan_id: uuid.UUID, body: schemas.UpdatePlan, session: SessionDep, scope: ItemsScope
) -> schemas.PlanOut:
    return await service.update_plan(session, scope, plan_id, body)


# ── Discounts and scholarships ──────────────────────────────────────────────


@router.get("/discount-schemes")
async def list_schemes(
    session: SessionDep,
    scope: DiscountScope,
    include_inactive: Annotated[bool, Query(alias="includeInactive")] = False,
) -> DataList[schemas.DiscountSchemeOut]:
    return DataList(data=await service.list_schemes(session, scope, include_inactive=include_inactive))


@router.post("/discount-schemes", status_code=status.HTTP_201_CREATED)
async def create_scheme(
    body: schemas.CreateDiscountScheme, session: SessionDep, identity: IdentityDep, scope: DiscountScope
) -> schemas.DiscountSchemeOut:
    return await service.create_scheme(session, scope, body, identity.user_id)


@router.patch("/discount-schemes/{scheme_id}")
async def update_scheme(
    scheme_id: uuid.UUID, body: schemas.UpdateDiscountScheme, session: SessionDep, scope: DiscountScope
) -> schemas.DiscountSchemeOut:
    return await service.update_scheme(session, scope, scheme_id, body)


@router.get("/student-discount-awards")
async def list_awards(
    session: SessionDep,
    scope: DiscountScope,
    award_status: Annotated[
        Literal["PENDING", "APPROVED", "REVOKED", "EXPIRED"] | None, Query(alias="status")
    ] = None,
    student_id: Annotated[uuid.UUID | None, Query(alias="studentId")] = None,
) -> DataList[schemas.AwardOut]:
    return DataList(
        data=await service.list_awards(
            session, scope, status=AwardStatus(award_status) if award_status else None, student_id=student_id
        )
    )


@router.post("/student-discount-awards", status_code=status.HTTP_201_CREATED)
async def request_award(
    body: schemas.RequestAward, session: SessionDep, identity: IdentityDep, scope: DiscountScope
) -> schemas.AwardOut:
    """Waits for somebody else to approve it."""
    return await service.request_award(session, scope, body, identity.user_id)


@router.post("/student-discount-awards/{award_id}/approve")
async def approve_award(
    award_id: uuid.UUID, session: SessionDep, identity: IdentityDep, scope: DiscountScope
) -> schemas.AwardOut:
    """A second person, freshly confirmed (A31). Bills prepared from now on carry it."""
    # Asked for on this action only: managing schemes does not need it.
    if not has_fresh_step_up(identity.session):
        raise ProblemError.step_up_required()
    return await service.approve_award(session, scope, award_id, identity.user_id)


@router.post("/student-discount-awards/{award_id}/revoke")
async def revoke_award(
    award_id: uuid.UUID, body: schemas.RevokeAward, session: SessionDep, identity: IdentityDep, scope: DiscountScope
) -> schemas.AwardOut:
    """Turns down a waiting award or ends an approved one. Issued bills keep theirs."""
    return await service.revoke_award(session, scope, award_id, body.reason, identity.user_id)


# ── Payments and accounts ───────────────────────────────────────────────────


@router.post("/payments/offline", status_code=status.HTTP_201_CREATED)
async def record_offline(
    body: schemas.RecordPayment,
    session: SessionDep,
    identity: IdentityDep,
    scope: Annotated[AccessScope, Depends(require_permission("payments.record_offline", ANY))],
) -> schemas.PaymentOut:
    """Cash, cheques, deposit slips. Credits the ledger once and pays the oldest bills first."""
    return await service.record_offline(session, scope, body, identity.user_id)


@router.get("/fee-accounts/{student_id}")
async def fee_account(student_id: uuid.UUID, session: SessionDep, scope: ReadScope) -> schemas.AccountOut:
    return await service.account(session, scope, student_id)


@router.get("/fee-accounts/{student_id}/ledger")
async def account_ledger(
    student_id: uuid.UUID, session: SessionDep, scope: ReportScope
) -> DataList[schemas.LedgerEntryOut]:
    rows = await service.ledger(session, scope, student_id)
    return DataList(data=[schemas.LedgerEntryOut.model_validate(r) for r in rows])


# ── Reports ─────────────────────────────────────────────────────────────────


@router.get("/finance/collections")
async def collections(
    session: SessionDep,
    scope: ReportScope,
    academic_period_id: Annotated[uuid.UUID, Query(alias="academicPeriodId")],
) -> schemas.CollectionsOut:
    return await service.collections(session, scope, academic_period_id)


@router.get("/finance/defaulters")
async def defaulters(session: SessionDep, scope: ReportScope) -> DataList[schemas.DefaulterOut]:
    return DataList(data=await service.defaulters(session, scope))


@router.get("/finance/reconciliation")
async def reconciliation(session: SessionDep, scope: ReportScope) -> schemas.ReconciliationOut:
    """Every balance against its entries, every hash chain recomputed. Problems listed."""
    return await service.reconcile(session, scope)


# ── Families (decision E1: references only) ─────────────────────────────────


@router.get("/me/children/{student_ref}/fees")
async def child_fees(
    student_ref: Annotated[str, Path(min_length=4, max_length=64)],
    session: SessionDep,
    scope: Annotated[
        AccessScope, Depends(require_permission("fees.read", AccessCondition.LINKED_CHILD))
    ],
) -> schemas.FeesForFamilyOut:
    student_id = refs.decode("stu", student_ref)
    # Two checks, both required: a genuine reference, and a child actually linked.
    if student_id is None or student_id not in scope.linked_student_ids:
        raise ProblemError.not_found("That pupil")
    return await service.for_family(session, student_id)


@router.get("/me/fees")
async def my_fees(
    session: SessionDep,
    scope: Annotated[AccessScope, Depends(require_permission("fees.read", AccessCondition.SELF))],
) -> schemas.FeesForFamilyOut:
    student_id = await session.scalar(
        select(Student.id).where(Student.user_id == scope.user_id, Student.deleted_at.is_(None))
    )
    if student_id is None:
        raise ProblemError.not_found("Your pupil record")
    return await service.for_family(session, student_id)
