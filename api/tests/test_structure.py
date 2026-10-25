"""The rest of the academic structure, children, and the user list.

Two of these touch state that is global to the database. "The current year"
is one row for the whole institution, so the test that changes it puts the
previous one back. "The current term" depends on today, so that test fixes
today rather than depending on whatever the calendar says when it runs.
"""

from __future__ import annotations

import datetime as dt
import uuid

import pytest
import pytest_asyncio
from sqlalchemy import select, update

from app.academic import structure
from app.common import refs
from app.models.academic import AcademicYear
from app.models.enums import AcademicYearStatus, GuardianLinkStatus
from app.models.people import StudentGuardian
from tests.conftest import _factory

pytestmark = pytest.mark.asyncio

API = "/api/v1"


@pytest_asyncio.fixture
async def admin(make_user, sign_in) -> dict[str, str]:
    _, phone = await make_user("ADMIN")
    return await sign_in(phone)


@pytest_asyncio.fixture
async def keep_current_year():
    """Restores whichever year was current, whatever the test did."""
    async with _factory() as session:
        before = await session.scalar(
            select(AcademicYear.id).where(AcademicYear.is_current.is_(True))
        )
    yield
    async with _factory() as session:
        await session.execute(update(AcademicYear).values(is_current=False))
        await session.flush()
        if before:
            await session.execute(
                update(AcademicYear).where(AcademicYear.id == before).values(is_current=True)
            )
        await session.commit()


class TestTheCurrentYear:
    async def test_setting_a_year_current_makes_it_the_only_one(
        self, client, admin, world, keep_current_year
    ):
        level = await world.level()
        first = await world.teaching(level)
        second = await world.teaching(level)

        for t in (first, second):
            response = await client.post(
                f"{API}/academic-years/{t.academic_year_id}/set-current", headers=admin
            )
            assert response.status_code == 200, response.text
            assert response.json()["isCurrent"] is True
            assert response.json()["status"] == "ACTIVE"

        current = await client.get(f"{API}/academic-years/current", headers=admin)
        assert current.json()["id"] == str(second.academic_year_id)
        async with _factory() as session:
            count = len(
                (await session.scalars(select(AcademicYear).where(AcademicYear.is_current))).all()
            )
        assert count == 1

    async def test_refuses_a_closed_year(self, client, admin, world, keep_current_year):
        t = await world.teaching(await world.level())
        async with _factory() as session:
            await session.execute(
                update(AcademicYear)
                .where(AcademicYear.id == t.academic_year_id)
                .values(status=AcademicYearStatus.CLOSED)
            )
            await session.commit()

        response = await client.post(
            f"{API}/academic-years/{t.academic_year_id}/set-current", headers=admin
        )
        assert response.status_code == 409
        assert "closed" in response.json()["detail"]

    async def test_says_so_when_none_is_current(self, client, admin, keep_current_year):
        async with _factory() as session:
            await session.execute(update(AcademicYear).values(is_current=False))
            await session.commit()

        response = await client.get(f"{API}/academic-years/current", headers=admin)
        assert response.status_code == 404
        assert "set as current" in response.json()["detail"]


class TestTheCurrentTerm:
    async def test_finds_the_term_covering_today(self, client, admin, world, monkeypatch):
        t = await world.teaching(await world.level())
        monkeypatch.setattr(structure, "_today", lambda: dt.date(t.year_start, 10, 1))

        response = await client.get(
            f"{API}/academic-periods/current?levelId={t.level_id}", headers=admin
        )
        assert response.status_code == 200, response.text
        assert response.json()["id"] == str(t.academic_period_id)

    async def test_says_so_in_a_vacation(self, client, admin, world, monkeypatch):
        t = await world.teaching(await world.level())
        # The harness's term ends on 15 December.
        monkeypatch.setattr(structure, "_today", lambda: dt.date(t.year_start, 12, 25))

        response = await client.get(
            f"{API}/academic-periods/current?levelId={t.level_id}", headers=admin
        )
        assert response.status_code == 404
        assert "vacation" in response.json()["detail"]

    async def test_moves_forward_and_one_step_back_only(self, client, admin, world):
        t = await world.teaching(await world.level())  # starts OPEN
        url = f"{API}/academic-periods/{t.academic_period_id}/status"

        refused = await client.post(url, headers=admin, json={"status": "CLOSED"})
        assert refused.status_code == 409
        assert "cannot move from OPEN to CLOSED" in refused.json()["detail"]

        for step in ("MARKS_ENTRY_CLOSED", "OPEN", "MARKS_ENTRY_CLOSED", "CLOSED"):
            moved = await client.post(url, headers=admin, json={"status": step})
            assert moved.status_code == 200, (step, moved.text)
            assert moved.json()["status"] == step

        reopened = await client.post(url, headers=admin, json={"status": "OPEN"})
        assert reopened.status_code == 409


class TestOneCourse:
    async def test_reads_and_updates_a_course(self, client, admin, world):
        t = await world.teaching(await world.level())
        url = f"{API}/courses/{t.course_id}"

        read = await client.get(url, headers=admin)
        assert read.status_code == 200, read.text
        assert read.json()["periodType"] == "TERM"
        assert read.json()["creditHours"] is None

        changed = await client.patch(
            url, headers=admin, json={"name": "  Core Mathematics ", "isCore": True}
        )
        assert changed.status_code == 200, changed.text
        assert changed.json()["name"] == "Core Mathematics"
        assert changed.json()["isCore"] is True

    async def test_refuses_credit_hours_on_a_term_level(self, client, admin, world):
        t = await world.teaching(await world.level())

        response = await client.patch(
            f"{API}/courses/{t.course_id}", headers=admin, json={"creditHours": 3}
        )
        assert response.status_code == 400
        assert "do not use credit hours" in response.json()["detail"]

    async def test_refuses_an_empty_update(self, client, admin, world):
        t = await world.teaching(await world.level())

        response = await client.patch(f"{API}/courses/{t.course_id}", headers=admin, json={})
        assert response.status_code == 400

    async def test_an_unknown_course_is_404(self, client, admin):
        response = await client.get(f"{API}/courses/{uuid.uuid4()}", headers=admin)
        assert response.status_code == 404


class TestClassGroups:
    async def test_creates_lists_reads_and_updates_a_class(
        self, client, admin, world, make_user
    ):
        t = await world.teaching(await world.level())
        year_group = await world.year_group(t.level_id)
        teacher, _ = await make_user("TEACHER")
        await world.make_staff(teacher.id)

        created = await client.post(
            f"{API}/class-groups",
            headers=admin,
            json={
                "academicYearId": str(t.academic_year_id),
                "yearGroupId": str(year_group),
                "code": "2sci-a",
                "name": " 2 Science A ",
                "classTeacherUserId": str(teacher.id),
                "capacity": 40,
            },
        )
        assert created.status_code == 201, created.text
        group = created.json()
        assert group["code"] == "2SCI-A"
        assert group["name"] == "2 Science A"
        # The level came from the year group, not from the caller.
        assert group["levelId"] == str(t.level_id)

        listed = await client.get(
            f"{API}/class-groups?academicYearId={t.academic_year_id}", headers=admin
        )
        assert [g["id"] for g in listed.json()["data"]] == [group["id"]]

        read = await client.get(f"{API}/class-groups/{group['id']}", headers=admin)
        assert read.json()["classTeacherUserId"] == str(teacher.id)

        # Null clears the form teacher: a class between teachers.
        cleared = await client.patch(
            f"{API}/class-groups/{group['id']}",
            headers=admin,
            json={"classTeacherUserId": None, "name": "2 Science Alpha"},
        )
        assert cleared.status_code == 200, cleared.text
        assert cleared.json()["classTeacherUserId"] is None
        assert cleared.json()["name"] == "2 Science Alpha"
        assert cleared.json()["capacity"] == 40

    async def test_refuses_a_duplicate_code_in_the_same_year(self, client, admin, world):
        t = await world.teaching(await world.level())
        year_group = await world.year_group(t.level_id)
        body = {
            "academicYearId": str(t.academic_year_id),
            "yearGroupId": str(year_group),
            "code": "1A",
            "name": "One A",
        }

        assert (await client.post(f"{API}/class-groups", headers=admin, json=body)).status_code == 201
        again = await client.post(f"{API}/class-groups", headers=admin, json=body)
        assert again.status_code == 409
        assert "already exists" in again.json()["detail"]

    async def test_refuses_a_class_teacher_who_is_not_staff(
        self, client, admin, world, make_user
    ):
        t = await world.teaching(await world.level())
        year_group = await world.year_group(t.level_id)
        parent, _ = await make_user("PARENT")

        response = await client.post(
            f"{API}/class-groups",
            headers=admin,
            json={
                "academicYearId": str(t.academic_year_id),
                "yearGroupId": str(year_group),
                "code": "1B",
                "name": "One B",
                "classTeacherUserId": str(parent.id),
            },
        )
        assert response.status_code == 400
        assert "member of staff" in response.json()["detail"]

    async def test_an_unknown_class_is_404(self, client, admin):
        response = await client.get(f"{API}/class-groups/{uuid.uuid4()}", headers=admin)
        assert response.status_code == 404


class TestMyChildren:
    async def test_a_parent_sees_their_linked_children_and_nobody_else(
        self, client, make_user, sign_in, world
    ):
        level = await world.level()
        mine = await world.student(level, "Abena")
        theirs = await world.student(level, "Kojo")
        parent, phone = await make_user("PARENT")
        other_parent, _ = await make_user("PARENT")
        await world.link_guardian(parent.id, mine)
        await world.link_guardian(other_parent.id, theirs)
        headers = await sign_in(phone)

        response = await client.get(f"{API}/me/children", headers=headers)
        assert response.status_code == 200, response.text
        children = response.json()["data"]
        assert [c["ref"] for c in children] == [refs.encode("stu", mine)]
        assert children[0]["firstName"] == "Abena"
        assert children[0]["level"]["name"] == "Harness level"

        # Revoked on this request, gone on the next — same token.
        async with _factory() as session:
            await session.execute(
                update(StudentGuardian)
                .where(StudentGuardian.guardian_user_id == parent.id)
                .values(status=GuardianLinkStatus.REVOKED)
            )
            await session.commit()
        after = await client.get(f"{API}/me/children", headers=headers)
        assert after.json()["data"] == []

    async def test_a_parent_with_no_links_sees_an_empty_list(self, client, make_user, sign_in):
        _, phone = await make_user("PARENT")

        response = await client.get(f"{API}/me/children", headers=await sign_in(phone))
        assert response.json()["data"] == []

    async def test_an_admin_holds_no_linked_children_route(self, client, admin):
        response = await client.get(f"{API}/me/children", headers=admin)
        assert response.status_code == 403


class TestUsers:
    async def test_pages_through_accounts_without_overlap(self, client, admin, make_user):
        for _ in range(3):
            await make_user("TEACHER")

        first = await client.get(f"{API}/users?limit=2", headers=admin)
        assert first.status_code == 200, first.text
        page = first.json()
        assert len(page["data"]) == 2
        assert page["page"]["hasMore"] is True
        assert page["page"]["nextCursor"]

        second = await client.get(
            f"{API}/users?limit=2&cursor={page['page']['nextCursor']}", headers=admin
        )
        assert second.status_code == 200, second.text
        first_ids = {u["id"] for u in page["data"]}
        assert not first_ids & {u["id"] for u in second.json()["data"]}
        # Newest first, and no password material in sight.
        assert "passwordHash" not in page["data"][0]

    async def test_refuses_a_cursor_it_did_not_issue(self, client, admin):
        response = await client.get(f"{API}/users?cursor=not-a-cursor", headers=admin)
        assert response.status_code == 400
        assert response.json()["errors"][0]["field"] == "cursor"

    async def test_a_teacher_cannot_list_accounts(self, client, make_user, sign_in):
        _, phone = await make_user("TEACHER")

        response = await client.get(f"{API}/users", headers=await sign_in(phone))
        assert response.status_code == 403
