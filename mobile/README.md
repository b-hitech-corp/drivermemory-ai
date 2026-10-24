# DriverMemory AI - phone-first pilot

**Love the drive. Keep your identity.**

This adds iPhone/Android app source, a working local browser companion, and two
reviewed paths into the existing DriverMemory ingestion/Behavior Agent: the
operator-controlled JSON bridge and an explicit short-lived driver-scoped API
sync. It does not replace the tenant console under `app/`.

## Try the browser companion (no npm dependencies)

From the repository root:

```bash
node mobile/build-companion.mjs
python3 -m http.server 8080 --bind 127.0.0.1 --directory mobile/dist-companion
```

Open `http://127.0.0.1:8080`. Select **Explore synthetic demo**, export a passport,
or open a JSON trip exported by the phone app. Data stays in browser memory;
the browser companion has no upload endpoint, analytics, or persistent browser
storage.

For Vercel, use a separate project with Root Directory `mobile` and Framework
Preset `Other`. `mobile/vercel.json` builds only the static companion. No API
key or environment variable is needed for the companion. This change does not
deploy it for you.

## Run the phone app

Requires Node 22.13+, npm access, and a physical iPhone or Android phone.
The dependency set follows Expo SDK 57's published compatibility manifest.

```bash
cd mobile
npm ci
npx expo install --check
npx expo start
```

For an interface review without a car, tap **Load interface demo**. The app
loads a clearly labeled synthetic trip so the score, metrics, and event timeline
can be reviewed in Expo Go. Demo trips stay local and cannot be synced to the
DriverMemory API.

Use an SDK-compatible Expo Go client, or build a native app with
`npm run ios` / `npm run android` and the corresponding native toolchain.
An internal build profile is provided in `eas.json`; Apple/Expo credentials,
signing, provisioning, and any build charges are your responsibility.
The repository includes `package-lock.json` for reproducible installation.
Re-run `npm ci`, `npx expo install --check`, the tests, and both bundle exports
whenever the dependency manifest or lock changes.

## Driving snapshot and trip history

The mobile dashboard now displays a provisional 0–100 **driving smoothness**
score for the latest confirmed human-driven trip. It is calculated locally from
reliable GPS speed and course intervals and requires a self-reported fixed phone
mount. The display stays blank until there
are at least 60 reliable intervals, at least 60% reliable coverage, and a trip
lasting at least one minute. Braking, acceleration, and cornering components
use 90th-percentile motion estimates. Possible hard braking, rapid acceleration,
and sharp corner events use a 3 m/s² pilot threshold and are separated by six
seconds per type. The overall score averages available components and applies
a bounded event-rate penalty. These constants are uncalibrated pilot heuristics,
not a validated safety, insurance, or driver-ranking model.

The dashboard and event timeline use the durable trip history returned by the
API together with any trips still waiting in the phone's offline queue. The
synthetic interface demo is kept separate and never replaces real history.
There is no route map, peer percentile, automatic camera event recognition, or
validated coaching model. Phone gyroscope and accelerometer readings
are sampled at about 10 Hz and summarized between GPS fixes with counts and peak
magnitudes. They help suggest a possible trip, appear as separately labeled
phone-sensor evidence beside possible events, and are included in the sanitized
trip upload for future calibration and model work. They are not treated as
calibrated vehicle-frame braking or cornering measurements.

While parked, secure the phone in a rigid support, confirm it will not be
handled during the trip, then enable local collection and detection. Wait for
several recent and accurate GPS readings while the phone stays still, select
human/assist/ADS/unknown, and confirm that you are the driver. Motion alone only
suggests a possible trip.
Enable the optional road camera before starting. It records one silent clip,
up to 30 seconds or 20 MB, not continuous dashcam footage. Stop when safe;
GPS capture continues for the active trip when the screen locks or the app is
backgrounded. Coordinates are discarded before background batches are stored.
Phone IMU delivery may pause in the background. Review and manually tag a light
only while parked. A completed trip is placed in the durable local queue. Signed-in
users sync automatically; offline trips retry when the app reconnects.
Successfully synced raw trip files are removed from the local cache after seven
days; the durable history remains available from PostgreSQL through the API.

## Direct driver-scoped API sync

The app never contains a tenant-wide API key. Users authenticate with Firebase;
the API exchanges the Firebase token for a short-lived, driver-scoped
credential. Completed trips then sync automatically to:

```text
POST /v1/drivers/{driver_id}/phone-trip/telemetry
```

The short-lived credential remains in memory and is cleared when the app
backgrounds or exits. HTTP origins, URL credentials, URL paths/queries, invalid
driver IDs, and tenant-wide `dm_live_...` keys are rejected by the mobile
client. A 401 refreshes the user session before the queued trip is retried.

The request contains trip/schema identity, mounting confirmation,
driver/automation attribution, the telemetry-consent receipt, trip timing, and
each sample's timestamp, speed, accuracy, course heading, phone accelerometer,
gyroscope and bounded IMU summary. The API sync path does **not** send route
coordinates, clip metadata or URIs, manual annotations, interruption notes, or
unexpected fields.

The server independently validates the phone trip, rejects synthetic/demo
uploads, derives canonical GNSS motion evidence, and requires an active
server-side `telemetry_ingest` consent. Phone axes are retained as supporting
evidence in the raw archive and are not treated as calibrated vehicle-frame
evidence. PostgreSQL stores the durable trip summary, score version and event
timeline used by the history endpoints.

For local Expo Go development, copy the public configuration and restart Metro:

```bash
cp .env.example .env
npx expo start --clear
```

PowerShell equivalent:

```powershell
Copy-Item .env.example .env
npx.cmd expo start --clear
```

EAS preview and production builds receive the same public values from
`eas.json` or the matching EAS environment.

Do not put a credential in an `EXPO_PUBLIC_...` variable. Expo public variables
are part of the client bundle.

The short-lived API credential stays in memory and is recreated from the
Firebase session stored in the OS keychain/keystore. Deleting offline files from
the phone leaves the account history intact. **Delete my account** calls the
authenticated server endpoint, deletes the account's PostgreSQL trip history
and schedules deletion of that driver's S3 telemetry prefix.

## Operator-controlled import remains available

For supervised review or offline transfer, an operator can still explicitly
import an approved trip:

```bash
python scripts/import_mobile_trip.py phone-trip.json --output canonical-batch.json
```

For the synthetic browser example, add `--allow-demo`. Synthetic batches are
kept local and forced to `driving_mode=unknown`; the importer refuses demo
uploads. Passenger/unconfirmed trips produce no eligible canonical samples.

To upload real approved data through the operator path, first configure the
existing tenant SaaS API with ingestion consent enforcement and an active
ingest consent for the correct driver. Keep the operator's scoped credential
outside source control:

```bash
export DRIVERMEMORY_OPERATOR_API_KEY='your-scoped-operator-key'
python scripts/import_mobile_trip.py phone-trip.json \
  --api-url https://your-api.example \
  --driver-id your-approved-driver-id --confirm-upload
```

The importer checks `/health` for `consent_enforced=true`, uses the existing
`POST /v1/drivers/{driver_id}/telemetry` pipeline, and reports quarantine
counts. Use existing `/behavior` and `/profile` endpoints for the real 8D
Behavior Agent results. Do not treat phone consent receipts as verified
identity, signed consent, or authorization to send data to an insurer.

## Checks

```bash
node --test mobile/tests/*.test.mjs
python -m unittest discover -s tests -p test_mobile_import.py -v
# Optional offline browser check:
pip install playwright
python -m playwright install chromium
python scripts/verify_mobile_companion.py
```

The JavaScript suite covers capture/session behavior, privacy/export behavior,
release inputs, and the new API-client boundary: HTTPS-only endpoints,
credential/driver validation, minimum request bodies, safe retry semantics,
401 handling, and profile reads. Backend tests separately cover server-side
phone normalization, consent enforcement, driver isolation, scope checks,
idempotent retries, demo rejection, and poor-GNSS exclusion.

Native dependency installation, bundling, signing, real sensor/camera behavior,
and live backend sync still require the release pipeline and physical-device
validation. A JavaScript bundle is not a signed or hardware-tested app.

See `../docs/mobile-mvp.md` and `../docs/mobile-release-gate.md` for measurement
limits and release gates.
