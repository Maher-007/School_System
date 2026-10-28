"""The class timetable, stage T1: bell schedules, placing lessons by hand,
and the guarantee that nobody is in two places at once.

The school day (Monday to Friday): P1 08:00, P2 08:40, Break 09:20, P3 09:40,
P4 10:20, ending 11:00. Two classes, 1A and 1B. Mr Mensah teaches Maths to
1A and Science to 1B; Miss Owusu teaches English to 1A.
"""

from __future__ import annotations

import datetime as dt
import uuid
from dataclasses import dataclass

import pytest
import pytest_asyncio
from sqlalchemy import select, text
from sqlalchemy.exc import DBAPIError

from app.common import refs
from app.models.academic import AcademicPeriod
from app.models.enums import PeriodKind, PeriodStatus, PeriodType, RoomType
from app.models.timetable import TimetableResourceBooking
from tests.conftest import _factory

API = "/api/v1"

DAY = [
    ("08:00", "08:40", "TEACHING", "P1"),
    ("08:40", "09:20", "TEACHING", "P2"),
    ("09:20", "09:40", "BREAK", "Break"),
    ("09:40", "10:20", "TEACHING", "P3"),
    ("10:20", "11:00", "TEACHING", "P4"),
]


def week(day=DAY, days=range(1, 6)) -> list[dict]:
    return [
        {"dayOfWeek": d, "startTime": s, "endTime": e, "slotType": kind, "label": label}
        for d in days
        for s, e, kind, label in day
    ]


@dataclass
class School:
    admin: dict[str, str]
    mensah: dict[str, str]
    mensah_id: uuid.UUID
    owusu_id: uuid.UUID
    timetable: dict
    slots: dict[tuple[int, str], str]
    maths: str
    english: str
    science: str
    class_1a: uuid.UUID
    class_1b: uuid.UUID
    period: str
    level: uuid.UUID
    teaching: object


async def bell_schedule(client, admin, level, slots=None) -> dict:
    response = await client.post(
        f"{API}/bell-schedules", headers=admin, json={"levelId": str(level), "name": "School day", "slots": slots or week()}
    )
    assert response.status_code == 201, response.text
    return response.json()


@pytest_asyncio.fixture
async def school(client, make_user, sign_in, world) -> School:
    level = await world.level()
    t = await world.teaching(level, code="MATHS")
    class_1a = await world.class_group(t, name="1A")
    class_1b = await world.class_group(t, name="1B")
    english = await world.offering(t.academic_period_id, await world.course(level, code="ENG"))
    science = await world.offering(t.academic_period_id, await world.course(level, code="SCI"))
    await world.audience(t.offering_id, class_1a)
    await world.audience(english, class_1a)
    await world.audience(science, class_1b)

    mensah, mensah_phone = await make_user("TEACHER")
    owusu, _ = await make_user("TEACHER")
    _, admin_phone = await make_user("ADMIN")
    for teacher in (mensah, owusu):
        await world.make_staff(teacher.id)
    await world.assign(t.offering_id, mensah.id)
    await world.assign(science, mensah.id)
    await world.assign(english, owusu.id)
    admin = await sign_in(admin_phone)

    schedule = await bell_schedule(client, admin, level)
    started = await client.post(f"{API}/timetables", headers=admin, json={"academicPeriodId": str(t.academic_period_id)})
    assert started.status_code == 201, started.text
    slots = {(s["dayOfWeek"], s["label"]): s["id"] for s in schedule["slots"]}
    return School(
        admin=admin, mensah=await sign_in(mensah_phone), mensah_id=mensah.id, owusu_id=owusu.id, timetable=started.json(),
        slots=slots, maths=str(t.offering_id), english=str(english), science=str(science), class_1a=class_1a,
        class_1b=class_1b, period=str(t.academic_period_id), level=level, teaching=t,
    )


def tid(s: School) -> str:
    return s.timetable["id"]


async def place(client, s: School, offering: str, day: int, label: str, *, headers=None, **body):
    return await client.post(
        f"{API}/timetables/{tid(s)}/entries",
        headers=headers or s.admin,
        json={"courseOfferingId": offering, "startSlotId": s.slots[(day, label)], **body},
    )


async def validate(client, s: School, offering: str, day: int, label: str, **body) -> dict:
    response = await client.post(
        f"{API}/timetables/{tid(s)}/entries/validate",
        headers=s.admin,
        json={"courseOfferingId": offering, "startSlotId": s.slots[(day, label)], **body},
    )
    assert response.status_code == 200, response.text
    return response.json()


class TestTheSchoolDay:
    async def test_slots_on_one_day_never_overlap(self, client, school):
        clash = week(day=[("08:00", "08:40", "TEACHING", "P1"), ("08:30", "09:10", "TEACHING", "P2")], days=[1])
        response = await client.post(
            f"{API}/bell-schedules", headers=school.admin, json={"levelId": str(school.level), "name": "Bad", "slots": clash}
        )
        assert response.status_code == 422
        assert "overlap" in response.json()["detail"]

    async def test_the_first_schedule_is_the_default_and_fixed_once_used(self, client, school):
        listed = (await client.get(f"{API}/bell-schedules?levelId={school.level}", headers=school.admin)).json()["data"]
        assert [(s["isDefault"], s["inUse"], len(s["slots"])) for s in listed] == [(True, True, 25)]
        changed = await client.patch(
            f"{API}/bell-schedules/{listed[0]['id']}", headers=school.admin, json={"slots": week(days=[1])}
        )
        assert changed.status_code == 409


class TestPlacing:
    async def test_a_lesson_is_placed_and_booked(self, client, school):
        assert (await validate(client, school, school.maths, 1, "P1"))["ok"] is True
        response = await place(client, school, school.maths, 1, "P1")
        assert response.status_code == 201, response.text
        entry = response.json()["entry"]
        assert (entry["dayOfWeek"], entry["startTime"], entry["endTime"]) == (1, "08:00:00", "08:40:00")
        assert [c["name"] for c in entry["classGroups"]] == ["1A"]
        async with _factory() as session:
            booked = sorted(
                (await session.scalars(
                    select(TimetableResourceBooking.resource_type).where(TimetableResourceBooking.timetable_entry_id == uuid.UUID(entry["id"]))
                )).all()
            )
        assert booked == ["CLASS_GROUP", "TEACHER"]
        timetable = (await client.get(f"{API}/timetables/{school.period}", headers=school.admin)).json()
        maths = next(o for o in timetable["offerings"] if o["offeringId"] == school.maths)
        assert (maths["placed"], maths["periodsPerWeek"]) == (1, 5)

    async def test_a_teacher_is_never_in_two_classes_at_once(self, client, school):
        await place(client, school, school.maths, 1, "P1")
        checked = await validate(client, school, school.science, 1, "P1")
        assert checked["ok"] is False
        conflict = checked["conflicts"][0]
        assert conflict["type"] == "TEACHER_DOUBLE_BOOKED"
        assert conflict["existing"]["classGroup"] == "1A"
        assert conflict["existing"]["day"] == "MONDAY"
        refused = await place(client, school, school.science, 1, "P1")
        assert refused.status_code == 409
        assert refused.json()["code"] == "SCHEDULING_CONFLICT"
        assert refused.json()["conflicts"][0]["type"] == "TEACHER_DOUBLE_BOOKED"

    async def test_a_class_has_one_lesson_at_a_time_unless_electives_share_a_block(self, client, school, world):
        await place(client, school, school.maths, 1, "P1")
        assert (await validate(client, school, school.english, 1, "P1"))["conflicts"][0]["type"] == "CLASS_DOUBLE_BOOKED"

        # Parallel electives (A18): English and French in one option block.
        french = await _offering(world, school, "FRE", school.class_1a)
        for offering in (school.english, french):
            set_block = await client.patch(
                f"{API}/course-offerings/{offering}/timetabling", headers=school.admin, json={"optionBlockCode": "b1"}
            )
            assert set_block.status_code == 200, set_block.text
            assert set_block.json()["optionBlockCode"] == "B1"
        assert (await place(client, school, school.english, 2, "P1")).status_code == 201
        assert (await place(client, school, french, 2, "P1")).status_code == 201
        # Maths is in no block: it still clashes with both.
        assert (await place(client, school, school.maths, 2, "P1")).status_code == 409

    async def test_a_room_holds_one_class_unless_it_is_shared_and_must_fit_them(self, client, school, world):
        room = await world.room()
        await place(client, school, school.maths, 1, "P1", roomId=str(room))
        checked = await validate(client, school, school.english, 1, "P2", roomId=str(room))
        assert checked["ok"] is True  # a different time
        other = await place(client, school, school.science, 3, "P1", roomId=str(room))
        assert other.status_code == 201
        clash = await validate(client, school, school.english, 3, "P1", roomId=str(room))
        assert {c["type"] for c in clash["conflicts"]} == {"ROOM_DOUBLE_BOOKED"}

        field = await world.room(shared=True, room_type=RoomType.SPORTS_FACILITY)
        assert (await place(client, school, school.science, 4, "P1", roomId=str(field))).status_code == 201
        assert (await validate(client, school, school.english, 4, "P1", roomId=str(field)))["ok"] is True

        tiny = await world.room(capacity=1)
        for name in ("Ama", "Kofi"):
            await world.enrol(await world.student(school.level, name), school.teaching)
        crowded = await validate(client, school, school.maths, 5, "P1", roomId=str(tiny))
        assert crowded["conflicts"][0]["type"] == "ROOM_CAPACITY_EXCEEDED"

    async def test_a_double_period_runs_over_two_teaching_slots_never_a_break(self, client, school):
        made = await client.patch(f"{API}/course-offerings/{school.maths}/timetabling", headers=school.admin, json={"sessionLength": 2})
        assert made.json()["sessionLength"] == 2
        into_break = await validate(client, school, school.maths, 1, "P2")
        assert into_break["conflicts"][0]["type"] == "OUTSIDE_BELL_SCHEDULE"
        assert "break" in into_break["conflicts"][0]["message"]
        double = await place(client, school, school.maths, 1, "P3")
        assert double.status_code == 201, double.text
        assert (double.json()["entry"]["startTime"], double.json()["entry"]["endTime"]) == ("09:40:00", "11:00:00")
        assert (await place(client, school, school.maths, 1, "P4")).status_code == 409  # past the end of the day

    async def test_soft_problems_inform_and_hard_ones_refuse(self, client, school):
        put = await client.put(
            f"{API}/me/unavailability",
            headers=school.mensah,
            json={"items": [
                {"dayOfWeek": 1, "startTime": "08:00", "endTime": "09:00", "kind": "UNAVAILABLE", "reason": "Staff meeting"},
                {"dayOfWeek": 2, "startTime": "08:00", "endTime": "09:00", "kind": "PREFER_NOT"},
            ]},
        )
        assert put.status_code == 200, put.text
        refused = await place(client, school, school.maths, 1, "P1")
        assert refused.json()["conflicts"][0]["type"] == "TEACHER_UNAVAILABLE"
        assert "Staff meeting" in refused.json()["conflicts"][0]["message"]
        warned = await place(client, school, school.maths, 2, "P1")
        assert warned.status_code == 201
        assert [w["type"] for w in warned.json()["warnings"]] == ["TEACHER_PREFERS_NOT"]
        again = await place(client, school, school.maths, 2, "P2")
        assert "SAME_SUBJECT_TWICE_A_DAY" in [w["type"] for w in again.json()["warnings"]]

    async def test_a_teacher_shared_with_another_level_is_checked_there_too(self, client, school, world):
        # A second level, its term overlapping this one (A17).
        other_level = await world.level()
        async with _factory() as session:
            term = AcademicPeriod(
                academic_year_id=school.teaching.academic_year_id, level_id=other_level, period_type=PeriodType.TERM,
                kind=PeriodKind.REGULAR, sequence=1, name="Term 1", start_date=dt.date(school.teaching.year_start, 9, 1),
                end_date=dt.date(school.teaching.year_start, 12, 15), status=PeriodStatus.OPEN,
            )
            session.add(term)
            await session.commit()
            world.periods.append(term.id)
        offering = await world.offering(term.id, await world.course(other_level, code="ICT"))
        await world.assign(offering, school.mensah_id)
        schedule = await bell_schedule(client, school.admin, other_level)
        elsewhere = (await client.post(f"{API}/timetables", headers=school.admin, json={"academicPeriodId": str(term.id)})).json()

        await place(client, school, school.maths, 1, "P1")
        slot = next(s["id"] for s in schedule["slots"] if s["dayOfWeek"] == 1 and s["label"] == "P1")
        response = await client.post(
            f"{API}/timetables/{elsewhere['id']}/entries", headers=school.admin, json={"courseOfferingId": str(offering), "startSlotId": slot}
        )
        assert response.status_code == 409
        assert response.json()["conflicts"][0]["type"] == "TEACHER_DOUBLE_BOOKED"


async def _offering(world, s: School, code: str, class_id: uuid.UUID) -> str:
    """Another subject for a class, tracked by the world so it is cleaned up."""
    offering = await world.offering(uuid.UUID(s.period), await world.course(s.level, code=code))
    await world.audience(offering, class_id)
    return str(offering)


class TestChanging:
    async def test_a_move_carries_the_version_it_was_read_at(self, client, school):
        entry = (await place(client, school, school.maths, 1, "P1")).json()["entry"]
        path = f"{API}/timetables/{tid(school)}/entries/{entry['id']}"
        moved = await client.patch(path, headers=school.admin, json={"startSlotId": school.slots[(3, "P2")], "version": entry["version"]})
        assert moved.status_code == 200, moved.text
        assert moved.json()["entry"]["dayOfWeek"] == 3
        stale = await client.patch(path, headers=school.admin, json={"startSlotId": school.slots[(4, "P2")], "version": entry["version"]})
        assert stale.status_code == 409
        assert stale.json()["code"] == "VERSION_CONFLICT"

    async def test_two_lessons_swap_places_in_one_go(self, client, school):
        maths = (await place(client, school, school.maths, 1, "P1")).json()["entry"]
        english = (await place(client, school, school.english, 1, "P2")).json()["entry"]
        swapped = await client.patch(
            f"{API}/timetables/{tid(school)}/entries:swap",
            headers=school.admin,
            json={"first": {"entryId": maths["id"], "version": maths["version"]}, "second": {"entryId": english["id"], "version": english["version"]}},
        )
        assert swapped.status_code == 200, swapped.text
        places = {e["courseCode"].split("-")[0]: e["startTime"] for e in swapped.json()["data"]}
        assert places == {"MATHS": "08:40:00", "ENG": "08:00:00"}

    async def test_a_pinned_lesson_stays_until_unpinned(self, client, school):
        entry = (await place(client, school, school.maths, 1, "P1")).json()["entry"]
        base = f"{API}/timetables/{tid(school)}/entries/{entry['id']}"
        assert (await client.post(f"{base}/lock", headers=school.admin, json={"locked": True})).json()["isLocked"] is True
        assert (await client.delete(base, headers=school.admin)).status_code == 409
        await client.post(f"{base}/lock", headers=school.admin, json={"locked": False})
        assert (await client.delete(base, headers=school.admin)).status_code == 204

    async def test_a_teacher_given_a_subject_is_checked_against_their_lessons(self, client, school, world):
        await place(client, school, school.maths, 1, "P1")  # Mr Mensah, Monday P1
        art = await _offering(world, school, "ART", school.class_1b)
        await place(client, school, art, 1, "P1")  # 1B, nobody teaching yet
        response = await client.post(
            f"{API}/course-offerings/{art}/teachers", headers=school.admin, json={"teacherUserId": str(school.mensah_id)}
        )
        assert response.status_code == 409
        assert response.json()["code"] == "SCHEDULING_CONFLICT"

    async def test_a_jhs_subject_is_for_one_class(self, client, school):
        response = await client.patch(
            f"{API}/course-offerings/{school.maths}/timetabling",
            headers=school.admin,
            json={"classGroupIds": [str(school.class_1a), str(school.class_1b)]},
        )
        assert response.status_code == 422


class TestTheDatabaseKeepsTheGuarantee:
    async def test_a_clash_written_straight_to_the_database_is_refused(self, client, school):
        entry = (await place(client, school, school.maths, 1, "P1")).json()["entry"]
        async with _factory() as session:
            with pytest.raises(DBAPIError, match="timetable_no_double_booking"):
                await session.execute(
                    text(
                        "INSERT INTO timetable_entries (timetable_id, course_offering_id, day_of_week, start_time, end_time, "
                        "source, created_by, updated_at) SELECT timetable_id, :science, 1, '08:20', '09:00', 'MANUAL', created_by, now() "
                        "FROM timetable_entries WHERE id = :e"
                    ),
                    {"science": school.science, "e": entry["id"]},
                )

    async def test_bookings_follow_the_lesson_whatever_is_sent(self, client, school):
        entry = (await place(client, school, school.maths, 1, "P1")).json()["entry"]
        async with _factory() as session:
            with pytest.raises(DBAPIError, match="append-only"):
                await session.execute(
                    text("UPDATE timetable_resource_bookings SET resource_id = gen_random_uuid() WHERE timetable_entry_id = :e"),
                    {"e": entry["id"]},
                )


class TestPublishing:
    async def test_teachers_pupils_and_parents_see_the_published_timetable(self, client, school, world, make_user, sign_in):
        student_user, student_phone = await make_user("STUDENT")
        pupil = await world.student(school.level, "Ama", user_id=student_user.id)
        await world.enrol(pupil, school.teaching)  # Maths
        parent, parent_phone = await make_user("PARENT")
        await world.link_guardian(parent.id, pupil)

        await place(client, school, school.maths, 1, "P1")
        await place(client, school, school.science, 2, "P1")
        assert (await client.get(f"{API}/timetables/me", headers=school.mensah)).json()["lessons"] == []  # nothing published

        published = await client.post(f"{API}/timetables/{tid(school)}/publish", headers=school.admin, json={"changeSummary": "First"})
        assert published.status_code == 200, published.text
        assert (published.json()["version"], published.json()["lessons"]) == (1, 2)

        mine = (await client.get(f"{API}/timetables/me", headers=school.mensah)).json()
        assert [(l["dayOfWeek"], l["classGroups"]) for l in mine["lessons"]] == [(1, ["1A"]), (2, ["1B"])]
        pupil_view = (await client.get(f"{API}/timetables/me", headers=await sign_in(student_phone))).json()
        assert [l["courseCode"].split("-")[0] for l in pupil_view["lessons"]] == ["MATHS"]
        ref = refs.encode("stu", pupil)
        child = await client.get(f"{API}/timetables/me/children/{ref}", headers=await sign_in(parent_phone))
        assert child.status_code == 200, child.text
        assert len(child.json()["lessons"]) == 1

        # Changes after publishing wait for the next version.
        await place(client, school, school.maths, 3, "P1")
        timetable = (await client.get(f"{API}/timetables/{school.period}", headers=school.admin)).json()
        assert timetable["hasUnpublishedChanges"] is True
        assert len((await client.get(f"{API}/timetables/me", headers=school.mensah)).json()["lessons"]) == 2
        history = (await client.get(f"{API}/timetables/{tid(school)}/versions", headers=school.admin)).json()["data"]
        assert [(v["version"], v["changeSummary"]) for v in history] == [(1, "First")]

    async def test_a_teacher_reads_but_does_not_change_the_timetable(self, client, school):
        assert (await place(client, school, school.maths, 1, "P1", headers=school.mensah)).status_code == 403
