"""Request and response shapes for the academic surface.

Pydantic does here what Zod did in the Node application: refuse a malformed
request before it reaches a query, and say which field was wrong.

``extra="forbid"`` throughout. A silently ignored field is how a caller comes
to believe they set something they did not — and on these endpoints the thing
they think they set is a pupil's level or a scheme's weighting.
"""

from __future__ import annotations

import datetime as dt
import uuid
from decimal import Decimal
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.common.schemas import CamelModel, Number

Strict = ConfigDict(extra="forbid")

Uuid = uuid.UUID
Code = Annotated[str, Field(min_length=2, max_length=20)]


# ── Levels ──────────────────────────────────────────────────────────────────


class CreateLevel(BaseModel):
    model_config = Strict

    code: Code
    name: str = Field(min_length=2, max_length=120)
    #: Required, and IMMUTABLE afterwards — see the note on the update shape.
    period_type: Literal["TERM", "SEMESTER"] = Field(alias="periodType")
    periods_per_year: int = Field(alias="periodsPerYear", ge=1, le=6)
    sort_order: int | None = Field(default=None, alias="sortOrder", ge=0, le=100)

    model_config = ConfigDict(extra="forbid", populate_by_name=True)

    @field_validator("code")
    @classmethod
    def _upper(cls, value: str) -> str:
        return value.strip().upper()

    @model_validator(mode="after")
    def _semester_count_is_plausible(self) -> "CreateLevel":
        if self.period_type == "SEMESTER" and self.periods_per_year > 3:
            raise ValueError("A semester level normally runs two or three semesters a year.")
        return self


class UpdateLevel(BaseModel):
    """``periodType`` is ABSENT on purpose, not merely rejected.

    Composite foreign keys carry it down to courses, offerings, sessions and
    report cards, so switching a level from terms to semesters would orphan
    everything beneath it. The right move is a new level.
    """

    model_config = ConfigDict(extra="forbid", populate_by_name=True)

    name: str | None = Field(default=None, min_length=2, max_length=120)
    sort_order: int | None = Field(default=None, alias="sortOrder", ge=0, le=100)

    @model_validator(mode="after")
    def _something_to_change(self) -> "UpdateLevel":
        if self.name is None and self.sort_order is None:
            raise ValueError("Nothing to change.")
        return self


class LevelOut(CamelModel):
    id: Uuid
    code: str
    name: str
    period_type: str = Field(serialization_alias="periodType")
    periods_per_year: int = Field(serialization_alias="periodsPerYear")
    sort_order: int = Field(serialization_alias="sortOrder")
    is_active: bool = Field(serialization_alias="isActive")


# ── Academic years and periods ──────────────────────────────────────────────


class CreateAcademicYear(BaseModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=True)

    #: Ghanaian convention spans two calendar years. Enforced as a shape so the
    #: list sorts predictably and nobody invents "2026-27".
    name: str = Field(pattern=r"^\d{4}/\d{4}$")
    start_date: dt.date = Field(alias="startDate")
    end_date: dt.date = Field(alias="endDate")

    @model_validator(mode="after")
    def _ordered(self) -> "CreateAcademicYear":
        if self.end_date <= self.start_date:
            raise ValueError("The year must end after it starts.")
        return self


class AcademicYearOut(CamelModel):
    id: Uuid
    name: str
    start_date: dt.date = Field(serialization_alias="startDate")
    end_date: dt.date = Field(serialization_alias="endDate")
    status: str
    is_current: bool = Field(serialization_alias="isCurrent")


class CreateAcademicPeriod(BaseModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=True)

    academic_year_id: Uuid = Field(alias="academicYearId")
    level_id: Uuid = Field(alias="levelId")
    sequence: int = Field(ge=1, le=4)
    name: str = Field(min_length=1, max_length=60)
    start_date: dt.date = Field(alias="startDate")
    end_date: dt.date = Field(alias="endDate")
    #: SUMMER is refused for term-based levels, by CHECK constraint.
    kind: Literal["REGULAR", "SUMMER"] = "REGULAR"

    @model_validator(mode="after")
    def _ordered(self) -> "CreateAcademicPeriod":
        if self.end_date <= self.start_date:
            raise ValueError("The term must end after it starts.")
        return self


class AcademicPeriodOut(CamelModel):
    id: Uuid
    academic_year_id: Uuid = Field(serialization_alias="academicYearId")
    level_id: Uuid = Field(serialization_alias="levelId")
    period_type: str = Field(serialization_alias="periodType")
    sequence: int
    name: str
    start_date: dt.date = Field(serialization_alias="startDate")
    end_date: dt.date = Field(serialization_alias="endDate")
    status: str


# ── Courses ─────────────────────────────────────────────────────────────────


class CreateCourse(BaseModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=True)

    level_id: Uuid = Field(alias="levelId")
    code: str = Field(min_length=2, max_length=20, pattern=r"^[A-Za-z0-9][A-Za-z0-9-]*$")
    name: str = Field(min_length=1, max_length=120)
    short_name: str | None = Field(default=None, alias="shortName", max_length=20)
    description: str | None = Field(default=None, max_length=1000)
    is_core: bool = Field(default=False, alias="isCore")
    #: Required for semester levels, forbidden for term levels — by CHECK.
    credit_hours: float | None = Field(default=None, alias="creditHours", gt=0, le=99)
    periods_per_week: int = Field(alias="periodsPerWeek", ge=1, le=40)
    session_length: int = Field(default=1, alias="sessionLength", ge=1, le=4)

    @field_validator("code")
    @classmethod
    def _upper(cls, value: str) -> str:
        return value.strip().upper()


class CourseOut(CamelModel):
    id: Uuid
    level_id: Uuid = Field(serialization_alias="levelId")
    period_type: str = Field(serialization_alias="periodType")
    code: str
    name: str
    short_name: str | None = Field(serialization_alias="shortName")
    description: str | None
    is_core: bool = Field(serialization_alias="isCore")
    default_credit_hours: Number | None = Field(serialization_alias="creditHours")
    default_periods_per_week: int = Field(serialization_alias="periodsPerWeek")
    default_session_length: int = Field(serialization_alias="sessionLength")
    required_room_type: str | None = Field(serialization_alias="requiredRoomType")
    is_active: bool = Field(serialization_alias="isActive")


RoomTypeLiteral = Literal[
    "CLASSROOM",
    "LECTURE_HALL",
    "SCIENCE_LAB",
    "ICT_LAB",
    "LIBRARY",
    "AUDITORIUM",
    "WORKSHOP",
    "SPORTS_FACILITY",
    "EXAM_HALL",
    "OTHER",
]


class UpdateCourse(BaseModel):
    """The code and level are absent: history points at them, so they stay."""

    model_config = ConfigDict(extra="forbid", populate_by_name=True)

    name: str | None = Field(default=None, min_length=1, max_length=120)
    short_name: str | None = Field(default=None, alias="shortName", min_length=1, max_length=20)
    description: str | None = Field(default=None, max_length=1000)
    is_core: bool | None = Field(default=None, alias="isCore")
    credit_hours: Decimal | None = Field(default=None, alias="creditHours", gt=0, le=99)
    periods_per_week: int | None = Field(default=None, alias="periodsPerWeek", ge=1, le=40)
    session_length: int | None = Field(default=None, alias="sessionLength", ge=1, le=4)
    required_room_type: RoomTypeLiteral | None = Field(default=None, alias="requiredRoomType")
    #: Courses are retired, never deleted: history points at them.
    is_active: bool | None = Field(default=None, alias="isActive")

    @model_validator(mode="after")
    def _something_to_change(self) -> "UpdateCourse":
        if not self.model_fields_set:
            raise ValueError("Nothing to change.")
        return self


# ── Course offerings ────────────────────────────────────────────────────────


class CreateOffering(BaseModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=True)

    academic_period_id: Uuid = Field(alias="academicPeriodId")
    course_id: Uuid = Field(alias="courseId")
    section_code: str | None = Field(default=None, alias="sectionCode", max_length=8)
    display_name: str | None = Field(default=None, alias="displayName", max_length=120)
    periods_per_week: int = Field(alias="periodsPerWeek", ge=1, le=40)
    session_length: int | None = Field(default=None, alias="sessionLength", ge=1, le=4)
    credit_hours: float | None = Field(default=None, alias="creditHours", ge=0.5, le=30)
    max_enrollment: int | None = Field(default=None, alias="maxEnrollment", ge=1, le=1000)

    @field_validator("section_code")
    @classmethod
    def _upper(cls, value: str | None) -> str | None:
        return value.strip().upper() if value else value


class OfferingOut(CamelModel):
    id: Uuid
    academic_period_id: Uuid = Field(serialization_alias="academicPeriodId")
    level_id: Uuid = Field(serialization_alias="levelId")
    period_type: str = Field(serialization_alias="periodType")
    course_id: Uuid = Field(serialization_alias="courseId")
    section_code: str = Field(serialization_alias="sectionCode")
    periods_per_week: int = Field(serialization_alias="periodsPerWeek")
    credit_hours: float | None = Field(default=None, serialization_alias="creditHours")
    status: str


class OfferingTeacherOut(CamelModel):
    """A live assignment. Ended ones are history and are not listed."""

    assignment_id: Uuid = Field(alias="assignmentId")
    teacher_user_id: Uuid = Field(alias="teacherUserId")
    first_name: str = Field(alias="firstName")
    last_name: str = Field(alias="lastName")
    role: str
    assigned_at: dt.datetime = Field(alias="assignedAt")


class OfferingSummaryOut(CamelModel):
    """A subject in a term, with what an administrator checks first: who
    teaches it, how many pupils take it, and whether its marking is set."""

    id: Uuid
    academic_period_id: Uuid = Field(alias="academicPeriodId")
    level_id: Uuid = Field(alias="levelId")
    period_type: str = Field(alias="periodType")
    course_id: Uuid = Field(alias="courseId")
    course_code: str = Field(alias="courseCode")
    course_name: str = Field(alias="courseName")
    section_code: str = Field(alias="sectionCode")
    display_name: str | None = Field(alias="displayName")
    periods_per_week: int = Field(alias="periodsPerWeek")
    session_length: int = Field(alias="sessionLength")
    credit_hours: Number | None = Field(alias="creditHours")
    max_enrollment: int | None = Field(alias="maxEnrollment")
    status: str
    #: Null until marking is set up; marks cannot be entered before then.
    assessment_scheme_id: Uuid | None = Field(alias="assessmentSchemeId")
    grading_scale_id: Uuid | None = Field(alias="gradingScaleId")
    #: Pupils taking it now. Dropped enrolments are not counted.
    enrolled: int
    teachers: list[OfferingTeacherOut]


class OfferingPupilOut(CamelModel):
    student_id: Uuid = Field(alias="studentId")
    admission_number: str = Field(alias="admissionNumber")
    first_name: str = Field(alias="firstName")
    last_name: str = Field(alias="lastName")
    status: str
    registered_at: dt.datetime = Field(alias="registeredAt")


# ── Teacher assignments ─────────────────────────────────────────────────────


class AssignTeacher(BaseModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=True)

    teacher_user_id: Uuid = Field(alias="teacherUserId")
    role: Literal["LEAD", "CO_TEACHER", "ASSISTANT"] = "LEAD"


# ── Enrolments ──────────────────────────────────────────────────────────────


class EnrolStudents(BaseModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=True)

    #: A whole class at once is the normal case, so this takes a list.
    student_ids: list[Uuid] = Field(alias="studentIds", min_length=1, max_length=200)

    @field_validator("student_ids")
    @classmethod
    def _no_duplicates(cls, value: list[Uuid]) -> list[Uuid]:
        if len(set(value)) != len(value):
            raise ValueError("The same pupil appears twice.")
        return value


class DropEnrollment(BaseModel):
    model_config = Strict

    #: Required. A dropped enrolment stops counting towards attendance,
    #: results and positions, and "why" is the first thing asked afterwards.
    reason: str = Field(min_length=3, max_length=300)


class AddToClass(BaseModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=True)

    student_ids: list[Uuid] = Field(alias="studentIds", min_length=1, max_length=200)
    start_date: dt.date | None = Field(default=None, alias="startDate")

    @field_validator("student_ids")
    @classmethod
    def _no_duplicates(cls, value: list[Uuid]) -> list[Uuid]:
        if len(set(value)) != len(value):
            raise ValueError("The same pupil appears twice.")
        return value


# ── Students ────────────────────────────────────────────────────────────────

StudentStatusLiteral = Literal[
    "ACTIVE", "SUSPENDED", "DEFERRED", "WITHDRAWN", "TRANSFERRED_OUT", "GRADUATED"
]


class CreateStudent(BaseModel):
    """Admitting a pupil creates their USER ACCOUNT too, in one transaction.

    The account starts INVITED with no password: an admission is a record that
    somebody joined the school, not a decision that they may sign in.
    """

    model_config = ConfigDict(extra="forbid", populate_by_name=True)

    first_name: str = Field(alias="firstName", min_length=1, max_length=80)
    last_name: str = Field(alias="lastName", min_length=1, max_length=80)
    middle_name: str | None = Field(default=None, alias="middleName", max_length=80)
    admission_number: str = Field(alias="admissionNumber", min_length=2, max_length=40)
    current_level_id: Uuid = Field(alias="currentLevelId")
    admission_date: dt.date = Field(alias="admissionDate")
    date_of_birth: dt.date | None = Field(default=None, alias="dateOfBirth")
    gender: Literal["MALE", "FEMALE", "OTHER", "UNDISCLOSED"] | None = None
    boarding_status: Literal["DAY", "BOARDER"] | None = Field(
        default=None, alias="boardingStatus"
    )
    home_address: str | None = Field(default=None, alias="homeAddress", max_length=300)
    previous_school: str | None = Field(default=None, alias="previousSchool", max_length=160)

    @field_validator("admission_number")
    @classmethod
    def _upper(cls, value: str) -> str:
        return value.strip().upper()


class UpdateStudent(BaseModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=True)

    current_level_id: Uuid | None = Field(default=None, alias="currentLevelId")
    boarding_status: Literal["DAY", "BOARDER"] | None = Field(
        default=None, alias="boardingStatus"
    )
    home_address: str | None = Field(default=None, alias="homeAddress", max_length=300)
    previous_school: str | None = Field(default=None, alias="previousSchool", max_length=160)
    status: StudentStatusLiteral | None = None
    exit_date: dt.date | None = Field(default=None, alias="exitDate")

    @model_validator(mode="after")
    def _checks(self) -> "UpdateStudent":
        if not any(
            v is not None
            for v in (
                self.current_level_id,
                self.boarding_status,
                self.home_address,
                self.previous_school,
                self.status,
                self.exit_date,
            )
        ):
            raise ValueError("Nothing to change.")
        # A pupil who has left has a date attached. Without it the record says
        # they are gone but not when, which is what a transcript needs.
        if self.status and self.status != "ACTIVE" and self.exit_date is None:
            raise ValueError("Give the date the pupil left.")
        return self


# ── Responses built from service dicts ──────────────────────────────────────
#
# The services below return camelCase dicts rather than ORM rows, so these
# models use ``alias=`` (read AND written as camelCase) where the row-backed
# models above use ``serialization_alias=``. Either way the client sees the
# same names; the point of declaring them is that the OpenAPI document then
# says what each endpoint returns, and a generated client gets real types
# instead of ``any``.

class StudentOut(CamelModel):
    """A row in the pupils list."""

    id: Uuid
    admission_number: str = Field(alias="admissionNumber")
    first_name: str = Field(alias="firstName")
    last_name: str = Field(alias="lastName")
    status: str
    current_level_id: Uuid = Field(alias="currentLevelId")
    admission_date: dt.date = Field(alias="admissionDate")


class StudentDetailOut(CamelModel):
    """One pupil. Welfare notes are not here: they need students.welfare.read."""

    id: Uuid
    admission_number: str = Field(alias="admissionNumber")
    first_name: str = Field(alias="firstName")
    middle_name: str | None = Field(alias="middleName")
    last_name: str = Field(alias="lastName")
    date_of_birth: dt.date | None = Field(alias="dateOfBirth")
    gender: str | None
    status: str
    boarding_status: str = Field(alias="boardingStatus")
    current_level_id: Uuid = Field(alias="currentLevelId")
    admission_date: dt.date = Field(alias="admissionDate")
    exit_date: dt.date | None = Field(alias="exitDate")
    home_address: str | None = Field(alias="homeAddress")
    previous_school: str | None = Field(alias="previousSchool")


class StudentCreatedOut(CamelModel):
    id: Uuid
    admission_number: str = Field(alias="admissionNumber")
    status: str
    first_name: str = Field(alias="firstName")
    last_name: str = Field(alias="lastName")


class StudentUpdatedOut(CamelModel):
    id: Uuid
    admission_number: str = Field(alias="admissionNumber")
    status: str
    exit_date: dt.date | None = Field(alias="exitDate")


class ClassMemberOut(CamelModel):
    student_id: Uuid = Field(alias="studentId")
    admission_number: str = Field(alias="admissionNumber")
    first_name: str = Field(alias="firstName")
    last_name: str = Field(alias="lastName")
    start_date: dt.date = Field(alias="startDate")


class TeacherAssignedOut(CamelModel):
    assignment_id: Uuid = Field(alias="assignmentId")


class TeacherUnassignedOut(BaseModel):
    ended: bool


class EnrolResultOut(CamelModel):
    enrolled: int
    already_enrolled: int = Field(alias="alreadyEnrolled")


class EnrollmentDroppedOut(BaseModel):
    dropped: bool


class ClassAddResultOut(BaseModel):
    added: int
    transferred: int


# ── Years and terms: current, and moving a term on ─────────────────────────


class PeriodStatusChange(BaseModel):
    """Forward only: PLANNED -> OPEN -> MARKS_ENTRY_CLOSED -> CLOSED.

    The one step back is MARKS_ENTRY_CLOSED -> OPEN, to let a late mark in.
    Reopening a CLOSED term is a deliberate administrative act, not a flip.
    """

    model_config = ConfigDict(extra="forbid")

    status: Literal["PLANNED", "OPEN", "MARKS_ENTRY_CLOSED", "CLOSED"]


# ── Year groups ─────────────────────────────────────────────────────────────


class CreateYearGroup(BaseModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=True)

    level_id: Uuid = Field(alias="levelId")
    #: 1 for a level's first year: JHS 1, SHS 1, Level 100.
    ordinal: int = Field(ge=1, le=12)
    code: str = Field(min_length=2, max_length=20, pattern=r"^[A-Za-z0-9][A-Za-z0-9-]*$")
    name: str = Field(min_length=1, max_length=60)

    @field_validator("code")
    @classmethod
    def _upper(cls, value: str) -> str:
        return value.strip().upper()

    @field_validator("name")
    @classmethod
    def _trim(cls, value: str) -> str:
        return value.strip()


class YearGroupOut(CamelModel):
    id: Uuid
    level_id: Uuid = Field(serialization_alias="levelId")
    ordinal: int
    code: str
    name: str


# ── Class groups ────────────────────────────────────────────────────────────


class CreateClassGroup(BaseModel):
    """``levelId`` is absent by design: the year group already has a level,
    and accepting both would invite a mismatch."""

    model_config = ConfigDict(extra="forbid", populate_by_name=True)

    academic_year_id: Uuid = Field(alias="academicYearId")
    year_group_id: Uuid = Field(alias="yearGroupId")
    programme_id: Uuid | None = Field(default=None, alias="programmeId")
    #: e.g. 2SCI-A
    code: str = Field(min_length=2, max_length=20, pattern=r"^[A-Za-z0-9][A-Za-z0-9-]*$")
    name: str = Field(min_length=1, max_length=120)
    #: The form master or mistress. Must be a member of staff.
    class_teacher_user_id: Uuid | None = Field(default=None, alias="classTeacherUserId")
    capacity: int | None = Field(default=None, ge=1, le=500)

    @field_validator("code")
    @classmethod
    def _upper(cls, value: str) -> str:
        return value.strip().upper()

    @field_validator("name")
    @classmethod
    def _trim(cls, value: str) -> str:
        return value.strip()


class UpdateClassGroup(BaseModel):
    """Null clears a field — a class between form teachers, say."""

    model_config = ConfigDict(extra="forbid", populate_by_name=True)

    name: str | None = Field(default=None, min_length=1, max_length=120)
    class_teacher_user_id: Uuid | None = Field(default=None, alias="classTeacherUserId")
    capacity: int | None = Field(default=None, ge=1, le=500)
    programme_id: Uuid | None = Field(default=None, alias="programmeId")

    @model_validator(mode="after")
    def _something_to_change(self) -> "UpdateClassGroup":
        if not self.model_fields_set:
            raise ValueError("Nothing to change.")
        if "name" in self.model_fields_set and self.name is None:
            raise ValueError("A class needs a name.")
        return self


class ClassGroupOut(CamelModel):
    id: Uuid
    academic_year_id: Uuid = Field(serialization_alias="academicYearId")
    level_id: Uuid = Field(serialization_alias="levelId")
    year_group_id: Uuid = Field(serialization_alias="yearGroupId")
    programme_id: Uuid | None = Field(serialization_alias="programmeId")
    code: str
    name: str
    class_teacher_user_id: Uuid | None = Field(serialization_alias="classTeacherUserId")
    capacity: int | None

