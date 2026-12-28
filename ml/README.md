# DriverMemory ML

Training data comes from the AWS data lake. See `docs/aws-data-lake.md` for setup.

## Data

`prepared/trip_features/run=<id>/` holds one row per confirmed human-driven trip:

| Column | Meaning |
| --- | --- |
| `driver_id`, `trip_id` | pseudonymous identifiers |
| `samples`, `duration_s`, `distance_m` | exposure |
| `speed_mean_mps`, `speed_std_mps`, `speed_max_mps` | speed behaviour |
| `accel_p05/p50/p95_mps2`, `accel_std_mps2` | longitudinal behaviour from GNSS speed deltas |
| `hard_brake_events`, `hard_accel_events` | events beyond ±3 m/s² |
| `gps_accuracy_mean_m`, `gaps_over_5s` | data quality: filter or weight on these |

`prepared/trip_samples/run=<id>/` holds one row per recorded sample of the same kind of trip, for
models that learn from the signal itself:

| Column | Meaning |
| --- | --- |
| `tenant_id`, `driver_id`, `trip_id` | pseudonymous identifiers; a driver is `tenant_id` + `driver_id` |
| `started_at_ms`, `ended_at_ms`, `t_ms` | trip bounds and sample time, Unix milliseconds |
| `speed_mps`, `accuracy_m`, `heading_deg` | GNSS fix, about one per second |
| `accel_{x,y,z}_mps2`, `gyro_{x,y,z}_rad_s` | one motion reading per fix, in phone axes |
| `accel_peak_mps2`, `gyro_peak_rad_s` | largest magnitude since the previous fix |
| `accel_readings`, `gyro_readings` | sensor readings behind each peak |

Rows are unordered and unfiltered: sort by `t_ms` within a trip and apply accuracy and gap rules when
loading. Motion columns are null while the app is in the background.

## Sequence

1. **Now → first ~500 trips:** run the descriptive analysis only, using the distributions and data
   quality per phone and OS. Check that the server's deterministic Behavior Agent agrees with these features.
2. **Telemetry v2 (Essor):** add IMU, mount calibration and sample-rate metadata. Add matching
   columns to `trip_features` and bump the snapshot version.
3. **First learned model (a few thousand trips):** an unsupervised driver embedding,
   e.g. a per-driver aggregate followed by PCA or an autoencoder. Compare it against the current 8-D
   deterministic embedding before replacing anything.
4. **Insurance scoring:** only with outcome labels from an insurer partner (claims and
   loss data), under that partner's data agreement and actuarial validation. This matches
   the Passport go-to-market sequence.

Keep every model tied to a snapshot `run=<id>` and a git commit so results can be reproduced
and deleted users can be dropped by retraining.
