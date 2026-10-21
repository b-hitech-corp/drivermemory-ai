from __future__ import annotations

import os
from pathlib import Path

import psycopg

from drivermemory.settings import database_url as _database_url

MIGRATION_LOCK_ID = 7_242_026


def main() -> None:
    database_url = _database_url()
    if not database_url:
        raise RuntimeError("DRIVERMEMORY_DATABASE_URL or DRIVERMEMORY_DB_HOST is required to run migrations")

    migration_dir = Path(os.getenv("DRIVERMEMORY_MIGRATIONS_DIR", "/app/migrations"))
    migrations = sorted(migration_dir.glob("*.sql"))
    if not migrations:
        raise RuntimeError(f"No SQL migrations found in {migration_dir}")

    print(f"Running {len(migrations)} DriverMemory migration(s) from {migration_dir}")
    with psycopg.connect(database_url, autocommit=True, prepare_threshold=None) as connection:
        # Several API tasks can start at once; only one applies migrations at a time.
        connection.execute("SELECT pg_advisory_lock(%s)", (MIGRATION_LOCK_ID,))
        for migration in migrations:
            print(f"Applying {migration.name}...")
            connection.execute(migration.read_text(encoding="utf-8"), prepare=False)
            print(f"Applied {migration.name}")

    print("DriverMemory database migrations complete")


if __name__ == "__main__":
    main()
