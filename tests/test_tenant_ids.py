from __future__ import annotations

from uuid import uuid4
import pytest
from drivermemory.tenant_ids import scoped_driver_id, split_scoped_driver_id


def test_scoped_driver_id_round_trip():
    tenant_id = uuid4()
    value = scoped_driver_id(tenant_id, "driver:with:colons")
    parsed_tenant, driver_id = split_scoped_driver_id(value)
    assert parsed_tenant == tenant_id
    assert driver_id == "driver:with:colons"


def test_unscoped_driver_id_is_rejected():
    with pytest.raises(ValueError):
        split_scoped_driver_id("driver-1")
