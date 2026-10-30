"""The timetable generator, stage T2: it proposes, someone reviews, and only
applying changes the timetable.

The school is test_timetable's: four teaching periods a day (a break after
P2), Monday to Friday. Mr Mensah teaches Maths to 1A and Science to 1B; Miss
Owusu teaches English to 1A. Each subject has five periods a week.
"""

from __future__ import annotations

import datetime as dt
import uuid

import pytest
from sqlalchemy import select, text, update
from sqlalchemy.exc import DBAPIError

from app.models.academic import AcademicPeriod
from app.models.enums import GenerationScope, GenerationStatus
from app.models.timetable import TimetableEntry, TimetableGenerationRun
from app.timetable import generation
from app.timetable.solver import Busy, Need, Problem, Room, Slot, lesson_lengths, solve
from tests import test_timetable
from tests.conftest import _factory
from tests.test_timetable import API, School, place, tid

school = test_timetable.school


# ── The solver on its own ───────────────────────────────────────────────────


def day_slots(days=range(1, 6)) -> list[Slot]:
    """P1, P2, a break, P3, P4: two runs of two."""
    slots = []
    for d in days:
        for i, (start, run) in enumerate([(480, 0), (520, 0), (580, 1), (620, 1)]):
            slots.append(Slot(f"{d}-P{i + 1}", d, start, start + 40, d * 10 + run))
    return slots


def clashes(solution, needs: list[Need]) -> list[str]:
    by_id = {n.offering_id: n for n in needs}
    found = []
    seen: dict[tuple[str, str], list[tuple[int, int, str | None]]] = {}
    for p in solution.placements:
        n = by_id[p.offering_id]
        lo, hi = (p.day - 1) * 1440 + p.start, (p.day - 1) * 1440 + p.end
        keys = [("T", t) for t in n.teachers] + [("C", c) for c in n.classes] + ([("R", p.room_id)] if p.room_id else [])
        for key in keys:
            for other_lo, other_hi, block in seen.get(key, []):
                if lo < other_hi and other_lo < hi and not (key[0] == "C" and n.block and n.block == block):
                    found.append(f"{key} at {p.day}/{p.start}")
            seen.setdefault(key, []).append((lo, hi, n.block))
    return found


class TestTheSolver:
    def test_lessons_come_in_the_subjects_session_length(self):
        assert lesson_lengths(5, 2) == (2, 2, 1)
        assert lesson_lengths(4, 1) == (1, 1, 1, 1)
        assert lesson_lengths(0, 2) == ()

    def test_everything_is_placed_and_nobody_is_in_two_places(self):
        needs = [
            Need("maths-1a", "Maths", ("1A",), ("mensah",), None, (2, 2, 1)),
            Need("sci-1b", "Science", ("1B",), ("mensah",), None, (2, 2, 1)),
            Need("eng-1a", "English", ("1A",), ("owusu",), None, (1, 1, 1, 1, 1)),
            Need("eng-1b", "English", ("1B",), ("owusu",), None, (1, 1, 1, 1, 1)),
        ]
        solution = solve(Problem(day_slots(), needs, seed=3, time_limit=2))
        assert solution.unplaced == []
        assert len(solution.placements) == 16
        assert clashes(solution, needs) == []
        # A double is two periods together, never across the break.
        for p in solution.placements:
            assert p.end - p.start in (40, 80)
            if p.end - p.start == 80:
                assert p.slot_id.endswith(("P1", "P3"))

    def test_what_is_already_there_is_worked_around(self):
        # Mensah teaches elsewhere all Monday and Tuesday.
        busy = {("TEACHER", "mensah"): [Busy(lo, lo + 40) for d in (1, 2) for lo in ((d - 1) * 1440 + s for s in (480, 520, 580, 620))]}
        needs = [Need("maths", "Maths", ("1A",), ("mensah",), None, (1,) * 5)]
        solution = solve(Problem(day_slots(), needs, busy=busy, seed=1, time_limit=1))
        assert solution.unplaced == []
        assert {p.day for p in solution.placements} <= {3, 4, 5}

    def test_what_cannot_be_placed_says_why(self):
        # Available only on Friday's four periods; six lessons to place.
        unavailable = {"mensah": [((d - 1) * 1440, (d - 1) * 1440 + 1440, True) for d in (1, 2, 3, 4)]}
        needs = [Need("maths", "Maths", ("1A",), ("mensah",), None, (1,) * 6)]
        solution = solve(Problem(day_slots(), needs, unavailable=unavailable, seed=1, time_limit=1))
        assert len(solution.placements) == 4
        assert [u.reason for u in solution.unplaced] == ["TEACHER_UNAVAILABLE"] * 2

    def test_electives_of_one_block_share_the_class_time(self):
        # One day of four periods; two electives of four periods each.
        needs = [
            Need("art", "Art", ("2A",), ("t1",), "B1", (1,) * 4),
            Need("music", "Music", ("2A",), ("t2",), "B1", (1,) * 4),
        ]
        solution = solve(Problem(day_slots(days=[1]), needs, seed=1, time_limit=1))
        assert solution.unplaced == []
        apart = [Need("art", "Art", ("2A",), ("t1",), None, (1,) * 4), Need("music", "Music", ("2A",), ("t2",), None, (1,) * 4)]
        assert len(solve(Problem(day_slots(days=[1]), apart, seed=1, time_limit=1)).unplaced) == 4

    def test_a_subject_that_needs_a_lab_gets_one_that_fits(self):
        rooms = [Room("small-lab", "SCIENCE_LAB", 20), Room("lab", "SCIENCE_LAB", 45), Room("c1", "CLASSROOM", 50)]
        needs = [
            Need("sci-1a", "Science", ("1A",), ("t1",), None, (1, 1), room_type="SCIENCE_LAB", size=40),
            Need("sci-1b", "Science", ("1B",), ("t2",), None, (1, 1), room_type="SCIENCE_LAB", size=40),
        ]
        solution = solve(Problem(day_slots(days=[1]), needs, rooms=rooms, seed=1, time_limit=1))
        assert solution.unplaced == []
        assert {p.room_id for p in solution.placements} == {"lab"}
        assert clashes(solution, needs) == []
        # Six lessons for one lab on a four-period day: two cannot go.
        many = [Need("sci", "Science", ("1A",), ("t1",), None, (1,) * 3, room_type="SCIENCE_LAB", size=40),
                Need("sci2", "Science", ("1B",), ("t2",), None, (1,) * 3, room_type="SCIENCE_LAB", size=40)]
        short = solve(Problem(day_slots(days=[1]), many, rooms=rooms, seed=1, time_limit=1))
        assert sorted(u.reason for u in short.unplaced) == ["NO_ROOM", "NO_ROOM"]

    def test_the_same_seed_gives_the_same_timetable(self):
        needs = [Need("m", "Maths", ("1A",), ("t1",), None, (2, 1, 1)), Need("e", "English", ("1A",), ("t2",), None, (1,) * 4)]
        first = solve(Problem(day_slots(), needs, seed=7, time_limit=1))
        again = solve(Problem(day_slots(), needs, seed=7, time_limit=1))
        assert first.placements == again.placements


# ── Through the API ─────────────────────────────────────────────────────────


async def generate(client, s: School, *, scope="FULL", ids=(), headers=None, **params) -> dict:
    body = {"timetableId": tid(s), "scope": scope, "scopeIds": [str(i) for i in ids], "timeLimitSeconds": 1, "seed": 1, **params}
    started = await client.post(f"{API}/timetable-runs", headers=headers or s.admin, json=body)
    assert started.status_code == 202, started.text
    assert started.json()["status"] == "QUEUED"
    # The run is made once the 202 has gone; by the time the test client
    # returns, it has been.
    run = await client.get(f"{API}/timetable-runs/{started.json()['id']}", headers=s.admin)
    assert run.status_code == 200, run.text
    return run.json()


async def apply(client, s: School, run: dict, **body):
    return await client.post(f"{API}/timetable-runs/{run['id']}/apply", headers=s.admin, json=body)


async def timetable(client, s: School) -> dict:
    return (await client.get(f"{API}/timetables/{s.period}", headers=s.admin)).json()


async def bookings_clash() -> int:
    async with _factory() as db:
        return int(await db.scalar(text(
            "SELECT count(*) FROM timetable_resource_bookings a JOIN timetable_resource_bookings b "
            "ON a.resource_type = b.resource_type AND a.resource_id = b.resource_id AND a.id < b.id "
            "AND a.week_minutes && b.week_minutes AND a.effective_dates && b.effective_dates AND a.parallel_key <> b.parallel_key"
        )))


class TestGenerating:
    async def test_a_run_proposes_and_nothing_changes_until_it_is_applied(self, client, school):
        run = await generate(client, school)
        assert run["status"] == "SUCCEEDED", run
        assert run["metrics"]["lessons"] == run["metrics"]["placed"] == 15
        assert len(run["proposal"]) == 15
        assert {p["offeringId"] for p in run["proposal"]} == {school.maths, school.english, school.science}
        assert (await timetable(client, school))["entries"] == []

        applied = await apply(client, school, run)
        assert applied.status_code == 200, applied.text
        assert applied.json() == {"placed": 15, "replaced": 0, "appliesFrom": None}
        after = await timetable(client, school)
        assert len(after["entries"]) == 15
        assert {e["source"] for e in after["entries"]} == {"GENERATED"}
        assert after["hasUnpublishedChanges"] is True
        assert all(o["placed"] == o["periodsPerWeek"] for o in after["offerings"])
        assert await bookings_clash() == 0

        # Applying twice is applying once.
        again = await apply(client, school, run)
        assert again.status_code == 200
        assert again.json() == applied.json()
        assert len((await timetable(client, school))["entries"]) == 15
        listed = (await client.get(f"{API}/timetables/{tid(school)}/runs", headers=school.admin)).json()["data"]
        assert [(r["status"], r["placed"], r["lessons"]) for r in listed] == [("APPLIED", 15, 15)]

    async def test_pinned_lessons_stay_and_the_rest_is_replaced(self, client, school):
        pinned = (await place(client, school, school.maths, 1, "P1")).json()["entry"]
        await client.post(f"{API}/timetables/{tid(school)}/entries/{pinned['id']}/lock", headers=school.admin, json={"locked": True})
        loose = (await place(client, school, school.english, 2, "P1")).json()["entry"]

        run = await generate(client, school)
        assert run["status"] == "SUCCEEDED"
        assert run["replaces"] == 1
        # Maths needs four more: one of its five is pinned.
        maths = [p for p in run["proposal"] if p["offeringId"] == school.maths]
        assert len(maths) == 4 and len(run["proposal"]) == 14
        assert all(not (p["dayOfWeek"] == 1 and p["startTime"] == "08:00") for p in run["proposal"] if p["offeringId"] != school.science)

        applied = (await apply(client, school, run)).json()
        assert applied == {"placed": 14, "replaced": 1, "appliesFrom": None}
        entries = (await timetable(client, school))["entries"]
        ids = {e["id"] for e in entries}
        assert pinned["id"] in ids and loose["id"] not in ids
        assert len(entries) == 15
        assert await bookings_clash() == 0

    async def test_a_partial_run_works_around_everything_else(self, client, school):
        english = [
            (await place(client, school, school.english, day, label)).json()["entry"]["id"]
            for day, label in [(1, "P1"), (1, "P2"), (1, "P3"), (1, "P4"), (2, "P1")]
        ]
        run = await generate(client, school, scope="OFFERINGS", ids=[school.maths])
        assert run["status"] == "SUCCEEDED"
        assert {p["offeringId"] for p in run["proposal"]} == {school.maths}
        # 1A has English all Monday and first thing Tuesday.
        assert not any(p["dayOfWeek"] == 1 or (p["dayOfWeek"] == 2 and p["startTime"] == "08:00") for p in run["proposal"])
        assert (await apply(client, school, run)).status_code == 200
        entries = (await timetable(client, school))["entries"]
        assert set(english) <= {e["id"] for e in entries}
        assert len(entries) == 10

        # By class: 1B is Science only.
        by_class = await generate(client, school, scope="CLASS_GROUPS", ids=[school.class_1b])
        assert {p["offeringId"] for p in by_class["proposal"]} == {school.science}
        # By teacher: Owusu's English, worked around Mensah's Maths for 1A.
        by_teacher = await generate(client, school, scope="TEACHERS", ids=[school.owusu_id])
        assert by_teacher["replaces"] == 5
        assert {p["offeringId"] for p in by_teacher["proposal"]} == {school.english}

    async def test_what_cannot_be_placed_is_listed_with_the_reason(self, client, school):
        # Mensah can teach only on Friday: four periods for his ten lessons.
        put = await client.put(
            f"{API}/me/unavailability",
            headers=school.mensah,
            json={"items": [
                {"dayOfWeek": d, "startTime": "07:00", "endTime": "12:00", "kind": "UNAVAILABLE", "reason": "Away"} for d in (1, 2, 3, 4)
            ]},
        )
        assert put.status_code == 200, put.text
        run = await generate(client, school)
        assert run["status"] == "PARTIAL"
        assert run["metrics"]["placed"] == 9 and len(run["unplaced"]) == 6
        assert {u["reason"] for u in run["unplaced"]} == {"TEACHER_UNAVAILABLE"}
        assert "cannot teach at the times still free" in run["unplaced"][0]["message"]
        # A partial proposal can still be applied: the rest is placed by hand.
        assert (await apply(client, school, run)).json()["placed"] == 9

    async def test_soft_rules_bent_are_shown(self, client, school):
        await client.put(
            f"{API}/me/unavailability",
            headers=school.mensah,
            json={"items": [{"dayOfWeek": d, "startTime": "07:00", "endTime": "12:00", "kind": "PREFER_NOT"} for d in range(1, 6)]},
        )
        run = await generate(client, school, maxPeriodsPerDay=1)
        assert run["status"] == "SUCCEEDED"
        types = {w["type"] for w in run["warnings"]}
        assert {"TEACHER_PREFERS_NOT", "TEACHER_LONG_DAY"} <= types
        prefers = next(w for w in run["warnings"] if w["type"] == "TEACHER_PREFERS_NOT")
        assert "would rather not teach" in prefers["message"]


class TestApplying:
    async def test_a_change_since_the_run_was_made_refuses_it(self, client, school):
        run = await generate(client, school, scope="OFFERINGS", ids=[school.maths])
        # A Maths lesson placed by hand since: the run no longer knows what it replaces.
        await place(client, school, school.maths, 5, "P4")
        refused = await apply(client, school, run)
        assert refused.status_code == 409
        assert "Generate again" in refused.json()["detail"]
        assert len((await timetable(client, school))["entries"]) == 1

    async def test_a_clash_with_something_new_elsewhere_is_caught(self, client, school):
        run = await generate(client, school, scope="OFFERINGS", ids=[school.maths])
        first = run["proposal"][0]
        label = next(k[1] for k, v in school.slots.items() if v == first["startSlotId"])
        # English for 1A, out of the run's scope, put where it puts Maths.
        assert (await place(client, school, school.english, first["dayOfWeek"], label)).status_code == 201
        refused = await apply(client, school, run)
        assert refused.status_code == 409
        assert refused.json()["code"] == "SCHEDULING_CONFLICT"
        assert len((await timetable(client, school))["entries"]) == 1

    async def test_once_the_term_has_started_old_lessons_end_and_new_ones_begin(self, client, school, monkeypatch):
        async with _factory() as db:
            term = await db.get(AcademicPeriod, uuid.UUID(school.period))
            started = term.start_date + dt.timedelta(days=21)
        monkeypatch.setattr(generation, "_today", lambda: started)
        old = (await place(client, school, school.maths, 1, "P1")).json()["entry"]
        run = await generate(client, school, scope="OFFERINGS", ids=[school.maths])

        too_early = await apply(client, school, run, appliesFrom=(started - dt.timedelta(days=1)).isoformat())
        assert too_early.status_code == 422
        assert "already taught" in too_early.json()["detail"]
        applied = (await apply(client, school, run)).json()
        assert applied == {"placed": 5, "replaced": 1, "appliesFrom": started.isoformat()}

        async with _factory() as db:
            kept = await db.get(TimetableEntry, uuid.UUID(old["id"]))
            assert kept.valid_to == started - dt.timedelta(days=1)
            new = (await db.scalars(select(TimetableEntry).where(TimetableEntry.generation_run_id == uuid.UUID(run["id"])))).all()
            assert {e.valid_from for e in new} == {started}
        entries = (await timetable(client, school))["entries"]
        assert old["id"] not in {e["id"] for e in entries} and len(entries) == 5
        assert await bookings_clash() == 0

    async def test_a_discarded_run_cannot_be_applied(self, client, school):
        run = await generate(client, school)
        discarded = await client.post(f"{API}/timetable-runs/{run['id']}/discard", headers=school.admin)
        assert discarded.status_code == 200 and discarded.json()["status"] == "DISCARDED"
        refused = await apply(client, school, run)
        assert refused.status_code == 409
        assert "discarded" in refused.json()["detail"]
        assert (await timetable(client, school))["entries"] == []


class TestAskingForARun:
    async def test_one_run_at_a_time_and_a_lost_one_is_let_go(self, client, school):
        async with _factory() as db:
            lost = TimetableGenerationRun(
                timetable_id=uuid.UUID(tid(school)), scope=GenerationScope.FULL, scope_ids=[],
                status=GenerationStatus.RUNNING, parameters={}, requested_by=school.mensah_id,
            )
            db.add(lost)
            await db.commit()
            lost_id = lost.id
        body = {"timetableId": tid(school), "timeLimitSeconds": 1}
        busy = await client.post(f"{API}/timetable-runs", headers=school.admin, json=body)
        assert busy.status_code == 409
        assert "already being generated" in busy.json()["detail"]

        async with _factory() as db:
            await db.execute(
                update(TimetableGenerationRun).where(TimetableGenerationRun.id == lost_id)
                .values(created_at=dt.datetime.now(dt.UTC) - dt.timedelta(minutes=11))
            )
            await db.commit()
        assert (await client.post(f"{API}/timetable-runs", headers=school.admin, json=body)).status_code == 202
        stale = (await client.get(f"{API}/timetable-runs/{lost_id}", headers=school.admin)).json()
        assert stale["status"] == "FAILED" and "Generate again" in stale["error"]

    async def test_what_a_run_is_for_must_make_sense(self, client, school):
        base = {"timetableId": tid(school), "timeLimitSeconds": 1}
        named_for_full = await client.post(f"{API}/timetable-runs", headers=school.admin, json={**base, "scopeIds": [school.maths]})
        assert named_for_full.status_code in (400, 422)
        nothing_named = await client.post(f"{API}/timetable-runs", headers=school.admin, json={**base, "scope": "CLASS_GROUPS"})
        assert nothing_named.status_code in (400, 422)
        stranger = await client.post(
            f"{API}/timetable-runs", headers=school.admin, json={**base, "scope": "CLASS_GROUPS", "scopeIds": [str(uuid.uuid4())]}
        )
        assert stranger.status_code == 422
        assert "classes have no subjects this term" in stranger.json()["detail"]

    async def test_a_teacher_cannot_generate_or_see_runs(self, client, school):
        run = await generate(client, school)
        refused = await client.post(f"{API}/timetable-runs", headers=school.mensah, json={"timetableId": tid(school)})
        assert refused.status_code == 403
        assert (await client.get(f"{API}/timetable-runs/{run['id']}", headers=school.mensah)).status_code == 403
        assert (await client.post(f"{API}/timetable-runs/{run['id']}/apply", headers=school.mensah, json={})).status_code == 403

    async def test_the_database_keeps_a_run_as_it_was_made(self, client, school):
        run = await generate(client, school)
        for statement in (
            "UPDATE timetable_generation_runs SET proposal = '[]' WHERE id = :id",
            "UPDATE timetable_generation_runs SET status = 'RUNNING' WHERE id = :id",
            "UPDATE timetable_generation_runs SET scope_ids = ARRAY[gen_random_uuid()] WHERE id = :id",
            "DELETE FROM timetable_generation_runs WHERE id = :id",
        ):
            async with _factory() as db:
                with pytest.raises(DBAPIError):
                    await db.execute(text(statement), {"id": uuid.UUID(run["id"])})
