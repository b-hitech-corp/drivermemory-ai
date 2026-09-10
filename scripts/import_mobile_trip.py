#!/usr/bin/env python3
"""Review-first bridge from a phone export to the existing DriverMemory ingest API.

Defaults to a local, sanitized canonical batch. Upload requires explicit flags,
HTTPS (or explicit loopback development), an operator credential in the environment,
and a server that enforces ingestion consent. No credentials belong in the app.
"""
from __future__ import annotations

import argparse
from datetime import datetime, timezone
import json
import math
import os
from pathlib import Path
import re
import sys
from typing import Any
from urllib.error import HTTPError
from urllib.parse import quote, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener
from uuid import UUID, uuid5

SCHEMA = "drivermemory.phone-trip/1"
CONSENT_VERSION = "2026-09-09"
MAX_BYTES = 10 * 1024 * 1024


def number(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def validate_trip(t: dict) -> None:
    if not isinstance(t, dict) or t.get("schema") != SCHEMA:
        raise ValueError("Unsupported phone-trip schema")
    if not re.fullmatch(r"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-5][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}", str(t.get("trip_id", ""))):
        raise ValueError("Invalid trip UUID")
    if t.get("role") not in {"driver", "passenger", "unconfirmed"} or t.get("driving_mode") not in {"human", "driver_assist", "ads", "unknown"}:
        raise ValueError("Invalid attribution")
    if type(t.get("demo")) is not bool:
        raise ValueError("Explicit demo flag required")
    consent = t.get("consent")
    if not isinstance(consent, dict) or consent.get("telemetry") is not True or consent.get("version") != CONSENT_VERSION:
        raise ValueError("Explicit, supported telemetry consent receipt required")
    start, end = t.get("started_at_ms"), t.get("ended_at_ms")
    if not number(start) or not number(end) or not 0 <= start <= end <= 4102444800000 or end - start > 14400000:
        raise ValueError("Invalid trip time range")
    samples = t.get("samples")
    if not isinstance(samples, list) or len(samples) > 10000:
        raise ValueError("Maximum 10000 samples per trip")
    last = -1
    for s in samples:
        if not isinstance(s, dict) or not number(s.get("t_ms")) or not start <= s["t_ms"] <= end or s["t_ms"] <= last:
            raise ValueError("Samples must have unique ordered timestamps within the trip")
        last = s["t_ms"]
        for key, maximum in (("speed_mps", 85), ("accuracy_m", 10000), ("heading_deg", 359.999999)):
            v = s.get(key)
            if v is not None and (not number(v) or not 0 <= v <= maximum):
                raise ValueError(f"Invalid {key}")
        for key, maximum in (("accel_phone_mps2", 200), ("gyro_phone_rad_s", 100)):
            v = s.get(key)
            if v is not None and (not isinstance(v, dict) or any(not number(v.get(k)) or abs(v[k]) > maximum for k in ("x", "y", "z"))):
                raise ValueError(f"Invalid {key}")


def normalize_trip(t: dict, *, allow_demo: bool = False) -> dict:
    """Derive vehicle-path acceleration only from usable speed/course pairs.

    Missing lateral evidence is dropped, never filled with a fabricated zero.
    Raw phone axes are not interpreted as vehicle axes. Low-speed and invalid
    samples therefore have intentionally incomplete canonical coverage.
    """
    validate_trip(t)
    if t["demo"] and not allow_demo:
        raise ValueError("Synthetic data is blocked; use --allow-demo only for development")
    if t["role"] != "driver":
        return {"samples": []}
    namespace, out = UUID(t["trip_id"]), []
    for a, b in zip(t["samples"], t["samples"][1:]):
        dt = (b["t_ms"] - a["t_ms"]) / 1000
        if not 0.5 <= dt <= 5:
            continue
        if any(s.get("speed_mps") is None or s["speed_mps"] < 4.5 or s.get("accuracy_m") is None or s["accuracy_m"] > 20 or s.get("heading_deg") is None for s in (a, b)):
            continue
        longitudinal = (b["speed_mps"] - a["speed_mps"]) / dt
        turn = (b["heading_deg"] - a["heading_deg"] + 540) % 360 - 180
        lateral = (a["speed_mps"] + b["speed_mps"]) / 2 * math.radians(turn) / dt
        if abs(longitudinal) > 12 or abs(lateral) > 12 or abs(turn / dt) > 35:
            continue
        out.append({
            "event_id": str(uuid5(namespace, f"phone/1/{float(b['t_ms']):.6f}")),
            "timestamp": datetime.fromtimestamp(b["t_ms"] / 1000, timezone.utc).isoformat(),
            "trip_id": t["trip_id"], "vehicle_id_hash": None,
            "speed_mps": b["speed_mps"], "longitudinal_accel_mps2": longitudinal,
            "lateral_accel_mps2": lateral, "accelerator_position": None,
            "brake_active": None, "brake_pressure_normalized": None,
            "driving_mode": "unknown" if t["demo"] else t["driving_mode"],
            "road_context": "unknown", "weather_context": "unknown",
            "source": "phone_demo" if t["demo"] else "phone_gnss_pilot", "source_version": "1",
            "provenance": {"phone_schema": SCHEMA, "driver_attribution": "self_reported",
                "estimated": True, "derivation": "speed_difference_and_course_change",
                "phone_axes_used_as_vehicle_axes": False, "demo": t["demo"],
                "verified_identity": False, "consent_receipt_version": CONSENT_VERSION,
                "insurance_eligible": False},
        })
    return {"samples": out}


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise ValueError("Redirect refused: operator credentials will not be forwarded")


def check_api_url(url: str, allow_local_http: bool = False) -> str:
    p = urlsplit(url)
    local = p.hostname in {"localhost", "127.0.0.1", "::1"}
    if not p.hostname or p.username or p.password or p.query or p.fragment:
        raise ValueError("Use an API origin without credentials, query, or fragment")
    if p.path not in {"", "/"}:
        raise ValueError("Use the API origin, not a path")
    if p.scheme != "https" and not (allow_local_http and local and p.scheme == "http"):
        raise ValueError("HTTPS required; plain HTTP is allowed only for explicit loopback development")
    return url.rstrip("/")


def upload_batch(batch: dict, api: str, driver_id: str, key: str, allow_local_http: bool = False) -> dict:
    api = check_api_url(api, allow_local_http)
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,127}", driver_id):
        raise ValueError("Invalid external driver ID")
    if not key or any(c in key for c in "\r\n"):
        raise ValueError("Set DRIVERMEMORY_OPERATOR_API_KEY to a scoped operator credential")
    client = build_opener(NoRedirect())
    with client.open(Request(api + "/health"), timeout=20) as response:
        health = json.loads(response.read(1024 * 1024))
    if health.get("consent_enforced") is not True:
        raise ValueError("Refusing upload: server must enforce ingestion consent")
    payload = json.dumps(batch, allow_nan=False).encode()
    req = Request(f"{api}/v1/drivers/{quote(driver_id, safe='')}/telemetry", data=payload,
                  headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json"}, method="POST")
    with client.open(req, timeout=30) as response:
        result = json.loads(response.read(1024 * 1024))
    return result


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("trip", type=Path)
    parser.add_argument("--output", type=Path, help="Create a canonical batch file; existing files are not overwritten")
    parser.add_argument("--allow-demo", action="store_true")
    parser.add_argument("--api-url")
    parser.add_argument("--driver-id")
    parser.add_argument("--confirm-upload", action="store_true", help="Explicitly authorize upload to your selected DriverMemory API, not to an insurer")
    parser.add_argument("--allow-local-http", action="store_true")
    args = parser.parse_args(argv)
    try:
        with args.trip.open("rb") as stream:
            raw = stream.read(MAX_BYTES + 1)
        if len(raw) > MAX_BYTES:
            raise ValueError("Trip exceeds 10 MB")
        batch = normalize_trip(json.loads(raw), allow_demo=args.allow_demo)
        print(f"Canonical samples: {len(batch['samples'])}. Missing/poor two-axis evidence is excluded.")
        if not batch["samples"]:
            raise ValueError("No eligible two-axis samples; keep the raw trip for review")
        if args.api_url:
            if not args.confirm_upload or not args.driver_id:
                raise ValueError("Upload requires --confirm-upload and --driver-id")
            if args.allow_demo:
                raise ValueError("Demo uploads are disabled; keep synthetic batches local")
            result = upload_batch(batch, args.api_url, args.driver_id, os.getenv("DRIVERMEMORY_OPERATOR_API_KEY", ""), args.allow_local_http)
            print(json.dumps({k: result.get(k) for k in ("accepted", "quarantined", "total_samples", "issue_counts")}))
            if result.get("quarantined", 0):
                print("Some samples were quarantined; inspect the existing audit API.", file=sys.stderr)
                return 2
        elif args.confirm_upload:
            raise ValueError("--confirm-upload requires --api-url")
        if args.output:
            with os.fdopen(os.open(args.output, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w") as stream:
                json.dump(batch, stream, indent=2, allow_nan=False)
            print(f"Wrote {args.output}. No video or coordinates included.")
        if not args.output and not args.api_url:
            print("Dry run only. Add --output to create a local batch.")
        return 0
    except HTTPError as exc:
        print(f"API rejected the request: HTTP {exc.code}. Check scope, driver mapping, and active ingest consent.", file=sys.stderr)
    except (ValueError, OSError, TypeError, KeyError) as exc:
        print(f"Import failed: {exc}", file=sys.stderr)
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
