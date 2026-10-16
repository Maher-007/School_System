"""Running a term through the API alone.

The spine of this file is one long sequence — level, course, year, term,
offering, teacher, pupils, enrolment — after which nothing else is needed to
start teaching. If it passes, the FastAPI port can do everything the setup
scripts had to do by hand.

The rest is the refusals, which are the part worth re-proving after a port: a
refusal that quietly stopped happening looks exactly like success.
"""

from __future__ import annotations

import uuid

import pytest
from sqlalchemy import select, text

from app.models.academic import (
    ClassGroup,
    ClassGroupEnrollment,
    CourseEnrollment,
    CourseOfferingTeacher,
)
from app.models.enums import EmploymentStatus, StaffType, UserStatus
from app.models.people import StaffProfile, Student
from tests.conftest import _factory

pytestmark = pytest.mark.asyncio

API = "/api/v1"


@pytest.fixture
def tag() -> str:
    return str(uuid.uuid4().int)[:6]


class TestBuildingATerm:
    """One sequence, in order. Each step uses what the previous one returned."""

    async def test_a_whole_term_over_http(self, client, make_user, sign_in, tag, db):
        admin, admin_phone = await make_user("ADMIN")
        headers = await sign_in(admin_phone)

        # 1 ── Level. periodType decides terms versus semesters for everything
        #      beneath it, and cannot be changed afterwards.
        level = await client.post(
            f"{API}/levels",
            headers=headers,
            json={
                "code": f"PY-{tag}",
                "name": "Port Junior High",
                "periodType": "TERM",
                "periodsPerYear": 3,
            },
        )
        assert level.status_code == 201, level.text
        level_id = level.json()["id"]
        assert level.json()["periodType"] == "TERM"

        # 2 ── Course on that level.
        course = await client.post(
            f"{API}/courses",
            headers=headers,
            json={
                "levelId": level_id,
                "code": f"PY-MATH-{tag}",
                "name": "Mathematics",
                "periodsPerWeek": 5,
            },
        )
        assert course.status_code == 201, course.text
        course_id = course.json()["id"]

        # 3 ── Academic year. The 2700s, clear of every other suite's range,
        #      because a gist exclusion constraint forbids overlapping years.
        year_start = 2700 + (int(tag) % 90)
        year = await client.post(
            f"{API}/academic-years",
            headers=headers,
            json={
                "name": f"{year_start}/{year_start + 1}",
                "startDate": f"{year_start}-09-01",
                "endDate": f"{year_start + 1}-07-31",
            },
        )
        assert year.status_code == 201, year.text
        year_id = year.json()["id"]

        # 4 ── Term inside it.
        period = await client.post(
            f"{API}/academic-periods",
            headers=headers,
            json={
                "academicYearId": year_id,
                "levelId": level_id,
                "sequence": 1,
                "name": "Term 1",
                "startDate": f"{year_start}-09-01",
                "endDate": f"{year_start}-12-19",
            },
        )
        assert period.status_code == 201, period.text
        period_id = period.json()["id"]
        # Derived from the level, never sent by the caller.
        assert period.json()["periodType"] == "TERM"

        # 5 ── Subject for that term.
        offering = await client.post(
            f"{API}/course-offerings",
            headers=headers,
            json={"academicPeriodId": period_id, "courseId": course_id, "periodsPerWeek": 5},
        )
        assert offering.status_code == 201, offering.text
        offering_id = offering.json()["id"]
        assert offering.json()["levelId"] == level_id
        # Null on a TERM level; a CHECK constraint would refuse anything else.
        assert offering.json()["creditHours"] is None

        # 6 ── Two pupils.
        pupils = []
        for name in ("Ama", "Kofi"):
            created = await client.post(
                f"{API}/students",
                headers=headers,
                json={
                    "firstName": name,
                    "lastName": "Mensah",
                    "admissionNumber": f"PY-{tag}-{name[:2].upper()}",
                    "currentLevelId": level_id,
                    "admissionDate": f"{year_start}-09-01",
                },
            )
            assert created.status_code == 201, created.text
            pupils.append(created.json()["id"])

        # The account exists but cannot sign in: an admission is not a
        # decision that somebody may log in.
        async with _factory() as s:
            student = await s.scalar(select(Student).where(Student.id == uuid.UUID(pupils[0])))
        assert student is not None
        # This comment used to be the whole of the "proof" — the user was
        # fetched and never examined. Now it is actually checked.
        assert student.user.status == UserStatus.INVITED
        assert student.user.password_hash is None

        # 7 ── Teacher. Must be staff first — a trigger insists, and so does
        #      the service, with a sentence.
        teacher, _ = await make_user("TEACHER")
        async with _factory() as s:
            s.add(
                StaffProfile(
                    user_id=teacher.id,
                    staff_number=f"PY-{tag}",
                    staff_type=StaffType.TEACHING,
                    job_title="Mathematics Teacher",
                    employment_status=EmploymentStatus.ACTIVE,
                )
            )
            await s.commit()

        assigned = await client.post(
            f"{API}/course-offerings/{offering_id}/teachers",
            headers=headers,
            json={"teacherUserId": str(teacher.id)},
        )
        assert assigned.status_code == 201, assigned.text

        # 8 ── Enrol both pupils.
        enrolled = await client.post(
            f"{API}/course-offerings/{offering_id}/enrollments",
            headers=headers,
            json={"studentIds": pupils},
        )
        assert enrolled.status_code == 201, enrolled.text
        assert enrolled.json() == {"enrolled": 2, "alreadyEnrolled": 0}

        # 9 ── Enrolling again changes nothing and says so.
        again = await client.post(
            f"{API}/course-offerings/{offering_id}/enrollments",
            headers=headers,
            json={"studentIds": pupils},
        )
        assert again.json() == {"enrolled": 0, "alreadyEnrolled": 2}

        # The term now exists end to end, built entirely over HTTP.
        listed = await client.get(
            f"{API}/course-offerings?academicPeriodId={period_id}", headers=headers
        )
        assert listed.status_code == 200
        assert len(listed.json()["data"]) == 1

        # 10 ── The pupils, as a list and one at a time. Each response passes
        #       through the model its route declares, so a model that
        #       disagreed with what the service returns would fail here, not
        #       in the browser.
        roster = await client.get(f"{API}/students?levelId={level_id}", headers=headers)
        assert roster.status_code == 200, roster.text
        assert sorted(p["id"] for p in roster.json()["data"]) == sorted(pupils)
        assert {p["admissionDate"] for p in roster.json()["data"]} == {f"{year_start}-09-01"}

        ama = await client.get(f"{API}/students/{pupils[0]}", headers=headers)
        assert ama.status_code == 200, ama.text
        assert ama.json()["firstName"] == "Ama"
        assert ama.json()["boardingStatus"] == "DAY"
        assert ama.json()["exitDate"] is None

        boarding = await client.patch(
            f"{API}/students/{pupils[0]}", headers=headers, json={"boardingStatus": "BOARDER"}
        )
        assert boarding.status_code == 200, boarding.text
        assert boarding.json()["id"] == pupils[0]
        assert boarding.json()["status"] == "ACTIVE"

        # 11 ── A class for them. There is no endpoint for creating classes
        #       yet, so the year group and class are made directly.
        async with _factory() as s:
            year_group_id = await s.scalar(
                text(
                    "INSERT INTO year_groups (updated_at, level_id, ordinal, code, name) "
                    "VALUES (now(), :level, 1, :code, 'Year 1') RETURNING id"
                ),
                {"level": level_id, "code": f"PY-Y1-{tag}"},
            )
            class_group = ClassGroup(
                academic_year_id=uuid.UUID(year_id),
                level_id=uuid.UUID(level_id),
                year_group_id=year_group_id,
                code=f"PY-1A-{tag}",
                name="Year 1A",
            )
            s.add(class_group)
            await s.commit()
            class_id = str(class_group.id)

        joined = await client.post(
            f"{API}/class-groups/{class_id}/enrollments",
            headers=headers,
            json={"studentIds": pupils, "startDate": f"{year_start}-09-01"},
        )
        assert joined.status_code == 201, joined.text
        assert joined.json() == {"added": 2, "transferred": 0}

        members = await client.get(f"{API}/class-groups/{class_id}/enrollments", headers=headers)
        assert members.status_code == 200, members.text
        assert [m["firstName"] for m in members.json()["data"]] == ["Ama", "Kofi"]
        assert members.json()["data"][0]["startDate"] == f"{year_start}-09-01"

        # 12 ── Kofi leaves the subject, and the teacher stands down. Both are
        #       ended, not deleted, and both say so.
        dropped = await client.request(
            "DELETE",
            f"{API}/course-offerings/{offering_id}/enrollments/{pupils[1]}",
            headers=headers,
            json={"reason": "Changed to another subject"},
        )
        assert dropped.status_code == 200, dropped.text
        assert dropped.json() == {"dropped": True}

        stood_down = await client.delete(
            f"{API}/course-offerings/{offering_id}/teachers/{assigned.json()['assignmentId']}",
            headers=headers,
        )
        assert stood_down.status_code == 200, stood_down.text
        assert stood_down.json() == {"ended": True}

        async with _factory() as s:
            await _cleanup(s, offering_id, course_id, period_id, year_id, level_id, pupils, teacher.id)


async def _cleanup(session, offering_id, course_id, period_id, year_id, level_id, pupils, teacher_id):
    """Removes a built term in FK order."""
    from sqlalchemy import delete

    from app.models.academic import (
        AcademicPeriod,
        AcademicYear,
        Course,
        CourseOffering,
        Level,
    )
    from app.models.identity import User

    await session.execute(
        delete(CourseEnrollment).where(CourseEnrollment.course_offering_id == uuid.UUID(offering_id))
    )
    await session.execute(
        delete(CourseOfferingTeacher).where(
            CourseOfferingTeacher.course_offering_id == uuid.UUID(offering_id)
        )
    )
    await session.execute(delete(CourseOffering).where(CourseOffering.id == uuid.UUID(offering_id)))
    await session.execute(
        delete(ClassGroupEnrollment).where(
            ClassGroupEnrollment.student_id.in_([uuid.UUID(p) for p in pupils])
        )
    )
    await session.execute(delete(ClassGroup).where(ClassGroup.level_id == uuid.UUID(level_id)))
    await session.execute(
        text("DELETE FROM year_groups WHERE level_id = :level"), {"level": level_id}
    )
    await session.execute(delete(Course).where(Course.id == uuid.UUID(course_id)))
    await session.execute(delete(AcademicPeriod).where(AcademicPeriod.id == uuid.UUID(period_id)))
    await session.execute(delete(AcademicYear).where(AcademicYear.id == uuid.UUID(year_id)))

    student_rows = list(
        (
            await session.scalars(
                select(Student).where(Student.id.in_([uuid.UUID(p) for p in pupils]))
            )
        ).all()
    )
    user_ids = [s.user_id for s in student_rows]
    await session.execute(delete(Student).where(Student.id.in_([uuid.UUID(p) for p in pupils])))
    await session.execute(delete(User).where(User.id.in_(user_ids)))
    await session.execute(delete(StaffProfile).where(StaffProfile.user_id == teacher_id))
    await session.execute(delete(Level).where(Level.id == uuid.UUID(level_id)))
    await session.commit()


class TestRefusals:
    async def test_refuses_a_duplicate_level_code(self, client, make_user, sign_in, tag):
        _, phone = await make_user("ADMIN")
        headers = await sign_in(phone)
        body = {
            "code": f"DUP-{tag}",
            "name": "First",
            "periodType": "TERM",
            "periodsPerYear": 3,
        }

        first = await client.post(f"{API}/levels", headers=headers, json=body)
        assert first.status_code == 201

        second = await client.post(f"{API}/levels", headers=headers, json={**body, "name": "Second"})
        assert second.status_code == 409
        assert "already exists" in second.json()["detail"]

        async with _factory() as s:
            from sqlalchemy import delete

            from app.models.academic import Level

            await s.execute(delete(Level).where(Level.id == uuid.UUID(first.json()["id"])))
            await s.commit()

    async def test_refuses_to_change_a_levels_period_type(self, client, make_user, sign_in, tag):
        """The field is ABSENT from the shape, not merely rejected.

        Composite keys carry period type down to report cards, so a change
        would orphan everything beneath it.
        """
        _, phone = await make_user("ADMIN")
        headers = await sign_in(phone)

        created = await client.post(
            f"{API}/levels",
            headers=headers,
            json={
                "code": f"IMM-{tag}",
                "name": "Immutable",
                "periodType": "TERM",
                "periodsPerYear": 3,
            },
        )
        level_id = created.json()["id"]

        response = await client.patch(
            f"{API}/levels/{level_id}", headers=headers, json={"periodType": "SEMESTER"}
        )
        assert response.status_code == 400
        assert response.json()["code"] == "VALIDATION_FAILED"

        async with _factory() as s:
            from sqlalchemy import delete

            from app.models.academic import Level

            await s.execute(delete(Level).where(Level.id == uuid.UUID(level_id)))
            await s.commit()

    async def test_refuses_a_term_outside_its_year(self, client, make_user, sign_in, tag):
        _, phone = await make_user("ADMIN")
        headers = await sign_in(phone)

        level = await client.post(
            f"{API}/levels",
            headers=headers,
            json={
                "code": f"OUT-{tag}",
                "name": "Outside",
                "periodType": "TERM",
                "periodsPerYear": 3,
            },
        )
        year_start = 2600 + (int(tag) % 90)
        year = await client.post(
            f"{API}/academic-years",
            headers=headers,
            json={
                "name": f"{year_start}/{year_start + 1}",
                "startDate": f"{year_start}-09-01",
                "endDate": f"{year_start + 1}-07-31",
            },
        )

        response = await client.post(
            f"{API}/academic-periods",
            headers=headers,
            json={
                "academicYearId": year.json()["id"],
                "levelId": level.json()["id"],
                "sequence": 1,
                "name": "Too early",
                # A month BEFORE the year begins.
                "startDate": f"{year_start}-08-01",
                "endDate": f"{year_start}-11-30",
            },
        )
        assert response.status_code == 422
        assert "inside its academic year" in response.json()["detail"]

        async with _factory() as s:
            from sqlalchemy import delete

            from app.models.academic import AcademicYear, Level

            await s.execute(
                delete(AcademicYear).where(AcademicYear.id == uuid.UUID(year.json()["id"]))
            )
            await s.execute(delete(Level).where(Level.id == uuid.UUID(level.json()["id"])))
            await s.commit()

    async def test_refuses_to_assign_someone_who_is_not_staff(
        self, client, make_user, sign_in, tag
    ):
        _, phone = await make_user("ADMIN")
        headers = await sign_in(phone)
        outsider, _ = await make_user("TEACHER")

        # A made-up offering id is enough: the staff check is reached only
        # after the offering, so use a real one built inline.
        level = await client.post(
            f"{API}/levels",
            headers=headers,
            json={
                "code": f"STF-{tag}",
                "name": "Staffing",
                "periodType": "TERM",
                "periodsPerYear": 3,
            },
        )
        course = await client.post(
            f"{API}/courses",
            headers=headers,
            json={
                "levelId": level.json()["id"],
                "code": f"STF-C-{tag}",
                "name": "Civics",
                "periodsPerWeek": 3,
            },
        )
        year_start = 2500 + (int(tag) % 90)
        year = await client.post(
            f"{API}/academic-years",
            headers=headers,
            json={
                "name": f"{year_start}/{year_start + 1}",
                "startDate": f"{year_start}-09-01",
                "endDate": f"{year_start + 1}-07-31",
            },
        )
        period = await client.post(
            f"{API}/academic-periods",
            headers=headers,
            json={
                "academicYearId": year.json()["id"],
                "levelId": level.json()["id"],
                "sequence": 1,
                "name": "Term 1",
                "startDate": f"{year_start}-09-01",
                "endDate": f"{year_start}-12-19",
            },
        )
        offering = await client.post(
            f"{API}/course-offerings",
            headers=headers,
            json={
                "academicPeriodId": period.json()["id"],
                "courseId": course.json()["id"],
                "periodsPerWeek": 3,
            },
        )

        response = await client.post(
            f"{API}/course-offerings/{offering.json()['id']}/teachers",
            headers=headers,
            json={"teacherUserId": str(outsider.id)},
        )
        assert response.status_code == 422
        assert "not a member of staff" in response.json()["detail"]

        async with _factory() as s:
            from sqlalchemy import delete

            from app.models.academic import (
                AcademicPeriod,
                AcademicYear,
                Course,
                CourseOffering,
                Level,
            )

            await s.execute(
                delete(CourseOffering).where(
                    CourseOffering.id == uuid.UUID(offering.json()["id"])
                )
            )
            await s.execute(
                delete(AcademicPeriod).where(AcademicPeriod.id == uuid.UUID(period.json()["id"]))
            )
            await s.execute(
                delete(AcademicYear).where(AcademicYear.id == uuid.UUID(year.json()["id"]))
            )
            await s.execute(delete(Course).where(Course.id == uuid.UUID(course.json()["id"])))
            await s.execute(delete(Level).where(Level.id == uuid.UUID(level.json()["id"])))
            await s.commit()

    async def test_refuses_a_teacher_the_administrative_routes(self, client, make_user, sign_in):
        """A teacher holds no enrollments.manage, under any condition."""
        _, phone = await make_user("TEACHER")
        headers = await sign_in(phone)

        response = await client.post(
            f"{API}/students",
            headers=headers,
            json={
                "firstName": "Nope",
                "lastName": "Mensah",
                "admissionNumber": "NOPE-1",
                "currentLevelId": str(uuid.uuid4()),
                "admissionDate": "2026-09-01",
            },
        )
        assert response.status_code == 403
        assert response.json()["code"] == "PERMISSION_DENIED"

    async def test_refuses_an_unknown_field(self, client, make_user, sign_in, tag):
        """A silently ignored field is how a caller believes they set something.

        On these endpoints the thing they think they set is a pupil's level.
        """
        _, phone = await make_user("ADMIN")
        headers = await sign_in(phone)

        response = await client.post(
            f"{API}/levels",
            headers=headers,
            json={
                "code": f"EXT-{tag}",
                "name": "Extra",
                "periodType": "TERM",
                "periodsPerYear": 3,
                "showClassPositions": False,
            },
        )
        assert response.status_code == 400
        assert response.json()["code"] == "VALIDATION_FAILED"

    async def test_requires_a_reason_to_drop_a_pupil(self, client, make_user, sign_in):
        _, phone = await make_user("ADMIN")
        headers = await sign_in(phone)

        response = await client.request(
            "DELETE",
            f"{API}/course-offerings/{uuid.uuid4()}/enrollments/{uuid.uuid4()}",
            headers=headers,
            json={},
        )
        assert response.status_code == 400

    async def test_refuses_to_mark_a_pupil_as_left_without_a_date(
        self, client, make_user, sign_in
    ):
        _, phone = await make_user("ADMIN")
        headers = await sign_in(phone)

        response = await client.patch(
            f"{API}/students/{uuid.uuid4()}", headers=headers, json={"status": "WITHDRAWN"}
        )
        assert response.status_code == 400
        assert response.json()["code"] == "VALIDATION_FAILED"
