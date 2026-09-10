# DriverMemory AI - phone-first pilot

**Love the drive. Keep your identity.**

This adds iPhone/Android app source, a working local browser companion, and an
operator-controlled bridge into the existing DriverMemory ingestion/Behavior
Agent. It does not replace the tenant console under `app/`.

## Try the browser companion (no npm dependencies)

From the repository root:

```bash
node mobile/build-companion.mjs
python3 -m http.server 8080 --bind 127.0.0.1 --directory mobile/dist-companion
```

Open `http://127.0.0.1:8080`. Select **Explore synthetic demo**, export a passport,
or open a JSON trip exported by the phone app. Data stays in browser memory;
there is no upload endpoint, analytics, or persistent browser storage.

For Vercel, use a separate project with Root Directory `mobile` and Framework
Preset `Other`. `mobile/vercel.json` builds only the static companion. No API
key or environment variable is needed. This change does not deploy it for you.

## Run the phone app

Requires Node 22.13+, npm access, and a physical iPhone or Android phone.
The dependency set follows Expo SDK 55's published compatibility manifest.

```bash
cd mobile
npm install
npx expo install --check
npx expo start
```

Use an SDK-compatible Expo Go client, or build a native app with
`npm run ios` / `npm run android` and the corresponding native toolchain.
An internal build profile is provided in `eas.json`; Apple/Expo credentials,
signing, provisioning, and any build charges are your responsibility.
Generate and review `package-lock.json` on the first successful installation,
then commit it before establishing a reproducible release pipeline.

While parked, enable local collection and detection. Wait for eight seconds
of reliable stationary speed readings, select human/assist/ADS/unknown, and
confirm that you are the driver. Motion alone only suggests a possible trip.
Enable the optional road camera before starting. It records one silent clip,
up to 30 seconds or 20 MB, not continuous dashcam footage. Stop when safe;
backgrounding the app stops capture. Review and manually tag a light only
while parked. Export your latest trip before replacing it with a new one.

## Existing backend integration

The app contains no tenant-wide API key and does not automatically upload.
An operator explicitly imports an approved trip:

```bash
python scripts/import_mobile_trip.py phone-trip.json --output canonical-batch.json
```

For the synthetic browser example, add `--allow-demo`. Synthetic batches are
kept local and forced to `driving_mode=unknown`; the importer refuses demo
uploads. Passenger/unconfirmed trips produce no eligible canonical samples.

To upload real approved data, first configure the existing tenant SaaS API
with ingestion consent enforcement and an active ingest consent for the
correct driver. Keep the operator's scoped credential outside source control:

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

The implementation run passed **32 JavaScript tests, 18 Python tests, and
10 offline Chromium checks**, including JSON download/import, passenger
exclusion, malformed imports, and a 390px layout. HTTP navigation was blocked
in the authoring environment, so browser checks inlined the actual HTML/CSS/JS
sources without a network request. The static build succeeded.

Native dependency installation, bundling, signing, real sensor/camera behavior,
and live backend upload were **not executed** in that environment. CI contains
separate native-bundle and backend-contract jobs to verify in a networked
runner; a JavaScript bundle is still not a signed or hardware-tested app.

See `../docs/mobile-mvp.md` for measurement limits and release gates.
