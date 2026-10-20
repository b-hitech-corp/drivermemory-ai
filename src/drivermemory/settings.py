"""Runtime settings shared by the API, migrations and AWS deployment."""
from __future__ import annotations

import os
from urllib.parse import quote


def database_url() -> str:
    """Return the PostgreSQL URL, or "" for local SQLite.

    `DRIVERMEMORY_DATABASE_URL` wins. On AWS the URL is assembled from the
    individual fields that ECS injects from the RDS-managed Secrets Manager
    secret, so the password never appears in task definitions or logs.
    """
    explicit = os.getenv("DRIVERMEMORY_DATABASE_URL", "").strip()
    if explicit:
        return explicit
    host = os.getenv("DRIVERMEMORY_DB_HOST", "").strip()
    if not host:
        return ""
    user = quote(os.getenv("DRIVERMEMORY_DB_USER", "drivermemory"), safe="")
    password = quote(os.getenv("DRIVERMEMORY_DB_PASSWORD", ""), safe="")
    port = os.getenv("DRIVERMEMORY_DB_PORT", "5432").strip() or "5432"
    name = quote(os.getenv("DRIVERMEMORY_DB_NAME", "drivermemory"), safe="")
    sslmode = os.getenv("DRIVERMEMORY_DB_SSLMODE", "require").strip() or "require"
    return f"postgresql://{user}:{password}@{host}:{port}/{name}?sslmode={sslmode}"
