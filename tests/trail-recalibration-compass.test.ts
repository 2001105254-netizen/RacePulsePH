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
  CircularOneEuroFilter,
  computeTiltCompensatedAzimuthFromMatrix,
  resolveMapLocationButtonState,
  stepAngularSpring,
} from '../src/lib/routes/compassSmoothing';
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

test('CircularOneEuroFilter: wraps cleanly across 0/360, damps jitter, and tracks fast turns', () => {
  const filter = new CircularOneEuroFilter({ minCutoffHz: 0.65, beta: 0.035, dCutoffHz: 1.0 });

  // Boundary crossing 355 -> 5 must stay near 0 (never swing backward through 180)
  let t = 1_000;
  let out = filter.filter(355, t);
  assert.equal(out, 355);
  for (let i = 1; i <= 15; i += 1) {
    t += 16;
    out = filter.filter(5, t);
    const distFrom180 = Math.abs(shortestAngleDeltaDeg(out, 180));
    assert.ok(distFrom180 > 150, `Filter swung backward toward 180: ${out}`);
  }
  assert.ok(Math.abs(shortestAngleDeltaDeg(out, 5)) < 4, `Expected convergence near 5 deg, got ${out}`);

  // Stationary ±2° jitter attenuation
  filter.reset();
  const jitterSamples = [100, 102, 98, 102, 98, 101.8, 98.2, 102, 98, 101.5, 98.5, 102];
  const outputs: number[] = [];
  let jt = 5_000;
  for (const s of jitterSamples) {
    jt += 20;
    outputs.push(filter.filter(s, jt));
  }
  const maxDev = Math.max(...outputs.slice(2).map((v) => Math.abs(shortestAngleDeltaDeg(v, 100))));
  assert.ok(maxDev < 1.35, `Expected ±2° jitter to attenuate below 1.35°, got ${maxDev}`);

  // Fast 90° turn tracks quickly with low lag
  filter.reset();
  let ft = 10_000;
  filter.filter(0, ft);
  for (let i = 1; i <= 15; i += 1) {
    ft += 16;
    out = filter.filter(90, ft);
  }
  assert.ok(Math.abs(shortestAngleDeltaDeg(out, 90)) < 5, `Expected fast turn within 5° of 90°, got ${out}`);
});

test('stepAngularSpring: crosses North monotonically, settles cleanly, and handles varied dt', () => {
  let state = { angleDeg: 350, velocityDegPerSec: 0 };
  let prevErr = Math.abs(shortestAngleDeltaDeg(state.angleDeg, 20));
  let settled = false;

  for (let i = 0; i < 60; i += 1) {
    const next = stepAngularSpring(state, 20, 1 / 60, 12);
    const err = Math.abs(shortestAngleDeltaDeg(next.angleDeg, 20));
    assert.ok(err <= prevErr + 1e-6, `Expected monotonic approach without overshoot: prev=${prevErr}, curr=${err}`);
    prevErr = err;
    state = { angleDeg: next.angleDeg, velocityDegPerSec: next.velocityDegPerSec };
    if (next.settled) {
      settled = true;
      break;
    }
  }
  assert.equal(settled, true);
  assert.equal(state.angleDeg, 20);
  assert.equal(state.velocityDegPerSec, 0);

  // Stability across 120Hz, 30Hz, and huge spike dt=5s (clamped to 0.1s)
  for (const dt of [1 / 120, 1 / 30, 5]) {
    const res = stepAngularSpring({ angleDeg: 10, velocityDegPerSec: 40 }, 45, dt, 12);
    assert.ok(Number.isFinite(res.angleDeg) && Number.isFinite(res.velocityDegPerSec));
    assert.ok(res.angleDeg >= 0 && res.angleDeg < 360);
  }
});

test('computeTiltCompensatedAzimuthFromMatrix: consistent across 0/45/90 deg pitch and null when degenerate', () => {
  // Build ENU rotation matrix R = Rz(-yaw) * Rx(pitch), row-major 3x3
  // At pitch=0 (flat), phone +Y points along world heading azimuth yaw clockwise from North:
  //   screen +X = [cos(yaw), -sin(yaw), 0], screen +Y = [sin(yaw), cos(yaw), 0], screen +Z = [0, 0, 1]
  // Tilting phone upright by pitch theta around screen +X rotates +Y and +Z in the heading/Up plane:
  //   col0 (+X) = [cos(yaw), -sin(yaw), 0]
  //   col1 (+Y) = [sin(yaw)*cos(p), cos(yaw)*cos(p), sin(p)]
  //   col2 (+Z) = [-sin(yaw)*sin(p), -cos(yaw)*sin(p), cos(p)]
  const makeMatrix = (yawDeg: number, pitchDeg: number): number[] => {
    const y = (yawDeg * Math.PI) / 180;
    const p = (pitchDeg * Math.PI) / 180;
    const cy = Math.cos(y);
    const sy = Math.sin(y);
    const cp = Math.cos(p);
    const sp = Math.sin(p);
    return [
      cy, sy * cp, -sy * sp,
      -sy, cy * cp, -cy * sp,
      0, sp, cp,
    ];
  };

  for (const yaw of [0, 90, 180, 270]) {
    for (const pitch of [0, 45, 90]) {
      const az = computeTiltCompensatedAzimuthFromMatrix(makeMatrix(yaw, pitch));
      assert.ok(az !== null, `Expected non-null azimuth for yaw=${yaw}, pitch=${pitch}`);
      assert.ok(
        Math.abs(shortestAngleDeltaDeg(az!, yaw)) < 0.05,
        `Expected azimuth ${yaw}° at pitch=${pitch}°, got ${az}`,
      );
    }
  }

  // Degenerate zero matrix returns null
  assert.equal(computeTiltCompensatedAzimuthFromMatrix([0, 0, 0, 0, 0, 0, 0, 0, 0]), null);
});

test('resolveMapLocationButtonState: maps readiness and geo status to off, locating, and active', () => {
  assert.equal(
    resolveMapLocationButtonState({
      readinessEnabled: false,
      readinessPermission: 'granted',
      geoStatus: 'idle',
      hasPosition: false,
    }),
    'off',
  );
  assert.equal(
    resolveMapLocationButtonState({
      readinessEnabled: true,
      readinessPermission: 'denied',
      geoStatus: 'idle',
      hasPosition: true,
    }),
    'off',
  );
  assert.equal(
    resolveMapLocationButtonState({
      readinessEnabled: true,
      readinessPermission: 'granted',
      readinessLoading: true,
      geoStatus: 'idle',
      hasPosition: false,
    }),
    'locating',
  );
  assert.equal(
    resolveMapLocationButtonState({
      readinessEnabled: true,
      readinessPermission: 'granted',
      geoStatus: 'locating',
      hasPosition: false,
    }),
    'locating',
  );
  assert.equal(
    resolveMapLocationButtonState({
      readinessEnabled: true,
      readinessPermission: 'granted',
      geoStatus: 'active',
      hasPosition: true,
    }),
    'active',
  );
});
