# Internal mobile release gate

This runbook applies to the supervised, foreground-only DriverMemory pilot.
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

No dependency lock is invented in this change. The authoring environment could
not reach npm, so a valid lockfile must be resolved, installed, and reviewed in
an environment with network access. Native CI deliberately fails with an
explicit preflight message until the lock is committed. Do not switch it back
to an unlocked install to make the release gate green.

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

## 2. Resolve and commit the dependency lock

After this change is merged, run **Actions -> Mobile dependency lock -> Run
workflow -> master**. Use an artifact from a SUCCESSFUL run only. Review its
source commit, package manifest, lockfile, and hashes. Commit
`mobile/package-lock.json` through a reviewed pull request against the same
manifest. If the manifest has changed since resolution, resolve again.
The workflow has read-only GitHub permissions; it never pushes a generated
lock or grants itself write access.

Equivalent local commands from the repository root, with Node.js 22:

```bash
cd mobile
npm install --package-lock-only --ignore-scripts --no-audit --no-fund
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
`ios.simulator: false`. The CLI pin is 23.2.0, verified against Expo's CLI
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

Native storage is not encrypted by this app. Crash-recoverable storage,
cleanup of orphaned camera files after process death, and device-level deletion
proof remain release blockers for sensitive production data. This patch
serializes in-process reads/exports/deletes and waits for a pending clip before
announcing deletion; it does not implement crash-atomic storage or recall files
already shared externally. A foreground process kill can lose an unfinished
trip. Expiry cleanup still runs on a later launch, not exactly at 24 hours.

No native dependency installation, signed binaries, physical-device tests,
or live EAS response validation were completed in the authoring environment.
Unit tests use injected native adapters and synthetic EAS response fixtures.
The preflight is a structural check; `npm ci` performs actual graph/integrity
validation. Native builds, bundle exports, and the EAS API contract still need
the online workflow runs. Do not mark those as passed based on these unit tests.

## Primary references

- https://docs.expo.dev/build/building-on-ci/
- https://docs.expo.dev/eas/cli/
- https://docs.expo.dev/accounts/programmatic-access/
- https://docs.expo.dev/build/internal-distribution/
- https://reactnative.dev/docs/appstate
