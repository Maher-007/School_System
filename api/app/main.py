"""The application.

Mounted under ``/api/v1`` to match the Node application exactly, and listening
on a DIFFERENT PORT so both can run at once during the changeover. A client
pointed at either sees the same paths and the same error envelope.
"""

from __future__ import annotations

import logging
import re
import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from sqlalchemy import text
from starlette.exceptions import HTTPException as StarletteHTTPException

from app.academic.guardians import router as guardians_router
from app.academic.router import router as academic_router
from app.attendance.router import router as attendance_router
from app.auth.router import router as auth_router
from app.calendar.router import router as calendar_router
from app.common import dev_accounts
from app.common.problem import FieldError, ProblemError
from app.config import get_settings
from app.db import dispose_engine, get_sessionmaker, wait_for_database
from app.me.router import router as me_router
from app.me.security import router as security_router
from app.finance.online_router import router as online_payments_router
from app.finance.router import router as finance_router
from app.reports.router import router as reports_router
from app.results.router import router as results_router
from app.timetable.router import router as timetable_router
from app.users.router import router as users_router
from app.users.staff import router as staff_router

logger = logging.getLogger("sms")

API_PREFIX = "/api/v1"
PROBLEM_MEDIA_TYPE = "application/problem+json"


@asynccontextmanager
async def lifespan(_: FastAPI) -> AsyncIterator[None]:
    settings = get_settings()
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s %(levelname)-7s %(name)s  %(message)s",
    )
    # A secret copied from .env.example is known to everyone who can read the
    # repository, and with the token secret they can sign in as anybody.
    insecure = settings.insecure_secrets()
    if insecure and settings.is_production:
        raise RuntimeError(
            f"Refusing to start: {', '.join(insecure)} still hold the published example "
            "values. Generate new ones (see .env.example) and set them in the environment."
        )
    if insecure:
        logger.warning(
            "%s still hold the published example values. Fine for a throwaway database; "
            "generate new ones before anyone else can reach this server.",
            ", ".join(insecure),
        )

    logger.info("Connecting to PostgreSQL (%s)", settings.database_name)

    factory = get_sessionmaker()

    async def check() -> None:
        async with factory() as session:
            await session.execute(text("SELECT 1"))

    attempts = await wait_for_database(check)
    logger.info(
        "Connected to PostgreSQL%s", "" if attempts == 1 else f" after {attempts} attempts"
    )

    if settings.is_production:
        async with factory() as session:
            working = await dev_accounts.still_working(session)
        if working:
            raise RuntimeError(
                "Refusing to start: development accounts with published passwords can still "
                f"sign in ({', '.join(working)}). Remove them or change their passwords."
            )
    logger.info("API listening on http://localhost:%d%s", settings.api_port, API_PREFIX)

    yield

    await dispose_engine()


_settings = get_settings()

app = FastAPI(
    title="School Management System API",
    version="0.1.0",
    lifespan=lifespan,
    # Off in production: the docs list every route and field, which is a
    # map handed to whoever asks.
    docs_url="/docs" if _settings.docs_enabled else None,
    redoc_url=None,
    openapi_url="/openapi.json" if _settings.docs_enabled else None,
)

#: Larger than any legitimate request: 500 marks are about 75 KB.
MAX_BODY_BYTES = 1024 * 1024

#: What a caller-supplied request id may look like. Anything else is replaced:
#: the id is copied into a response header, the error body and the log, so an
#: arbitrary value would let a caller write whatever they liked into all three.
_SAFE_REQUEST_ID = re.compile(r"[A-Za-z0-9._-]{1,64}")

#: Sent with every response. The API serves JSON only, so the policy forbids
#: everything: nothing it returns should ever be run, framed or sniffed as HTML.
_SECURITY_HEADERS = {
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "Cross-Origin-Resource-Policy": "same-site",
}
_API_ONLY_HEADERS = {
    # Personal data must not be kept by a shared computer's browser cache or
    # by a proxy in between.
    "Cache-Control": "no-store",
    "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
}

def _problem_response(
    request: Request, problem: ProblemError, *, status: int | None = None
) -> JSONResponse:
    """Every error leaves through here, so every error has the same shape.

    ``requestId`` is in the body as well as the header, matching the Node
    application, so a screen can show "reference: ..." without reading headers.
    """
    content = problem.to_dict(instance=request.url.path)
    if status is not None:
        content["status"] = status
    rid = getattr(request.state, "request_id", None)
    if rid:
        content["requestId"] = rid
    return JSONResponse(
        status_code=status or problem.status,
        content=content,
        media_type=PROBLEM_MEDIA_TYPE,
        headers=problem.headers or None,
    )


@app.middleware("http")
async def request_context(request: Request, call_next):  # type: ignore[no-untyped-def]
    """One id per request, echoed back and attached to any error.

    A support report ("it failed at 10:42") can then be traced to the exact
    request rather than to a minute's worth of them.

    Unhandled exceptions are caught HERE rather than by an
    ``exception_handler(Exception)``. Starlette runs that handler in its
    outermost layer, outside CORS, so a 500 went out with no
    Access-Control-Allow-Origin and a browser reported it as a CORS failure
    instead of an error. Caught inside the CORS layer, it gets the headers.
    """
    incoming = request.headers.get("x-request-id")
    rid = incoming if incoming and _SAFE_REQUEST_ID.fullmatch(incoming) else str(uuid.uuid4())
    request.state.request_id = rid
    try:
        response = await call_next(request)
    except Exception:  # noqa: BLE001 - logged in full, answered in general
        # The stack trace goes to the log with the request id; the caller gets
        # a sentence and that id, so the two can be joined up without the
        # response carrying a file path or a SQL fragment.
        logger.exception("Unhandled error on %s [request_id=%s]", request.url.path, rid)
        response = _problem_response(
            request, ProblemError("INTERNAL_ERROR", "Something went wrong. Please try again.")
        )
    response.headers["x-request-id"] = rid
    for name, value in _SECURITY_HEADERS.items():
        response.headers.setdefault(name, value)
    if request.url.path.startswith(API_PREFIX):
        for name, value in _API_ONLY_HEADERS.items():
            response.headers.setdefault(name, value)
    if _settings.is_production:
        # HTTPS only, from the first response on. Never sent over plain HTTP
        # in development, where it would pin localhost to HTTPS for a year.
        response.headers.setdefault(
            "Strict-Transport-Security", "max-age=31536000; includeSubDomains"
        )
    return response


class BodySizeLimit:
    """Refuses an oversized request before its body is read.

    Every list in a request is capped by validation, but validation runs on a
    body already in memory: a 2 GB upload would be read in full first. A body
    must therefore declare its length up front, which every browser's fetch
    does, and the length must be under the limit. The server then refuses to
    read past what was declared.
    """

    def __init__(self, app, max_bytes: int) -> None:  # type: ignore[no-untyped-def]
        self.app = app
        self.max_bytes = max_bytes

    async def __call__(self, scope, receive, send):  # type: ignore[no-untyped-def]
        if scope["type"] == "http":
            headers = {k.lower(): v for k, v in scope["headers"]}
            length = headers.get(b"content-length")
            problem = None
            if b"chunked" in headers.get(b"transfer-encoding", b"").lower():
                problem = ProblemError(
                    "LENGTH_REQUIRED", "Send the request with its length stated, not in chunks."
                )
            elif length is not None and (not length.isdigit() or int(length) > self.max_bytes):
                problem = ProblemError(
                    "PAYLOAD_TOO_LARGE",
                    f"That request is larger than the {self.max_bytes // 1024} KB allowed.",
                )
            if problem is not None:
                response = JSONResponse(
                    status_code=problem.status,
                    content=problem.to_dict(instance=scope.get("path", "")),
                    media_type=PROBLEM_MEDIA_TYPE,
                    headers={"Connection": "close", **_SECURITY_HEADERS},
                )
                await response(scope, receive, send)
                return
        await self.app(scope, receive, send)


# Between request_context and CORS: a refused upload still gets CORS headers,
# so the browser shows the 413 rather than a CORS failure.
app.add_middleware(BodySizeLimit, max_bytes=MAX_BODY_BYTES)

# Added LAST, so it wraps everything: Starlette runs the last-added middleware
# first. Every response, errors included, passes back through it.
app.add_middleware(
    CORSMiddleware,
    allow_origins=_settings.cors_origin_list,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
    # Without this, browser code cannot read the header at all.
    expose_headers=["x-request-id"],
)


@app.exception_handler(ProblemError)
async def problem_handler(request: Request, exc: ProblemError) -> JSONResponse:
    return _problem_response(request, exc)


@app.exception_handler(StarletteHTTPException)
async def http_exception_handler(request: Request, exc: StarletteHTTPException) -> JSONResponse:
    """The router's own 404 and 405, in the same envelope as everything else.

    Left alone they answer ``{"detail": "Not Found"}`` as application/json,
    a second error shape a client would have to handle.
    """
    if exc.status_code == 404:
        problem = ProblemError("NOT_FOUND", "There is nothing at this address.")
    elif exc.status_code == 405:
        problem = ProblemError("UNPROCESSABLE", "That method is not allowed at this address.")
    elif exc.status_code >= 500:
        problem = ProblemError("INTERNAL_ERROR", "Something went wrong. Please try again.")
    else:
        problem = ProblemError("UNPROCESSABLE", "That request could not be processed.")
    response = _problem_response(request, problem, status=exc.status_code)
    if exc.headers:
        response.headers.update(exc.headers)
    return response


@app.exception_handler(RequestValidationError)
async def validation_handler(request: Request, exc: RequestValidationError) -> JSONResponse:
    """Pydantic's failures, in the same envelope as everything else.

    A client should not have to parse two error shapes depending on whether
    the request was malformed or merely refused.
    """
    errors = [
        FieldError(
            field=".".join(str(p) for p in err.get("loc", ()) if p not in ("body", "query")),
            # Pydantic prefixes a validator's own sentence with "Value error, ".
            # The sentence is written for the reader; the prefix is not.
            message=str(err.get("msg", "That value is not valid.")).removeprefix("Value error, "),
        )
        for err in exc.errors()
    ]
    return _problem_response(request, ProblemError.validation(errors))


# ── Health ──────────────────────────────────────────────────────────────────


@app.get("/healthz", include_in_schema=False)
async def healthz() -> dict[str, str]:
    """Liveness: is the process up. Deliberately touches nothing else."""
    return {"status": "ok"}


@app.get("/readyz", include_in_schema=False)
async def readyz() -> JSONResponse:
    """Readiness: can it actually serve. A database it cannot reach is not ready."""
    factory = get_sessionmaker()
    try:
        async with factory() as session:
            await session.execute(text("SELECT 1"))
        database = "up"
    except Exception:  # noqa: BLE001 - reported, not raised
        logger.exception("Readiness check failed")
        database = "down"

    ok = database == "up"
    return JSONResponse(
        status_code=200 if ok else 503,
        content={"status": "ok" if ok else "error", "info": {"database": {"status": database}}},
    )


app.include_router(auth_router, prefix=API_PREFIX)
app.include_router(me_router, prefix=API_PREFIX)
app.include_router(security_router, prefix=API_PREFIX)
app.include_router(finance_router, prefix=API_PREFIX)
app.include_router(online_payments_router, prefix=API_PREFIX)
app.include_router(academic_router, prefix=API_PREFIX)
app.include_router(guardians_router, prefix=API_PREFIX)
app.include_router(attendance_router, prefix=API_PREFIX)
app.include_router(calendar_router, prefix=API_PREFIX)
app.include_router(results_router, prefix=API_PREFIX)
app.include_router(timetable_router, prefix=API_PREFIX)
app.include_router(reports_router, prefix=API_PREFIX)
app.include_router(users_router, prefix=API_PREFIX)
app.include_router(staff_router, prefix=API_PREFIX)
