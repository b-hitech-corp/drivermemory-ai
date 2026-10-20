from __future__ import annotations

import os
from pathlib import Path

import psycopg

from drivermemory.settings import database_url as _database_url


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
        for migration in migrations:
            print(f"Applying {migration.name}...")
            connection.execute(migration.read_text(encoding="utf-8"), prepare=False)
            print(f"Applied {migration.name}")

    print("DriverMemory database migrations complete")


if __name__ == "__main__":
    main()
