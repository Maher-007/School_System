"""Grade amendments: changing a mark after its report card is published.

A teacher asks, with a reason. A DIFFERENT administrator approves, with a
fresh step-up, and in that one transaction the mark changes, the result is
recomputed, and the card is reissued as version 2 with version 1 archived.
The database refuses every one of those writes without an approved
amendment that matches it exactly.
"""

from __future__ import annotations

import uuid
from dataclasses import dataclass

import pytest
import pytest_asyncio
from sqlalchemy import select, text, update
from sqlalchemy.exc import DBAPIError

from app.models.reports import ReportCard, ReportCardRevision
from app.models.results import GradeAmendment
from tests.conftest import TEST_PASSWORD, _factory

API = "/api/v1"

#: CA out of 30 at 30%, exam out of 100 at 70%.
#:   Ama  24 + 45.5 = 69.5 -> 70 (B2)     Kofi 30 + 70 = 100 (A1)
MARKS = {"Ama": (24, 65), "Kofi": (30, 100)}


@dataclass
class Scene:
    teacher: dict[str, str]
    approver: dict[str, str]
    other_admin: dict[str, str]
    ama_mother: dict[str, str]
    pupils: dict[str, str]
    offering_id: str
    components: dict[str, str]


async def _step_up(client, headers) -> None:
    response = await client.post(
        f"{API}/auth/step-up", headers=headers, json={"method": "PASSWORD", "password": TEST_PASSWORD}
    )
    assert response.status_code == 200, response.text


async def _scene(client, make_user, sign_in, world, *, published: bool) -> Scene:
    level = await world.level()
    t = await world.teaching(level, code="MATHS")
    class_id = await world.class_group(t)

    reviewer, reviewer_phone = await make_user("ADMIN")
    publisher, publisher_phone = await make_user("ADMIN")
    teacher, teacher_phone = await make_user("TEACHER")
    await world.make_staff(teacher.id)
    marking = await world.marking(t, reviewer.id)
    await world.assign(t.offering_id, teacher.id)

    pupils = {name: await world.student(level, name) for name in MARKS}
    for pupil in pupils.values():
        await world.add_to_class(class_id, pupil, t)
        await world.enrol(pupil, t)

    teacher_headers = await sign_in(teacher_phone)
    entered = await client.put(
        f"{API}/course-offerings/{t.offering_id}/marks",
        headers=teacher_headers,
        json={
            "marks": [
                {"studentId": str(pupils[name]), "assessmentComponentId": str(marking.component_ids[code]), "rawScore": score}
                for name, (ca, exam) in MARKS.items()
                for code, score in (("CA", ca), ("EXAM", exam))
            ]
        },
    )
    assert entered.status_code == 200, entered.text
    submitted = await client.post(
        f"{API}/course-offerings/{t.offering_id}/results/submit", headers=teacher_headers, json={}
    )
    assert submitted.status_code == 200, submitted.text

    reviewer_headers = await sign_in(reviewer_phone)
    publisher_headers = await sign_in(publisher_phone)
    if published:
        built = await client.post(
            f"{API}/report-card-batches",
            headers=reviewer_headers,
            json={"academicPeriodId": str(t.academic_period_id), "classGroupId": str(class_id)},
        )
        batch = built.json()["batchId"]
        assert (await client.post(f"{API}/report-card-batches/{batch}/review", headers=reviewer_headers)).status_code == 200
        assert (await client.post(f"{API}/report-card-batches/{batch}/publish", headers=publisher_headers)).status_code == 200

    mother, mother_phone = await make_user("PARENT")
    await world.link_guardian(mother.id, pupils["Ama"])

    return Scene(
        teacher=teacher_headers,
        approver=publisher_headers,
        other_admin=reviewer_headers,
        ama_mother=await sign_in(mother_phone),
        pupils={k: str(v) for k, v in pupils.items()},
        offering_id=str(t.offering_id),
        components={k: str(v) for k, v in marking.component_ids.items()},
    )


@pytest_asyncio.fixture
async def scene(client, make_user, sign_in, world) -> Scene:
    return await _scene(client, make_user, sign_in, world, published=True)


async def ask(client, s: Scene, **over):
    body = {
        "courseOfferingId": s.offering_id,
        "studentId": s.pupils["Ama"],
        "assessmentComponentId": s.components["EXAM"],
        "newRawScore": 95,
        "reason": "Script re-marked: page 4 was missed",
        **over,
    }
    return await client.post(f"{API}/grade-amendments", headers=s.teacher, json=body)


async def ama_card(client, s: Scene) -> dict:
    child = (await client.get(f"{API}/me/children", headers=s.ama_mother)).json()["data"][0]["ref"]
    cards = (await client.get(f"{API}/me/children/{child}/report-cards", headers=s.ama_mother)).json()["data"]
    return (await client.get(f"{API}/me/children/report-cards/{cards[0]['ref']}", headers=s.ama_mother)).json()


class TestAsking:
    async def test_a_teacher_asks_and_sees_what_it_would_change(self, client, scene):
        response = await ask(client, scene)
        assert response.status_code == 201, response.text
        body = response.json()
        assert body["status"] == "REQUESTED"
        # 24 + 95% of 70 = 90.5 -> 91: from B2 to A1.
        assert (body["oldRawScore"], body["newRawScore"]) == (65, 95)
        assert (body["oldTotal"], body["newTotal"]) == (70, 91)
        assert (body["oldGradeLabel"], body["newGradeLabel"]) == ("B2", "A1")
        assert body["studentName"] == "Ama Mensah"

        mine = await client.get(f"{API}/course-offerings/{scene.offering_id}/grade-amendments", headers=scene.teacher)
        assert [a["id"] for a in mine.json()["data"]] == [body["id"]]
        queue = await client.get(f"{API}/grade-amendments?status=REQUESTED", headers=scene.approver)
        assert body["id"] in {a["id"] for a in queue.json()["data"]}

    async def test_one_open_request_per_mark(self, client, scene):
        assert (await ask(client, scene)).status_code == 201
        again = await ask(client, scene, newRawScore=90)
        assert again.status_code == 409
        assert "already waiting" in again.json()["detail"]

    async def test_refuses_a_score_above_the_maximum_or_no_change(self, client, scene):
        too_high = await ask(client, scene, newRawScore=101)
        assert too_high.status_code == 422
        same = await ask(client, scene, newRawScore=65)
        assert same.status_code == 422

    async def test_a_reason_is_required(self, client, scene):
        response = await ask(client, scene, reason="  ")
        assert response.status_code == 400

    async def test_only_for_a_subject_the_teacher_teaches(self, client, scene, make_user, sign_in, world):
        stranger, phone = await make_user("TEACHER")
        await world.make_staff(stranger.id)
        response = await client.post(
            f"{API}/grade-amendments",
            headers=await sign_in(phone),
            json={
                "courseOfferingId": scene.offering_id,
                "studentId": scene.pupils["Ama"],
                "assessmentComponentId": scene.components["EXAM"],
                "newRawScore": 95,
                "reason": "Not my class",
            },
        )
        assert response.status_code == 404

    async def test_before_publication_the_marks_grid_is_the_way(self, client, make_user, sign_in, world):
        s = await _scene(client, make_user, sign_in, world, published=False)
        response = await ask(client, s)
        assert response.status_code == 409
        assert "marks grid" in response.json()["detail"]


class TestApproving:
    async def test_approval_reissues_the_card_and_keeps_the_old_one(self, client, scene):
        amendment = (await ask(client, scene)).json()
        before = await ama_card(client, scene)
        assert before["version"] == 1

        await _step_up(client, scene.approver)
        response = await client.post(f"{API}/grade-amendments/{amendment['id']}/approve", headers=scene.approver)
        assert response.status_code == 200, response.text
        assert response.json()["status"] == "APPLIED"
        assert response.json()["reportCardVersion"] == 2

        after = await ama_card(client, scene)
        assert after["version"] == 2
        line = after["lines"][0]
        assert (line["totalScore"], line["gradeLabel"]) == (91, "A1")
        exam = next(c for c in line["components"] if c["componentCode"] == "EXAM")
        assert exam["rawScore"] == 95
        assert after["overallAverage"] == 91
        # Positions are as published: other pupils' cards are not restated.
        assert line["position"] == before["lines"][0]["position"]

        async with _factory() as session:
            card = await session.scalar(select(ReportCard).where(ReportCard.student_id == scene.pupils["Ama"]))
            revision = await session.scalar(
                select(ReportCardRevision).where(ReportCardRevision.report_card_id == card.id)
            )
            assert revision.version == 1
            assert revision.snapshot["lines"][0]["total_score"] == "70.00"
            history = (
                await session.execute(
                    text(
                        "SELECT r.phase, r.reason, r.grade_amendment_id FROM mark_revisions r "
                        "JOIN marks m ON m.id = r.mark_id "
                        "JOIN course_enrollments e ON e.id = m.course_enrollment_id "
                        "WHERE e.student_id = :s AND r.phase = 'AFTER_PUBLICATION'"
                    ),
                    {"s": scene.pupils["Ama"]},
                )
            ).all()
        assert [(h.phase, str(h.grade_amendment_id)) for h in history] == [("AFTER_PUBLICATION", amendment["id"])]
        assert history[0].reason == "Script re-marked: page 4 was missed"

    async def test_approving_needs_a_fresh_step_up(self, client, scene):
        amendment = (await ask(client, scene)).json()
        response = await client.post(f"{API}/grade-amendments/{amendment['id']}/approve", headers=scene.approver)
        assert response.status_code == 403
        assert response.json()["code"] == "STEP_UP_REQUIRED"

    async def test_a_teacher_cannot_approve(self, client, scene):
        amendment = (await ask(client, scene)).json()
        response = await client.post(f"{API}/grade-amendments/{amendment['id']}/approve", headers=scene.teacher)
        assert response.status_code == 403

    async def test_turning_it_down_changes_nothing(self, client, scene):
        amendment = (await ask(client, scene)).json()
        await _step_up(client, scene.approver)
        response = await client.post(
            f"{API}/grade-amendments/{amendment['id']}/reject",
            headers=scene.approver,
            json={"reason": "The script was marked correctly"},
        )
        assert response.status_code == 200, response.text
        assert response.json()["status"] == "REJECTED"
        assert response.json()["rejectionReason"] == "The script was marked correctly"
        card = await ama_card(client, scene)
        assert card["version"] == 1 and card["lines"][0]["totalScore"] == 70

        again = await client.post(f"{API}/grade-amendments/{amendment['id']}/approve", headers=scene.approver)
        assert again.status_code == 409


class TestTheDatabaseInsists:
    async def test_the_same_person_cannot_ask_and_approve(self, client, scene):
        amendment = (await ask(client, scene)).json()
        async with _factory() as session:
            row = await session.get(GradeAmendment, uuid.UUID(amendment["id"]))
            with pytest.raises(DBAPIError, match="grade_amendments_two_people"):
                await session.execute(
                    update(GradeAmendment)
                    .where(GradeAmendment.id == row.id)
                    .values(status="APPROVED", approved_by=row.requested_by, approved_at=row.created_at)
                )

    async def test_a_published_mark_will_not_change_under_a_rejected_amendment(self, client, scene):
        amendment = (await ask(client, scene)).json()
        await _step_up(client, scene.approver)
        rejected = await client.post(
            f"{API}/grade-amendments/{amendment['id']}/reject",
            headers=scene.approver,
            json={"reason": "Marked correctly"},
        )
        assert rejected.json()["status"] == "REJECTED", rejected.text
        async with _factory() as session:
            await session.execute(
                text("SELECT set_config('sms.grade_amendment_id', :id, true)"), {"id": amendment["id"]}
            )
            with pytest.raises(DBAPIError, match="approved grade amendment"):
                await session.execute(
                    text(
                        "UPDATE marks SET raw_score = 95 WHERE assessment_component_id = :c AND "
                        "course_enrollment_id IN (SELECT id FROM course_enrollments WHERE student_id = :s)"
                    ),
                    {"c": scene.components["EXAM"], "s": scene.pupils["Ama"]},
                )

    async def test_an_approved_amendment_opens_only_the_mark_it_names(self, client, scene):
        """Kofi's mark stays locked while Ama's amendment is being applied."""
        amendment = (await ask(client, scene)).json()
        async with _factory() as session:
            row = await session.get(GradeAmendment, uuid.UUID(amendment["id"]))
            await session.execute(
                text("SELECT set_config('sms.grade_amendment_id', :id, true)"), {"id": amendment["id"]}
            )
            other = await session.scalar(
                text("SELECT id FROM users WHERE id <> :r ORDER BY created_at LIMIT 1"), {"r": row.requested_by}
            )
            row.status = "APPROVED"
            row.approved_by = other
            row.approved_at = row.created_at
            await session.flush()
            with pytest.raises(DBAPIError, match="approved grade amendment"):
                await session.execute(
                    text(
                        "UPDATE marks SET raw_score = 99 WHERE assessment_component_id = :c AND "
                        "course_enrollment_id IN (SELECT id FROM course_enrollments WHERE student_id = :s)"
                    ),
                    {"c": scene.components["EXAM"], "s": scene.pupils["Kofi"]},
                )
            await session.rollback()

    async def test_a_decided_amendment_cannot_be_edited_or_deleted(self, client, scene):
        amendment = (await ask(client, scene)).json()
        await _step_up(client, scene.approver)
        rejected = await client.post(
            f"{API}/grade-amendments/{amendment['id']}/reject",
            headers=scene.approver,
            json={"reason": "Marked correctly"},
        )
        assert rejected.json()["status"] == "REJECTED", rejected.text
        async with _factory() as session:
            with pytest.raises(DBAPIError, match="decided"):
                await session.execute(
                    update(GradeAmendment)
                    .where(GradeAmendment.id == uuid.UUID(amendment["id"]))
                    .values(reason="Something else entirely")
                )
            await session.rollback()
            with pytest.raises(DBAPIError, match="cannot be deleted"):
                await session.execute(
                    text("DELETE FROM grade_amendments WHERE id = :id"), {"id": amendment["id"]}
                )
