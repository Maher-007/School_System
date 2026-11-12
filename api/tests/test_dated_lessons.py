"""The timetable, stage T3: lessons dated from the published timetable, for
the fortnight ahead, never on a day with no lessons, and feeding registers.

The school day is test_timetable's (P1 08:00, P2 08:40, a break, P3 09:40,
P4 10:20). Mr Mensah teaches Maths to 1A and Science to 1B. The clock is set
to the term's first Monday: the fortnight from it holds no public holiday
(Founder's Day, 21 September, is the first of the term).
"""

from __future__ import annotations

import datetime as dt
import uuid

import pytest_asyncio
from sqlalchemy import update

from app.models.timetable import TimetableEntry
from app.timetable import lessons
from tests import test_timetable
from tests.conftest import _factory
from tests.test_timetable import API, School, place, tid

school = test_timetable.school

DAY = dt.timedelta(days=1)


def first_monday(s: School) -> dt.date:
    start = dt.date(s.teaching.year_start, 9, 1)
    return start + dt.timedelta(days=(8 - start.isoweekday()) % 7)


def at(monkeypatch, day: dt.date, clock: str = "07:00") -> None:
    """The school's clock, for the lessons and the registers alike."""
    when = dt.datetime.combine(day, dt.time.fromisoformat(clock))
    monkeypatch.setattr(lessons, "_clock", lambda: when)


async def placed(client, s: School, offering: str, day: int, label: str) -> dict:
    response = await place(client, s, offering, day, label)
    assert response.status_code == 201, response.text
    return response.json()["entry"]


async def publish(client, s: School) -> None:
    response = await client.post(f"{API}/timetables/{tid(s)}/publish", headers=s.admin, json={})
    assert response.status_code == 200, response.text


async def lessons_of(client, s: School, start: dt.date, end: dt.date, *, pending: bool = False) -> list[tuple]:
    """The teacher's lessons: (date, start, subject) in order."""
    query = f"from={start}&to={end}" + ("&pending=true" if pending else "")
    response = await client.get(f"{API}/class-sessions?{query}", headers=s.mensah)
    assert response.status_code == 200, response.text
    names = {s.maths: "Maths", s.science: "Science", s.english: "English"}
    return [
        (dt.date.fromisoformat(r["sessionDate"]), r["startTime"][:5], names[r["courseOfferingId"]])
        for r in response.json()["data"]
    ]


async def closure(client, s: School, day: dt.date, title: str = "Closed") -> str:
    types = {t["code"]: t["id"] for t in (await client.get(f"{API}/calendar/event-types", headers=s.admin)).json()["data"]}
    made = await client.post(
        f"{API}/calendar/events", headers=s.admin,
        json={"eventTypeId": types["CLOSURE"], "title": title, "levelId": str(s.level), "startDate": str(day), "endDate": str(day)},
    )
    assert made.status_code == 201, made.text
    published = await client.post(f"{API}/calendar/events/{made.json()['id']}/publish", headers=s.admin)
    assert published.status_code == 200, published.text
    return made.json()["id"]


class TestDatingLessons:
    async def test_publishing_dates_the_fortnight_skipping_a_closure(self, client, school, monkeypatch):
        monday = first_monday(school)
        at(monkeypatch, monday)
        await placed(client, school, school.maths, 1, "P1")
        await placed(client, school, school.maths, 3, "P3")
        await placed(client, school, school.science, 2, "P2")
        await closure(client, school, monday + 7 * DAY, "Floods")
        await publish(client, school)

        assert await lessons_of(client, school, monday, monday + 13 * DAY) == [
            (monday, "08:00", "Maths"),
            (monday + DAY, "08:40", "Science"),
            (monday + 2 * DAY, "09:40", "Maths"),
            # The second Monday is closed.
            (monday + 8 * DAY, "08:40", "Science"),
            (monday + 9 * DAY, "09:40", "Maths"),
        ]
        # Nothing has started at seven; at five past eight, Monday's Maths has.
        assert await lessons_of(client, school, monday, monday + 13 * DAY, pending=True) == []
        at(monkeypatch, monday, "08:05")
        assert await lessons_of(client, school, monday, monday, pending=True) == [(monday, "08:00", "Maths")]

    async def test_lessons_ahead_follow_the_timetable_and_started_ones_stay(self, client, school, monkeypatch):
        monday = first_monday(school)
        at(monkeypatch, monday, "08:30")
        maths = await placed(client, school, school.maths, 1, "P1")
        await placed(client, school, school.science, 2, "P2")
        await publish(client, school)
        fortnight = (monday, monday + 13 * DAY)
        assert (monday, "08:00", "Maths") in await lessons_of(client, school, *fortnight)

        moved = await client.patch(
            f"{API}/timetables/{tid(school)}/entries/{maths['id']}", headers=school.admin,
            json={"startSlotId": school.slots[(1, "P3")], "version": maths["version"]},
        )
        assert moved.status_code == 200, moved.text
        await publish(client, school)
        # Today's has started, so it stays at eight; next Monday's moves.
        assert [x for x in await lessons_of(client, school, *fortnight) if x[2] == "Maths"] == [
            (monday, "08:00", "Maths"),
            (monday + 7 * DAY, "09:40", "Maths"),
        ]

        removed = await client.delete(f"{API}/timetables/{tid(school)}/entries/{maths['id']}", headers=school.admin)
        assert removed.status_code == 204, removed.text
        await publish(client, school)
        assert await lessons_of(client, school, *fortnight) == [
            (monday, "08:00", "Maths"),
            (monday + DAY, "08:40", "Science"),
            (monday + 8 * DAY, "08:40", "Science"),
        ]

    async def test_a_closure_takes_off_lessons_not_taken_and_lifting_it_brings_ahead_ones_back(
        self, client, school, monkeypatch
    ):
        monday = first_monday(school)
        at(monkeypatch, monday)
        await placed(client, school, school.maths, 1, "P1")
        await placed(client, school, school.maths, 3, "P3")
        await publish(client, school)

        # Wednesday noon: Monday's register was never taken. The office
        # records Monday's closure after the event, and one next Wednesday.
        wednesday = monday + 2 * DAY
        at(monkeypatch, wednesday, "12:00")
        await closure(client, school, monday, "Burst pipe")
        ahead = await closure(client, school, wednesday + 7 * DAY, "Inter-schools")
        fortnight = (monday, monday + 13 * DAY)
        assert await lessons_of(client, school, *fortnight) == [
            (wednesday, "09:40", "Maths"),
            (monday + 7 * DAY, "08:00", "Maths"),
        ]

        cancelled = await client.post(f"{API}/calendar/events/{ahead}/cancel", headers=school.admin)
        assert cancelled.status_code == 200, cancelled.text
        # Back for the day ahead; a day gone by is not filled in again.
        assert await lessons_of(client, school, *fortnight) == [
            (wednesday, "09:40", "Maths"),
            (monday + 7 * DAY, "08:00", "Maths"),
            (wednesday + 7 * DAY, "09:40", "Maths"),
        ]

    async def test_days_nobody_asked_about_are_filled_in(self, client, school, monkeypatch):
        monday = first_monday(school)
        at(monkeypatch, monday)
        for day in (1, 2, 3):
            await placed(client, school, school.maths, day, "P1")
        await publish(client, school)
        # Nobody looks for over two weeks: the days after the fortnight are
        # dated when someone next does, and are waiting to be taken. Founder's
        # Day (21 September, or the next weekday) may fall among them.
        later = monday + 16 * DAY
        at(monkeypatch, later, "12:00")
        missed = [monday + 14 * DAY, monday + 15 * DAY, later]
        days = await client.get(
            f"{API}/calendar/non-instructional-days?from={missed[0]}&to={later}&levelId={school.level}", headers=school.mensah
        )
        closed = {dt.date.fromisoformat(d["day"]) for d in days.json()["data"] if d["blocksClasses"]}
        expected = [(day, "08:00", "Maths") for day in missed if day not in closed]
        assert expected
        assert await lessons_of(client, school, missed[0], later, pending=True) == expected
        assert max(day for day, *_ in await lessons_of(client, school, later, later + 13 * DAY)) > later + 7 * DAY

    async def test_lessons_follow_the_dates_a_lesson_runs(self, client, school, monkeypatch):
        """Applied after the term began, a timetable ends its old lessons the
        day before its new ones start; the published version carries both."""
        monday = first_monday(school)
        at(monkeypatch, monday)
        old = await placed(client, school, school.maths, 1, "P1")
        new = await placed(client, school, school.maths, 1, "P3")
        async with _factory() as db:
            await db.execute(update(TimetableEntry).where(TimetableEntry.id == uuid.UUID(old["id"])).values(valid_to=monday + 6 * DAY))
            await db.execute(update(TimetableEntry).where(TimetableEntry.id == uuid.UUID(new["id"])).values(valid_from=monday + 7 * DAY))
            await db.commit()
        await publish(client, school)

        assert await lessons_of(client, school, monday, monday + 13 * DAY) == [
            (monday, "08:00", "Maths"),
            (monday + 7 * DAY, "09:40", "Maths"),
        ]
        # The teacher's week is this week's: the old lesson, not both.
        mine = (await client.get(f"{API}/timetables/me", headers=school.mensah)).json()["lessons"]
        assert [(x["dayOfWeek"], x["startTime"][:5]) for x in mine] == [(1, "08:00")]


class TestRegisters:
    @pytest_asyncio.fixture
    async def pupil(self, world, school):
        student = await world.student(school.level, "Ama")
        await world.enrol(student, school.teaching)
        return student

    async def lesson_today(self, client, school, monkeypatch) -> dict:
        monday = first_monday(school)
        at(monkeypatch, monday, "08:10")
        await placed(client, school, school.maths, 1, "P1")
        await publish(client, school)
        response = await client.get(f"{API}/class-sessions?pending=true", headers=school.mensah)
        [lesson] = response.json()["data"]
        assert (lesson["status"], lesson["timetableId"]) == ("SCHEDULED", tid(school))
        return lesson

    async def test_taking_the_register_marks_the_lesson_held(self, client, school, pupil, monkeypatch):
        lesson = await self.lesson_today(client, school, monkeypatch)
        taken = await client.put(
            f"{API}/class-sessions/{lesson['id']}/register", headers=school.mensah,
            json={"marks": [{"studentId": str(pupil), "status": "PRESENT"}]},
        )
        assert taken.status_code == 200, taken.text
        listed = (await client.get(f"{API}/class-sessions?date={lesson['sessionDate']}", headers=school.mensah)).json()["data"]
        assert [x["status"] for x in listed] == ["HELD"]
        assert (await client.get(f"{API}/class-sessions?pending=true", headers=school.mensah)).json()["data"] == []
        # And it happened, so it cannot be cancelled.
        refused = await client.patch(
            f"{API}/class-sessions/{lesson['id']}", headers=school.mensah, json={"status": "CANCELLED", "cancellationReason": "Ill"}
        )
        assert refused.status_code == 409

    async def test_a_lesson_that_did_not_happen_is_cancelled_with_a_reason(self, client, school, pupil, monkeypatch):
        lesson = await self.lesson_today(client, school, monkeypatch)
        url = f"{API}/class-sessions/{lesson['id']}"
        no_reason = await client.patch(url, headers=school.mensah, json={"status": "CANCELLED"})
        assert no_reason.status_code in (400, 422)
        cancelled = await client.patch(url, headers=school.mensah, json={"status": "CANCELLED", "cancellationReason": "Sports trip"})
        assert (cancelled.json()["status"], cancelled.json()["cancellationReason"]) == ("CANCELLED", "Sports trip")
        assert (await client.get(f"{API}/class-sessions?pending=true", headers=school.mensah)).json()["data"] == []
        register = await client.put(
            f"{url}/register", headers=school.mensah, json={"marks": [{"studentId": str(pupil), "status": "PRESENT"}]}
        )
        assert register.status_code == 409
        # Publishing again leaves a cancelled lesson as it is.
        await publish(client, school)
        back = await client.patch(url, headers=school.mensah, json={"status": "SCHEDULED"})
        assert (back.json()["status"], back.json()["cancellationReason"]) == ("SCHEDULED", None)
        # Taking registers, and so cancelling lessons, is the teacher's.
        other = await client.patch(url, headers=school.admin, json={"status": "SCHEDULED"})
        assert other.status_code == 403
