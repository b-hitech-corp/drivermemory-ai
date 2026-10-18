# DriverMemory AI AWS MVP Roadmap

## Purpose

This roadmap turns the target DriverMemory AI AWS application architecture into a staged MVP that can be demonstrated with real driving data without requiring the entire target AWS estate on day one.

The MVP goal is a complete, testable product loop:

```text
Driver records a real trip
        ↓
DriverMemory authenticates the user/device
        ↓
Telemetry is ingested and validated
        ↓
Raw evidence and canonical telemetry are stored
        ↓
Human-vs-automation attribution is preserved
        ↓
Behavior features + DriverMemory embedding are produced
        ↓
Driver sees trip summary, profile, confidence, and safety insights
        ↓
User can revoke consent and delete eligible data
```

The architecture remains intentionally read-only with respect to the vehicle. The MVP does not send steering, throttle, brake, or autonomous-driving commands.

---

## 1. MVP definition

### MVP user story

A pilot user can:

1. create/sign in to a DriverMemory account;
2. explicitly consent to telemetry collection;
3. record a real trip using the DriverMemory mobile app;
4. optionally enrich the trip with authorized vehicle/OBD data;
5. upload telemetry securely;
6. see the trip accepted, quarantined, or partially accepted;
7. receive a DriverMemory behavioral profile with confidence and coverage;
8. see human driving separated from driver-assist/ADS exposure;
9. review basic safety/behavior insights;
10. revoke collection consent and request deletion of eligible raw history.

### MVP proof

The MVP is complete when one real driver can complete the loop above on a physical iPhone or Android device, and a second driver cannot read or modify that driver's data.

### Not required for MVP

The following target-architecture components are deliberately deferred:

- SageMaker Feature Store;
- large-scale SageMaker training pipelines;
- Bedrock coaching;
- Amazon Timestream;
- DynamoDB;
- ElastiCache;
- QuickSight;
- Glue/Athena analytics;
- Step Functions orchestration;
- continuous road video upload;
- production insurer integrations;
- OEM personalization;
- direct CAN actuation;
- fully autonomous vehicle control.

These remain valid scale-up paths after the product loop is proven.

---

## 2. Target architecture mapped to the MVP

| Architecture area | Target architecture | MVP implementation | Status |
| --- | --- | --- | --- |
| User & edge | Mobile app, GPS, motion, optional camera/OBD | Existing React Native/Expo mobile capture, GPS-derived motion, optional future OBD adapter | Partially built |
| Edge & identity | Route 53, CloudFront, WAF, Cognito, API Gateway | AWS domain + API Gateway + Cognito for pilot auth; WAF before public pilot | To build |
| Ingestion | S3, Kinesis, SQS, EventBridge, Step Functions | API Gateway -> Lambda ingest -> S3 raw + SQS canonical-processing queue | To build |
| Compute | Lambda, ECS/Fargate | Lambda for request/validation; Fargate only if behavior jobs exceed Lambda limits | To build |
| Data layer | S3, Aurora, DynamoDB, Timestream, cache | S3 raw + Aurora PostgreSQL for canonical telemetry, consent, tenancy, profiles and audit | PostgreSQL model exists; AWS deployment needed |
| AI / DriverMemory intelligence | Feature store, model training, inference, Bedrock | Existing deterministic Driver Behavior Agent first; SageMaker deferred until learned models are justified | Core behavior agent exists |
| Analytics | S3, Glue, Athena, QuickSight | Deferred; operational metrics via CloudWatch and SQL first | Deferred |
| User outputs | App, reports, alerts, SNS | Existing app/API profile views + SNS/mobile push after core loop | Partially built |
| Security/operations | IAM, KMS, Secrets Manager, CloudWatch, X-Ray, CloudTrail | IAM least privilege, KMS, Secrets Manager, CloudWatch, CloudTrail required for pilot | To build |

---

## 3. Minimal AWS MVP architecture

The first AWS deployment should be smaller than the full target diagram.

```text
Mobile App
   │
   │ HTTPS + Cognito JWT / driver credential
   ▼
Route 53
   │
   ▼
API Gateway
   │
   ▼
Lambda: intake
   │
   ├──────────────► S3 raw telemetry
   │
   └──────────────► SQS canonicalization queue
                       │
                       ▼
                 Lambda worker
                       │
                       ├── validate
                       ├── normalize
                       ├── trust gate
                       ├── attribution
                       └── audit
                       │
                       ▼
               Aurora PostgreSQL
                       │
                       ▼
             Behavior processing
                       │
                       ▼
               Driver profile
                       │
                       ▼
                Mobile / Web UI

Security:
Cognito + IAM + KMS + Secrets Manager + CloudWatch + CloudTrail
```

### Why this is enough

This preserves the important properties of the target architecture:

- secure identity;
- decoupled ingestion;
- durable raw evidence;
- retryable processing;
- canonical telemetry;
- tenant isolation;
- auditability;
- derived behavior;
- user-facing output.

It avoids introducing services that do not yet improve the MVP result.

---

## 4. Data layers

DriverMemory should use three explicit layers.

### Raw

Original accepted upload payloads and intake metadata.

Purpose:

- replay;
- debugging;
- evidence;
- decoder improvements;
- future model regeneration.

Suggested storage:

```text
s3://<bucket>/raw/<tenant>/<source>/<yyyy>/<mm>/<dd>/<request_id>.json.gz
```

Raw data should have a short, explicit retention policy and should not be the portable user profile.

### Canonical

Normalized `TelemetrySample` records in SI units with explicit provenance and driving-mode attribution.

This remains the source of truth for behavior processing.

### Derived

DriverMemory outputs:

- behavior features;
- context profiles;
- embedding;
- confidence;
- coverage;
- data gaps;
- readiness flags;
- future bounded preferences.

A derived profile must be rebuildable from retained canonical/raw evidence.

---

## 5. Source contracts

The MVP should treat every telemetry source as an adapter into the same canonical event.

Initial source registry:

```text
phone_trip_v1
tesla_fleet_v1
drivermemory_node_v1
generic_obd_v1
```

Each source definition should declare:

- source identifier;
- schema version;
- required fields;
- optional fields;
- units;
- device/vehicle identity rules;
- normalizer;
- capabilities;
- unsupported/unknown measurements.

The behavior layer must not need source-specific logic.

---

## 6. Phase roadmap

## Phase 0 - freeze the MVP contract

**Target: 2-3 days**

Deliverables:

- define MVP acceptance criteria;
- define raw/canonical/derived boundaries;
- define source registry;
- version the external telemetry contract;
- require RFC 3339 timestamps with an explicit offset;
- reject non-finite numeric values;
- make tenant/driver/device identity server-owned;
- define ingestion receipt states:
  - accepted;
  - partial;
  - quarantined;
  - rejected;
  - failed.

Exit gate:

- one versioned telemetry contract is documented and covered by tests;
- current phone and Tesla paths map into it.

---

## Phase 1 - AWS account and security foundation

**Target: 3-5 days**

Build:

- Route 53 DNS;
- ACM certificates;
- Cognito user pool;
- API Gateway HTTP API;
- IAM deployment/runtime roles;
- KMS keys;
- Secrets Manager;
- CloudWatch logs/alarms;
- CloudTrail;
- separate `dev` and `prod` environments.

Do not migrate the marketing site merely to satisfy the architecture diagram. The product app/API can move independently.

Exit gate:

- authenticated request reaches a protected `/health` endpoint;
- secrets are not stored in the repository;
- production resources are isolated from development.

---

## Phase 2 - durable ingestion path

**Target: 5-7 days**

Build:

- `POST /v1/drivers/{driver_id}/telemetry`;
- request ID / ingestion receipt;
- request-size and record-count limits;
- raw S3 write;
- SQS queue;
- dead-letter queue;
- canonical worker;
- idempotency on `tenant_id + event_id`;
- quarantine reason persistence;
- ingestion status endpoint.

Suggested flow:

```text
request
  ↓
authenticate
  ↓
validate envelope
  ↓
write raw
  ↓
enqueue
  ↓
return 202 + request_id
  ↓
worker
  ↓
canonical DB + audit
```

Exit gate:

- retrying the same event does not duplicate it;
- invalid records cannot poison the whole batch;
- a failed message reaches the DLQ;
- the client can query ingestion status.

---

## Phase 3 - AWS data plane

**Target: 4-6 days**

Use Aurora PostgreSQL Serverless v2 for the MVP relational plane.

Move or reproduce the existing DriverMemory PostgreSQL schema for:

- tenants;
- users;
- memberships;
- sessions;
- API/driver credentials;
- telemetry events;
- consent;
- audit;
- ingestion receipts;
- quarantine records;
- derived profiles.

Requirements:

- row-level tenant isolation;
- encrypted storage;
- encrypted connections;
- point-in-time recovery;
- migration execution during deployment;
- deletion paths tested;
- backup/restore smoke test.

Exit gate:

- cross-tenant isolation test passes;
- database restore can recover a disposable environment;
- profile can be rebuilt after deleting derived rows.

---

## Phase 4 - real mobile trip to DriverMemory profile

**Target: 5-7 days**

Connect the existing mobile pilot to the AWS ingestion endpoint.

Required loop:

1. sign in;
2. grant telemetry consent;
3. obtain driver-scoped credential;
4. record a physical-device trip;
5. review trip;
6. upload;
7. poll ingestion status;
8. retrieve behavior/profile;
9. render confidence, coverage and data gaps.

The mobile app must not contain:

- AWS secrets;
- tenant admin API keys;
- long-lived device credentials.

Exit gate:

- one physical iPhone and one physical Android device complete the same flow;
- retry after loss of connectivity remains idempotent;
- app background/foreground behavior is validated.

---

## Phase 5 - DriverMemory intelligence

**Target: 4-6 days**

Use the current deterministic Driver Behavior Agent first.

Run behavior processing after successful canonical ingestion.

MVP outputs:

- acceleration assertiveness;
- braking assertiveness;
- longitudinal smoothness;
- lateral smoothness;
- speed stability;
- acceleration engagement;
- braking engagement;
- lateral intensity;
- context confidence;
- coverage;
- data gaps;
- human-vs-ADS attribution;
- DriverMemory embedding.

Persist:

- `embedding_version`;
- source data window;
- generated timestamp;
- input sample count;
- confidence;
- coverage.

Do not present the existing profile as actuarially validated.

Exit gate:

- a real trip changes the driver's derived profile;
- ADS/driver-assist records do not train the human embedding;
- rebuilding the same data produces the same deterministic embedding version.

---

## Phase 6 - user-facing MVP

**Target: 4-5 days**

Mobile/web product surfaces:

- trip list;
- latest trip;
- DriverMemory profile;
- confidence/coverage;
- data gaps;
- human vs ADS exposure;
- basic descriptive safety insights;
- consent status;
- revoke consent;
- delete eligible raw/canonical history;
- export portable derived profile.

Optional after the above works:

- SNS push when processing completes;
- weekly summary;
- low-confidence reminders.

Exit gate:

- pilot user can complete the loop without using Swagger, SQL, AWS console, or developer tools.

---

## Phase 7 - pilot hardening

**Target: 5-7 days**

Required before a supervised external pilot:

- WAF rules;
- API throttling;
- abuse/rate-limit tests;
- dependency audit;
- secret scanning;
- static analysis;
- structured logging;
- CloudWatch dashboards;
- alarm on DLQ depth;
- alarm on API 5xx;
- alarm on worker failure;
- alarm on database saturation;
- data-retention policy;
- deletion verification;
- incident runbook;
- backup/restore runbook;
- privacy review.

Exit gate:

- no high-severity CI security findings without an explicit reviewed exception;
- operational owner can identify a failed trip and replay it;
- deletion is demonstrated end-to-end.

---

## 7. MVP backlog by priority

### P0 - required for MVP

- telemetry contract v1;
- source registry;
- Cognito authentication;
- API Gateway;
- raw S3 intake;
- SQS + DLQ;
- canonical ingestion worker;
- Aurora PostgreSQL;
- tenant RLS;
- ingestion receipts;
- quarantine persistence;
- consent enforcement;
- driver-scoped credentials;
- phone-trip sync;
- behavior processing;
- profile endpoint;
- app profile view;
- deletion;
- CloudWatch alarms;
- CI security checks.

### P1 - useful immediately after MVP

- DriverMemory Node source adapter;
- generic OBD adapter;
- SNS notifications;
- trip replay/reprocessing;
- richer road/weather context;
- video artifact upload by presigned S3 URL;
- controlled pilot administration screen;
- profile export/import.

### P2 - scale / intelligence expansion

- Kinesis for sustained streaming;
- EventBridge event fan-out;
- Step Functions for long workflows;
- ECS/Fargate for heavier jobs;
- Timestream if time-series access patterns justify it;
- SageMaker training/inference;
- Feature Store;
- Bedrock coaching with strict guardrails;
- Glue/Athena lake analytics;
- QuickSight internal reporting.

---

## 8. What makes the MVP demonstrable

A strong investor/OEM demonstration should use real data and show the full loop:

```text
1. Driver signs in
2. Starts a trip
3. Drives
4. Ends and reviews trip
5. Upload begins
6. AWS ingestion receipt appears
7. Telemetry is processed
8. Behavior profile updates
9. Confidence/coverage are shown
10. Human vs ADS attribution is visible
11. User exports profile
12. User revokes consent / deletes trip
```

The demonstration should also intentionally submit one malformed record and show it being quarantined instead of breaking the trip.

---

## 9. MVP success metrics

Engineering:

- >= 99% of valid pilot telemetry records accepted;
- zero duplicate canonical events after retry;
- zero cross-tenant reads in isolation tests;
- processing status visible for every upload;
- raw-to-derived replay succeeds;
- p95 API request latency under 1 second for synchronous endpoints;
- profile generation completes within 60 seconds of trip upload for pilot-size trips.

Product:

- user completes capture-to-profile without developer intervention;
- profile exposes confidence and missing-data states;
- user can understand why a profile is provisional;
- user can revoke collection and delete eligible history.

Safety/privacy:

- no vehicle actuation;
- no hidden background collection;
- explicit telemetry consent;
- server-owned identity;
- no long-lived secrets in the mobile app;
- precise location retention minimized and separately governed.

---

## 10. AWS migration strategy from the current stack

The current DriverMemory deployment does not need to be discarded.

Recommended sequence:

```text
Current
Vercel app + Railway FastAPI/PostgreSQL
                 │
                 ▼
Step 1
Build AWS ingestion in parallel
                 │
                 ▼
Step 2
Point a test build of the mobile app to AWS
                 │
                 ▼
Step 3
Validate AWS raw -> canonical -> profile loop
                 │
                 ▼
Step 4
Move production API DNS after parity tests
                 │
                 ▼
Step 5
Retire Railway API only after rollback window
```

This gives the team a rollback path and avoids a high-risk one-shot migration.

---

## 11. Definition of done

The AWS MVP is done when:

- [ ] production-like AWS environment is reproducible;
- [ ] user can sign in;
- [ ] consent is required before telemetry ingestion;
- [ ] a real physical-device trip can be uploaded;
- [ ] raw evidence is retained according to policy;
- [ ] canonical telemetry is tenant-isolated;
- [ ] invalid telemetry is quarantined with a reason;
- [ ] retries are idempotent;
- [ ] behavior profile is generated;
- [ ] human and automated exposure are separated;
- [ ] confidence/coverage/data gaps are visible;
- [ ] mobile/web UI displays the result;
- [ ] user can revoke consent;
- [ ] user can delete eligible data;
- [ ] audit trail is immutable;
- [ ] DLQ/replay path is tested;
- [ ] backup/restore is tested;
- [ ] no vehicle actuation path exists.

---

## 12. After MVP

Only after the above loop is working with real drivers should the architecture expand into:

1. DriverMemory Node / CAN-FD hardware pilots;
2. richer OEM telemetry adapters;
3. Kinesis streaming at larger fleet scale;
4. video/perception pipelines;
5. SageMaker-learned behavior models;
6. bounded autonomous personalization APIs;
7. insurer-specific derived products;
8. longitudinal model monitoring and fairness validation.

The product milestone is not "all AWS services deployed." The milestone is a trustworthy, repeatable DriverMemory loop from real driving evidence to a portable behavioral profile.
