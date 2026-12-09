# Runner Trail Recalibration, Fused Compass, Hybrid GPS Checkpoints & Wear OS Design

Date: 2026-12-09
Status: Approved (Approach A, Hybrid Timing Split + Future Live Hub Readiness)

## 1. Requirements & Non-Functional SLOs

### Functional Requirements (Ordered Execution)
1. **Pre-Start Recalibration & GPX Corridor Alignment**:
   - Before live run tracking starts, runners run a pre-start recalibration gate that settles GNSS lock (target accuracy <= 15 m, sample spread <= 12 m over >= 3 samples, with explicit canopy override when <= 35 m), checks compass/magnetometer calibration quality, and anchors the runner onto the configured GPX route when within the course corridor (<= 50 m).
   - During active course runs, incoming filtered fixes within the course corridor (enter <= 50 m, exit hysteresis > 65 m) snap smoothly onto the GPX polyline using directional + forward-chainage scoring (informed by Tian et al. ICDE 2025, `https://arxiv.org/pdf/2508.10460v1`, and Yang & Meng, `https://arxiv.org/pdf/1409.0791v1`), interpolating intermediate route vertices across turns so the rendered trail hugs curves while archiving `rawLat` and `rawLon` for auditability.
2. **Accurate Fused GPS Head & Live Compass HUD**:
   - Fuse native Android `SensorManager` (`TYPE_ROTATION_VECTOR` + magnetometer accuracy) or web `deviceorientationabsolute`/`deviceorientation` (screen-orientation compensated) with GNSS Course-Over-Ground via speed-adaptive circular complementary filtering: trust tilt-compensated compass at stationary/slow speeds (`< 1.4 m/s`), smoothly blend toward GNSS COG while running (`>= 1.4 m/s`) to suppress urban/ferrous magnetic distortion (Zakharchenko et al., IEEE Sensors 2024, `https://arxiv.org/pdf/2402.09427v2`; Lisus et al., IEEE RA-L 2021, `https://arxiv.org/pdf/2109.04868v1`).
   - Fix `RouteMapCanvas` GPS head rotation using MapLibre GL JS v6 `Marker({ rotationAlignment: 'map', pitchAlignment: 'map' })` + `setRotation(headingDeg)`, adding a crisp directional cone/beam, route-snap ring state, and an interactive Compass Rose HUD with North-Up / Heading-Up camera toggle and magnetic calibration warning.
3. **Hybrid GPS Checkpoint Trigger -> Timing Page + Mandatory Toggle**:
   - Add per-checkpoint `mandatory?: boolean` on `Checkpoint` (defaults to `true` when omitted for backward compatibility), editable in Race Setup and toggleable live in Timing Console.
   - Update `timing.ts` so `missingIntermediateLabels` only flags checkpoints where `mandatory !== false`, add `ChipReadSource = 'manual' | 'rfid-bridge' | 'gps-checkpoint'`, expose `source` on `RunnerSplit`, and enforce deterministic source precedence: **RFID and manual scans always override `gps-checkpoint`** when both exist for the same `(bibNumber, checkpointId)`.
   - Add a client geofence/chainage crossing detector (`checkpointTrigger.ts`) with offline retry buffering that submits authenticated crossings to `POST /communityApi/runs/checkpoint-pass`.
   - Server validates Firebase ID token, caller's registered or claimed bib in `raceId`, non-completed race state, checkpoint geofence proximity against the published route's `timingCheckpointId` marker, and deterministic idempotency (`gps_${raceId}_${bibKey}_${checkpointId}`), writing a `chipReads` document with `source: 'gps-checkpoint'` and upserting an opt-in-ready `liveRunnerPresence` record (`bibNumber`, `displayName`, `chainageM`, `lat`, `lon`, `headingDeg`, `lastCheckpointId`, `updatedAt`) for future Live Hub live-runner-names tracking.
4. **Upgraded Trail Tracking & Timing UI**:
   - Refactor `RunnerRecordPanel` and `RunnerRecordViews` with the Pre-Start Calibration & GPX Alignment card, Compass Rose HUD, Heading-Up toggle, redesigned directional GPS head cone, route-snap/off-route bearing indicator, and live Checkpoint Progress Strip.
   - Update `RaceSetupPanel` and `TimingConsole` with mandatory checkpoint toggles and distinct `GPS` vs `RFID`/`Manual` badges.
5. **Wear OS Runner Compatibility (Native `:wear` + Phone Bridge)**:
   - Add a standalone-capable native Kotlin + Jetpack Compose Material 3 `:wear` module in `android/wear` sharing `applicationId "com.racepulseph.app"`, `<uses-feature android:name="android.hardware.type.watch" />`, `com.google.android.wearable.standalone=true`, and unique `versionCode = 200000 + phoneVersionCode` synced in `scripts/release-version.cjs`.
   - Add phone-side Capacitor `WearSyncPlugin` (`play-services-wearable` `DataClient` + `MessageClient`) and `CompassSensorManager` (`TYPE_ROTATION_VECTOR`) so phone and watch synchronize the active GPX course, checkpoints, calibration status, live telemetry, and watch-triggered checkpoint crossings while allowing standalone wrist recording when untethered.

### Non-Functional SLOs
- Heading cone update latency: < 50 ms UI frame response (`transform` GPU only, < 300 ms transitions, honors `prefers-reduced-motion`).
- Checkpoint pass endpoint p95 latency: < 400 ms (`asia-southeast1`), 100% idempotent on retries, zero client-forged `chipReads` writes.
- Offline resilience: checkpoint crossings and watch GNSS fixes survive network loss and sync automatically on reconnect.

## 2. Load Estimate (1,000-Runner Race Baseline)

- **Checkpoint Pass Requests**: 1,000 runners x 4 checkpoints over 2 hours = **0.55 avg RPS**, **15 to 25 peak RPS** during the opening checkpoint pack burst.
- **Firestore Storage Growth**: ~600 B per `gps-checkpoint` `ChipRead` x 4,000 crossings = **~2.4 MB per 1,000-runner race**; ~300 B per `liveRunnerPresence` doc x 1,000 runners = **~300 KB**.
- **Network Bandwidth**: ~1 KB request + response per crossing = **~25 KB/s peak**.
- **Future Live Hub Guardrail**: Live runner positions are NOT streamed at 1 Hz to Firestore today (which would cause 3.6M writes/hr per 1,000 runners). The shared `LiveRunnerTelemetrySnapshot` contract is designed for throttled 15 to 30 s batching or RTDB fan-out when Live Hub live runner names ships next.

## 3. Simplest Viable Architecture (Monolith-First)

- Keep all server-validated checkpoint writes inside the existing `communityApi` Cloud Function monolith (`functions/checkpoint-pass-service.js` mounted under `/runs/checkpoint-pass`). No separate microservice or queue broker is needed below 200 peak RPS.
- Keep all spatial math (`compassFusion.ts`, `routeCalibration.ts`, `anchoring.ts`, `checkpointTrigger.ts`) in pure, deterministic, zero-DOM TypeScript modules with mirrored Kotlin domain engines (`GpsRouteMatcher.kt`, `CompassHeadingEngine.kt`, `CheckpointGeofenceEngine.kt`) in `:wear` so both platforms share identical tolerances and pass automated unit tests.
- Scaling trigger: if concurrent active races exceed 10,000 simultaneous runners streaming live positions to Live Hub, move `liveRunnerPresence` updates to Firebase Realtime Database (RTDB) while keeping official `chipReads` in Firestore.

## 4. Data, Consistency & Security Boundaries

- **Authn vs Authz**: `POST /runs/checkpoint-pass` derives `actorUid` strictly from verified Firebase ID token (`admin.auth().verifyIdToken`), never from `req.body`. Bib ownership is resolved server-side from `runners` or `runnerClaims` matching `(raceId, uid)`.
- **Geofence & Anti-Spoof Verification**: Server loads the published route publication (`routePublications/{publicationId}` or active race publications) and verifies Haversine distance from `(rawLat, rawLon)` to the `timingCheckpointId` marker coordinate is within `Math.min(120, Math.max(45, 35 + accuracyM))` m, accuracy <= 65 m, and race is not marked `completedAt`.
- **Idempotency & Concurrency**: Deterministic document ID `gps_${raceId}_${normalizedBib}_${checkpointId}` inside a Firestore transaction (`db.runTransaction`). Replays return `{ replayed: true }` with `200 OK` without duplicating reads.
- **Firestore Rules**: `chipReads` continues to deny direct client creates by runners (`racePermission('timing.scan', ...)` only); `isValidChipRead` accepts `source == 'gps-checkpoint'` and optional GPS metadata fields so staff tools and Admin SDK writes validate cleanly. `liveRunnerPresence` allows authenticated organizer/public reads only when race live tracking is enabled, with `allow write: if false` (Admin SDK only).

## 5. Short ADR (Architectural Decision Record)

- **Decision**: Implement Approach A: unified route-snapped GNSS + speed-adaptive compass fusion + hybrid server-verified GPS checkpoint splits + standalone-capable native Compose `:wear` module with phone Wearable Data Layer sync.
- **Rejected Alternatives**:
  - *Thin companion-only watch app (`standalone="false"`)*: Rejected because runners frequently race without carrying a phone and Play Store hides non-standalone apps on LTE watches.
  - *Direct client Firestore writes to `chipReads`*: Rejected because runners could forge checkpoint splits and bypass geofence/registration verification.
  - *1 Hz Firestore live-location streaming today*: Rejected due to 30x unnecessary write amplification before Live Hub live-names launches.
- **Revisit Thresholds**: Revisit RTDB/WebSocket fan-out when Live Hub live runner names goes live with > 500 concurrent tracked runners; revisit Wear OS map tile rendering if Google Play releases low-memory vector tiles for Wear OS Compose.
