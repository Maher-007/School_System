"""The database's enum types, mirrored in Python.

Postgres owns these: each one is a real ``CREATE TYPE`` from the migrations,
so a value absent from here is still refused by the database. They exist in
Python so a typo is a static error rather than a runtime one, and so the
membership can be read without opening a migration.

Every class inherits ``str`` as well as ``Enum`` so a member compares equal to
its own value. SQLAlchemy binds it, JSON serialises it, and a comparison
against a plain string does what it looks like it does.
"""

from __future__ import annotations

from enum import Enum


class _Str(str, Enum):
    def __str__(self) -> str:  # pragma: no cover - display only
        return self.value


# ── §4 Identity ─────────────────────────────────────────────────────────────


class UserStatus(_Str):
    INVITED = "INVITED"
    PENDING_VERIFICATION = "PENDING_VERIFICATION"
    ACTIVE = "ACTIVE"
    SUSPENDED = "SUSPENDED"
    DEACTIVATED = "DEACTIVATED"


class Gender(_Str):
    FEMALE = "FEMALE"
    MALE = "MALE"
    OTHER = "OTHER"
    UNDISCLOSED = "UNDISCLOSED"


class SessionRevokeReason(_Str):
    LOGOUT = "LOGOUT"
    LOGOUT_ALL = "LOGOUT_ALL"
    PASSWORD_CHANGED = "PASSWORD_CHANGED"
    #: Presenting an already-used refresh token. Treated as theft: the whole
    #: chain is revoked, not just the replayed link.
    REFRESH_REUSE_DETECTED = "REFRESH_REUSE_DETECTED"
    ADMIN_REVOKED = "ADMIN_REVOKED"
    ACCOUNT_SUSPENDED = "ACCOUNT_SUSPENDED"


class MfaFactorType(_Str):
    TOTP = "TOTP"
    #: In the schema, not yet offered: the SMS provider is undecided (D4).
    SMS = "SMS"


class LoginOutcome(_Str):
    SUCCESS = "SUCCESS"
    BAD_CREDENTIALS = "BAD_CREDENTIALS"
    LOCKED = "LOCKED"
    MFA_REQUIRED = "MFA_REQUIRED"
    MFA_FAILED = "MFA_FAILED"
    UNVERIFIED = "UNVERIFIED"
    SUSPENDED = "SUSPENDED"
    RATE_LIMITED = "RATE_LIMITED"


# ── §5 RBAC ─────────────────────────────────────────────────────────────────


class BaseRole(_Str):
    SUPERADMIN = "SUPERADMIN"
    ADMIN = "ADMIN"
    TEACHER = "TEACHER"
    STUDENT = "STUDENT"
    PARENT = "PARENT"


class ScopeType(_Str):
    INSTITUTION = "INSTITUTION"
    LEVEL = "LEVEL"
    FACULTY = "FACULTY"
    DEPARTMENT = "DEPARTMENT"
    CLASS_GROUP = "CLASS_GROUP"


class AccessCondition(_Str):
    """THE AUTHORIZATION CONTRACT (02-api-surface.md §4.2.2).

    A route declares one of these, and the guard requires the grant to carry
    the SAME one. Holding a permission under a different condition is not
    enough — which is why a parent holding ``reports.read`` under
    ``LINKED_CHILD`` is refused the administrator's route outright.
    """

    ANY_IN_SCOPE = "ANY_IN_SCOPE"
    ASSIGNED = "ASSIGNED"
    LINKED_CHILD = "LINKED_CHILD"
    SELF = "SELF"


# ── §6 People ───────────────────────────────────────────────────────────────


class StaffType(_Str):
    TEACHING = "TEACHING"
    NON_TEACHING = "NON_TEACHING"


class EmploymentStatus(_Str):
    ACTIVE = "ACTIVE"
    ON_LEAVE = "ON_LEAVE"
    SUSPENDED = "SUSPENDED"
    EXITED = "EXITED"


class StudentStatus(_Str):
    ACTIVE = "ACTIVE"
    SUSPENDED = "SUSPENDED"
    DEFERRED = "DEFERRED"
    WITHDRAWN = "WITHDRAWN"
    TRANSFERRED_OUT = "TRANSFERRED_OUT"
    GRADUATED = "GRADUATED"


class BoardingStatus(_Str):
    DAY = "DAY"
    BOARDER = "BOARDER"


class GuardianRelationship(_Str):
    MOTHER = "MOTHER"
    FATHER = "FATHER"
    GUARDIAN = "GUARDIAN"
    GRANDPARENT = "GRANDPARENT"
    SIBLING = "SIBLING"
    SPONSOR = "SPONSOR"
    OTHER = "OTHER"


class GuardianLinkMethod(_Str):
    LINK_CODE = "LINK_CODE"
    ADMIN_APPROVAL = "ADMIN_APPROVAL"
    ADMIN_CREATED = "ADMIN_CREATED"


class GuardianLinkStatus(_Str):
    PENDING = "PENDING"
    ACTIVE = "ACTIVE"
    SUSPENDED = "SUSPENDED"
    REVOKED = "REVOKED"


# ── §7 Academic structure ───────────────────────────────────────────────────


class PeriodType(_Str):
    """Terms or semesters, decided per LEVEL (§3.1).

    Composite foreign keys carry this value down through courses, offerings,
    sessions and report cards, which is what makes "a semester under a JHS
    level" unrepresentable rather than merely discouraged.
    """

    TERM = "TERM"
    SEMESTER = "SEMESTER"


class PeriodKind(_Str):
    REGULAR = "REGULAR"
    #: Refused for term-based levels, by CHECK constraint.
    SUMMER = "SUMMER"


class RoomType(_Str):
    CLASSROOM = "CLASSROOM"
    LECTURE_HALL = "LECTURE_HALL"
    SCIENCE_LAB = "SCIENCE_LAB"
    ICT_LAB = "ICT_LAB"
    LIBRARY = "LIBRARY"
    AUDITORIUM = "AUDITORIUM"
    WORKSHOP = "WORKSHOP"
    SPORTS_FACILITY = "SPORTS_FACILITY"
    EXAM_HALL = "EXAM_HALL"
    OTHER = "OTHER"


class AcademicYearStatus(_Str):
    PLANNING = "PLANNING"
    ACTIVE = "ACTIVE"
    CLOSED = "CLOSED"


class PeriodStatus(_Str):
    PLANNED = "PLANNED"
    OPEN = "OPEN"
    MARKS_ENTRY_CLOSED = "MARKS_ENTRY_CLOSED"
    CLOSED = "CLOSED"


class BellSlotType(_Str):
    TEACHING = "TEACHING"
    BREAK = "BREAK"
    ASSEMBLY = "ASSEMBLY"
    LUNCH = "LUNCH"
    OTHER = "OTHER"


class TimetableStatus(_Str):
    DRAFT = "DRAFT"
    PUBLISHED = "PUBLISHED"


class EntrySource(_Str):
    GENERATED = "GENERATED"
    MANUAL = "MANUAL"


class AvailabilityKind(_Str):
    UNAVAILABLE = "UNAVAILABLE"
    PREFER_NOT = "PREFER_NOT"


class GenerationScope(_Str):
    FULL = "FULL"
    CLASS_GROUPS = "CLASS_GROUPS"
    TEACHERS = "TEACHERS"
    OFFERINGS = "OFFERINGS"


class GenerationStatus(_Str):
    QUEUED = "QUEUED"
    RUNNING = "RUNNING"
    SUCCEEDED = "SUCCEEDED"
    PARTIAL = "PARTIAL"
    FAILED = "FAILED"
    APPLIED = "APPLIED"
    DISCARDED = "DISCARDED"


class HolidayRuleType(_Str):
    FIXED_DATE = "FIXED_DATE"
    NTH_WEEKDAY_OF_MONTH = "NTH_WEEKDAY_OF_MONTH"
    EASTER_OFFSET = "EASTER_OFFSET"
    ANNOUNCED = "ANNOUNCED"


class WeekendSubstitution(_Str):
    NONE = "NONE"
    NEXT_FREE_WEEKDAY = "NEXT_FREE_WEEKDAY"


class HolidayOccurrenceStatus(_Str):
    COMPUTED = "COMPUTED"
    PROVISIONAL = "PROVISIONAL"
    CONFIRMED = "CONFIRMED"
    CANCELLED = "CANCELLED"


class HolidaySource(_Str):
    RULE = "RULE"
    ADMIN_DECLARED = "ADMIN_DECLARED"


class CalendarVisibility(_Str):
    PUBLIC = "PUBLIC"
    ALL_USERS = "ALL_USERS"
    STAFF_ONLY = "STAFF_ONLY"


class CalendarEventStatus(_Str):
    DRAFT = "DRAFT"
    PUBLISHED = "PUBLISHED"
    CANCELLED = "CANCELLED"


class OfferingStatus(_Str):
    PLANNED = "PLANNED"
    ACTIVE = "ACTIVE"
    CLOSED = "CLOSED"
    CANCELLED = "CANCELLED"


class ClassEnrollmentStatus(_Str):
    ACTIVE = "ACTIVE"
    TRANSFERRED = "TRANSFERRED"
    WITHDRAWN = "WITHDRAWN"
    COMPLETED = "COMPLETED"


class CourseEnrollmentStatus(_Str):
    REGISTERED = "REGISTERED"
    DROPPED = "DROPPED"
    WITHDRAWN = "WITHDRAWN"
    COMPLETED = "COMPLETED"


class OfferingTeacherRole(_Str):
    LEAD = "LEAD"
    CO_TEACHER = "CO_TEACHER"
    ASSISTANT = "ASSISTANT"


# ── §10 Attendance ──────────────────────────────────────────────────────────


class ClassSessionStatus(_Str):
    SCHEDULED = "SCHEDULED"
    HELD = "HELD"
    CANCELLED = "CANCELLED"


class AttendanceMark(_Str):
    PRESENT = "PRESENT"
    ABSENT = "ABSENT"
    LATE = "LATE"
    EXCUSED = "EXCUSED"


# ── §13 Assessment ──────────────────────────────────────────────────────────


class GradingScaleType(_Str):
    GRADE_BANDS = "GRADE_BANDS"
    GRADE_POINTS = "GRADE_POINTS"


class ConfigStatus(_Str):
    DRAFT = "DRAFT"
    ACTIVE = "ACTIVE"
    RETIRED = "RETIRED"


class ComponentGroup(_Str):
    CONTINUOUS_ASSESSMENT = "CONTINUOUS_ASSESSMENT"
    EXAMINATION = "EXAMINATION"


class MarkSpecialCode(_Str):
    """Three different claims, treated differently (§13).

    ABSENT scores zero; EXEMPT removes the component's weight and
    re-normalises the rest; INCOMPLETE means there is no total yet.
    """

    ABSENT = "ABSENT"
    EXEMPT = "EXEMPT"
    INCOMPLETE = "INCOMPLETE"


class ResultStatus(_Str):
    IN_PROGRESS = "IN_PROGRESS"
    SUBMITTED = "SUBMITTED"
    LOCKED = "LOCKED"


class MarkChangePhase(_Str):
    BEFORE_PUBLICATION = "BEFORE_PUBLICATION"
    AFTER_PUBLICATION = "AFTER_PUBLICATION"


# ── §14 Terminal reports ────────────────────────────────────────────────────


class AmendmentStatus(_Str):
    REQUESTED = "REQUESTED"
    #: Momentary: set and applied in one transaction, so it is never seen at rest.
    APPROVED = "APPROVED"
    REJECTED = "REJECTED"
    APPLIED = "APPLIED"


class ReportStatus(_Str):
    DRAFT = "DRAFT"
    ADMIN_REVIEWED = "ADMIN_REVIEWED"
    PUBLISHED = "PUBLISHED"
    WITHDRAWN = "WITHDRAWN"


class BatchStatus(_Str):
    DRAFT = "DRAFT"
    ADMIN_REVIEWED = "ADMIN_REVIEWED"
    PUBLISHED = "PUBLISHED"
    PARTIALLY_PUBLISHED = "PARTIALLY_PUBLISHED"


class SignoffRole(_Str):
    CLASS_TEACHER = "CLASS_TEACHER"
    HEAD_OF_DEPARTMENT = "HEAD_OF_DEPARTMENT"
    HEAD_OF_SCHOOL = "HEAD_OF_SCHOOL"
    DEAN = "DEAN"
    REGISTRAR = "REGISTRAR"


class PromotionDecision(_Str):
    PROMOTED = "PROMOTED"
    REPEATED = "REPEATED"
    ON_PROBATION = "ON_PROBATION"
    GRADUATED = "GRADUATED"
    NOT_APPLICABLE = "NOT_APPLICABLE"


# ── §19 Fees ────────────────────────────────────────────────────────────────


class FeeFrequency(_Str):
    PER_PERIOD = "PER_PERIOD"
    PER_YEAR = "PER_YEAR"
    ONE_TIME = "ONE_TIME"


class BoardingApplicability(_Str):
    ALL = "ALL"
    BOARDERS = "BOARDERS"
    DAY_STUDENTS = "DAY_STUDENTS"


class InvoiceType(_Str):
    PERIOD = "PERIOD"
    SUPPLEMENTARY = "SUPPLEMENTARY"
    ADMISSION = "ADMISSION"


class InvoiceStatus(_Str):
    DRAFT = "DRAFT"
    ISSUED = "ISSUED"
    PARTIALLY_PAID = "PARTIALLY_PAID"
    PAID = "PAID"
    VOID = "VOID"


class InstalmentStatus(_Str):
    PENDING = "PENDING"
    PARTIALLY_PAID = "PARTIALLY_PAID"
    PAID = "PAID"
    WAIVED = "WAIVED"


class LedgerEntryType(_Str):
    INVOICE_CHARGE = "INVOICE_CHARGE"
    DISCOUNT_CREDIT = "DISCOUNT_CREDIT"
    PAYMENT = "PAYMENT"
    REFUND = "REFUND"
    PAYMENT_REVERSAL = "PAYMENT_REVERSAL"
    INVOICE_VOID = "INVOICE_VOID"
    ADJUSTMENT_DEBIT = "ADJUSTMENT_DEBIT"
    ADJUSTMENT_CREDIT = "ADJUSTMENT_CREDIT"
    WRITE_OFF = "WRITE_OFF"


class LedgerDirection(_Str):
    DEBIT = "DEBIT"
    CREDIT = "CREDIT"


class PaymentMethod(_Str):
    CARD = "CARD"
    MOBILE_MONEY = "MOBILE_MONEY"
    BANK_TRANSFER = "BANK_TRANSFER"
    CASH = "CASH"
    CHEQUE = "CHEQUE"
    OTHER = "OTHER"


class PaymentSource(_Str):
    GATEWAY = "GATEWAY"
    OFFLINE = "OFFLINE"


class PaymentStatus(_Str):
    CONFIRMED = "CONFIRMED"
    PARTIALLY_REFUNDED = "PARTIALLY_REFUNDED"
    REFUNDED = "REFUNDED"
    REVERSED = "REVERSED"


class DiscountKind(_Str):
    DISCOUNT = "DISCOUNT"
    SCHOLARSHIP = "SCHOLARSHIP"
    BURSARY = "BURSARY"
    SIBLING = "SIBLING"
    STAFF_CHILD = "STAFF_CHILD"
    WAIVER = "WAIVER"


class CalcMethod(_Str):
    PERCENT = "PERCENT"
    FIXED = "FIXED"


class AwardStatus(_Str):
    PENDING = "PENDING"
    APPROVED = "APPROVED"
    REVOKED = "REVOKED"
    EXPIRED = "EXPIRED"


class RefundStatus(_Str):
    REQUESTED = "REQUESTED"
    APPROVED = "APPROVED"
    REJECTED = "REJECTED"
    PROCESSING = "PROCESSING"
    COMPLETED = "COMPLETED"
    FAILED = "FAILED"


class AdjustmentType(_Str):
    DEBIT = "DEBIT"
    CREDIT = "CREDIT"
    WRITE_OFF = "WRITE_OFF"


class ApprovalStatus(_Str):
    PENDING = "PENDING"
    APPROVED = "APPROVED"
    REJECTED = "REJECTED"


class PaymentPurpose(_Str):
    FEES = "FEES"
    ADMISSION_APPLICATION_FEE = "ADMISSION_APPLICATION_FEE"


class RequestedChannel(_Str):
    CARD = "CARD"
    MOBILE_MONEY = "MOBILE_MONEY"
    ANY = "ANY"


class TxnStatus(_Str):
    INITIATED = "INITIATED"
    PENDING = "PENDING"
    SUCCEEDED = "SUCCEEDED"
    FAILED = "FAILED"
    ABANDONED = "ABANDONED"
    CANCELLED = "CANCELLED"
    AMOUNT_MISMATCH = "AMOUNT_MISMATCH"
    REVERSED = "REVERSED"
    REFUNDED = "REFUNDED"
    PARTIALLY_REFUNDED = "PARTIALLY_REFUNDED"


class TxnEventSource(_Str):
    INITIATION = "INITIATION"
    WEBHOOK = "WEBHOOK"
    VERIFY_API = "VERIFY_API"
    BROWSER_RETURN = "BROWSER_RETURN"
    RECONCILIATION_JOB = "RECONCILIATION_JOB"
    ADMIN = "ADMIN"


class WebhookProcessingStatus(_Str):
    RECEIVED = "RECEIVED"
    PROCESSED = "PROCESSED"
    IGNORED_DUPLICATE = "IGNORED_DUPLICATE"
    REJECTED_BAD_SIGNATURE = "REJECTED_BAD_SIGNATURE"
    FAILED = "FAILED"
