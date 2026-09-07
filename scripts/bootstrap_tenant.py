from __future__ import annotations

import argparse
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / "src"
if str(SRC) not in sys.path:
    sys.path.insert(0, str(SRC))

from drivermemory.tenancy import TenantStore


def _store(pepper: str):
    database_url = os.getenv("DRIVERMEMORY_DATABASE_URL", "").strip()
    if database_url:
        from drivermemory.postgres import PostgresTenantStore
        return PostgresTenantStore(database_url, key_pepper=pepper)
    db_path = Path(os.getenv("DRIVERMEMORY_CONTROL_DB_PATH", "data/drivermemory-control.sqlite3"))
    return TenantStore(db_path, key_pepper=pepper)


def main() -> None:
    parser = argparse.ArgumentParser(description="Create a DriverMemory SaaS tenant and initial admin API key")
    parser.add_argument("--slug", required=True)
    parser.add_argument("--name", required=True)
    parser.add_argument("--plan", default="pilot", choices=["pilot", "starter", "growth", "enterprise"])
    parser.add_argument("--key-name", default="initial-admin")
    args = parser.parse_args()

    pepper = os.getenv("DRIVERMEMORY_API_KEY_PEPPER")
    if not pepper:
        raise SystemExit("DRIVERMEMORY_API_KEY_PEPPER must be set")

    store = _store(pepper)
    existing = store.get_tenant_by_slug(args.slug)
    tenant = existing or store.create_tenant(slug=args.slug, name=args.name, plan=args.plan)
    issued = store.issue_api_key(tenant.tenant_id, name=args.key_name, scopes=["*"])

    print(f"tenant_id={tenant.tenant_id}")
    print(f"tenant_slug={tenant.slug}")
    print(f"api_key={issued.token}")
    print("Store the API key now. Only its HMAC digest is persisted.")


if __name__ == "__main__":
    main()
