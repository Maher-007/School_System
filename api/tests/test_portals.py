"""Two apps sign in through one API: the school's website (teachers, parents,
pupils) and the admin dashboard (administrators).

Each names itself (``portal``), is refused an account that belongs on the
other before any code is asked for, and keeps its own refresh cookie, so the
two can be open side by side in one browser without sharing a session.
"""

from __future__ import annotations

from tests import test_mfa
from tests.conftest import TEST_PASSWORD
from tests.test_mfa import API, code_now, password_step

#: A superadmin with an authenticator app, and the fake clock: fixtures, found here by pytest.
enrolled = test_mfa.enrolled
clock = test_mfa.clock


async def login(client, phone: str, portal: str | None):
    client.cookies.clear()
    body = {"identifier": phone, "password": TEST_PASSWORD}
    if portal:
        body["portal"] = portal
    return await client.post(f"{API}/auth/login", json=body)


class TestWhereEachAccountSignsIn:
    async def test_administrators_are_sent_to_the_admin_dashboard(self, client, make_user):
        _, phone = await make_user("ADMIN")
        refused = await login(client, phone, "SCHOOL")
        assert refused.status_code == 403
        assert (refused.json()["code"], refused.json()["portal"]) == ("WRONG_PORTAL", "ADMIN")
        assert "admin dashboard" in refused.json()["detail"]
        assert not refused.cookies

        signed_in = await login(client, phone, "ADMIN")
        assert signed_in.status_code == 200, signed_in.text

    async def test_teachers_parents_and_pupils_are_sent_to_the_school_website(self, client, make_user):
        for role in ("TEACHER", "PARENT", "STUDENT"):
            _, phone = await make_user(role)
            refused = await login(client, phone, "ADMIN")
            assert (refused.status_code, refused.json()["portal"]) == (403, "SCHOOL"), role
            assert (await login(client, phone, "SCHOOL")).status_code == 200, role

    async def test_a_wrong_password_says_nothing_about_where_the_account_belongs(self, client, make_user):
        _, phone = await make_user("ADMIN")
        client.cookies.clear()
        response = await client.post(f"{API}/auth/login", json={"identifier": phone, "password": "not it", "portal": "SCHOOL"})
        assert (response.status_code, response.json()["code"]) == (401, "BAD_CREDENTIALS")

    async def test_a_client_naming_no_portal_is_not_checked(self, client, make_user):
        _, phone = await make_user("ADMIN")
        response = await login(client, phone, None)
        assert response.status_code == 200
        assert "sms_refresh" in response.cookies

    async def test_an_administrator_is_turned_away_before_the_code(self, client, enrolled):
        client.cookies.clear()
        refused = await client.post(
            f"{API}/auth/login", json={"identifier": enrolled["phone"], "password": TEST_PASSWORD, "portal": "SCHOOL"}
        )
        assert refused.status_code == 403 and "challengeToken" not in refused.json()

    async def test_the_code_step_keeps_the_dashboards_own_cookie(self, client, enrolled, clock):
        client.cookies.clear()
        challenge = await client.post(
            f"{API}/auth/login", json={"identifier": enrolled["phone"], "password": TEST_PASSWORD, "portal": "ADMIN"}
        )
        signed_in = await client.post(
            f"{API}/auth/login/mfa",
            json={
                "challengeToken": challenge.json()["challengeToken"], "method": "TOTP",
                "code": code_now(enrolled["secret"], clock), "portal": "ADMIN",
            },
        )
        assert signed_in.status_code == 200, signed_in.text
        assert "sms_refresh_admin" in signed_in.cookies and "sms_refresh" not in signed_in.cookies
        # The website's own sign-in page would have refused this account anyway.
        assert (await password_step(client, enrolled["phone"])).status_code == 200


class TestEachAppKeepsItsOwnSession:
    async def test_two_apps_side_by_side_do_not_share_a_session(self, client, make_user):
        _, admin = await make_user("ADMIN")
        _, teacher = await make_user("TEACHER")
        client.cookies.clear()
        for phone, portal in ((admin, "ADMIN"), (teacher, "SCHOOL")):
            response = await client.post(
                f"{API}/auth/login", json={"identifier": phone, "password": TEST_PASSWORD, "portal": portal}
            )
            assert response.status_code == 200, response.text
        assert {"sms_refresh", "sms_refresh_admin"} <= set(client.cookies.keys())

        async def who(portal: str) -> str:
            renewed = await client.post(f"{API}/auth/refresh?portal={portal}")
            assert renewed.status_code == 200, renewed.text
            me = await client.get(f"{API}/me", headers={"Authorization": f"Bearer {renewed.json()['accessToken']}"})
            return me.json()["activeRole"]["baseRole"]

        assert await who("ADMIN") == "ADMIN"
        assert await who("SCHOOL") == "TEACHER"

    async def test_signing_out_of_the_dashboard_clears_only_its_cookie(self, client, make_user):
        _, admin = await make_user("ADMIN")
        client.cookies.clear()
        signed_in = await client.post(
            f"{API}/auth/login", json={"identifier": admin, "password": TEST_PASSWORD, "portal": "ADMIN"}
        )
        headers = {"Authorization": f"Bearer {signed_in.json()['accessToken']}"}
        out = await client.post(f"{API}/auth/logout?portal=ADMIN", headers=headers)
        assert out.status_code == 204
        set_cookie = out.headers.get("set-cookie", "").lower()
        assert set_cookie.startswith("sms_refresh_admin=") and "max-age=0" in set_cookie
        # No dashboard session to renew now.
        assert (await client.post(f"{API}/auth/refresh?portal=ADMIN")).status_code == 401
