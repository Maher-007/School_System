"""Terminal report request and response shapes — 02-api-surface.md §13."""

from __future__ import annotations

import datetime as dt
import uuid
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.common.schemas import CamelModel, Number

Uuid = uuid.UUID
Strict = ConfigDict(extra="forbid", populate_by_name=True)


class BuildBatch(BaseModel):
    model_config = Strict

    academic_period_id: Uuid = Field(alias="academicPeriodId")
    class_group_id: Uuid = Field(alias="classGroupId")


class SignOff(BaseModel):
    model_config = Strict

    signer_role: Literal[
        "CLASS_TEACHER", "HEAD_OF_DEPARTMENT", "HEAD_OF_SCHOOL", "DEAN", "REGISTRAR"
    ] = Field(alias="signerRole")
    remark: str | None = Field(default=None, max_length=500)

    @field_validator("remark")
    @classmethod
    def _trim(cls, value: str | None) -> str | None:
        return value.strip() if value is not None else None


# ── Responses ───────────────────────────────────────────────────────────────


class BuiltOut(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    batch_id: Uuid = Field(serialization_alias="batchId")
    cards: int
    #: Pupils in the class with no submitted results yet, named rather than
    #: given an empty card — an empty report looks like a mistake.
    skipped: list[Uuid]


class BatchOut(CamelModel):
    id: Uuid
    academic_period_id: Uuid = Field(serialization_alias="academicPeriodId")
    class_group_id: Uuid = Field(serialization_alias="classGroupId")
    status: str
    student_count: int = Field(serialization_alias="studentCount")
    reviewed_by: Uuid | None = Field(serialization_alias="reviewedBy")
    reviewed_at: dt.datetime | None = Field(serialization_alias="reviewedAt")
    published_by: Uuid | None = Field(serialization_alias="publishedBy")
    published_at: dt.datetime | None = Field(serialization_alias="publishedAt")


class PublishedOut(BaseModel):
    published: int


class SignedOut(BaseModel):
    signed: bool


class ReportCardSummaryOut(CamelModel):
    """A card's top line. TERM cards fill the average and position; SEMESTER
    cards fill the GPA columns. The other set is null."""

    id: Uuid
    student_id: Uuid = Field(serialization_alias="studentId")
    academic_period_id: Uuid = Field(serialization_alias="academicPeriodId")
    level_id: Uuid = Field(serialization_alias="levelId")
    period_type: str = Field(serialization_alias="periodType")
    class_group_id: Uuid | None = Field(serialization_alias="classGroupId")
    batch_id: Uuid | None = Field(serialization_alias="batchId")
    status: str
    version: int

    #: Names, so a card can say "Term 1, 2026/2027, JHS 2A". A parent cannot
    #: look these up separately: the academic structure is not theirs to read.
    period_name: str | None = Field(default=None, serialization_alias="periodName")
    academic_year_name: str | None = Field(default=None, serialization_alias="academicYearName")
    level_name: str | None = Field(default=None, serialization_alias="levelName")
    class_name: str | None = Field(default=None, serialization_alias="className")

    subjects_count: int = Field(serialization_alias="subjectsCount")
    total_score_sum: Number | None = Field(serialization_alias="totalScoreSum")
    overall_average: Number | None = Field(serialization_alias="overallAverage")
    overall_position: int | None = Field(serialization_alias="overallPosition")
    position_tied: bool = Field(serialization_alias="positionTied")
    class_size: int | None = Field(serialization_alias="classSize")

    semester_credits_attempted: Number | None = Field(
        serialization_alias="semesterCreditsAttempted"
    )
    semester_credits_earned: Number | None = Field(serialization_alias="semesterCreditsEarned")
    semester_quality_points: Number | None = Field(serialization_alias="semesterQualityPoints")
    semester_gpa: Number | None = Field(serialization_alias="semesterGpa")
    cumulative_credits: Number | None = Field(serialization_alias="cumulativeCredits")
    cumulative_quality_points: Number | None = Field(
        serialization_alias="cumulativeQualityPoints"
    )
    cgpa: Number | None

    attendance_rate: Number | None = Field(serialization_alias="attendanceRate")
    conduct: str | None
    attitude: str | None
    interest: str | None
    class_teacher_remark: str | None = Field(serialization_alias="classTeacherRemark")
    head_remark: str | None = Field(serialization_alias="headRemark")
    promotion_decision: str | None = Field(serialization_alias="promotionDecision")
    next_period_begins_on: dt.date | None = Field(serialization_alias="nextPeriodBeginsOn")

    reviewed_by: Uuid | None = Field(serialization_alias="reviewedBy")
    reviewed_at: dt.datetime | None = Field(serialization_alias="reviewedAt")
    published_by: Uuid | None = Field(serialization_alias="publishedBy")
    published_at: dt.datetime | None = Field(serialization_alias="publishedAt")


class LineComponentOut(CamelModel):
    """How a subject's total was made up, frozen with the card."""

    component_code: str = Field(serialization_alias="componentCode")
    component_name: str = Field(serialization_alias="componentName")
    component_group: str = Field(serialization_alias="componentGroup")
    weight_percent: Number = Field(serialization_alias="weightPercent")
    max_raw_score: Number = Field(serialization_alias="maxRawScore")
    raw_score: Number | None = Field(serialization_alias="rawScore")
    special_code: str | None = Field(serialization_alias="specialCode")
    weighted_score: Number | None = Field(serialization_alias="weightedScore")


class LineOut(CamelModel):
    id: Uuid
    course_offering_id: Uuid = Field(serialization_alias="courseOfferingId")
    course_id: Uuid = Field(serialization_alias="courseId")
    course_code: str = Field(serialization_alias="courseCode")
    course_name: str = Field(serialization_alias="courseName")
    teacher_name: str | None = Field(serialization_alias="teacherName")
    credit_hours: Number | None = Field(serialization_alias="creditHours")
    total_score: Number | None = Field(serialization_alias="totalScore")
    grade_label: str | None = Field(serialization_alias="gradeLabel")
    grade_point: Number | None = Field(serialization_alias="gradePoint")
    quality_points: Number | None = Field(serialization_alias="qualityPoints")
    is_pass: bool | None = Field(serialization_alias="isPass")
    position: int | None
    position_tied: bool = Field(serialization_alias="positionTied")
    class_size: int = Field(serialization_alias="classSize")
    class_average: Number | None = Field(serialization_alias="classAverage")
    #: Null in a class of fewer than four, where it would identify one child.
    class_highest: Number | None = Field(serialization_alias="classHighest")
    teacher_remark: str | None = Field(serialization_alias="teacherRemark")
    sort_order: int = Field(serialization_alias="sortOrder")
    components: list[LineComponentOut]


class CardStudentOut(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    admission_number: str = Field(serialization_alias="admissionNumber")
    first_name: str = Field(serialization_alias="firstName")
    last_name: str = Field(serialization_alias="lastName")


class ReportCardOut(ReportCardSummaryOut):
    """One card in full: the top line, the pupil, and every subject line."""

    student: CardStudentOut
    lines: list[LineOut]


# ── For parents and pupils: no internal ids (decision E1) ───────────────────
#
# The same card, with every UUID replaced by an opaque reference or left out.
# The staff shapes above keep their ids: staff already hold scoped access.


class PublicCardSummaryOut(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    #: The card's reference, as the routes for one card take it.
    ref: str
    #: The pupil's reference, for linking back to their list of cards.
    student_ref: str = Field(serialization_alias="studentRef")
    period_type: str = Field(serialization_alias="periodType")
    status: str
    version: int
    period_name: str | None = Field(default=None, serialization_alias="periodName")
    academic_year_name: str | None = Field(default=None, serialization_alias="academicYearName")
    level_name: str | None = Field(default=None, serialization_alias="levelName")
    class_name: str | None = Field(default=None, serialization_alias="className")

    subjects_count: int = Field(serialization_alias="subjectsCount")
    total_score_sum: Number | None = Field(serialization_alias="totalScoreSum")
    overall_average: Number | None = Field(serialization_alias="overallAverage")
    overall_position: int | None = Field(serialization_alias="overallPosition")
    position_tied: bool = Field(serialization_alias="positionTied")
    class_size: int | None = Field(serialization_alias="classSize")

    semester_credits_attempted: Number | None = Field(serialization_alias="semesterCreditsAttempted")
    semester_credits_earned: Number | None = Field(serialization_alias="semesterCreditsEarned")
    semester_quality_points: Number | None = Field(serialization_alias="semesterQualityPoints")
    semester_gpa: Number | None = Field(serialization_alias="semesterGpa")
    cumulative_credits: Number | None = Field(serialization_alias="cumulativeCredits")
    cumulative_quality_points: Number | None = Field(serialization_alias="cumulativeQualityPoints")
    cgpa: Number | None

    attendance_rate: Number | None = Field(serialization_alias="attendanceRate")
    conduct: str | None
    attitude: str | None
    interest: str | None
    class_teacher_remark: str | None = Field(serialization_alias="classTeacherRemark")
    head_remark: str | None = Field(serialization_alias="headRemark")
    promotion_decision: str | None = Field(serialization_alias="promotionDecision")
    next_period_begins_on: dt.date | None = Field(serialization_alias="nextPeriodBeginsOn")
    published_at: dt.datetime | None = Field(serialization_alias="publishedAt")


class PublicLineOut(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    course_code: str = Field(serialization_alias="courseCode")
    course_name: str = Field(serialization_alias="courseName")
    teacher_name: str | None = Field(serialization_alias="teacherName")
    credit_hours: Number | None = Field(serialization_alias="creditHours")
    total_score: Number | None = Field(serialization_alias="totalScore")
    grade_label: str | None = Field(serialization_alias="gradeLabel")
    grade_point: Number | None = Field(serialization_alias="gradePoint")
    quality_points: Number | None = Field(serialization_alias="qualityPoints")
    is_pass: bool | None = Field(serialization_alias="isPass")
    position: int | None
    position_tied: bool = Field(serialization_alias="positionTied")
    class_size: int = Field(serialization_alias="classSize")
    class_average: Number | None = Field(serialization_alias="classAverage")
    class_highest: Number | None = Field(serialization_alias="classHighest")
    teacher_remark: str | None = Field(serialization_alias="teacherRemark")
    sort_order: int = Field(serialization_alias="sortOrder")
    components: list[LineComponentOut]


class PublicReportCardOut(PublicCardSummaryOut):
    student: CardStudentOut
    lines: list[PublicLineOut]
