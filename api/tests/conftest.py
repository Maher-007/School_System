"""Test fixtures.

Runs against the DEDICATED TEST DATABASE, never the dev one. The guard below
refuses to proceed otherwise, for the same reason the Node test setup did: a
suite that creates and deletes users is one wrong environment variable away
from doing that to real data.
"""

from __future__ import annotations

import datetime as dt
import os
import uuid
from collections.abc import AsyncIterator

import pytest_asyncio
from httpx import ASGITransport, AsyncClient
from sqlalchemy import delete, select, text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

TEST_DATABASE_NAME = "sms_test"


LOCAL_HOSTS = {"localhost", "127.0.0.1", "::1"}


def _test_database_url() -> str:
    """The test database, from TEST_DATABASE_URL and NOTHING ELSE.

    This used to swap the name on DATABASE_URL, keeping its host. Safe while
    DATABASE_URL was this machine; a loaded gun once the apps moved to a hosted
    database, because the suite truncates every table and would have followed
    DATABASE_URL to Supabase with the name check approving.

    Pinned by value, no fallback. A missing variable fails loudly here rather
    than quietly deriving something plausible.
    """
    from urllib.parse import urlsplit, urlunsplit

    from dotenv import dotenv_values

    from app.config import REPO_ROOT

    raw = os.environ.get("TEST_DATABASE_URL") or dotenv_values(REPO_ROOT / ".env").get(
        "TEST_DATABASE_URL"
    )
    if not raw:
        raise RuntimeError(
            "TEST_DATABASE_URL is not set. It must point at the LOCAL sms_test database — "
            "it is deliberately never derived from DATABASE_URL."
        )

    parts = urlsplit(raw)
    scheme = "postgresql+asyncpg"
    return urlunsplit(parts._replace(scheme=scheme, query=""))


def assert_is_test_database(url: str) -> None:
    from urllib.parse import urlsplit

    parts = urlsplit(url)
    name = parts.path.lstrip("/")
    if name != TEST_DATABASE_NAME:
        raise RuntimeError(
            f'Refusing to run tests against database "{name}". '
            f'Tests only ever run against "{TEST_DATABASE_NAME}".'
        )
    # The name alone is not enough: a database called sms_test on a hosted
    # server is still somebody's hosted server.
    if parts.hostname not in LOCAL_HOSTS:
        raise RuntimeError(
            f'Refusing to run tests against host "{parts.hostname}". '
            "The suite truncates tables and only ever runs against this machine."
        )


# Point the application at the test database BEFORE anything imports the
# engine, since it is created once and cached.
os.environ["DATABASE_URL"] = _test_database_url().replace("postgresql+asyncpg://", "postgresql://")
# A shell left in -Local mode must not swap the dev database in underneath.
os.environ["SMS_DATABASE"] = "default"
# The suite signs in hundreds of times a minute from one address. The
# rate-limit tests switch limiting back on for themselves.
os.environ["RATE_LIMIT_ENABLED"] = "false"
assert_is_test_database(_test_database_url())

from app.config import get_settings  # noqa: E402

get_settings.cache_clear()

from app.auth import hashing  # noqa: E402
from app.db import Base, get_session, get_session_factory  # noqa: E402
from app.main import app as fastapi_app  # noqa: E402
from app.models.calendar import CalendarEvent, PublicHolidayOccurrence  # noqa: E402
from app.models.enums import ScopeType, UserStatus  # noqa: E402
from app.models.finance import DiscountScheme, DiscountSchemeCategory, InstalmentPlanTemplate  # noqa: E402
from app.models.identity import (  # noqa: E402
    AuthSession,
    LoginAttempt,
    MfaFactor,
    MfaRecoveryCode,
    RefreshToken,
    Role,
    TrustedDevice,
    User,
    UserRoleAssignment,
)

TEST_PASSWORD = "correct horse battery staple"

# A POOLED engine, which needs every test on ONE event loop (pytest.ini sets
# both loop scopes to "session"). A pooled asyncpg connection belongs to the
# loop that opened it; with a loop per test, reusing one raised "Event loop is
# closed" from inside a teardown, which is why this used to be NullPool.
#
# NullPool cost more than it looked. Every new connection repeats the SCRAM
# password handshake — 4,096 rounds of HMAC in pure Python — and with no pool
# every commit and every request opened a new one: about 56 handshakes per
# test, and most of the twenty seconds a marks test spent in setup.
_engine = create_async_engine(_test_database_url(), pool_size=5, max_overflow=5)
_factory = async_sessionmaker(_engine, expire_on_commit=False, autoflush=False)


@pytest_asyncio.fixture
async def db() -> AsyncIterator[AsyncSession]:
    async with _factory() as session:
        yield session
        await session.commit()


@pytest_asyncio.fixture
async def client() -> AsyncIterator[AsyncClient]:
    """An HTTP client wired straight to the app, no network in between.

    The dependency override points the application at the test database's
    session factory rather than the cached dev one.
    """

    async def override() -> AsyncIterator[AsyncSession]:
        async with _factory() as session:
            try:
                yield session
                await session.commit()
            except Exception:
                await session.rollback()
                raise

    fastapi_app.dependency_overrides[get_session] = override
    # Work that outlives a request (a webhook processed after its reply) uses
    # the test database too.
    fastapi_app.dependency_overrides[get_session_factory] = lambda: _factory
    transport = ASGITransport(app=fastapi_app)
    async with AsyncClient(transport=transport, base_url="http://test") as http:
        yield http
    fastapi_app.dependency_overrides.clear()


@pytest_asyncio.fixture
async def make_user(db: AsyncSession):
    """Creates a user with a role, and removes them afterwards.

    Returns a callable so a test can make several. Cleanup runs in FK order
    and tolerates a row another test already removed.
    """
    created: list[uuid.UUID] = []

    async def _make(
        role_key: str = "ADMIN",
        *,
        password: str = TEST_PASSWORD,
        status: UserStatus = UserStatus.ACTIVE,
        scope_type: ScopeType = ScopeType.INSTITUTION,
        scope_id: uuid.UUID | None = None,
    ) -> tuple[User, str]:
        suffix = str(uuid.uuid4().int)[:9]
        phone = f"+23320{suffix[:7]}"

        user = User(
            first_name="Test",
            last_name=role_key.title(),
            mobile_e164=phone,
            mobile_verified_at=dt.datetime.now(dt.UTC),
            password_hash=hashing.hash_password(password),
            status=status,
        )
        db.add(user)
        await db.flush()

        role = await db.scalar(select(Role).where(Role.key == role_key))
        assert role is not None, f"role {role_key} missing — seed the test database"

        db.add(
            UserRoleAssignment(
                user_id=user.id,
                role_id=role.id,
                scope_type=scope_type,
                scope_id=scope_id,
                granted_by=user.id,
            )
        )
        await db.commit()
        created.append(user.id)
        return user, phone

    yield _make

    for user_id in created:
        sessions = list(
            (await db.scalars(select(AuthSession.id).where(AuthSession.user_id == user_id))).all()
        )
        if sessions:
            await db.execute(delete(RefreshToken).where(RefreshToken.session_id.in_(sessions)))
        await db.execute(delete(AuthSession).where(AuthSession.user_id == user_id))
        # After the sessions, which point at trusted devices.
        for model in (TrustedDevice, MfaRecoveryCode, MfaFactor):
            await db.execute(delete(model).where(model.user_id == user_id))
        await db.execute(delete(UserRoleAssignment).where(UserRoleAssignment.user_id == user_id))
        # Discount schemes and instalment plans the user set up. Awards of a
        # scheme went with the pupils (the harness), so its categories may go.
        schemes = select(DiscountScheme.id).where(DiscountScheme.created_by == user_id)
        await db.execute(delete(DiscountSchemeCategory).where(DiscountSchemeCategory.discount_scheme_id.in_(schemes)))
        await db.execute(delete(DiscountScheme).where(DiscountScheme.created_by == user_id))
        await db.execute(delete(InstalmentPlanTemplate).where(InstalmentPlanTemplate.created_by == user_id))
        # Calendar events they made or changed, and holidays they confirmed
        # (in the far-off years the calendar tests use).
        await db.execute(delete(CalendarEvent).where((CalendarEvent.created_by == user_id) | (CalendarEvent.updated_by == user_id)))
        await db.execute(delete(PublicHolidayOccurrence).where(PublicHolidayOccurrence.confirmed_by == user_id))
        # login_attempts is append-only by trigger, so it is emptied with the
        # trigger disabled for this statement only. Teardown, never something
        # the application does.
        await db.execute(
            text("ALTER TABLE login_attempts DISABLE TRIGGER login_attempts_append_only")
        )
        await db.execute(delete(LoginAttempt).where(LoginAttempt.user_id == user_id))
        await db.execute(
            text("ALTER TABLE login_attempts ENABLE TRIGGER login_attempts_append_only")
        )
        await db.execute(delete(User).where(User.id == user_id))
    await db.commit()


@pytest_asyncio.fixture
async def sign_in(client: AsyncClient):
    """Signs a user in and returns the Authorization header."""

    async def _sign_in(phone: str, password: str = TEST_PASSWORD) -> dict[str, str]:
        response = await client.post(
            "/api/v1/auth/login", json={"identifier": phone, "password": password}
        )
        assert response.status_code == 200, response.text
        return {"Authorization": f"Bearer {response.json()['accessToken']}"}

    return _sign_in


@pytest_asyncio.fixture
async def world(make_user):
    """A teaching world that removes itself afterwards.

    Depends on ``make_user`` so it is torn down FIRST: its rows reference the
    users that fixture creates, and the users cannot go while they do.
    """
    from tests.harness import World

    async with _factory() as session:
        built = World(session)
        yield built
        await built.cleanup()


_ = Base  # re-exported for tests that need the metadata
