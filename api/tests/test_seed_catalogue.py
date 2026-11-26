"""The seed writes the permission catalogue the API checks against.

FastAPI is the only API; its catalogue is ``app/auth/permissions.py``. The
database is seeded from ``backend/prisma/permission-catalogue.ts`` (the seed
is a Prisma script). The two must agree entry for entry, or the API would
check permissions the database never received, or grant ones it never
checks. This compares them: codes, modules, the roles each may be granted to,
the two-factor flags, and every default grant.
"""

from __future__ import annotations

import re
from pathlib import Path

from app.auth.permissions import DEFAULT_ROLE_GRANTS, PERMISSION_CATALOGUE

SEED = Path(__file__).resolve().parents[2] / "backend" / "prisma" / "permission-catalogue.ts"


def _seed() -> str:
    return SEED.read_text(encoding="utf-8")


def _role_groups(text: str) -> dict[str, list[str]]:
    """`const ADMINS: BaseRole[] = ['SUPERADMIN', 'ADMIN'];` and the like."""
    return {
        name: re.findall(r"'([A-Z]+)'", roles)
        for name, roles in re.findall(r"const (\w+): BaseRole\[\] = \[([^\]]*)\];", text)
    }


def _seed_entries(text: str) -> dict[str, dict]:
    groups = _role_groups(text)
    entries = {}
    for body in re.findall(r"\{ code: (.*?) \},?\n", text):
        code = re.match(r"'([a-z_.]+)'", body).group(1)
        roles = re.search(r"allowedBaseRoles: (\w+|\[[^\]]*\])", body).group(1)
        entries[code] = {
            "module": re.search(r"module: '([a-z_]+)'", body).group(1),
            "roles": sorted(groups[roles] if roles in groups else re.findall(r"'([A-Z]+)'", roles)),
            "step_up": "requiresStepUp: true" in body,
            "financial": "isFinancial: true" in body,
        }
    return entries


def test_every_permission_is_seeded_as_the_api_defines_it():
    seeded = _seed_entries(_seed())
    api = {
        d.code: {
            "module": d.module,
            "roles": sorted(str(r) for r in d.allowed_base_roles),
            "step_up": bool(d.requires_step_up),
            "financial": bool(getattr(d, "is_financial", False)),
        }
        for d in PERMISSION_CATALOGUE
    }
    assert len(seeded) == len(api) > 90
    assert seeded == api


def test_every_default_grant_is_seeded():
    grants = _seed()[_seed().index("export const DEFAULT_ROLE_GRANTS"):]
    for role, expected in DEFAULT_ROLE_GRANTS.items():
        block = re.search(rf"\n  {role}: \[(.*?)\n  \]", grants, re.S)
        assert block, f"{role} has no grants in the seed"
        seeded = sorted(re.findall(r"\['([a-z_.]+)', '([A-Z_]+)'\]", block.group(1)))
        assert seeded == sorted((code, str(condition)) for code, condition in expected), role
