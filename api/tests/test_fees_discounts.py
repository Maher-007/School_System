"""Fees, stage 2: discounts and scholarships, and instalment plans.

The same three pupils and price list as test_fees.py: Ama (day) 1,500.00,
Kofi (boarder) 2,300.00, Esi (new) 1,700.00. Discounts are asked for by the
bursar and approved by a second finance officer (A31).
"""

from __future__ import annotations

import datetime as dt

import pytest
from sqlalchemy import select, text
from sqlalchemy.exc import DBAPIError

from app.models.finance import FeeAccount, Invoice
from tests.conftest import TEST_PASSWORD, _factory
from tests import test_fees
from tests.test_fees import API, Books, _finance_user, account, bill, pay

#: The same pupils and price list: a fixture, found here by pytest.
books = test_fees.books


async def step_up(client, headers) -> None:
    response = await client.post(f"{API}/auth/step-up", headers=headers, json={"method": "PASSWORD", "password": TEST_PASSWORD})
    assert response.status_code == 200, response.text


async def scheme(client, b: Books, **body) -> dict:
    payload = {"name": "Scholarship", "kind": "SCHOLARSHIP", "calcMethod": "PERCENT", "percentBp": 5000, **body}
    response = await client.post(f"{API}/discount-schemes", headers=b.bursar, json=payload)
    assert response.status_code == 201, response.text
    return response.json()


async def award(client, b: Books, name: str, scheme_id: str, approver: dict[str, str] | None = None, **body) -> dict:
    """Asked for by the bursar; approved by `approver` (after their step-up) when given."""
    payload = {
        "studentId": b.pupils[name],
        "discountSchemeId": scheme_id,
        "validFromPeriodId": b.period,
        "reason": "Top of the entrance exam",
        **body,
    }
    response = await client.post(f"{API}/student-discount-awards", headers=b.bursar, json=payload)
    assert response.status_code == 201, response.text
    made = response.json()
    if approver is None:
        return made
    await step_up(client, approver)
    approved = await client.post(f"{API}/student-discount-awards/{made['id']}/approve", headers=approver)
    assert approved.status_code == 200, approved.text
    return approved.json()


async def preview(client, b: Books) -> dict[str, dict]:
    response = await client.post(
        f"{API}/invoices/generate", headers=b.bursar, json={"academicPeriodId": b.period, "classGroupId": b.class_id}
    )
    assert response.status_code == 200, response.text
    return {bill["studentId"]: bill for bill in response.json()["bills"]}


async def ledger(client, b: Books, name: str) -> list[tuple[str, int]]:
    rows = (await client.get(f"{API}/fee-accounts/{b.pupils[name]}/ledger", headers=b.bursar)).json()["data"]
    return [(e["entryType"], e["amountMinor"]) for e in rows]


@pytest.fixture
async def officer(make_user, sign_in) -> dict[str, str]:
    """A second finance officer: the one who approves."""
    return await _finance_user(make_user, sign_in)


class TestTwoPeople:
    async def test_an_award_waits_for_somebody_else_and_a_fresh_check(self, client, books, officer):
        tuition_only = await scheme(client, books, feeCategoryIds=[books.categories["TUITION"]])
        asked = await award(client, books, "Kofi", tuition_only["id"])
        assert asked["status"] == "PENDING"
        assert asked["percentBp"] == 5000

        # Not by whoever asked, even freshly confirmed.
        await step_up(client, books.bursar)
        own = await client.post(f"{API}/student-discount-awards/{asked['id']}/approve", headers=books.bursar)
        assert own.status_code == 403
        assert "somebody else" in own.json()["detail"]

        # Somebody else, but only after confirming it is them.
        stale = await client.post(f"{API}/student-discount-awards/{asked['id']}/approve", headers=officer)
        assert stale.status_code == 403
        assert stale.json()["code"] == "STEP_UP_REQUIRED"
        await step_up(client, officer)
        approved = await client.post(f"{API}/student-discount-awards/{asked['id']}/approve", headers=officer)
        assert approved.status_code == 200, approved.text
        assert approved.json()["status"] == "APPROVED"
        assert approved.json()["approvedByName"]

    async def test_a_waiting_or_revoked_award_takes_nothing_off(self, client, books, officer):
        everything = await scheme(client, books)
        await award(client, books, "Ama", everything["id"])  # never approved
        kofi = await award(client, books, "Kofi", everything["id"], officer)
        revoked = await client.post(
            f"{API}/student-discount-awards/{kofi['id']}/revoke", headers=books.bursar, json={"reason": "Left the scheme"}
        )
        assert revoked.json()["status"] == "REVOKED"

        bills = await preview(client, books)
        assert bills[books.pupils["Ama"]]["discountMinor"] == 0
        assert bills[books.pupils["Kofi"]]["discountMinor"] == 0

    async def test_a_pupil_holds_a_scheme_once(self, client, books):
        everything = await scheme(client, books)
        await award(client, books, "Ama", everything["id"])
        again = await client.post(
            f"{API}/student-discount-awards",
            headers=books.bursar,
            json={"studentId": books.pupils["Ama"], "discountSchemeId": everything["id"], "validFromPeriodId": books.period, "reason": "Again"},
        )
        assert again.status_code == 409

    async def test_an_override_is_the_same_kind_of_value_as_the_scheme(self, client, books):
        half = await scheme(client, books)
        response = await client.post(
            f"{API}/student-discount-awards",
            headers=books.bursar,
            json={
                "studentId": books.pupils["Ama"], "discountSchemeId": half["id"], "validFromPeriodId": books.period,
                "overrideAmountMinor": 1000, "reason": "Wrong kind",
            },
        )
        assert response.status_code == 422

    async def test_without_the_permission_there_is_nothing_to_see(self, client, books):
        assert (await client.get(f"{API}/discount-schemes", headers=books.admin)).status_code == 403


class TestOnTheBill:
    async def test_a_scholarship_on_tuition_is_charged_then_credited(self, client, books, officer):
        tuition_only = await scheme(client, books, name="Old Students Scholarship", feeCategoryIds=[books.categories["TUITION"]])
        await award(client, books, "Kofi", tuition_only["id"], officer)

        planned = (await preview(client, books))[books.pupils["Kofi"]]
        assert (planned["subtotalMinor"], planned["discountMinor"], planned["totalMinor"]) == (230000, 75000, 155000)
        tuition = next(line for line in planned["lines"] if line["description"] == "Tuition")
        assert tuition["discounts"] == [{"name": "Old Students Scholarship", "amountMinor": 75000}]

        await bill(client, books)
        kofi = await account(client, books, "Kofi")
        assert kofi["balanceMinor"] == 155000
        invoice = kofi["invoices"][0]
        assert (invoice["subtotalMinor"], invoice["discountMinor"], invoice["totalMinor"]) == (230000, 75000, 155000)
        line = next(line for line in invoice["lines"] if line["description"] == "Tuition")
        assert (line["grossAmountMinor"], line["discountMinor"], line["netAmountMinor"]) == (150000, 75000, 75000)
        assert line["discounts"][0]["name"] == "Old Students Scholarship"
        # The full price, the credit next to it, then the next line.
        assert await ledger(client, books, "Kofi") == [
            ("INVOICE_CHARGE", 150000),
            ("DISCOUNT_CREDIT", 75000),
            ("INVOICE_CHARGE", 80000),
        ]

    async def test_awards_stack_but_never_take_a_line_below_nothing(self, client, books, officer):
        most = await scheme(client, books, name="Bursary", kind="BURSARY", percentBp=7000)
        fixed = await scheme(
            client, books, name="Church sponsorship", kind="SCHOLARSHIP", calcMethod="FIXED", percentBp=None, fixedAmountMinor=60000
        )
        await award(client, books, "Ama", most["id"], officer)
        await award(client, books, "Ama", fixed["id"], officer)

        planned = (await preview(client, books))[books.pupils["Ama"]]
        tuition = next(line for line in planned["lines"] if line["description"] == "Tuition")
        assert [d["amountMinor"] for d in tuition["discounts"]] == [105000, 45000]
        excursion = next(line for line in planned["lines"] if line["description"] == "Excursion")
        assert excursion["discounts"] == []  # not charged, so nothing to take off
        assert planned["totalMinor"] == 0

        await bill(client, books)
        ama = await account(client, books, "Ama")
        assert ama["invoices"][0]["status"] == "PAID"
        assert ama["balanceMinor"] == 0

    async def test_a_percentage_stops_at_the_schemes_cap(self, client, books, officer):
        capped = await scheme(client, books, name="Staff child", kind="STAFF_CHILD", maxAmountMinor=50000)
        await award(client, books, "Kofi", capped["id"], officer)
        planned = (await preview(client, books))[books.pupils["Kofi"]]
        assert planned["discountMinor"] == 50000
        taken = {line["description"]: sum(d["amountMinor"] for d in line["discounts"]) for line in planned["lines"]}
        assert taken == {"Tuition": 50000, "Boarding": 0, "Excursion": 0}  # the cap was spent on the first line

    async def test_a_pupils_own_percentage_replaces_the_schemes(self, client, books, officer):
        half = await scheme(client, books)
        made = await award(client, books, "Esi", half["id"], officer, overridePercentBp=2500)
        assert made["percentBp"] == 2500
        planned = (await preview(client, books))[books.pupils["Esi"]]
        assert planned["discountMinor"] == 37500 + 5000  # a quarter of tuition and of admission

    async def test_voiding_credits_back_only_what_the_lines_still_came_to(self, client, books, officer):
        tuition_only = await scheme(client, books, feeCategoryIds=[books.categories["TUITION"]])
        await award(client, books, "Kofi", tuition_only["id"], officer)
        await bill(client, books)
        invoice = (await account(client, books, "Kofi"))["invoices"][0]
        await step_up(client, books.bursar)
        voided = await client.post(f"{API}/invoices/{invoice['id']}/void", headers=books.bursar, json={"reason": "Wrong class"})
        assert voided.status_code == 200, voided.text
        assert (await account(client, books, "Kofi"))["balanceMinor"] == 0
        assert (await ledger(client, books, "Kofi"))[-2:] == [("INVOICE_VOID", 75000), ("INVOICE_VOID", 80000)]

    async def test_a_revoked_award_leaves_issued_bills_as_they_are(self, client, books, officer):
        half = await scheme(client, books)
        made = await award(client, books, "Ama", half["id"], officer)
        await bill(client, books)
        await client.post(f"{API}/student-discount-awards/{made['id']}/revoke", headers=books.bursar, json={"reason": "Ended"})
        assert (await account(client, books, "Ama"))["invoices"][0]["discountMinor"] == 75000

    async def test_a_parent_sees_what_was_taken_off_and_by_what(self, client, books, officer):
        from app.common import refs
        import uuid

        half = await scheme(client, books, name="Old Students Scholarship")
        await award(client, books, "Ama", half["id"], officer)
        await bill(client, books)
        ref = refs.encode("stu", uuid.UUID(books.pupils["Ama"]))
        body = (await client.get(f"{API}/me/children/{ref}/fees", headers=books.mother)).json()
        tuition = next(line for line in body["invoices"][0]["lines"] if line["description"] == "Tuition")
        assert tuition["discounts"] == [{"name": "Old Students Scholarship", "amountMinor": 75000}]


class TestTheDatabaseHoldsTheLine:
    async def test_what_a_scheme_is_worth_cannot_change(self, client, books):
        half = await scheme(client, books)
        async with _factory() as session:
            with pytest.raises(DBAPIError, match="cannot change"):
                await session.execute(text("UPDATE discount_schemes SET percent_bp = 9000 WHERE id = :id"), {"id": half["id"]})
        renamed = await client.patch(f"{API}/discount-schemes/{half['id']}", headers=books.bursar, json={"name": "Half fees"})
        assert renamed.status_code == 200
        assert renamed.json()["percentBp"] == 5000

    async def test_an_award_is_never_approved_by_its_asker_nor_rewritten(self, client, books, officer):
        half = await scheme(client, books)
        waiting = await award(client, books, "Ama", half["id"])
        async with _factory() as session:
            with pytest.raises(DBAPIError, match="two_people"):
                await session.execute(
                    text("UPDATE student_discount_awards SET status = 'APPROVED', approved_by = requested_by, approved_at = now() WHERE id = :id"),
                    {"id": waiting["id"]},
                )
        approved = await award(client, books, "Kofi", half["id"], officer)
        async with _factory() as session:
            with pytest.raises(DBAPIError, match="cannot change"):
                await session.execute(
                    text("UPDATE student_discount_awards SET override_percent_bp = 10000 WHERE id = :id"), {"id": approved["id"]}
                )
            await session.rollback()
            with pytest.raises(DBAPIError, match="never deleted"):
                await session.execute(text("DELETE FROM student_discount_awards WHERE id = :id"), {"id": approved["id"]})

    async def test_an_issued_bills_discounts_stay_put(self, client, books, officer):
        half = await scheme(client, books)
        await award(client, books, "Ama", half["id"], officer)
        await bill(client, books)
        async with _factory() as session:
            with pytest.raises(DBAPIError, match="has been issued"):
                await session.execute(
                    text(
                        "DELETE FROM invoice_line_discounts WHERE invoice_line_id IN "
                        "(SELECT l.id FROM invoice_lines l JOIN invoices i ON i.id = l.invoice_id WHERE i.student_id = :s)"
                    ),
                    {"s": books.pupils["Ama"]},
                )

    async def test_a_lines_discounts_add_up_to_its_discount(self, client, books, officer):
        half = await scheme(client, books)
        await award(client, books, "Ama", half["id"], officer)
        await bill(client, books, issue=False)  # a draft
        async with _factory() as session:
            await session.execute(
                text(
                    "UPDATE invoice_line_discounts SET amount_minor = amount_minor + 1 WHERE invoice_line_id IN "
                    "(SELECT l.id FROM invoice_lines l JOIN invoices i ON i.id = l.invoice_id WHERE i.student_id = :s)"
                ),
                {"s": books.pupils["Ama"]},
            )
            with pytest.raises(DBAPIError, match="come to"):
                await session.commit()

    async def test_a_plan_adds_up_to_the_whole(self):
        async with _factory() as session:
            with pytest.raises(DBAPIError, match="instalment_plan_templates_splits"):
                await session.execute(
                    text(
                        "INSERT INTO instalment_plan_templates (name, splits, created_by, updated_at) "
                        "SELECT 'Bad', '[{\"percentBp\": 5000, \"dueOffsetDays\": 0}]'::jsonb, id, now() FROM users LIMIT 1"
                    )
                )


class TestInstalments:
    async def plan(self, client, b: Books, splits=((5000, 0), (3000, 30), (2000, 60)), **body) -> dict:
        response = await client.post(
            f"{API}/instalment-plans",
            headers=b.bursar,
            json={"name": "Three parts", "splits": [{"percentBp": p, "dueOffsetDays": d} for p, d in splits], **body},
        )
        assert response.status_code == 201, response.text
        return response.json()

    async def test_a_plan_must_add_up_and_run_forwards(self, client, books):
        for splits in ([(5000, 0), (4000, 30)], [(5000, 30), (5000, 0)]):
            response = await client.post(
                f"{API}/instalment-plans",
                headers=books.bursar,
                json={"name": "Bad", "splits": [{"percentBp": p, "dueOffsetDays": d} for p, d in splits]},
            )
            assert response.status_code == 400, splits

    async def test_bills_issued_on_a_plan_come_in_dated_parts(self, client, books):
        three = await self.plan(client, books)
        due = dt.date.today() + dt.timedelta(days=7)
        response = await client.post(
            f"{API}/invoices/generate",
            headers=books.bursar,
            json={"academicPeriodId": books.period, "classGroupId": books.class_id, "dryRun": False},
        )
        assert response.status_code == 200
        issued = await client.post(
            f"{API}/invoices/issue",
            headers=books.bursar,
            json={"academicPeriodId": books.period, "classGroupId": books.class_id, "dueDate": due.isoformat(), "instalmentPlanId": three["id"]},
        )
        assert issued.status_code == 200, issued.text

        esi = (await account(client, books, "Esi"))["invoices"][0]
        assert [(i["dueDate"], i["amountMinor"]) for i in esi["instalments"]] == [
            (due.isoformat(), 85000),
            ((due + dt.timedelta(days=30)).isoformat(), 51000),
            ((due + dt.timedelta(days=60)).isoformat(), 34000),
        ]
        assert esi["dueDate"] == (due + dt.timedelta(days=60)).isoformat()  # the final deadline

        await pay(client, books, "Esi", 90000)
        parts = (await account(client, books, "Esi"))["invoices"][0]["instalments"]
        assert [(i["status"], i["amountPaidMinor"]) for i in parts] == [("PAID", 85000), ("PARTIALLY_PAID", 5000), ("PENDING", 0)]

    async def test_overdue_is_judged_part_by_part(self, client, books):
        three = await self.plan(client, books)
        await client.post(
            f"{API}/invoices/generate", headers=books.bursar,
            json={"academicPeriodId": books.period, "classGroupId": books.class_id, "dryRun": False},
        )
        await client.post(
            f"{API}/invoices/issue", headers=books.bursar,
            json={
                "academicPeriodId": books.period, "classGroupId": books.class_id,
                "dueDate": dt.date.today().isoformat(), "instalmentPlanId": three["id"],
            },
        )
        # The first part's date passes; the bill's final deadline has not.
        async with _factory() as session:
            await session.execute(
                text(
                    "UPDATE invoice_instalments SET due_date = current_date - 1 WHERE sequence = 1 AND invoice_id IN "
                    "(SELECT id FROM invoices WHERE student_id = :s)"
                ),
                {"s": books.pupils["Ama"]},
            )
            await session.commit()
        ama = await account(client, books, "Ama")
        assert ama["overdueMinor"] == 75000
        assert ama["invoices"][0]["overdue"] is True

    async def test_a_bill_nothing_is_paid_on_can_be_rescheduled(self, client, books):
        await bill(client, books)
        invoice = (await account(client, books, "Ama"))["invoices"][0]
        first = dt.date.today() + dt.timedelta(days=10)
        path = f"{API}/invoices/{invoice['id']}/instalments"

        wrong = await client.post(path, headers=books.bursar, json={"instalments": [{"dueDate": first.isoformat(), "amountMinor": 100000}]})
        assert wrong.status_code == 422
        assert "GH₵ 1,000.00" in wrong.json()["detail"]

        parts = [{"dueDate": first.isoformat(), "amountMinor": 100000}, {"dueDate": (first + dt.timedelta(days=30)).isoformat(), "amountMinor": 50000}]
        done = await client.post(path, headers=books.bursar, json={"instalments": parts})
        assert done.status_code == 200, done.text
        assert [i["amountMinor"] for i in done.json()["instalments"]] == [100000, 50000]

        two = await self.plan(client, books, splits=((5000, 0), (5000, 14)))
        by_plan = await client.post(path, headers=books.bursar, json={"instalmentPlanId": two["id"], "firstDueDate": first.isoformat()})
        assert [i["amountMinor"] for i in by_plan.json()["instalments"]] == [75000, 75000]

        await pay(client, books, "Ama", 1000)
        late = await client.post(path, headers=books.bursar, json={"instalments": parts})
        assert late.status_code == 409

    async def test_a_plan_for_another_level_is_not_offered(self, client, books, world):
        other = await world.level()
        elsewhere = await self.plan(client, books, levelId=str(other))
        await bill(client, books, issue=False)
        response = await client.post(
            f"{API}/invoices/issue",
            headers=books.bursar,
            json={
                "academicPeriodId": books.period, "classGroupId": books.class_id,
                "dueDate": dt.date.today().isoformat(), "instalmentPlanId": elsewhere["id"],
            },
        )
        assert response.status_code == 404
        async with _factory() as session:
            drafts = (await session.scalars(select(Invoice).where(Invoice.student_id == books.pupils["Ama"]))).all()
            assert [str(d.status) for d in drafts] == ["DRAFT"]
            assert await session.scalar(select(FeeAccount.balance_minor).where(FeeAccount.student_id == books.pupils["Ama"])) == 0
