"""The fixes from the security review, each held in place by a test.

Each test states the attack it stops. Most of them failed on the code as it
was before the review; the rest pin a property that was already true and
must stay so.
"""

from __future__ import annotations

import asyncio
import datetime as dt
import uuid

import jwt
import pytest
import pytest_asyncio
from fastapi.routing import APIRoute
from sqlalchemy import func, select, update

from app.auth.service import REFRESH_REUSE_GRACE
from app.common import dev_accounts, ratelimit
from app.config import Settings, get_settings
from app.main import app, lifespan
from app.models.enums import ScopeType
from app.models.identity import AuthSession, RefreshToken, Role, User
from tests.conftest import TEST_PASSWORD, _factory

# asyncio_mode = auto (pytest.ini) runs the async tests; no marker needed.
API = "/api/v1"


def forge(**claims) -> str:
    """A token signed with the real secret, as an attacker holding it could."""
    now = int(dt.datetime.now(dt.UTC).timestamp())
    payload = {"iat": now, "exp": now + 600, "tokenVersion": 0, **claims}
    return jwt.encode(
        {k: v for k, v in payload.items() if v is not None},
        get_settings().jwt_access_secret,
        algorithm="HS256",
    )


async def login(client, phone: str) -> dict:
    response = await client.post(
        f"{API}/auth/login", json={"identifier": phone, "password": TEST_PASSWORD}
    )
    assert response.status_code == 200, response.text
    return response.json()


async def session_of(user_id: uuid.UUID) -> AuthSession:
    async with _factory() as s:
        found = await s.scalar(
            select(AuthSession)
            .where(AuthSession.user_id == user_id)
            .order_by(AuthSession.created_at.desc())
        )
    assert found is not None
    return found


# ── Tokens ──────────────────────────────────────────────────────────────────


class TestForgedTokens:
    async def test_a_token_with_no_expiry_is_refused(self, client, make_user):
        # PyJWT checks exp only when present; this one would have lived for ever.
        user, phone = await make_user("ADMIN")
        await login(client, phone)
        live = await session_of(user.id)

        token = forge(sub=str(user.id), sessionId=str(live.id), exp=None)
        response = await client.get(f"{API}/me", headers={"Authorization": f"Bearer {token}"})

        assert response.status_code == 401

    async def test_a_token_pairing_one_user_with_anothers_session_is_refused(
        self, client, make_user
    ):
        victim, victim_phone = await make_user("ADMIN")
        attacker, _ = await make_user("TEACHER")
        await login(client, victim_phone)
        victims_session = await session_of(victim.id)

        # Correctly signed, live session, live user — but not each other's.
        token = forge(sub=str(attacker.id), sessionId=str(victims_session.id))
        response = await client.get(f"{API}/me", headers={"Authorization": f"Bearer {token}"})

        assert response.status_code == 401

    async def test_a_deeply_nested_token_is_a_401_not_a_500(self, client):
        # PYSEC-2026-4141: a payload nested deep enough made the JSON parser
        # raise RecursionError, which escaped as a server error.
        import base64

        header = base64.urlsafe_b64encode(b'{"alg":"HS256","typ":"JWT"}').rstrip(b"=")
        deep = b"[" * 50_000 + b"]" * 50_000
        body = base64.urlsafe_b64encode(deep).rstrip(b"=")
        token = (header + b"." + body + b".c2ln").decode()

        response = await client.get(f"{API}/me", headers={"Authorization": f"Bearer {token}"})

        assert response.status_code == 401


class TestARoleSwitchedOff:
    async def test_grants_nothing(self, client, make_user, sign_in):
        user, phone = await make_user("TEACHER")
        headers = await sign_in(phone)
        assert (await client.get(f"{API}/me", headers=headers)).status_code == 200

        async with _factory() as s:
            await s.execute(update(Role).where(Role.key == "TEACHER").values(is_active=False))
            await s.commit()
        try:
            response = await client.get(f"{API}/me", headers=headers)
            assert response.status_code == 403
            assert "no active role" in response.json()["detail"]
        finally:
            async with _factory() as s:
                await s.execute(update(Role).where(Role.key == "TEACHER").values(is_active=True))
                await s.commit()


# ── Refresh tokens ──────────────────────────────────────────────────────────


class TestRefreshReuse:
    async def test_reuse_after_the_grace_window_ends_the_whole_session(self, client, make_user):
        """REUSE IS THEFT. The attacker and the real user cannot be told apart."""
        user, phone = await make_user("ADMIN")
        await login(client, phone)
        stolen = client.cookies["sms_refresh"]

        assert (await client.post(f"{API}/auth/refresh")).status_code == 200
        rotated = client.cookies["sms_refresh"]

        # The copy is presented after the window in which it could have been
        # the same browser racing itself.
        async with _factory() as s:
            await s.execute(
                update(RefreshToken)
                .where(RefreshToken.used_at.is_not(None))
                .where(RefreshToken.session_id == (await session_of(user.id)).id)
                .values(used_at=func.now() - (REFRESH_REUSE_GRACE + dt.timedelta(seconds=5)))
            )
            await s.commit()

        client.cookies.set("sms_refresh", stolen, path="/api/v1/auth")
        replay = await client.post(f"{API}/auth/refresh")
        assert replay.status_code == 401
        assert "security reasons" in replay.json()["detail"]

        # And the ROTATED token is dead too: the whole chain went. (The old
        # version of this test cleared every cookie here, so its 401 proved
        # nothing.)
        client.cookies.clear()
        client.cookies.set("sms_refresh", rotated, path="/api/v1/auth")
        assert (await client.post(f"{API}/auth/refresh")).status_code == 401

    async def test_the_same_browser_racing_itself_is_not_taken_for_theft(
        self, client, make_user
    ):
        user, phone = await make_user("ADMIN")
        await login(client, phone)
        first = client.cookies["sms_refresh"]

        assert (await client.post(f"{API}/auth/refresh")).status_code == 200
        rotated = client.cookies["sms_refresh"]

        # A second tab sends the cookie it read before the first tab rotated it.
        client.cookies.set("sms_refresh", first, path="/api/v1/auth")
        again = await client.post(f"{API}/auth/refresh")
        assert again.status_code == 409
        assert again.json()["code"] == "REFRESH_IN_PROGRESS"

        # The session survived: the new cookie still works.
        client.cookies.clear()
        client.cookies.set("sms_refresh", rotated, path="/api/v1/auth")
        assert (await client.post(f"{API}/auth/refresh")).status_code == 200

    async def test_two_refreshes_at_once_mint_exactly_one_new_token(self, make_user):
        # Before the fix both passed the "unused?" check and both minted a
        # token: two live chains from one, and reuse detection never fired.
        from httpx import ASGITransport, AsyncClient

        user, phone = await make_user("ADMIN")
        transport = ASGITransport(app=app)
        async with AsyncClient(transport=transport, base_url="http://test") as a:
            await login(a, phone)
            cookie = a.cookies["sms_refresh"]
        async with (
            AsyncClient(transport=transport, base_url="http://test") as one,
            AsyncClient(transport=transport, base_url="http://test") as two,
        ):
            for c in (one, two):
                c.cookies.set("sms_refresh", cookie, path="/api/v1/auth")
            results = await asyncio.gather(
                one.post(f"{API}/auth/refresh"), two.post(f"{API}/auth/refresh")
            )

        assert sorted(r.status_code for r in results) == [200, 409]
        async with _factory() as s:
            session_id = (await session_of(user.id)).id
            tokens = (
                await s.scalars(select(RefreshToken).where(RefreshToken.session_id == session_id))
            ).all()
            live = await s.scalar(select(AuthSession.revoked_at).where(AuthSession.id == session_id))
        assert len(tokens) == 2  # the original and ONE replacement
        assert live is None  # and the session was not killed for it


class TestRefreshOrigin:
    async def test_refuses_a_refresh_from_another_site(self, client, make_user):
        _, phone = await make_user("ADMIN")
        await login(client, phone)

        response = await client.post(
            f"{API}/auth/refresh", headers={"Origin": "https://evil.example"}
        )
        assert response.status_code == 403

        allowed = get_settings().cors_origin_list[0]
        ok = await client.post(f"{API}/auth/refresh", headers={"Origin": allowed})
        assert ok.status_code == 200, ok.text


# ── Sign-in ─────────────────────────────────────────────────────────────────


class TestNoAccountOracle:
    async def test_an_unknown_number_locks_exactly_like_a_real_one(self, client, make_user):
        # Before: only real accounts locked, so ACCOUNT_LOCKED on the sixth
        # try meant "this number is registered".
        _, real = await make_user("ADMIN")
        unknown = f"+23329{str(uuid.uuid4().int)[:7]}"

        outcomes = {}
        for identifier in (real, unknown):
            for _ in range(5):
                await client.post(
                    f"{API}/auth/login", json={"identifier": identifier, "password": "wrong"}
                )
            sixth = await client.post(
                f"{API}/auth/login", json={"identifier": identifier, "password": "wrong"}
            )
            outcomes[identifier] = (sixth.status_code, sixth.json()["code"])

        assert outcomes[real] == outcomes[unknown] == (423, "ACCOUNT_LOCKED")

    async def test_failures_before_a_successful_sign_in_stop_counting(self, client, make_user):
        # Two typos, a sign-in, then three more typos: a person, not an attack.
        _, phone = await make_user("ADMIN")

        async def attempt(password):
            return await client.post(
                f"{API}/auth/login", json={"identifier": phone, "password": password}
            )

        for _ in range(2):
            await attempt("typo")
        assert (await attempt(TEST_PASSWORD)).status_code == 200
        for _ in range(3):
            await attempt("typo")

        assert (await attempt(TEST_PASSWORD)).status_code == 200


class TestRateLimits:
    @pytest_asyncio.fixture
    async def limiting(self, monkeypatch):
        monkeypatch.setattr(get_settings(), "rate_limit_enabled", True)
        ratelimit.LOGIN.reset()
        yield
        ratelimit.LOGIN.reset()

    async def test_the_eleventh_sign_in_in_a_minute_is_refused(self, client, limiting):
        for _ in range(ratelimit.LOGIN.limit):
            r = await client.post(
                f"{API}/auth/login", json={"identifier": "+233290000000", "password": "x"}
            )
            assert r.status_code != 429

        refused = await client.post(
            f"{API}/auth/login", json={"identifier": "+233290000000", "password": "x"}
        )
        assert refused.status_code == 429
        assert refused.json()["code"] == "RATE_LIMITED"
        assert int(refused.headers["retry-after"]) >= 1

    def test_the_window_slides(self):
        now = [0.0]
        limiter = ratelimit.SlidingWindowLimiter(limit=2, window=60, clock=lambda: now[0])
        assert limiter.hit("a") is None
        assert limiter.hit("a") is None
        assert limiter.hit("a") == 60
        assert limiter.hit("b") is None  # per key
        now[0] = 60.5
        assert limiter.hit("a") is None  # the oldest hit has slid out

    def test_memory_is_bounded(self):
        limiter = ratelimit.SlidingWindowLimiter(limit=1, window=60, max_keys=100)
        for i in range(10_000):
            limiter.hit(f"10.0.{i // 256}.{i % 256}")
        assert len(limiter._hits) == 100


# ── Level-scoped administrators ─────────────────────────────────────────────


class TestALevelScopedAdministrator:
    @pytest_asyncio.fixture
    async def scoped(self, make_user, sign_in, world):
        mine = await world.level()
        other = await world.level()
        _, phone = await make_user("ADMIN", scope_type=ScopeType.LEVEL, scope_id=mine)
        return {
            "headers": await sign_in(phone),
            "mine": await world.teaching(mine),
            "other": await world.teaching(other),
        }

    async def test_cannot_reach_routes_that_do_not_narrow_by_level(self, client, scoped):
        # Before: GET /students answered with every pupil in the school.
        for path in ("/students", "/levels", "/course-offerings", "/assessment-schemes"):
            response = await client.get(f"{API}{path}", headers=scoped["headers"])
            assert response.status_code == 403, path

    async def test_sees_only_their_own_level_where_routes_do_narrow(self, client, scoped):
        own = await client.get(f"{API}/courses/{scoped['mine'].course_id}", headers=scoped["headers"])
        assert own.status_code == 200
        other = await client.get(
            f"{API}/courses/{scoped['other'].course_id}", headers=scoped["headers"]
        )
        assert other.status_code == 404


# ── Requests ────────────────────────────────────────────────────────────────


class TestRequestShape:
    async def test_an_oversized_body_is_refused_before_it_is_read(self, client):
        response = await client.post(
            f"{API}/auth/login",
            content=b"{" + b" " * (1024 * 1024 + 10) + b"}",
            headers={"Content-Type": "application/json"},
        )
        assert response.status_code == 413
        assert response.json()["code"] == "PAYLOAD_TOO_LARGE"

    async def test_a_chunked_body_with_no_stated_length_is_refused(self, client):
        async def chunks():
            yield b'{"identifier": "x",'
            yield b' "password": "y"}'

        response = await client.post(
            f"{API}/auth/login", content=chunks(), headers={"Content-Type": "application/json"}
        )
        assert response.status_code == 411

    async def test_an_unsafe_request_id_is_replaced(self, client):
        response = await client.get(
            f"{API}/me", headers={"X-Request-Id": "<script>alert(1)</script>"}
        )
        assert response.headers["x-request-id"] != "<script>alert(1)</script>"
        uuid.UUID(response.headers["x-request-id"])  # a fresh one instead

    async def test_a_search_is_matched_literally(self, client, make_user, sign_in, world):
        level = await world.level()
        await world.student(level, "Kofi")
        await world.student(level, "Ama")
        _, phone = await make_user("ADMIN")
        headers = await sign_in(phone)

        wildcard = await client.get(f"{API}/students?levelId={level}&search=_", headers=headers)
        named = await client.get(f"{API}/students?levelId={level}&search=kof", headers=headers)

        # "_" used to be a wildcard and match every pupil.
        assert wildcard.json()["data"] == []
        assert [s["firstName"] for s in named.json()["data"]] == ["Kofi"]


class TestResponseHeaders:
    async def test_every_api_response_is_hardened(self, client):
        response = await client.get(f"{API}/me")

        assert response.headers["x-content-type-options"] == "nosniff"
        assert response.headers["x-frame-options"] == "DENY"
        assert response.headers["referrer-policy"] == "no-referrer"
        assert response.headers["cache-control"] == "no-store"
        assert response.headers["content-security-policy"].startswith("default-src 'none'")
        # Not production, so no HSTS pinning localhost to HTTPS.
        assert "strict-transport-security" not in response.headers

    async def test_the_docs_page_keeps_working(self, client):
        # Swagger UI needs its scripts; the strict policy is for the API only.
        response = await client.get("/docs")
        assert response.status_code == 200
        assert "content-security-policy" not in response.headers


# ── Configuration and startup ───────────────────────────────────────────────

SECURE = {
    "database_url": "postgresql://u:p@localhost:5432/x",
    "jwt_access_secret": "s" * 48,
    "jwt_refresh_secret": "r" * 48,
    "code_hash_pepper": "p" * 32,
    "encryption_key": "k" * 48,
    "opaque_ref_secret": "q" * 48,
}


class TestConfiguration:
    def test_a_wildcard_origin_is_refused(self):
        with pytest.raises(ValueError, match="no wildcard"):
            Settings(_env_file=None, **SECURE, cors_origins="*")  # type: ignore[call-arg]

    def test_an_origin_with_a_path_is_refused(self):
        with pytest.raises(ValueError):
            Settings(_env_file=None, **SECURE, cors_origins="https://a.com/app")  # type: ignore[call-arg]

    def test_published_example_secrets_are_recognised(self):
        from dotenv import dotenv_values

        from app.config import REPO_ROOT

        example = dotenv_values(REPO_ROOT / ".env.example")
        published = Settings(  # type: ignore[call-arg]
            _env_file=None,
            **{**SECURE, "jwt_access_secret": example["JWT_ACCESS_SECRET"]},
        )
        assert published.insecure_secrets() == ["JWT_ACCESS_SECRET"]
        assert Settings(_env_file=None, **SECURE).insecure_secrets() == []  # type: ignore[call-arg]

    def test_docs_are_off_in_production(self):
        assert Settings(_env_file=None, **SECURE, node_env="production").docs_enabled is False  # type: ignore[call-arg]


class TestProductionStartup:
    async def test_refuses_to_start_with_published_secrets(self, monkeypatch):
        import app.main as main

        unsafe = Settings(  # type: ignore[call-arg]
            _env_file=None,
            **{**SECURE, "jwt_access_secret": "dev-secret-change-me-" + "x" * 20},
            node_env="production",
        )
        monkeypatch.setattr(main, "get_settings", lambda: unsafe)

        with pytest.raises(RuntimeError, match="JWT_ACCESS_SECRET"):
            async with lifespan(app):
                pass

    async def test_refuses_to_start_while_dev_accounts_can_sign_in(self, monkeypatch):
        import app.main as main

        production = Settings(_env_file=None, **SECURE, node_env="production")  # type: ignore[call-arg]
        monkeypatch.setattr(main, "get_settings", lambda: production)

        async def two_still_work(_session):
            return ["+233200000001", "+233200000002"]

        monkeypatch.setattr(dev_accounts, "still_working", two_still_work)

        with pytest.raises(RuntimeError, match="development accounts"):
            async with lifespan(app):
                pass

    async def test_detects_a_dev_account_by_its_password(self, make_user, db, monkeypatch):
        user, phone = await make_user("ADMIN")
        monkeypatch.setattr(dev_accounts, "DEV_ACCOUNTS", ((phone, TEST_PASSWORD),))

        async with _factory() as s:
            assert await dev_accounts.still_working(s) == [phone]

        # Changing the password is enough: the check is the password, not the number.
        from app.auth import hashing

        await db.execute(
            update(User).where(User.id == user.id).values(password_hash=hashing.hash_password("new one"))
        )
        await db.commit()
        async with _factory() as s:
            assert await dev_accounts.still_working(s) == []


# ── Every route is guarded ──────────────────────────────────────────────────

#: Routes that are public by design, or need only a signed-in caller.
OPEN = {
    ("GET", "/healthz"), ("GET", "/readyz"),
    ("POST", "/auth/login"), ("POST", "/auth/login/mfa"), ("POST", "/auth/refresh"),
    # Online payments (§4.6): the browser coming back from the gateway, and the
    # gateway's signed notice. Neither credits anything; only a verify does.
    ("GET", "/payments/return"), ("POST", "/webhooks/paystack"),
}
SIGNED_IN_ONLY = {
    ("POST", "/auth/logout"), ("POST", "/auth/logout-all"), ("POST", "/auth/step-up"),
    ("GET", "/me"),
    # Security settings: every account manages its own (app/me/security.py).
    ("GET", "/me/security"), ("POST", "/me/mfa/totp/enrol"), ("POST", "/me/mfa/totp/confirm"),
    ("DELETE", "/me/mfa/factors/{factor_id}"), ("POST", "/me/mfa/recovery-codes"),
    ("GET", "/me/trusted-devices"), ("DELETE", "/me/trusted-devices/{device_id}"),
    ("DELETE", "/me/trusted-devices"),
}


def _routes():
    def walk(routes):
        for route in routes:
            if isinstance(route, APIRoute):
                yield route
            elif hasattr(route, "original_router"):
                yield from walk(route.original_router.routes)

    yield from walk(app.router.routes)


def _calls(dependant) -> set[str]:
    names = set()
    for dep in dependant.dependencies:
        names.add(getattr(dep.call, "__qualname__", ""))
        names |= _calls(dep)
    return names


def test_every_route_checks_a_permission_unless_listed_as_open():
    """A route added without ``require_permission`` fails here, not in production."""
    unguarded = []
    for route in _routes():
        for method in route.methods:
            key = (method, route.path)
            calls = _calls(route.dependant)
            if key in OPEN:
                continue
            if key in SIGNED_IN_ONLY:
                assert "current_identity" in calls, key
                continue
            if "require_permission.<locals>.dependency" not in calls:
                unguarded.append(key)
    assert unguarded == []


def test_every_route_commits_before_it_responds():
    """The request's transaction ends BEFORE the response is sent.

    With FastAPI's default dependency scope the commit ran after the client
    had its answer (measured: half a second after, with a slow commit). A
    browser's next request then read the old state — a confirmed step-up
    read as unconfirmed — and a commit that failed did so after the client
    had been told "done". In-process tests cannot see that race, because the
    test client waits for the whole app; so the scope itself is pinned here.
    """
    from app.db import get_session

    def dependencies(dependant):
        for dep in dependant.dependencies:
            yield dep
            yield from dependencies(dep)

    wrong = sorted(
        {
            f"{method} {route.path}"
            for route in _routes()
            for dep in dependencies(route.dependant)
            if dep.call is get_session and dep.scope != "function"
            for method in route.methods
        }
    )
    assert wrong == []
