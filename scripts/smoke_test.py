from __future__ import annotations

import json
import sys
from urllib.error import HTTPError
from urllib.request import Request, urlopen

BASE_URL = (sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8000").rstrip("/")
DRIVER_ID = "demo-driver"


def call(method: str, path: str, payload: dict | None = None) -> dict:
    data = None if payload is None else json.dumps(payload).encode()
    request = Request(
        f"{BASE_URL}{path}",
        data=data,
        method=method,
        headers={"Content-Type": "application/json"},
    )
    try:
        with urlopen(request, timeout=10) as response:
            return json.loads(response.read().decode())
    except HTTPError as exc:
        detail = exc.read().decode()
        raise SystemExit(f"{method} {path} failed: {exc.code} {detail}") from exc


health = call("GET", "/health")
print("health:", health)
seed = call(
    "POST",
    f"/v1/demo/drivers/{DRIVER_ID}/seed",
    {"scenario": "balanced", "human_samples": 600, "ads_samples": 60},
)
print("seed:", seed)
behavior = call("GET", f"/v1/drivers/{DRIVER_ID}/behavior")
print(
    "behavior:",
    {
        "confidence": behavior["overall_confidence"],
        "human_samples": behavior["coverage"]["eligible_human_samples"],
        "excluded_samples": behavior["coverage"]["excluded_nonhuman_or_unknown_samples"],
        "contexts": list(behavior["contexts"]),
        "embedding": behavior["embedding"]["vector"],
    },
)
profile = call("GET", f"/v1/drivers/{DRIVER_ID}/profile")
print(
    "profile:",
    {
        "ready_for_personalization": profile["ready_for_personalization"],
        "ready_for_insurance_use": profile["ready_for_insurance_use"],
        "verified_samples": profile["verified_samples"],
    },
)
