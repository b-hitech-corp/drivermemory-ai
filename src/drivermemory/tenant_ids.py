from __future__ import annotations

from uuid import UUID


_PREFIX = "tenant:"
_DRIVER_MARKER = ":driver:"


def scoped_driver_id(tenant_id: UUID | str, driver_id: str) -> str:
    if not driver_id:
        raise ValueError("driver_id is required")
    return f"tenant:{tenant_id}:driver:{driver_id}"


def split_scoped_driver_id(value: str) -> tuple[UUID, str]:
    if not value.startswith(_PREFIX) or _DRIVER_MARKER not in value:
        raise ValueError("Tenant-scoped driver identifier required")
    tenant_text, driver_id = value[len(_PREFIX):].split(_DRIVER_MARKER, 1)
    if not driver_id:
        raise ValueError("Tenant-scoped driver identifier is missing the external driver id")
    try:
        tenant_id = UUID(tenant_text)
    except ValueError as exc:
        raise ValueError("Invalid tenant id in scoped driver identifier") from exc
    return tenant_id, driver_id


def try_split_scoped_driver_id(value: str) -> tuple[UUID, str] | None:
    try:
        return split_scoped_driver_id(value)
    except ValueError:
        return None
