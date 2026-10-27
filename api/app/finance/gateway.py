"""The payment gateway, behind one small interface (decision D3: Paystack).

Four calls, and nothing that ever carries card data:

* ``initialize`` opens a hosted checkout and returns its address. The payer
  types their card or approves the mobile money prompt on the gateway's page,
  never on ours.
* ``verify`` asks the gateway what really happened to a reference. It is the
  ONLY thing that settles a transaction here: a webhook, a poll and the sweep
  all just prompt a verify.
* ``refund`` and ``fetch_refund`` send money back and ask how that went.

Field names follow Paystack's published OpenAPI spec (PaystackOSS/openapi):
amounts are in the currency's smallest unit (pesewas for GHS), a refund names
its transaction by reference. What the spec leaves open, the words Paystack
uses for a refund's status, is read cautiously: anything not plainly done or
failed is treated as still in progress, and the sweep asks again later.

Tests replace the gateway through ``get_gateway``; nothing here is mocked.
"""

from __future__ import annotations

import hashlib
import hmac
import uuid
from dataclasses import dataclass
from collections.abc import Callable
from typing import Protocol

import httpx

from app.config import get_settings
from app.common.problem import ProblemError


class GatewayError(Exception):
    """The gateway could not be reached, or refused the call. Nothing was settled."""


@dataclass(frozen=True)
class Checkout:
    authorization_url: str
    access_code: str
    reference: str


@dataclass(frozen=True)
class Verified:
    """What the gateway says about a reference. ``status`` is its own word:
    success, failed, abandoned, reversed, or something still in progress."""

    reference: str
    status: str
    amount_minor: int
    currency: str
    provider_id: str | None = None
    channel: str | None = None
    card_brand: str | None = None
    card_last4: str | None = None
    bank: str | None = None
    fee_minor: int | None = None
    message: str | None = None
    paid_at: str | None = None


@dataclass(frozen=True)
class RefundResult:
    provider_refund_id: str
    #: processed, failed, or anything else for "not finished yet".
    status: str


class PaymentGateway(Protocol):
    async def initialize(
        self,
        *,
        reference: str,
        email: str,
        amount_minor: int,
        currency: str,
        callback_url: str,
        channels: list[str],
        metadata: dict,
    ) -> Checkout: ...

    async def verify(self, reference: str) -> Verified: ...

    async def refund(self, *, reference: str, amount_minor: int, currency: str, note: str) -> RefundResult: ...

    async def fetch_refund(self, provider_refund_id: str) -> RefundResult: ...


class Paystack:
    """Paystack over HTTPS. Test and live mode differ only by the key."""

    def __init__(self, secret_key: str, base_url: str = "https://api.paystack.co", client: httpx.AsyncClient | None = None):
        self._secret = secret_key
        self._base = base_url.rstrip("/")
        self._client = client

    async def _call(self, method: str, path: str, body: dict | None = None) -> dict:
        headers = {"Authorization": f"Bearer {self._secret}", "Content-Type": "application/json"}
        try:
            if self._client is not None:
                response = await self._client.request(method, f"{self._base}{path}", json=body, headers=headers)
            else:
                async with httpx.AsyncClient(timeout=15.0) as client:
                    response = await client.request(method, f"{self._base}{path}", json=body, headers=headers)
        except httpx.HTTPError as error:
            raise GatewayError(f"The payment service could not be reached ({type(error).__name__}).") from error
        try:
            payload = response.json()
        except ValueError as error:
            raise GatewayError(f"The payment service answered {response.status_code} without JSON.") from error
        if response.status_code >= 400 or not payload.get("status"):
            # The gateway's own message, which never contains the key.
            raise GatewayError(str(payload.get("message") or f"The payment service answered {response.status_code}."))
        return payload.get("data") or {}

    async def initialize(self, *, reference, email, amount_minor, currency, callback_url, channels, metadata) -> Checkout:
        data = await self._call(
            "POST",
            "/transaction/initialize",
            {
                "email": email,
                "amount": amount_minor,
                "currency": currency,
                "reference": reference,
                "callback_url": callback_url,
                "channels": channels,
                "metadata": metadata,
            },
        )
        return Checkout(
            authorization_url=str(data["authorization_url"]),
            access_code=str(data["access_code"]),
            reference=str(data.get("reference") or reference),
        )

    async def verify(self, reference: str) -> Verified:
        data = await self._call("GET", f"/transaction/verify/{reference}")
        authorization = data.get("authorization") or {}
        last4 = authorization.get("last4")
        return Verified(
            reference=str(data.get("reference") or reference),
            status=str(data.get("status") or "").lower(),
            amount_minor=int(data.get("amount") or 0),
            currency=str(data.get("currency") or "").upper(),
            provider_id=str(data["id"]) if data.get("id") is not None else None,
            channel=data.get("channel"),
            card_brand=authorization.get("brand") or authorization.get("card_type"),
            card_last4=last4 if isinstance(last4, str) and len(last4) == 4 and last4.isdigit() else None,
            bank=authorization.get("bank"),
            fee_minor=int(data["fees"]) if data.get("fees") is not None else None,
            message=data.get("gateway_response"),
            paid_at=data.get("paid_at") or data.get("paidAt"),
        )

    async def refund(self, *, reference, amount_minor, currency, note) -> RefundResult:
        data = await self._call(
            "POST", "/refund", {"transaction": reference, "amount": amount_minor, "currency": currency, "merchant_note": note}
        )
        return RefundResult(provider_refund_id=str(data["id"]), status=str(data.get("status") or "").lower())

    async def fetch_refund(self, provider_refund_id: str) -> RefundResult:
        data = await self._call("GET", f"/refund/{provider_refund_id}")
        return RefundResult(provider_refund_id=provider_refund_id, status=str(data.get("status") or "").lower())


def get_gateway() -> PaymentGateway:
    """FastAPI dependency. Refuses, in words, when no key is configured."""
    settings = get_settings()
    if not settings.paystack_secret_key:
        raise ProblemError("STATE_INVALID", "Paying online is not set up for this school yet.")
    return Paystack(settings.paystack_secret_key, settings.paystack_base_url)


def get_gateway_factory() -> Callable[[], PaymentGateway]:
    """FastAPI dependency: how to get the gateway, called only when one is
    needed, so an offline refund works in a school with no gateway set up.
    Tests replace this with their own gateway."""
    return get_gateway


def webhook_secret() -> str:
    settings = get_settings()
    return settings.paystack_webhook_secret or settings.paystack_secret_key


def signature_valid(raw_body: bytes, signature: str | None, secret: str) -> bool:
    """HMAC-SHA512 of the exact bytes received, compared in constant time (API §4.6)."""
    if not secret or not signature:
        return False
    expected = hmac.new(secret.encode(), raw_body, hashlib.sha512).hexdigest()
    return hmac.compare_digest(expected, signature.strip().lower())


def new_reference() -> str:
    """PAY- and 20 hex characters: only what the gateway allows in a reference."""
    return f"PAY-{uuid.uuid4().hex[:20].upper()}"
