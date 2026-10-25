"""Authentication and step-up.

The properties here are the same ones the NestJS suite proved, restated
against the Python implementation. They are worth re-proving rather than
trusting the port, because most of them are about what the code REFUSES, and
a refusal that quietly stopped happening looks exactly like success.
"""

from __future__ import annotations

import datetime as dt

from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.identity import AuthSession, LoginAttempt, User
from tests.conftest import TEST_PASSWORD

# asyncio_mode = auto (pytest.ini) runs the async tests; no marker needed.


def assert_clears_refresh_cookie(response) -> None:
    set_cookie = response.headers.get("set-cookie", "").lower()
    assert set_cookie.startswith("sms_refresh="), "no Set-Cookie clearing the refresh cookie"
    assert "max-age=0" in set_cookie
    assert "path=/api/v1/auth" in set_cookie
    assert "samesite=strict" in set_cookie
    assert "httponly" in set_cookie


class TestSignIn:
    async def test_signs_in_with_the_right_password(self, client, make_user, db):
        _, phone = await make_user("ADMIN")

        response = await client.post(
            "/api/v1/auth/login", json={"identifier": phone, "password": TEST_PASSWORD}
        )

        assert response.status_code == 200
        body = response.json()
        assert body["expiresIn"] == 600
        assert len(body["accessToken"]) > 100
        # The refresh token is an HTTP-ONLY cookie, never in the body, so
        # script on the page cannot read it.
        assert "refreshToken" not in body
        assert "sms_refresh" in response.cookies

        # Each attribute is the property, not just the cookie's presence.
        set_cookie = response.headers["set-cookie"].lower()
        assert "httponly" in set_cookie
        assert "samesite=strict" in set_cookie
        assert "path=/api/v1/auth" in set_cookie

    async def test_refuses_the_wrong_password(self, client, make_user):
        _, phone = await make_user("ADMIN")

        response = await client.post(
            "/api/v1/auth/login", json={"identifier": phone, "password": "not it"}
        )

        assert response.status_code == 401
        assert response.json()["code"] == "BAD_CREDENTIALS"

    async def test_says_the_same_thing_for_an_unknown_account(self, client):
        """The message must not distinguish "no such account" from "wrong password".

        Either difference — wording OR timing — enumerates who has an account.
        The timing half is handled by verifying against a dummy hash; this
        covers the wording.
        """
        response = await client.post(
            "/api/v1/auth/login",
            json={"identifier": "+233209999999", "password": "whatever"},
        )

        assert response.status_code == 401
        assert response.json()["code"] == "BAD_CREDENTIALS"
        assert "not correct" in response.json()["detail"]

    async def test_records_every_attempt(self, client, make_user, db: AsyncSession):
        user, phone = await make_user("ADMIN")

        await client.post("/api/v1/auth/login", json={"identifier": phone, "password": "wrong"})
        await client.post(
            "/api/v1/auth/login", json={"identifier": phone, "password": TEST_PASSWORD}
        )

        outcomes = list(
            (
                await db.scalars(
                    select(LoginAttempt.outcome)
                    .where(LoginAttempt.user_id == user.id)
                    .order_by(LoginAttempt.created_at)
                )
            ).all()
        )
        assert [str(o) for o in outcomes] == ["BAD_CREDENTIALS", "SUCCESS"]

    async def test_locks_the_account_after_repeated_failures(
        self, client, make_user, db: AsyncSession
    ):
        """Back-off, not a permanent lock.

        A permanent one turns a guessing attempt into a denial of service
        against the real person, who has done nothing wrong.
        """
        user, phone = await make_user("ADMIN")

        for _ in range(5):
            await client.post(
                "/api/v1/auth/login", json={"identifier": phone, "password": "wrong"}
            )

        response = await client.post(
            "/api/v1/auth/login", json={"identifier": phone, "password": TEST_PASSWORD}
        )
        assert response.status_code == 423
        assert response.json()["code"] == "ACCOUNT_LOCKED"

        await db.refresh(user)
        assert user.locked_until is not None

    async def test_refuses_a_suspended_account(self, client, make_user, db: AsyncSession):
        from app.models.enums import UserStatus

        user, phone = await make_user("ADMIN")
        await db.execute(
            update(User).where(User.id == user.id).values(status=UserStatus.SUSPENDED)
        )
        await db.commit()

        response = await client.post(
            "/api/v1/auth/login", json={"identifier": phone, "password": TEST_PASSWORD}
        )
        assert response.status_code == 403
        assert "not active" in response.json()["detail"]


class TestIdentity:
    async def test_returns_the_signed_in_person(self, client, make_user, sign_in):
        _, phone = await make_user("TEACHER")
        headers = await sign_in(phone)

        response = await client.get("/api/v1/me", headers=headers)

        assert response.status_code == 200
        body = response.json()
        assert body["mobileE164"] == phone
        assert body["activeRole"]["key"] == "TEACHER"
        assert body["greeting"].startswith("Good ")

    async def test_refuses_without_a_token(self, client):
        response = await client.get("/api/v1/me")
        assert response.status_code == 401
        assert response.json()["code"] == "NOT_AUTHENTICATED"

    async def test_refuses_a_malformed_token(self, client):
        response = await client.get(
            "/api/v1/me", headers={"Authorization": "Bearer not.a.real.token"}
        )
        assert response.status_code == 401

    async def test_a_revoked_session_stops_working_immediately(
        self, client, make_user, sign_in, db: AsyncSession
    ):
        """The token is still cryptographically valid, and must still be refused.

        Session state is checked on EVERY request precisely so that revocation
        takes effect now rather than whenever the token happens to expire.
        """
        user, phone = await make_user("ADMIN")
        headers = await sign_in(phone)

        assert (await client.get("/api/v1/me", headers=headers)).status_code == 200

        await db.execute(
            update(AuthSession)
            .where(AuthSession.user_id == user.id)
            .values(revoked_at=dt.datetime.now(dt.UTC))
        )
        await db.commit()

        response = await client.get("/api/v1/me", headers=headers)
        assert response.status_code == 401

    async def test_bumping_the_token_version_invalidates_outstanding_tokens(
        self, client, make_user, sign_in, db: AsyncSession
    ):
        """One bump signs the account out everywhere, without finding each token."""
        user, phone = await make_user("ADMIN")
        headers = await sign_in(phone)

        await db.execute(
            update(User).where(User.id == user.id).values(token_version=User.token_version + 1)
        )
        await db.commit()

        response = await client.get("/api/v1/me", headers=headers)
        assert response.status_code == 401


class TestRefresh:
    async def test_rotates_the_refresh_token(self, client, make_user):
        _, phone = await make_user("ADMIN")

        first = await client.post(
            "/api/v1/auth/login", json={"identifier": phone, "password": TEST_PASSWORD}
        )
        original = first.cookies["sms_refresh"]

        second = await client.post("/api/v1/auth/refresh")
        assert second.status_code == 200
        assert second.cookies["sms_refresh"] != original

    async def test_refuses_with_no_cookie(self, client):
        client.cookies.clear()
        response = await client.post("/api/v1/auth/refresh")
        assert response.status_code == 401


class TestStepUp:
    async def test_accepts_the_right_password_and_reports_the_window(
        self, client, make_user, sign_in
    ):
        _, phone = await make_user("SUPERADMIN")
        headers = await sign_in(phone)

        response = await client.post(
            "/api/v1/auth/step-up",
            headers=headers,
            json={"method": "PASSWORD", "password": TEST_PASSWORD},
        )

        assert response.status_code == 200
        assert response.json()["expiresInSeconds"] == 600

    async def test_refuses_the_wrong_password(self, client, make_user, sign_in):
        _, phone = await make_user("SUPERADMIN")
        headers = await sign_in(phone)

        response = await client.post(
            "/api/v1/auth/step-up",
            headers=headers,
            json={"method": "PASSWORD", "password": "wrong"},
        )

        assert response.status_code == 401
        assert response.json()["code"] == "BAD_CREDENTIALS"

    async def test_a_failure_counts_toward_the_same_lockout_as_a_sign_in(
        self, client, make_user, sign_in, db: AsyncSession
    ):
        """Otherwise this is a QUIETER PASSWORD ORACLE than the login form.

        A caller with a stolen access token already holds the session and
        skips everything that protects sign-in, so the protections have to
        apply here too.
        """
        user, phone = await make_user("SUPERADMIN")
        headers = await sign_in(phone)

        for _ in range(5):
            await client.post(
                "/api/v1/auth/step-up",
                headers=headers,
                json={"method": "PASSWORD", "password": "wrong"},
            )

        await db.refresh(user)
        assert user.locked_until is not None

    async def test_raises_one_session_not_the_account(self, client, make_user, sign_in):
        """THE POINT OF THE WHOLE MECHANISM.

        If confirming in one browser raised every session the account has
        open, the real user's perfectly ordinary action would hand the
        privilege to anyone holding a stolen token.
        """
        _, phone = await make_user("SUPERADMIN")
        first = await sign_in(phone)
        second = await sign_in(phone)

        confirmed = await client.post(
            "/api/v1/auth/step-up",
            headers=first,
            json={"method": "PASSWORD", "password": TEST_PASSWORD},
        )
        assert confirmed.status_code == 200, confirmed.text

        from app.auth.tokens import read_access_token

        first_session = read_access_token(first["Authorization"].removeprefix("Bearer ")).session_id
        second_session = read_access_token(
            second["Authorization"].removeprefix("Bearer ")
        ).session_id
        assert first_session != second_session

        # Only the session that confirmed carries the stamp. Read directly
        # rather than through the app, which has no endpoint that exposes
        # another session's step-up state.
        from tests.conftest import _factory

        async with _factory() as s:
            first_stamp = await s.scalar(
                select(AuthSession.step_up_verified_at).where(AuthSession.id == first_session)
            )
            second_stamp = await s.scalar(
                select(AuthSession.step_up_verified_at).where(AuthSession.id == second_session)
            )

        assert first_stamp is not None
        assert second_stamp is None

    async def test_refuses_without_a_session(self, client):
        response = await client.post(
            "/api/v1/auth/step-up", json={"method": "PASSWORD", "password": TEST_PASSWORD}
        )
        assert response.status_code == 401

    async def test_rejects_an_unknown_method(self, client, make_user, sign_in):
        """SMS codes are not offered yet, so one must not be accepted and ignored."""
        _, phone = await make_user("SUPERADMIN")
        headers = await sign_in(phone)

        response = await client.post(
            "/api/v1/auth/step-up",
            headers=headers,
            json={"method": "SMS", "code": "123456"},
        )
        assert response.status_code == 400
        assert response.json()["code"] == "VALIDATION_FAILED"

    async def test_a_code_without_two_factor_set_up_is_refused(self, client, make_user, sign_in):
        _, phone = await make_user("SUPERADMIN")
        headers = await sign_in(phone)

        response = await client.post(
            "/api/v1/auth/step-up",
            headers=headers,
            json={"method": "TOTP", "code": "123456"},
        )
        assert response.status_code == 422
        assert "enter your password" in response.json()["detail"]


class TestSignOut:
    async def test_ends_the_session(self, client, make_user, sign_in):
        _, phone = await make_user("ADMIN")
        headers = await sign_in(phone)

        assert (await client.post("/api/v1/auth/logout", headers=headers)).status_code == 204
        assert (await client.get("/api/v1/me", headers=headers)).status_code == 401

    async def test_signing_out_clears_the_refresh_cookie(self, client, make_user, sign_in):
        _, phone = await make_user("ADMIN")
        headers = await sign_in(phone)

        response = await client.post("/api/v1/auth/logout", headers=headers)

        # The session is already dead server-side; this is the browser's copy.
        # Left behind, every later page load would try a refresh that fails.
        assert_clears_refresh_cookie(response)

    async def test_logout_all_ends_every_session(self, client, make_user, sign_in):
        _, phone = await make_user("ADMIN")
        first = await sign_in(phone)
        second = await sign_in(phone)

        response = await client.post("/api/v1/auth/logout-all", headers=first)
        assert response.status_code == 200
        assert response.json()["sessionsEnded"] >= 2
        assert_clears_refresh_cookie(response)

        assert (await client.get("/api/v1/me", headers=first)).status_code == 401
        assert (await client.get("/api/v1/me", headers=second)).status_code == 401


class TestErrorEnvelope:
    async def test_every_failure_uses_the_same_shape(self, client):
        """One envelope, so a client parses one thing (RFC 9457)."""
        response = await client.get("/api/v1/me")

        body = response.json()
        assert response.headers["content-type"].startswith("application/problem+json")
        assert set(body) >= {"type", "title", "status", "detail", "code", "instance"}
        assert body["instance"] == "/api/v1/me"

    async def test_validation_failures_use_it_too(self, client):
        response = await client.post("/api/v1/auth/login", json={"identifier": ""})

        assert response.status_code == 400
        body = response.json()
        assert body["code"] == "VALIDATION_FAILED"
        assert body["errors"]

    async def test_every_response_carries_a_request_id(self, client):
        response = await client.get("/healthz")
        assert response.headers["x-request-id"]


class TestPhoneFormats:
    """People type a number the way they say it, not in E.164."""

    def test_normalises_the_ways_a_ghanaian_number_is_written(self):
        from app.auth.service import normalise_phone

        for typed in ("0200000002", "020 000 0002", "020-000-0002", "233200000002",
                      "00233200000002", "+233200000002", " +233 20 000 0002 "):
            assert normalise_phone(typed) == "+233200000002", typed

    def test_leaves_emails_and_usernames_alone(self):
        from app.auth.service import normalise_phone

        for typed in ("ama@example.com", "demo-001", "02000", "+12"):
            assert normalise_phone(typed) is None, typed

    async def test_signs_in_with_the_local_format(self, client, make_user):
        _, phone = await make_user("ADMIN")  # stored as +23320XXXXXXX
        local = "0" + phone[4:]

        response = await client.post(
            "/api/v1/auth/login", json={"identifier": local, "password": TEST_PASSWORD}
        )
        assert response.status_code == 200, response.text

    async def test_switching_formats_does_not_buy_more_guesses(self, client, make_user):
        _, phone = await make_user("ADMIN")
        formats = [phone, "0" + phone[4:], phone[1:]]  # +233..., 0..., 233...

        for i in range(5):
            await client.post(
                "/api/v1/auth/login",
                json={"identifier": formats[i % 3], "password": "wrong"},
            )

        sixth = await client.post(
            "/api/v1/auth/login", json={"identifier": formats[2], "password": TEST_PASSWORD}
        )
        assert sixth.status_code == 423
