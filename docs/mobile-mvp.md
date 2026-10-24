# Phone-first MVP: product and implementation boundary

## Product thesis

DriverMemory is for people who enjoy driving and want their driving preferences
to remain theirs when they change cars or eventually choose an automated ride.
That is a product thesis, not a claim that a majority of future users will keep
driving or that every OEM will accept this profile.

The uploaded concept did not name a mobile framework. This implementation uses
Expo/React Native for iOS and Android and the existing DriverMemory backend as
the authoritative behavior engine. The dependency-free web companion shares
its preview/validation logic with the native app.

## What is implemented

| Area | Pilot behavior |
| --- | --- |
| Motion prompt | Foreground motion or sustained speed marks a possible trip; never identifies the driver. |
| Confirmation | Driver role and automation mode are explicit. Reliable stationary GPS plus a parked acknowledgment gate starting a trip. |
| Phone capture | Speed, course, GPS accuracy, gravity-free phone-frame acceleration and phone-frame angular velocity. Coordinates are discarded. |
| Camera | Separately authorized, road-facing, silent clip; maximum 30 seconds/20 MB. No background camera or continuous recording. |
| Light review | Manual yellow-light annotations within a clip, with unverified lane relevance and no stop/go judgment. The shared core also supports red/green annotations. |
| Preview | Descriptive GNSS-derived metrics and visible coverage/data gaps; no fabricated learned embedding or risk score. |
| Portability | Versioned aggregate profile and driver-selected comfort preference in JSON. No connected OEM or vehicle commands. |
| Insurance | Explicit local aggregate preview and a hypothetical 10% calculator. No partner, quote, data sale, or transmission. |
| Backend bridge | Signed-in trips enter a durable offline queue and sync automatically through the authenticated API. PostgreSQL is the user-history source; S3 holds the sanitized telemetry archive. |
| Deletion | Local offline data can be erased independently. Account deletion removes the account and server-side trip history through the API. |

## Measurement design

DeviceMotion acceleration is in m/s^2 in phone axes; Gyroscope uses rad/s.
Sensors are subscribed at approximately 10 Hz. The app retains the latest fresh
vectors plus a bounded per-GPS-window summary containing sensor counts and peak
magnitudes. It does not retain a high-frequency raw IMU stream. A driver must
confirm before capture that the phone is fixed in its support and will not be
handled during the trip. This confirmation is self-reported, not hardware
attestation.
The schema never calls phone movement an accelerator-pedal measurement.

Speed differences estimate path-longitudinal acceleration. Speed multiplied
by course change estimates lateral acceleration. The importer requires both
endpoints to have accuracy <=20 m, speed >=4.5 m/s, usable course, 0.5-5 s
spacing, turn rate <=35 degrees/s, and acceleration magnitude <=12 m/s^2.
These are pilot filtering heuristics, not validated error bounds. Low-speed
maneuvers and invalid/gapped intervals are intentionally missing. The web
preview can show longitudinal evidence without course; canonical import
requires both axes because the current TelemetrySample schema requires them.

A motion sensor cannot distinguish driver/passenger, human/ADS, car/train, or
which lane a traffic light governs. Roles/modes here are self-reported; exports
are unsigned and can be edited. Demo labeling is a safeguard, not tamper-proof
attestation. Pedals, headway, true vehicle-frame acceleration, legal speed
limits, road/weather context, and driver identity are not observed reliably.
Even on a fixed support, phone axes require mount-orientation calibration before
they can be treated as vehicle longitudinal/lateral axes. The pilot therefore
uses GPS speed/course as the scoring reference and displays IMU peaks as separate
supporting evidence until physical-device calibration is completed.
Camera/sensor alignment uses the device clock around recordAsync; exact first
frame alignment and monotonic clock calibration are not implemented.

## Privacy and insurance product rules

The app requests permissions just in time. No route coordinates, microphone,
advertising identifiers, advertising SDKs, cloud credentials, or insurer API
is included. A signed-in user's completed trips sync automatically when the
network is available. The upload contains trip timing, speed, heading, GPS
accuracy and bounded accelerometer/gyroscope summaries. The companion processes
imported data in memory and renders imported strings as text, not HTML.

Native queue files are app-private but **not encrypted by this application**.
Multiple completed trips survive restarts with pending, uploading, uploaded or
failed status. Uploaded raw local files are retained briefly for recovery and
then removed after seven days; PostgreSQL remains the user-history source and
the sanitized telemetry archive is stored in S3. A user-started trip writes
minimized GPS batches through the native background location task and is
recovered on next launch after process loss. Phone IMU delivery is not promised
while backgrounded. These limits make this a supervised/test-data pilot, not a
validated production driving recorder.

A future insurance integration must name the recipient and permitted purposes,
show exact fields and retention, separate quote eligibility from ongoing
underwriting/renewal use, record a versioned consent receipt with expiry, allow
revocation, and explain effects that might be unfavorable. No bulk sale,
precise route export, or raw-video export should be the default. Obtain
jurisdiction-specific privacy/insurance review and an actual partner agreement
before offering a financial benefit. The 10% figure is only arithmetic on a
user-entered assumption, never a promised or currently available discount.

## Release gates, in order

1. Build and run on physical iOS/Android devices. Test permission denial,
   startup cancellation, foreground/background transitions, phone calls,
   missing GPS, tunnel gaps, passenger/train/walking false positives, camera
   interruption, revocation during capture/export, storage limits, and deletion.
   Test only while parked or with a separate observer on an authorized closed
   course. Driver phone interaction during road testing is not acceptable.
2. Lock dependencies and complete native bundle/build checks. Validate the
   implemented atomic multi-trip queue, account-to-driver binding, short-lived
   credentials, retry/idempotency and server deletion on physical devices and
   in the deployed PostgreSQL environment. Add encryption for sensitive local
   trip files. Do not ship a tenant-admin key in the mobile app.
3. Calibrate sensors and quantify error against authorized reference telemetry.
   Validate the OS-native background location task for battery, privacy,
   reliability and platform policy. The current app continues only a trip the
   user explicitly starts; it does not automatically detect or start trips.
4. Add a validated on-device perception model with temporal tracking and lane
   relevance before calling light recognition automated. Keep uncertain events
   unknown; do not convert a yellow light into a simple good/bad driver score.
5. Pilot a named insurer's limited report/benefit with explicit purpose consent,
   fairness/error analysis, partner-approved validation, and clear pricing terms.
6. Integrate only through approved OEM interfaces. Test advisory preference
   translation, capability discovery, clamping, and simulation before any car
   consumes the profile. No steering/throttle/brake actuation is implemented.

## Primary technical references

- Expo SDK compatibility: https://docs.expo.dev/versions/latest/
- SDK 57 dependency manifest: https://github.com/expo/expo/blob/sdk-57/packages/expo/bundledNativeModules.json
- DeviceMotion axes and units: https://docs.expo.dev/versions/v57.0.0/sdk/devicemotion/
- Gyroscope: https://docs.expo.dev/versions/v57.0.0/sdk/gyroscope/
- Camera and local recording: https://docs.expo.dev/versions/v57.0.0/sdk/camera/
- Location and foreground/background limitations: https://docs.expo.dev/versions/v57.0.0/sdk/location/
- Apple activity classification: https://developer.apple.com/documentation/coremotion/cmmotionactivity

These references describe platform interfaces, not evidence that this pilot's
thresholds or sensor estimates are validated.
