"""The application's error type — 02-api-surface.md §3.3.

Raising a ``ProblemError`` is the only sanctioned way to fail a request. It
forces the two things the API contract requires at the throw site: a
machine-readable ``code``, and a ``detail`` written for the person who will
read it on screen.

Ported from the NestJS ``ProblemException``. The wire format is unchanged —
RFC 9457 ``application/problem+json`` — so a client cannot tell which runtime
answered it, which is what lets the two run side by side during the changeover.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Literal

ProblemCode = Literal[
    "VALIDATION_FAILED",
    "NOT_AUTHENTICATED",
    "BAD_CREDENTIALS",
    "ACCOUNT_LOCKED",
    "PERMISSION_DENIED",
    "STEP_UP_REQUIRED",
    "MFA_ENROLMENT_REQUIRED",
    "NOT_FOUND",
    "STATE_INVALID",
    "VERSION_CONFLICT",
    "UNPROCESSABLE",
    "RATE_LIMITED",
    "PAYLOAD_TOO_LARGE",
    "LENGTH_REQUIRED",
    "REFRESH_IN_PROGRESS",
    "IDEMPOTENCY_KEY_REUSED",
    "GATEWAY_UNAVAILABLE",
    "SCHEDULING_CONFLICT",
    "WRONG_PORTAL",
    "INTERNAL_ERROR",
]

PROBLEM_STATUS: dict[str, int] = {
    "VALIDATION_FAILED": 400,
    "NOT_AUTHENTICATED": 401,
    "BAD_CREDENTIALS": 401,
    "ACCOUNT_LOCKED": 423,
    "PERMISSION_DENIED": 403,
    "STEP_UP_REQUIRED": 403,
    "MFA_ENROLMENT_REQUIRED": 403,
    "NOT_FOUND": 404,
    "STATE_INVALID": 409,
    "VERSION_CONFLICT": 409,
    "UNPROCESSABLE": 422,
    "RATE_LIMITED": 429,
    "PAYLOAD_TOO_LARGE": 413,
    "LENGTH_REQUIRED": 411,
    "REFRESH_IN_PROGRESS": 409,
    "IDEMPOTENCY_KEY_REUSED": 422,
    "GATEWAY_UNAVAILABLE": 503,
    "SCHEDULING_CONFLICT": 409,
    "WRONG_PORTAL": 403,
    "INTERNAL_ERROR": 500,
}

PROBLEM_TITLE: dict[str, str] = {
    "VALIDATION_FAILED": "Some details need fixing",
    "NOT_AUTHENTICATED": "Please sign in",
    "BAD_CREDENTIALS": "Sign-in failed",
    "ACCOUNT_LOCKED": "Account temporarily locked",
    "PERMISSION_DENIED": "You do not have access",
    "STEP_UP_REQUIRED": "Confirm it is you",
    "MFA_ENROLMENT_REQUIRED": "Two-factor authentication required",
    "NOT_FOUND": "Not found",
    "STATE_INVALID": "That cannot be done right now",
    "VERSION_CONFLICT": "Someone else changed this first",
    "UNPROCESSABLE": "That cannot be processed",
    "RATE_LIMITED": "Too many requests",
    "PAYLOAD_TOO_LARGE": "That request is too large",
    "LENGTH_REQUIRED": "That request must say how large it is",
    "REFRESH_IN_PROGRESS": "Already refreshed",
    "IDEMPOTENCY_KEY_REUSED": "That request was already made differently",
    "GATEWAY_UNAVAILABLE": "The payment service did not answer",
    "SCHEDULING_CONFLICT": "That clashes with the timetable",
    "WRONG_PORTAL": "This account signs in somewhere else",
    "INTERNAL_ERROR": "Something went wrong",
}

PROBLEM_BASE_URI = "https://api.school.edu.gh/problems"

_SLUGS = {code: code.lower().replace("_", "-") for code in PROBLEM_STATUS}


@dataclass(slots=True)
class FieldError:
    """A single field-level failure, so a form can highlight the input."""

    field: str
    message: str


class ProblemError(Exception):
    """An error that serialises to RFC 9457 ``application/problem+json``.

    Args:
        code: the stable code the client branches on.
        detail: a sentence safe to show the user verbatim. It must never
            contain a stack frame, a SQL constraint name, an internal id, or
            another person's data.
        errors: field-level failures for a form to highlight.
        extensions: further members of the problem, such as the list of
            clashes a timetable write is refused for (API §4.4).
    """

    def __init__(
        self,
        code: ProblemCode,
        detail: str,
        *,
        errors: list[FieldError] | None = None,
        headers: dict[str, str] | None = None,
        extensions: dict[str, Any] | None = None,
    ) -> None:
        super().__init__(detail)
        self.code = code
        self.detail = detail
        self.errors = errors or []
        self.extensions = extensions or {}
        #: Sent with the response — ``Retry-After`` on a 429, for instance.
        self.headers = headers or {}

    @property
    def status(self) -> int:
        return PROBLEM_STATUS[self.code]

    @property
    def title(self) -> str:
        return PROBLEM_TITLE[self.code]

    def to_dict(self, instance: str) -> dict[str, Any]:
        body: dict[str, Any] = {
            "type": f"{PROBLEM_BASE_URI}/{_SLUGS[self.code]}",
            "title": self.title,
            "status": self.status,
            "detail": self.detail,
            "code": self.code,
            "instance": instance,
        }
        if self.errors:
            body["errors"] = [{"field": e.field, "message": e.message} for e in self.errors]
        return {**self.extensions, **body}

    # ── Shorthands for the cases used most often ─────────────────────────────

    @staticmethod
    def not_found(what: str = "That record") -> "ProblemError":
        """A row that is absent, or that the caller is not entitled to see.

        Deliberately the same response either way: a 403 would confirm the row
        exists, which over enough requests enumerates real admission numbers
        (API §4.2.3).
        """
        return ProblemError("NOT_FOUND", f"{what} could not be found.")

    @staticmethod
    def permission_denied(action: str = "perform this action") -> "ProblemError":
        return ProblemError("PERMISSION_DENIED", f"You do not have permission to {action}.")

    @staticmethod
    def step_up_required() -> "ProblemError":
        return ProblemError(
            "STEP_UP_REQUIRED",
            "Please confirm it is you to continue with this action.",
        )

    @staticmethod
    def version_conflict(what: str = "This record") -> "ProblemError":
        return ProblemError(
            "VERSION_CONFLICT",
            f"{what} was changed by someone else while you were working. "
            "Reload it and try again.",
        )

    @staticmethod
    def validation(errors: list[FieldError]) -> "ProblemError":
        return ProblemError(
            "VALIDATION_FAILED",
            "Some of the details provided need fixing.",
            errors=errors,
        )
