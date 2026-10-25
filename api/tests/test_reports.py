"""Terminal reports — build, review, publish, and who may read them.

The first surface where the whole authorization contract is exercised at once.
``reports.read`` is held under four conditions, and the decisive property is
the one a school would be sued over: A PARENT SEES THEIR OWN CHILD'S PUBLISHED
CARD AND NOTHING ELSE.

The same cases as the NestJS reports suite. Five pupils in one class: four
marked in maths, Kwame deliberately unmarked. Ama can sign in as a student;
two mothers are each linked to exactly one child.
"""

from __future__ import annotations

import re
import uuid
from dataclasses import dataclass

import pytest
import pytest_asyncio
from sqlalchemy import select, text, update
from sqlalchemy.exc import DBAPIError

from app.common import refs
from app.models.enums import GuardianLinkStatus
from app.models.people import StudentGuardian
from app.models.reports import ReportCard, ReportCardLine
from app.models.results import CourseResult
from tests.conftest import _factory

pytestmark = pytest.mark.asyncio

API = "/api/v1"

#: CA out of 30 at 30%, exam out of 100 at 70%.
#:   Ama  24 + 45.5 = 69.5 -> 70     Kofi 30 + 70 = 100
#:   Esi  15 + 28.0 = 43             Yaa  18 + 38.5 = 56.5 -> 57
MARKS = {"Ama": (24, 65), "Kofi": (30, 100), "Esi": (15, 40), "Yaa": (18, 55)}


@dataclass
class Setup:
    reviewer: dict[str, str]
    publisher: dict[str, str]
    reviewer_id: uuid.UUID
    publisher_id: uuid.UUID
    ama_student: dict[str, str]
    ama_mother: dict[str, str]
    kofi_mother: dict[str, str]
    pupils: dict[str, str]
    period_id: str
    class_id: str
    offering_id: uuid.UUID
    course_id: uuid.UUID

    def build_body(self) -> dict[str, str]:
        return {"academicPeriodId": self.period_id, "classGroupId": self.class_id}


@pytest_asyncio.fixture
async def setup(client, make_user, sign_in, world) -> Setup:
    level = await world.level()
    t = await world.teaching(level, code="MATHS")
    class_id = await world.class_group(t)

    reviewer, reviewer_phone = await make_user("ADMIN")
    publisher, publisher_phone = await make_user("ADMIN")
    teacher, teacher_phone = await make_user("TEACHER")
    await world.make_staff(teacher.id)
    marking = await world.marking(t, reviewer.id)
    await world.assign(t.offering_id, teacher.id)

    ama_user, ama_phone = await make_user("STUDENT")
    pupils = {"Ama": await world.student(level, "Ama", user_id=ama_user.id)}
    for name in ("Kofi", "Esi", "Yaa", "Kwame"):
        pupils[name] = await world.student(level, name)
    for pupil in pupils.values():
        await world.add_to_class(class_id, pupil, t)
    for name in MARKS:
        await world.enrol(pupils[name], t)

    # Marked and submitted over HTTP, by the teacher, as it happens for real.
    teacher_headers = await sign_in(teacher_phone)
    entered = await client.put(
        f"{API}/course-offerings/{t.offering_id}/marks",
        headers=teacher_headers,
        json={
            "marks": [
                entry
                for name, (ca, exam) in MARKS.items()
                for entry in (
                    {
                        "studentId": str(pupils[name]),
                        "assessmentComponentId": str(marking.component_ids["CA"]),
                        "rawScore": ca,
                    },
                    {
                        "studentId": str(pupils[name]),
                        "assessmentComponentId": str(marking.component_ids["EXAM"]),
                        "rawScore": exam,
                    },
                )
            ]
        },
    )
    assert entered.status_code == 200, entered.text
    submitted = await client.post(
        f"{API}/course-offerings/{t.offering_id}/results/submit", headers=teacher_headers, json={}
    )
    assert submitted.status_code == 200, submitted.text

    ama_mother, ama_mother_phone = await make_user("PARENT")
    kofi_mother, kofi_mother_phone = await make_user("PARENT")
    await world.link_guardian(ama_mother.id, pupils["Ama"])
    await world.link_guardian(kofi_mother.id, pupils["Kofi"])

    return Setup(
        reviewer=await sign_in(reviewer_phone),
        publisher=await sign_in(publisher_phone),
        reviewer_id=reviewer.id,
        publisher_id=publisher.id,
        ama_student=await sign_in(ama_phone),
        ama_mother=await sign_in(ama_mother_phone),
        kofi_mother=await sign_in(kofi_mother_phone),
        pupils={k: str(v) for k, v in pupils.items()},
        period_id=str(t.academic_period_id),
        class_id=str(class_id),
        offering_id=t.offering_id,
        course_id=t.course_id,
    )


async def build(client, s: Setup) -> str:
    response = await client.post(
        f"{API}/report-card-batches", headers=s.reviewer, json=s.build_body()
    )
    assert response.status_code == 201, response.text
    return response.json()["batchId"]


async def publish(client, s: Setup) -> str:
    batch = await build(client, s)
    reviewed = await client.post(f"{API}/report-card-batches/{batch}/review", headers=s.reviewer)
    assert reviewed.status_code == 200, reviewed.text
    published = await client.post(
        f"{API}/report-card-batches/{batch}/publish", headers=s.publisher
    )
    assert published.status_code == 200, published.text
    return batch


def stu(student_id: str) -> str:
    """A pupil's reference, as a parent is given it (decision E1)."""
    return refs.encode("stu", uuid.UUID(student_id))


def rpc(card: uuid.UUID) -> str:
    return refs.encode("rpc", card)


async def card_id(student_id: str) -> uuid.UUID:
    async with _factory() as session:
        found = await session.scalar(select(ReportCard.id).where(ReportCard.student_id == student_id))
    assert found is not None
    return found


class TestBuildingTheBatch:
    async def test_builds_a_draft_card_for_every_pupil_with_submitted_results(self, client, setup):
        response = await client.post(
            f"{API}/report-card-batches", headers=setup.reviewer, json=setup.build_body()
        )

        assert response.status_code == 201, response.text
        assert response.json()["cards"] == 4
        # Named rather than silently given an empty card.
        assert response.json()["skipped"] == [setup.pupils["Kwame"]]

    async def test_carries_the_average_position_and_class_size(self, client, setup):
        batch = await build(client, setup)

        response = await client.get(
            f"{API}/report-card-batches/{batch}/report-cards", headers=setup.reviewer
        )
        assert response.status_code == 200, response.text
        cards = {c["studentId"]: c for c in response.json()["data"]}
        assert len(cards) == 4

        ama = cards[setup.pupils["Ama"]]
        assert ama["overallAverage"] == 70
        assert ama["subjectsCount"] == 1
        assert ama["overallPosition"] == 2  # Kofi on 100 is first.
        # FIVE: the class roll, Kwame included. The subject line says four,
        # because four pupils took maths. Both numbers are right.
        assert ama["classSize"] == 5
        assert ama["status"] == "DRAFT"
        # No GPA on a TERM card — the CHECK constraint would refuse one.
        assert ama["semesterGpa"] is None
        assert ama["cgpa"] is None

    async def test_freezes_the_subject_teacher_and_breakdown_onto_the_line(self, client, setup):
        await build(client, setup)

        response = await client.get(
            f"{API}/report-cards/{await card_id(setup.pupils['Ama'])}", headers=setup.reviewer
        )
        assert response.status_code == 200, response.text
        card = response.json()
        # Ama signs in, so her name is the account's: make_user calls every
        # account "Test <Role>".
        assert (card["student"]["firstName"], card["student"]["lastName"]) == ("Test", "Student")
        assert card["studentId"] == setup.pupils["Ama"]
        assert len(card["lines"]) == 1

        line = card["lines"][0]
        assert line["classSize"] == 4
        assert line["courseName"] == "Maths subject"
        assert line["teacherName"] == "Test Teacher"
        assert line["totalScore"] == 70
        assert line["gradeLabel"] == "B2"
        components = {c["componentCode"]: c for c in line["components"]}
        assert (components["CA"]["rawScore"], components["CA"]["weightedScore"]) == (24, 24)
        assert (components["EXAM"]["rawScore"], components["EXAM"]["weightedScore"]) == (65, 45.5)

    async def test_shows_the_class_high_score_and_average(self, client, setup):
        await build(client, setup)

        line = (
            await client.get(
                f"{API}/report-cards/{await card_id(setup.pupils['Ama'])}", headers=setup.reviewer
            )
        ).json()["lines"][0]
        # Four took the subject, so the top mark singles nobody out.
        assert line["classHighest"] == 100
        # (70 + 100 + 43 + 57) / 4
        assert line["classAverage"] == 67.5

    async def test_a_rebuild_replaces_rather_than_duplicates(self, client, setup):
        first = await build(client, setup)
        second = await build(client, setup)

        assert first == second
        cards = (
            await client.get(f"{API}/report-card-batches/{first}/report-cards", headers=setup.reviewer)
        ).json()["data"]
        assert len(cards) == 4


class TestNobodySeesADraftButAnAdministrator:
    async def test_an_administrator_can_read_a_draft(self, client, setup):
        await build(client, setup)

        response = await client.get(
            f"{API}/report-cards/{await card_id(setup.pupils['Ama'])}", headers=setup.reviewer
        )
        assert response.json()["status"] == "DRAFT"

    async def test_a_parent_sees_nothing_before_publication(self, client, setup):
        await build(client, setup)

        response = await client.get(
            f"{API}/me/children/{stu(setup.pupils['Ama'])}/report-cards", headers=setup.ama_mother
        )
        assert response.status_code == 200, response.text
        assert response.json()["data"] == []

    async def test_a_draft_is_missing_to_a_parent_not_forbidden(self, client, setup):
        await build(client, setup)

        response = await client.get(
            f"{API}/me/children/report-cards/{rpc(await card_id(setup.pupils['Ama']))}",
            headers=setup.ama_mother,
        )
        assert response.status_code == 404

    async def test_a_student_sees_nothing_before_publication(self, client, setup):
        await build(client, setup)

        response = await client.get(f"{API}/me/report-cards", headers=setup.ama_student)
        assert response.status_code == 200, response.text
        assert response.json()["data"] == []


class TestReviewAndPublishNeedTwoPeople:
    async def test_refuses_to_publish_before_review(self, client, setup):
        batch = await build(client, setup)

        response = await client.post(
            f"{API}/report-card-batches/{batch}/publish", headers=setup.publisher
        )
        assert response.status_code == 409
        assert "not been reviewed" in response.json()["detail"]

    async def test_refuses_to_let_the_reviewer_also_publish(self, client, setup):
        batch = await build(client, setup)
        reviewed = await client.post(
            f"{API}/report-card-batches/{batch}/review", headers=setup.reviewer
        )
        assert reviewed.json()["status"] == "ADMIN_REVIEWED"

        response = await client.post(
            f"{API}/report-card-batches/{batch}/publish", headers=setup.reviewer
        )
        assert response.status_code == 403
        assert "other than the person who reviewed" in response.json()["detail"]

    async def test_publishes_when_a_different_administrator_does_it(self, client, setup):
        batch = await publish(client, setup)

        async with _factory() as session:
            cards = (
                await session.scalars(select(ReportCard).where(ReportCard.batch_id == batch))
            ).all()
        assert len(cards) == 4
        assert {c.status for c in cards} == {"PUBLISHED"}
        assert {c.published_by for c in cards} == {setup.publisher_id}
        assert {c.reviewed_by for c in cards} == {setup.reviewer_id}

    async def test_one_signature_per_role(self, client, setup):
        batch = await publish(client, setup)

        first = await client.post(
            f"{API}/report-card-batches/{batch}/signoff",
            headers=setup.reviewer,
            json={"signerRole": "HEAD_OF_SCHOOL", "remark": "Approved."},
        )
        assert first.status_code == 201, first.text

        second = await client.post(
            f"{API}/report-card-batches/{batch}/signoff",
            headers=setup.publisher,
            json={"signerRole": "HEAD_OF_SCHOOL"},
        )
        assert second.status_code == 409
        assert "already signed" in second.json()["detail"]


class TestPublicationFreezesTheCard:
    async def test_the_database_refuses_a_direct_edit_to_a_published_card(self, client, setup):
        await publish(client, setup)
        card = await card_id(setup.pupils["Ama"])

        # Straight at the database, bypassing every application check — which
        # is exactly why the rule is a trigger rather than an if-statement.
        async with _factory() as session:
            with pytest.raises(DBAPIError, match="published and cannot be edited"):
                await session.execute(
                    update(ReportCard).where(ReportCard.id == card).values(overall_average=99)
                )

    async def test_the_database_refuses_to_change_a_published_line(self, client, setup):
        await publish(client, setup)
        card = await card_id(setup.pupils["Ama"])

        async with _factory() as session:
            with pytest.raises(DBAPIError, match="no longer a draft"):
                await session.execute(
                    update(ReportCardLine)
                    .where(ReportCardLine.report_card_id == card)
                    .values(total_score=99)
                )

    async def test_publication_locks_the_results_behind_it(self, client, setup):
        await publish(client, setup)

        async with _factory() as session:
            results = (
                await session.scalars(
                    select(CourseResult).where(CourseResult.course_offering_id == setup.offering_id)
                )
            ).all()
        assert {r.status for r in results} == {"LOCKED"}
        assert all(r.locked_at is not None for r in results)

    async def test_refuses_to_rebuild_a_published_batch(self, client, setup):
        await publish(client, setup)

        response = await client.post(
            f"{API}/report-card-batches", headers=setup.reviewer, json=setup.build_body()
        )
        assert response.status_code == 409
        assert "already been published" in response.json()["detail"]


class TestWhoMayReadAPublishedCard:
    async def test_a_parent_sees_their_own_childs_card(self, client, setup):
        await publish(client, setup)

        response = await client.get(
            f"{API}/me/children/{stu(setup.pupils['Ama'])}/report-cards", headers=setup.ama_mother
        )
        assert response.status_code == 200, response.text
        data = response.json()["data"]
        assert [c["studentRef"] for c in data] == [stu(setup.pupils["Ama"])]
        assert data[0]["status"] == "PUBLISHED"
        # Named, because a parent cannot look the term or class up themselves.
        assert data[0]["periodName"] == "Term 1"
        assert data[0]["className"] == "1A"
        assert data[0]["levelName"] == "Harness level"
        assert data[0]["academicYearName"]

        full = await client.get(
            f"{API}/me/children/report-cards/{data[0]['ref']}", headers=setup.ama_mother
        )
        assert full.status_code == 200, full.text
        assert full.json()["lines"][0]["totalScore"] == 70
        assert full.json()["periodName"] == "Term 1"

    async def test_refuses_another_parents_child_with_404_not_403(self, client, setup):
        # The single most important assertion in this file.
        await publish(client, setup)

        assert (
            await client.get(
                f"{API}/me/children/{stu(setup.pupils['Kofi'])}/report-cards", headers=setup.ama_mother
            )
        ).status_code == 404
        assert (
            await client.get(
                f"{API}/me/children/{stu(setup.pupils['Ama'])}/report-cards", headers=setup.kofi_mother
            )
        ).status_code == 404

    async def test_refuses_another_childs_card_by_its_own_id(self, client, setup):
        await publish(client, setup)

        response = await client.get(
            f"{API}/me/children/report-cards/{rpc(await card_id(setup.pupils['Kofi']))}",
            headers=setup.ama_mother,
        )
        assert response.status_code == 404

    async def test_a_student_sees_their_own_card(self, client, setup):
        await publish(client, setup)

        response = await client.get(f"{API}/me/report-cards", headers=setup.ama_student)
        data = response.json()["data"]
        assert [c["studentRef"] for c in data] == [stu(setup.pupils["Ama"])]

        full = await client.get(f"{API}/me/report-cards/{data[0]['ref']}", headers=setup.ama_student)
        assert full.status_code == 200, full.text

    async def test_refuses_a_student_another_pupils_card(self, client, setup):
        await publish(client, setup)

        response = await client.get(
            f"{API}/me/report-cards/{rpc(await card_id(setup.pupils['Kofi']))}",
            headers=setup.ama_student,
        )
        assert response.status_code == 404

    async def test_refuses_a_parent_the_administrators_route_entirely(self, client, setup):
        # PARENT holds reports.read, but under LINKED_CHILD; this route
        # declares ANY_IN_SCOPE.
        await publish(client, setup)

        response = await client.get(
            f"{API}/report-cards/{await card_id(setup.pupils['Ama'])}", headers=setup.ama_mother
        )
        assert response.status_code == 403
        assert response.json()["code"] == "PERMISSION_DENIED"

    async def test_stops_showing_the_card_the_moment_the_link_is_revoked(self, client, setup):
        await publish(client, setup)
        url = f"{API}/me/children/{stu(setup.pupils['Ama'])}/report-cards"
        assert (await client.get(url, headers=setup.ama_mother)).status_code == 200

        async with _factory() as session:
            await session.execute(
                update(StudentGuardian)
                .where(StudentGuardian.student_id == setup.pupils["Ama"])
                .values(status=GuardianLinkStatus.REVOKED)
            )
            await session.commit()

        # Same token, next request.
        assert (await client.get(url, headers=setup.ama_mother)).status_code == 404


class TestNoInternalIdsForParentsOrPupils:
    """Decision E1: references, never UUIDs, in what they read and in the URLs."""

    UUID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")

    async def test_nothing_a_parent_or_pupil_reads_carries_a_uuid(self, client, setup):
        await publish(client, setup)
        children = await client.get(f"{API}/me/children", headers=setup.ama_mother)
        ref = children.json()["data"][0]["ref"]
        cards = await client.get(f"{API}/me/children/{ref}/report-cards", headers=setup.ama_mother)
        card = await client.get(
            f"{API}/me/children/report-cards/{cards.json()['data'][0]['ref']}", headers=setup.ama_mother
        )
        mine = await client.get(f"{API}/me/report-cards", headers=setup.ama_student)
        me = await client.get(f"{API}/me", headers=setup.ama_student)
        for response in (children, cards, card, mine):
            assert response.status_code == 200, response.text
            assert not self.UUID.search(response.text), response.text[:300]
        assert me.json()["studentRef"] == stu(setup.pupils["Ama"])

    async def test_a_raw_id_forged_or_mixed_up_reference_is_simply_not_found(self, client, setup):
        await publish(client, setup)
        ama = stu(setup.pupils["Ama"])
        card = rpc(await card_id(setup.pupils["Ama"]))
        tampered = ama[:-2] + ("AA" if ama[-2:] != "AA" else "BB")
        for path in (
            f"/me/children/{setup.pupils['Ama']}/report-cards",  # the raw id
            f"/me/children/{tampered}/report-cards",
            f"/me/children/{card}/report-cards",  # a card's reference as a pupil's
            f"/me/children/report-cards/{ama}",  # and the other way round
            "/me/children/stu_nonsense/report-cards",
        ):
            response = await client.get(f"{API}{path}", headers=setup.ama_mother)
            assert response.status_code == 404, path

    async def test_references_are_stable_and_differ_by_kind(self):
        value = uuid.uuid4()
        assert refs.encode("stu", value) == refs.encode("stu", value)
        assert refs.encode("stu", value)[4:] != refs.encode("rpc", value)[4:]
        assert refs.decode("stu", refs.encode("stu", value)) == value
        assert refs.decode("rpc", refs.encode("stu", value)) is None


class TestALineCannotCarryAnotherPupilsResult:
    async def test_the_database_refuses_it_not_merely_the_builder(self, client, setup):
        await build(client, setup)
        ama_card = await card_id(setup.pupils["Ama"])

        async with _factory() as session:
            kofi_result = await session.scalar(
                select(CourseResult.id).where(CourseResult.student_id == setup.pupils["Kofi"])
            )
            with pytest.raises(DBAPIError, match="different pupil"):
                await session.execute(
                    text(
                        "INSERT INTO report_card_lines (updated_at, report_card_id, "
                        "course_result_id, course_offering_id, course_id, course_code, "
                        "course_name, class_size, sort_order) VALUES (now(), :card, :result, "
                        ":offering, :course, 'FAKE', 'Smuggled', 4, 99)"
                    ),
                    {
                        "card": ama_card,
                        "result": kofi_result,
                        "offering": setup.offering_id,
                        "course": setup.course_id,
                    },
                )
