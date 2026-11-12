"""Environment configuration, validated at import time.

The application refuses to start on a missing or malformed setting rather than
failing later on the first request that needs it. A server that boots and then
500s on sign-in is harder to diagnose than one that never boots.

Reads the SAME ``.env`` at the repository root that the Node application uses,
so both stacks point at one database during the changeover and cannot drift
apart over a copied value. The field names below match that file exactly.
"""

from __future__ import annotations

import re
from functools import lru_cache
from pathlib import Path
from typing import Literal
from urllib.parse import urlsplit

from pydantic import Field, field_validator, model_validator
from dotenv import dotenv_values
from pydantic_settings import BaseSettings, SettingsConfigDict

REPO_ROOT = Path(__file__).resolve().parents[2]

_DURATION = re.compile(r"^(\d+)([smhd])$")
_ORIGIN = re.compile(r"https?://[A-Za-z0-9.-]+(:\d{1,5})?")
#: Words that mark a value as an example rather than a secret.
_PLACEHOLDER_MARKERS = (
    "dev_only", "change-me", "change_me", "changeme", "replace-me", "example", "placeholder",
)
_UNIT_SECONDS = {"s": 1, "m": 60, "h": 3600, "d": 86_400}


def parse_duration(value: str) -> int:
    """Turns ``10m`` or ``30d`` into seconds.

    The .env carries the durations in the shorthand the Node application uses.
    Reading them rather than hardcoding the numbers means the two stacks cannot
    disagree about how long a token lives.
    """
    match = _DURATION.match(value.strip())
    if not match:
        raise ValueError(f"Cannot read {value!r} as a duration; use a form like 10m or 30d.")
    amount, unit = match.groups()
    return int(amount) * _UNIT_SECONDS[unit]


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=REPO_ROOT / ".env",
        env_file_encoding="utf-8",
        extra="ignore",
        case_sensitive=False,
    )

    # ── Runtime ──────────────────────────────────────────────────────────────
    node_env: Literal["development", "test", "production"] = "development"
    log_level: Literal["trace", "debug", "info", "warn", "error", "fatal"] = "info"

    # Deliberately NOT bound to PORT, which the Node application already owns.
    # Both stacks run side by side during the changeover, and sharing a port
    # would mean whichever booted second failed silently.
    api_port: int = 3001

    # ── Data stores ──────────────────────────────────────────────────────────
    database_url: str
    redis_url: str = "redis://localhost:6379"

    #: The database in this machine's Docker, used INSTEAD of DATABASE_URL when
    #: SMS_DATABASE=local. That is what the start script's -Local switch sets,
    #: for when the hosted database is paused or unreachable.
    local_database_url: str | None = None
    sms_database: Literal["default", "local"] = "default"

    # ── Tokens ───────────────────────────────────────────────────────────────
    # The same secrets the Node application signs with, so a token issued by
    # either stack is accepted by the other while both are running.
    jwt_access_secret: str = Field(min_length=32)
    jwt_refresh_secret: str = Field(min_length=32)
    jwt_access_ttl: str = "10m"
    jwt_refresh_ttl: str = "30d"

    # ── Hashing ──────────────────────────────────────────────────────────────
    # A server-side pepper, so a stolen database alone cannot verify a short
    # code by brute force (schema §4).
    code_hash_pepper: str = Field(min_length=16)

    # ── Encryption ───────────────────────────────────────────────────────────
    #: Key material for secrets the database must be able to READ back, which
    #: hashing cannot do: TOTP secrets now, payment gateway credentials later.
    #: Any long random string; the AES-256 key is derived from it per version.
    encryption_key: str = Field(min_length=32)
    #: Recorded on each encrypted value, so the key can be rotated later.
    encryption_key_version: int = Field(default=1, ge=1, le=32767)
    #: Signs the references parents and pupils are given instead of internal
    #: ids (decision E1). Changing it breaks old links and nothing else.
    opaque_ref_secret: str = Field(min_length=32)

    institution_timezone: str = "Africa/Accra"
    #: The school's website and the admin dashboard, as run locally.
    cors_origins: str = "http://localhost:5190,http://localhost:5191"

    # ── Online payments (D3: Paystack) ───────────────────────────────────────
    #: sk_test_… or sk_live_…. Empty: paying online is switched off, and the
    #: webhook refuses every delivery as unsigned.
    paystack_secret_key: str = ""
    #: Only if webhooks are signed with something other than the secret key.
    paystack_webhook_secret: str = ""
    paystack_base_url: str = "https://api.paystack.co"
    #: The web app's address, as payers reach it. The gateway sends them back
    #: through the API (same origin, /api/v1/payments/return) and then here.
    public_app_url: str = "http://localhost:5190"
    #: The gateway needs an email for every payer. A parent without one is
    #: given <their number>@<this domain>; empty means they must have one.
    payment_email_domain: str = ""

    #: Off only in the test suite, which signs in hundreds of times a minute
    #: from one address. The rate-limit tests switch it back on.
    rate_limit_enabled: bool = True

    @field_validator("database_url")
    @classmethod
    def _must_be_postgres(cls, value: str) -> str:
        if not value.startswith(("postgres://", "postgresql://", "postgresql+asyncpg://")):
            raise ValueError("DATABASE_URL must be a PostgreSQL connection string.")
        return value

    @field_validator("cors_origins")
    @classmethod
    def _exact_origins_only(cls, value: str) -> str:
        """Each origin spelled out exactly; never a wildcard.

        Credentials are allowed (the refresh cookie needs them), and with
        credentials on, Starlette answers ``*`` by echoing whatever origin
        asked. Any website could then call /auth/refresh from a signed-in
        user's browser and read the access token it returns.
        """
        for origin in (o.strip() for o in value.split(",") if o.strip()):
            if not _ORIGIN.fullmatch(origin):
                raise ValueError(
                    f"CORS_ORIGINS entry {origin!r} must be a scheme and host such as "
                    "https://school.example.com, with no path and no wildcard."
                )
        return value

    def insecure_secrets(self) -> list[str]:
        """The names of secrets still holding a published value.

        A secret copied from .env.example is known to everyone who can read
        the repository: they could sign their own access tokens. Compared by
        value, so no secret is ever written into this file.
        """
        example_path = REPO_ROOT / ".env.example"
        published = dotenv_values(example_path) if example_path.exists() else {}
        found = []
        for env_name, value in (
            ("JWT_ACCESS_SECRET", self.jwt_access_secret),
            ("JWT_REFRESH_SECRET", self.jwt_refresh_secret),
            ("CODE_HASH_PEPPER", self.code_hash_pepper),
            ("ENCRYPTION_KEY", self.encryption_key),
            ("OPAQUE_REF_SECRET", self.opaque_ref_secret),
        ):
            lowered = value.lower()
            if value == published.get(env_name) or any(m in lowered for m in _PLACEHOLDER_MARKERS):
                found.append(env_name)
        return found

    @property
    def docs_enabled(self) -> bool:
        """Interactive docs everywhere but production.

        The docs list every route and every field; in production that is a
        map handed to whoever asks.
        """
        return not self.is_production

    @model_validator(mode="after")
    def _choose_database(self) -> "Settings":
        """Swaps in the local database when asked to, and only a local one.

        The check on the host keeps "local" honest: a LOCAL_DATABASE_URL
        edited to point at a hosted server would otherwise be used under a
        name that says it is not.
        """
        if self.sms_database != "local":
            return self
        if not self.local_database_url:
            raise ValueError("SMS_DATABASE=local needs LOCAL_DATABASE_URL in .env.")
        host = urlsplit(self.local_database_url).hostname
        if host not in {"localhost", "127.0.0.1", "::1"}:
            raise ValueError(f"LOCAL_DATABASE_URL must be on this machine, not {host!r}.")
        self.database_url = self._must_be_postgres(self.local_database_url)
        return self

    @property
    def async_database_url(self) -> str:
        """SQLAlchemy needs the driver named; the .env carries a plain URL.

        Query parameters are stripped because asyncpg rejects the libpq-style
        ones Prisma writes into the same variable, such as ``?schema=public``.
        """
        url = self.database_url
        for prefix in ("postgresql://", "postgres://"):
            if url.startswith(prefix):
                url = "postgresql+asyncpg://" + url[len(prefix) :]
                break
        return url.split("?", 1)[0]

    @property
    def sync_database_url(self) -> str:
        """Alembic runs its migrations synchronously."""
        return self.async_database_url.replace("postgresql+asyncpg://", "postgresql://")

    @property
    def database_name(self) -> str:
        return self.async_database_url.rsplit("/", 1)[-1]

    @property
    def access_token_seconds(self) -> int:
        return parse_duration(self.jwt_access_ttl)

    @property
    def refresh_token_seconds(self) -> int:
        return parse_duration(self.jwt_refresh_ttl)

    @property
    def cors_origin_list(self) -> list[str]:
        return [o.strip() for o in self.cors_origins.split(",") if o.strip()]

    @property
    def is_production(self) -> bool:
        return self.node_env == "production"


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    return Settings()  # type: ignore[call-arg]
