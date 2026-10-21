-- Write an immutable Parquet training snapshot. Replace RUN_ID (e.g. 2026-11-01) before running.
-- Each run reads the current raw data, so drivers who deleted their accounts are not in new snapshots.
-- Delete old snapshots you no longer need: s3://${BUCKET}/prepared/trip_features/run=<old>/
UNLOAD (
  SELECT *
  FROM trip_features
  WHERE driving_mode = 'human'
)
TO 's3://${BUCKET}/prepared/trip_features/run=RUN_ID/'
WITH (format = 'PARQUET', compression = 'SNAPPY');
