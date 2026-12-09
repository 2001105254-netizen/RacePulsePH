import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  cardinalDirectionLabel,
  circularLerpDeg,
  compensateHeadingForScreenOrientation,
  createHeadingFusionState,
  normalizeAngleDeg,
  shortestAngleDeltaDeg,
  updateFusedHeading,
} from '../src/lib/routes/compassFusion';
import {
  createCalibrationState,
  ingestCalibrationSample,
  resetCalibrationState,
} from '../src/lib/routes/routeCalibration';
import { extractRouteSliceBetweenChainages } from '../src/lib/routes/anchoring';
import { geodesicDistanceM, processCanonicalGeometry } from '../src/lib/routes/geometry';
import { computeRunnerLocationRelativeToRoute } from '../src/lib/routes/useRunnerGeolocation';
import { createActiveRunSession, ingestRunFix } from '../src/lib/runs/runRecorderEngine';

/** Builds an L-shaped route in BGC Taguig: 200m East then 200m North. */
function buildLShapedCourse() {
  return processCanonicalGeometry({
    version: 1,
    sourceKind: 'gpx',
    segments: [
      {
        id: 'seg_1',
        sourceKind: 'gpx',
        points: [
          { lat: 14.5500, lon: 121.0500, ele: 20 },
          { lat: 14.5500, lon: 121.0509, ele: 21 },
          { lat: 14.5500, lon: 121.0518, ele: 22 },
          { lat: 14.5509, lon: 121.0518, ele: 24 },
          { lat: 14.5518, lon: 121.0518, ele: 26 },
        ],
      },
    ],
  });
}

test('compassFusion: wraps angles smoothly across 0/360 boundary without reverse spin', () => {
  assert.equal(normalizeAngleDeg(-10), 350);
  assert.equal(normalizeAngleDeg(375), 15);
  assert.equal(shortestAngleDeltaDeg(355, 5), 10);
  assert.equal(shortestAngleDeltaDeg(5, 355), -10);

  const half = circularLerpDeg(355, 5, 0.5);
  assert.ok(half === 0 || Math.abs(half - 0) < 0.01 || Math.abs(half - 360) < 0.01);

  assert.equal(cardinalDirectionLabel(0), 'N');
  assert.equal(cardinalDirectionLabel(45), 'NE');
  assert.equal(cardinalDirectionLabel(92), 'E');
  assert.equal(cardinalDirectionLabel(226), 'SW');
  assert.equal(cardinalDirectionLabel(350), 'N');
  assert.equal(compensateHeadingForScreenOrientation(10, 90), 100);
});

test('compassFusion: trusts compass when stationary and blends into GNSS COG at running speed', () => {
  let state = createHeadingFusionState();

  // Stationary runner turning phone east with no GPS heading
  state = updateFusedHeading(state, {
    compassHeadingDeg: 90,
    compassAccuracy: 'high',
    gpsHeadingDeg: null,
    speedMps: 0,
    timestampMs: 1_000,
  });
  assert.equal(state.headingDeg, 90);
  assert.equal(state.source, 'compass');
  assert.equal(state.needsCalibration, false);

  // Runner starts running north (0 deg) while magnetometer is pulled off by metal bridge to 135 deg
  for (let i = 1; i <= 8; i += 1) {
    state = updateFusedHeading(state, {
      compassHeadingDeg: 135,
      compassAccuracy: 'medium',
      gpsHeadingDeg: 0,
      speedMps: 3.4,
      gpsAccuracyM: 6,
      timestampMs: 1_000 + i * 1_000,
    });
  }
  assert.ok(
    Math.abs(shortestAngleDeltaDeg(state.headingDeg ?? 999, 0)) <= 12,
    `Expected running heading near 0 deg (GNSS COG), got ${state.headingDeg}`,
  );
  assert.equal(state.source, 'fused');
});

test('compassFusion: flags unreliable magnetometer and falls back cleanly to GPS heading', () => {
  let state = createHeadingFusionState();
  state = updateFusedHeading(state, {
    compassHeadingDeg: 210,
    compassAccuracy: 'unreliable',
    gpsHeadingDeg: 45,
    speedMps: 2.5,
    gpsAccuracyM: 8,
    timestampMs: 2_000,
  });
  assert.equal(state.needsCalibration, true);
  assert.equal(state.headingDeg, 45);
  assert.equal(state.source, 'gps');
});

test('routeCalibration: settles GNSS cluster, locks onto nearby GPX route, and resets cleanly', () => {
  const route = buildLShapedCourse();
  let cal = createCalibrationState({ route });
  assert.equal(cal.phase, 'acquiring');
  assert.equal(cal.isReady, false);

  // 3 tight samples ~15m north of the route's eastbound leg (14.550135, 121.0504)
  cal = ingestCalibrationSample(cal, {
    lat: 14.55013,
    lon: 121.05040,
    accuracyM: 8,
    compassAccuracy: 'high',
    timestampMs: 1_000,
  });
  assert.equal(cal.phase, 'stabilizing');

  cal = ingestCalibrationSample(cal, {
    lat: 14.55014,
    lon: 121.05041,
    accuracyM: 7,
    compassAccuracy: 'high',
    timestampMs: 2_000,
  });
  assert.equal(cal.phase, 'stabilizing');

  cal = ingestCalibrationSample(cal, {
    lat: 14.550135,
    lon: 121.050405,
    accuracyM: 6,
    compassAccuracy: 'high',
    timestampMs: 3_000,
  });

  assert.equal(cal.phase, 'calibrated');
  assert.equal(cal.isReady, true);
  assert.equal(cal.routeAligned, true);
  assert.ok(cal.snappedLat !== null && Math.abs(cal.snappedLat - 14.5500) < 0.00005);
  assert.ok(cal.offRouteMeters !== null && cal.offRouteMeters < 20);

  // Reset wipes samples and returns to acquiring
  const reset = resetCalibrationState(cal);
  assert.equal(reset.phase, 'acquiring');
  assert.equal(reset.sampleCount, 0);
  assert.equal(reset.isReady, false);
});

test('routeCalibration: supports canopy override when signal is 25m and flags far off-course runners', () => {
  const route = buildLShapedCourse();
  let cal = createCalibrationState({ route });

  // 3 steady fixes ~220m south of route under mountain canopy (26m accuracy)
  for (let i = 0; i < 3; i += 1) {
    cal = ingestCalibrationSample(cal, {
      lat: 14.5480,
      lon: 121.0505,
      accuracyM: 26,
      compassAccuracy: 'medium',
      timestampMs: 1_000 + i * 1_000,
    });
  }

  assert.equal(cal.phase, 'canopy-ready');
  assert.equal(cal.isReady, true);
  assert.equal(cal.routeAligned, false);
  assert.ok(cal.offRouteMeters !== null && cal.offRouteMeters > 150);
  assert.ok(cal.bearingToCourseDeg !== null && (cal.bearingToCourseDeg < 30 || cal.bearingToCourseDeg > 330));
});

test('anchoring + projection: exposes snapped coords, tangent bearing, hysteresis, and corner slice', () => {
  const route = buildLShapedCourse();

  // 12m off the eastbound leg -> snapped right onto lat 14.5500, tangent ~90 deg
  const proj = computeRunnerLocationRelativeToRoute(route, 14.55011, 121.0505, [], undefined, {
    accuracyM: 6,
  });
  assert.ok(proj);
  assert.equal(proj.onCourse, true);
  assert.ok(Math.abs(proj.snappedLat - 14.5500) < 0.00005);
  assert.ok(proj.routeTangentDeg !== null && Math.abs(proj.routeTangentDeg - 90) < 5);

  // Hysteresis: runner 58m off route stays snapped if previously on course, stays off if previously off
  const stayLocked = computeRunnerLocationRelativeToRoute(route, 14.55052, 121.0505, [], undefined, {
    accuracyM: 8,
    wasOnCourse: true,
  });
  const stayOff = computeRunnerLocationRelativeToRoute(route, 14.55052, 121.0505, [], undefined, {
    accuracyM: 8,
    wasOnCourse: false,
  });
  assert.ok(stayLocked && stayOff);
  assert.equal(stayLocked.onCourse, true);
  assert.equal(stayOff.onCourse, false);

  // Corner slice around the 90-degree turn (from ~120m to ~260m includes the corner vertex at 14.5500, 121.0518)
  const slice = extractRouteSliceBetweenChainages(route, 120, 260);
  assert.ok(slice.length >= 3, `Expected intermediate corner vertex, got ${slice.length} points`);
  const hasCorner = slice.some(
    (pt) => Math.abs(pt.latitude - 14.5500) < 0.00005 && Math.abs(pt.longitude - 121.0518) < 0.00005,
  );
  assert.equal(hasCorner, true);
});

test('runRecorderEngine: snaps live course trail to configured GPX route, preserves raw coords, and releases off-course', () => {
  const route = buildLShapedCourse();
  let session = createActiveRunSession({
    sessionId: 'run_snap_1',
    uid: 'runner_1',
    mode: 'course',
    startedAtMs: 10_000,
  });

  // Runner runs east ~14m north of the route, rounds the corner, and goes north ~14m east of the route
  const fixes = [
    { lat: 14.55012, lon: 121.0501, accuracyM: 6, speedMps: 3.0, timestampMs: 11_000 },
    { lat: 14.55013, lon: 121.0510, accuracyM: 6, speedMps: 3.0, timestampMs: 36_000 },
    { lat: 14.55080, lon: 121.05193, accuracyM: 6, speedMps: 3.0, timestampMs: 75_000 },
  ];

  for (const fix of fixes) {
    session = ingestRunFix(session, fix, {
      weightKg: 65,
      route,
      routeSnapEnabled: true,
    });
  }

  assert.ok(session.points.length >= 3);
  // Every snapped point must lie on the GPX route (within 2m of centerline) while keeping rawLat/rawLon
  for (const pt of session.points) {
    assert.equal(pt.snappedToRoute, true);
    assert.ok(typeof pt.rawLat === 'number' && typeof pt.rawLon === 'number');
    const check = computeRunnerLocationRelativeToRoute(route, pt.lat, pt.lon);
    assert.ok(check && check.offRouteMeters <= 2, `Snapped point deviated ${check?.offRouteMeters}m from route`);
  }

  // Now runner veers 120m off-course -> snaps must release so trail reflects true detour
  session = ingestRunFix(
    session,
    { lat: 14.5515, lon: 121.0531, accuracyM: 6, speedMps: 3.0, timestampMs: 120_000 },
    { weightKg: 65, route, routeSnapEnabled: true },
  );
  const last = session.points[session.points.length - 1];
  assert.equal(last.snappedToRoute, false);
  const distFromRaw = geodesicDistanceM(
    { latitude: last.lat, longitude: last.lon },
    { latitude: last.rawLat!, longitude: last.rawLon! },
  );
  assert.ok(distFromRaw < 1, 'Off-course point should not be snapped back to route');
});
