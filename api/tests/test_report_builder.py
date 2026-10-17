"""The report card aggregation, on its own.

The same cases, and the same expected figures, as the NestJS
report-builder.spec.ts. These are printed at the top of what a parent reads,
and a University student's standing is judged on them.
"""

from __future__ import annotations

from decimal import Decimal as D

from app.reports.builder import (
    SMALL_CLASS_THRESHOLD,
    ResultForCard,
    TermAggregate,
    accumulate,
    aggregate_semester,
    aggregate_term,
    class_average,
    class_highest,
    rank_by_average,
)
from app.results.grading import Ranking


def scored(total) -> ResultForCard:
    return ResultForCard(total_score=None if total is None else D(total))


def course(credits, point, passed) -> ResultForCard:
    return ResultForCard(
        credit_hours=D(credits),
        grade_point=D(str(point)),
        quality_points=D(str(point)) * D(credits),
        is_pass=passed,
    )


class TestAggregateTerm:
    def test_sums_and_averages_the_scored_subjects(self):
        assert aggregate_term([scored(70), scored(80), scored(90)]) == TermAggregate(
            3, D(240), D(80)
        )

    def test_excludes_an_unscored_subject_from_the_average_but_counts_it(self):
        result = aggregate_term([scored(70), scored(80), scored(None)])
        assert result.subjects_count == 3
        assert result.overall_average == 75

    def test_no_average_when_nothing_is_scored(self):
        assert aggregate_term([scored(None), scored(None)]) == TermAggregate(2, None, None)

    def test_keeps_two_places_on_a_recurring_average(self):
        # 214 / 3 = 71.333...
        assert aggregate_term([scored(70), scored(71), scored(73)]).overall_average == D("71.33")


class TestAggregateSemester:
    def test_gpa_is_quality_points_over_credits_attempted(self):
        # 12 + 9 + 4 = 25 over 8 = 3.125 -> 3.13, half up.
        result = aggregate_semester([course(3, 4, True), course(3, 3, True), course(2, 2, True)])
        assert result.credits_attempted == 8
        assert result.credits_earned == 8
        assert result.quality_points == 25
        assert result.gpa == D("3.13")

    def test_divides_by_credits_attempted_so_a_failure_still_weighs(self):
        result = aggregate_semester([course(3, 4, True), course(3, 0, False)])
        assert result.credits_attempted == 6
        assert result.credits_earned == 3
        assert result.gpa == 2

    def test_ignores_a_course_with_no_credit_hours(self):
        result = aggregate_semester([course(3, 4, True), scored(80)])
        assert result.credits_attempted == 3
        assert result.gpa == 4

    def test_no_gpa_when_nothing_carries_credit(self):
        assert aggregate_semester([scored(80)]).gpa is None


class TestAccumulate:
    def test_cgpa_comes_from_totals_not_from_averaging_gpas(self):
        # Prior 30 credits / 96 points; this semester 6 / 12. 108/36 = 3.00,
        # not the (3.20 + 2.00) / 2 = 2.60 that averaging GPAs would give.
        semester = aggregate_semester([course(6, 2, True)])
        result = accumulate(D(30), D(96), semester)
        assert result.cumulative_credits == 36
        assert result.cumulative_quality_points == 108
        assert result.cgpa == 3

    def test_a_first_semester_carries_nothing_forward(self):
        result = accumulate(D(0), D(0), aggregate_semester([course(4, "3.5", True)]))
        assert result.cumulative_credits == 4
        assert result.cgpa == D("3.5")


class TestRankByAverage:
    def test_ranks_by_average_and_shares_a_tie(self):
        ranked = rank_by_average({"a": D("71.33"), "b": D(80), "c": D(80), "d": D(55)})
        assert ranked["b"] == Ranking(1, True)
        assert ranked["c"] == Ranking(1, True)
        assert ranked["a"] == Ranking(3, False)
        assert ranked["d"] == Ranking(4, False)

    def test_a_pupil_with_no_average_is_unranked(self):
        assert rank_by_average({"a": D(60), "b": None})["b"] == Ranking(None, False)


class TestClassStatistics:
    def test_suppresses_the_high_score_in_a_very_small_class(self):
        assert class_highest([D(90), D(70), D(50)]) is None
        assert SMALL_CLASS_THRESHOLD == 4

    def test_shows_the_high_score_once_the_class_is_large_enough(self):
        assert class_highest([D(90), D(70), D(50), D(40)]) == 90

    def test_still_reports_the_average_in_a_small_class(self):
        assert class_average([D(90), D(70), D(50)]) == 70

    def test_no_average_for_an_empty_class(self):
        assert class_average([]) is None
