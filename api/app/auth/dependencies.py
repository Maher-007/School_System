"""The guard chain, as FastAPI dependencies — 02-api-surface.md §4.2.1.

In NestJS this was three guards running in order. Here it is three
dependencies that depend on each other, which does the same thing and reads
more directly: a route asks for what it needs, and what it needs pulls in
whatever that needs.

    require_permission("reports.read", LINKED_CHILD)
        └── current_identity        who is calling, and is the session live
                └── get_session     the database

FAILS CLOSED. A route that asks for none of these gets no scope at all, and
every repository function requires one — so the failure mode of forgetting is
a missing argument, not an unguarded endpoint.

THE RULE WORTH KNOWING: the route declares the access condition it was written
for, and the matrix decides which condition the role actually holds. When they
disagree the request is REFUSED rather than coerced. A route written for
LINKED_CHILD served under an ANY_IN_SCOPE grant is the dangerous direction,
and it was a real finding: a TEACHER holding students.read under ASSIGNED
reached a LINKED_CHILD route, where only the repository's own defensive check
stopped it.
"""

from __future__ import annotations

import datetime as dt
import uuid
from dataclasses import dataclass
from typing import Annotated, Callable

from fastapi import Depends
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth import mfa
from app.auth.permissions import PERMISSIONS_BY_CODE, PermissionCode
from app.auth.scope import AccessScope
from app.auth.tokens import read_access_token
from app.common.problem import ProblemError
from app.db import get_session
from app.models.enums import AccessCondition, BaseRole, ScopeType
from app.models.identity import AuthSession, Permission, Role, RolePermission, User, UserRoleAssignment
from app.models.people import StudentGuardian

#: ``scope="function"`` makes the request's COMMIT happen BEFORE the response
#: is sent. FastAPI's default ("request") finishes a yield dependency after
#: the response has gone out, which was measured here: the client had its
#: answer 0.5 s before the commit ran. Two things broke on that. A browser's
#: next request could read the state from before the write (a confirmed
#: step-up still read as unconfirmed), and a commit that failed did so
#: after the client had been told "done".
SessionDep = Annotated[AsyncSession, Depends(get_session, scope="function")]

#: How recently a step-up challenge must have been passed (§4.1.4).
#: Long enough to approve a batch without re-challenging on each, short enough
#: that an unattended desk is not an open door. Shared with the endpoint that
#: grants it — two copies would drift, and a dependency more generous than the
#: endpoint advertises is a privilege outliving what the user was told.
STEP_UP_WINDOW = dt.timedelta(minutes=10)


@dataclass(frozen=True, slots=True)
class Identity:
    """Who is calling, established before any permission is considered."""

    user: User
    session: AuthSession
    assignment: UserRoleAssignment
    role: Role

    @property
    def user_id(self) -> uuid.UUID:
        return self.user.id

    @property
    def session_id(self) -> uuid.UUID:
        return self.session.id

    @property
    def base_role(self) -> BaseRole:
        return self.role.base_role


#: Declared so the scheme appears in the OpenAPI document.
#:
#: Reading the header by hand worked, but left ``securitySchemes`` empty —
#: so /docs rendered every endpoint WITHOUT an Authorize button and there was
#: nowhere to paste a token. The interactive docs are the main reason to
#: prefer FastAPI here, and half of them were unusable.
#:
#: ``auto_error=False`` keeps our own problem+json response: FastAPI's default
#: is a bare 403 that does not match the error envelope every other failure
#: uses.
bearer_scheme = HTTPBearer(auto_error=False, description="Paste the accessToken from /auth/login")


def _token_from(credentials: HTTPAuthorizationCredentials | None) -> str:
    if credentials is None or credentials.scheme.lower() != "bearer" or not credentials.credentials:
        raise ProblemError("NOT_AUTHENTICATED", "Please sign in to continue.")
    return credentials.credentials


async def current_identity(
    session: SessionDep,
    credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(bearer_scheme)] = None,
) -> Identity:
    """Verifies the token, then verifies it is still TRUE.

    A valid signature only proves the token was issued by us and has not
    expired. Whether the session was revoked a minute ago, whether the account
    was suspended, whether the role was taken away — those are database
    questions, and they are asked on every request rather than trusted from
    the token's claims. That is what makes revocation immediate instead of
    "immediate once the token expires".
    """
    claims = read_access_token(_token_from(credentials))
    now = dt.datetime.now(dt.UTC)

    auth_session = await session.scalar(
        select(AuthSession).where(AuthSession.id == claims.session_id)
    )
    # The session must belong to the user the token names. The signature
    # already vouches for that pairing, so this only matters if the signing
    # secret is ever exposed — and then it is what stops a forged token from
    # riding somebody else's live session.
    if (
        auth_session is None
        or auth_session.revoked_at is not None
        or auth_session.user_id != claims.user_id
    ):
        raise ProblemError("NOT_AUTHENTICATED", "Your session has ended. Please sign in again.")
    if auth_session.expires_at <= now:
        raise ProblemError("NOT_AUTHENTICATED", "Your session has expired. Please sign in again.")

    user = await session.scalar(
        select(User).where(User.id == claims.user_id, User.deleted_at.is_(None))
    )
    if user is None:
        raise ProblemError("NOT_AUTHENTICATED", "Please sign in to continue.")

    # One bump of token_version invalidates every outstanding token for this
    # account at once — used on password change and on forced sign-out.
    if user.token_version != claims.token_version:
        raise ProblemError("NOT_AUTHENTICATED", "Your session has ended. Please sign in again.")

    if user.status is not None and str(user.status) in {"SUSPENDED", "DEACTIVATED"}:
        raise ProblemError(
            "PERMISSION_DENIED", "This account is not active. Please contact an administrator."
        )

    assignment = await _resolve_assignment(session, user.id, claims.role_assignment_id)

    # Touch-on-read, so an idle session can be distinguished from an abandoned
    # one without a separate heartbeat.
    auth_session.last_seen_at = now

    return Identity(user=user, session=auth_session, assignment=assignment, role=assignment.role)


async def _resolve_assignment(
    session: AsyncSession, user_id: uuid.UUID, preferred: uuid.UUID | None
) -> UserRoleAssignment:
    now = dt.datetime.now(dt.UTC)
    stmt = (
        select(UserRoleAssignment)
        .where(
            UserRoleAssignment.user_id == user_id,
            UserRoleAssignment.revoked_at.is_(None),
        )
        .order_by(UserRoleAssignment.created_at.asc())
    )
    assignments = list((await session.scalars(stmt)).all())
    # A role switched off (``roles.is_active = false``) grants nothing, even
    # to assignments made while it was on.
    live = [
        a
        for a in assignments
        if (a.expires_at is None or a.expires_at > now) and a.role.is_active
    ]

    if not live:
        # Authenticated but holding nothing. Distinct from "not signed in",
        # and the message says so rather than sending them back to the form.
        raise ProblemError(
            "PERMISSION_DENIED",
            "Your account has no active role. Please contact an administrator.",
        )

    if preferred is not None:
        for assignment in live:
            if assignment.id == preferred:
                return assignment
        # The token names an assignment that has since been revoked. Falling
        # back silently would quietly re-grant a role somebody removed.
        raise ProblemError(
            "NOT_AUTHENTICATED", "Your access has changed. Please sign in again."
        )

    return live[0]


IdentityDep = Annotated[Identity, Depends(current_identity)]


async def _resolve_linked_students(
    session: AsyncSession, user_id: uuid.UUID
) -> tuple[uuid.UUID, ...]:
    """ACTIVE guardian links only, read fresh on every request.

    Revoking a link therefore takes effect on the parent's NEXT call, not when
    their token expires.
    """
    rows = await session.scalars(
        select(StudentGuardian.student_id).where(
            StudentGuardian.guardian_user_id == user_id,
            StudentGuardian.status == "ACTIVE",
        )
    )
    return tuple(rows.all())


async def _resolve_assigned_offerings(
    session: AsyncSession, user_id: uuid.UUID
) -> tuple[uuid.UUID, ...]:
    """Live teaching assignments only — ``unassigned_at IS NULL``.

    Ending an assignment therefore stops the teacher on their next request,
    with the same token they already hold.
    """
    from app.models.academic import CourseOfferingTeacher

    rows = await session.scalars(
        select(CourseOfferingTeacher.course_offering_id).where(
            CourseOfferingTeacher.teacher_user_id == user_id,
            CourseOfferingTeacher.unassigned_at.is_(None),
        )
    )
    return tuple(rows.all())


async def _resolve_class_teacher_groups(
    session: AsyncSession, user_id: uuid.UUID
) -> tuple[uuid.UUID, ...]:
    from app.models.academic import ClassGroup

    rows = await session.scalars(
        select(ClassGroup.id).where(ClassGroup.class_teacher_user_id == user_id)
    )
    return tuple(rows.all())


async def build_scope(
    session: AsyncSession, identity: Identity, condition: AccessCondition
) -> AccessScope:
    """Resolves only what the condition actually needs.

    A parent request pays one indexed lookup; an administrator pays nothing.
    Resolving all three every time would put two useless queries on every
    request in the system.
    """
    linked: tuple[uuid.UUID, ...] = ()
    offerings: tuple[uuid.UUID, ...] = ()
    class_groups: tuple[uuid.UUID, ...] = ()

    if condition is AccessCondition.LINKED_CHILD:
        linked = await _resolve_linked_students(session, identity.user_id)
    elif condition is AccessCondition.ASSIGNED:
        offerings = await _resolve_assigned_offerings(session, identity.user_id)
        class_groups = await _resolve_class_teacher_groups(session, identity.user_id)

    return AccessScope(
        user_id=identity.user_id,
        base_role=identity.base_role,
        condition=condition,
        scope_type=identity.assignment.scope_type,
        scope_id=identity.assignment.scope_id,
        linked_student_ids=linked,
        assigned_offering_ids=offerings,
        class_teacher_of_class_group_ids=class_groups,
    )


def has_fresh_step_up(auth_session: AuthSession) -> bool:
    verified = auth_session.step_up_verified_at
    if verified is None:
        return False
    return dt.datetime.now(dt.UTC) - verified <= STEP_UP_WINDOW


def require_permission(
    code: PermissionCode, condition: AccessCondition, *, narrows_scope: bool = False
) -> Callable[..., object]:
    """The dependency a guarded route declares.

    Returns a dependency that checks the matrix, enforces the two-factor
    policies, and hands back the ``AccessScope`` the repository needs. The
    route names the permission and the condition it was written for; both are
    checked, and a mismatch is refused.

    ``narrows_scope``: an ADMIN role may be scoped to one level, faculty or
    department. ANY_IN_SCOPE then means "anything in THAT part", and only a
    route whose service actually filters by the scope may serve it. Routes
    say so with ``narrows_scope=True``; every other ANY_IN_SCOPE route serves
    institution-wide administrators only. Found in review: most routes ignored
    the scope, so a level-scoped administrator would have had the whole
    school. Refusing by default means a new route cannot repeat that.
    """
    if code not in PERMISSIONS_BY_CODE:
        # Raised at import time, so a bad code cannot reach production as a
        # route that simply denies everybody.
        raise KeyError(f"{code!r} is not in the permission catalogue")

    async def dependency(session: SessionDep, identity: IdentityDep) -> AccessScope:
        grant = await session.scalar(
            select(RolePermission)
            .join(Permission, RolePermission.permission_id == Permission.id)
            .where(
                RolePermission.role_id == identity.assignment.role_id,
                Permission.code == code,
            )
        )

        if grant is None:
            # The audit row with outcome DENIED is written here once §23
            # lands: a 403 is a security event, not merely a response, and it
            # feeds the privilege-escalation alert.
            raise ProblemError.permission_denied("perform this action")

        if grant.access_condition is not condition:
            raise ProblemError.permission_denied("use this endpoint in your current role")

        if (
            condition is AccessCondition.ANY_IN_SCOPE
            and identity.assignment.scope_type is not ScopeType.INSTITUTION
            and not narrows_scope
        ):
            raise ProblemError(
                "PERMISSION_DENIED",
                "This is available to institution-wide administrators only for now. Your role "
                "covers part of the institution.",
            )

        # A role that needs two-factor works without it only until its grace
        # period ends. After that, Security settings (under /me, which asks no
        # permission) is the one place left to go, which is where it is set up.
        if mfa.enrolment_overdue(identity.user, identity.role):
            raise ProblemError(
                "MFA_ENROLMENT_REQUIRED",
                "Your role needs two-factor sign-in. Set it up in Security settings to carry on.",
            )

        # Financial permissions require an enrolled second factor whatever the
        # role's own policy says (brief §17A).
        if grant.permission.is_financial and not identity.user.mfa_enabled:
            raise ProblemError(
                "MFA_ENROLMENT_REQUIRED",
                "Set up two-factor authentication before using financial features. "
                "You can do this in Security settings.",
            )

        if grant.permission.requires_step_up and not has_fresh_step_up(identity.session):
            raise ProblemError.step_up_required()

        return await build_scope(session, identity, condition)

    return dependency


async def authenticated_only(session: SessionDep, identity: IdentityDep) -> AccessScope:
    """Authenticated, but permission-free — ``GET /me``.

    The scope is still SELF, so a handler that reaches for data is confined to
    the caller's own records rather than running unscoped.
    """
    return await build_scope(session, identity, AccessCondition.SELF)


ScopeDep = Annotated[AccessScope, Depends(authenticated_only)]
