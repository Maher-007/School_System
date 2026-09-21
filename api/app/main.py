"""The application.

Mounted under ``/api/v1`` to match the Node application exactly, and listening
on a DIFFERENT PORT so both can run at once during the changeover. A client
pointed at either sees the same paths and the same error envelope.
"""

from __future__ import annotations

import logging
import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from sqlalchemy import text

from app.academic.router import router as academic_router
from app.auth.router import router as auth_router
from app.common.problem import FieldError, ProblemError
from app.config import get_settings
from app.db import dispose_engine, get_sessionmaker
from app.me.router import router as me_router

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
    logger.info("Connecting to PostgreSQL (%s)", settings.database_name)

    factory = get_sessionmaker()
    async with factory() as session:
        await session.execute(text("SELECT 1"))
    logger.info("Connected to PostgreSQL")
    logger.info("API listening on http://localhost:%d%s", settings.api_port, API_PREFIX)

    yield

    await dispose_engine()


app = FastAPI(
    title="School Management System API",
    version="0.1.0",
    lifespan=lifespan,
    docs_url="/docs",
    redoc_url=None,
    openapi_url="/openapi.json",
)

_settings = get_settings()
app.add_middleware(
    CORSMiddleware,
    allow_origins=_settings.cors_origin_list,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.middleware("http")
async def request_id(request: Request, call_next):  # type: ignore[no-untyped-def]
    """One id per request, echoed back and attached to any error.

    A support report ("it failed at 10:42") can then be traced to the exact
    request rather than to a minute's worth of them.
    """
    incoming = request.headers.get("x-request-id")
    rid = incoming if incoming else str(uuid.uuid4())
    request.state.request_id = rid
    response = await call_next(request)
    response.headers["x-request-id"] = rid
    return response


@app.exception_handler(ProblemError)
async def problem_handler(request: Request, exc: ProblemError) -> JSONResponse:
    return JSONResponse(
        status_code=exc.status,
        content=exc.to_dict(instance=request.url.path),
        media_type=PROBLEM_MEDIA_TYPE,
    )


@app.exception_handler(RequestValidationError)
async def validation_handler(request: Request, exc: RequestValidationError) -> JSONResponse:
    """Pydantic's failures, in the same envelope as everything else.

    A client should not have to parse two error shapes depending on whether
    the request was malformed or merely refused.
    """
    errors = [
        FieldError(
            field=".".join(str(p) for p in err.get("loc", ()) if p not in ("body", "query")),
            message=err.get("msg", "That value is not valid."),
        )
        for err in exc.errors()
    ]
    problem = ProblemError.validation(errors)
    return JSONResponse(
        status_code=problem.status,
        content=problem.to_dict(instance=request.url.path),
        media_type=PROBLEM_MEDIA_TYPE,
    )


@app.exception_handler(Exception)
async def unhandled_handler(request: Request, exc: Exception) -> JSONResponse:
    """Nothing internal reaches the client.

    The stack trace goes to the log with the request id; the caller gets a
    sentence and that id, so the two can be joined up without the response
    carrying a file path or a SQL fragment.
    """
    rid = getattr(request.state, "request_id", "unknown")
    logger.exception("Unhandled error on %s [request_id=%s]", request.url.path, rid)
    problem = ProblemError("INTERNAL_ERROR", "Something went wrong. Please try again.")
    return JSONResponse(
        status_code=problem.status,
        content=problem.to_dict(instance=request.url.path),
        media_type=PROBLEM_MEDIA_TYPE,
    )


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
app.include_router(academic_router, prefix=API_PREFIX)
