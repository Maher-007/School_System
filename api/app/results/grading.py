"""Turning marks into a grade — schema §13.

PURE FUNCTIONS, NO DATABASE. Everything here is arithmetic a parent may one
day ask to have explained line by line, so it is written to be read and
tested on its own rather than buried inside a query.

The weightings are DATA. Nothing in this file knows that a Ghanaian JHS
usually runs 30% class score and 70% exam; it is handed components and does
as it is told, which is what lets one deployment serve JHS, SHS and
University at once.

Ported from the NestJS ``grading.ts`` with one deliberate change: the
arithmetic is ``Decimal`` rather than binary floating point. The Node version
needed a tolerance to stop 8.575 rounding down to 8.57; in decimal, 8.575 IS
8.575, so there is nothing to tolerate and nothing a tolerance could get
wrong at a boundary.
"""

from __future__ import annotations

import uuid
from dataclasses import dataclass
from decimal import ROUND_HALF_UP, Decimal
from typing import Literal

SpecialCode = Literal["ABSENT", "EXEMPT", "INCOMPLETE"]

HUNDRED = Decimal(100)


@dataclass(frozen=True, slots=True)
class ComponentWeight:
    id: uuid.UUID | str
    code: str
    #: Share of the final total. Across a scheme these sum to exactly 100.
    weight_percent: Decimal
    #: What the teacher marks out of — an exam out of 100, class score out of 30.
    max_raw_score: Decimal
    is_required: bool = True


@dataclass(frozen=True, slots=True)
class MarkValue:
    component_id: uuid.UUID | str
    raw_score: Decimal | None
    special_code: SpecialCode | None


@dataclass(frozen=True, slots=True)
class Band:
    id: uuid.UUID | str
    min_score: Decimal
    grade_label: str
    grade_point: Decimal | None
    is_pass: bool


@dataclass(frozen=True, slots=True)
class Total:
    total: Decimal


@dataclass(frozen=True, slots=True)
class Incomplete:
    """A required component has no mark yet, so there is no total to report."""

    missing: tuple[str, ...]


@dataclass(frozen=True, slots=True)
class FullyExempt:
    """Every component was waived. A total of 0 would misrepresent that."""


Outcome = Total | Incomplete | FullyExempt


def round_half_up(value: Decimal, decimals: int) -> Decimal:
    """Rounds half away from zero, which is what a school means by "rounding".

    Not Python's ``round``, which rounds half to EVEN: ``round(2.5)`` is 2.
    """
    return value.quantize(Decimal(1).scaleb(-decimals), rounding=ROUND_HALF_UP)


def compute_total(
    components: list[ComponentWeight], marks: list[MarkValue], score_decimals: int
) -> Outcome:
    """The weighted total out of 100.

    The three special codes mean genuinely different things and are treated
    differently on purpose:

      ABSENT     — sat no paper, scores zero. It counts, and it hurts, because
                   that is what being absent from an exam means.
      EXEMPT     — the component does not apply to this pupil. Its weight is
                   REMOVED and the rest re-normalised, so a pupil exempt from
                   30% coursework is marked out of the exam alone rather than
                   capped at 70.
      INCOMPLETE — the mark is outstanding. There is no total yet; reporting
                   one would publish a number everyone knows is provisional.
    """
    by_component = {m.component_id: m for m in marks}

    missing: list[str] = []
    earned = Decimal(0)
    applicable = Decimal(0)

    for component in components:
        mark = by_component.get(component.id)

        if mark is None or mark.special_code == "INCOMPLETE":
            # An optional component nobody marked simply does not apply.
            if component.is_required:
                missing.append(component.code)
            continue

        if mark.special_code == "EXEMPT":
            continue

        applicable += component.weight_percent

        if mark.special_code == "ABSENT":
            continue

        earned += (mark.raw_score or Decimal(0)) / component.max_raw_score * component.weight_percent

    if missing:
        return Incomplete(tuple(missing))
    if applicable == 0:
        return FullyExempt()

    # Re-normalise. With no exemptions ``applicable`` is 100 and this is a
    # no-op, which is the case that must not drift.
    total = earned / applicable * HUNDRED

    # Rounded BEFORE grading, so the number that picks the band is the number
    # printed on the report card. Rounding after would let a 79.4 display as
    # 79 and still be graded as an 80.
    rounded = round_half_up(total, score_decimals)
    return Total(min(max(rounded, Decimal(0)), HUNDRED))


def band_for(bands: list[Band], score: Decimal) -> Band | None:
    """The band a score falls into: the highest one whose lower bound it reaches.

    Bands carry a lower bound only, so there is nothing to fall between. The
    database refuses to activate a scale with no band at 0, which is the one
    place this lookup could otherwise return nothing.
    """
    best: Band | None = None
    for band in bands:
        if score >= band.min_score and (best is None or band.min_score > best.min_score):
            best = band
    return best


@dataclass(frozen=True, slots=True)
class Ranking:
    position: int | None
    tied: bool


def assign_positions(totals: dict[object, Decimal | None]) -> dict[object, Ranking]:
    """Standard competition ranking: 1, 2, 2, 4.

    Two pupils on 84 are second EQUAL — not second and third by whichever row
    the database returned first. ``tied`` is stored so a report card can print
    "2nd equal" rather than implying a distinction that was never earned.

    Pupils with no total are unranked rather than ranked last: an outstanding
    mark is not the same as a bad one.
    """
    result: dict[object, Ranking] = {key: Ranking(None, False) for key in totals}
    ranked = sorted(
        ((key, total) for key, total in totals.items() if total is not None),
        key=lambda item: item[1],
        reverse=True,
    )

    index = 0
    while index < len(ranked):
        score = ranked[index][1]
        group = [key for key, total in ranked if total == score]
        for key in group:
            result[key] = Ranking(index + 1, len(group) > 1)
        index += len(group)
    return result
