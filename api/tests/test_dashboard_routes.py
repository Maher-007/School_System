"""Two routes the frontend's dashboards start from.

/me/teaching: a teacher's own subjects. /report-card-batches: the batches an
administrator has already built, so they can be reopened without rebuilding.
"""

from __future__ import annotations

API = "/api/v1"


class TestMyTeaching:
    async def test_a_teacher_sees_their_own_subjects_and_nobody_elses(
        self, client, make_user, sign_in, world
    ):
        level = await world.level()
        mine = await world.teaching(level, code="MATHS")
        theirs = await world.teaching(level, code="ENG")
        teacher, phone = await make_user("TEACHER")
        other, _ = await make_user("TEACHER")
        await world.make_staff(teacher.id)
        await world.make_staff(other.id)
        await world.assign(mine.offering_id, teacher.id)
        await world.assign(theirs.offering_id, other.id)
        for name in ("Ama", "Kofi"):
            await world.enrol(await world.student(level, name), mine)
        headers = await sign_in(phone)

        response = await client.get(f"{API}/me/teaching", headers=headers)

        assert response.status_code == 200, response.text
        subjects = response.json()["data"]
        assert [s["offeringId"] for s in subjects] == [str(mine.offering_id)]
        assert subjects[0]["courseName"] == "Maths subject"
        assert subjects[0]["periodName"] == "Term 1"
        assert subjects[0]["periodType"] == "TERM"
        assert subjects[0]["enrolled"] == 2
        # No scheme attached yet, so the screen can say so before the
        # teacher opens an empty grid.
        assert subjects[0]["canEnterMarks"] is False

    async def test_says_when_marks_can_be_entered(self, client, make_user, sign_in, world):
        t = await world.teaching(await world.level())
        teacher, phone = await make_user("TEACHER")
        admin, _ = await make_user("ADMIN")
        await world.make_staff(teacher.id)
        await world.assign(t.offering_id, teacher.id)
        await world.marking(t, admin.id)

        response = await client.get(f"{API}/me/teaching", headers=await sign_in(phone))

        assert response.json()["data"][0]["canEnterMarks"] is True

    async def test_an_ended_assignment_disappears(self, client, make_user, sign_in, world):
        t = await world.teaching(await world.level())
        teacher, phone = await make_user("TEACHER")
        await world.make_staff(teacher.id)
        assignment = await world.assign(t.offering_id, teacher.id)
        headers = await sign_in(phone)
        assert len((await client.get(f"{API}/me/teaching", headers=headers)).json()["data"]) == 1

        await world.unassign(assignment)

        assert (await client.get(f"{API}/me/teaching", headers=headers)).json()["data"] == []

    async def test_an_admin_holds_no_teaching_route(self, client, make_user, sign_in):
        _, phone = await make_user("ADMIN")

        response = await client.get(f"{API}/me/teaching", headers=await sign_in(phone))

        assert response.status_code == 403


class TestListingBatches:
    async def test_lists_built_batches_and_filters_by_term(
        self, client, make_user, sign_in, world
    ):
        t = await world.teaching(await world.level())
        class_id = await world.class_group(t)
        pupil = await world.student(t.level_id, "Ama")
        await world.add_to_class(class_id, pupil, t)
        _, phone = await make_user("ADMIN")
        headers = await sign_in(phone)

        # Nobody has submitted results, so the build skips the pupil — but
        # the batch itself exists, and that is what the list shows.
        built = await client.post(
            f"{API}/report-card-batches",
            headers=headers,
            json={"academicPeriodId": str(t.academic_period_id), "classGroupId": str(class_id)},
        )
        assert built.status_code == 201, built.text

        listed = await client.get(
            f"{API}/report-card-batches?academicPeriodId={t.academic_period_id}", headers=headers
        )
        assert listed.status_code == 200, listed.text
        assert [b["id"] for b in listed.json()["data"]] == [built.json()["batchId"]]
        assert listed.json()["data"][0]["status"] == "DRAFT"

    async def test_a_parent_cannot_list_batches(self, client, make_user, sign_in):
        _, phone = await make_user("PARENT")

        response = await client.get(f"{API}/report-card-batches", headers=await sign_in(phone))

        assert response.status_code == 403
