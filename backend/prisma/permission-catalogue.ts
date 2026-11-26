/**
 * The permission catalogue — schema Appendix B — as the seed writes it.
 *
 * The API that checks these is the FastAPI one, whose own copy is
 * api/app/auth/permissions.py. The two must agree, entry for entry, and
 * api/tests/test_seed_catalogue.py fails the moment they do not. The MATRIX —
 * which role holds which permission under which access condition — is data
 * in `role_permissions`, editable by a superadmin without a deployment
 * (schema §5).
 *
 * The seed upserts every entry here. Removing a code from this file does not
 * delete it from the database; retiring a permission is a deliberate migration.
 */

import type { AccessCondition, BaseRole } from '@prisma/client';

const ALL_STAFF: BaseRole[] = ['SUPERADMIN', 'ADMIN', 'TEACHER'];
const ADMINS: BaseRole[] = ['SUPERADMIN', 'ADMIN'];
const EVERYONE: BaseRole[] = ['SUPERADMIN', 'ADMIN', 'TEACHER', 'STUDENT', 'PARENT'];
const SUPERADMIN_ONLY: BaseRole[] = ['SUPERADMIN'];

export interface PermissionDefinition {
  code: string;
  module: string;
  description: string;
  /** Guard rail: `refunds.approve` can never be granted to a PARENT-based role. */
  allowedBaseRoles: BaseRole[];
  /** Holders must have 2FA enrolled. */
  isFinancial?: boolean;
  /** Requires a fresh 2FA challenge at call time (API §4.1.4). */
  requiresStepUp?: boolean;
}

export const PERMISSION_CATALOGUE = [
  // ── Users & access ─────────────────────────────────────────────────────────
  { code: 'users.read', module: 'users', description: 'View user accounts', allowedBaseRoles: ADMINS },
  { code: 'users.create', module: 'users', description: 'Create user accounts and send invitations', allowedBaseRoles: ADMINS },
  { code: 'users.update', module: 'users', description: 'Edit user accounts', allowedBaseRoles: ADMINS },
  { code: 'users.suspend', module: 'users', description: 'Suspend or reactivate an account', allowedBaseRoles: ADMINS },
  { code: 'users.delete', module: 'users', description: 'Soft-delete a user account', allowedBaseRoles: ADMINS, requiresStepUp: true },
  { code: 'roles.manage', module: 'users', description: 'Create roles and edit the permission matrix', allowedBaseRoles: SUPERADMIN_ONLY, requiresStepUp: true },
  { code: 'roles.assign', module: 'users', description: 'Grant or revoke a role assignment', allowedBaseRoles: ADMINS, requiresStepUp: true },
  { code: 'admins.manage', module: 'users', description: 'Create, demote or delete administrators', allowedBaseRoles: SUPERADMIN_ONLY, requiresStepUp: true },
  { code: 'settings.manage', module: 'users', description: 'Change institution-wide configuration', allowedBaseRoles: SUPERADMIN_ONLY, requiresStepUp: true },
  { code: 'audit.read', module: 'users', description: 'Read the audit log', allowedBaseRoles: SUPERADMIN_ONLY, requiresStepUp: true },
  { code: 'security_alerts.manage', module: 'users', description: 'Review and resolve security alerts', allowedBaseRoles: SUPERADMIN_ONLY },

  // ── Academic structure ─────────────────────────────────────────────────────
  { code: 'academic_structure.read', module: 'academic', description: 'View levels, programmes, courses and classes', allowedBaseRoles: EVERYONE },
  { code: 'academic_structure.manage', module: 'academic', description: 'Manage levels, faculties, departments and programmes', allowedBaseRoles: ADMINS },
  { code: 'academic_years.manage', module: 'academic', description: 'Manage academic years and terms/semesters', allowedBaseRoles: ADMINS },
  { code: 'courses.manage', module: 'academic', description: 'Manage the course catalogue', allowedBaseRoles: ADMINS },
  { code: 'offerings.manage', module: 'academic', description: 'Manage course offerings for a period', allowedBaseRoles: ADMINS },
  { code: 'teacher_assignments.manage', module: 'academic', description: 'Assign teachers to course offerings', allowedBaseRoles: ADMINS },
  { code: 'rooms.manage', module: 'academic', description: 'Manage rooms and venues', allowedBaseRoles: ADMINS },
  { code: 'enrollments.manage', module: 'academic', description: 'Enrol students in classes and courses', allowedBaseRoles: ADMINS },

  // ── Students & guardians ───────────────────────────────────────────────────
  // PARENT belongs here: reading their OWN child is the entire point of the
  // LINKED_CHILD condition, and GET /me/children declares exactly this code.
  // The guard rail exists to keep things like refunds.approve away from a
  // parent, not to keep a parent away from their own child.
  { code: 'students.read', module: 'students', description: 'View student records', allowedBaseRoles: ['SUPERADMIN', 'ADMIN', 'TEACHER', 'PARENT'] },
  { code: 'students.manage', module: 'students', description: 'Create and edit student records', allowedBaseRoles: ADMINS },
  { code: 'students.welfare.read', module: 'students', description: 'View medical and welfare notes', allowedBaseRoles: ADMINS },
  { code: 'guardian_links.approve', module: 'students', description: 'Approve or revoke a parent-child link', allowedBaseRoles: ADMINS },
  { code: 'link_codes.issue', module: 'students', description: 'Issue guardian link and student activation codes', allowedBaseRoles: ADMINS },

  // ── Calendar ───────────────────────────────────────────────────────────────
  { code: 'calendar.read', module: 'calendar', description: 'View the academic calendar', allowedBaseRoles: EVERYONE },
  { code: 'calendar.manage', module: 'calendar', description: 'Create and publish calendar events', allowedBaseRoles: ADMINS },
  { code: 'holidays.manage', module: 'calendar', description: 'Confirm and adjust public holidays', allowedBaseRoles: SUPERADMIN_ONLY, requiresStepUp: true },

  // ── Staff attendance ───────────────────────────────────────────────────────
  { code: 'staff_attendance.clock', module: 'staff_attendance', description: 'Clock in and out', allowedBaseRoles: ALL_STAFF },
  { code: 'staff_attendance.read', module: 'staff_attendance', description: 'View staff attendance records', allowedBaseRoles: ADMINS },
  { code: 'staff_attendance.correct', module: 'staff_attendance', description: 'Correct a staff attendance day', allowedBaseRoles: ADMINS },
  { code: 'staff_attendance.policy.manage', module: 'staff_attendance', description: 'Manage attendance policies and geofences', allowedBaseRoles: SUPERADMIN_ONLY, requiresStepUp: true },
  { code: 'staff_leave.manage', module: 'staff_attendance', description: 'Record and approve staff leave', allowedBaseRoles: ALL_STAFF },

  // ── Student attendance ─────────────────────────────────────────────────────
  { code: 'student_attendance.record', module: 'student_attendance', description: 'Take attendance for a class session', allowedBaseRoles: ALL_STAFF },
  { code: 'student_attendance.read', module: 'student_attendance', description: 'View student attendance', allowedBaseRoles: EVERYONE },
  { code: 'student_attendance.correct', module: 'student_attendance', description: 'Correct an attendance record after the fact', allowedBaseRoles: ADMINS },
  { code: 'attendance_flags.manage', module: 'student_attendance', description: 'Manage chronic absenteeism flags', allowedBaseRoles: ADMINS },

  // ── Timetable ──────────────────────────────────────────────────────────────
  { code: 'timetable.read', module: 'timetable', description: 'View timetables', allowedBaseRoles: EVERYONE },
  { code: 'timetable.generate', module: 'timetable', description: 'Run and apply timetable generation', allowedBaseRoles: ADMINS },
  { code: 'timetable.edit', module: 'timetable', description: 'Manually edit timetable entries', allowedBaseRoles: ADMINS },
  { code: 'timetable.publish', module: 'timetable', description: 'Publish a timetable version', allowedBaseRoles: ADMINS },
  { code: 'teacher_availability.manage', module: 'timetable', description: 'Manage own teaching availability', allowedBaseRoles: ALL_STAFF },

  // ── Examinations ───────────────────────────────────────────────────────────
  { code: 'exams.read', module: 'exams', description: 'View exam timetables', allowedBaseRoles: EVERYONE },
  { code: 'exams.schedule', module: 'exams', description: 'Schedule exam periods, papers and venues', allowedBaseRoles: ADMINS },
  { code: 'exams.publish', module: 'exams', description: 'Publish an exam timetable', allowedBaseRoles: ADMINS },
  { code: 'invigilation.assign', module: 'exams', description: 'Assign and reassign invigilators', allowedBaseRoles: ADMINS },
  { code: 'invigilation.read_own', module: 'exams', description: 'View own invigilation duties', allowedBaseRoles: ALL_STAFF },

  // ── Marks & results ────────────────────────────────────────────────────────
  { code: 'marks.enter', module: 'results', description: 'Enter marks for an assigned offering', allowedBaseRoles: ALL_STAFF },
  { code: 'marks.read', module: 'results', description: 'View marks and draft results', allowedBaseRoles: ALL_STAFF },
  { code: 'results.submit', module: 'results', description: 'Submit an offering’s results as complete', allowedBaseRoles: ALL_STAFF },
  { code: 'grading_scales.manage', module: 'results', description: 'Manage grading scales and bands', allowedBaseRoles: SUPERADMIN_ONLY, requiresStepUp: true },
  { code: 'assessment_schemes.manage', module: 'results', description: 'Manage assessment schemes and weightings', allowedBaseRoles: ADMINS },

  // ── Terminal reports ───────────────────────────────────────────────────────
  { code: 'reports.review', module: 'reports', description: 'Build and review report card batches', allowedBaseRoles: ADMINS },
  { code: 'reports.publish', module: 'reports', description: 'Publish or withdraw report cards', allowedBaseRoles: ADMINS },
  { code: 'reports.sign', module: 'reports', description: 'Sign off a report card', allowedBaseRoles: ALL_STAFF },
  { code: 'reports.read', module: 'reports', description: 'View report cards', allowedBaseRoles: EVERYONE },
  { code: 'grades.amend.request', module: 'reports', description: 'Request a change to a published grade', allowedBaseRoles: ALL_STAFF },
  { code: 'grades.amend.approve', module: 'reports', description: 'Approve a published grade amendment', allowedBaseRoles: ADMINS, requiresStepUp: true },

  // ── Transcripts ────────────────────────────────────────────────────────────
  { code: 'transcripts.generate', module: 'transcripts', description: 'Generate an official transcript', allowedBaseRoles: ADMINS, requiresStepUp: true },
  { code: 'transcripts.read_own', module: 'transcripts', description: 'View own or linked child transcripts', allowedBaseRoles: EVERYONE },
  { code: 'transcripts.revoke', module: 'transcripts', description: 'Revoke an issued transcript', allowedBaseRoles: ADMINS, requiresStepUp: true },

  // ── Analytics ──────────────────────────────────────────────────────────────
  { code: 'analytics.read', module: 'analytics', description: 'View performance analytics for self or linked children', allowedBaseRoles: EVERYONE },
  { code: 'analytics.institution.read', module: 'analytics', description: 'View cohort and institution analytics', allowedBaseRoles: ADMINS },

  // ── Notifications & SMS ────────────────────────────────────────────────────
  { code: 'broadcasts.send', module: 'notifications', description: 'Compose and send bulk SMS/email', allowedBaseRoles: ADMINS },
  { code: 'templates.manage', module: 'notifications', description: 'Manage notification templates', allowedBaseRoles: SUPERADMIN_ONLY, requiresStepUp: true },
  { code: 'delivery_reports.read', module: 'notifications', description: 'View message delivery reports', allowedBaseRoles: ADMINS },
  { code: 'providers.manage', module: 'notifications', description: 'Configure SMS, email and payment providers', allowedBaseRoles: SUPERADMIN_ONLY, requiresStepUp: true },

  // ── Communication ──────────────────────────────────────────────────────────
  { code: 'messaging.use', module: 'communication', description: 'Send and receive messages', allowedBaseRoles: ['SUPERADMIN', 'ADMIN', 'TEACHER', 'PARENT'] },
  { code: 'messaging.moderate', module: 'communication', description: 'Review threads and moderate messages for safeguarding', allowedBaseRoles: ADMINS },
  { code: 'announcements.publish', module: 'communication', description: 'Publish announcements', allowedBaseRoles: ADMINS },
  { code: 'group_messages.send', module: 'communication', description: 'Message all parents of a class at once', allowedBaseRoles: ALL_STAFF },
  { code: 'feedback.submit', module: 'communication', description: 'Submit a complaint, suggestion or commendation', allowedBaseRoles: ['PARENT'] },
  { code: 'feedback.manage', module: 'communication', description: 'Triage and resolve submitted feedback', allowedBaseRoles: ALL_STAFF },
  { code: 'appointments.book', module: 'communication', description: 'Request an appointment with staff', allowedBaseRoles: ['PARENT'] },
  { code: 'appointments.manage_own', module: 'communication', description: 'Accept, decline or reschedule own appointments', allowedBaseRoles: ALL_STAFF },
  { code: 'availability.manage_own', module: 'communication', description: 'Manage own bookable office hours', allowedBaseRoles: ALL_STAFF },
  { code: 'contact_visibility.manage_own', module: 'communication', description: 'Choose which contact details parents may see', allowedBaseRoles: ALL_STAFF },
  { code: 'contact_visibility.override', module: 'communication', description: 'Restrict a staff member’s contact visibility', allowedBaseRoles: ADMINS },

  // ── Fees & payments ────────────────────────────────────────────────────────
  { code: 'fees.read', module: 'fees', description: 'View fee balances and invoices', allowedBaseRoles: EVERYONE },
  { code: 'fees.pay', module: 'fees', description: 'Pay fees for a linked child', allowedBaseRoles: ['PARENT'], isFinancial: true },
  { code: 'fee_items.manage', module: 'fees', description: 'Manage fee items and categories', allowedBaseRoles: ADMINS, isFinancial: true },
  { code: 'invoices.issue', module: 'fees', description: 'Generate and issue invoices', allowedBaseRoles: ADMINS, isFinancial: true },
  { code: 'invoices.void', module: 'fees', description: 'Void an issued invoice', allowedBaseRoles: ADMINS, isFinancial: true, requiresStepUp: true },
  { code: 'payments.record_offline', module: 'fees', description: 'Record a cash, cheque or bank transfer payment', allowedBaseRoles: ADMINS, isFinancial: true },
  { code: 'refunds.request', module: 'fees', description: 'Request a refund', allowedBaseRoles: ADMINS, isFinancial: true },
  { code: 'refunds.approve', module: 'fees', description: 'Approve a refund (must differ from the requester)', allowedBaseRoles: ADMINS, isFinancial: true, requiresStepUp: true },
  { code: 'adjustments.request', module: 'fees', description: 'Request a ledger adjustment or write-off', allowedBaseRoles: ADMINS, isFinancial: true },
  { code: 'adjustments.approve', module: 'fees', description: 'Approve a ledger adjustment (must differ from the requester)', allowedBaseRoles: ADMINS, isFinancial: true, requiresStepUp: true },
  { code: 'discounts.manage', module: 'fees', description: 'Manage discounts, scholarships and bursaries', allowedBaseRoles: ADMINS, isFinancial: true },
  { code: 'finance.reports.read', module: 'fees', description: 'View collections, defaulters and financial reports', allowedBaseRoles: ADMINS, isFinancial: true },
  { code: 'payment_gateways.manage', module: 'fees', description: 'Configure payment gateway credentials', allowedBaseRoles: SUPERADMIN_ONLY, isFinancial: true, requiresStepUp: true },

  // ── Public site & admissions ───────────────────────────────────────────────
  { code: 'cms.manage', module: 'public', description: 'Manage website pages, posts and navigation', allowedBaseRoles: ADMINS },
  { code: 'media.manage', module: 'public', description: 'Manage the media gallery', allowedBaseRoles: ADMINS },
  { code: 'admissions.manage', module: 'public', description: 'Review and decide admission applications', allowedBaseRoles: ADMINS },
  { code: 'enquiries.manage', module: 'public', description: 'Respond to enquiries', allowedBaseRoles: ADMINS },
  { code: 'alumni.manage', module: 'public', description: 'Verify and manage alumni profiles', allowedBaseRoles: ADMINS },

  // ── Chatbot & exports ──────────────────────────────────────────────────────
  { code: 'chatbot.use', module: 'chatbot', description: 'Use the assistant', allowedBaseRoles: EVERYONE },
  { code: 'chatbot.logs.read', module: 'chatbot', description: 'Review chatbot conversation logs', allowedBaseRoles: SUPERADMIN_ONLY, requiresStepUp: true },
  { code: 'data.export', module: 'exports', description: 'Export data as CSV or PDF', allowedBaseRoles: ADMINS },
] as const satisfies readonly PermissionDefinition[];

/** Every valid permission code. A guard decorator that mistypes one won't compile. */
export type PermissionCode = (typeof PERMISSION_CATALOGUE)[number]['code'];

/**
 * Default grants seeded for the five system roles.
 *
 * These are a starting point only: once seeded, a superadmin edits the matrix
 * through the API. Re-running the seed does not overwrite grants that have
 * been changed deliberately (see the seed's upsert behaviour).
 */
export const DEFAULT_ROLE_GRANTS: Record<string, ReadonlyArray<[PermissionCode, AccessCondition]>> = {
  // SUPERADMIN is not listed: it receives every permission at INSTITUTION scope.

  ADMIN: [
    ['users.read', 'ANY_IN_SCOPE'],
    ['users.create', 'ANY_IN_SCOPE'],
    ['users.update', 'ANY_IN_SCOPE'],
    ['users.suspend', 'ANY_IN_SCOPE'],
    ['roles.assign', 'ANY_IN_SCOPE'],
    ['academic_structure.read', 'ANY_IN_SCOPE'],
    ['academic_structure.manage', 'ANY_IN_SCOPE'],
    ['academic_years.manage', 'ANY_IN_SCOPE'],
    ['courses.manage', 'ANY_IN_SCOPE'],
    ['offerings.manage', 'ANY_IN_SCOPE'],
    ['teacher_assignments.manage', 'ANY_IN_SCOPE'],
    ['rooms.manage', 'ANY_IN_SCOPE'],
    ['enrollments.manage', 'ANY_IN_SCOPE'],
    ['students.read', 'ANY_IN_SCOPE'],
    ['students.manage', 'ANY_IN_SCOPE'],
    ['students.welfare.read', 'ANY_IN_SCOPE'],
    ['guardian_links.approve', 'ANY_IN_SCOPE'],
    ['link_codes.issue', 'ANY_IN_SCOPE'],
    ['calendar.read', 'ANY_IN_SCOPE'],
    ['calendar.manage', 'ANY_IN_SCOPE'],
    ['staff_attendance.clock', 'SELF'],
    ['staff_attendance.read', 'ANY_IN_SCOPE'],
    ['staff_attendance.correct', 'ANY_IN_SCOPE'],
    ['staff_leave.manage', 'ANY_IN_SCOPE'],
    ['student_attendance.read', 'ANY_IN_SCOPE'],
    ['student_attendance.correct', 'ANY_IN_SCOPE'],
    ['attendance_flags.manage', 'ANY_IN_SCOPE'],
    ['timetable.read', 'ANY_IN_SCOPE'],
    ['timetable.generate', 'ANY_IN_SCOPE'],
    ['timetable.edit', 'ANY_IN_SCOPE'],
    ['timetable.publish', 'ANY_IN_SCOPE'],
    ['exams.read', 'ANY_IN_SCOPE'],
    ['exams.schedule', 'ANY_IN_SCOPE'],
    ['exams.publish', 'ANY_IN_SCOPE'],
    ['invigilation.assign', 'ANY_IN_SCOPE'],
    ['marks.read', 'ANY_IN_SCOPE'],
    ['assessment_schemes.manage', 'ANY_IN_SCOPE'],
    ['reports.review', 'ANY_IN_SCOPE'],
    ['reports.publish', 'ANY_IN_SCOPE'],
    ['reports.sign', 'ANY_IN_SCOPE'],
    ['reports.read', 'ANY_IN_SCOPE'],
    ['grades.amend.approve', 'ANY_IN_SCOPE'],
    ['transcripts.generate', 'ANY_IN_SCOPE'],
    ['transcripts.revoke', 'ANY_IN_SCOPE'],
    ['analytics.institution.read', 'ANY_IN_SCOPE'],
    ['broadcasts.send', 'ANY_IN_SCOPE'],
    ['delivery_reports.read', 'ANY_IN_SCOPE'],
    ['messaging.use', 'ANY_IN_SCOPE'],
    ['messaging.moderate', 'ANY_IN_SCOPE'],
    ['announcements.publish', 'ANY_IN_SCOPE'],
    ['feedback.manage', 'ANY_IN_SCOPE'],
    ['appointments.manage_own', 'SELF'],
    ['availability.manage_own', 'SELF'],
    ['contact_visibility.manage_own', 'SELF'],
    ['contact_visibility.override', 'ANY_IN_SCOPE'],
    ['fees.read', 'ANY_IN_SCOPE'],
    ['admissions.manage', 'ANY_IN_SCOPE'],
    ['enquiries.manage', 'ANY_IN_SCOPE'],
    ['cms.manage', 'ANY_IN_SCOPE'],
    ['media.manage', 'ANY_IN_SCOPE'],
    ['alumni.manage', 'ANY_IN_SCOPE'],
    ['chatbot.use', 'SELF'],
    ['data.export', 'ANY_IN_SCOPE'],
  ],

  TEACHER: [
    ['academic_structure.read', 'ANY_IN_SCOPE'],
    ['students.read', 'ASSIGNED'],
    ['calendar.read', 'ANY_IN_SCOPE'],
    ['staff_attendance.clock', 'SELF'],
    ['staff_leave.manage', 'SELF'],
    ['student_attendance.record', 'ASSIGNED'],
    ['student_attendance.read', 'ASSIGNED'],
    ['timetable.read', 'SELF'],
    ['teacher_availability.manage', 'SELF'],
    ['exams.read', 'ASSIGNED'],
    ['invigilation.read_own', 'SELF'],
    ['marks.enter', 'ASSIGNED'],
    ['marks.read', 'ASSIGNED'],
    ['results.submit', 'ASSIGNED'],
    ['reports.sign', 'ASSIGNED'],
    ['reports.read', 'ASSIGNED'],
    ['grades.amend.request', 'ASSIGNED'],
    ['messaging.use', 'ASSIGNED'],
    ['group_messages.send', 'ASSIGNED'],
    ['feedback.manage', 'ASSIGNED'],
    ['appointments.manage_own', 'SELF'],
    ['availability.manage_own', 'SELF'],
    ['contact_visibility.manage_own', 'SELF'],
    ['chatbot.use', 'SELF'],
  ],

  STUDENT: [
    ['academic_structure.read', 'SELF'],
    ['calendar.read', 'ANY_IN_SCOPE'],
    ['student_attendance.read', 'SELF'],
    ['timetable.read', 'SELF'],
    ['exams.read', 'SELF'],
    ['reports.read', 'SELF'],
    ['transcripts.read_own', 'SELF'],
    ['analytics.read', 'SELF'],
    ['fees.read', 'SELF'],
    ['chatbot.use', 'SELF'],
  ],

  PARENT: [
    ['calendar.read', 'ANY_IN_SCOPE'],
    ['students.read', 'LINKED_CHILD'],
    ['student_attendance.read', 'LINKED_CHILD'],
    ['timetable.read', 'LINKED_CHILD'],
    ['exams.read', 'LINKED_CHILD'],
    ['reports.read', 'LINKED_CHILD'],
    ['transcripts.read_own', 'LINKED_CHILD'],
    ['analytics.read', 'LINKED_CHILD'],
    ['fees.read', 'LINKED_CHILD'],
    ['fees.pay', 'LINKED_CHILD'],
    ['messaging.use', 'LINKED_CHILD'],
    ['feedback.submit', 'LINKED_CHILD'],
    ['appointments.book', 'LINKED_CHILD'],
    ['chatbot.use', 'SELF'],
  ],
};
