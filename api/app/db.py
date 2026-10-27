"""The database session, and the one rule about how it is used.

EVERY REQUEST GETS ONE SESSION, opened by a dependency and closed when the
response is sent. Nothing in the application creates its own, because a second
session inside a request is a second transaction: it cannot see the first one's
uncommitted writes, and the two can deadlock against each other on the same row.

Ported from the Nest ``PrismaService``, which was a single shared client. The
difference is not cosmetic — SQLAlchemy sessions carry an identity map and a
transaction, so they are per-request where a Prisma client is per-process.
"""

from __future__ import annotations

import asyncio
import logging
import time
from collections.abc import AsyncIterator, Awaitable, Callable
from typing import Any

import asyncpg

from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)
from sqlalchemy.orm import DeclarativeBase

from app.config import get_settings


class Base(DeclarativeBase):
    """Declarative base for every model.

    The tables it describes already exist: they were created by the SQL
    migrations carried over from the Prisma project, triggers and all. These
    models map onto them rather than defining them, which is why nothing here
    ever runs ``create_all``.
    """


_engine: AsyncEngine | None = None
_sessionmaker: async_sessionmaker[AsyncSession] | None = None


def get_engine() -> AsyncEngine:
    global _engine
    if _engine is None:
        settings = get_settings()
        _engine = create_async_engine(
            settings.async_database_url,
            echo=False,
            # A database error carries the statement's VALUES into its message,
            # and from there into the log: phone numbers, password hashes.
            # Hidden, the log still shows which statement failed.
            hide_parameters=True,
            pool_pre_ping=True,
            # A modest pool: this is one API process in front of one Postgres,
            # and an oversized pool turns a slow query into an outage by
            # holding connections the database needs for everything else.
            pool_size=10,
            max_overflow=5,
        )
    return _engine


def get_sessionmaker() -> async_sessionmaker[AsyncSession]:
    global _sessionmaker
    if _sessionmaker is None:
        _sessionmaker = async_sessionmaker(
            bind=get_engine(),
            expire_on_commit=False,
            autoflush=False,
        )
    return _sessionmaker


def get_session_factory() -> async_sessionmaker[AsyncSession]:
    """FastAPI dependency: the factory itself, for work that outlives the
    request (a webhook processed after its 200 has gone back)."""
    return get_sessionmaker()


async def get_session() -> AsyncIterator[AsyncSession]:
    """FastAPI dependency: one session per request.

    Commits when the handler returns, rolls back if it raised. A handler that
    needs finer control opens a nested transaction rather than committing
    halfway — a half-committed request is the thing this shape exists to
    prevent.
    """
    factory = get_sessionmaker()
    async with factory() as session:
        try:
            yield session
            await session.commit()
        except Exception:
            await session.rollback()
            raise


logger = logging.getLogger("sms")

#: How long startup keeps trying before giving up. Long enough to ride out a
#: DNS hiccup or a hosted database still waking from a pause; short enough
#: that a database that is really down is reported within a minute.
STARTUP_BUDGET_SECONDS = 30.0
#: Per attempt. A first connection to the hosted pooler has been seen to take
#: ten seconds when healthy, so this is generous rather than tight.
ATTEMPT_TIMEOUT_SECONDS = 20.0


def _is_authentication_failure(error: BaseException) -> bool:
    """A wrong password or unknown role: no amount of waiting fixes it.

    SQLAlchemy wraps the asyncpg error, so the chain is walked rather than
    the outer type checked.
    """
    seen: BaseException | None = error
    while seen is not None:
        if isinstance(seen, asyncpg.InvalidAuthorizationSpecificationError):
            return True
        seen = seen.__cause__ or seen.__context__
    return False


async def wait_for_database(
    check: Callable[[], Awaitable[object]],
    *,
    budget: float = STARTUP_BUDGET_SECONDS,
    attempt_timeout: float = ATTEMPT_TIMEOUT_SECONDS,
    sleep: Callable[[float], Awaitable[object]] = asyncio.sleep,
    clock: Callable[[], float] = time.monotonic,
) -> int:
    """Runs ``check`` until it succeeds, and returns how many attempts it took.

    The application still REFUSES TO START on a database it cannot reach — it
    just no longer refuses on the first try. A one-second DNS failure used to
    stop the server for good, because nothing restarts it.

    Waits 1, 2, 4, 8, 8... seconds between attempts. Raises the last error
    once ``budget`` is spent, and at once for an authentication failure.
    """
    deadline = clock() + budget
    delay = 1.0
    attempt = 0
    while True:
        attempt += 1
        try:
            await asyncio.wait_for(check(), timeout=attempt_timeout)
            return attempt
        except Exception as error:  # noqa: BLE001 - re-raised below when out of budget
            if _is_authentication_failure(error):
                raise
            remaining = deadline - clock()
            if remaining <= 0:
                raise
            logger.warning(
                "Database not reachable yet (attempt %d: %s: %s); retrying in %.0fs",
                attempt,
                type(error).__name__,
                str(error)[:120] or "timed out",
                min(delay, remaining),
            )
            await sleep(min(delay, remaining))
            delay = min(delay * 2, 8.0)


async def dispose_engine() -> None:
    global _engine, _sessionmaker
    if _engine is not None:
        await _engine.dispose()
    _engine = None
    _sessionmaker = None


async def ping(session: AsyncSession) -> bool:
    from sqlalchemy import text

    result: Any = await session.execute(text("SELECT 1"))
    return result.scalar_one() == 1
