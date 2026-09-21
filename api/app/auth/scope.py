"""The authorization contract — 02-api-surface.md §4.2.2.

``AccessScope`` is not advisory. Every repository function touching a
sensitive model takes one as a REQUIRED first argument and folds it into the
query. There is no overload without it, so an unscoped read of student,
guardian or financial data cannot be written by accident — somebody would have
to delete a parameter to do it.

The dependency chain builds this object once per request from the active role
assignment, and it is the only thing the data layer trusts.

THE FAILURE DIRECTION THAT MATTERS: an empty id list must yield NO rows, never
ALL rows. A parent with no linked children sees nothing; a teacher with no
assignments sees nothing. Every consumer below is written so that the empty
case is the closed case, because the open one fails silently and in the worst
possible direction.
"""

from __future__ import annotations

import uuid
from dataclasses import dataclass, field

from app.models.enums import AccessCondition, BaseRole, ScopeType


@dataclass(frozen=True, slots=True)
class AccessScope:
    user_id: uuid.UUID
    base_role: BaseRole

    #: The condition declared by the route being served.
    condition: AccessCondition

    #: The assignment's scope. ``scope_id`` is None only for INSTITUTION scope.
    scope_type: ScopeType
    scope_id: uuid.UUID | None = None

    #: Resolved from ``student_guardians WHERE status = 'ACTIVE'``.
    #: The hottest authorization lookup in the system; Redis caching per
    #: session, invalidated on writes to that table, is still to come (§28).
    linked_student_ids: tuple[uuid.UUID, ...] = field(default_factory=tuple)

    #: Resolved from ``course_offering_teachers WHERE unassigned_at IS NULL``.
    assigned_offering_ids: tuple[uuid.UUID, ...] = field(default_factory=tuple)

    #: Class groups where this user is the class teacher (form master).
    class_teacher_of_class_group_ids: tuple[uuid.UUID, ...] = field(default_factory=tuple)

    # ── Narrowing helpers ────────────────────────────────────────────────────

    def student_id_filter(self) -> tuple[uuid.UUID, ...] | None:
        """The students this scope may read, or None when it does not narrow.

        Returning an empty tuple and "no restriction" as DIFFERENT values is
        the point. ``None`` means the caller must apply its own filter; an
        empty tuple means the caller must return nothing. Collapsing the two
        into a falsy check is how an empty list becomes an unfiltered query.
        """
        if self.condition is AccessCondition.LINKED_CHILD:
            return self.linked_student_ids
        # SELF is mapped by the caller to the student row owned by user_id;
        # ASSIGNED and ANY_IN_SCOPE narrow by other means.
        return None

    @property
    def is_assignment_limited(self) -> bool:
        return self.condition is AccessCondition.ASSIGNED

    def can_reach_student(self, student_id: uuid.UUID) -> bool:
        """The cheap pre-check before a lookup.

        It never REPLACES the query filter. A check here plus an unscoped read
        is exactly the mistake the required-argument design exists to prevent —
        both are needed, and the second is the one that actually holds.
        """
        if self.condition is AccessCondition.LINKED_CHILD:
            return student_id in self.linked_student_ids
        # Resolved by the repository against the scope and assignment tables,
        # not decided here.
        return True

    def require(self, condition: AccessCondition, action: str) -> None:
        """Defence in depth for a repository function.

        The route already declared its condition and the dependency already
        matched it against the grant. This guards against a future edit that
        changes a decorator without changing the function it points at.
        """
        from app.common.problem import ProblemError

        if self.condition is not condition:
            raise ProblemError.permission_denied(action)
