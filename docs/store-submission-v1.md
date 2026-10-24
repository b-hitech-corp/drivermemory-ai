# DriverMemory AI v1 store submission

Use this sheet for App Store Connect, TestFlight and Google Play Console. Keep
the declarations aligned with the production binary and the published privacy
policy.

## Product metadata

| Field | Value |
| --- | --- |
| App name | DriverMemory AI |
| Version | 1.0.0 |
| Bundle/package ID | `com.drivermemory.pilot` |
| App Store primary category | Lifestyle |
| App Store secondary category | Utilities |
| Google Play category | Auto & Vehicles |
| Support URL | `https://www.drivermemory.com` |
| Privacy policy URL | `https://www.drivermemory.com/privacy` |
| Account deletion URL | `https://www.drivermemory.com/delete-account` |
| Support email | `finetax@b-hitech.com` |
| Minimum audience | Licensed drivers, 18+ |
| Advertising | None |
| Export compliance | Standard/exempt encryption only (`ITSAppUsesNonExemptEncryption=false`) |

### App Store subtitle

Your private driving memory

### Google Play short description

Record phone-based driving evidence and review your driving insights.

### Full description

DriverMemory AI helps you build a private record of how you drive. With your
phone fixed securely in its support, the app can record GPS speed, heading and
accuracy together with bounded phone-motion summaries. A trip explicitly
started by the user continues when the screen locks or the app is backgrounded.

After parking, review trip duration, evidence quality, possible braking,
acceleration and cornering events, and descriptive smoothness insights. You can
export a portable profile. When you are signed in, completed trips sync
automatically to your private DriverMemory history. Offline trips remain queued
on the phone and retry when the app reconnects.

You stay in control. Motion sensor data is uploaded for trip analysis. Route
coordinates, microphone audio and road-camera clips are not uploaded. Background
location is active only between the user's Start trip and Stop capture actions.
You can delete the offline cache or permanently delete your account and synced
trips.

DriverMemory does not control a vehicle and does not provide a validated safety
or insurance rating. Set up and start capture only while safely parked. Do not
interact with the app while driving.

## Store privacy answers

Declare the following data sent off the device:

- email address, used for account authentication;
- first and last name, used for the user's account profile;
- pseudonymous user ID, used to associate consent, trips and profiles;
- trip start/end time;
- sample timestamps, speed, heading and GPS accuracy;
- accelerometer and gyroscope readings and bounded motion summaries;
- driver, driver-assist, automated-driving or unknown attribution;
- consent time, app version and mobile platform.

State that synced trip data is used for app functionality, analytics and model
improvement. Email is linked to the Firebase account. Driving records are stored
under a pseudonymous driver ID. The app has no ads, does not sell data, and does
not use advertising tracking.

Do not declare route coordinates, microphone audio or road-camera video as
server-collected data: the v1 sync payload does not upload them. Declare phone
motion/sensor telemetry as collected for app functionality, analytics and model
improvement. Declare and justify foreground and background location permissions:
background access preserves speed, heading, accuracy and timestamps only during
a user-started trip. Latitude, longitude and altitude are discarded on-device.
The app also requests optional camera access and optional photo-library access
for on-device features. The optional profile photo stays on the device and is
not server-collected in v1.

## Review instructions

1. Create an account in the app with a first name, last name, email address and
   a password of at least eight characters. The profile photo is optional. No
   invitation or paid subscription is required.
2. The **Load interface demo** action displays clearly labelled synthetic data
   and lets reviewers inspect Home, Trips, Insights and Profile without driving.
3. Real capture requires a physical phone and precise foreground location.
   Background permission is requested so an active trip can continue with the
   screen locked. The phone must be fixed in its support and the user must
   confirm they are parked before the Start trip action becomes available.
4. The optional camera clip is silent and remains on the phone. Denying camera
   permission does not block telemetry capture.
5. Sign in, record a real trip and stop after parking. The trip is placed in the
   offline queue and syncs automatically. If the network is disabled, reconnect
   and reopen the app to verify the safe retry.
6. Account deletion is available under Profile → Account → Delete my account and
   at `https://www.drivermemory.com/delete-account`.

## Release links

| Channel | Link | Status |
| --- | --- | --- |
| TestFlight external public link | `https://testflight.apple.com/join/ftCDKpyp` | Live |
| Temporary Android test APK | `https://expo.dev/artifacts/eas/iZI2TNW5SzGTkhgc4-lmxNcb6LOLTPIJWwEfqZbFLrk.apk` | Live until 7 November 2026 |
| Google Play testing opt-in link | Pending Play Console release | Pending |

The website currently exposes the Android APK as a time-boxed testing
exception. Replace it with the Google Play opt-in or production link before
the EAS artifact expires.
