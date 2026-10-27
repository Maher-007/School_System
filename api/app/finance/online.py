"""Online payments — schema §19, API §4.6, stage 3b.

THE BROWSER NEVER COMPLETES A PAYMENT. A parent opens a transaction here and
pays on the gateway's hosted page. ``settle`` alone credits anything, and it
believes only the gateway's verify API: a signed webhook, the payer's page
polling, and the sweep each just ask it to look. What it finds is compared,
amount AND currency, with what was expected; a difference is parked as
AMOUNT_MISMATCH for a person and never credited.

A double credit is stopped four times over, by unique constraints the
database keeps whatever this code does: one webhook row per delivery, one
transaction per reference, one payment per transaction, one PAYMENT ledger
entry per payment. ``settle`` also takes the transaction's row lock, so two
prompts arriving together settle it once.
"""

from __future__ import annotations

import datetime as dt
import hashlib
import json
import uuid
from collections.abc import Callable

from sqlalchemy import func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.auth.scope import AccessScope
from app.common import refs
from app.common.problem import ProblemError
from app.config import get_settings
from app.finance import schemas, service
from app.finance.gateway import GatewayError, PaymentGateway, new_reference, signature_valid, webhook_secret
from app.models.enums import (
    AccessCondition,
    GuardianLinkStatus,
    LedgerEntryType,
    PaymentMethod,
    PaymentSource,
    PaymentStatus,
    RefundStatus,
    RequestedChannel,
    TxnEventSource,
    TxnStatus,
    WebhookProcessingStatus,
)
from app.models.finance import FeeAccount, Payment, PaymentTransaction, PaymentTransactionEvent, Refund, WebhookEvent
from app.models.identity import User
from app.models.people import StudentGuardian

GatewayFactory = Callable[[], PaymentGateway]

#: How long a checkout stays open before the sweep may call it abandoned.
CHECKOUT_LIFETIME = dt.timedelta(minutes=30)
#: Statuses a transaction can still settle from: the gateway may yet say "success".
UNSETTLED = (TxnStatus.INITIATED, TxnStatus.PENDING, TxnStatus.FAILED, TxnStatus.ABANDONED)
CHANNELS = {
    RequestedChannel.CARD: ["card"],
    RequestedChannel.MOBILE_MONEY: ["mobile_money"],
    RequestedChannel.ANY: ["card", "mobile_money"],
}


def _now() -> dt.datetime:
    return dt.datetime.now(dt.UTC)


def _move(
    session: AsyncSession,
    txn: PaymentTransaction,
    to: TxnStatus,
    source: TxnEventSource,
    *,
    webhook_event_id: uuid.UUID | None = None,
    actor: uuid.UUID | None = None,
    detail: dict | None = None,
) -> None:
    """A status change and its event, together. Recording a look that changed
    nothing (a browser return) is an event from a status to itself."""
    session.add(
        PaymentTransactionEvent(
            payment_transaction_id=txn.id,
            from_status=txn.status if txn.id else None,
            to_status=to,
            source=source,
            webhook_event_id=webhook_event_id,
            actor_user_id=actor,
            detail=detail,
        )
    )
    txn.status = to


# ── Opening a checkout ──────────────────────────────────────────────────────


async def _payer_email(session: AsyncSession, user_id: uuid.UUID) -> tuple[User, str]:
    user = await session.get(User, user_id)
    assert user is not None
    if user.email:
        return user, user.email
    domain = get_settings().payment_email_domain
    if domain and user.mobile_e164:
        return user, f"{user.mobile_e164.lstrip('+')}@{domain}"
    raise ProblemError(
        "UNPROCESSABLE", "Paying online needs an email address on your account. Ask the school office to add one."
    )


async def initiate(
    session: AsyncSession,
    scope: AccessScope,
    gateway: GatewayFactory,
    body: schemas.InitiatePayment,
    *,
    user_id: uuid.UUID,
    idempotency_key: str,
    client_ip: str | None,
    user_agent: str | None,
) -> schemas.InitiatedOut:
    scope.require(AccessCondition.LINKED_CHILD, "pay a child's fees")
    send = gateway()  # no gateway set up: said first, before anything else
    student_id = refs.decode("stu", body.student_ref)
    if student_id is None or student_id not in scope.linked_student_ids:
        raise ProblemError.not_found("That pupil")
    # E4: only a guardian the school has set up to pay.
    link = await session.scalar(
        select(StudentGuardian).where(
            StudentGuardian.student_id == student_id,
            StudentGuardian.guardian_user_id == user_id,
            StudentGuardian.status == GuardianLinkStatus.ACTIVE,
        )
    )
    if link is None or not link.can_make_payments:
        raise ProblemError(
            "PERMISSION_DENIED",
            "The school has not set you up to pay this child's fees online. Ask the school office if you should be.",
        )

    # The same key again is the same request: its transaction, not a second one.
    earlier = await session.scalar(
        select(PaymentTransaction).where(
            PaymentTransaction.initiated_by_user_id == user_id, PaymentTransaction.idempotency_key == idempotency_key
        )
    )
    account = await service.account_for(session, student_id)
    await session.refresh(account)
    owed = max(account.balance_minor, 0)
    amount = body.amount_minor if body.amount_minor is not None else owed
    if earlier is not None:
        if earlier.student_id != student_id or earlier.amount_minor != amount or earlier.channel_requested != body.channel:
            raise ProblemError("IDEMPOTENCY_KEY_REUSED", "That payment key was already used for a different payment.")
        return _initiated(earlier)
    if owed <= 0:
        raise ProblemError("STATE_INVALID", "Nothing is owed on this account right now.")
    if amount > owed:
        raise ProblemError("UNPROCESSABLE", f"At most {service._cedis(owed)} is owed, so at most that can be paid.")

    user, email = await _payer_email(session, user_id)
    txn = PaymentTransaction(
        reference=new_reference(),
        idempotency_key=idempotency_key,
        initiated_by_user_id=user_id,
        provider="PAYSTACK",
        fee_account_id=account.id,
        student_id=student_id,
        amount_minor=amount,
        currency=account.currency,
        channel_requested=RequestedChannel(body.channel),
        status=TxnStatus.INITIATED,
        expires_at=_now() + CHECKOUT_LIFETIME,
        client_ip=client_ip,
        user_agent=(user_agent or "")[:300] or None,
    )
    session.add(txn)
    try:
        await session.flush()
    except IntegrityError as error:
        # Two taps raced past the check above: the other one's transaction stands.
        await session.rollback()
        raise ProblemError("STATE_INVALID", "That payment was already started. Refresh to carry on with it.") from error
    session.add(
        PaymentTransactionEvent(
            payment_transaction_id=txn.id, from_status=None, to_status=TxnStatus.INITIATED, source=TxnEventSource.INITIATION,
            actor_user_id=user_id, detail={"amountMinor": amount, "channel": str(body.channel)},
        )
    )
    settings = get_settings()
    try:
        checkout = await send.initialize(
            reference=txn.reference,
            email=email,
            amount_minor=amount,
            currency=txn.currency,
            callback_url=f"{settings.public_app_url.rstrip('/')}/api/v1/payments/return",
            channels=CHANNELS[txn.channel_requested],
            # Ours only: the reference is enough to find everything else.
            metadata={"reference": txn.reference, "studentRef": body.student_ref},
        )
    except GatewayError as error:
        raise ProblemError("GATEWAY_UNAVAILABLE", "The payment service did not answer. Nothing was charged; please try again in a moment.") from error
    txn.authorization_url = checkout.authorization_url
    txn.access_code = checkout.access_code
    await session.flush()
    return _initiated(txn)


def _initiated(txn: PaymentTransaction) -> schemas.InitiatedOut:
    return schemas.InitiatedOut(
        reference=txn.reference,
        authorization_url=txn.authorization_url or "",
        access_code=txn.access_code or "",
        expires_at=txn.expires_at,
        status=str(txn.status),
    )


# ── Settling: the only path that credits ────────────────────────────────────


def _method(channel: str | None) -> PaymentMethod:
    return {"card": PaymentMethod.CARD, "mobile_money": PaymentMethod.MOBILE_MONEY, "bank_transfer": PaymentMethod.BANK_TRANSFER}.get(
        (channel or "").lower(), PaymentMethod.OTHER
    )


async def settle(
    session: AsyncSession,
    gateway: GatewayFactory,
    txn_id: uuid.UUID,
    source: TxnEventSource,
    *,
    webhook_event_id: uuid.UUID | None = None,
) -> PaymentTransaction:
    """Asks the gateway, and does what it says: credit, fail, or wait."""
    txn = await session.scalar(
        select(PaymentTransaction).where(PaymentTransaction.id == txn_id).with_for_update().execution_options(populate_existing=True)
    )
    assert txn is not None
    if txn.status not in UNSETTLED:
        return txn
    found = await gateway().verify(txn.reference)
    now = _now()
    txn.verified_at = now
    if found.provider_id and not txn.provider_transaction_id:
        txn.provider_transaction_id = found.provider_id
    txn.channel_used = found.channel or txn.channel_used
    txn.card_brand = found.card_brand or txn.card_brand
    txn.card_last4 = found.card_last4 or txn.card_last4
    txn.gateway_fee_minor = found.fee_minor if found.fee_minor is not None else txn.gateway_fee_minor
    txn.gateway_message = found.message or txn.gateway_message
    seen = {"gatewayStatus": found.status, "amountMinor": found.amount_minor, "currency": found.currency}

    if found.status == "success":
        if found.amount_minor != txn.amount_minor or found.currency != txn.currency:
            # Never credited automatically: a person looks at it.
            txn.failure_reason = (
                f"Expected {txn.amount_minor} {txn.currency}; the gateway says {found.amount_minor} {found.currency}."
            )
            _move(session, txn, TxnStatus.AMOUNT_MISMATCH, source, webhook_event_id=webhook_event_id, detail=seen)
            await session.flush()
            return txn
        txn.succeeded_at = now
        _move(session, txn, TxnStatus.SUCCEEDED, source, webhook_event_id=webhook_event_id, detail=seen)
        await session.flush()
        await _record_payment(session, txn, found.bank)
    elif found.status == "failed":
        if txn.status in (TxnStatus.INITIATED, TxnStatus.PENDING):
            txn.failure_reason = found.message or "The payment did not go through."
            _move(session, txn, TxnStatus.FAILED, source, webhook_event_id=webhook_event_id, detail=seen)
    elif found.status == "abandoned":
        # The payer opened the checkout and left. They may still come back
        # until it expires; the sweep closes it after that.
        if txn.status in (TxnStatus.INITIATED, TxnStatus.PENDING) and now >= txn.expires_at:
            _move(session, txn, TxnStatus.ABANDONED, source, webhook_event_id=webhook_event_id, detail=seen)
    elif found.status not in ("reversed",) and txn.status == TxnStatus.INITIATED:
        # ongoing, pending, queued...: under way, e.g. waiting for a MoMo approval.
        _move(session, txn, TxnStatus.PENDING, source, webhook_event_id=webhook_event_id, detail=seen)
    await session.flush()
    return txn


async def _record_payment(session: AsyncSession, txn: PaymentTransaction, bank: str | None) -> Payment:
    """The receipted payment, its ledger credit, and what it pays for."""
    account = await session.get(FeeAccount, txn.fee_account_id)
    assert account is not None
    payer = await session.get(User, txn.initiated_by_user_id)
    shown = txn.card_brand or bank
    payment = Payment(
        receipt_number=await service._number(session, "RECEIPT", service._today().year),
        fee_account_id=account.id,
        student_id=txn.student_id,
        payer_user_id=txn.initiated_by_user_id,
        payer_name=f"{payer.first_name} {payer.last_name}" if payer else "Online payer",
        source=PaymentSource.GATEWAY,
        method=_method(txn.channel_used),
        channel_detail=str(shown)[:60] if shown else None,
        amount_minor=txn.amount_minor,
        currency=txn.currency,
        paid_at=txn.succeeded_at or _now(),
        payment_transaction_id=txn.id,
        status=PaymentStatus.CONFIRMED,
    )
    session.add(payment)
    await session.flush()
    await service._post(
        session, account, LedgerEntryType.PAYMENT, payment.amount_minor,
        f"{payment.receipt_number}: paid online ({str(payment.method).replace('_', ' ').lower()}), {txn.reference}",
        by=None, payment_id=payment.id,
    )
    await service.auto_allocate(session, account.id)
    return payment


# ── What the payer sees ─────────────────────────────────────────────────────


async def payer_status(
    session: AsyncSession, gateway: GatewayFactory, reference: str, user_id: uuid.UUID
) -> schemas.PayerTransactionOut:
    """The payer's page polls this. An open transaction is checked with the
    gateway on the way, so a late webhook never leaves a parent waiting."""
    txn = await session.scalar(
        select(PaymentTransaction).where(PaymentTransaction.reference == reference, PaymentTransaction.initiated_by_user_id == user_id)
    )
    if txn is None:
        raise ProblemError.not_found("That payment")
    if txn.status in (TxnStatus.INITIATED, TxnStatus.PENDING):
        try:
            txn = await settle(session, gateway, txn.id, TxnEventSource.VERIFY_API)
        except GatewayError:
            pass  # still as it was; the next poll, the webhook or the sweep will tell
    receipt = await session.scalar(select(Payment.receipt_number).where(Payment.payment_transaction_id == txn.id))
    names = await service._names(session, {txn.student_id}) if txn.student_id else {}
    return schemas.PayerTransactionOut(
        reference=txn.reference,
        status=str(txn.status),
        amount_minor=txn.amount_minor,
        currency=txn.currency,
        student_ref=refs.encode("stu", txn.student_id) if txn.student_id else None,
        student_name=names.get(txn.student_id, ("", ""))[0] if txn.student_id else None,
        channel_used=txn.channel_used,
        card_brand=txn.card_brand,
        card_last4=txn.card_last4,
        receipt_number=receipt,
        created_at=txn.created_at,
    )


async def browser_return(session: AsyncSession, reference: str) -> str:
    """Notes that the browser came back, and where to send it. Credits NOTHING."""
    txn = await session.scalar(select(PaymentTransaction).where(PaymentTransaction.reference == reference))
    if txn is not None:
        session.add(
            PaymentTransactionEvent(
                payment_transaction_id=txn.id, from_status=txn.status, to_status=txn.status,
                source=TxnEventSource.BROWSER_RETURN, detail={"note": "The payer's browser came back. Never trusted."},
            )
        )
        await session.flush()
    base = get_settings().public_app_url.rstrip("/")
    return f"{base}/payments/result?reference={reference if txn is not None else ''}"


# ── Webhooks ────────────────────────────────────────────────────────────────

#: The headers worth keeping. Never the whole set: proxies add cookies and more.
KEPT_HEADERS = ("content-type", "user-agent", "x-paystack-signature")


async def receive_webhook(
    session: AsyncSession, raw: bytes, headers: dict[str, str], source_ip: str | None
) -> uuid.UUID | None:
    """Stores the delivery before anything else. Returns it for processing,
    or None: a replay, or a signature that did not hold (kept, never processed)."""
    valid = signature_valid(raw, headers.get("x-paystack-signature"), webhook_secret())
    try:
        payload = json.loads(raw)
    except ValueError:
        payload = None
    event_type = payload.get("event") if isinstance(payload, dict) else None
    row = await session.execute(
        insert(WebhookEvent)
        .values(
            provider="PAYSTACK",
            dedupe_key=hashlib.sha256(raw).hexdigest(),
            event_type=str(event_type)[:80] if event_type else None,
            signature_valid=valid,
            source_ip=source_ip,
            headers={k: headers[k] for k in KEPT_HEADERS if k in headers},
            payload=payload if isinstance(payload, dict) else None,
            processing_status=WebhookProcessingStatus.RECEIVED if valid else WebhookProcessingStatus.REJECTED_BAD_SIGNATURE,
            attempts=0,
            updated_at=func.now(),
        )
        .on_conflict_do_nothing(index_elements=["provider", "dedupe_key"])
        .returning(WebhookEvent.id)
    )
    event_id = row.scalar_one_or_none()
    if event_id is None or not valid:
        return None
    return event_id


async def process_webhook(session: AsyncSession, gateway: GatewayFactory, event_id: uuid.UUID) -> None:
    """One stored delivery, acted on: whatever it says, the gateway is asked."""
    event = await session.scalar(select(WebhookEvent).where(WebhookEvent.id == event_id).with_for_update())
    if event is None or event.processing_status != WebhookProcessingStatus.RECEIVED:
        return
    event.attempts += 1
    data = (event.payload or {}).get("data") or {}
    kind = (event.event_type or "").lower()
    if kind.startswith("charge.") and data.get("reference"):
        txn_id = await session.scalar(select(PaymentTransaction.id).where(PaymentTransaction.reference == str(data["reference"])))
        if txn_id is not None:
            await settle(session, gateway, txn_id, TxnEventSource.WEBHOOK, webhook_event_id=event.id)
    elif kind.startswith("refund.") and data.get("id") is not None:
        refund = await session.scalar(select(Refund).where(Refund.provider_refund_reference == str(data["id"])))
        if refund is not None:
            await service.settle_refund(session, gateway, refund)
    event.processing_status = WebhookProcessingStatus.PROCESSED
    event.processed_at = _now()
    await session.flush()


async def process_webhook_later(factory: async_sessionmaker[AsyncSession], gateway: GatewayFactory, event_id: uuid.UUID) -> None:
    """After the 200 has gone back. A failure is written down for the sweep to retry."""
    async with factory() as session:
        try:
            await process_webhook(session, gateway, event_id)
            await session.commit()
        except Exception as error:  # noqa: BLE001 - recorded, and retried by the sweep
            await session.rollback()
            async with factory() as record:
                event = await record.get(WebhookEvent, event_id)
                if event is not None and event.processing_status == WebhookProcessingStatus.RECEIVED:
                    event.attempts += 1
                    event.processing_error = f"{type(error).__name__}: {error}"[:500]
                    await record.commit()


# ── The sweep ───────────────────────────────────────────────────────────────


async def sweep(session: AsyncSession, gateway: GatewayFactory) -> schemas.SweepOut:
    """What a lost webhook would have done: open transactions past their time
    asked about and settled or closed; deliveries not yet processed processed;
    refunds still with the gateway asked about."""
    now = _now()
    out = schemas.SweepOut(checked=0, settled=0, abandoned=0, webhooks=0, refunds=0)
    stale = (
        await session.scalars(
            select(PaymentTransaction.id).where(
                PaymentTransaction.status.in_([TxnStatus.INITIATED, TxnStatus.PENDING]),
                PaymentTransaction.expires_at < now,
            )
        )
    ).all()
    for txn_id in stale:
        out.checked += 1
        try:
            txn = await settle(session, gateway, txn_id, TxnEventSource.RECONCILIATION_JOB)
        except GatewayError:
            continue
        if txn.status == TxnStatus.SUCCEEDED:
            out.settled += 1
        elif txn.status in (TxnStatus.INITIATED, TxnStatus.PENDING):
            _move(session, txn, TxnStatus.ABANDONED, TxnEventSource.RECONCILIATION_JOB, detail={"note": "Expired unpaid"})
            await session.flush()
            out.abandoned += 1
    waiting = (
        await session.scalars(
            select(WebhookEvent.id).where(
                WebhookEvent.processing_status == WebhookProcessingStatus.RECEIVED,
                WebhookEvent.created_at < now - dt.timedelta(minutes=1),
                WebhookEvent.attempts < 10,
            )
        )
    ).all()
    for event_id in waiting:
        try:
            async with session.begin_nested():
                await process_webhook(session, gateway, event_id)
            out.webhooks += 1
        except GatewayError:
            continue
    refunds = (await session.scalars(select(Refund).where(Refund.status == RefundStatus.PROCESSING))).all()
    for refund in refunds:
        try:
            if await service.settle_refund(session, gateway, refund):
                out.refunds += 1
        except GatewayError:
            continue
    return out


# ── For the bursar ──────────────────────────────────────────────────────────


async def list_transactions(
    session: AsyncSession, scope: AccessScope, *, status: TxnStatus | None
) -> list[schemas.TransactionOut]:
    service._require_any(scope, "see online payments")
    stmt = select(PaymentTransaction)
    if status:
        stmt = stmt.where(PaymentTransaction.status == status)
    rows = list((await session.scalars(stmt.order_by(PaymentTransaction.created_at.desc()).limit(200))).all())
    names = await service._names(session, {t.student_id for t in rows if t.student_id})
    people = await service._people(session, {t.initiated_by_user_id for t in rows})
    return [
        schemas.TransactionOut(
            id=t.id,
            reference=t.reference,
            status=str(t.status),
            amount_minor=t.amount_minor,
            currency=t.currency,
            student_id=t.student_id,
            student_name=names.get(t.student_id, ("", ""))[0] if t.student_id else None,
            admission_number=names.get(t.student_id, ("", ""))[1] if t.student_id else None,
            initiated_by_name=people.get(t.initiated_by_user_id, "Someone"),
            channel_used=t.channel_used,
            gateway_message=t.gateway_message,
            failure_reason=t.failure_reason,
            created_at=t.created_at,
            verified_at=t.verified_at,
        )
        for t in rows
    ]
