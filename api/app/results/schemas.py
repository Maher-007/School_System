"""Marks and results request and response shapes — 02-api-surface.md §12."""

from __future__ import annotations

import datetime as dt
import uuid
from decimal import Decimal
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.common.schemas import CamelModel, Number

Uuid = uuid.UUID
Strict = ConfigDict(extra="forbid", populate_by_name=True)


# ── Marking ─────────────────────────────────────────────────────────────────


class MarkEntry(BaseModel):
    """One pupil's mark for one component.

    A SCORE OR A CODE, NEVER BOTH AND NEVER NEITHER — the rule the ``marks``
    table enforces by CHECK, stated here so a mistake comes back as a sentence
    the teacher can act on.
    """

    model_config = Strict

    student_id: Uuid = Field(alias="studentId")
    assessment_component_id: Uuid = Field(alias="assessmentComponentId")
    raw_score: Decimal | None = Field(default=None, alias="rawScore", ge=0, le=1000)
    special_code: Literal["ABSENT", "EXEMPT", "INCOMPLETE"] | None = Field(
        default=None, alias="specialCode"
    )

    @model_validator(mode="after")
    def _one_or_the_other(self) -> "MarkEntry":
        if (self.raw_score is None) == (self.special_code is None):
            raise ValueError(
                "Give either a score or a code such as ABSENT, not both and not neither."
            )
        return self


class EnterMarks(BaseModel):
    model_config = Strict

    marks: list[MarkEntry] = Field(min_length=1, max_length=500)

    @field_validator("marks")
    @classmethod
    def _no_duplicates(cls, value: list[MarkEntry]) -> list[MarkEntry]:
        keys = {(m.student_id, m.assessment_component_id) for m in value}
        if len(keys) != len(value):
            raise ValueError("The same pupil appears twice for the same component.")
        return value


class Remark(BaseModel):
    model_config = Strict

    student_id: Uuid = Field(alias="studentId")
    remark: str = Field(min_length=1, max_length=500)

    @field_validator("remark")
    @classmethod
    def _trim(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("A remark cannot be blank.")
        return value


class SubmitResults(BaseModel):
    model_config = Strict

    #: Optional per-pupil remarks, applied as part of the same submission.
    remarks: list[Remark] | None = Field(default=None, max_length=500)


class ComponentOut(CamelModel):
    id: Uuid
    code: str
    name: str
    component_group: str = Field(serialization_alias="componentGroup")
    weight_percent: Number = Field(serialization_alias="weightPercent")
    max_raw_score: Number = Field(serialization_alias="maxRawScore")
    is_required: bool = Field(serialization_alias="isRequired")


class MarkCellOut(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    raw_score: Number | None = Field(serialization_alias="rawScore")
    special_code: str | None = Field(serialization_alias="specialCode")
    version: int


class GridRowOut(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    student_id: Uuid = Field(serialization_alias="studentId")
    course_enrollment_id: Uuid = Field(serialization_alias="courseEnrollmentId")
    first_name: str = Field(serialization_alias="firstName")
    last_name: str = Field(serialization_alias="lastName")
    admission_number: str = Field(serialization_alias="admissionNumber")
    #: Keyed by assessment component id.
    marks: dict[str, MarkCellOut]
    total: Number | None
    grade_label: str | None = Field(serialization_alias="gradeLabel")
    position: int | None
    position_tied: bool = Field(serialization_alias="positionTied")
    status: str


class MarksGridOut(BaseModel):
    """The marks-entry grid: components across, pupils down."""

    model_config = ConfigDict(populate_by_name=True)

    course_offering_id: Uuid = Field(serialization_alias="courseOfferingId")
    scheme_name: str = Field(serialization_alias="schemeName")
    grading_scale_name: str = Field(serialization_alias="gradingScaleName")
    components: list[ComponentOut]
    rows: list[GridRowOut]
    #: True once any result in this offering is SUBMITTED or LOCKED.
    submitted: bool


class MarksRecordedOut(BaseModel):
    recorded: int
    results: int


class SubmittedOut(BaseModel):
    submitted: int


class CourseResultOut(CamelModel):
    id: Uuid
    course_enrollment_id: Uuid = Field(serialization_alias="courseEnrollmentId")
    course_offering_id: Uuid = Field(serialization_alias="courseOfferingId")
    academic_period_id: Uuid = Field(serialization_alias="academicPeriodId")
    student_id: Uuid = Field(serialization_alias="studentId")
    total_score: Number | None = Field(serialization_alias="totalScore")
    grade_label: str | None = Field(serialization_alias="gradeLabel")
    grade_point: Number | None = Field(serialization_alias="gradePoint")
    credit_hours: Number | None = Field(serialization_alias="creditHours")
    quality_points: Number | None = Field(serialization_alias="qualityPoints")
    is_pass: bool | None = Field(serialization_alias="isPass")
    position: int | None
    position_tied: bool = Field(serialization_alias="positionTied")
    teacher_remark: str | None = Field(serialization_alias="teacherRemark")
    status: str
    computed_at: dt.datetime | None = Field(serialization_alias="computedAt")
    submitted_by: Uuid | None = Field(serialization_alias="submittedBy")
    submitted_at: dt.datetime | None = Field(serialization_alias="submittedAt")
    version: int


# ── Assessment schemes ──────────────────────────────────────────────────────


class ComponentIn(BaseModel):
    model_config = Strict

    code: str = Field(min_length=1, max_length=20)
    name: str = Field(min_length=2, max_length=120)
    component_group: Literal["CONTINUOUS_ASSESSMENT", "EXAMINATION"] = Field(
        alias="componentGroup"
    )
    weight_percent: Decimal = Field(alias="weightPercent", gt=0, le=100)
    max_raw_score: Decimal = Field(alias="maxRawScore", gt=0, le=1000)
    is_required: bool = Field(default=True, alias="isRequired")

    @field_validator("code")
    @classmethod
    def _upper(cls, value: str) -> str:
        return value.strip().upper()

    @field_validator("name")
    @classmethod
    def _trim(cls, value: str) -> str:
        return value.strip()


class CreateScheme(BaseModel):
    model_config = Strict

    name: str = Field(min_length=2, max_length=120)
    level_id: Uuid | None = Field(default=None, alias="levelId")
    course_id: Uuid | None = Field(default=None, alias="courseId")
    is_default: bool = Field(default=False, alias="isDefault")
    components: list[ComponentIn] = Field(min_length=1, max_length=20)

    @model_validator(mode="after")
    def _checks(self) -> "CreateScheme":
        if len({c.code for c in self.components}) != len(self.components):
            raise ValueError("Two components share the same code.")
        # The database enforces this too, at commit. Repeated here because
        # "your weights come to 90%" is a far more useful reply than a
        # rejected transaction.
        total = sum((c.weight_percent for c in self.components), Decimal(0))
        if total != 100:
            raise ValueError(
                f"Component weights must add up to exactly 100%. These come to {total}%."
            )
        return self


class SchemeOut(CamelModel):
    id: Uuid
    name: str
    level_id: Uuid | None = Field(serialization_alias="levelId")
    course_id: Uuid | None = Field(serialization_alias="courseId")
    is_default: bool = Field(serialization_alias="isDefault")
    status: str
    locked_at: dt.datetime | None = Field(serialization_alias="lockedAt")
    components: list[ComponentOut]


class AttachScheme(BaseModel):
    model_config = Strict

    assessment_scheme_id: Uuid = Field(alias="assessmentSchemeId")
    grading_scale_id: Uuid = Field(alias="gradingScaleId")


class AttachedOut(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    course_offering_id: Uuid = Field(serialization_alias="courseOfferingId")
    assessment_scheme_id: Uuid = Field(serialization_alias="assessmentSchemeId")
    grading_scale_id: Uuid = Field(serialization_alias="gradingScaleId")


# ── Grading scales ──────────────────────────────────────────────────────────


class BandIn(BaseModel):
    model_config = Strict

    min_score: Decimal = Field(alias="minScore", ge=0, le=100)
    grade_label: str = Field(alias="gradeLabel", min_length=1, max_length=10)
    grade_point: Decimal | None = Field(default=None, alias="gradePoint", ge=0, le=5)
    interpretation: str | None = Field(default=None, max_length=80)
    is_pass: bool = Field(alias="isPass")

    @field_validator("grade_label")
    @classmethod
    def _trim(cls, value: str) -> str:
        return value.strip()


class CreateGradingScale(BaseModel):
    """A scale and its bands, created together.

    BANDS CARRY A LOWER BOUND ONLY, so gaps and overlaps in the middle are
    impossible by construction. The one hole construction cannot close is at
    the bottom, which is why a band at 0 is required.
    """

    model_config = Strict

    name: str = Field(min_length=2, max_length=160)
    level_id: Uuid | None = Field(default=None, alias="levelId")
    scale_type: Literal["GRADE_BANDS", "GRADE_POINTS"] = Field(alias="scaleType")
    pass_mark: Decimal = Field(alias="passMark", ge=0, le=100)
    score_decimals: int = Field(default=0, alias="scoreDecimals", ge=0, le=2)
    description: str | None = Field(default=None, max_length=500)
    #: The scale this one replaces. Supplying it RETIRES the old scale and
    #: numbers this one as the next version — the only sanctioned way to change
    #: how scores become grades, because everything already graded keeps
    #: pointing at the scale it was graded on.
    supersedes_id: Uuid | None = Field(default=None, alias="supersedesId")
    bands: list[BandIn] = Field(min_length=2, max_length=20)

    @model_validator(mode="after")
    def _checks(self) -> "CreateGradingScale":
        if not any(b.min_score == 0 for b in self.bands):
            raise ValueError(
                "One band must start at 0, otherwise a pupil scoring below the lowest band "
                "gets no grade at all."
            )
        if len({b.min_score for b in self.bands}) != len(self.bands):
            raise ValueError("Two bands start at the same score.")
        if len({b.grade_label for b in self.bands}) != len(self.bands):
            raise ValueError("Two bands share the same grade label.")
        if self.scale_type == "GRADE_POINTS" and any(b.grade_point is None for b in self.bands):
            raise ValueError(
                "Every band on a grade-point scale needs a grade point, or the GPA it "
                "produces will be silently low."
            )
        return self


class BandOut(CamelModel):
    id: Uuid
    min_score: Number = Field(serialization_alias="minScore")
    grade_label: str = Field(serialization_alias="gradeLabel")
    grade_point: Number | None = Field(serialization_alias="gradePoint")
    interpretation: str | None
    is_pass: bool = Field(serialization_alias="isPass")
    sort_order: int = Field(serialization_alias="sortOrder")


class GradingScaleOut(CamelModel):
    id: Uuid
    name: str
    level_id: Uuid | None = Field(serialization_alias="levelId")
    scale_type: str = Field(serialization_alias="scaleType")
    version: int
    supersedes_id: Uuid | None = Field(serialization_alias="supersedesId")
    pass_mark: Number = Field(serialization_alias="passMark")
    score_decimals: int = Field(serialization_alias="scoreDecimals")
    status: str
    description: str | None
    bands: list[BandOut]


# ── Grade amendments ────────────────────────────────────────────────────────


class RequestAmendment(BaseModel):
    """One mark, after publication: a new score or a code, and why."""

    model_config = Strict

    course_offering_id: Uuid = Field(alias="courseOfferingId")
    student_id: Uuid = Field(alias="studentId")
    assessment_component_id: Uuid = Field(alias="assessmentComponentId")
    new_raw_score: Decimal | None = Field(default=None, alias="newRawScore", ge=0, le=1000)
    new_special_code: Literal["ABSENT", "EXEMPT", "INCOMPLETE"] | None = Field(
        default=None, alias="newSpecialCode"
    )
    reason: str = Field(min_length=3, max_length=500)

    @field_validator("reason")
    @classmethod
    def _trim(cls, value: str) -> str:
        value = value.strip()
        if len(value) < 3:
            raise ValueError("Say why the mark needs to change.")
        return value

    @model_validator(mode="after")
    def _one_or_the_other(self) -> "RequestAmendment":
        if (self.new_raw_score is None) == (self.new_special_code is None):
            raise ValueError("Give either a new score or a code such as ABSENT, not both and not neither.")
        return self


class RejectAmendment(BaseModel):
    model_config = Strict
    reason: str = Field(min_length=3, max_length=500)


class AmendmentOut(BaseModel):
    """A requested change, with enough around it to decide on it."""

    model_config = ConfigDict(populate_by_name=True)

    id: Uuid
    status: str
    course_offering_id: Uuid = Field(serialization_alias="courseOfferingId")
    course_code: str = Field(serialization_alias="courseCode")
    course_name: str = Field(serialization_alias="courseName")
    student_id: Uuid = Field(serialization_alias="studentId")
    student_name: str = Field(serialization_alias="studentName")
    admission_number: str = Field(serialization_alias="admissionNumber")
    component_code: str = Field(serialization_alias="componentCode")
    component_name: str = Field(serialization_alias="componentName")
    max_raw_score: Number = Field(serialization_alias="maxRawScore")
    old_raw_score: Number | None = Field(serialization_alias="oldRawScore")
    new_raw_score: Number | None = Field(serialization_alias="newRawScore")
    old_special_code: str | None = Field(serialization_alias="oldSpecialCode")
    new_special_code: str | None = Field(serialization_alias="newSpecialCode")
    old_total: Number | None = Field(serialization_alias="oldTotal")
    new_total: Number | None = Field(serialization_alias="newTotal")
    old_grade_label: str | None = Field(serialization_alias="oldGradeLabel")
    new_grade_label: str | None = Field(serialization_alias="newGradeLabel")
    reason: str
    requested_by_name: str = Field(serialization_alias="requestedByName")
    requested_at: dt.datetime = Field(serialization_alias="requestedAt")
    decided_by_name: str | None = Field(serialization_alias="decidedByName")
    decided_at: dt.datetime | None = Field(serialization_alias="decidedAt")
    rejection_reason: str | None = Field(serialization_alias="rejectionReason")
    #: The card version the change produced, once applied.
    report_card_version: int | None = Field(serialization_alias="reportCardVersion")
