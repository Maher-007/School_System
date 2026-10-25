"""Rate limits for the endpoints that check a password.

WHY THESE AND NOT EVERYTHING. A password check is deliberately slow and is
what an attacker wants to run as often as possible: per-account lockout stops
guessing ONE account, but not one guess against each of ten thousand accounts
(password spraying), and not a flood of sign-ins used to burn the server's CPU.
A limit per client address covers both.

IN MEMORY, PER PROCESS. Correct for the single server this runs as today. A
deployment with several API processes needs the counts in a shared store
(Redis) or each process grants the full allowance on its own.

The NestJS application had this through its Throttler; the FastAPI port did
not, which is how it came up in the security review.
"""

from __future__ import annotations

import math
import time
from collections import OrderedDict, deque
from collections.abc import Callable

from fastapi import Request

from app.common.problem import ProblemError
from app.config import get_settings


class SlidingWindowLimiter:
    """At most ``limit`` hits per ``window`` seconds for each key.

    ``max_keys`` bounds the memory used: past it the least recently seen keys
    are forgotten, so a flood of distinct addresses cannot grow the table
    without limit. Forgetting a key only ever errs towards allowing a request.
    """

    def __init__(
        self,
        *,
        limit: int,
        window: float,
        max_keys: int = 50_000,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self.limit = limit
        self.window = window
        self.max_keys = max_keys
        self._clock = clock
        self._hits: OrderedDict[str, deque[float]] = OrderedDict()

    def hit(self, key: str) -> float | None:
        """Records a hit. Returns seconds to wait if over the limit, else None.

        A refused hit is not recorded, so waiting out ``Retry-After`` works:
        an attacker who keeps hammering does not extend their own ban, but
        also gains nothing, because every refused request is refused.
        """
        now = self._clock()
        hits = self._hits.get(key)
        if hits is None:
            hits = deque()
            self._hits[key] = hits
        else:
            self._hits.move_to_end(key)
        while hits and hits[0] <= now - self.window:
            hits.popleft()

        if len(hits) >= self.limit:
            return max(hits[0] + self.window - now, 0.0)

        hits.append(now)
        while len(self._hits) > self.max_keys:
            self._hits.popitem(last=False)
        return None

    def reset(self) -> None:
        self._hits.clear()


def client_address(request: Request) -> str:
    """The caller's address as the server sees it.

    ``X-Forwarded-For`` is NOT read here: uvicorn applies it only from proxies
    it is told to trust, and reading it directly would let any caller choose
    their own rate-limit key.
    """
    return request.client.host if request.client else "unknown"


#: Ten sign-in attempts a minute from one address is generous for a person,
#: and at most ten password guesses a minute across every account for a bot.
LOGIN = SlidingWindowLimiter(limit=10, window=60)
#: A page load refreshes once; a tab left open refreshes every ten minutes.
REFRESH = SlidingWindowLimiter(limit=30, window=60)
#: Step-up is a password check too, made by someone already signed in.
STEP_UP = SlidingWindowLimiter(limit=5, window=60)
#: The sign-in code. Wrong codes also count toward the account's lockout;
#: this caps how fast anyone can try, across every account.
MFA = SlidingWindowLimiter(limit=10, window=60)


def _enforce(limiter: SlidingWindowLimiter, key: str) -> None:
    if not get_settings().rate_limit_enabled:
        return
    wait = limiter.hit(key)
    if wait is not None:
        seconds = max(1, math.ceil(wait))
        raise ProblemError(
            "RATE_LIMITED",
            f"Too many attempts. Please wait {seconds} seconds and try again.",
            headers={"Retry-After": str(seconds)},
        )


async def limit_login(request: Request) -> None:
    _enforce(LOGIN, client_address(request))


async def limit_refresh(request: Request) -> None:
    _enforce(REFRESH, client_address(request))


async def limit_step_up(request: Request) -> None:
    _enforce(STEP_UP, client_address(request))


async def limit_mfa(request: Request) -> None:
    _enforce(MFA, client_address(request))
