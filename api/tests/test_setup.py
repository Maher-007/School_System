"""The reads the setup screens need: year groups, staff, one subject in full,
its pupils, and the grading scales an administrator may choose from.

Each was missing before the frontend's setup screens. Without a year group
list a new class cannot be created; without a staff list nobody can be
given a subject; without a subject's teachers an assignment cannot be ended.
"""

from __future__ import annotations

import uuid

import pytest
import pytest_asyncio

from app.models.enums import ScopeType

pytestmark = pytest.mark.asyncio

API = "/api/v1"


@pytest_asyncio.fixture
async def admin(make_user, sign_in) -> dict[str, str]:
    _, phone = await make_user("ADMIN")
    return await sign_in(phone)


class TestYearGroups:
    async def test_creates_and_lists_a_levels_years_in_order(self, client, admin, world):
        level = await world.level()
        for ordinal in (2, 1):
            created = await client.post(
                f"{API}/year-groups",
                headers=admin,
                json={
                    "levelId": str(level),
                    "ordinal": ordinal,
                    "code": f"jhs{ordinal}",
                    "name": f" JHS {ordinal} ",
                },
            )
            assert created.status_code == 201, created.text
        assert created.json()["code"] == "JHS1"
        assert created.json()["name"] == "JHS 1"

        listed = await client.get(f"{API}/year-groups?levelId={level}", headers=admin)
        assert listed.status_code == 200
        assert [(g["ordinal"], g["code"]) for g in listed.json()["data"]] == [
            (1, "JHS1"),
            (2, "JHS2"),
        ]

    async def test_a_level_cannot_have_two_first_years(self, client, admin, world):
        level = await world.level()
        body = {"levelId": str(level), "ordinal": 1, "code": "Y1", "name": "Year 1"}
        assert (await client.post(f"{API}/year-groups", headers=admin, json=body)).status_code == 201
        again = await client.post(
            f"{API}/year-groups", headers=admin, json={**body, "code": "Y1B"}
        )
        assert again.status_code == 409
        assert "already has a year 1" in again.json()["detail"]

    async def test_a_new_year_group_takes_a_new_class(self, client, admin, world):
        """The point of the endpoint: a class needs a year group to belong to."""
        t = await world.teaching(await world.level())
        year = await client.post(
            f"{API}/year-groups",
            headers=admin,
            json={"levelId": str(t.level_id), "ordinal": 1, "code": "Y1", "name": "Year 1"},
        )
        created = await client.post(
            f"{API}/class-groups",
            headers=admin,
            json={
                "academicYearId": str(t.academic_year_id),
                "yearGroupId": year.json()["id"],
                "code": "1A",
                "name": "One A",
            },
        )
        assert created.status_code == 201, created.text
        assert created.json()["levelId"] == str(t.level_id)

    async def test_a_level_administrator_works_in_their_level_only(
        self, client, world, make_user, sign_in
    ):
        mine, other = await world.level(), await world.level()
        await world.year_group(other)
        _, phone = await make_user("ADMIN", scope_type=ScopeType.LEVEL, scope_id=mine)
        headers = await sign_in(phone)

        own = await client.post(
            f"{API}/year-groups",
            headers=headers,
            json={"levelId": str(mine), "ordinal": 1, "code": "Y1", "name": "Year 1"},
        )
        assert own.status_code == 201, own.text
        theirs = await client.post(
            f"{API}/year-groups",
            headers=headers,
            json={"levelId": str(other), "ordinal": 2, "code": "Y2", "name": "Year 2"},
        )
        assert theirs.status_code == 403

        # Asking for the other level still answers with their own.
        listed = await client.get(f"{API}/year-groups?levelId={other}", headers=headers)
        assert {g["levelId"] for g in listed.json()["data"]} == {str(mine)}

    async def test_an_unknown_level_is_404(self, client, admin):
        response = await client.post(
            f"{API}/year-groups",
            headers=admin,
            json={"levelId": str(uuid.uuid4()), "ordinal": 1, "code": "Y1", "name": "Year 1"},
        )
        assert response.status_code == 404


class TestStaff:
    async def test_lists_staff_without_any_phone_number(self, client, admin, world, make_user):
        teacher, _ = await make_user("TEACHER")
        await world.make_staff(teacher.id)

        response = await client.get(
            f"{API}/staff?employmentStatus=ACTIVE&staffType=TEACHING&limit=500", headers=admin
        )
        assert response.status_code == 200, response.text
        row = next(r for r in response.json()["data"] if r["userId"] == str(teacher.id))
        assert row["staffType"] == "TEACHING"
        assert row["employmentStatus"] == "ACTIVE"
        assert row["firstName"] == teacher.first_name
        assert not any("phone" in key.lower() or "mobile" in key.lower() for key in row)

    async def test_filters_by_employment_status(self, client, admin, world, make_user):
        teacher, _ = await make_user("TEACHER")
        await world.make_staff(teacher.id)
        response = await client.get(f"{API}/staff?employmentStatus=EXITED&limit=500", headers=admin)
        assert str(teacher.id) not in {r["userId"] for r in response.json()["data"]}

    async def test_a_teacher_cannot_list_staff(self, client, make_user, sign_in):
        _, phone = await make_user("TEACHER")
        response = await client.get(f"{API}/staff", headers=await sign_in(phone))
        assert response.status_code == 403


class TestOneSubject:
    async def test_shows_its_teachers_head_count_and_marking(
        self, client, admin, world, make_user
    ):
        t = await world.teaching(await world.level(), code="MATH")
        teacher, _ = await make_user("TEACHER")
        await world.make_staff(teacher.id)
        await world.assign(t.offering_id, teacher.id)
        former, _ = await make_user("TEACHER")
        await world.make_staff(former.id)
        await world.unassign(await world.assign(t.offering_id, former.id))

        staying = await world.student(t.level_id, "Ama")
        leaving = await world.student(t.level_id, "Kofi")
        await world.enrol(staying, t)
        await world.enrol(leaving, t)
        dropped = await client.request(
            "DELETE",
            f"{API}/course-offerings/{t.offering_id}/enrollments/{leaving}",
            headers=admin,
            json={"reason": "Changed subjects"},
        )
        assert dropped.status_code == 200, dropped.text

        response = await client.get(f"{API}/course-offerings/{t.offering_id}", headers=admin)
        assert response.status_code == 200, response.text
        subject = response.json()
        assert subject["courseCode"].startswith("MATH")
        assert subject["enrolled"] == 1
        # Only the live assignment: the ended one is history.
        assert [x["teacherUserId"] for x in subject["teachers"]] == [str(teacher.id)]
        assert subject["assessmentSchemeId"] is None

        marking = await world.marking(t, teacher.id)
        again = await client.get(f"{API}/course-offerings/{t.offering_id}", headers=admin)
        assert again.json()["assessmentSchemeId"] == str(marking.assessment_scheme_id)
        assert again.json()["gradingScaleId"] == str(marking.grading_scale_id)

        # The term's list carries the same summary.
        listed = await client.get(
            f"{API}/course-offerings?academicPeriodId={t.academic_period_id}", headers=admin
        )
        assert listed.json()["data"][0]["teachers"][0]["assignmentId"] == subject["teachers"][0][
            "assignmentId"
        ]

    async def test_lists_who_takes_it_now(self, client, admin, world):
        t = await world.teaching(await world.level())
        ama = await world.student(t.level_id, "Ama")
        kofi = await world.student(t.level_id, "Kofi", last_name="Boateng")
        await world.enrol(ama, t)
        await world.enrol(kofi, t)
        await client.request(
            "DELETE",
            f"{API}/course-offerings/{t.offering_id}/enrollments/{kofi}",
            headers=admin,
            json={"reason": "Left the school"},
        )

        response = await client.get(
            f"{API}/course-offerings/{t.offering_id}/enrollments", headers=admin
        )
        assert response.status_code == 200, response.text
        assert [p["studentId"] for p in response.json()["data"]] == [str(ama)]

    async def test_a_teacher_cannot_list_a_subjects_pupils(self, client, world, make_user, sign_in):
        t = await world.teaching(await world.level())
        teacher, phone = await make_user("TEACHER")
        await world.make_staff(teacher.id)
        await world.assign(t.offering_id, teacher.id)
        response = await client.get(
            f"{API}/course-offerings/{t.offering_id}/enrollments", headers=await sign_in(phone)
        )
        assert response.status_code == 403

    async def test_an_unknown_subject_is_404(self, client, admin):
        assert (await client.get(f"{API}/course-offerings/{uuid.uuid4()}", headers=admin)).status_code == 404
        response = await client.get(
            f"{API}/course-offerings/{uuid.uuid4()}/enrollments", headers=admin
        )
        assert response.status_code == 404


class TestScalesToChooseFrom:
    async def test_an_administrator_sees_active_scales_without_a_step_up(
        self, client, admin, world, make_user
    ):
        creator, _ = await make_user("SUPERADMIN")
        active = await world.grading_scale(creator.id)
        replaced = await world.grading_scale(creator.id)
        await world.retire_scale(replaced)

        response = await client.get(f"{API}/grading-scales/active", headers=admin)
        assert response.status_code == 200, response.text
        ids = {s["id"] for s in response.json()["data"]}
        assert str(active) in ids
        assert str(replaced) not in ids

        # The full list, and every change, stay with the superadmin.
        assert (await client.get(f"{API}/grading-scales", headers=admin)).status_code == 403

    async def test_a_teacher_cannot_list_them(self, client, make_user, sign_in):
        _, phone = await make_user("TEACHER")
        response = await client.get(f"{API}/grading-scales/active", headers=await sign_in(phone))
        assert response.status_code == 403
