"""The development accounts, so production can refuse to run with them.

backend/prisma/dev-accounts.ts creates four accounts whose passwords are in
the repository and printed by the start script. That is the point of them on
a developer's machine and a back door anywhere else: anybody who has read the
repository can sign in as the superadmin.

Production startup calls ``still_working`` and refuses to start while any of
them can sign in. It tests the PASSWORD, not just the phone number, so the
check passes once the accounts are removed or their passwords changed.
"""

from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth import hashing
from app.models.identity import User

#: (phone, password) exactly as dev-accounts.ts creates them.
DEV_ACCOUNTS: tuple[tuple[str, str], ...] = (
    ("+233200000001", "DevSuperadmin!2026"),
    ("+233200000002", "DevAdmin!2026"),
    ("+233200000003", "DevTeacher!2026"),
    ("+233200000004", "DevParent!2026"),
)

#: The superadmin and admin roles need two-factor sign-in, so their dev
#: accounts have an authenticator app, with this secret: published, like the
#: passwords, and for the same reason. ``python -m app.dev_mfa code`` (or
#: scripts\dev-code.cmd) prints the code to type; or add the secret to an
#: authenticator app. ``python -m app.dev_mfa enrol`` sets it up.
DEV_TOTP_SECRET = "LRASLZXFGVZIR2SQJYG73JNC3GNK6YUE"
DEV_MFA_PHONES: tuple[str, ...] = ("+233200000001", "+233200000002")


async def still_working(session: AsyncSession) -> list[str]:
    """The phone numbers of dev accounts that would accept their published password."""
    working = []
    for phone, password in DEV_ACCOUNTS:
        user = await session.scalar(
            select(User).where(User.mobile_e164 == phone, User.deleted_at.is_(None))
        )
        if user is not None and user.password_hash is not None:
            if await hashing.verify_password_async(user.password_hash, password):
                working.append(phone)
    return working
