"""Online payments — 02-api-surface.md §4.6, §20.2, §27, stage 3b.

Two routes here are public by design, and neither can credit anything:

* ``GET /payments/return`` is where the gateway sends the payer's browser
  back. It notes the visit and redirects to the result page. Anyone could
  call it with any reference; it changes nothing.
* ``POST /webhooks/paystack`` takes the gateway's signed notice. The raw
  bytes are checked against the signature and stored before anything else;
  the reply goes back at once and the work happens after, by asking the
  gateway's verify API, never by believing the notice.
"""

from __future__ import annotations

from typing import Annotated, Literal

from fastapi import APIRouter, BackgroundTasks, Depends, Header, Path, Query, Request, status
from fastapi.responses import RedirectResponse
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.auth.dependencies import IdentityDep, SessionDep, require_permission
from app.auth.scope import AccessScope
from app.common.schemas import DataList
from app.db import get_session_factory
from app.finance import online, schemas
from app.finance.gateway import get_gateway_factory
from app.models.enums import AccessCondition, TxnStatus

router = APIRouter(tags=["online payments"])

GatewayDep = Annotated[online.GatewayFactory, Depends(get_gateway_factory)]
PayScope = Annotated[AccessScope, Depends(require_permission("fees.pay", AccessCondition.LINKED_CHILD))]
ReportScope = Annotated[AccessScope, Depends(require_permission("finance.reports.read", AccessCondition.ANY_IN_SCOPE))]


@router.post("/payments/initiate", status_code=status.HTTP_201_CREATED)
async def initiate(
    body: schemas.InitiatePayment,
    request: Request,
    session: SessionDep,
    identity: IdentityDep,
    scope: PayScope,
    gateway: GatewayDep,
    idempotency_key: Annotated[str, Header(alias="Idempotency-Key", min_length=8, max_length=100)],
) -> schemas.InitiatedOut:
    """Opens a checkout on the gateway's own page. The same Idempotency-Key
    again returns the same transaction: a double tap pays once."""
    return await online.initiate(
        session,
        scope,
        gateway,
        body,
        user_id=identity.user_id,
        idempotency_key=idempotency_key,
        client_ip=request.client.host if request.client else None,
        user_agent=request.headers.get("user-agent"),
    )


@router.get("/payments/transactions/{reference}")
async def transaction_status(
    reference: Annotated[str, Path(min_length=4, max_length=40)],
    session: SessionDep,
    identity: IdentityDep,
    scope: PayScope,
    gateway: GatewayDep,
) -> schemas.PayerTransactionOut:
    """For the payer's page to poll. Only the payer's own transactions."""
    return await online.payer_status(session, gateway, reference, identity.user_id)


@router.get("/payments/return", status_code=status.HTTP_303_SEE_OTHER, response_class=RedirectResponse)
async def browser_return(
    session: SessionDep,
    reference: Annotated[str, Query(max_length=40)] = "",
) -> RedirectResponse:
    """Where the gateway sends the browser back. Records the visit; CREDITS NOTHING."""
    return RedirectResponse(await online.browser_return(session, reference), status_code=status.HTTP_303_SEE_OTHER)


@router.post("/webhooks/paystack")
async def paystack_webhook(
    request: Request,
    background: BackgroundTasks,
    session: SessionDep,
    gateway: GatewayDep,
    factory: Annotated[async_sessionmaker[AsyncSession], Depends(get_session_factory)],
) -> schemas.WebhookReceived:
    """Stored, answered at once, processed after (§4.6). A bad signature is
    kept and never processed; a replay is answered and ignored."""
    raw = await request.body()
    event_id = await online.receive_webhook(
        session,
        raw,
        {k.lower(): v for k, v in request.headers.items()},
        request.client.host if request.client else None,
    )
    if event_id is not None:
        # Runs once the response has gone, and so after this request's commit.
        background.add_task(online.process_webhook_later, factory, gateway, event_id)
    return schemas.WebhookReceived(received=True)


@router.get("/payment-transactions")
async def list_transactions(
    session: SessionDep,
    scope: ReportScope,
    txn_status: Annotated[
        Literal[
            "INITIATED", "PENDING", "SUCCEEDED", "FAILED", "ABANDONED", "CANCELLED",
            "AMOUNT_MISMATCH", "REVERSED", "REFUNDED", "PARTIALLY_REFUNDED",
        ] | None,
        Query(alias="status"),
    ] = None,
) -> DataList[schemas.TransactionOut]:
    return DataList(data=await online.list_transactions(session, scope, status=TxnStatus(txn_status) if txn_status else None))


@router.post("/finance/payments/sweep")
async def sweep(session: SessionDep, scope: ReportScope, gateway: GatewayDep) -> schemas.SweepOut:
    """What a lost webhook would have done. Safe to run at any time, as often as wanted."""
    scope.require(AccessCondition.ANY_IN_SCOPE, "check online payments")
    return await online.sweep(session, gateway)
