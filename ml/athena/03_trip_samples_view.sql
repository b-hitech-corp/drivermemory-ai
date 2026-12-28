-- One row per recorded sample of a confirmed driver trip, for sequence models.
-- Nothing is filtered on GPS quality: gaps and accuracy are signals the training code needs to see.
-- A trip re-synced on a later day is archived again under that date, so only the latest copy is kept.
-- Ranking before UNNEST does this in a single scan. Casts pin the types the Glue crawler would otherwise infer.
CREATE OR REPLACE VIEW trip_samples AS
WITH ranked AS (
  SELECT
    tenant,
    driver,
    trip_id,
    driving_mode,
    started_at_ms,
    ended_at_ms,
    samples,
    row_number() OVER (PARTITION BY tenant, driver, trip_id ORDER BY "date" DESC) AS copy_rank
  FROM raw_phone_trip_v1
  WHERE demo = false
    AND role = 'driver'
)
SELECT
  r.tenant                                      AS tenant_id,
  r.driver                                      AS driver_id,
  r.trip_id,
  r.driving_mode,
  CAST(r.started_at_ms AS bigint)               AS started_at_ms,
  CAST(r.ended_at_ms AS bigint)                 AS ended_at_ms,
  CAST(s.t_ms AS bigint)                        AS t_ms,
  CAST(s.speed_mps AS real)                     AS speed_mps,
  CAST(s.accuracy_m AS real)                    AS accuracy_m,
  CAST(s.heading_deg AS real)                   AS heading_deg,
  -- Phone axes, not vehicle axes: one reading per GPS fix, NULL while the app is in the background.
  CAST(s.accel_phone_mps2.x AS real)            AS accel_x_mps2,
  CAST(s.accel_phone_mps2.y AS real)            AS accel_y_mps2,
  CAST(s.accel_phone_mps2.z AS real)            AS accel_z_mps2,
  CAST(s.gyro_phone_rad_s.x AS real)            AS gyro_x_rad_s,
  CAST(s.gyro_phone_rad_s.y AS real)            AS gyro_y_rad_s,
  CAST(s.gyro_phone_rad_s.z AS real)            AS gyro_z_rad_s,
  -- Summary of the ~10 Hz readings since the previous fix.
  CAST(s.imu_window.accel_peak_mps2 AS real)    AS accel_peak_mps2,
  CAST(s.imu_window.gyro_peak_rad_s AS real)    AS gyro_peak_rad_s,
  CAST(s.imu_window.accel_samples AS smallint)  AS accel_readings,
  CAST(s.imu_window.gyro_samples AS smallint)   AS gyro_readings
FROM ranked r
CROSS JOIN UNNEST(r.samples) AS s
WHERE r.copy_rank = 1;
