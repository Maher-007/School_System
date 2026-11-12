"""Two-factor sign-in: the codes, the encryption, and every path over HTTP.

The clock is controlled. A code works once, so a test that signs in twice
needs the next 30-second step, and waiting for it would make the suite slow
and flaky. ``clock.advance()`` moves the authenticator's clock instead.
"""

from __future__ import annotations

import base64
import datetime as dt
import time

import pytest
import pytest_asyncio
from sqlalchemy import select, update

from app.auth import totp
from app.common import crypto
from app.models.identity import AuthSession, User
from tests.conftest import TEST_PASSWORD, _factory

API = "/api/v1"


# ── The building blocks ─────────────────────────────────────────────────────

#: RFC 6238 appendix B: the ASCII secret "12345678901234567890", SHA-1.
RFC_SECRET = base64.b32encode(b"12345678901234567890").decode()


@pytest.mark.parametrize(
    ("unix_time", "code"),
    [(59, "287082"), (1111111109, "081804"), (1111111111, "050471"), (1234567890, "005924"), (2000000000, "279037")],
)
def test_codes_match_the_rfc_reference_values(unix_time, code):
    assert totp.code_at(RFC_SECRET, totp.current_step(unix_time)) == code


def test_a_code_works_once_for_two_minutes_and_tolerates_a_fast_clock():
    now = 1_700_000_000.0
    step = totp.current_step(now)
    code = totp.code_at(RFC_SECRET, step)
    assert totp.matching_step(RFC_SECRET, code, last_used_step=None, now=now) == step
    # Typed slowly: still good two minutes after the app has moved on.
    assert totp.matching_step(RFC_SECRET, code, last_used_step=None, now=now + 120) == step
    # A phone clock 30 seconds fast still works.
    assert totp.matching_step(RFC_SECRET, code, last_used_step=None, now=now - 30) == step
    # Once used, never again.
    assert totp.matching_step(RFC_SECRET, code, last_used_step=step, now=now + 30) is None
    # Not too far either way, and not junk.
    assert totp.matching_step(RFC_SECRET, code, last_used_step=None, now=now + 150) is None
    assert totp.matching_step(RFC_SECRET, code, last_used_step=None, now=now - 60) is None
    assert totp.matching_step(RFC_SECRET, "12a456", last_used_step=None, now=now) is None


def test_the_qr_address_names_the_school_and_the_account():
    uri = totp.provisioning_uri("ABC", account="+233200000001", issuer="School Management System")
    assert uri.startswith("otpauth://totp/School%20Management%20System%3A%2B233200000001?")
    assert "secret=ABC" in uri and "period=30" in uri


def test_encryption_round_trips_and_refuses_the_wrong_place_or_a_tampered_value():
    sealed = crypto.encrypt(b"the secret", context="row:1")
    assert crypto.decrypt(sealed, context="row:1", version=crypto.current_version()) == b"the secret"
    # Copied into another row, it will not open there.
    with pytest.raises(crypto.DecryptionError):
        crypto.decrypt(sealed, context="row:2", version=crypto.current_version())
    tampered = sealed[:-1] + bytes([sealed[-1] ^ 1])
    with pytest.raises(crypto.DecryptionError):
        crypto.decrypt(tampered, context="row:1", version=crypto.current_version())
    # Two encryptions of the same secret look nothing alike.
    assert crypto.encrypt(b"the secret", context="row:1") != sealed


# ── Over HTTP ───────────────────────────────────────────────────────────────


class Clock:
    def __init__(self) -> None:
        self.now = time.time()

    def time(self) -> float:
        return self.now

    def advance(self, seconds: float = 30) -> None:
        self.now += seconds


@pytest.fixture
def clock(monkeypatch) -> Clock:
    fake = Clock()
    monkeypatch.setattr(totp, "time", fake)
    return fake


def code_now(secret: str, clock: Clock) -> str:
    return totp.code_at(secret, totp.current_step(clock.now))


async def step_up_with_password(client, headers) -> None:
    response = await client.post(
        f"{API}/auth/step-up", headers=headers, json={"method": "PASSWORD", "password": TEST_PASSWORD}
    )
    assert response.status_code == 200, response.text


async def enrol(client, headers, clock: Clock) -> tuple[str, list[str]]:
    """Sets up an authenticator app; returns its secret and the recovery codes."""
    await step_up_with_password(client, headers)
    started = await client.post(f"{API}/me/mfa/totp/enrol", headers=headers)
    assert started.status_code == 200, started.text
    secret = started.json()["secret"]
    confirmed = await client.post(
        f"{API}/me/mfa/totp/confirm", headers=headers, json={"code": code_now(secret, clock)}
    )
    assert confirmed.status_code == 200, confirmed.text
    return secret, confirmed.json()["recoveryCodes"]


async def password_step(client, phone: str, cookies: dict[str, str] | None = None):
    client.cookies.clear()
    for name, value in (cookies or {}).items():
        client.cookies.set(name, value, path="/api/v1/auth")
    return await client.post(f"{API}/auth/login", json={"identifier": phone, "password": TEST_PASSWORD})


@pytest_asyncio.fixture
async def enrolled(client, make_user, sign_in, clock):
    """A superadmin (a role that needs two-factor) with an authenticator app."""
    user, phone = await make_user("SUPERADMIN")
    headers = await sign_in(phone)
    secret, recovery = await enrol(client, headers, clock)
    clock.advance()
    return {"user": user, "phone": phone, "secret": secret, "recovery": recovery, "headers": headers}


class TestSettingUp:
    async def test_setting_up_needs_a_fresh_password_check(self, client, make_user, sign_in):
        _, phone = await make_user("TEACHER")
        headers = await sign_in(phone)
        response = await client.post(f"{API}/me/mfa/totp/enrol", headers=headers)
        assert response.status_code == 403
        assert response.json()["code"] == "STEP_UP_REQUIRED"

    async def test_scan_confirm_and_get_recovery_codes_once(self, client, make_user, sign_in, clock):
        _, phone = await make_user("TEACHER")
        headers = await sign_in(phone)
        await step_up_with_password(client, headers)

        started = await client.post(f"{API}/me/mfa/totp/enrol", headers=headers)
        body = started.json()
        assert body["otpauthUri"].startswith("otpauth://totp/")
        assert body["qrImage"].startswith("data:image/svg+xml")

        wrong = await client.post(f"{API}/me/mfa/totp/confirm", headers=headers, json={"code": "000000"})
        assert wrong.status_code == 400
        assert wrong.json()["code"] == "VALIDATION_FAILED"

        right = await client.post(
            f"{API}/me/mfa/totp/confirm", headers=headers, json={"code": code_now(body["secret"], clock)}
        )
        assert right.status_code == 200, right.text
        codes = right.json()["recoveryCodes"]
        assert len(codes) == 10 and len(set(codes)) == 10

        me = (await client.get(f"{API}/me", headers=headers)).json()
        assert me["mfaEnabled"] is True
        security = (await client.get(f"{API}/me/security", headers=headers)).json()
        assert [f["type"] for f in security["factors"]] == ["TOTP"]
        assert security["recoveryCodesLeft"] == 10

    async def test_the_secret_is_stored_encrypted(self, client, make_user, sign_in, clock):
        user, phone = await make_user("TEACHER")
        secret, _ = await enrol(client, await sign_in(phone), clock)
        async with _factory() as session:
            from app.models.identity import MfaFactor

            factor = await session.scalar(select(MfaFactor).where(MfaFactor.user_id == user.id))
            assert factor is not None and factor.totp_secret_enc is not None
            assert secret.encode() not in factor.totp_secret_enc

    async def test_a_second_app_waits_until_the_first_is_removed(self, client, enrolled):
        response = await client.post(f"{API}/me/mfa/totp/enrol", headers=enrolled["headers"])
        assert response.status_code == 409


class TestSigningIn:
    async def test_the_password_alone_gives_a_challenge_not_a_session(self, client, enrolled):
        response = await password_step(client, enrolled["phone"])
        assert response.status_code == 200
        body = response.json()
        assert body["mfaRequired"] is True
        assert "accessToken" not in body
        assert "sms_refresh" not in response.cookies

        # The challenge is not an access token, and cannot be used as one.
        me = await client.get(f"{API}/me", headers={"Authorization": f"Bearer {body['challengeToken']}"})
        assert me.status_code == 401

    async def test_the_right_code_signs_in_and_counts_as_a_step_up(self, client, enrolled, clock):
        challenge = (await password_step(client, enrolled["phone"])).json()["challengeToken"]
        response = await client.post(
            f"{API}/auth/login/mfa",
            json={"challengeToken": challenge, "method": "TOTP", "code": code_now(enrolled["secret"], clock)},
        )
        assert response.status_code == 200, response.text
        assert "sms_refresh" in response.cookies
        headers = {"Authorization": f"Bearer {response.json()['accessToken']}"}
        # Grading scales need a fresh step-up; the code just entered is one.
        assert (await client.get(f"{API}/grading-scales", headers=headers)).status_code == 200

    async def test_a_code_works_once_and_a_challenge_works_once(self, client, enrolled, clock):
        code = code_now(enrolled["secret"], clock)
        first = (await password_step(client, enrolled["phone"])).json()["challengeToken"]
        ok = await client.post(f"{API}/auth/login/mfa", json={"challengeToken": first, "method": "TOTP", "code": code})
        assert ok.status_code == 200

        second = (await password_step(client, enrolled["phone"])).json()["challengeToken"]
        replayed = await client.post(
            f"{API}/auth/login/mfa", json={"challengeToken": second, "method": "TOTP", "code": code}
        )
        assert replayed.status_code == 401

        clock.advance()
        again = await client.post(
            f"{API}/auth/login/mfa",
            json={"challengeToken": first, "method": "TOTP", "code": code_now(enrolled["secret"], clock)},
        )
        assert again.status_code == 401
        assert "took too long" in again.json()["detail"]

    async def test_wrong_codes_lock_the_account_even_between_right_passwords(self, client, enrolled):
        for _ in range(5):
            challenge = (await password_step(client, enrolled["phone"])).json()["challengeToken"]
            wrong = await client.post(
                f"{API}/auth/login/mfa", json={"challengeToken": challenge, "method": "TOTP", "code": "000000"}
            )
            assert wrong.status_code == 401
        # Knowing the password does not buy another round of guesses.
        locked = await password_step(client, enrolled["phone"])
        assert locked.status_code == 423

    async def test_a_recovery_code_works_once(self, client, enrolled):
        code = enrolled["recovery"][0].lower().replace("-", " ")  # as typed off paper
        challenge = (await password_step(client, enrolled["phone"])).json()["challengeToken"]
        ok = await client.post(
            f"{API}/auth/login/mfa", json={"challengeToken": challenge, "method": "RECOVERY_CODE", "code": code}
        )
        assert ok.status_code == 200, ok.text

        challenge = (await password_step(client, enrolled["phone"])).json()["challengeToken"]
        again = await client.post(
            f"{API}/auth/login/mfa", json={"challengeToken": challenge, "method": "RECOVERY_CODE", "code": code}
        )
        assert again.status_code == 401

    async def test_signing_out_everywhere_cancels_a_challenge_in_flight(self, client, enrolled, clock):
        challenge = (await password_step(client, enrolled["phone"])).json()["challengeToken"]
        await client.post(f"{API}/auth/logout-all", headers=enrolled["headers"])
        response = await client.post(
            f"{API}/auth/login/mfa",
            json={"challengeToken": challenge, "method": "TOTP", "code": code_now(enrolled["secret"], clock)},
        )
        assert response.status_code == 401


class TestTrustedDevices:
    async def test_a_trusted_browser_skips_the_code_but_not_a_step_up(self, client, enrolled, clock):
        challenge = (await password_step(client, enrolled["phone"])).json()["challengeToken"]
        response = await client.post(
            f"{API}/auth/login/mfa",
            json={
                "challengeToken": challenge,
                "method": "TOTP",
                "code": code_now(enrolled["secret"], clock),
                "trustDevice": True,
            },
        )
        trusted = response.cookies.get("sms_trusted")
        assert trusted

        skipped = await password_step(client, enrolled["phone"], {"sms_trusted": trusted})
        assert "accessToken" in skipped.json(), skipped.text
        headers = {"Authorization": f"Bearer {skipped.json()['accessToken']}"}
        step_up_route = await client.get(f"{API}/grading-scales", headers=headers)
        assert step_up_route.status_code == 403
        assert step_up_route.json()["code"] == "STEP_UP_REQUIRED"

        devices = (await client.get(f"{API}/me/trusted-devices", headers=headers)).json()["data"]
        assert len(devices) == 1
        await client.delete(f"{API}/me/trusted-devices/{devices[0]['id']}", headers=headers)
        asked_again = await password_step(client, enrolled["phone"], {"sms_trusted": trusted})
        assert asked_again.json().get("mfaRequired") is True


class TestStepUpWithACode:
    async def test_once_two_factor_is_on_the_password_will_not_do(self, client, enrolled, clock):
        headers = enrolled["headers"]
        password = await client.post(
            f"{API}/auth/step-up", headers=headers, json={"method": "PASSWORD", "password": TEST_PASSWORD}
        )
        assert password.status_code == 422
        code = await client.post(
            f"{API}/auth/step-up", headers=headers, json={"method": "TOTP", "code": code_now(enrolled["secret"], clock)}
        )
        assert code.status_code == 200, code.text


class TestRemoving:
    async def test_removing_needs_a_fresh_step_up(self, client, enrolled):
        headers = enrolled["headers"]
        factor = (await client.get(f"{API}/me/security", headers=headers)).json()["factors"][0]
        async with _factory() as session:
            await session.execute(
                update(AuthSession)
                .where(AuthSession.user_id == enrolled["user"].id)
                .values(step_up_verified_at=dt.datetime.now(dt.UTC) - dt.timedelta(minutes=11))
            )
            await session.commit()
        stale = await client.delete(f"{API}/me/mfa/factors/{factor['id']}", headers=headers)
        assert stale.status_code == 403
        assert stale.json()["code"] == "STEP_UP_REQUIRED"

    async def test_a_role_that_needs_two_factor_cannot_remove_its_only_method(self, client, enrolled):
        # Confirming the app a moment ago counts as a fresh step-up.
        headers = enrolled["headers"]
        factor = (await client.get(f"{API}/me/security", headers=headers)).json()["factors"][0]
        refused = await client.delete(f"{API}/me/mfa/factors/{factor['id']}", headers=headers)
        assert refused.status_code == 409
        assert "only method" in refused.json()["detail"]

    async def test_anyone_else_can_turn_it_off_and_the_codes_go_with_it(self, client, make_user, sign_in, clock):
        _, phone = await make_user("TEACHER")
        headers = await sign_in(phone)
        await enrol(client, headers, clock)  # leaves a fresh step-up behind
        factor = (await client.get(f"{API}/me/security", headers=headers)).json()["factors"][0]
        removed = await client.delete(f"{API}/me/mfa/factors/{factor['id']}", headers=headers)
        assert removed.status_code == 204
        security = (await client.get(f"{API}/me/security", headers=headers)).json()
        assert security["mfaEnabled"] is False and security["recoveryCodesLeft"] == 0
        # And signing in is back to a password alone.
        assert "accessToken" in (await password_step(client, phone)).json()

    async def test_new_recovery_codes_replace_the_old_ones(self, client, enrolled):
        headers = enrolled["headers"]
        response = await client.post(f"{API}/me/mfa/recovery-codes", headers=headers)
        assert response.status_code == 200, response.text
        fresh = response.json()["recoveryCodes"]
        assert not set(fresh) & set(enrolled["recovery"])

        challenge = (await password_step(client, enrolled["phone"])).json()["challengeToken"]
        old = await client.post(
            f"{API}/auth/login/mfa",
            json={"challengeToken": challenge, "method": "RECOVERY_CODE", "code": enrolled["recovery"][1]},
        )
        assert old.status_code == 401


class TestThePolicy:
    async def test_an_admin_gets_two_weeks_from_the_first_sign_in(self, client, make_user, sign_in):
        user, phone = await make_user("ADMIN")
        headers = await sign_in(phone)
        me = (await client.get(f"{API}/me", headers=headers)).json()
        assert me["mfaRequired"] is True
        grace = dt.datetime.fromisoformat(me["mfaGraceUntil"])
        assert dt.timedelta(days=13) < grace - dt.datetime.now(dt.UTC) <= dt.timedelta(days=14)
        # Meanwhile everything works.
        assert (await client.get(f"{API}/levels", headers=headers)).status_code == 200

    async def test_after_the_grace_period_only_security_settings_work(self, client, make_user, sign_in):
        user, phone = await make_user("ADMIN")
        headers = await sign_in(phone)
        async with _factory() as session:
            await session.execute(
                update(User).where(User.id == user.id).values(
                    mfa_grace_until=dt.datetime.now(dt.UTC) - dt.timedelta(minutes=1)
                )
            )
            await session.commit()

        blocked = await client.get(f"{API}/levels", headers=headers)
        assert blocked.status_code == 403
        assert blocked.json()["code"] == "MFA_ENROLMENT_REQUIRED"
        assert (await client.get(f"{API}/me", headers=headers)).status_code == 200
        assert (await client.get(f"{API}/me/security", headers=headers)).status_code == 200

    async def test_a_teacher_is_never_required_to(self, client, make_user, sign_in):
        _, phone = await make_user("TEACHER")
        me = (await client.get(f"{API}/me", headers=await sign_in(phone))).json()
        assert me["mfaRequired"] is False and me["mfaGraceUntil"] is None
