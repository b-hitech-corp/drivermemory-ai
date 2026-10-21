import gzip
import json
from uuid import uuid4

from drivermemory.raw_archive import S3RawArchive
from drivermemory.tenant_ids import scoped_driver_id


class StubS3:
    def __init__(self):
        self.objects = {}

    def put_object(self, *, Bucket, Key, Body, **_):
        self.objects[Key] = Body

    def get_paginator(self, _name):
        stub = self

        class Paginator:
            def paginate(self, *, Bucket, Prefix):
                yield {"Versions": [{"Key": k, "VersionId": "null"} for k in stub.objects if k.startswith(Prefix)]}

        return Paginator()

    def delete_objects(self, *, Bucket, Delete):
        for item in Delete["Objects"]:
            self.objects.pop(item["Key"], None)


def test_archive_writes_partitioned_gzip_and_deletes_only_that_driver():
    s3 = StubS3()
    archive = S3RawArchive("bucket", client=s3)
    tenant = uuid4()
    alice, bob = scoped_driver_id(tenant, "alice"), scoped_driver_id(tenant, "bob")
    key = archive.put_phone_trip(alice, {"trip_id": "trip-1", "samples": []})
    archive.put_phone_trip(bob, {"trip_id": "trip-2", "samples": []})
    assert key.startswith(f"raw/phone_trip_v1/tenant={tenant}/driver=alice/date=")
    assert json.loads(gzip.decompress(s3.objects[key]))["trip_id"] == "trip-1"
    assert archive.delete_driver(alice) == 1
    assert len(s3.objects) == 1


def test_archive_refuses_unsafe_identifiers():
    archive = S3RawArchive("bucket", client=StubS3())
    assert archive.put_phone_trip("not-scoped", {"trip_id": "t"}) is None
    assert archive.put_phone_trip(scoped_driver_id(uuid4(), "a"), {"trip_id": "../x"}) is None
