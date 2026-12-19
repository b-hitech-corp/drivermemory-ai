# AWS pilot deployment runbook

Goal: real users sign in on the phone app, sync trips, and DriverMemory stores
them on AWS. This implements Phases 1–4 of `aws-mvp-roadmap.md` with the
smallest reliable footprint.

```text
Phone app ──Firebase sign-in (email/password)──► Firebase Auth
    │  Bearer <Firebase ID token>
    ▼
https://api.<domain>  (ALB + WAF, TLS via ACM)
    ▼
ECS Fargate / Railway: FastAPI (drivermemory.saas_api) ── migrations on start (advisory lock)
    ├──► RDS PostgreSQL 16 (private subnets, KMS-encrypted, RLS, 14-day backups)
    └──► S3 raw archive (KMS, lifecycle expiry)
Secrets Manager (DB creds + peppers) · CloudWatch alarms → SNS email · Budget alert
```

Mobile flow: `POST /v1/mobile/session` (Firebase token) → pseudonymous driver ID +
consent + 60-minute `dm_driver_` credential → existing
`/v1/drivers/{id}/phone-trip/telemetry` and `/profile` routes.
`DELETE /v1/mobile/account` erases canonical telemetry and raw objects.

Estimated cost at pilot scale: **~$75–85/month** (ALB ~$18, WAF ~$9, Fargate 1 task
~$18, RDS t4g.small + storage ~$25, public IPv4 ~$11, KMS/secrets/logs ~$5).

---

## 1. Firebase (5 min)

1. Firebase console → your project → **Authentication → Sign-in method** → enable **Email/Password**.
2. **Project settings → General**: copy the **Project ID** and **Web API key**.
3. Optional hardening: Google Cloud console → APIs & Services → Credentials → restrict the
   Web API key to the *Identity Toolkit API* and *Token Service API*.

## 2. AWS one-time setup (local machine, admin credentials)

Requires Node 22 and AWS CLI credentials for the target account.

```bash
cd infra
npm ci
npx cdk bootstrap aws://<ACCOUNT_ID>/us-east-2
# If the account already has the GitHub OIDC provider, add: -c createOidcProvider=false
npx cdk deploy DriverMemory-GithubOidc
```

Copy the `DeployRoleArn` output.

## 3. GitHub configuration

Repository → Settings:

- **Environments** → create `aws-prod` (optionally require a reviewer).
- **Variables** (Actions → Variables):

| Variable | Example |
| --- | --- |
| `AWS_DEPLOY_ROLE_ARN` | `arn:aws:iam::<acct>:role/drivermemory-github-deploy` |
| `DM_PROD_API_DOMAIN` | `api.drivermemory.com` |
| `DM_PROD_FIREBASE_PROJECT_ID` | `drivermemory-ai` |
| `DM_PROD_ALERT_EMAIL` | `ops@b-hitech.com` |

No AWS keys are stored in GitHub.

## 4. First deploy

Actions → **Deploy API to AWS** → Run workflow (`prod`). Later merges to `master`
that touch the API or `infra/` deploy automatically.

**DNS (if the domain is not in Route 53):** while the deploy runs, open
ACM (us-east-2) → the pending certificate → add the shown **CNAME** at your DNS
provider. CloudFormation waits until it validates. After the deploy, add:

```text
api.drivermemory.com  CNAME  <LoadBalancerDns output>
```

(If the zone *is* in Route 53, set `hostedZoneId` / `hostedZoneName` in
`infra/cdk.json` and both records are created automatically.)

Confirm the SNS subscription email so alarms reach you.

Verify:

```bash
curl https://api.drivermemory.com/health      # consent_enforced: true, demo_enabled: false
```

## 5. Mobile build

Set the public build variables in EAS (they are not secrets):

```bash
cd mobile
eas env:create --environment production --name EXPO_PUBLIC_DRIVERMEMORY_API_URL --value https://api.drivermemory.com --visibility plaintext
eas env:create --environment production --name EXPO_PUBLIC_FIREBASE_API_KEY   --value <web-api-key>             --visibility plaintext
```

Repeat with `--environment preview` for internal APK builds.

- Android: run the **Google Play Internal** EAS workflow.
- iOS: `eas build -p ios --profile production` then `eas submit -p ios` (TestFlight).

`mobile/package-lock.json` is included; re-run **Mobile dependency lock** on `master`
if you want the CI-recorded provenance artifact.

## 6. Viewing collected data

Issue a tenant-admin key for the `mobile-pilot` tenant (stored directly in
Secrets Manager, never printed):

```bash
O=$(aws cloudformation describe-stacks --stack-name DriverMemory-prod --query 'Stacks[0].Outputs' --output json)
get() { echo "$O" | node -e "let o=JSON.parse(require('fs').readFileSync(0));console.log(o.find(x=>x.OutputKey==='$1').OutputValue)"; }
aws ecs run-task --cluster "$(get ClusterName)" --launch-type FARGATE \
  --task-definition "$(get TaskDefinitionArn)" \
  --network-configuration "awsvpcConfiguration={subnets=[$(get TaskSubnets)],securityGroups=[$(get TaskSecurityGroup)],assignPublicIp=ENABLED}" \
  --overrides "{\"containerOverrides\":[{\"name\":\"web\",\"command\":[\"python\",\"-m\",\"drivermemory.ops\",\"issue-admin-key\",\"--secret-id\",\"$(get AdminKeySecretArn)\"]}]}"
aws secretsmanager get-secret-value --secret-id "$(get AdminKeySecretArn)" --query SecretString --output text
```

Use that key in the tenant console (`app/`, pointed at the API URL) or with
`GET /v1/tenant/summary` and `GET /v1/tenant/drivers`.

## 7. Operations

| Need | Where |
| --- | --- |
| API logs | CloudWatch log group `DriverMemory-prod-ApiLogs…` |
| Alarms | 5xx (target + ALB), no healthy tasks, API CPU, DB CPU, DB free storage |
| Roll back | Re-run the workflow on the previous commit; ECS circuit breaker also auto-rolls back failed starts |
| Backups | RDS automated, 14 days PITR; final snapshot on stack deletion |
| Raw archive | `s3://<RawBucketName>/raw/phone_trip_v1/tenant=…/driver=…/date=…/` |

Never delete the Secrets Manager peppers: they key stored credential digests and
the Firebase-uid → driver-ID mapping. They are retained even if the stack is deleted.

## Known limits of this pilot

- Single-AZ database (Multi-AZ is a one-line change, roughly doubles DB cost).
- Signed-in trip sync is automatic with a durable multi-trip offline queue; a user-started trip preserves minimized GPS evidence in the background.
- Email/password only. Adding Google/Apple sign-in needs native modules; if
  Google sign-in is added on iOS, Apple requires Sign in with Apple too.
- `/v1/auth/register` (console workspace sign-up) is publicly reachable; restrict it
  before a public launch if workspace self-registration is not intended.
