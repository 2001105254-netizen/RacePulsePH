# Runner Trail Recalibration, Compass, Hybrid Checkpoints & Wear OS Implementation Plan

Spec: `docs/superpowers/specs/2026-12-09-runner-trail-checkpoints-wearos-design.md`

## Phase 1: Core Geospatial, Recalibration & Compass Engine (TDD)
1. **Failing tests first**: Create `tests/trail-recalibration-compass.test.ts` covering:
   - `compassFusion.ts`: circular angular wrapping (355 deg -> 5 deg), speed-adaptive blending (compass-dominant < 1.4 m/s, GPS COG-dominant >= 1.4 m/s), magnetometer interference fallback, screen-orientation compensation.
   - `routeCalibration.ts`: pre-start sample window settlement (`acquiring` -> `stabilizing` -> `calibrated`), high-accuracy lock (`<= 15m`), canopy override (`<= 35m`), GPX route corridor alignment & start-snap calculation.
   - `anchoring.ts` + `useRunnerGeolocation.ts`: snapped coordinate output (`snappedLat`, `snappedLon`, `routeTangentDeg`, `bearingToCourseDeg`), hysteresis corridor stickiness (enter 50m, exit 65m), out-and-back pass disambiguation.
   - `runRecorderEngine.ts`: route-snapped `ingestRunFix` preserving `rawLat`/`rawLon`, interpolating route vertices around bends so recorded trails hug GPX curves, and releasing to raw breadcrumbs when off-course.
2. Implement `src/lib/routes/compassFusion.ts`, `src/lib/routes/useDeviceCompass.ts`, `src/lib/routes/routeCalibration.ts`, and update `src/lib/routes/anchoring.ts`, `src/lib/routes/useRunnerGeolocation.ts`, `src/lib/runs/types.ts`, `src/lib/runs/runRecorderEngine.ts`, and `src/lib/runs/liveTrailTrack.ts`.
3. Run `npx tsx --test tests/trail-recalibration-compass.test.ts tests/gpx-route-foundation.test.ts tests/live-trail-track.test.ts tests/run-recorder.test.ts`.

## Phase 2: Hybrid GPS Checkpoints, Mandatory Toggle & Backend Validation (TDD)
1. **Failing tests first**: Create `tests/hybrid-gps-checkpoints.test.ts` and `tests/checkpoint-pass-api.test.cjs` covering:
   - `Checkpoint.mandatory` toggle: optional intermediate checkpoints never trigger `missingIntermediateLabels`; omitted `mandatory` defaults to `true`.
   - `ChipReadSource = 'gps-checkpoint'` precedence: GPS read fills split when alone; RFID/manual read overrides GPS read even if GPS timestamp is earlier; `RunnerSplit.source` preserved.
   - `checkpointTrigger.ts`: geofence entry + chainage crossing detection, monotonic deduplication, offline retry queue serialization/flush.
   - `functions/checkpoint-pass-service.js`: auth rejection, unregistered runner rejection, out-of-geofence rejection, completed-race rejection, idempotent replay, deterministic `chipReads` creation (`source: 'gps-checkpoint'`), and `liveRunnerPresence` upsert.
2. Implement `src/types.ts`, `src/lib/timing.ts`, `src/lib/runs/checkpointTrigger.ts`, `src/lib/runs/communityRunsClient.ts`, `functions/checkpoint-pass-service.js`, `functions/community-service.js`, `functions/community-api.js`, `firestore.rules` (and source rule template if applicable).
3. Run `node --test tests/checkpoint-pass-api.test.cjs tests/access-policy.test.cjs` and `npx tsx --test tests/hybrid-gps-checkpoints.test.ts tests/timing-sequence.test.ts`.

## Phase 3: Upgraded Trail Tracking UI, Compass HUD & Timing Mandatory UI
1. Create `src/components/routes/CompassHud.tsx` (accessible compass rose, live degrees & cardinal direction, magnetic calibration alert, North-Up / Heading-Up toggle, GPU transforms < 300ms, `prefers-reduced-motion`).
2. Upgrade `src/components/routes/RouteMapCanvas.tsx`:
   - MapLibre v6 `Marker({ rotationAlignment: 'map', pitchAlignment: 'map' })` + `setRotation(...)` with high-visibility directional cone SVG + route-snapped emerald/crimson vs off-course amber ring.
   - `headingUpMode` camera bearing sync + `onBearingChange` + embedded `CompassHud`.
3. Upgrade `src/components/runner/RunnerRecordPanel.tsx` & `src/components/runner/RunnerRecordViews.tsx`:
   - Pre-Start Recalibration & Route Alignment panel + Recalibrate button.
   - Live Trail Tracking HUD: Compass Rose + Heading-Up mode, Route-Snapped badge / Off-Route return bearing indicator, live Checkpoint Progress Strip (passed/upcoming/mandatory/offline-queued).
4. Upgrade `src/components/RaceSetupPanel.tsx` & `src/components/TimingConsole.tsx`:
   - Per-checkpoint Mandatory toggle in Race Setup and live toggle in Timing Console.
   - Distinct `GPS` checkpoint split badge in Timing Console alongside `RFID`/`Manual`.

## Phase 4: Native Android Compass + Wear OS (`:wear`) App + Phone Bridge
1. Phone Android (`android/app`):
   - Add `CompassSensorManager.java` (`TYPE_ROTATION_VECTOR` + magnetometer accuracy + display rotation remap) wired into `RunTrackingPlugin.java` & `src/lib/runs/nativeRunTracking.ts`.
   - Add `play-services-wearable` to `android/app/build.gradle`, implement `WearSyncPlugin.java` + `WearPhoneListenerService.java`, register in `MainActivity.java` & `AndroidManifest.xml`, add `src/lib/runs/wearSync.ts` wired into `RunnerRecordPanel.tsx`.
2. Wear OS (`android/wear`):
   - Configure Kotlin + Compose plugins in `android/build.gradle`, include `:wear` in `android/settings.gradle`, create `android/wear/build.gradle` & Play-compliant `AndroidManifest.xml`.
   - Update `scripts/release-version.cjs` and `tests/release-version.test.cjs` so `:wear` `versionCode` (`200000 + phoneVersionCode`) and `versionName` stay synced.
   - Build Kotlin engines + JUnit tests (`GpsRouteMatcher.kt`, `CompassHeadingEngine.kt`, `CheckpointGeofenceEngine.kt`), foreground tracking service (`WearRunTrackingService.kt`), Wearable Data Layer sync (`WearDataLayerRepository.kt`, `WearWatchListenerService.kt`), and Jetpack Compose Material 3 round-screen UI (`WearRunnerApp.kt`, `MainActivity.kt`).
3. Verify Gradle builds & unit tests: `:app:compileDebugJavaWithJavac`, `:wear:testDebugUnitTest`, `:wear:assembleDebug`.

## Phase 5: Full Verification & Playwright Visual Audit
1. Run `npm run lint`, `npm run lint:functions`, `npm test`, `npm run build`, `npm run security:check`, `npm run version:check`, `npm run verify:rbac`.
2. Capture and inspect headless Playwright screenshots across light/dark and desktop (`1440x900`) + mobile (`390x844`) for Record Setup (recalibration + compass), Live Trail Tracking, Race Setup (mandatory checkpoint toggle), and Timing Console (`GPS` split badge + mandatory toggle).
3. Fix any visual/functional defects and re-verify before reporting completion.
