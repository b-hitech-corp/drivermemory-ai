# DriverMemory internal device acceptance record

Status: **NOT RUN**. Copy this record per candidate revision. An automated
build does not populate or approve these results.

## Candidate and sign-off

| Field | Value |
| --- | --- |
| Full Git commit | NOT RECORDED |
| Android EAS build ID / app version | NOT RECORDED |
| iOS EAS build ID / app version | NOT RECORDED |
| CI run ID and conclusion | NOT RECORDED |
| Android model / OS / tester / date | NOT RECORDED |
| iPhone model / OS / tester / date | NOT RECORDED |
| Environment approval verified by | NOT RECORDED |
| Open blocking defects | NOT ASSESSED |
| Internal-pilot approval | NOT APPROVED |

Use non-sensitive test data. Begin while parked on a bench. Any movement test
requires an authorized closed course, a secured phone, and a separate observer.
The driver must not operate the app while driving. Do not test interruption
scenarios by distracting a driver on a public road.

## Required cases

Record PASS/FAIL, sanitized evidence, and a defect reference for each platform.
NOT RUN is not a pass. Do not silently treat an unsupported device as a pass.

| ID | Procedure and expected outcome | iPhone | Android |
| --- | --- | --- | --- |
| M01 | Install the exact signed artifact; cold-launch three times without a development server. No crash or blank screen. | NOT RUN | NOT RUN |
| M02 | Deny location on fresh install, then revoke it in OS settings. Clear guidance; no capture until explicitly authorized again. | NOT RUN | NOT RUN |
| M03 | Deny/unavailable motion or gyroscope. Document OS-specific behavior; speed-only fallback remains labeled, with missing IMU evidence. | NOT RUN | NOT RUN |
| M04 | Deny camera. Telemetry works without video. No microphone prompt or audio in any recorded clip. | NOT RUN | NOT RUN |
| M05 | Cancel/revoke while a permission prompt or GPS setup is pending, then grant the pending prompt. No late listeners, samples, or clip are retained. | NOT RUN | NOT RUN |
| M06 | Enable detection with good stationary fixes. No saved trip before driver confirmation. Capture timestamps increase; actual sampling intervals and units are recorded. | NOT RUN | NOT RUN |
| M07 | Mark passenger, assisted, ADS, and unknown-mode trips. None contribute to human-driving evidence. Movement alone is not identity. | NOT RUN | NOT RUN |
| M08 | In the controlled test setting, remove GPS or create stale/missing speed/course. Missing evidence stays absent and a stale stationary fix cannot authorize a start. | NOT RUN | NOT RUN |
| M09 | During an explicitly started trip: lock the screen, switch apps, open multitasking/notification views, and simulate a call. Background GPS remains active; after returning and parking, the saved timestamps span the background interval. Android shows its persistent location notification. | NOT RUN | NOT RUN |
| M10 | During setup: dismiss a permission dialog and return to the app. Distinguish temporary permission-dialog inactivity from an interrupted active trip; no stuck Starting state. | NOT RUN | NOT RUN |
| M11 | Record the optional silent clip. Check duration/file-size limits, approximate timing label, cancellation, and manual parked review. No claim of automated light recognition. | NOT RUN | NOT RUN |
| M12 | Revoke and delete during capture and while a clip finishes. All managed files are gone before success is reported; delayed callbacks cannot restore them. Verify with approved native instrumentation, not only UI emptiness. | NOT RUN | NOT RUN |
| M13 | Open/cancel an export share sheet while revoking collection. Pending export/cleanup cannot recreate data after deletion. Already-shared external files are explicitly outside local deletion. | NOT RUN | NOT RUN |
| M14 | Delete, restart, and repeat deletion. No trip or video reappears. Inspect app-managed storage through an approved test harness; retain only sanitized counts/paths as evidence. | NOT RUN | NOT RUN |
| M15 | Simulate low storage and camera failure. Then force process termination during an active trip and relaunch. Minimized background GPS is finalized as an interrupted local trip; no fabricated score appears when evidence is insufficient. Document any orphan-camera cleanup defect. | NOT RUN | NOT RUN |
| M16 | Test expiry across a later app launch using a controlled test clock/fixture. Document lazy cleanup; never claim deletion happened while the closed app was not executing. | NOT RUN | NOT RUN |
| M17 | Inspect exported JSON and signed-in automatic sync traffic. No coordinates, audio, raw-video path, or operator API key leaves the device. Check diagnostic logs for sensitive content. | NOT RUN | NOT RUN |
| M18 | Deny background location while allowing foreground location. The app clearly labels the foreground-only fallback, offers OS settings, and still permits a foreground trip without claiming background continuity. | NOT RUN | NOT RUN |
| M19 | End a background trip normally, then wait and relaunch. The OS location indicator/service is gone and no new GPS batches appear after Stop capture. | NOT RUN | NOT RUN |

## Evidence per case

```text
Case ID:
Platform / model / OS:
Git commit / EAS build ID:
App permissions before the test:
Steps actually performed:
Expected outcome:
Observed outcome:
PASS / FAIL:
Sanitized evidence reference:
Defect reference and retest build, when applicable:
Tester / date:
```

Never attach credentials, private install URLs, device UDIDs, location traces,
identifiable road footage, or real insurance/customer data to this record.
A bench pass does not establish measurement accuracy or background reliability.
Background trip continuity must be verified separately with screen lock, app
switching, interruption, permission denial and process termination on both OSes.
