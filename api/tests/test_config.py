"""Choosing the database: the hosted one, or this machine's when asked."""

from __future__ import annotations

import pytest
from pydantic import ValidationError

from app.config import Settings

BASE = {
    "database_url": "postgresql://u:p@hosted.example.com:5432/postgres",
    "jwt_access_secret": "a" * 32,
    "jwt_refresh_secret": "b" * 32,
    "code_hash_pepper": "c" * 16,
    "encryption_key": "e" * 32,
    "opaque_ref_secret": "o" * 32,
}


def settings(**overrides) -> Settings:
    return Settings(_env_file=None, **{**BASE, **overrides})  # type: ignore[call-arg]


def test_uses_database_url_by_default():
    assert settings(local_database_url="postgresql://u:p@localhost:5433/sms").database_name == (
        "postgres"
    )


def test_local_mode_uses_the_local_database():
    chosen = settings(sms_database="local", local_database_url="postgresql://u:p@localhost:5433/sms")
    assert chosen.database_url == "postgresql://u:p@localhost:5433/sms"


def test_local_mode_refuses_a_database_that_is_not_local():
    with pytest.raises(ValidationError, match="must be on this machine"):
        settings(sms_database="local", local_database_url="postgresql://u:p@db.example.com/sms")


def test_local_mode_needs_a_local_url():
    with pytest.raises(ValidationError, match="needs LOCAL_DATABASE_URL"):
        settings(sms_database="local")
