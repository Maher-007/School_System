"""The Python models describe the tables the SQL migrations actually created.

The models map onto an existing schema rather than defining it, so nothing
stops them drifting from it — and drift is silent until a particular row hits
it. These two checks found real bugs when first run: ``AcademicYearStatus``
said CURRENT where the database says ACTIVE, and three enums offered values
the database would reject.
"""

from __future__ import annotations

import pytest
from sqlalchemy import Enum as SAEnum, text

from app.db import Base
from app.models import academic, attendance, calendar, finance, identity, people, reports, results, timetable

pytestmark = pytest.mark.asyncio

#: Imported for their side effect: each module registers its tables on Base.
MODEL_MODULES = (academic, attendance, calendar, finance, identity, people, reports, results, timetable)


async def test_every_mapped_column_exists_with_the_right_nullability(db):
    problems = []
    for table in Base.metadata.tables.values():
        rows = (
            await db.execute(
                text(
                    "SELECT column_name, is_nullable, column_default "
                    "FROM information_schema.columns "
                    "WHERE table_schema = 'public' AND table_name = :t"
                ),
                {"t": table.name},
            )
        ).all()
        assert rows, f"{table.name} does not exist"
        columns = {r.column_name: r for r in rows}

        for column in table.columns:
            found = columns.get(column.name)
            if found is None:
                problems.append(f"{table.name}.{column.name} is mapped but not in the table")
            elif found.is_nullable == "NO" and column.nullable and not column.primary_key:
                problems.append(f"{table.name}.{column.name} is NOT NULL but Optional in the model")

        # A required column the model leaves out makes every insert fail.
        for name, found in columns.items():
            if name not in table.columns and found.is_nullable == "NO" and found.column_default is None:
                problems.append(f"{table.name}.{name} is required but not mapped")

    assert problems == []


async def test_every_enum_has_exactly_the_database_values(db):
    enums = {
        column.type.name: column.type.enum_class
        for table in Base.metadata.tables.values()
        for column in table.columns
        if isinstance(column.type, SAEnum) and column.type.enum_class
    }
    assert len(enums) > 30

    mismatched = {}
    for pg_name, python_enum in enums.items():
        database = await db.scalar(text(f"SELECT enum_range(NULL::{pg_name})::text[]"))
        if list(database) != [member.value for member in python_enum]:
            mismatched[pg_name] = {"database": database, "python": [m.value for m in python_enum]}

    assert mismatched == {}


async def test_every_table_has_row_level_security_on(db):
    """The second lock behind the revoked grants on Supabase.

    With RLS on and no policies, Supabase's public HTTP roles read nothing
    even if a grant comes back. The API is unaffected: it connects as the
    tables' owner. A migration that adds a table must enable it too — see
    20261024090000_enable_row_level_security.
    """
    unprotected = (
        await db.scalars(
            text(
                "SELECT c.relname FROM pg_class c "
                "JOIN pg_namespace n ON n.oid = c.relnamespace "
                "WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') "
                "AND NOT c.relrowsecurity ORDER BY 1"
            )
        )
    ).all()

    assert list(unprotected) == []
