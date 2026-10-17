"""Attendance — the ASSIGNED boundary.

The property under test is that a teacher may take the register for the
classes they actually teach and for nothing else. Two teachers, two subjects,
one pupil enrolled in BOTH, so the boundary cannot be explained away by the
pupil simply not existing in the other teacher's class.

The test that matters most is the last one: ending an assignment must revoke
access on the very next request, with the same token.
"""

from __future__ import annotations

from dataclasses import dataclass

import pytest
import pytest_asyncio

pytestmark = pytest.mark.asyncio

API = "/api/v1"


@dataclass
class Setup:
    maths: dict[str, str]
    english: dict[str, str]
    admin: dict[str, str]
    maths_lesson: str
    english_lesson: str
    maths_assignment: object
    maths_teacher_id: object
    maths_offering: object
    pupil: str
    level_id: object


@pytest_asyncio.fixture
async def setup(client, make_user, sign_in, world) -> Setup:
    level = await world.level()
    maths_t = await world.teaching(level, code="MATHS")
    english_t = await world.teaching(level, code="ENG")

    maths_user, maths_phone = await make_user("TEACHER")
    english_user, english_phone = await make_user("TEACHER")
    _, admin_phone = await make_user("ADMIN")
    await world.make_staff(maths_user.id)
    await world.make_staff(english_user.id)
    maths_assignment = await world.assign(maths_t.offering_id, maths_user.id)
    await world.assign(english_t.offering_id, english_user.id)

    pupil = await world.student(level, "Akosua")
    await world.enrol(pupil, maths_t)
    await world.enrol(pupil, english_t)

    maths = await sign_in(maths_phone)
    english = await sign_in(english_phone)

    lessons = {}
    for headers, t in ((maths, maths_t), (english, english_t)):
        created = await client.post(
            f"{API}/class-sessions",
            headers=headers,
            json={
                "courseOfferingId": str(t.offering_id),
                "sessionDate": f"{t.year_start}-09-15",
                "startTime": "08:00",
                "endTime": "08:40",
            },
        )
        assert created.status_code == 201, created.text
        lessons[t.offering_id] = created.json()["id"]

    return Setup(
        maths=maths,
        english=english,
        admin=await sign_in(admin_phone),
        maths_lesson=lessons[maths_t.offering_id],
        english_lesson=lessons[english_t.offering_id],
        maths_assignment=maths_assignment,
        maths_teacher_id=maths_user.id,
        maths_offering=maths_t.offering_id,
        pupil=str(pupil),
        level_id=level,
    )


def register(lesson: str) -> str:
    return f"{API}/class-sessions/{lesson}/register"


class TestOnlyTheirOwnLessons:
    async def test_lists_the_maths_lesson_for_the_maths_teacher_only(self, client, setup):
        response = await client.get(f"{API}/class-sessions?pending=true", headers=setup.maths)

        assert response.status_code == 200, response.text
        ids = [s["id"] for s in response.json()["data"]]
        assert setup.maths_lesson in ids
        assert setup.english_lesson not in ids

    async def test_the_lesson_has_plain_dates_and_times(self, client, setup):
        response = await client.get(f"{API}/class-sessions", headers=setup.maths)

        lesson = next(s for s in response.json()["data"] if s["id"] == setup.maths_lesson)
        assert lesson["startTime"] == "08:00:00"
        assert lesson["endTime"] == "08:40:00"
        assert lesson["status"] == "HELD"
        assert lesson["attendanceSubmittedAt"] is None

    async def test_refuses_the_other_teachers_register_with_404_not_403(self, client, setup):
        # A 403 would confirm the lesson exists and, over enough requests, map
        # the whole timetable (API §4.2.3).
        response = await client.get(register(setup.english_lesson), headers=setup.maths)

        assert response.status_code == 404

    async def test_refuses_to_let_a_teacher_mark_the_other_class(self, client, setup):
        response = await client.put(
            register(setup.english_lesson),
            headers=setup.maths,
            json={"marks": [{"studentId": setup.pupil, "status": "ABSENT"}]},
        )

        assert response.status_code == 404

    async def test_refuses_to_create_a_lesson_in_a_subject_they_do_not_teach(
        self, client, setup, world
    ):
        other = await world.teaching(setup.level_id, code="ART")

        response = await client.post(
            f"{API}/class-sessions",
            headers=setup.maths,
            json={
                "courseOfferingId": str(other.offering_id),
                "sessionDate": f"{other.year_start}-09-15",
                "startTime": "09:00",
                "endTime": "09:40",
            },
        )

        assert response.status_code == 404

    async def test_refuses_an_admin_who_does_not_hold_the_permission(self, client, setup):
        # Taking the register is the teacher's job.
        response = await client.get(f"{API}/class-sessions", headers=setup.admin)

        assert response.status_code == 403
        assert response.json()["code"] == "PERMISSION_DENIED"


class TestTakingTheRegister:
    async def test_returns_the_roster_with_no_marks_yet(self, client, setup):
        response = await client.get(register(setup.maths_lesson), headers=setup.maths)

        assert response.status_code == 200, response.text
        entries = response.json()["entries"]
        assert len(entries) == 1
        assert entries[0]["firstName"] == "Akosua"
        assert entries[0]["status"] is None
        assert response.json()["session"]["id"] == setup.maths_lesson

    async def test_records_marks_and_reflects_them_on_rereading(self, client, setup):
        saved = await client.put(
            register(setup.maths_lesson),
            headers=setup.maths,
            json={"marks": [{"studentId": setup.pupil, "status": "LATE", "minutesLate": 12}]},
        )
        assert saved.status_code == 200, saved.text
        assert saved.json() == {"recorded": 1}

        entry = (await client.get(register(setup.maths_lesson), headers=setup.maths)).json()[
            "entries"
        ][0]
        assert entry["status"] == "LATE"
        assert entry["minutesLate"] == 12
        assert entry["version"] == 1

    async def test_drops_the_lesson_off_the_pending_list_once_submitted(self, client, setup):
        await client.put(
            register(setup.maths_lesson),
            headers=setup.maths,
            json={"marks": [{"studentId": setup.pupil, "status": "PRESENT"}]},
        )

        response = await client.get(f"{API}/class-sessions?pending=true", headers=setup.maths)
        assert setup.maths_lesson not in [s["id"] for s in response.json()["data"]]

    async def test_a_correction_clears_minutes_late_and_bumps_the_version(self, client, setup):
        await client.put(
            register(setup.maths_lesson),
            headers=setup.maths,
            json={"marks": [{"studentId": setup.pupil, "status": "LATE", "minutesLate": 5}]},
        )
        await client.put(
            register(setup.maths_lesson),
            headers=setup.maths,
            json={"marks": [{"studentId": setup.pupil, "status": "PRESENT"}]},
        )

        entry = (await client.get(register(setup.maths_lesson), headers=setup.maths)).json()[
            "entries"
        ][0]
        assert entry["status"] == "PRESENT"
        assert entry["minutesLate"] is None
        assert entry["version"] == 2


class TestRejectingNonsense:
    async def test_refuses_minutes_late_on_a_present_mark(self, client, setup):
        response = await client.put(
            register(setup.maths_lesson),
            headers=setup.maths,
            json={"marks": [{"studentId": setup.pupil, "status": "PRESENT", "minutesLate": 5}]},
        )

        assert response.status_code == 400
        assert response.json()["code"] == "VALIDATION_FAILED"

    async def test_refuses_the_same_pupil_twice(self, client, setup):
        response = await client.put(
            register(setup.maths_lesson),
            headers=setup.maths,
            json={
                "marks": [
                    {"studentId": setup.pupil, "status": "PRESENT"},
                    {"studentId": setup.pupil, "status": "ABSENT"},
                ]
            },
        )

        assert response.status_code == 400

    async def test_refuses_a_pupil_who_is_not_enrolled_rather_than_dropping_them(
        self, client, setup, world
    ):
        stranger = await world.student(setup.level_id, "Stranger")

        response = await client.put(
            register(setup.maths_lesson),
            headers=setup.maths,
            json={"marks": [{"studentId": str(stranger), "status": "PRESENT"}]},
        )

        assert response.status_code == 422
        assert "not enrolled" in response.json()["detail"]

    async def test_refuses_a_lesson_that_ends_before_it_starts(self, client, setup):
        response = await client.post(
            f"{API}/class-sessions",
            headers=setup.maths,
            json={
                "courseOfferingId": str(setup.maths_offering),
                "sessionDate": "3500-09-16",
                "startTime": "09:00",
                "endTime": "08:00",
            },
        )

        assert response.status_code == 400

    async def test_refuses_a_time_not_written_as_hh_mm(self, client, setup):
        response = await client.post(
            f"{API}/class-sessions",
            headers=setup.maths,
            json={
                "courseOfferingId": str(setup.maths_offering),
                "sessionDate": "3500-09-16",
                "startTime": "8:00",
                "endTime": "08:40",
            },
        )

        assert response.status_code == 400


class TestEndingAnAssignment:
    async def test_revokes_access_on_the_very_next_request(self, client, setup, world):
        # Why the dependency reads live rows on every request rather than
        # trusting what the token said when it was issued.
        assert (
            await client.get(register(setup.maths_lesson), headers=setup.maths)
        ).status_code == 200

        await world.unassign(setup.maths_assignment)

        # Same token, next request.
        assert (
            await client.get(register(setup.maths_lesson), headers=setup.maths)
        ).status_code == 404
        listed = await client.get(f"{API}/class-sessions", headers=setup.maths)
        assert listed.json()["data"] == []

        # Re-assigning restores it, proving the revocation was not incidental.
        await world.assign(setup.maths_offering, setup.maths_teacher_id)
        assert (
            await client.get(register(setup.maths_lesson), headers=setup.maths)
        ).status_code == 200
