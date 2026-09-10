"""Standard-library tests: python -m unittest discover -s tests -p test_mobile_import.py."""
import copy
import importlib.util
from pathlib import Path
import unittest

spec = importlib.util.spec_from_file_location("mobile_import", Path(__file__).parents[1] / "scripts/import_mobile_trip.py")
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


def fixture():
    start = 1788955200000
    return {"schema": module.SCHEMA, "trip_id": "b8bb580b-18a3-4328-a3dc-772012e07140", "demo": False,
        "role": "driver", "driving_mode": "human", "started_at_ms": start, "ended_at_ms": start + 3000,
        "consent": {"telemetry": True, "version": module.CONSENT_VERSION},
        "samples": [{"t_ms": start + i * 1000, "speed_mps": 10 + i / 10, "accuracy_m": 5, "heading_deg": 90 + i} for i in range(4)]}


class MobileImportTests(unittest.TestCase):
    def test_canonical_mapping(self):
        rows = module.normalize_trip(fixture())["samples"]
        self.assertEqual(len(rows), 3)
        self.assertAlmostEqual(rows[0]["longitudinal_accel_mps2"], .1)
        self.assertEqual(rows[0]["driving_mode"], "human")

    def test_never_invent_pedals(self):
        s = module.normalize_trip(fixture())["samples"][0]
        self.assertIsNone(s["accelerator_position"])
        self.assertIsNone(s["brake_active"])
        self.assertIsNone(s["brake_pressure_normalized"])
        self.assertFalse(s["provenance"]["insurance_eligible"])

    def test_raw_coordinates_do_not_escape(self):
        t = fixture(); t["samples"][0]["latitude"] = 40
        self.assertNotIn("latitude", str(module.normalize_trip(t)))

    def test_deterministic_event_ids(self):
        a = module.normalize_trip(fixture())["samples"]
        t = fixture()
        for s in t["samples"]: s["t_ms"] = float(s["t_ms"])
        b = module.normalize_trip(t)["samples"]
        self.assertEqual([s["event_id"] for s in a], [s["event_id"] for s in b])

    def test_missing_heading_is_not_zero_lateral(self):
        t = fixture()
        for s in t["samples"]: s["heading_deg"] = None
        self.assertEqual(module.normalize_trip(t)["samples"], [])

    def test_heading_wrap(self):
        t = fixture(); t["samples"] = t["samples"][:2]
        t["samples"][0]["heading_deg"] = 359; t["samples"][1]["heading_deg"] = 1
        lateral = module.normalize_trip(t)["samples"][0]["lateral_accel_mps2"]
        self.assertGreater(lateral, 0); self.assertLess(lateral, 1)

    def test_bad_accuracy_excluded(self):
        t = fixture()
        for s in t["samples"]: s["accuracy_m"] = 100
        self.assertEqual(module.normalize_trip(t)["samples"], [])

    def test_low_speed_heading_excluded(self):
        t = fixture()
        for s in t["samples"]: s["speed_mps"] = 1
        self.assertEqual(module.normalize_trip(t)["samples"], [])

    def test_passenger_excluded(self):
        t = fixture(); t["role"] = "passenger"
        self.assertEqual(module.normalize_trip(t)["samples"], [])

    def test_assistance_not_relabeled_human(self):
        for mode in ("ads", "driver_assist", "unknown"):
            t = fixture(); t["driving_mode"] = mode
            self.assertEqual(module.normalize_trip(t)["samples"][0]["driving_mode"], mode)

    def test_demo_blocked_and_never_trains_human(self):
        t = fixture(); t["demo"] = True
        with self.assertRaises(ValueError): module.normalize_trip(t)
        self.assertEqual(module.normalize_trip(t, allow_demo=True)["samples"][0]["driving_mode"], "unknown")

    def test_consent_required(self):
        t = fixture(); t["consent"]["telemetry"] = False
        with self.assertRaises(ValueError): module.normalize_trip(t)

    def test_duplicate_timestamp_rejected(self):
        t = fixture(); t["samples"][1]["t_ms"] = t["samples"][0]["t_ms"]
        with self.assertRaises(ValueError): module.normalize_trip(t)

    def test_nonfinite_and_boolean_numbers_rejected(self):
        for value in (float("nan"), float("inf"), True):
            t = fixture(); t["samples"][0]["speed_mps"] = value
            with self.assertRaises(ValueError): module.normalize_trip(t)

    def test_time_gap_excluded(self):
        t = fixture(); t["samples"] = t["samples"][:2]; t["samples"][1]["t_ms"] += 6000; t["ended_at_ms"] += 6000
        self.assertEqual(module.normalize_trip(t)["samples"], [])

    def test_https_or_explicit_loopback(self):
        self.assertEqual(module.check_api_url("https://example.test/"), "https://example.test")
        with self.assertRaises(ValueError): module.check_api_url("http://example.test", True)
        with self.assertRaises(ValueError): module.check_api_url("http://localhost:8000")
        self.assertEqual(module.check_api_url("http://127.0.0.1:8000", True), "http://127.0.0.1:8000")

    def test_no_url_credentials_or_queries(self):
        for url in ("https://user:pass@example.test", "https://example.test?key=secret", "https://example.test/path"):
            with self.assertRaises(ValueError): module.check_api_url(url)

    def test_redirects_rejected(self):
        with self.assertRaises(ValueError): module.NoRedirect().redirect_request(None, None, 302, "", {}, "https://elsewhere.test")


if __name__ == "__main__":
    unittest.main()
