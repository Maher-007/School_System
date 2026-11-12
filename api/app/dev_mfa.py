"""Two-factor for the DEVELOPMENT accounts. Never for real ones.

    python -m app.dev_mfa code     the code to type right now
    python -m app.dev_mfa enrol    gives the dev superadmin and admin the published secret

``enrol`` writes to whichever database the API would use (set
SMS_DATABASE=local for the Docker one), and refuses to run in production.
Production also refuses to START while a dev account can sign in, so the
published secret is no more a back door than the published passwords.
"""

from __future__ import annotations

import asyncio
import datetime as dt
import sys
import time

from sqlalchemy import select

from app.auth import mfa, totp
from app.common import crypto
from app.common.dev_accounts import DEV_MFA_PHONES, DEV_TOTP_SECRET
from app.config import get_settings
from app.db import dispose_engine, get_sessionmaker
from app.models.enums import MfaFactorType
from app.models.identity import MfaFactor, User


def code() -> None:
    now = time.time()
    # Accepted until the app has moved on and two minutes more.
    left = totp.STEP_SECONDS - int(now % totp.STEP_SECONDS) + totp.ACCEPTED_FOR_SECONDS
    print(f"{totp.code_at(DEV_TOTP_SECRET, totp.current_step(now))}  (works for {left // 60} min {left % 60} s, once)")


async def enrol() -> None:
    if get_settings().is_production:
        sys.exit("Refusing: this is for development accounts, and this is production.")
    async with get_sessionmaker()() as session:
        for phone in DEV_MFA_PHONES:
            user = await session.scalar(
                select(User).where(User.mobile_e164 == phone, User.deleted_at.is_(None))
            )
            if user is None:
                print(f"{phone}: no such account here (run the dev seed first)")
                continue
            if await mfa.live_factors(session, user.id):
                print(f"{phone}: already has an authenticator app")
                continue
            now = dt.datetime.now(dt.UTC)
            session.add(
                MfaFactor(
                    user_id=user.id,
                    type=MfaFactorType.TOTP,
                    label="Authenticator app (development)",
                    totp_secret_enc=crypto.encrypt(
                        DEV_TOTP_SECRET.encode(), context=f"mfa_factors.totp_secret_enc:{user.id}"
                    ),
                    totp_key_version=crypto.current_version(),
                    verified_at=now,
                )
            )
            user.mfa_enabled = True
            print(f"{phone}: authenticator app set up")
        await session.commit()
    await dispose_engine()


if __name__ == "__main__":
    command = sys.argv[1] if len(sys.argv) > 1 else "code"
    if command == "code":
        code()
    elif command == "enrol":
        asyncio.run(enrol())
    else:
        sys.exit(__doc__)
