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

from collections.abc import AsyncIterator
from typing import Any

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
