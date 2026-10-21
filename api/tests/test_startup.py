"""Startup waits out a brief database outage, and no longer than that.

A fake clock and sleep stand in for real time, so these run instantly and
the waits they assert are exact.
"""

from __future__ import annotations

import asyncio
import socket

import asyncpg
import pytest

from app.db import wait_for_database

pytestmark = pytest.mark.asyncio


class FakeTime:
    def __init__(self) -> None:
        self.now = 0.0
        self.slept: list[float] = []

    def clock(self) -> float:
        return self.now

    async def sleep(self, seconds: float) -> None:
        self.slept.append(seconds)
        self.now += seconds


def failing(times: int, error: Exception):
    calls = {"n": 0}

    async def check() -> None:
        calls["n"] += 1
        if calls["n"] <= times:
            raise error

    return check, calls


async def test_connects_first_time_without_waiting():
    fake = FakeTime()
    check, calls = failing(0, OSError())

    attempts = await wait_for_database(check, sleep=fake.sleep, clock=fake.clock)

    assert attempts == 1
    assert fake.slept == []


async def test_rides_out_a_dns_hiccup_with_growing_waits():
    # What actually happened: one getaddrinfo failure at the moment of start.
    fake = FakeTime()
    check, calls = failing(3, socket.gaierror(11001, "getaddrinfo failed"))

    attempts = await wait_for_database(check, sleep=fake.sleep, clock=fake.clock)

    assert attempts == 4
    assert fake.slept == [1.0, 2.0, 4.0]


async def test_gives_up_once_the_budget_is_spent_and_says_why():
    fake = FakeTime()
    check, calls = failing(1000, OSError("network unreachable"))

    with pytest.raises(OSError, match="network unreachable"):
        await wait_for_database(check, budget=30, sleep=fake.sleep, clock=fake.clock)

    # 1 + 2 + 4 + 8 + 8 = 23, then the last wait is cut to what is left.
    assert fake.slept == [1.0, 2.0, 4.0, 8.0, 8.0, 7.0]
    assert sum(fake.slept) == 30


async def test_a_wrong_password_fails_at_once():
    # Waiting cannot fix it, and 30 seconds of retries would only hide it.
    # Wrapped, as SQLAlchemy wraps the asyncpg error it came from.
    fake = FakeTime()
    try:
        raise asyncpg.InvalidPasswordError("password authentication failed")
    except asyncpg.InvalidPasswordError as cause:
        wrapped = RuntimeError("connection failed")
        wrapped.__cause__ = cause
    check, calls = failing(1000, wrapped)

    with pytest.raises(RuntimeError):
        await wait_for_database(check, sleep=fake.sleep, clock=fake.clock)

    assert calls["n"] == 1
    assert fake.slept == []


async def test_an_attempt_that_hangs_is_cut_off_and_retried():
    fake = FakeTime()
    calls = {"n": 0}

    async def check() -> None:
        calls["n"] += 1
        if calls["n"] == 1:
            await asyncio.sleep(10)  # never answers

    attempts = await wait_for_database(
        check, attempt_timeout=0.05, sleep=fake.sleep, clock=fake.clock
    )

    assert attempts == 2
    assert fake.slept == [1.0]
