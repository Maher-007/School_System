"""Assembling a report card — schema §14.

PURE FUNCTIONS, NO DATABASE. The figures at the top of what a parent reads —
the average, the position, the GPA — are arithmetic worth checking on their
own, for the same reason §13's grading is.

The rule that governs everything here: JHS/SHS AND UNIVERSITY PRODUCE
DIFFERENT CARDS. A term card carries an average and a class position; a
semester card carries a GPA and a CGPA. Neither set is forced onto the other,
and the database refuses a card that mixes them.

Ported from the NestJS ``report-builder.ts``, in ``Decimal`` like the grading.
"""

from __future__ import annotations

from dataclasses import dataclass
from decimal import Decimal

from app.results.grading import Ranking, assign_positions, round_half_up

ZERO = Decimal(0)

#: In a very small class the highest mark identifies one child to every other
#: parent who reads the report (§14, A26). Four is the smallest class where
#: the top score does not immediately name someone.
SMALL_CLASS_THRESHOLD = 4


@dataclass(frozen=True, slots=True)
class ResultForCard:
    total_score: Decimal | None = None
    grade_point: Decimal | None = None
    credit_hours: Decimal | None = None
    quality_points: Decimal | None = None
    is_pass: bool | None = None


@dataclass(frozen=True, slots=True)
class TermAggregate:
    subjects_count: int
    total_score_sum: Decimal | None
    overall_average: Decimal | None


@dataclass(frozen=True, slots=True)
class SemesterAggregate:
    credits_attempted: Decimal
    credits_earned: Decimal
    quality_points: Decimal
    gpa: Decimal | None


@dataclass(frozen=True, slots=True)
class Cumulative:
    cumulative_credits: Decimal
    cumulative_quality_points: Decimal
    cgpa: Decimal | None


def aggregate_term(results: list[ResultForCard]) -> TermAggregate:
    """The JHS/SHS top line: how many subjects, their sum, and the average.

    Subjects with no score are EXCLUDED from the average rather than counted
    as zero. A pupil whose art mark never arrived has not failed art, and a
    zero would move their position for a reason that has nothing to do with
    them.
    """
    scored = [r.total_score for r in results if r.total_score is not None]
    if not scored:
        return TermAggregate(len(results), None, None)
    total = sum(scored, ZERO)
    return TermAggregate(
        subjects_count=len(results),
        total_score_sum=round_half_up(total, 2),
        overall_average=round_half_up(total / len(scored), 2),
    )


def aggregate_semester(results: list[ResultForCard]) -> SemesterAggregate:
    """The University top line.

    CREDITS ATTEMPTED counts every course taken; CREDITS EARNED only those
    passed. The GPA divides quality points by credits ATTEMPTED, because a
    failed course still weighs on the average — dividing by credits earned
    would quietly erase failures from a student's record.
    """
    attempted = earned = points = ZERO
    for result in results:
        # A course with no credit hours cannot contribute to a GPA in either
        # direction; it is carried on the card but not in the arithmetic.
        if result.credit_hours is None or result.grade_point is None:
            continue
        attempted += result.credit_hours
        points += (
            result.quality_points
            if result.quality_points is not None
            else result.grade_point * result.credit_hours
        )
        if result.is_pass:
            earned += result.credit_hours

    return SemesterAggregate(
        credits_attempted=round_half_up(attempted, 1),
        credits_earned=round_half_up(earned, 1),
        quality_points=round_half_up(points, 2),
        gpa=None if attempted == 0 else round_half_up(points / attempted, 2),
    )


def accumulate(
    prior_credits: Decimal, prior_quality_points: Decimal, semester: SemesterAggregate
) -> Cumulative:
    """The cumulative figures, carried forward from every earlier semester.

    A CGPA is computed from the TOTALS, never by averaging per-semester GPAs.
    Averaging averages weights a four-credit semester the same as a
    sixteen-credit one, and the number it produces only looks like a CGPA.
    """
    credits = round_half_up(prior_credits + semester.credits_attempted, 1)
    points = round_half_up(prior_quality_points + semester.quality_points, 2)
    return Cumulative(
        cumulative_credits=credits,
        cumulative_quality_points=points,
        cgpa=None if credits == 0 else round_half_up(points / credits, 2),
    )


def rank_by_average(averages: dict[object, Decimal | None]) -> dict[object, Ranking]:
    """Overall position in the class, by average.

    Reuses §13's ranking, so a tie on the report card behaves exactly as a tie
    in one subject does: shared position, ``tied`` recorded, next one skipped.
    """
    return assign_positions(averages)


def class_highest(scores: list[Decimal]) -> Decimal | None:
    """Suppressed in a very small class, where it would identify one child."""
    if len(scores) < SMALL_CLASS_THRESHOLD:
        return None
    return max(scores)


def class_average(scores: list[Decimal]) -> Decimal | None:
    """Safe in a small class: an average does not single anyone out."""
    if not scores:
        return None
    return round_half_up(sum(scores, ZERO) / len(scores), 2)
