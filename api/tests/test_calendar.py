"""The academic calendar: Ghana's public holidays worked out from their rules,
events that stop lessons, and the one list of days with no lessons.

Holidays and events are the whole school's, so each test works in a year of
its own, far from any real one and from the teaching worlds (3500-3999).
"""

from __future__ import annotations

import datetime as dt
import random
import uuid

import pytest_asyncio
from sqlalchemy import delete, select

from app.calendar import holidays
from app.models.calendar import CalendarEvent, PublicHolidayOccurrence
from tests.conftest import TEST_PASSWORD, _factory

API = "/api/v1"
NF = "NEXT_FREE_WEEKDAY"


def rule(name: str, kind: str, **fields) -> holidays.Rule:
    return holidays.Rule(id=uuid.uuid4(), name=name, rule_type=kind, **fields)


def worked(rules, year) -> dict[str, tuple[dt.date, dt.date, bool]]:
    return {w.name: (w.actual, w.observed, w.provisional) for w in holidays.work_out(rules, year)}


class TestWorkingOutHolidays:
    def test_easter(self):
        assert [holidays.easter(y) for y in (2024, 2025, 2026, 2027, 2038)] == [
            dt.date(2024, 3, 31), dt.date(2025, 4, 20), dt.date(2026, 4, 5), dt.date(2027, 3, 28), dt.date(2038, 4, 25),
        ]

    def test_weekend_holidays_move_to_the_next_free_weekday(self):
        christmas = [
            rule("Christmas Day", "FIXED_DATE", month=12, day=25, weekend_substitution=NF),
            rule("Boxing Day", "FIXED_DATE", month=12, day=26, weekend_substitution=NF),
        ]
        # 2026: Friday the 25th stays; Saturday the 26th is Monday (Appendix A).
        assert worked(christmas, 2026) == {
            "Christmas Day": (dt.date(2026, 12, 25), dt.date(2026, 12, 25), False),
            "Boxing Day": (dt.date(2026, 12, 26), dt.date(2026, 12, 28), False),
        }
        # 2027: Saturday and Sunday, so Monday and then Tuesday.
        assert worked(christmas, 2027) == {
            "Christmas Day": (dt.date(2027, 12, 25), dt.date(2027, 12, 27), False),
            "Boxing Day": (dt.date(2027, 12, 26), dt.date(2027, 12, 28), False),
        }

    def test_a_holiday_already_decided_is_not_moved_onto(self):
        new_year = [rule("New Year's Day", "FIXED_DATE", month=1, day=1, weekend_substitution=NF)]
        # Saturday 1 January 2028, and the Monday already an announced holiday.
        assert worked(new_year, 2028)["New Year's Day"][1] == dt.date(2028, 1, 3)
        moved = holidays.work_out(new_year, 2028, taken=[dt.date(2028, 1, 3)])
        assert moved[0].observed == dt.date(2028, 1, 4)

    def test_midweek_holidays_the_president_may_move_are_provisional(self):
        republic = [rule("Republic Day", "FIXED_DATE", month=7, day=1, weekend_substitution=NF, midweek_relocation_possible=True)]
        assert worked(republic, 2026)["Republic Day"] == (dt.date(2026, 7, 1), dt.date(2026, 7, 1), True)  # a Wednesday
        assert worked(republic, 2027)["Republic Day"][2] is True  # a Thursday
        assert worked(republic, 2030)["Republic Day"][2] is False  # a Monday
        # A Saturday, so the Monday: not midweek, so nothing to confirm.
        assert worked(republic, 2028)["Republic Day"] == (dt.date(2028, 7, 1), dt.date(2028, 7, 3), False)

    def test_nth_and_last_weekdays_and_easter_offsets(self):
        rules = [
            rule("Farmers' Day", "NTH_WEEKDAY_OF_MONTH", month=12, weekday=5, nth=1),
            rule("Last Monday of May", "NTH_WEEKDAY_OF_MONTH", month=5, weekday=1, nth=-1),
            rule("Good Friday", "EASTER_OFFSET", easter_offset_days=-2),
            rule("Easter Monday", "EASTER_OFFSET", easter_offset_days=1),
            rule("Leap day", "FIXED_DATE", month=2, day=29),
            rule("Eid al-Fitr", "ANNOUNCED"),
        ]
        days = worked(rules, 2026)
        assert days["Farmers' Day"][0] == dt.date(2026, 12, 4)
        assert days["Last Monday of May"][0] == dt.date(2026, 5, 25)
        assert days["Good Friday"][0] == dt.date(2026, 4, 3)
        assert days["Easter Monday"][0] == dt.date(2026, 4, 6)
        # No 29 February in 2026, and an announced holiday has no rule to follow.
        assert "Leap day" not in days and "Eid al-Fitr" not in days


# ── Over HTTP ───────────────────────────────────────────────────────────────


@pytest_asyncio.fixture
async def year():
    """A far-off year with nothing in it, emptied again afterwards."""
    async with _factory() as db:
        taken = set((await db.scalars(select(PublicHolidayOccurrence.year).distinct())).all())
        chosen = random.choice([y for y in range(5000, 9000) if y not in taken])
    yield chosen
    async with _factory() as db:
        await db.execute(delete(PublicHolidayOccurrence).where(PublicHolidayOccurrence.year == chosen))
        await db.execute(
            delete(CalendarEvent).where(
                CalendarEvent.start_date >= dt.date(chosen, 1, 1), CalendarEvent.start_date <= dt.date(chosen, 12, 31)
            )
        )
        await db.commit()


@pytest_asyncio.fixture
async def people(make_user, sign_in) -> dict[str, dict[str, str]]:
    signed_in = {}
    for role in ("SUPERADMIN", "ADMIN", "TEACHER", "STUDENT"):
        _, phone = await make_user(role)
        signed_in[role] = await sign_in(phone)
    return signed_in


async def step_up(client, headers) -> None:
    response = await client.post(f"{API}/auth/step-up", headers=headers, json={"method": "PASSWORD", "password": TEST_PASSWORD})
    assert response.status_code == 200, response.text


async def holiday_year(client, headers, year) -> dict:
    response = await client.get(f"{API}/calendar/holidays?year={year}", headers=headers)
    assert response.status_code == 200, response.text
    return response.json()


def by_code(year_out: dict) -> dict[str, dict]:
    return {h["ruleCode"] or h["name"]: h for h in year_out["holidays"]}


class TestHolidays:
    async def test_a_year_is_worked_out_the_first_time_it_is_read(self, client, people, year):
        first = await holiday_year(client, people["TEACHER"], year)
        codes = by_code(first)
        # Every rule in force but the three announced each year; the repealed
        # 4 August holiday is not among them.
        assert sorted(codes) == sorted([
            "NEW_YEAR", "CONSTITUTION_DAY", "INDEPENDENCE_DAY", "GOOD_FRIDAY", "EASTER_MONDAY", "MAY_DAY",
            "REPUBLIC_DAY", "FOUNDERS_DAY", "FARMERS_DAY", "CHRISTMAS", "BOXING_DAY",
        ])
        assert {a["code"] for a in first["toAnnounce"]} == {"EID_AL_FITR", "SHAQQ_DAY", "EID_AL_ADHA"}
        assert codes["GOOD_FRIDAY"]["observedDate"] == str(holidays.easter(year) - dt.timedelta(days=2))
        for h in first["holidays"]:
            day = dt.date.fromisoformat(h["observedDate"])
            assert day.isoweekday() <= 5, h
            assert h["status"] == ("PROVISIONAL" if h["movable"] and day.isoweekday() in (2, 3, 4) else "COMPUTED")
        # Read again: the same rows, not a second set.
        again = await holiday_year(client, people["TEACHER"], year)
        assert [h["id"] for h in again["holidays"]] == [h["id"] for h in first["holidays"]]

    async def test_holidays_are_the_superadmins_after_a_fresh_step_up(self, client, people, year):
        await holiday_year(client, people["ADMIN"], year)
        body = {"name": "Day of national mourning", "date": f"{year}-06-10"}
        assert (await client.post(f"{API}/calendar/holidays", headers=people["ADMIN"], json=body)).status_code == 403
        refused = await client.post(f"{API}/calendar/holidays", headers=people["SUPERADMIN"], json=body)
        assert refused.status_code == 403 and refused.json()["code"] == "STEP_UP_REQUIRED"
        await step_up(client, people["SUPERADMIN"])
        made = await client.post(f"{API}/calendar/holidays", headers=people["SUPERADMIN"], json=body)
        assert made.status_code == 201, made.text
        assert (made.json()["source"], made.json()["status"], made.json()["confirmedByName"]) == (
            "ADMIN_DECLARED", "CONFIRMED", "Test Superadmin",
        )
        days = await client.get(
            f"{API}/calendar/non-instructional-days?from={year}-06-10&to={year}-06-10", headers=people["TEACHER"]
        )
        assert [(d["reason"], d["levelId"], d["blocksClasses"]) for d in days.json()["data"]] == [
            ("Day of national mourning", None, True)
        ]

    async def test_an_announced_holiday_is_entered_once_a_year(self, client, people, year):
        su = people["SUPERADMIN"]
        await step_up(client, su)
        eid = next(a for a in (await holiday_year(client, su, year))["toAnnounce"] if a["code"] == "EID_AL_FITR")
        entered = await client.post(
            f"{API}/calendar/holidays", headers=su, json={"ruleId": eid["ruleId"], "date": f"{year}-03-20", "provisional": True}
        )
        assert entered.status_code == 201, entered.text
        assert (entered.json()["name"], entered.json()["status"]) == ("Eid al-Fitr", "PROVISIONAL")
        again = await client.post(f"{API}/calendar/holidays", headers=su, json={"ruleId": eid["ruleId"], "date": f"{year}-03-21"})
        assert again.status_code == 409 and "already on the calendar" in again.json()["detail"]
        assert "EID_AL_FITR" not in {a["code"] for a in (await holiday_year(client, su, year))["toAnnounce"]}
        # A holiday with a rule to follow is not entered by hand.
        christmas = by_code(await holiday_year(client, su, year))["CHRISTMAS"]
        fixed = await client.post(
            f"{API}/calendar/holidays", headers=su, json={"ruleId": christmas["ruleId"], "date": f"{year}-12-24"}
        )
        assert fixed.status_code == 422 and "worked out from its rule" in fixed.json()["detail"]

    async def test_confirmed_moved_and_removed_dates_survive_working_the_year_out_again(self, client, people, year):
        su = people["SUPERADMIN"]
        await step_up(client, su)
        codes = by_code(await holiday_year(client, su, year))
        republic, may_day, farmers = codes["REPUBLIC_DAY"], codes["MAY_DAY"], codes["FARMERS_DAY"]
        actual = dt.date.fromisoformat(republic["actualDate"])

        too_far = await client.post(
            f"{API}/calendar/holidays/{republic['id']}/confirm", headers=su,
            json={"observedDate": str(actual + dt.timedelta(days=9))},
        )
        assert too_far.status_code == 422 and "by a week at most" in too_far.json()["detail"]
        moved_to = actual + dt.timedelta(days=2)
        confirmed = await client.post(
            f"{API}/calendar/holidays/{republic['id']}/confirm", headers=su, json={"observedDate": str(moved_to), "notes": "Gazette"}
        )
        assert confirmed.status_code == 200, confirmed.text
        assert (confirmed.json()["status"], confirmed.json()["observedDate"], confirmed.json()["adminModified"]) == (
            "CONFIRMED", str(moved_to), True,
        )
        renamed = await client.patch(f"{API}/calendar/holidays/{may_day['id']}", headers=su, json={"name": "Workers Day"})
        assert renamed.status_code == 422
        assert (await client.delete(f"{API}/calendar/holidays/{farmers['id']}", headers=su)).status_code == 204

        recomputed = await client.post(f"{API}/calendar/holidays/recompute?year={year}", headers=su)
        assert recomputed.status_code == 200, recomputed.text
        after = by_code(recomputed.json())
        assert after["REPUBLIC_DAY"]["observedDate"] == str(moved_to)
        assert after["FARMERS_DAY"]["status"] == "CANCELLED"
        assert after["MAY_DAY"]["id"] == may_day["id"] and len(after) == len(codes)
        # A holiday taken off the calendar stops no lessons.
        days = await client.get(
            f"{API}/calendar/non-instructional-days?from={farmers['observedDate']}&to={farmers['observedDate']}", headers=su
        )
        assert [d for d in days.json()["data"] if d["source"] == "HOLIDAY"] == []


async def event(client, headers, **body) -> dict:
    response = await client.post(f"{API}/calendar/events", headers=headers, json=body)
    assert response.status_code == 201, response.text
    return response.json()


async def events(client, headers, year, *, drafts=False) -> list[dict]:
    query = f"from={year}-01-01&to={year}-12-31" + ("&includeDrafts=true" if drafts else "")
    response = await client.get(f"{API}/calendar/events?{query}", headers=headers)
    assert response.status_code == 200, response.text
    return response.json()["data"]


async def event_days(client, headers, level, start, end) -> list[dict]:
    response = await client.get(
        f"{API}/calendar/non-instructional-days?from={start}&to={end}&levelId={level}", headers=headers
    )
    assert response.status_code == 200, response.text
    return [d for d in response.json()["data"] if d["source"] == "EVENT"]


@pytest_asyncio.fixture
async def kinds(client, people) -> dict[str, dict]:
    response = await client.get(f"{API}/calendar/event-types", headers=people["TEACHER"])
    return {t["code"]: t for t in response.json()["data"]}


class TestEvents:
    async def test_a_draft_is_seen_only_by_those_who_manage_it_until_published(self, client, people, kinds, world, year):
        level = await world.level()
        brk = await event(
            client, people["ADMIN"], eventTypeId=kinds["MID_TERM_BREAK"]["id"], title="Mid-term break",
            levelId=str(level), startDate=f"{year}-10-28", endDate=f"{year}-10-30",
        )
        assert (brk["status"], brk["blocksClasses"], brk["visibility"]) == ("DRAFT", True, "PUBLIC")
        assert await events(client, people["TEACHER"], year, drafts=True) == []
        assert [e["id"] for e in await events(client, people["ADMIN"], year, drafts=True)] == [brk["id"]]
        assert await event_days(client, people["TEACHER"], level, f"{year}-10-01", f"{year}-10-31") == []

        published = await client.post(f"{API}/calendar/events/{brk['id']}/publish", headers=people["ADMIN"])
        assert published.json()["status"] == "PUBLISHED"
        assert [e["title"] for e in await events(client, people["TEACHER"], year)] == ["Mid-term break"]
        days = await event_days(client, people["TEACHER"], level, f"{year}-10-01", f"{year}-10-31")
        assert [(d["day"], d["reason"], d["blocksClasses"]) for d in days] == [
            (f"{year}-10-{n}", "Mid-term break", True) for n in (28, 29, 30)
        ]
        # Another level's days are its own.
        assert await event_days(client, people["TEACHER"], await world.level(), f"{year}-10-01", f"{year}-10-31") == []

    async def test_cancelled_events_stay_listed_and_stop_nothing(self, client, people, kinds, world, year):
        level = await world.level()
        closure = await event(
            client, people["ADMIN"], eventTypeId=kinds["CLOSURE"]["id"], title="Floods", levelId=str(level),
            startDate=f"{year}-05-12", endDate=f"{year}-05-12",
        )
        early = await client.post(f"{API}/calendar/events/{closure['id']}/cancel", headers=people["ADMIN"])
        assert early.status_code == 409 and "delete it instead" in early.json()["detail"]
        await client.post(f"{API}/calendar/events/{closure['id']}/publish", headers=people["ADMIN"])
        assert [d["reason"] for d in await event_days(client, people["TEACHER"], level, f"{year}-05-12", f"{year}-05-12")] == ["Floods"]
        assert (await client.delete(f"{API}/calendar/events/{closure['id']}", headers=people["ADMIN"])).status_code == 409
        cancelled = await client.post(f"{API}/calendar/events/{closure['id']}/cancel", headers=people["ADMIN"])
        assert cancelled.json()["status"] == "CANCELLED"
        assert [e["status"] for e in await events(client, people["TEACHER"], year)] == ["CANCELLED"]
        assert await event_days(client, people["TEACHER"], level, f"{year}-05-12", f"{year}-05-12") == []
        changed = await client.patch(f"{API}/calendar/events/{closure['id']}", headers=people["ADMIN"], json={"title": "Floods again"})
        assert changed.status_code == 409

        draft = await event(
            client, people["ADMIN"], eventTypeId=kinds["OTHER"]["id"], title="Maybe", levelId=str(level),
            startDate=f"{year}-05-13", endDate=f"{year}-05-13",
        )
        assert (await client.delete(f"{API}/calendar/events/{draft['id']}", headers=people["ADMIN"])).status_code == 204

    async def test_only_a_whole_day_can_stop_lessons(self, client, people, kinds, world, year):
        level = await world.level()
        timed = {
            "title": "Speech day", "levelId": str(level), "startDate": f"{year}-07-02", "endDate": f"{year}-07-02",
            "allDay": False, "startTime": "10:00", "endTime": "13:00",
        }
        refused = await client.post(
            f"{API}/calendar/events", headers=people["ADMIN"], json={"eventTypeId": kinds["CLOSURE"]["id"], **timed}
        )
        assert refused.status_code == 422 and "whole days" in refused.json()["detail"]
        made = await event(
            client, people["ADMIN"], eventTypeId=kinds["CLOSURE"]["id"], blocksClasses=False, blocksExams=False, **timed
        )
        assert (made["blocksClasses"], made["startTime"]) == (False, "10:00:00")
        # Made all day, its times go; put back to its type, it stops lessons.
        whole = await client.patch(
            f"{API}/calendar/events/{made['id']}", headers=people["ADMIN"],
            json={"allDay": True, "blocksClasses": None, "blocksExams": None},
        )
        assert whole.status_code == 200, whole.text
        assert (whole.json()["allDay"], whole.json()["startTime"], whole.json()["blocksClasses"]) == (True, None, True)
        backwards = await client.patch(f"{API}/calendar/events/{made['id']}", headers=people["ADMIN"], json={"endDate": f"{year}-07-01"})
        assert backwards.status_code == 422

    async def test_pupils_do_not_see_staff_only_events_and_teachers_cannot_add_any(self, client, people, kinds, world, year):
        level = await world.level()
        for title, visibility in (("Staff briefing", "STAFF_ONLY"), ("Sports day", "ALL_USERS")):
            made = await event(
                client, people["ADMIN"], eventTypeId=kinds["SPORTS_DAY"]["id"], title=title, levelId=str(level),
                startDate=f"{year}-03-03", endDate=f"{year}-03-03", visibility=visibility,
            )
            await client.post(f"{API}/calendar/events/{made['id']}/publish", headers=people["ADMIN"])
        assert [e["title"] for e in await events(client, people["TEACHER"], year)] == ["Sports day", "Staff briefing"]
        assert [e["title"] for e in await events(client, people["STUDENT"], year)] == ["Sports day"]
        attempt = await client.post(
            f"{API}/calendar/events", headers=people["TEACHER"],
            json={"eventTypeId": kinds["OTHER"]["id"], "title": "Mine", "startDate": f"{year}-03-04", "endDate": f"{year}-03-04"},
        )
        assert attempt.status_code == 403

    async def test_an_event_for_a_term_is_for_its_level(self, client, people, kinds, world):
        level = await world.level()
        t = await world.teaching(level)
        day = f"{t.year_start}-10-02"
        made = await event(
            client, people["ADMIN"], eventTypeId=kinds["PTA_MEETING"]["id"], title="PTA",
            academicPeriodId=str(t.academic_period_id), startDate=day, endDate=day,
        )
        assert (made["levelId"], made["levelName"]) == (str(level), "Harness level")
        mismatch = await client.post(
            f"{API}/calendar/events", headers=people["ADMIN"],
            json={
                "eventTypeId": kinds["PTA_MEETING"]["id"], "title": "PTA", "levelId": str(await world.level()),
                "academicPeriodId": str(t.academic_period_id), "startDate": day, "endDate": day,
            },
        )
        assert mismatch.status_code == 422 and "another level" in mismatch.json()["detail"]

    async def test_ranges_are_checked(self, client, people, year):
        backwards = await client.get(f"{API}/calendar/events?from={year}-02-01&to={year}-01-01", headers=people["TEACHER"])
        assert backwards.status_code == 422
        too_long = await client.get(
            f"{API}/calendar/non-instructional-days?from={year}-01-01&to={year + 2}-01-01", headers=people["TEACHER"]
        )
        assert too_long.status_code == 422 and "at most 400 days" in too_long.json()["detail"]
        assert (await client.get(f"{API}/calendar/holidays?year=12000", headers=people["TEACHER"])).status_code in (400, 422)
