# AWS data lake: user trips → S3 → training data

The API stays on Railway. Every completed trip from a signed-in user is also written to S3 in AWS account
`586928288932`. From there it is cataloged daily and turned into training features.

```text
Phone app ──sync──► API (Railway) ──► PostgreSQL (profiles, consent, audit)
                          │
                          └──► S3  drivermemory-data-586928288932-us-east-1
                                 raw/phone_trip_v1/tenant=…/driver=…/date=…/<trip>.json.gz
                                        │  Glue crawler (daily 06:15 UTC) → table drivermemory.raw_phone_trip_v1
                                        ▼
                                 Athena view trip_features (per-trip features)
                                        │  UNLOAD (per training run)
                                        ▼
                                 prepared/trip_features/run=<id>/*.parquet ──► SageMaker / notebooks
                                 models/…                                   ◄── model artifacts
```

**What lands:** completed trips sync automatically after account consent. A trip contains
its timing, driver/assist/ADS attribution, and each sample's time, speed, GPS accuracy, heading,
accelerometer, gyroscope and bounded IMU summary. It never contains route coordinates or video. Data is stored under pseudonymous driver IDs
and is KMS-encrypted.

**Deletion:** "Delete my account" removes that driver's raw objects immediately. Training
snapshots built *after* the deletion exclude them. Delete old `prepared/` snapshots and retrain
on a regular schedule.

**Retention:** raw uploads expire after 365 days, matching the privacy policy. Athena results expire after 30 days.

## One-time setup (AWS admin, about 15 minutes)

You need Node 22 and AWS CLI credentials for account `586928288932`.

```bash
git clone https://github.com/b-hitech-corp/drivermemory-ai && cd drivermemory-ai/infra
npm ci
aws sts get-caller-identity                     # must show 586928288932
npx cdk bootstrap aws://586928288932/us-east-1  # once per account/region
npx cdk deploy DriverMemory-DataLake
```

Then give the Railway API its write key. Do this in the Railway dashboard so the secret never
goes through chat or email.

```bash
aws secretsmanager get-secret-value --secret-id drivermemory/api-writer-access-key \
  --query SecretString --output text
```

In Railway → DriverMemory Production → `drivermemory-ai` → Variables, add:

| Variable | Value |
| --- | --- |
| `AWS_ACCESS_KEY_ID` | from the secret |
| `AWS_SECRET_ACCESS_KEY` | from the secret |
| `AWS_DEFAULT_REGION` | `us-east-1` |
| `DRIVERMEMORY_RAW_BUCKET` | `drivermemory-data-586928288932-us-east-1` |

Railway redeploys automatically. Each accepted trip now also lands in S3. An S3 write failure
never blocks the user's sync; it is logged instead.

The writer key can only put/delete under `raw/` and list that prefix. It cannot read data back.

## Using the data

1. **Check data is arriving:** S3 console → bucket → `raw/phone_trip_v1/`.
2. **Catalog:** the crawler runs daily. To run it now: Glue → Crawlers → `drivermemory-raw-trips` → Run.
3. **Features:** Athena → workgroup `drivermemory` → Saved queries → run
   `01-create-trip-features-view` once. After that, `SELECT * FROM trip_features LIMIT 50`.
4. **Training snapshot:** run `02-unload-training-snapshot` with `RUN_ID` replaced by a date.
   The result is Parquet in `prepared/trip_features/run=<date>/`.
5. **Per-sample snapshot (sequence models):** run `03-create-trip-samples-view` once, then
   `04-unload-trip-samples` with the same `RUN_ID`. The result is Parquet in
   `prepared/trip_samples/run=<date>/`, one row per recorded sample. This is near-raw data and
   `prepared/` has no automatic expiry, so delete each snapshot once its training run is done.
6. **Train:** use role `drivermemory-training` (SageMaker or a notebook). It reads `prepared/` and
   writes `models/`. See `ml/README.md`.

## Cost at pilot scale

S3, KMS, a daily crawler and Athena scans come to about $3–5/month at a few thousand trips.

## When the API moves to AWS later

The `DriverMemory-prod` stack already uses this same bucket. Nothing in the data lake changes;
just remove the four Railway variables after the cutover.
