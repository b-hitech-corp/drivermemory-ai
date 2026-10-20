"""Optional raw evidence archive for accepted phone-trip uploads (S3).

The canonical telemetry in PostgreSQL is the source of truth for profiles.
The raw archive keeps the original sanitized upload so trips can be
re-normalized when the phone normalizer improves. The phone sync payload
contains no route coordinates, IMU axes, clip data or annotations.
"""
from __future__ import annotations

import gzip
import json
import logging
import os
import re
from datetime import datetime, timezone
from typing import Any, Protocol

from .tenant_ids import try_split_scoped_driver_id

log = logging.getLogger("drivermemory.raw_archive")
_SAFE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$")


class RawArchive(Protocol):
    def put_phone_trip(self, scoped_driver_id: str, trip: dict[str, Any]) -> str | None: ...
    def delete_driver(self, scoped_driver_id: str) -> int: ...


def _driver_prefix(scoped_driver_id: str) -> str | None:
    parts = try_split_scoped_driver_id(scoped_driver_id)
    if parts is None:
        return None
    tenant_id, driver_id = parts
    if not _SAFE.fullmatch(driver_id):
        return None
    return f"raw/phone_trip_v1/tenant={tenant_id}/driver={driver_id}/"


class S3RawArchive:
    def __init__(self, bucket: str, client=None) -> None:
        if client is None:
            import boto3
            client = boto3.client("s3")
        self.bucket = bucket
        self.client = client

    def put_phone_trip(self, scoped_driver_id: str, trip: dict[str, Any]) -> str | None:
        prefix = _driver_prefix(scoped_driver_id)
        trip_id = str(trip.get("trip_id", ""))
        if prefix is None or not _SAFE.fullmatch(trip_id):
            return None
        now = datetime.now(timezone.utc)
        key = f"{prefix}date={now:%Y-%m-%d}/{trip_id}.json.gz"
        body = gzip.compress(json.dumps(trip, separators=(",", ":"), sort_keys=True).encode("utf-8"))
        try:
            self.client.put_object(
                Bucket=self.bucket,
                Key=key,
                Body=body,
                ContentType="application/json",
                ContentEncoding="gzip",
                ServerSideEncryption="aws:kms",
            )
        except Exception:  # Archive is best effort; canonical ingest already succeeded.
            log.exception("raw phone-trip archive failed")
            return None
        return key

    def delete_driver(self, scoped_driver_id: str) -> int:
        prefix = _driver_prefix(scoped_driver_id)
        if prefix is None:
            return 0
        deleted = 0
        paginator = self.client.get_paginator("list_object_versions")
        for page in paginator.paginate(Bucket=self.bucket, Prefix=prefix):
            objects = [
                {"Key": item["Key"], "VersionId": item["VersionId"]}
                for item in page.get("Versions", []) + page.get("DeleteMarkers", [])
            ]
            for start in range(0, len(objects), 1000):
                chunk = objects[start:start + 1000]
                self.client.delete_objects(Bucket=self.bucket, Delete={"Objects": chunk, "Quiet": True})
                deleted += len(chunk)
        return deleted


def raw_archive_from_env() -> RawArchive | None:
    bucket = os.getenv("DRIVERMEMORY_RAW_BUCKET", "").strip()
    return S3RawArchive(bucket) if bucket else None
