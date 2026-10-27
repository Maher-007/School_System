"""Fees, stage 1: the price list, bills, the ledger, offline payments.

Three pupils in one class: Ama (day), Kofi (boarder), Esi (admitted this
year, so "new"). The price list for their level:

    Tuition     GH₵ 1,500.00  every term      everyone
    Boarding    GH₵   800.00  every term      boarders
    Admission   GH₵   200.00  once            new pupils
    Excursion   GH₵    50.00  every term      optional, not billed until opted in

So: Ama 1,500.00; Kofi 2,300.00; Esi 1,700.00.
"""

from __future__ import annotations

import datetime as dt
import re
import uuid
from dataclasses import dataclass

import pytest
import pytest_asyncio
from sqlalchemy import select, text, update
from sqlalchemy.exc import DBAPIError

from app.common import refs
from app.models.academic import AcademicYear
from app.models.enums import BoardingStatus
from app.models.finance import FeeAccount, LedgerEntry
from app.models.identity import User
from app.models.people import Student
from tests.conftest import TEST_PASSWORD, _factory

API = "/api/v1"
UUID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")


@dataclass
class Books:
    bursar: dict[str, str]
    admin: dict[str, str]
    mother: dict[str, str]
    esi: dict[str, str]
    period: str
    level: str
    class_id: str
    pupils: dict[str, str]
    categories: dict[str, str]
    mother_phone: str = ""


async def _finance_user(make_user, sign_in) -> dict[str, str]:
    """Financial permissions need two-factor sign-in on the account."""
    user, phone = await make_user("SUPERADMIN")
    async with _factory() as session:
        await session.execute(update(User).where(User.id == user.id).values(mfa_enabled=True))
        await session.commit()
    return await sign_in(phone)


@pytest_asyncio.fixture
async def books(client, make_user, sign_in, world) -> Books:
    level = await world.level()
    t = await world.teaching(level)
    class_id = await world.class_group(t)
    esi_user, esi_phone = await make_user("STUDENT")
    pupils = {name: await world.student(level, name) for name in ("Ama", "Kofi")}
    pupils["Esi"] = await world.student(level, "Esi", user_id=esi_user.id)
    for pupil in pupils.values():
        await world.add_to_class(class_id, pupil, t)
    async with _factory() as session:
        year = await session.get(AcademicYear, t.academic_year_id)
        await session.execute(update(Student).where(Student.id == pupils["Kofi"]).values(boarding_status=BoardingStatus.BOARDER))
        await session.execute(update(Student).where(Student.id == pupils["Esi"]).values(admission_date=year.start_date))
        await session.execute(update(Student).where(Student.id.in_([pupils["Ama"], pupils["Kofi"]])).values(admission_date=year.start_date - dt.timedelta(days=400)))
        await session.commit()

    bursar = await _finance_user(make_user, sign_in)
    _, admin_phone = await make_user("ADMIN")
    mother, mother_phone = await make_user("PARENT")
    await world.link_guardian(mother.id, pupils["Ama"])

    listed = await client.get(f"{API}/fee-categories", headers=bursar)
    assert listed.status_code == 200, listed.text
    categories = {c["code"]: c["id"] for c in listed.json()["data"]}
    for body in (
        {"feeCategoryId": categories["TUITION"], "name": "Tuition", "amountMinor": 150000, "frequency": "PER_PERIOD"},
        {"feeCategoryId": categories["BOARDING"], "name": "Boarding", "amountMinor": 80000, "frequency": "PER_PERIOD", "boardingApplicability": "BOARDERS"},
        {"feeCategoryId": categories["ADMISSION"], "name": "Admission", "amountMinor": 20000, "frequency": "ONE_TIME", "newStudentsOnly": True},
        {"feeCategoryId": categories["EXCURSION"], "name": "Excursion", "amountMinor": 5000, "frequency": "PER_PERIOD", "isMandatory": False},
    ):
        created = await client.post(f"{API}/fee-items", headers=bursar, json={**body, "levelId": str(level)})
        assert created.status_code == 201, created.text

    return Books(
        bursar=bursar,
        admin=await sign_in(admin_phone),
        mother=await sign_in(mother_phone),
        esi=await sign_in(esi_phone),
        period=str(t.academic_period_id),
        level=str(level),
        class_id=str(class_id),
        pupils={k: str(v) for k, v in pupils.items()},
        categories=categories,
        mother_phone=mother_phone,
    )


async def bill(client, b: Books, *, issue: bool = True) -> dict:
    body = {"academicPeriodId": b.period, "classGroupId": b.class_id}
    made = await client.post(f"{API}/invoices/generate", headers=b.bursar, json={**body, "dryRun": False})
    assert made.status_code == 200, made.text
    if issue:
        due = (dt.date.today() + dt.timedelta(days=30)).isoformat()
        issued = await client.post(f"{API}/invoices/issue", headers=b.bursar, json={**body, "dueDate": due})
        assert issued.status_code == 200, issued.text
        return issued.json()
    return made.json()


async def account(client, b: Books, name: str) -> dict:
    response = await client.get(f"{API}/fee-accounts/{b.pupils[name]}", headers=b.bursar)
    assert response.status_code == 200, response.text
    return response.json()


async def pay(client, b: Books, name: str, amount: int, **over):
    body = {"studentId": b.pupils[name], "amountMinor": amount, "method": "CASH", "payerName": "A parent", **over}
    return await client.post(f"{API}/payments/offline", headers=b.bursar, json=body)


class TestBilling:
    async def test_a_dry_run_shows_each_pupils_bill_and_changes_nothing(self, client, books):
        response = await client.post(
            f"{API}/invoices/generate",
            headers=books.bursar,
            json={"academicPeriodId": books.period, "classGroupId": books.class_id},
        )
        assert response.status_code == 200, response.text
        body = response.json()
        assert body["dryRun"] is True
        totals = {b["studentId"]: b["totalMinor"] for b in body["bills"]}
        assert totals == {books.pupils["Ama"]: 150000, books.pupils["Kofi"]: 230000, books.pupils["Esi"]: 170000}
        assert body["totalMinor"] == 550000
        # The optional excursion is listed but not charged until opted in.
        ama = next(b for b in body["bills"] if b["studentId"] == books.pupils["Ama"])
        assert {(line["description"], line["isMandatory"]) for line in ama["lines"]} == {("Tuition", True), ("Excursion", False)}
        listed = await client.get(f"{API}/invoices?academicPeriodId={books.period}", headers=books.bursar)
        assert listed.json()["data"] == []

    async def test_issuing_numbers_freezes_and_charges_each_bill(self, client, books):
        issued = await bill(client, books)
        assert issued == {"issued": 3, "totalMinor": 550000}

        kofi = await account(client, books, "Kofi")
        assert kofi["balanceMinor"] == 230000
        invoice = kofi["invoices"][0]
        assert re.fullmatch(rf"INV-{dt.date.today().year}-\d{{6}}", invoice["invoiceNumber"])
        assert invoice["status"] == "ISSUED"
        assert [i["amountMinor"] for i in invoice["instalments"]] == [230000]

        numbers = sorted(
            int(i["invoiceNumber"][-6:])
            for i in (await client.get(f"{API}/invoices?academicPeriodId={books.period}", headers=books.bursar)).json()["data"]
        )
        assert numbers == list(range(numbers[0], numbers[0] + 3))  # gap-free

        ledger = (await client.get(f"{API}/fee-accounts/{books.pupils['Kofi']}/ledger", headers=books.bursar)).json()["data"]
        assert [(e["entryNumber"], e["entryType"], e["amountMinor"], e["balanceAfterMinor"]) for e in ledger] == [
            (1, "INVOICE_CHARGE", 150000, 150000),
            (2, "INVOICE_CHARGE", 80000, 230000),
        ]

    async def test_a_term_is_billed_once(self, client, books):
        await bill(client, books)
        again = await client.post(
            f"{API}/invoices/generate",
            headers=books.bursar,
            json={"academicPeriodId": books.period, "classGroupId": books.class_id},
        )
        assert again.json()["bills"] == []
        assert {s["reason"] for s in again.json()["skipped"]} == {"Already billed for this term"}

    async def test_a_price_on_issued_bills_cannot_change(self, client, books):
        items = (await client.get(f"{API}/fee-items?academicPeriodId={books.period}", headers=books.bursar)).json()["data"]
        tuition = next(i for i in items if i["name"] == "Tuition")
        before = await client.patch(f"{API}/fee-items/{tuition['id']}", headers=books.bursar, json={"amountMinor": 160000})
        assert before.status_code == 200, before.text  # no bill uses it yet

        await bill(client, books)
        after = await client.patch(f"{API}/fee-items/{tuition['id']}", headers=books.bursar, json={"amountMinor": 170000})
        assert after.status_code == 409
        assert "new fee" in after.json()["detail"]


class TestPayments:
    async def test_a_payment_credits_once_and_pays_the_oldest_bill_first(self, client, books):
        await bill(client, books)
        response = await pay(client, books, "Kofi", 100000)
        assert response.status_code == 201, response.text
        receipt = response.json()
        assert re.fullmatch(rf"RCT-{dt.date.today().year}-\d{{6}}", receipt["receiptNumber"])
        assert receipt["allocations"][0]["amountMinor"] == 100000
        assert receipt["unallocatedMinor"] == 0
        assert receipt["balanceAfterMinor"] == 130000

        kofi = await account(client, books, "Kofi")
        assert kofi["balanceMinor"] == 130000
        assert kofi["invoices"][0]["status"] == "PARTIALLY_PAID"
        assert kofi["invoices"][0]["amountPaidMinor"] == 100000

    async def test_paying_more_than_owed_leaves_credit(self, client, books):
        await bill(client, books)
        receipt = (await pay(client, books, "Ama", 200000)).json()
        assert receipt["unallocatedMinor"] == 50000
        ama = await account(client, books, "Ama")
        assert ama["balanceMinor"] == -50000
        assert ama["invoices"][0]["status"] == "PAID"

    async def test_credit_pays_the_next_bill_as_soon_as_it_is_issued(self, client, books):
        await pay(client, books, "Ama", 50000)  # paid before any bill exists
        await bill(client, books)
        ama = await account(client, books, "Ama")
        assert ama["invoices"][0]["amountPaidMinor"] == 50000
        assert ama["balanceMinor"] == 100000

    async def test_the_same_slip_cannot_be_recorded_twice_nor_burn_a_number(self, client, books):
        first = await pay(client, books, "Ama", 1000, method="BANK_TRANSFER", offlineReference="SLIP-77")
        assert first.status_code == 201, first.text
        again = await pay(client, books, "Ama", 1000, method="BANK_TRANSFER", offlineReference="SLIP-77")
        assert again.status_code == 409
        nxt = await pay(client, books, "Ama", 1000)
        # The refused payment rolled back, and its receipt number with it.
        assert int(nxt.json()["receiptNumber"][-6:]) == int(first.json()["receiptNumber"][-6:]) + 1

    async def test_anything_but_cash_needs_its_reference(self, client, books):
        response = await pay(client, books, "Ama", 1000, method="CHEQUE")
        assert response.status_code == 400

    async def test_a_payment_is_dated_with_its_timezone_and_never_ahead(self, client, books):
        assert (await pay(client, books, "Ama", 1000, paidAt="2026-10-01T09:00:00")).status_code == 400
        ahead = (dt.datetime.now(dt.UTC) + dt.timedelta(days=2)).isoformat()
        assert (await pay(client, books, "Ama", 1000, paidAt=ahead)).status_code == 422
        earlier = await pay(client, books, "Ama", 1000, paidAt="2026-10-01T09:00:00+00:00")
        assert earlier.status_code == 201, earlier.text
        assert earlier.json()["paidAt"].startswith("2026-10-01T09:00:00")


class TestVoiding:
    async def test_voiding_needs_a_fresh_step_up_and_turns_payments_into_credit(self, client, books):
        await bill(client, books)
        await pay(client, books, "Ama", 50000)
        invoice = (await account(client, books, "Ama"))["invoices"][0]

        refused = await client.post(f"{API}/invoices/{invoice['id']}/void", headers=books.bursar, json={"reason": "Wrong class"})
        assert refused.status_code == 403
        assert refused.json()["code"] == "STEP_UP_REQUIRED"

        stepped = await client.post(
            f"{API}/auth/step-up", headers=books.bursar, json={"method": "PASSWORD", "password": TEST_PASSWORD}
        )
        assert stepped.status_code == 200, stepped.text
        voided = await client.post(f"{API}/invoices/{invoice['id']}/void", headers=books.bursar, json={"reason": "Wrong class"})
        assert voided.status_code == 200, voided.text
        assert voided.json()["status"] == "VOID"

        ama = await account(client, books, "Ama")
        assert ama["balanceMinor"] == -50000  # the payment stands, now as credit
        assert ama["payments"][0]["unallocatedMinor"] == 50000
        ledger = (await client.get(f"{API}/fee-accounts/{books.pupils['Ama']}/ledger", headers=books.bursar)).json()["data"]
        assert [e["entryType"] for e in ledger] == ["INVOICE_CHARGE", "PAYMENT", "INVOICE_VOID"]


class TestTheDatabaseKeepsTheBooks:
    async def test_the_ledger_cannot_be_edited_or_trimmed(self, client, books):
        await bill(client, books)
        async with _factory() as session:
            with pytest.raises(DBAPIError, match="append-only"):
                await session.execute(update(LedgerEntry).values(amount_minor=1))
            await session.rollback()
            with pytest.raises(DBAPIError, match="append-only"):
                await session.execute(text("DELETE FROM ledger_entries"))

    async def test_an_entry_is_numbered_balanced_and_chained_whatever_is_sent(self, client, books):
        await bill(client, books)
        async with _factory() as session:
            account_row = await session.scalar(select(FeeAccount).where(FeeAccount.student_id == books.pupils["Ama"]))
            await session.execute(
                text(
                    "INSERT INTO ledger_entries (fee_account_id, entry_number, entry_type, direction, amount_minor, "
                    "currency, balance_after_minor, description, effective_date, entry_hash) "
                    "VALUES (:a, 999, 'INVOICE_VOID', 'CREDIT', 100, 'GHS', -12345, 'test', current_date, '\\x00')"
                ),
                {"a": account_row.id},
            )
            entry = (await session.execute(
                text("SELECT entry_number, balance_after_minor FROM ledger_entries WHERE fee_account_id = :a ORDER BY entry_number DESC LIMIT 1"),
                {"a": account_row.id},
            )).one()
            assert tuple(entry) == (2, 149900)
            await session.rollback()

    async def test_an_issued_bill_cannot_be_changed(self, client, books):
        await bill(client, books)
        async with _factory() as session:
            with pytest.raises(DBAPIError, match="has been issued"):
                await session.execute(
                    text("UPDATE invoices SET subtotal_minor = 1, total_minor = 1 WHERE student_id = :s"),
                    {"s": books.pupils["Ama"]},
                )

    async def test_reconciliation_finds_nothing_wrong_until_something_is(self, client, books):
        await bill(client, books)
        await pay(client, books, "Kofi", 30000)
        async with _factory() as session:
            account_row = await session.scalar(select(FeeAccount).where(FeeAccount.student_id == books.pupils["Kofi"]))
        clean = await client.get(f"{API}/finance/reconciliation", headers=books.bursar)
        assert clean.status_code == 200, clean.text
        assert not [p for p in clean.json()["problems"] if str(account_row.id) in p]

        async with _factory() as session:
            await session.execute(text("ALTER TABLE ledger_entries DISABLE TRIGGER ledger_entries_append_only"))
            await session.execute(
                text("UPDATE ledger_entries SET amount_minor = 1 WHERE fee_account_id = :a AND entry_number = 1"),
                {"a": account_row.id},
            )
            await session.execute(text("ALTER TABLE ledger_entries ENABLE TRIGGER ledger_entries_append_only"))
            await session.commit()
        tampered = (await client.get(f"{API}/finance/reconciliation", headers=books.bursar)).json()["problems"]
        assert any(str(account_row.id) in p and "altered" in p for p in tampered)


class TestReports:
    async def test_collections_and_defaulters(self, client, books):
        await bill(client, books)
        await pay(client, books, "Kofi", 230000)
        await pay(client, books, "Ama", 50000)
        collections = (await client.get(f"{API}/finance/collections?academicPeriodId={books.period}", headers=books.bursar)).json()
        assert (collections["billedMinor"], collections["collectedMinor"], collections["outstandingMinor"]) == (550000, 280000, 270000)

        owing = {d["studentId"]: d["balanceMinor"] for d in (await client.get(f"{API}/finance/defaulters", headers=books.bursar)).json()["data"]}
        assert owing[books.pupils["Ama"]] == 100000
        assert owing[books.pupils["Esi"]] == 170000
        assert books.pupils["Kofi"] not in owing


class TestWhoMaySee:
    async def test_a_parent_sees_their_childs_fees_by_reference_only(self, client, books):
        await bill(client, books)
        await pay(client, books, "Ama", 50000)
        ref = refs.encode("stu", uuid.UUID(books.pupils["Ama"]))
        response = await client.get(f"{API}/me/children/{ref}/fees", headers=books.mother)
        assert response.status_code == 200, response.text
        body = response.json()
        assert body["balanceMinor"] == 100000
        assert body["invoices"][0]["ref"].startswith("inv_")
        assert body["payments"][0]["receiptNumber"].startswith("RCT-")
        assert not UUID.search(response.text)

        other = refs.encode("stu", uuid.UUID(books.pupils["Kofi"]))
        assert (await client.get(f"{API}/me/children/{other}/fees", headers=books.mother)).status_code == 404

    async def test_a_pupil_sees_their_own_fees(self, client, books):
        await bill(client, books)
        response = await client.get(f"{API}/me/fees", headers=books.esi)
        assert response.status_code == 200, response.text
        body = response.json()
        assert body["balanceMinor"] == 170000
        charged = {line["description"]: line["optedIn"] for line in body["invoices"][0]["lines"]}
        assert charged == {"Tuition": True, "Admission": True, "Excursion": False}
        assert not UUID.search(response.text)

    async def test_an_administrator_reads_but_does_not_take_money(self, client, books):
        await bill(client, books)
        assert (await client.get(f"{API}/invoices?academicPeriodId={books.period}", headers=books.admin)).status_code == 200
        response = await client.post(
            f"{API}/payments/offline",
            headers=books.admin,
            json={"studentId": books.pupils["Ama"], "amountMinor": 100, "method": "CASH", "payerName": "Someone"},
        )
        assert response.status_code == 403

    async def test_money_needs_two_factor_sign_in(self, client, books, make_user, sign_in):
        _, phone = await make_user("SUPERADMIN")
        response = await client.get(f"{API}/fee-categories", headers=await sign_in(phone))
        assert response.status_code == 403
        assert response.json()["code"] == "MFA_ENROLMENT_REQUIRED"
