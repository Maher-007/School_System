"""The grading arithmetic, on its own.

The same cases, and the same expected numbers, as the NestJS grading.spec.ts.
These are the numbers a parent may one day ask to have explained, so they are
tested where they can be read: no database, no HTTP, no fixtures.
"""

from __future__ import annotations

from decimal import Decimal as D

from app.results.grading import (
    Band,
    ComponentWeight,
    FullyExempt,
    Incomplete,
    MarkValue,
    Ranking,
    Total,
    assign_positions,
    band_for,
    compute_total,
    round_half_up,
)

# The common Ghanaian shape: class score out of 30, exam out of 100.
CA = ComponentWeight("ca", "CA", D(30), D(30))
EXAM = ComponentWeight("exam", "EXAM", D(70), D(100))
SCHEME = [CA, EXAM]

BANDS = [
    Band("a1", D(80), "A1", D(4), True),
    Band("b2", D(70), "B2", D(3), True),
    Band("c6", D(50), "C6", D(2), True),
    Band("f9", D(0), "F9", D(0), False),
]


def score(component: str, raw: int | str) -> MarkValue:
    return MarkValue(component, D(raw), None)


def code(component: str, special: str) -> MarkValue:
    return MarkValue(component, None, special)  # type: ignore[arg-type]


class TestRoundHalfUp:
    def test_rounds_a_half_up_not_to_even(self):
        # Python's own round() gives 2 here.
        assert round_half_up(D("2.5"), 0) == 3
        assert round_half_up(D("3.5"), 0) == 4

    def test_8_575_rounds_to_8_58(self):
        assert round_half_up(D("8.575"), 2) == D("8.58")

    def test_does_not_promote_a_score_below_the_boundary(self):
        assert round_half_up(D("79.4"), 0) == 79
        assert round_half_up(D("79.49999"), 0) == 79


class TestComputeTotal:
    def test_weights_each_component_out_of_its_own_maximum(self):
        # CA 24/30 -> 24.0; EXAM 65/100 -> 45.5; total 69.5, half-up to 70.
        assert compute_total(SCHEME, [score("ca", 24), score("exam", 65)], 0) == Total(D(70))

    def test_keeps_the_decimals_the_scale_asks_for(self):
        assert compute_total(SCHEME, [score("ca", 24), score("exam", 65)], 1) == Total(
            D("69.5")
        )

    def test_reports_incomplete_rather_than_inventing_a_total(self):
        assert compute_total(SCHEME, [score("ca", 24)], 0) == Incomplete(("EXAM",))

    def test_counts_absent_as_zero(self):
        assert compute_total(SCHEME, [score("ca", 30), code("exam", "ABSENT")], 0) == Total(D(30))

    def test_renormalises_around_an_exempt_component(self):
        # Exempt from the 30% coursework, 65/100 in the exam: 65, not 45.5.
        assert compute_total(SCHEME, [code("ca", "EXEMPT"), score("exam", 65)], 0) == Total(D(65))

    def test_treats_incomplete_as_outstanding_not_as_a_waiver(self):
        assert compute_total(SCHEME, [score("ca", 24), code("exam", "INCOMPLETE")], 0) == (
            Incomplete(("EXAM",))
        )

    def test_reports_fully_exempt_rather_than_zero(self):
        assert compute_total(SCHEME, [code("ca", "EXEMPT"), code("exam", "EXEMPT")], 0) == (
            FullyExempt()
        )

    def test_ignores_an_optional_component_nobody_marked(self):
        optional = ComponentWeight("ca", "CA", D(30), D(30), is_required=False)
        assert compute_total([optional, EXAM], [score("exam", 70)], 0) == Total(D(70))

    def test_full_marks_everywhere_is_100(self):
        assert compute_total(SCHEME, [score("ca", 30), score("exam", 100)], 0) == Total(D(100))

    def test_a_three_component_university_scheme(self):
        # 15/20 -> 15; 40/50 -> 16; 72/100 -> 43.2. Total 74.2.
        scheme = [
            ComponentWeight("q", "QUIZ", D(20), D(20)),
            ComponentWeight("p", "PROJECT", D(20), D(50)),
            ComponentWeight("f", "FINAL", D(60), D(100)),
        ]
        marks = [score("q", 15), score("p", 40), score("f", 72)]
        assert compute_total(scheme, marks, 1) == Total(D("74.2"))

    def test_a_third_does_not_drift(self):
        # 10/30 of a 100% component is 33.333...; it must round, not wobble.
        scheme = [ComponentWeight("x", "X", D(100), D(30))]
        assert compute_total(scheme, [score("x", 10)], 2) == Total(D("33.33"))


class TestBandFor:
    def test_picks_the_highest_band_the_score_reaches(self):
        assert band_for(BANDS, D(85)).grade_label == "A1"
        assert band_for(BANDS, D(70)).grade_label == "B2"
        assert band_for(BANDS, D(69)).grade_label == "C6"

    def test_the_lower_bound_is_inclusive(self):
        assert band_for(BANDS, D(80)).grade_label == "A1"
        assert band_for(BANDS, D("79.99")).grade_label == "B2"

    def test_a_very_low_score_gets_the_bottom_band(self):
        assert band_for(BANDS, D(0)).grade_label == "F9"
        assert band_for(BANDS, D(3)).grade_label == "F9"

    def test_unaffected_by_band_order(self):
        shuffled = [BANDS[3], BANDS[0], BANDS[2], BANDS[1]]
        assert band_for(shuffled, D(72)).grade_label == "B2"


class TestAssignPositions:
    def test_ranks_highest_first(self):
        positions = assign_positions({"a": D(55), "b": D(91), "c": D(70)})
        assert positions == {
            "b": Ranking(1, False),
            "c": Ranking(2, False),
            "a": Ranking(3, False),
        }

    def test_tied_pupils_share_a_position_and_the_next_is_skipped(self):
        positions = assign_positions({"a": D(91), "b": D(84), "c": D(84), "d": D(60)})
        assert positions["a"] == Ranking(1, False)
        assert positions["b"] == Ranking(2, True)
        assert positions["c"] == Ranking(2, True)
        assert positions["d"] == Ranking(4, False)

    def test_a_pupil_with_no_total_is_unranked_not_last(self):
        positions = assign_positions({"a": D(40), "b": None})
        assert positions["a"] == Ranking(1, False)
        assert positions["b"] == Ranking(None, False)

    def test_everybody_tied(self):
        positions = assign_positions({"a": D(50), "b": D(50), "c": D(50)})
        assert set(positions.values()) == {Ranking(1, True)}
