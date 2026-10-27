"""Fees, stage 3a: refunds, credits and write-offs, and reversing a payment.

The same three pupils and price list as test_fees.py: Ama (day) 1,500.00,
Kofi (boarder) 2,300.00, Esi (new) 1,700.00. Refunds and adjustments are
asked for by the bursar and approved by a second finance officer (A31).
"""

from __future__ import annotations

import uuid

import pytest
from sqlalchemy import select, text
from sqlalchemy.exc import DBAPIError

from app.common import refs
from app.models.finance import FeeAccount
from tests import test_fees
from tests.conftest import _factory
from tests.test_fees import API, Books, _finance_user, account, bill, pay
from tests.test_fees_discounts import ledger, step_up

#: The same pupils and price list: a fixture, found here by pytest.
books = test_fees.books


@pytest.fixture
async def officer(make_user, sign_in) -> dict[str, str]:
    """A second finance officer: the one who approves."""
    return await _finance_user(make_user, sign_in)


async def receipt(client, b: Books, name: str, amount: int, **over) -> dict:
    response = await pay(client, b, name, amount, **over)
    assert response.status_code == 201, response.text
    return response.json()


async def ask_refund(client, b: Books, payment: dict, amount: int, **over):
    body = {"paymentId": payment["id"], "amountMinor": amount, "method": "CASH", "reason": "Overpaid", **over}
    return await client.post(f"{API}/refunds", headers=b.bursar, json=body)


async def approve(client, path: str, headers: dict[str, str], body: dict | None = None):
    await step_up(client, headers)
    return await client.post(path, headers=headers, json=body if body is not None else None)


class TestRefunds:
    async def test_a_refund_waits_for_somebody_else_who_hands_it_back(self, client, books, officer):
        await bill(client, books)
        paid = await receipt(client, books, "Ama", 200000)  # 500.00 more than the bill
        asked = await ask_refund(client, books, paid, 50000)
        assert asked.status_code == 201, asked.text
        refund = asked.json()
        assert refund["status"] == "REQUESTED"
        assert refund["refundNumber"].startswith("RFD-")
        assert (await account(client, books, "Ama"))["balanceMinor"] == -50000  # nothing moves yet

        own = await approve(client, f"{API}/refunds/{refund['id']}/approve", books.bursar, {})
        assert own.status_code == 403
        assert "somebody else" in own.json()["detail"]

        stale = await client.post(f"{API}/refunds/{refund['id']}/approve", headers=officer, json={})
        assert stale.json()["code"] == "STEP_UP_REQUIRED"
        done = await approve(client, f"{API}/refunds/{refund['id']}/approve", officer, {"paidOutReference": "Cash, office"})
        assert done.status_code == 200, done.text
        assert done.json()["status"] == "COMPLETED"

        ama = await account(client, books, "Ama")
        assert ama["balanceMinor"] == 0
        assert ama["invoices"][0]["status"] == "PAID"
        payment = ama["payments"][0]
        assert (payment["status"], payment["refundedMinor"], payment["unallocatedMinor"]) == ("PARTIALLY_REFUNDED", 50000, 0)
        assert ama["refunds"][0]["approvedByName"]
        assert (await ledger(client, books, "Ama"))[-1] == ("REFUND", 50000)

    async def test_refunding_money_that_paid_a_bill_opens_the_bill_again(self, client, books, officer):
        await bill(client, books)
        paid = await receipt(client, books, "Kofi", 230000)
        refund = (await ask_refund(client, books, paid, 100000, method="MOBILE_MONEY")).json()
        await approve(client, f"{API}/refunds/{refund['id']}/approve", officer, {"paidOutReference": "MoMo 0244"})
        kofi = await account(client, books, "Kofi")
        assert kofi["balanceMinor"] == 100000
        invoice = kofi["invoices"][0]
        assert (invoice["status"], invoice["amountPaidMinor"]) == ("PARTIALLY_PAID", 130000)

    async def test_never_more_than_was_paid_counting_what_is_already_asked(self, client, books):
        paid = await receipt(client, books, "Ama", 20000)
        assert (await ask_refund(client, books, paid, 30000)).status_code == 422
        assert (await ask_refund(client, books, paid, 15000)).status_code == 201
        too_much = await ask_refund(client, books, paid, 10000)
        assert too_much.status_code == 422
        assert "GH₵ 50.00" in too_much.json()["detail"]

    async def test_the_database_refuses_a_refund_beyond_the_payment(self, client, books):
        paid = await receipt(client, books, "Ama", 20000)
        async with _factory() as session:
            with pytest.raises(DBAPIError, match="more than"):
                await session.execute(
                    text(
                        "INSERT INTO refunds (refund_number, payment_id, fee_account_id, amount_minor, currency, reason, method, requested_by, updated_at) "
                        "SELECT 'RFD-TEST', id, fee_account_id, 20001, currency, 'Too much', 'CASH', recorded_by, now() FROM payments WHERE id = :p"
                    ),
                    {"p": paid["id"]},
                )

    async def test_a_turned_down_refund_changes_nothing(self, client, books, officer):
        paid = await receipt(client, books, "Ama", 20000)
        refund = (await ask_refund(client, books, paid, 20000)).json()
        turned = await client.post(f"{API}/refunds/{refund['id']}/reject", headers=officer, json={"reason": "Keep it as credit"})
        assert turned.status_code == 200, turned.text
        assert turned.json()["status"] == "REJECTED"
        assert (await account(client, books, "Ama"))["balanceMinor"] == -20000
        # Turned down, it no longer counts against the payment.
        assert (await ask_refund(client, books, paid, 20000)).status_code == 201

    async def test_what_a_refund_asked_for_cannot_change(self, client, books):
        paid = await receipt(client, books, "Ama", 20000)
        refund = (await ask_refund(client, books, paid, 10000)).json()
        async with _factory() as session:
            with pytest.raises(DBAPIError, match="cannot change"):
                await session.execute(text("UPDATE refunds SET amount_minor = 20000 WHERE id = :id"), {"id": refund["id"]})
            await session.rollback()
            with pytest.raises(DBAPIError, match="cannot be deleted"):
                await session.execute(text("DELETE FROM refunds WHERE id = :id"), {"id": refund["id"]})


class TestCreditsAndWriteOffs:
    async def test_a_write_off_clears_the_bill_and_who_owes(self, client, books, officer):
        await bill(client, books)
        esi = (await account(client, books, "Esi"))["invoices"][0]
        unnamed = await client.post(
            f"{API}/account-adjustments",
            headers=books.bursar,
            json={"studentId": books.pupils["Esi"], "adjustmentType": "WRITE_OFF", "amountMinor": 170000, "reason": "Family left"},
        )
        assert unnamed.status_code == 400  # a write-off says which bill
        asked = await client.post(
            f"{API}/account-adjustments",
            headers=books.bursar,
            json={
                "studentId": books.pupils["Esi"], "adjustmentType": "WRITE_OFF", "amountMinor": 170000,
                "invoiceId": esi["id"], "reason": "Family left the country",
            },
        )
        assert asked.status_code == 201, asked.text
        adjustment = asked.json()
        assert (adjustment["status"], adjustment["invoiceNumber"]) == ("PENDING", esi["invoiceNumber"])
        assert adjustment["adjustmentNumber"].startswith("ADJ-")

        own = await approve(client, f"{API}/account-adjustments/{adjustment['id']}/approve", books.bursar)
        assert own.status_code == 403
        done = await approve(client, f"{API}/account-adjustments/{adjustment['id']}/approve", officer)
        assert done.status_code == 200, done.text

        after = await account(client, books, "Esi")
        assert after["balanceMinor"] == 0
        assert after["invoices"][0]["status"] == "PAID"
        assert (await ledger(client, books, "Esi"))[-1] == ("WRITE_OFF", 170000)
        owing = {d["studentId"] for d in (await client.get(f"{API}/finance/defaulters", headers=books.bursar)).json()["data"]}
        assert books.pupils["Esi"] not in owing

        # Collections tell money received apart from what was written off.
        collected = (await client.get(f"{API}/finance/collections?academicPeriodId={books.period}", headers=books.bursar)).json()
        assert (collected["billedMinor"], collected["collectedMinor"], collected["adjustedMinor"], collected["outstandingMinor"]) == (
            550000, 0, 170000, 380000,
        )

    async def test_a_credit_with_no_bill_pays_the_oldest_like_money(self, client, books, officer):
        await bill(client, books)
        made = (await client.post(
            f"{API}/account-adjustments",
            headers=books.bursar,
            json={"studentId": books.pupils["Ama"], "adjustmentType": "CREDIT", "amountMinor": 50000, "reason": "Overcharged last year"},
        )).json()
        await approve(client, f"{API}/account-adjustments/{made['id']}/approve", officer)
        ama = await account(client, books, "Ama")
        assert ama["balanceMinor"] == 100000
        assert (ama["invoices"][0]["status"], ama["invoices"][0]["amountPaidMinor"]) == ("PARTIALLY_PAID", 50000)
        assert ama["adjustments"][0]["status"] == "APPROVED"
        assert (await ledger(client, books, "Ama"))[-1] == ("ADJUSTMENT_CREDIT", 50000)

    async def test_no_more_than_the_bill_still_owes(self, client, books):
        await bill(client, books)
        await pay(client, books, "Ama", 100000)
        invoice = (await account(client, books, "Ama"))["invoices"][0]
        response = await client.post(
            f"{API}/account-adjustments",
            headers=books.bursar,
            json={"studentId": books.pupils["Ama"], "adjustmentType": "WRITE_OFF", "amountMinor": 60000, "invoiceId": invoice["id"], "reason": "Too much"},
        )
        assert response.status_code == 422
        assert "GH₵ 500.00" in response.json()["detail"]

    async def test_a_charge_is_never_an_adjustment(self, client, books):
        response = await client.post(
            f"{API}/account-adjustments",
            headers=books.bursar,
            json={"studentId": books.pupils["Ama"], "adjustmentType": "DEBIT", "amountMinor": 1000, "reason": "Broken window"},
        )
        assert response.status_code == 400
        async with _factory() as session:
            account_id = await session.scalar(select(FeeAccount.id).where(FeeAccount.student_id == books.pupils["Ama"]))
            if account_id is None:
                await session.execute(text("INSERT INTO fee_accounts (student_id, updated_at) VALUES (:s, now())"), {"s": books.pupils["Ama"]})
                account_id = await session.scalar(select(FeeAccount.id).where(FeeAccount.student_id == books.pupils["Ama"]))
            with pytest.raises(DBAPIError, match="credits_only"):
                await session.execute(
                    text(
                        "INSERT INTO account_adjustments (adjustment_number, fee_account_id, adjustment_type, amount_minor, currency, reason, requested_by, updated_at) "
                        "SELECT 'ADJ-TEST', :a, 'DEBIT', 1000, 'GHS', 'Broken window', id, now() FROM users LIMIT 1"
                    ),
                    {"a": account_id},
                )

    async def test_an_adjustment_pays_nothing_until_approved_and_is_never_rewritten(self, client, books, officer):
        await bill(client, books)
        invoice = (await account(client, books, "Ama"))["invoices"][0]
        waiting = (await client.post(
            f"{API}/account-adjustments",
            headers=books.bursar,
            json={"studentId": books.pupils["Ama"], "adjustmentType": "CREDIT", "amountMinor": 1000, "reason": "Goodwill"},
        )).json()
        async with _factory() as session:
            with pytest.raises(DBAPIError, match="Only an approved credit"):
                await session.execute(
                    text("INSERT INTO payment_allocations (adjustment_id, invoice_id, amount_minor, updated_at) VALUES (:a, :i, 1000, now())"),
                    {"a": waiting["id"], "i": invoice["id"]},
                )
            await session.rollback()
            with pytest.raises(DBAPIError, match="one_source"):
                await session.execute(
                    text("INSERT INTO payment_allocations (invoice_id, amount_minor, updated_at) VALUES (:i, 1000, now())"),
                    {"i": invoice["id"]},
                )
        await approve(client, f"{API}/account-adjustments/{waiting['id']}/approve", officer)
        async with _factory() as session:
            with pytest.raises(DBAPIError, match="cannot change"):
                await session.execute(text("UPDATE account_adjustments SET amount_minor = 99999 WHERE id = :id"), {"id": waiting["id"]})
            await session.rollback()
            with pytest.raises(DBAPIError, match="cannot go from"):
                await session.execute(text("UPDATE account_adjustments SET status = 'PENDING' WHERE id = :id"), {"id": waiting["id"]})


class TestReversal:
    async def test_a_bounced_cheque_is_reversed_and_the_bill_is_owed_again(self, client, books):
        await bill(client, books)
        cheque = await receipt(client, books, "Kofi", 230000, method="CHEQUE", offlineReference="CHQ-001")
        assert (await account(client, books, "Kofi"))["invoices"][0]["status"] == "PAID"

        path = f"{API}/payments/{cheque['id']}/reverse"
        stale = await client.post(path, headers=books.bursar, json={"reason": "Cheque bounced"})
        assert stale.json()["code"] == "STEP_UP_REQUIRED"
        reversed_ = await approve(client, path, books.bursar, {"reason": "Cheque bounced"})
        assert reversed_.status_code == 200, reversed_.text
        assert (reversed_.json()["status"], reversed_.json()["unallocatedMinor"]) == ("REVERSED", 0)

        kofi = await account(client, books, "Kofi")
        assert kofi["balanceMinor"] == 230000
        assert kofi["invoices"][0]["status"] == "ISSUED"
        assert (await ledger(client, books, "Kofi"))[-1] == ("PAYMENT_REVERSAL", 230000)
        again = await client.post(path, headers=books.bursar, json={"reason": "Twice"})
        assert again.status_code == 409
        # Reversed, it cannot be refunded either.
        assert (await ask_refund(client, books, cheque, 1000)).status_code == 409

        async with _factory() as session:
            with pytest.raises(DBAPIError, match="stays reversed"):
                await session.execute(text("UPDATE payments SET status = 'CONFIRMED' WHERE id = :id"), {"id": cheque["id"]})

    async def test_a_parent_sees_a_reversed_payment_for_what_it_is(self, client, books):
        await bill(client, books)
        cheque = await receipt(client, books, "Ama", 50000, method="CHEQUE", offlineReference="CHQ-002")
        await approve(client, f"{API}/payments/{cheque['id']}/reverse", books.bursar, {"reason": "Cheque bounced"})
        ref = refs.encode("stu", uuid.UUID(books.pupils["Ama"]))
        body = (await client.get(f"{API}/me/children/{ref}/fees", headers=books.mother)).json()
        assert body["balanceMinor"] == 150000
        assert body["payments"][0]["status"] == "REVERSED"

    async def test_a_payment_with_a_refund_cannot_also_be_reversed(self, client, books):
        paid = await receipt(client, books, "Ama", 20000, method="CHEQUE", offlineReference="CHQ-003")
        await ask_refund(client, books, paid, 5000)
        response = await approve(client, f"{API}/payments/{paid['id']}/reverse", books.bursar, {"reason": "Bounced"})
        assert response.status_code == 409
