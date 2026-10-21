-- Per-trip driving features computed from raw phone-trip uploads.
-- Only confirmed driver trips, no demo data, and only samples with usable GPS accuracy.
-- Acceleration is derived from consecutive GNSS speed readings (m/s^2), not phone IMU axes.
CREATE OR REPLACE VIEW trip_features AS
WITH samples AS (
  SELECT
    t.driver                         AS driver_id,
    t.trip_id,
    t.driving_mode,
    t."date"                         AS upload_date,
    s.t_ms,
    s.speed_mps,
    s.accuracy_m,
    s.heading_deg
  FROM raw_phone_trip_v1 t
  CROSS JOIN UNNEST(t.samples) AS u(s)
  WHERE t.demo = false
    AND t.role = 'driver'
    AND s.speed_mps IS NOT NULL
    AND s.accuracy_m IS NOT NULL
    AND s.accuracy_m <= 20
),
deltas AS (
  SELECT
    *,
    (speed_mps - lag(speed_mps) OVER (PARTITION BY driver_id, trip_id ORDER BY t_ms))
      / nullif((t_ms - lag(t_ms) OVER (PARTITION BY driver_id, trip_id ORDER BY t_ms)) / 1000.0, 0)            AS accel_mps2,
    (t_ms - lag(t_ms) OVER (PARTITION BY driver_id, trip_id ORDER BY t_ms)) / 1000.0                            AS dt_s
  FROM samples
)
SELECT
  driver_id,
  trip_id,
  driving_mode,
  upload_date,
  count(*)                                                        AS samples,
  (max(t_ms) - min(t_ms)) / 1000.0                                AS duration_s,
  sum(CASE WHEN dt_s BETWEEN 0 AND 5 THEN speed_mps * dt_s END)   AS distance_m,
  avg(speed_mps)                                                  AS speed_mean_mps,
  stddev_samp(speed_mps)                                          AS speed_std_mps,
  max(speed_mps)                                                  AS speed_max_mps,
  approx_percentile(accel_mps2, 0.05)                             AS accel_p05_mps2,
  approx_percentile(accel_mps2, 0.50)                             AS accel_p50_mps2,
  approx_percentile(accel_mps2, 0.95)                             AS accel_p95_mps2,
  stddev_samp(accel_mps2)                                         AS accel_std_mps2,
  count_if(accel_mps2 < -3.0 AND dt_s <= 2)                       AS hard_brake_events,
  count_if(accel_mps2 >  3.0 AND dt_s <= 2)                       AS hard_accel_events,
  avg(accuracy_m)                                                 AS gps_accuracy_mean_m,
  count_if(dt_s > 5)                                              AS gaps_over_5s
FROM deltas
GROUP BY driver_id, trip_id, driving_mode, upload_date
HAVING count(*) >= 30;
