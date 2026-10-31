"""Working out a year's public holidays from their rules — schema §8, Appendix A.

Pure: rules in, dates out, so it is tested without a database.

A holiday has two dates. Its own (``actual``), and the day off (``observed``):
Christmas on a Saturday is still the 25th, but the day off is the Monday.
A rule with NEXT_FREE_WEEKDAY moves a weekend holiday to the next weekday
that is not already a holiday, so Boxing Day on the Sunday after that
Christmas is the Tuesday. Holidays are moved in date order for that reason.

ANNOUNCED holidays (the Eids, Shaqq Day) have no rule to follow: their dates
come from the announcement each year, and an administrator enters them.
"""

from __future__ import annotations

import datetime as dt
import uuid
from collections.abc import Iterable
from dataclasses import dataclass

ONE_DAY = dt.timedelta(days=1)


@dataclass(frozen=True)
class Rule:
    id: uuid.UUID
    name: str
    rule_type: str
    month: int | None = None
    day: int | None = None
    weekday: int | None = None
    nth: int | None = None
    easter_offset_days: int | None = None
    weekend_substitution: str = "NONE"
    midweek_relocation_possible: bool = False


@dataclass(frozen=True)
class Worked:
    rule_id: uuid.UUID
    name: str
    actual: dt.date
    observed: dt.date
    #: Tuesday to Thursday under a rule the President may move: the date
    #: stands until an administrator confirms it, and still blocks meanwhile.
    provisional: bool


def easter(year: int) -> dt.date:
    """Easter Sunday in the Gregorian calendar (the anonymous computus)."""
    a = year % 19
    b, c = divmod(year, 100)
    d, e = divmod(b, 4)
    f = (b + 8) // 25
    g = (b - f + 1) // 3
    h = (19 * a + b - d - g + 15) % 30
    i, k = divmod(c, 4)
    l = (32 + 2 * e + 2 * i - h - k) % 7
    m = (a + 11 * h + 22 * l) // 451
    month, day = divmod(h + l - 7 * m + 114, 31)
    return dt.date(year, month, day + 1)


def _nth_weekday(year: int, month: int, weekday: int, nth: int) -> dt.date | None:
    """The nth ISO weekday of a month, or the last when nth is -1."""
    if nth == -1:
        last = dt.date(year + month // 12, month % 12 + 1, 1) - ONE_DAY
        return last - dt.timedelta(days=(last.isoweekday() - weekday) % 7)
    first = dt.date(year, month, 1)
    found = first + dt.timedelta(days=(weekday - first.isoweekday()) % 7 + 7 * (nth - 1))
    return found if found.month == month else None


def actual_date(rule: Rule, year: int) -> dt.date | None:
    """The holiday's own date that year; None for an announced one, or a
    date the year does not have (29 February)."""
    if rule.rule_type == "FIXED_DATE":
        try:
            return dt.date(year, rule.month, rule.day)
        except ValueError:
            return None
    if rule.rule_type == "NTH_WEEKDAY_OF_MONTH":
        return _nth_weekday(year, rule.month, rule.weekday, rule.nth)
    if rule.rule_type == "EASTER_OFFSET":
        return easter(year) + dt.timedelta(days=rule.easter_offset_days)
    return None


def work_out(rules: Iterable[Rule], year: int, taken: Iterable[dt.date] = ()) -> list[Worked]:
    """The year's holidays from these rules, in date order.

    ``taken``: days off already decided (an Eid entered, a date confirmed),
    which a weekend holiday is not moved onto.
    """
    dated = sorted(
        ((day, rule) for rule in rules if (day := actual_date(rule, year)) is not None),
        key=lambda pair: (pair[0], pair[1].name),
    )
    busy = set(taken) | {day for day, _ in dated if day.isoweekday() <= 5}
    worked = []
    for day, rule in dated:
        observed = day
        if day.isoweekday() > 5 and rule.weekend_substitution == "NEXT_FREE_WEEKDAY":
            observed = day + ONE_DAY
            while observed.isoweekday() > 5 or observed in busy:
                observed += ONE_DAY
            busy.add(observed)
        worked.append(
            Worked(
                rule_id=rule.id,
                name=rule.name,
                actual=day,
                observed=observed,
                provisional=rule.midweek_relocation_possible and observed.isoweekday() in (2, 3, 4),
            )
        )
    return worked
