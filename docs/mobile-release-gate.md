# Internal mobile release gate

This runbook applies to the supervised DriverMemory pilot with user-started
background trip continuity.
Passing it authorizes internal device evaluation, not public distribution,
insurance use, validated driving scores, or autonomous-vehicle control.

## What this change supplies

- `Phone-first pilot`: post-merge, pull-request, manual, and reusable checks.
  JavaScript tests, Python tests, locked native JavaScript exports, and the
  existing browser checks must all succeed before the signing job runs.
- `Mobile dependency lock`: an explicit one-time resolution workflow. It emits
  a reviewed-input artifact, not an automatic commit, signed build, or release.
- `Mobile internal preview`: manual-only, master-only builds of an exact
  approved commit, using a pinned EAS CLI and an explicitly internal profile.
  It waits for EAS completion and rejects queued, failed, missing-platform,
  store-distribution, and wrong-commit results.
- A sanitized build-identity record. It deliberately says physical-device
  validation is `NOT_RUN` and omits private artifact-download URLs.
- Capture startup cancellation, active-session interruption handling, and
  serialized startup reads/exports/deletion. Device behavior remains unverified.

`mobile/package-lock.json` is now included as a candidate dependency lock.
The native CI gate still requires `npm ci`, Expo compatibility checks, both
bundle exports, and review of dependency changes. A passing JavaScript bundle
is not a signed build or a physical-device result.

## 1. Unblock the GitHub runner

The observed merge run for commit
`e268bb62280d0136269e9ef6084d3aab5f46f951` was run `34428871389`.
It reported `startup_failure` with no check runs. A retry request returned
403, "This workflow run cannot be retried". No specific billing, action-policy,
YAML, or runner diagnosis was exposed by the connector.

An administrator should read that run's Summary annotation in GitHub and fix
only the stated restriction. Do not weaken policies, increase a budget, or
assume these workflow edits resolve an account-level blocker. Record the exact
annotation, remediation, and a subsequent run ID. Vercel web deployment checks
are separate from GitHub Actions and from native EAS signing.

## 2. Verify the dependency lock

Review `mobile/package-lock.json` against `mobile/package.json`, then run the
checks below at the exact candidate revision. If the manifest changes, resolve
the lock again. **Mobile dependency lock** remains available as a read-only
workflow for a fresh resolution; use an artifact from a successful run only.

Equivalent local commands from the repository root, with Node.js 22:

```bash
cd mobile
npm ci
npx --no-install expo install --check
npm test
npm run bundle:ios
npm run bundle:android
cd ..
node scripts/mobile-release-preflight.mjs
```

Resolve compatibility failures rather than using `--force`. Review dependency
changes and security findings before approving the lock. These commands do not
compile or sign an IPA/APK. Python/browser dependencies are not fully locked by
this change; this gate locks the mobile npm graph and EAS CLI specifically.

## 3. Complete the account-owner signing setup once

Use the intended Expo organization and authorized Apple Developer account.
Do not paste passwords, tokens, device identifiers, keystores, certificates,
or provisioning profiles into tickets, source files, or chat.

After the dependency lock is installed, from `mobile/`:

```bash
npx --no-install eas login
npx --no-install eas init
npx --no-install eas build:configure
# Register the intended physical iPhone before building for it:
npx --no-install eas device:create
npx --no-install eas build --platform android --profile preview
npx --no-install eas build --platform ios --profile preview
```

Confirm `com.drivermemory.pilot` is appropriate/available for each account.
Commit only the public configuration: the correct `expo.owner` and
`expo.extra.eas.projectId` in `mobile/app.json`, and any reviewed configuration
changes from setup. Do not invent an Expo project ID. Preserve internal
preview distribution, preview environment, Android APK output, and
`ios.simulator: false`. The CLI pin is 25.2.0, verified against Expo's CLI
reference when this change was authored, not a claim of perpetual latest.

The initial interactive builds establish remote signing credentials. The CI
workflow uses `--freeze-credentials`: it does not silently repair signing or
expand ad hoc provisioning. New iPhones may require a refreshed provisioning
profile through the authorized account owner. These are ad hoc iPhone builds,
not TestFlight submissions. No store submission is automated here.

## 4. Configure release authorization in GitHub

An administrator must create the **mobile-preview** environment, restrict
its deployment branches to **master**, and configure required reviewers where
the account plan supports them. A YAML `environment` reference does NOT create
review protection. Do not claim protected approval is enabled until verified
in repository settings. Where required reviewers are unavailable, keep token
access tightly controlled and document the manual approval process.

Put `EXPO_TOKEN` in that environment's secrets, using an account/robot with only
the project access needed. No Apple password belongs in GitHub. Do not place
production data or production-only secrets in EAS's preview environment.
Token authentication and project access must be established by the owner.
The GitHub connector used here cannot install this environment policy or
supply the user's Expo credentials.

Run **Mobile internal preview** on master, enter its exact full commit SHA,
select Android, iOS, or both, and explicitly approve use of EAS build quota.
The workflow reruns the entire mobile CI at that revision before signing.
It does not use `pull_request_target`, inherit secrets into pull-request
checks, submit to stores, change billing, or alter repository protection.

If a workflow is cancelled or times out after submitting an EAS build, inspect
and, when appropriate, cancel that build in EAS too. Stopping the GitHub runner
does not establish that remote EAS work stopped. Obtain installation links
from the authenticated EAS project; distribute only to authorized testers.

## 5. Validate the actual signed builds

Use `docs/mobile-device-test-record.md`. Associate each result with the exact
Git commit and EAS build ID, phone model, OS version, and tester. Do not copy
private install links or real driving traces into the repository.

All scenarios must pass on a supported physical iPhone and Android phone,
with no open capture, consent, deletion, or crash-blocking defects. Rebuild
and retest a changed revision; results from an older binary are not a sign-off.
A successful EAS response alone is not proof of signature validity, successful
installation, reliable sensors, deletion, or safe field behavior.

## Known remaining limits

Native storage is not encrypted by this app. Device-level deletion proof and
cleanup of orphaned camera files after process death remain release blockers for
sensitive production data. Active trip metadata and minimized background GPS
batches are crash recoverable; a recovered trip is finalized on the next launch.
Phone IMU delivery in the background remains operating-system dependent, so GPS
speed/course remains the continuity source. Expiry cleanup still runs on a later
launch rather than at an exact wall-clock deadline.

Unit tests use injected native adapters and synthetic EAS response fixtures.
The preflight is a structural check; `npm ci` performs actual graph/integrity
validation. Native signed builds, physical-device behavior, and the live EAS
API contract still need their own validation. Do not mark those as passed based
on unit tests or JavaScript bundle exports.

## Primary references

- https://docs.expo.dev/build/building-on-ci/
- https://docs.expo.dev/eas/cli/
- https://docs.expo.dev/accounts/programmatic-access/
- https://docs.expo.dev/build/internal-distribution/
- https://reactnative.dev/docs/appstate
