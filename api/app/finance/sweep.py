"""The online payments sweep, for a scheduler: ``python -m app.finance.sweep``.

Run it every few minutes (cron, or Windows Task Scheduler). It does what a
lost webhook would have done: asks the gateway about checkouts past their
time, processes deliveries that failed the first time, and asks about
refunds the gateway is still handling. Safe to run as often as wanted, and
alongside the API: every step takes the row's lock and checks again.

Prints counts only. Exits 1 if the gateway is not set up.
"""

from __future__ import annotations

import asyncio
import sys

from app.common.problem import ProblemError
from app.db import dispose_engine, get_sessionmaker
from app.finance import online
from app.finance.gateway import get_gateway


async def main() -> int:
    try:
        get_gateway()
    except ProblemError as error:
        print(error.detail)
        return 1
    try:
        async with get_sessionmaker()() as session:
            result = await online.sweep(session, get_gateway)
            await session.commit()
        print(
            f"checked {result.checked}, settled {result.settled}, abandoned {result.abandoned}, "
            f"webhooks {result.webhooks}, refunds {result.refunds}"
        )
        return 0
    finally:
        await dispose_engine()


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
