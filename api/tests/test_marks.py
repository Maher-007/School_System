"""Marks and results over HTTP — the same properties the NestJS marks suite proved.

Three pupils in maths: Ama, Kofi and Esi. CA is out of 30 and worth 30%; the
exam is out of 100 and worth 70%. Ama and Esi end up tied, on purpose.
"""

from __future__ import annotations

from dataclasses import dataclass

import pytest
import pytest_asyncio
from sqlalchemy import select

from app.models.academic import CourseEnrollment
from app.models.enums import CourseEnrollmentStatus
from app.models.results import Mark
from tests.conftest import _factory

pytestmark = pytest.mark.asyncio

API = "/api/v1"


@dataclass
class Setup:
    maths: dict[str, str]
    english: dict[str, str]
    admin: dict[str, str]
    offering: str
    english_offering: str
    ca: str
    exam: str
    english_ca: str
    ama: str
    kofi: str
    esi: str
    assignment: object
    teacher_id: object
    level_id: object
    teaching: object

    def url(self, suffix: str = "") -> str:
        return f"{API}/course-offerings/{self.offering}{suffix}"


@pytest_asyncio.fixture
async def setup(make_user, sign_in, world) -> Setup:
    level = await world.level()
    maths_t = await world.teaching(level, code="MATHS")
    english_t = await world.teaching(level, code="ENG")

    maths_user, maths_phone = await make_user("TEACHER")
    english_user, english_phone = await make_user("TEACHER")
    admin_user, admin_phone = await make_user("ADMIN")
    await world.make_staff(maths_user.id)
    await world.make_staff(english_user.id)

    maths_marking = await world.marking(maths_t, admin_user.id)
    english_marking = await world.marking(english_t, admin_user.id)
    assignment = await world.assign(maths_t.offering_id, maths_user.id)
    await world.assign(english_t.offering_id, english_user.id)

    pupils = []
    for name in ("Ama", "Kofi", "Esi"):
        pupil = await world.student(level, name)
        await world.enrol(pupil, maths_t)
        pupils.append(str(pupil))

    return Setup(
        maths=await sign_in(maths_phone),
        english=await sign_in(english_phone),
        admin=await sign_in(admin_phone),
        offering=str(maths_t.offering_id),
        english_offering=str(english_t.offering_id),
        ca=str(maths_marking.component_ids["CA"]),
        exam=str(maths_marking.component_ids["EXAM"]),
        english_ca=str(english_marking.component_ids["CA"]),
        ama=pupils[0],
        kofi=pupils[1],
        esi=pupils[2],
        assignment=assignment,
        teacher_id=maths_user.id,
        level_id=level,
        teaching=maths_t,
    )


async def put_marks(client, s: Setup, marks: list[dict], headers=None):
    return await client.put(s.url("/marks"), headers=headers or s.maths, json={"marks": marks})


def mark(s: Setup, student: str, component: str, raw=None, code=None) -> dict:
    body = {"studentId": student, "assessmentComponentId": component}
    if raw is not None:
        body["rawScore"] = raw
    if code is not None:
        body["specialCode"] = code
    return body


async def grid_rows(client, s: Setup) -> dict[str, dict]:
    response = await client.get(s.url("/marks"), headers=s.maths)
    assert response.status_code == 200, response.text
    return {row["studentId"]: row for row in response.json()["rows"]}


async def mark_everyone(client, s: Setup) -> None:
    """Kofi 30/90 -> 93; Ama 24/65 -> 70; Esi 24/65 -> 70 (tied with Ama)."""
    response = await put_marks(
        client,
        s,
        [
            mark(s, s.kofi, s.ca, 30),
            mark(s, s.kofi, s.exam, 90),
            mark(s, s.ama, s.ca, 24),
            mark(s, s.ama, s.exam, 65),
            mark(s, s.esi, s.ca, 24),
            mark(s, s.esi, s.exam, 65),
        ],
    )
    assert response.status_code == 200, response.text


class TestTheGrid:
    async def test_shows_the_components_and_every_enrolled_pupil(self, client, setup):
        response = await client.get(setup.url("/marks"), headers=setup.maths)

        assert response.status_code == 200, response.text
        body = response.json()
        assert [c["code"] for c in body["components"]] == ["CA", "EXAM"]
        # Numbers on the wire, not "30.00".
        assert body["components"][0]["weightPercent"] == 30
        assert body["components"][0]["maxRawScore"] == 30
        assert len(body["rows"]) == 3
        assert body["rows"][0]["total"] is None
        assert body["submitted"] is False

    async def test_refuses_the_other_teachers_grid_with_404_not_403(self, client, setup):
        response = await client.get(setup.url("/marks"), headers=setup.english)

        assert response.status_code == 404

    async def test_refuses_an_admin_who_reads_marks_but_not_as_assigned(self, client, setup):
        response = await client.get(setup.url("/marks"), headers=setup.admin)

        assert response.status_code == 403
        assert response.json()["code"] == "PERMISSION_DENIED"

    async def test_says_so_when_no_scheme_is_attached(self, client, setup, world):
        course = await world.course(setup.level_id, code="BARE")
        bare = await world.offering(setup.teaching.academic_period_id, course)
        await world.assign(bare, setup.teacher_id)

        response = await client.get(f"{API}/course-offerings/{bare}/marks", headers=setup.maths)

        assert response.status_code == 409
        assert "no marking scheme" in response.json()["detail"]


class TestEnteringMarks:
    async def test_computes_the_weighted_total_and_the_grade(self, client, setup):
        # CA 24/30 -> 24.0; exam 65/100 -> 45.5; 69.5 rounds half-up to 70: B2.
        saved = await put_marks(
            client, setup, [mark(setup, setup.ama, setup.ca, 24), mark(setup, setup.ama, setup.exam, 65)]
        )
        assert saved.status_code == 200, saved.text
        assert saved.json() == {"recorded": 2, "results": 3}

        row = (await grid_rows(client, setup))[setup.ama]
        assert row["total"] == 70
        assert row["gradeLabel"] == "B2"
        assert row["marks"][setup.exam]["rawScore"] == 65

    async def test_a_pupil_with_marks_outstanding_has_no_total(self, client, setup):
        await put_marks(client, setup, [mark(setup, setup.kofi, setup.ca, 20)])

        row = (await grid_rows(client, setup))[setup.kofi]
        assert row["total"] is None
        assert row["gradeLabel"] is None
        assert row["position"] is None

    async def test_ranks_the_class_and_ties_share_a_position(self, client, setup):
        await mark_everyone(client, setup)

        rows = await grid_rows(client, setup)
        assert (rows[setup.kofi]["position"], rows[setup.kofi]["positionTied"]) == (1, False)
        assert (rows[setup.ama]["position"], rows[setup.ama]["positionTied"]) == (2, True)
        assert (rows[setup.esi]["position"], rows[setup.esi]["positionTied"]) == (2, True)

    async def test_recomputes_everyone_when_one_mark_changes(self, client, setup):
        # Position is relative: lowering Esi's exam moves her AND unties Ama.
        await mark_everyone(client, setup)
        await put_marks(client, setup, [mark(setup, setup.esi, setup.exam, 20)])

        rows = await grid_rows(client, setup)
        assert (rows[setup.ama]["position"], rows[setup.ama]["positionTied"]) == (2, False)
        assert (rows[setup.esi]["position"], rows[setup.esi]["positionTied"]) == (3, False)

    async def test_records_every_change_so_a_disputed_mark_has_a_history(self, client, setup):
        await put_marks(client, setup, [mark(setup, setup.esi, setup.exam, 65)])
        await put_marks(client, setup, [mark(setup, setup.esi, setup.exam, 20)])
        await put_marks(client, setup, [mark(setup, setup.esi, setup.exam, 65)])

        async with _factory() as s:
            from sqlalchemy import text

            rows = (
                await s.execute(
                    text(
                        "SELECT r.old_raw_score, r.new_raw_score, r.phase FROM mark_revisions r "
                        "JOIN marks m ON m.id = r.mark_id "
                        "JOIN course_enrollments e ON e.id = m.course_enrollment_id "
                        "WHERE m.assessment_component_id = :c AND e.student_id = :s "
                        "ORDER BY r.created_at"
                    ),
                    {"c": setup.exam, "s": setup.esi},
                )
            ).all()

        assert [r.new_raw_score for r in rows] == [65, 20, 65]
        assert rows[1].old_raw_score == 65
        assert {r.phase for r in rows} == {"BEFORE_PUBLICATION"}

    async def test_a_special_code_is_accepted_and_counts_as_zero(self, client, setup):
        saved = await put_marks(
            client,
            setup,
            [mark(setup, setup.kofi, setup.ca, 30), mark(setup, setup.kofi, setup.exam, code="ABSENT")],
        )
        assert saved.status_code == 200, saved.text

        row = (await grid_rows(client, setup))[setup.kofi]
        assert row["total"] == 30
        assert row["marks"][setup.exam]["specialCode"] == "ABSENT"


class TestRefusingMarksThatCannotBeRight:
    async def test_refuses_a_score_above_the_components_maximum(self, client, setup):
        response = await put_marks(client, setup, [mark(setup, setup.ama, setup.ca, 31)])

        assert response.status_code == 422
        assert "above the maximum of 30" in response.json()["detail"]

    async def test_refuses_both_a_score_and_a_code(self, client, setup):
        response = await put_marks(
            client, setup, [mark(setup, setup.ama, setup.ca, 20, code="ABSENT")]
        )

        assert response.status_code == 400
        assert response.json()["code"] == "VALIDATION_FAILED"

    async def test_refuses_neither_a_score_nor_a_code(self, client, setup):
        response = await put_marks(client, setup, [mark(setup, setup.ama, setup.ca)])

        assert response.status_code == 400

    async def test_refuses_a_pupil_who_is_not_enrolled(self, client, setup, world):
        stranger = await world.student(setup.level_id, "Stranger")

        response = await put_marks(client, setup, [mark(setup, str(stranger), setup.ca, 10)])

        assert response.status_code == 422
        assert "not enrolled" in response.json()["detail"]

    async def test_refuses_a_component_from_another_subjects_scheme(self, client, setup):
        response = await put_marks(client, setup, [mark(setup, setup.ama, setup.english_ca, 10)])

        assert response.status_code == 422
        assert "does not belong to this subject" in response.json()["detail"]

    async def test_refuses_the_same_pupil_twice_for_one_component(self, client, setup):
        response = await put_marks(
            client, setup, [mark(setup, setup.ama, setup.ca, 10), mark(setup, setup.ama, setup.ca, 12)]
        )

        assert response.status_code == 400

    async def test_saves_nothing_at_all_when_one_mark_is_bad(self, client, setup):
        await put_marks(client, setup, [mark(setup, setup.kofi, setup.ca, 30)])

        response = await put_marks(
            client,
            setup,
            [mark(setup, setup.kofi, setup.ca, 12), mark(setup, setup.kofi, setup.exam, 400)],
        )
        assert response.status_code == 422

        async with _factory() as s:
            marks = (
                await s.scalars(select(Mark).where(Mark.course_offering_id == setup.offering))
            ).all()
        assert len(marks) == 1
        assert marks[0].raw_score == 30

    async def test_refuses_a_teacher_marking_another_teachers_class(self, client, setup):
        response = await put_marks(
            client, setup, [mark(setup, setup.ama, setup.ca, 10)], headers=setup.english
        )

        assert response.status_code == 404


class TestSubmitting:
    async def test_refuses_while_any_pupil_has_marks_outstanding(self, client, setup):
        await put_marks(client, setup, [mark(setup, setup.ama, setup.ca, 24)])

        response = await client.post(setup.url("/results/submit"), headers=setup.maths, json={})

        assert response.status_code == 422
        assert "outstanding" in response.json()["detail"]

    async def test_submits_once_everyone_has_a_total_and_records_who(self, client, setup):
        await mark_everyone(client, setup)

        response = await client.post(
            setup.url("/results/submit"),
            headers=setup.maths,
            json={"remarks": [{"studentId": setup.ama, "remark": "  A steady term.  "}]},
        )
        assert response.status_code == 200, response.text
        assert response.json() == {"submitted": 3}

        results = (await client.get(setup.url("/results"), headers=setup.maths)).json()["data"]
        assert {r["status"] for r in results} == {"SUBMITTED"}
        assert {r["submittedBy"] for r in results} == {str(setup.teacher_id)}
        assert next(r for r in results if r["studentId"] == setup.ama)["teacherRemark"] == (
            "A steady term."
        )
        # Ordered by position.
        assert [r["position"] for r in results] == [1, 2, 2]

    async def test_a_correction_is_still_allowed_because_submitted_is_not_published(
        self, client, setup
    ):
        await mark_everyone(client, setup)
        await client.post(setup.url("/results/submit"), headers=setup.maths, json={})

        corrected = await put_marks(client, setup, [mark(setup, setup.ama, setup.exam, 69)])
        assert corrected.status_code == 200, corrected.text

        # 24.0 + 69 * 0.7 = 72.3 -> 72.
        assert (await grid_rows(client, setup))[setup.ama]["total"] == 72

    async def test_refuses_a_remark_for_a_pupil_not_in_the_subject(self, client, setup, world):
        await mark_everyone(client, setup)
        stranger = await world.student(setup.level_id, "Stranger")

        response = await client.post(
            setup.url("/results/submit"),
            headers=setup.maths,
            json={"remarks": [{"studentId": str(stranger), "remark": "Who?"}]},
        )

        assert response.status_code == 422

    async def test_refuses_an_admin(self, client, setup):
        response = await client.post(setup.url("/results/submit"), headers=setup.admin, json={})

        assert response.status_code == 403


class TestADroppedPupilLeavesTheGrid:
    async def test_stops_counting_once_they_drop_the_subject(self, client, setup):
        async with _factory() as s:
            enrollment = await s.scalar(
                select(CourseEnrollment).where(
                    CourseEnrollment.course_offering_id == setup.offering,
                    CourseEnrollment.student_id == setup.esi,
                )
            )
            enrollment.status = CourseEnrollmentStatus.DROPPED
            await s.commit()

        rows = await grid_rows(client, setup)
        assert setup.esi not in rows
        assert setup.ama in rows


class TestEndingTheAssignment:
    async def test_revokes_marking_rights_on_the_next_request(self, client, setup, world):
        assert (await client.get(setup.url("/marks"), headers=setup.maths)).status_code == 200

        await world.unassign(setup.assignment)

        assert (await client.get(setup.url("/marks"), headers=setup.maths)).status_code == 404
        refused = await put_marks(client, setup, [mark(setup, setup.ama, setup.ca, 10)])
        assert refused.status_code == 404

        await world.assign(setup.offering, setup.teacher_id)
        assert (await client.get(setup.url("/marks"), headers=setup.maths)).status_code == 200
