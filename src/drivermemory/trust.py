from __future__ import annotations

import math

from bhitech_core.trust import TrustIssue, TrustPipeline
from .models import TelemetrySample


class DriverTelemetryValidator:
    RAW_ID_KEYS = {"vin", "vehicle_id", "raw_vehicle_id", "raw_vin"}

    def validate(self, event: TelemetrySample) -> list[TrustIssue]:
        issues: list[TrustIssue] = []
        for field, value in {"speed_mps": event.speed_mps, "longitudinal_accel_mps2": event.longitudinal_accel_mps2, "lateral_accel_mps2": event.lateral_accel_mps2}.items():
            if not math.isfinite(value):
                issues.append(TrustIssue(code="non_finite_motion", message=f"{field} must be finite"))
        if bool(event.latitude is None) != bool(event.longitude is None):
            issues.append(TrustIssue(code="partial_location", message="latitude and longitude must either both be present or both be absent"))
        provenance_keys = {str(key).lower() for key in event.provenance}
        if provenance_keys & self.RAW_ID_KEYS:
            issues.append(TrustIssue(code="raw_identifier_in_provenance", message="raw VIN/vehicle identifiers must not be retained in provenance"))
        if event.source == "tesla_fleet_telemetry":
            if not event.vehicle_id_hash:
                issues.append(TrustIssue(code="missing_vehicle_pseudonym", message="Tesla telemetry requires a pseudonymous vehicle identifier"))
            if event.provenance.get("vehicle_id_retained") is not False:
                issues.append(TrustIssue(code="vehicle_identifier_retention_unknown", message="Tesla provenance must explicitly confirm raw vehicle ID is not retained"))
        return issues


def build_driver_trust_pipeline() -> TrustPipeline:
    return TrustPipeline(validators=[DriverTelemetryValidator()])
