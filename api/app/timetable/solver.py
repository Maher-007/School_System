"""The timetable generator's solver: pure Python, no database, no clock but
the time limit it is given.

WHAT IT GETS. The teaching slots of the week; the lessons each subject still
needs (its periods a week, in lessons of its session length, less what pinned
lessons already cover); what is already busy and staying (other levels'
lessons, pinned ones, anything outside a partial run); teachers' hard and
soft unavailability; the rooms.

WHAT IT DOES. Places the hardest lessons first (double periods, teachers and
classes with the most to fit), each where it breaks no hard rule and costs
least on the soft ones. A lesson with nowhere to go may push one already
placed to another place. It starts again in different orders until the time
limit, and keeps the best: the most placed, then the lowest cost.

HARD: no teacher, class or room in two places (a class's option-block
electives excepted, A18); never in a teacher's UNAVAILABLE time; a lesson
runs over consecutive teaching slots, never across a break; a room of the
required kind, big enough, when one is asked for.

SOFT (costs): the same subject twice in a day; a teacher's PREFER_NOT time;
more than the day's limit of periods for a teacher; a class's day heavier
than its others. Option-block electives are drawn to share a time. What the
best solution still bends comes back as concerns, for the reviewer.
"""

from __future__ import annotations

import random
import time
from dataclasses import dataclass, field

DAY_MINUTES = 1440


@dataclass(frozen=True)
class Slot:
    id: str
    day: int
    start: int  # minutes since midnight
    end: int
    #: Contiguous teaching slots share a run; a break starts a new one.
    run: int


@dataclass(frozen=True)
class Need:
    offering_id: str
    name: str
    classes: tuple[str, ...]
    teachers: tuple[str, ...]
    block: str | None
    #: Lesson lengths still to place, in slots: [2, 2, 1] for five periods in doubles.
    lessons: tuple[int, ...]
    room_type: str | None = None
    preferred_room: str | None = None
    size: int = 0


@dataclass(frozen=True)
class Room:
    id: str
    room_type: str
    capacity: int
    shared: bool = False


@dataclass(frozen=True)
class Busy:
    """Something already there and staying."""

    lo: int  # minutes into the week
    hi: int
    #: For a class: the option block of the lesson there, so its block mates may share the time.
    block: str | None = None


@dataclass(frozen=True)
class Placement:
    offering_id: str
    day: int
    slot_id: str
    start: int
    end: int
    room_id: str | None


@dataclass(frozen=True)
class Unplaced:
    offering_id: str
    length: int
    #: TEACHER_BUSY, CLASS_BUSY, TEACHER_UNAVAILABLE, NO_ROOM; WEEK_FULL (every
    #: time left is next to its own lessons); NO_SLOTS (no run of periods that long).
    reason: str


@dataclass(frozen=True)
class Concern:
    """A soft rule the solution bends, for whoever reviews it."""

    #: SAME_SUBJECT_TWICE_A_DAY, TEACHER_PREFERS_NOT, TEACHER_LONG_DAY
    type: str
    day: int
    offering_id: str | None = None
    teacher: str | None = None
    start: int | None = None  # minutes since midnight
    count: int = 1


@dataclass
class Problem:
    slots: list[Slot]
    needs: list[Need]
    rooms: list[Room] = field(default_factory=list)
    #: ("TEACHER" | "CLASS_GROUP" | "ROOM", id) -> what is already there.
    busy: dict[tuple[str, str], list[Busy]] = field(default_factory=dict)
    #: teacher id -> [(lo, hi, hard)]
    unavailable: dict[str, list[tuple[int, int, bool]]] = field(default_factory=dict)
    seed: int = 1
    time_limit: float = 5.0
    max_attempts: int = 40
    max_per_day: int = 6


@dataclass
class Solution:
    placements: list[Placement]
    unplaced: list[Unplaced]
    concerns: list[Concern]
    penalty: float
    attempts: int
    lessons: int

    @property
    def placed_share(self) -> float:
        return 1.0 if not self.lessons else (self.lessons - len(self.unplaced)) / self.lessons


# ── Positions ───────────────────────────────────────────────────────────────


@dataclass(frozen=True)
class _Position:
    day: int
    slot_id: str
    lo: int  # week minutes
    hi: int
    start: int  # minutes since midnight
    end: int


def _positions(slots: list[Slot], length: int) -> list[_Position]:
    """Every run of `length` consecutive teaching slots, on every day."""
    by_run: dict[tuple[int, int], list[Slot]] = {}
    for s in slots:
        by_run.setdefault((s.day, s.run), []).append(s)
    found = []
    for (day, _), run in sorted(by_run.items()):
        run.sort(key=lambda s: s.start)
        for i in range(len(run) - length + 1):
            first, last = run[i], run[i + length - 1]
            base = (day - 1) * DAY_MINUTES
            found.append(_Position(day, first.id, base + first.start, base + last.end, first.start, last.end))
    return found


def _overlaps(lo: int, hi: int, other_lo: int, other_hi: int) -> bool:
    return lo < other_hi and other_lo < hi


def _period(problem: Problem) -> int:
    """A period's length, for counting what is already there in periods."""
    return min((s.end - s.start for s in problem.slots), default=40) or 40


def _busy_periods(problem: Problem, teacher: str, day: int, period: int) -> int:
    return sum(
        max(1, (b.hi - b.lo) // period) for b in problem.busy.get(("TEACHER", teacher), ()) if b.lo // DAY_MINUTES + 1 == day
    )


# ── One attempt ─────────────────────────────────────────────────────────────


@dataclass
class _Unit:
    need: Need
    length: int


@dataclass
class _Placed:
    unit: _Unit
    pos: _Position
    room: str | None


class _Board:
    """What is taken, as an attempt goes: what was there, plus what it placed,
    indexed by teacher, class, room and day so each check looks only at its own."""

    def __init__(self, problem: Problem):
        self.p = problem
        self.period = _period(problem)
        self.placed: list[_Placed] = []
        self._by: dict[tuple[str, str], list[_Placed]] = {}
        self._on_day: dict[int, list[_Placed]] = {}

    def add(self, x: _Placed) -> None:
        self.placed.append(x)
        for key in self._keys(x):
            self._by.setdefault(key, []).append(x)
        self._on_day.setdefault(x.pos.day, []).append(x)

    def remove(self, x: _Placed) -> None:
        self.placed.remove(x)
        for key in self._keys(x):
            self._by[key].remove(x)
        self._on_day[x.pos.day].remove(x)

    @staticmethod
    def _keys(x: _Placed) -> list[tuple[str, str]]:
        n = x.unit.need
        keys = [("TEACHER", t) for t in n.teachers] + [("CLASS_GROUP", c) for c in n.classes]
        if x.room:
            keys.append(("ROOM", x.room))
        return keys

    def _taken(self, kind: str, rid: str, lo: int, hi: int, block: str | None, ignore: _Placed | None) -> bool:
        for b in self.p.busy.get((kind, rid), ()):
            if _overlaps(lo, hi, b.lo, b.hi) and not (kind == "CLASS_GROUP" and block and b.block == block):
                return True
        for x in self._by.get((kind, rid), ()):
            if x is ignore or not _overlaps(lo, hi, x.pos.lo, x.pos.hi):
                continue
            if kind == "CLASS_GROUP" and block and x.unit.need.block == block:
                continue
            return True
        return False

    def why_not(self, unit: _Unit, pos: _Position, ignore: _Placed | None = None) -> str | None:
        """None if the lesson can go there; otherwise the first hard rule it breaks."""
        n = unit.need
        for t in n.teachers:
            if any(hard and _overlaps(pos.lo, pos.hi, lo, hi) for lo, hi, hard in self.p.unavailable.get(t, ())):
                return "TEACHER_UNAVAILABLE"
            if self._taken("TEACHER", t, pos.lo, pos.hi, None, ignore):
                return "TEACHER_BUSY"
        for c in n.classes:
            if self._taken("CLASS_GROUP", c, pos.lo, pos.hi, n.block, ignore):
                return "CLASS_BUSY"
        return None

    def blocking(self, unit: _Unit, pos: _Position) -> list[_Placed]:
        """Placed lessons sharing a teacher or class with this one at that time."""
        n = unit.need
        found: list[_Placed] = []
        for key in [("TEACHER", t) for t in n.teachers] + [("CLASS_GROUP", c) for c in n.classes]:
            for x in self._by.get(key, ()):
                if x not in found and _overlaps(pos.lo, pos.hi, x.pos.lo, x.pos.hi):
                    found.append(x)
        return found

    def own_there(self, unit: _Unit, pos: _Position) -> bool:
        n = unit.need
        return any(
            x.unit.need.offering_id == n.offering_id and _overlaps(pos.lo, pos.hi, x.pos.lo, x.pos.hi)
            for key in [("TEACHER", t) for t in n.teachers] + [("CLASS_GROUP", c) for c in n.classes]
            for x in self._by.get(key, ())
        )

    def room_for(self, unit: _Unit, pos: _Position, ignore: _Placed | None = None) -> tuple[bool, str | None]:
        """(possible, room). No room asked for and none preferred: no room, which is fine."""
        n = unit.need
        wanted = [r for r in self.p.rooms if r.id == n.preferred_room]
        if n.room_type:
            wanted += sorted(
                (r for r in self.p.rooms if r.room_type == n.room_type and r.capacity >= n.size and r.id != n.preferred_room),
                key=lambda r: r.capacity,
            )
        for r in wanted:
            if r.capacity < n.size:
                continue
            if r.shared or not self._taken("ROOM", r.id, pos.lo, pos.hi, None, ignore):
                return True, r.id
        if n.room_type:
            return False, None
        return True, None

    def cost(self, unit: _Unit, pos: _Position, rng: random.Random) -> float:
        n = unit.need
        cost = rng.random() * 0.1
        today = self._on_day.get(pos.day, ())
        if any(x.unit.need.offering_id == n.offering_id for x in today):
            cost += 10
        for t in n.teachers:
            if any(not hard and _overlaps(pos.lo, pos.hi, lo, hi) for lo, hi, hard in self.p.unavailable.get(t, ())):
                cost += 5
            load = sum(x.unit.length for x in self._by.get(("TEACHER", t), ()) if x.pos.day == pos.day)
            load += _busy_periods(self.p, t, pos.day, self.period)
            if load + unit.length > self.p.max_per_day:
                cost += 4
        for c in n.classes:
            cost += 0.5 * sum(x.unit.length for x in self._by.get(("CLASS_GROUP", c), ()) if x.pos.day == pos.day)
        if n.block:
            for c in n.classes:
                if any(x.unit.need.block == n.block and x.pos.lo == pos.lo for x in self._by.get(("CLASS_GROUP", c), ())):
                    cost -= 3
                    break
        return cost


def _attempt(problem: Problem, units: list[_Unit], rng: random.Random, positions: dict[int, list[_Position]]):
    board = _Board(problem)
    unplaced: list[Unplaced] = []
    for unit in units:
        best: tuple[float, _Position, str | None] | None = None
        reasons: dict[str, int] = {}
        for pos in positions.get(unit.length, []):
            why = board.why_not(unit, pos)
            if why in ("TEACHER_BUSY", "CLASS_BUSY") and board.own_there(unit, pos):
                # Taken by the subject's own lessons: says nothing about why.
                why = "WEEK_FULL"
            if why is None:
                ok, room = board.room_for(unit, pos)
                if not ok:
                    why = "NO_ROOM"
            if why is not None:
                reasons[why] = reasons.get(why, 0) + 1
                continue
            cost = board.cost(unit, pos, rng)
            if best is None or cost < best[0]:
                best = (cost, pos, room)
        if best is not None:
            board.add(_Placed(unit, best[1], best[2]))
            continue
        if _repair(board, unit, positions, rng):
            continue
        telling = {k: v for k, v in reasons.items() if k != "WEEK_FULL"}
        reason = max(telling, key=telling.get) if telling else "WEEK_FULL" if reasons else "NO_SLOTS"
        unplaced.append(Unplaced(unit.need.offering_id, unit.length, reason))
    return board, unplaced


def _repair(board: _Board, unit: _Unit, positions: dict[int, list[_Position]], rng: random.Random) -> bool:
    """Moves one placed lesson out of the way, if that lets this one in."""
    candidates = positions.get(unit.length, [])[:]
    rng.shuffle(candidates)
    for pos in candidates:
        blockers = board.blocking(unit, pos)
        if len(blockers) != 1:
            continue
        blocker = blockers[0]
        board.remove(blocker)
        ok, room = board.room_for(unit, pos)
        if board.why_not(unit, pos) is None and ok:
            mine = _Placed(unit, pos, room)
            board.add(mine)
            for other in positions.get(blocker.unit.length, []):
                if board.why_not(blocker.unit, other) is None:
                    fits, other_room = board.room_for(blocker.unit, other)
                    if fits:
                        board.add(_Placed(blocker.unit, other, other_room))
                        return True
            board.remove(mine)
        board.add(blocker)
    return False


def _total_cost(problem: Problem, board: _Board, rng: random.Random) -> float:
    """Each lesson's cost as if placed in order, so solutions compare fairly."""
    total = 0.0
    replay = _Board(problem)
    for x in board.placed:
        total += replay.cost(x.unit, x.pos, rng) - 0.05
        replay.add(x)
    return total


def _concerns(problem: Problem, board: _Board) -> list[Concern]:
    found: list[Concern] = []
    lessons: dict[tuple[str, int], int] = {}
    load: dict[tuple[str, int], int] = {}
    for x in sorted(board.placed, key=lambda x: x.pos.lo):
        n = x.unit.need
        lessons[(n.offering_id, x.pos.day)] = lessons.get((n.offering_id, x.pos.day), 0) + 1
        for t in n.teachers:
            load[(t, x.pos.day)] = load.get((t, x.pos.day), 0) + x.unit.length
            if any(not hard and _overlaps(x.pos.lo, x.pos.hi, lo, hi) for lo, hi, hard in problem.unavailable.get(t, ())):
                found.append(Concern("TEACHER_PREFERS_NOT", x.pos.day, n.offering_id, t, x.pos.start))
    for (offering, day), count in sorted(lessons.items(), key=lambda kv: (kv[0][1], kv[0][0])):
        if count > 1:
            found.append(Concern("SAME_SUBJECT_TWICE_A_DAY", day, offering, count=count))
    for (teacher, day), periods in sorted(load.items(), key=lambda kv: (kv[0][1], kv[0][0])):
        periods += _busy_periods(problem, teacher, day, board.period)
        if periods > problem.max_per_day:
            found.append(Concern("TEACHER_LONG_DAY", day, teacher=teacher, count=periods))
    return found


def solve(problem: Problem) -> Solution:
    rng = random.Random(problem.seed)
    lengths = {length for n in problem.needs for length in n.lessons}
    positions = {length: _positions(problem.slots, length) for length in lengths}
    teacher_load: dict[str, int] = {}
    class_load: dict[str, int] = {}
    for n in problem.needs:
        for t in n.teachers:
            teacher_load[t] = teacher_load.get(t, 0) + sum(n.lessons)
        for c in n.classes:
            class_load[c] = class_load.get(c, 0) + sum(n.lessons)
    units = [_Unit(n, length) for n in problem.needs for length in n.lessons]
    lessons = len(units)

    started = time.monotonic()
    best: tuple[int, float, _Board, list[Unplaced]] | None = None
    attempts = 0
    while attempts < problem.max_attempts:
        attempts += 1
        order = units[:]
        rng.shuffle(order)
        # The hardest first: long lessons, then busy teachers and classes; shuffled within.
        order.sort(
            key=lambda u: (
                -u.length,
                -max((teacher_load.get(t, 0) for t in u.need.teachers), default=0),
                -max((class_load.get(c, 0) for c in u.need.classes), default=0),
            )
        )
        if attempts > 1:
            # Later attempts loosen the order, so a different one gets a chance.
            for i in range(len(order) - 1):
                if rng.random() < 0.3:
                    order[i], order[i + 1] = order[i + 1], order[i]
        board, unplaced = _attempt(problem, order, rng, positions)
        score = (len(unplaced), _total_cost(problem, board, random.Random(0)))
        if best is None or score < (best[0], best[1]):
            best = (score[0], score[1], board, unplaced)
        if best[0] == 0 and attempts >= 8:
            break
        if time.monotonic() - started > problem.time_limit:
            break

    assert best is not None
    _, penalty, board, unplaced = best
    return Solution(
        placements=[
            Placement(x.unit.need.offering_id, x.pos.day, x.pos.slot_id, x.pos.start, x.pos.end, x.room)
            for x in sorted(board.placed, key=lambda x: (x.pos.lo, x.unit.need.offering_id))
        ],
        unplaced=unplaced,
        concerns=_concerns(problem, board),
        penalty=round(penalty, 2),
        attempts=attempts,
        lessons=lessons,
    )


def lesson_lengths(periods: int, session_length: int) -> tuple[int, ...]:
    """Five periods in doubles: (2, 2, 1). Nothing left: ()."""
    if periods <= 0:
        return ()
    full, rest = divmod(periods, max(session_length, 1))
    return tuple([session_length] * full + ([rest] if rest else []))
