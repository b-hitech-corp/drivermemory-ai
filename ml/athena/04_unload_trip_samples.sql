-- Write an immutable per-sample Parquet snapshot. Replace RUN_ID (e.g. 2027-01-15) before running.
-- Run it right after 02-unload-training-snapshot with the same RUN_ID so both read the same raw data.
-- Files are written in parallel and carry no order: sort by tenant_id, driver_id, trip_id, t_ms when loading.
-- Near-raw data: delete old snapshots you no longer need: s3://${BUCKET}/prepared/trip_samples/run=<old>/
UNLOAD (
  SELECT *
  FROM trip_samples
  WHERE driving_mode = 'human'
)
TO 's3://${BUCKET}/prepared/trip_samples/run=RUN_ID/'
WITH (format = 'PARQUET', compression = 'SNAPPY');
