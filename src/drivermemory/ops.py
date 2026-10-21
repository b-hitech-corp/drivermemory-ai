"""One-off operator commands run as ECS tasks.

    python -m drivermemory.ops issue-admin-key --slug mobile-pilot --secret-id <arn>

Issues a tenant-admin API key and writes it straight to Secrets Manager so the
key never appears in container logs. Read it with:

    aws secretsmanager get-secret-value --secret-id <arn> --query SecretString --output text
"""
from __future__ import annotations

import argparse
import os

from .settings import database_url


def issue_admin_key(slug: str, secret_id: str, key_name: str) -> None:
    pepper = os.environ["DRIVERMEMORY_API_KEY_PEPPER"]
    url = database_url()
    if not url:
        raise SystemExit("PostgreSQL is not configured")
    from .postgres import PostgresTenantStore

    store = PostgresTenantStore(url, key_pepper=pepper)
    tenant = store.get_tenant_by_slug(slug) or store.create_tenant(slug=slug, name="DriverMemory Mobile Pilot", plan="pilot")
    issued = store.issue_api_key(tenant.tenant_id, name=key_name, scopes=["*"])

    import boto3

    boto3.client("secretsmanager").put_secret_value(SecretId=secret_id, SecretString=issued.token)
    print(f"Issued admin key {issued.prefix} for tenant {tenant.slug} ({tenant.tenant_id}); stored in Secrets Manager.")


def main() -> None:
    parser = argparse.ArgumentParser(prog="drivermemory.ops")
    sub = parser.add_subparsers(dest="command", required=True)
    issue = sub.add_parser("issue-admin-key")
    issue.add_argument("--slug", default="mobile-pilot")
    issue.add_argument("--secret-id", required=True)
    issue.add_argument("--key-name", default="ops-console")
    args = parser.parse_args()
    if args.command == "issue-admin-key":
        issue_admin_key(args.slug, args.secret_id, args.key_name)


if __name__ == "__main__":
    main()
