/**
 * The authorization contract — 02-api-surface.md §4.2.2.
 *
 * `AccessScope` is not advisory. Every repository method touching a sensitive
 * model takes one as a REQUIRED first argument and folds it into the WHERE
 * clause. There is no overload without it, so an unscoped query on student,
 * guardian or financial data cannot be written by accident — a developer would
 * have to delete a rule to do it.
 *
 * The guard chain builds this object once per request (§4.2.1) from the active
 * role assignment, and it is the only thing the data layer trusts.
 */

import type { AccessCondition, BaseRole, ScopeType } from '@prisma/client';

export interface AccessScope {
  userId: string;
  baseRole: BaseRole;

  /** The condition declared by the route being served. */
  condition: AccessCondition;

  /** The assignment's scope. `scopeId` is null only for INSTITUTION scope. */
  scopeType: ScopeType;
  scopeId: string | null;

  /**
   * Resolved from `student_guardians WHERE status = 'ACTIVE'`.
   * The hottest authorization lookup in the system, cached in Redis per session
   * and invalidated on any write to that table (schema §28).
   */
  linkedStudentIds: readonly string[];

  /** Resolved from `course_offering_teachers WHERE unassigned_at IS NULL`. */
  assignedOfferingIds: readonly string[];

  /** Class groups where this user is the class teacher (form master/mistress). */
  classTeacherOfClassGroupIds: readonly string[];
}

/**
 * Narrow a scope to the students it may read.
 *
 * Returns `null` when the condition does not restrict by student, meaning the
 * caller must apply its own scope filter instead. Returning an empty array and
 * "no restriction" as different values matters: an empty array must produce
 * *no rows*, never *all rows*.
 */
export function studentIdFilter(scope: AccessScope): readonly string[] | null {
  switch (scope.condition) {
    case 'LINKED_CHILD':
      return scope.linkedStudentIds;
    case 'SELF':
      // The caller maps this to the student row owned by scope.userId.
      return null;
    case 'ASSIGNED':
    case 'ANY_IN_SCOPE':
      return null;
  }
}

/** True when the scope is limited to records the user is personally assigned to. */
export function isAssignmentLimited(scope: AccessScope): boolean {
  return scope.condition === 'ASSIGNED';
}

/**
 * Whether this scope may read the given student at all.
 *
 * Used for the cheap pre-check before a lookup. It never replaces the WHERE
 * clause: a check here plus an unscoped query is exactly the mistake the
 * required-argument design exists to prevent.
 */
export function canReachStudent(scope: AccessScope, studentId: string): boolean {
  switch (scope.condition) {
    case 'LINKED_CHILD':
      return scope.linkedStudentIds.includes(studentId);
    case 'ANY_IN_SCOPE':
    case 'ASSIGNED':
    case 'SELF':
      // Resolved by the repository against scope/assignment tables, not here.
      return true;
  }
}
