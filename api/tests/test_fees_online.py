"""Fees, stage 3b: paying online (decision D3), against a stand-in gateway.

The stand-in answers the four calls the real one does (initialize, verify,
refund, fetch_refund) and is told by each test what the payer did. Nothing
in the app is patched: the gateway is swapped where the app asks for it.

The same pupils and price list as test_fees.py; the mother is Ama's.
"""

from __future__ import annotations

import datetime as dt
import hashlib
import hmac
import json
import uuid
from dataclasses import dataclass, field

import pytest
from sqlalchemy import select, text, update
from sqlalchemy.exc import DBAPIError

from app.common import refs
from app.config import get_settings
from app.finance.gateway import Checkout, GatewayError, RefundResult, Verified, get_gateway_factory
from app.main import app as fastapi_app
from app.models.finance import Payment, PaymentTransaction, WebhookEvent
from app.models.identity import User
from app.models.people import StudentGuardian
from tests import test_fees, test_fees_refunds
from tests.conftest import _factory
from tests.test_fees import API, Books, account, bill
from tests.test_fees_discounts import ledger, step_up

books = test_fees.books
officer = test_fees_refunds.officer

SECRET = "sk_test_stand_in_secret_for_the_suite"


@dataclass
class StandIn:
    """What the gateway knows: each checkout's amount, and what the payer did."""

    expected: dict[str, tuple[int, str]] = field(default_factory=dict)
    outcomes: dict[str, Verified] = field(default_factory=dict)
    refunds: dict[str, str] = field(default_factory=dict)
    calls: list[str] = field(default_factory=list)
    down: bool = False

    async def initialize(self, *, reference, email, amount_minor, currency, callback_url, channels, metadata) -> Checkout:
        if self.down:
            raise GatewayError("The payment service could not be reached (ConnectError).")
        self.calls.append(f"initialize {reference} {amount_minor} {currency} {','.join(channels)} {email}")
        self.expected[reference] = (amount_minor, currency)
        return Checkout(authorization_url=f"https://checkout.test/{reference}", access_code=f"AC{len(self.calls)}", reference=reference)

    async def verify(self, reference: str) -> Verified:
        if self.down:
            raise GatewayError("The payment service could not be reached (ConnectError).")
        self.calls.append(f"verify {reference}")
        amount, currency = self.expected.get(reference, (0, "GHS"))
        return self.outcomes.get(reference) or Verified(reference=reference, status="ongoing", amount_minor=amount, currency=currency)

    def paid(self, reference: str, *, status: str = "success", amount: int | None = None, currency: str = "GHS", channel: str = "mobile_money") -> None:
        expected, _ = self.expected[reference]
        self.outcomes[reference] = Verified(
            reference=reference, status=status, amount_minor=expected if amount is None else amount, currency=currency,
            provider_id=str(1000 + len(self.outcomes)), channel=channel, bank="MTN" if channel == "mobile_money" else None,
            card_brand="visa" if channel == "card" else None, card_last4="4081" if channel == "card" else None,
            fee_minor=195, message="Approved",
        )

    async def refund(self, *, reference, amount_minor, currency, note) -> RefundResult:
        refund_id = str(5000 + len(self.refunds))
        self.refunds[refund_id] = "pending"
        self.calls.append(f"refund {reference} {amount_minor}")
        return RefundResult(provider_refund_id=refund_id, status="pending")

    async def fetch_refund(self, provider_refund_id: str) -> RefundResult:
        return RefundResult(provider_refund_id=provider_refund_id, status=self.refunds[provider_refund_id])


@pytest.fixture
def gateway(monkeypatch):
    stand_in = StandIn()
    settings = get_settings()
    monkeypatch.setattr(settings, "paystack_secret_key", SECRET)
    monkeypatch.setattr(settings, "payment_email_domain", "parents.test")
    fastapi_app.dependency_overrides[get_gateway_factory] = lambda: (lambda: stand_in)
    yield stand_in
    fastapi_app.dependency_overrides.pop(get_gateway_factory, None)


async def let_pay(b: Books, *, flagged: bool = True) -> None:
    """The school flags the mother (E4); financial permissions need her 2FA."""
    async with _factory() as session:
        await session.execute(
            update(StudentGuardian).where(StudentGuardian.student_id == b.pupils["Ama"]).values(can_make_payments=flagged)
        )
        mother = await session.scalar(select(StudentGuardian.guardian_user_id).where(StudentGuardian.student_id == b.pupils["Ama"]))
        await session.execute(update(User).where(User.id == mother).values(mfa_enabled=True))
        await session.commit()


def ama(b: Books) -> str:
    return refs.encode("stu", uuid.UUID(b.pupils["Ama"]))


async def start(client, b: Books, key: str = "key-0001", **body):
    return await client.post(
        f"{API}/payments/initiate", headers={**b.mother, "Idempotency-Key": key}, json={"studentRef": ama(b), **body}
    )


def signed(event: dict, secret: str = SECRET) -> tuple[bytes, dict[str, str]]:
    raw = json.dumps(event).encode()
    signature = hmac.new(secret.encode(), raw, hashlib.sha512).hexdigest()
    return raw, {"x-paystack-signature": signature, "content-type": "application/json"}


async def notify(client, event: dict, secret: str = SECRET):
    raw, headers = signed(event, secret)
    return await client.post(f"{API}/webhooks/paystack", content=raw, headers=headers)


async def transaction(reference: str) -> PaymentTransaction:
    async with _factory() as session:
        found = await session.scalar(select(PaymentTransaction).where(PaymentTransaction.reference == reference))
        assert found is not None
        return found


class TestOpeningACheckout:
    async def test_a_flagged_guardian_opens_a_checkout_and_a_double_tap_opens_one(self, client, books, gateway):
        await bill(client, books)
        await let_pay(books)
        first = await start(client, books, channel="MOBILE_MONEY")
        assert first.status_code == 201, first.text
        opened = first.json()
        assert opened["authorizationUrl"] == f"https://checkout.test/{opened['reference']}"
        assert opened["status"] == "INITIATED"
        assert gateway.calls == [f"initialize {opened['reference']} 150000 GHS mobile_money {books_mother_email(books)}"]

        again = await start(client, books, channel="MOBILE_MONEY")
        assert again.json()["reference"] == opened["reference"]
        assert len(gateway.calls) == 1  # the gateway was not asked twice
        different = await start(client, books, amountMinor=1000, channel="MOBILE_MONEY")
        assert different.status_code == 422
        assert different.json()["code"] == "IDEMPOTENCY_KEY_REUSED"

        no_key = await client.post(f"{API}/payments/initiate", headers=books.mother, json={"studentRef": ama(books)})
        assert no_key.status_code == 400

    async def test_only_a_guardian_the_school_flagged_may_pay(self, client, books, gateway):
        await bill(client, books)
        await let_pay(books, flagged=False)
        refused = await start(client, books)
        assert refused.status_code == 403
        assert "school office" in refused.json()["detail"]
        children = (await client.get(f"{API}/me/children", headers=books.mother)).json()["data"]
        assert children[0]["canPayOnline"] is False
        await let_pay(books)
        children = (await client.get(f"{API}/me/children", headers=books.mother)).json()["data"]
        assert children[0]["canPayOnline"] is True

    async def test_never_more_than_is_owed(self, client, books, gateway):
        await let_pay(books)
        assert (await start(client, books)).status_code == 409  # nothing billed yet
        await bill(client, books)
        too_much = await start(client, books, key="key-0002", amountMinor=150001)
        assert too_much.status_code == 422

    async def test_a_gateway_that_does_not_answer_leaves_nothing_behind(self, client, books, gateway):
        await bill(client, books)
        await let_pay(books)
        gateway.down = True
        response = await start(client, books)
        assert response.status_code == 503
        assert response.json()["code"] == "GATEWAY_UNAVAILABLE"
        async with _factory() as session:
            count = await session.scalar(select(PaymentTransaction.id).where(PaymentTransaction.student_id == books.pupils["Ama"]))
            assert count is None


def books_mother_email(b: Books) -> str:
    """The test parent has no email: the gateway gets <number>@<payment domain>."""
    return f"{b.mother_phone.lstrip('+')}@parents.test"


class TestSettling:
    async def test_coming_back_from_the_checkout_credits_nothing(self, client, books, gateway):
        await bill(client, books)
        await let_pay(books)
        reference = (await start(client, books)).json()["reference"]
        gateway.paid(reference)
        back = await client.get(f"{API}/payments/return", params={"reference": reference, "trxref": reference}, follow_redirects=False)
        assert back.status_code == 303
        assert back.headers["location"].endswith(f"/payments/result?reference={reference}")
        assert (await account(client, books, "Ama"))["balanceMinor"] == 150000
        assert str((await transaction(reference)).status) == "INITIATED"
        assert not any(call.startswith("verify") for call in gateway.calls)

    async def test_a_signed_notice_settles_the_payment_once(self, client, books, gateway):
        await bill(client, books)
        await let_pay(books)
        reference = (await start(client, books)).json()["reference"]
        gateway.paid(reference)
        event = {"event": "charge.success", "data": {"reference": reference, "amount": 150000, "status": "success"}}
        assert (await notify(client, event)).status_code == 200
        assert (await notify(client, event)).status_code == 200  # the same delivery again
        assert (await notify(client, {**event, "resent": True})).status_code == 200  # a second, different delivery

        ama_account = await account(client, books, "Ama")
        assert ama_account["balanceMinor"] == 0
        assert ama_account["invoices"][0]["status"] == "PAID"
        online = [p for p in ama_account["payments"] if p["source"] == "GATEWAY"]
        assert len(online) == 1
        assert (online[0]["method"], online[0]["channelDetail"]) == ("MOBILE_MONEY", "MTN")
        assert [e for e in await ledger(client, books, "Ama") if e[0] == "PAYMENT"] == [("PAYMENT", 150000)]
        async with _factory() as session:
            deliveries = (await session.scalars(select(WebhookEvent.processing_status).where(
                WebhookEvent.payload["data"]["reference"].astext == reference
            ))).all()
            assert sorted(str(d) for d in deliveries) == ["PROCESSED", "PROCESSED"]

    async def test_a_bad_signature_is_kept_and_never_acted_on(self, client, books, gateway):
        await bill(client, books)
        await let_pay(books)
        reference = (await start(client, books)).json()["reference"]
        gateway.paid(reference)
        response = await notify(client, {"event": "charge.success", "data": {"reference": reference}}, secret="sk_test_somebody_else")
        assert response.status_code == 200
        assert (await account(client, books, "Ama"))["balanceMinor"] == 150000
        async with _factory() as session:
            stored = await session.scalar(select(WebhookEvent).where(WebhookEvent.payload["data"]["reference"].astext == reference))
            assert (stored.signature_valid, str(stored.processing_status)) == (False, "REJECTED_BAD_SIGNATURE")

    async def test_a_different_amount_is_parked_for_a_person_never_credited(self, client, books, gateway):
        await bill(client, books)
        await let_pay(books)
        reference = (await start(client, books)).json()["reference"]
        gateway.paid(reference, amount=1000)
        await notify(client, {"event": "charge.success", "data": {"reference": reference}})
        assert (await account(client, books, "Ama"))["balanceMinor"] == 150000
        parked = (await client.get(f"{API}/payment-transactions?status=AMOUNT_MISMATCH", headers=books.bursar)).json()["data"]
        assert [t["reference"] for t in parked] == [reference]
        assert "150000" in parked[0]["failureReason"] and "1000" in parked[0]["failureReason"]

    async def test_the_payers_page_settles_it_when_the_notice_is_late(self, client, books, gateway, make_user, sign_in):
        await bill(client, books)
        await let_pay(books)
        reference = (await start(client, books)).json()["reference"]
        path = f"{API}/payments/transactions/{reference}"
        waiting = (await client.get(path, headers=books.mother)).json()
        assert waiting["status"] == "PENDING"  # e.g. approving on the phone

        gateway.paid(reference, channel="card")
        done = (await client.get(path, headers=books.mother)).json()
        assert (done["status"], done["cardBrand"], done["cardLast4"]) == ("SUCCEEDED", "visa", "4081")
        assert done["receiptNumber"].startswith("RCT-")
        assert done["studentRef"] == ama(books)

        other, other_phone = await make_user("PARENT")
        async with _factory() as session:
            await session.execute(update(User).where(User.id == other.id).values(mfa_enabled=True))
            await session.commit()
        assert (await client.get(path, headers=await sign_in(other_phone))).status_code == 404

    async def test_the_sweep_closes_what_expired_and_credits_what_was_paid(self, client, books, gateway):
        await bill(client, books)
        await let_pay(books)
        unpaid = (await start(client, books, key="key-0001", amountMinor=1000)).json()["reference"]
        paid = (await start(client, books, key="key-0002", amountMinor=2000)).json()["reference"]
        gateway.paid(paid)
        async with _factory() as session:
            await session.execute(
                update(PaymentTransaction).where(PaymentTransaction.reference.in_([unpaid, paid]))
                .values(expires_at=dt.datetime.now(dt.UTC) - dt.timedelta(minutes=1))
            )
            await session.commit()
        swept = await client.post(f"{API}/finance/payments/sweep", headers=books.bursar)
        assert swept.status_code == 200, swept.text
        assert (swept.json()["settled"], swept.json()["abandoned"]) == (1, 1)
        assert str((await transaction(unpaid)).status) == "ABANDONED"
        assert (await account(client, books, "Ama"))["balanceMinor"] == 148000

        # The payer finished after all: the gateway's word stands.
        gateway.paid(unpaid)
        await notify(client, {"event": "charge.success", "data": {"reference": unpaid}})
        assert str((await transaction(unpaid)).status) == "SUCCEEDED"
        assert (await account(client, books, "Ama"))["balanceMinor"] == 147000

    async def test_a_notice_that_fails_to_process_is_retried_by_the_sweep(self, client, books, gateway):
        await bill(client, books)
        await let_pay(books)
        reference = (await start(client, books)).json()["reference"]
        gateway.paid(reference)
        gateway.down = True
        await notify(client, {"event": "charge.success", "data": {"reference": reference}})
        async with _factory() as session:
            stored = await session.scalar(select(WebhookEvent).where(WebhookEvent.payload["data"]["reference"].astext == reference))
            assert (str(stored.processing_status), stored.attempts) == ("RECEIVED", 1)
            assert "could not be reached" in stored.processing_error
            await session.execute(
                update(WebhookEvent).where(WebhookEvent.id == stored.id).values(created_at=dt.datetime.now(dt.UTC) - dt.timedelta(minutes=5))
            )
            await session.commit()
        gateway.down = False
        swept = (await client.post(f"{API}/finance/payments/sweep", headers=books.bursar)).json()
        assert swept["webhooks"] == 1
        assert (await account(client, books, "Ama"))["balanceMinor"] == 0


class TestRefundsThroughTheGateway:
    async def test_an_online_payment_goes_back_the_way_it_came(self, client, books, gateway, officer):
        await bill(client, books)
        await let_pay(books)
        reference = (await start(client, books)).json()["reference"]
        gateway.paid(reference)
        await notify(client, {"event": "charge.success", "data": {"reference": reference}})
        online = next(p for p in (await account(client, books, "Ama"))["payments"] if p["source"] == "GATEWAY")

        asked = await client.post(
            f"{API}/refunds", headers=books.bursar,
            json={"paymentId": online["id"], "amountMinor": 50000, "method": "CASH", "reason": "Charged twice"},
        )
        assert asked.status_code == 201, asked.text
        assert asked.json()["method"] == "MOBILE_MONEY"  # the way it came, not cash
        await step_up(client, officer)
        sent = await client.post(f"{API}/refunds/{asked.json()['id']}/approve", headers=officer, json={})
        assert sent.status_code == 200, sent.text
        assert sent.json()["status"] == "PROCESSING"
        assert f"refund {reference} 50000" in gateway.calls
        assert (await account(client, books, "Ama"))["balanceMinor"] == 0  # nothing moves until it has gone

        refund_id = next(iter(gateway.refunds))
        gateway.refunds[refund_id] = "processed"
        await notify(client, {"event": "refund.processed", "data": {"id": int(refund_id), "transaction_reference": reference}})
        after = await account(client, books, "Ama")
        assert after["refunds"][0]["status"] == "COMPLETED"
        assert after["balanceMinor"] == 50000
        assert (await ledger(client, books, "Ama"))[-1] == ("REFUND", 50000)
        assert str((await transaction(reference)).status) == "PARTIALLY_REFUNDED"


class TestTheDatabaseHoldsTheLine:
    async def test_no_column_could_hold_card_details(self):
        async with _factory() as session:
            columns = set(
                (await session.scalars(text(
                    "SELECT column_name FROM information_schema.columns WHERE table_name IN ('payment_transactions', 'payments', 'refunds')"
                ))).all()
            )
        assert not {c for c in columns if any(word in c for word in ("pan", "cvv", "cvc", "pin", "card_number", "expiry", "exp_"))}

    async def test_an_online_payment_needs_its_transaction_to_have_succeeded(self, client, books, gateway):
        await bill(client, books)
        await let_pay(books)
        reference = (await start(client, books)).json()["reference"]
        txn = await transaction(reference)
        async with _factory() as session:
            with pytest.raises(DBAPIError, match="only once its transaction has succeeded"):
                await session.execute(
                    text(
                        "INSERT INTO payments (receipt_number, fee_account_id, student_id, payer_name, source, method, amount_minor, "
                        "currency, paid_at, payment_transaction_id, updated_at) VALUES ('RCT-FORGED', :a, :s, 'Nobody', 'GATEWAY', 'CARD', "
                        "150000, 'GHS', now(), :t, now())"
                    ),
                    {"a": txn.fee_account_id, "s": txn.student_id, "t": txn.id},
                )

    async def test_a_transaction_moves_only_as_the_gateway_says(self, client, books, gateway):
        await bill(client, books)
        await let_pay(books)
        reference = (await start(client, books)).json()["reference"]
        async with _factory() as session:
            with pytest.raises(DBAPIError, match="cannot change"):
                await session.execute(text("UPDATE payment_transactions SET amount_minor = 1 WHERE reference = :r"), {"r": reference})
            await session.rollback()
            with pytest.raises(DBAPIError, match="cannot go from"):
                await session.execute(text("UPDATE payment_transactions SET status = 'REFUNDED' WHERE reference = :r"), {"r": reference})
            await session.rollback()
            with pytest.raises(DBAPIError, match="append-only"):
                await session.execute(text(
                    "DELETE FROM payment_transaction_events WHERE payment_transaction_id IN "
                    "(SELECT id FROM payment_transactions WHERE reference = :r)"
                ), {"r": reference})


class TestGuardians:
    async def test_the_office_says_which_guardian_may_pay(self, client, books):
        listed = await client.get(f"{API}/students/{books.pupils['Ama']}/guardians", headers=books.admin)
        assert listed.status_code == 200, listed.text
        mother = listed.json()["data"][0]
        assert mother["canMakePayments"] is False  # off until the school says so (E4)
        changed = await client.patch(f"{API}/student-guardians/{mother['id']}", headers=books.admin, json={"canMakePayments": True})
        assert changed.status_code == 200, changed.text
        assert changed.json()["canMakePayments"] is True
        # A parent cannot flag themselves.
        refused = await client.patch(f"{API}/student-guardians/{mother['id']}", headers=books.mother, json={"canMakePayments": False})
        assert refused.status_code == 403
        async with _factory() as session:
            assert await session.scalar(select(StudentGuardian.can_make_payments).where(StudentGuardian.id == uuid.UUID(mother["id"])))

    async def test_paying_online_is_off_without_a_key(self, client, books, monkeypatch):
        monkeypatch.setattr(get_settings(), "paystack_secret_key", "")
        await let_pay(books)
        response = await start(client, books)
        assert response.status_code == 409
        assert "not set up" in response.json()["detail"]
        children = (await client.get(f"{API}/me/children", headers=books.mother)).json()["data"]
        assert children[0]["canPayOnline"] is False
        # And the account shows no payment came from anywhere.
        async with _factory() as session:
            assert await session.scalar(select(Payment.id).where(Payment.student_id == books.pupils["Ama"])) is None
