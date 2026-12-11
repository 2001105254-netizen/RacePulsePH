import test from 'node:test';
import assert from 'node:assert/strict';
import { processCanonicalGeometry, geodesicDistanceM } from '../src/lib/routes/geometry.ts';
import {
  DEV_MODE_TAP_TARGET,
  advanceVersionTapCounter,
  canUseSimulatedGpsForSession,
  clearRunnerDevModeState,
  interpolateRoutePositionAtChainage,
  isValidDevModePin,
  offsetCoordMeters,
  readRunnerDevModeState,
  runnerDevModeStorageKey,
  writeRunnerDevModeState,
} from '../src/lib/devMode.ts';

test('DEV_MODE_TAP_TARGET is 3 and advanceVersionTapCounter triggers prompt after 3 rapid taps', () => {
  assert.equal(DEV_MODE_TAP_TARGET, 3);

  let state = { count: 0, lastTapAtMs: 0 };
  const s1 = advanceVersionTapCounter(state, 1000);
  assert.equal(s1.triggered, false);
  assert.equal(s1.remaining, 2);
  assert.equal(s1.nextState.count, 1);

  const s2 = advanceVersionTapCounter(s1.nextState, 1600);
  assert.equal(s2.triggered, false);
  assert.equal(s2.remaining, 1);
  assert.equal(s2.nextState.count, 2);

  // Tap 3 within window triggers unlock prompt and resets count.
  const s3 = advanceVersionTapCounter(s2.nextState, 2200);
  assert.equal(s3.triggered, true);
  assert.equal(s3.remaining, 0);
  assert.equal(s3.nextState.count, 0);

  // Expired window resets back to tap 1.
  const expired = advanceVersionTapCounter(s2.nextState, 10_000);
  assert.equal(expired.triggered, false);
  assert.equal(expired.remaining, 2);
  assert.equal(expired.nextState.count, 1);
});

test('isValidDevModePin accepts 4 to 12 alphanumeric characters only', () => {
  assert.equal(isValidDevModePin('1234'), true);
  assert.equal(isValidDevModePin('ab12CD'), true);
  assert.equal(isValidDevModePin('A1B2C3D4E5F6'), true);
  assert.equal(isValidDevModePin(''), false);
  assert.equal(isValidDevModePin('123'), false);
  assert.equal(isValidDevModePin('1234567890123'), false);
  assert.equal(isValidDevModePin('12 34'), false);
  assert.equal(isValidDevModePin('12-34'), false);
});

test('runner dev mode storage helpers isolate by uid and survive storage errors', () => {
  assert.equal(runnerDevModeStorageKey('uid_abc'), 'racepulse_runner_dev_mode_v1:uid_abc');

  const backing = new Map<string, string>();
  const mockStorage = {
    getItem: (key: string) => backing.get(key) ?? null,
    setItem: (key: string, value: string) => {
      backing.set(key, value);
    },
    removeItem: (key: string) => {
      backing.delete(key);
    },
  };

  assert.deepEqual(readRunnerDevModeState('uid_1', mockStorage), { enabled: false });

  writeRunnerDevModeState('uid_1', { enabled: true, unlockedAt: '2026-12-11T04:00:00.000Z' }, mockStorage);
  assert.deepEqual(readRunnerDevModeState('uid_1', mockStorage), {
    enabled: true,
    unlockedAt: '2026-12-11T04:00:00.000Z',
  });
  assert.deepEqual(readRunnerDevModeState('uid_2', mockStorage), { enabled: false });

  clearRunnerDevModeState('uid_1', mockStorage);
  assert.deepEqual(readRunnerDevModeState('uid_1', mockStorage), { enabled: false });

  const throwingStorage = {
    getItem: () => {
      throw new Error('blocked');
    },
    setItem: () => {
      throw new Error('blocked');
    },
    removeItem: () => {
      throw new Error('blocked');
    },
  };
  assert.deepEqual(readRunnerDevModeState('uid_1', throwingStorage), { enabled: false });
  assert.doesNotThrow(() => writeRunnerDevModeState('uid_1', { enabled: true }, throwingStorage));
  assert.doesNotThrow(() => clearRunnerDevModeState('uid_1', throwingStorage));
});

test('canUseSimulatedGpsForSession permits Test Races and Free Run only when dev mode is active, never live races', () => {
  assert.equal(
    canUseSimulatedGpsForSession({
      devModeEnabled: true,
      mode: 'course',
      race: { isTestRace: true },
    }),
    true,
  );
  assert.equal(
    canUseSimulatedGpsForSession({
      devModeEnabled: true,
      mode: 'free',
      race: null,
    }),
    true,
  );
  assert.equal(
    canUseSimulatedGpsForSession({
      devModeEnabled: false,
      mode: 'course',
      race: { isTestRace: true },
    }),
    false,
  );
  // Real live races must ALWAYS block simulated GPS even when Developer Mode is enabled.
  assert.equal(
    canUseSimulatedGpsForSession({
      devModeEnabled: true,
      mode: 'course',
      race: { isTestRace: false },
    }),
    false,
  );
  assert.equal(
    canUseSimulatedGpsForSession({
      devModeEnabled: true,
      mode: 'course',
      race: {},
    }),
    false,
  );
  assert.equal(
    canUseSimulatedGpsForSession({
      devModeEnabled: true,
      mode: 'course',
      race: null,
    }),
    false,
  );
});

test('interpolateRoutePositionAtChainage clamps to route bounds and computes heading, and offsetCoordMeters shifts off-course', () => {
  const route = processCanonicalGeometry({
    version: 1,
    sourceKind: 'gpx',
    segments: [
      {
        id: 'seg-1',
        sourceKind: 'gpx',
        points: [
          { lat: 8.36, lon: 124.98 },
          { lat: 8.369, lon: 124.98 },
        ],
      },
    ],
  });

  const atStart = interpolateRoutePositionAtChainage(route, -100);
  assert.equal(atStart.chainageM, 0);
  assert.ok(Math.abs(atStart.lat - 8.36) < 1e-6);

  const midTarget = route.distanceM / 2;
  const atMid = interpolateRoutePositionAtChainage(route, midTarget);
  assert.ok(Math.abs(atMid.lat - 8.3645) < 1e-4);
  // Segment goes due north -> heading near 0 degrees.
  assert.ok(atMid.headingDeg < 5 || atMid.headingDeg > 355);

  const atEnd = interpolateRoutePositionAtChainage(route, route.distanceM + 500);
  assert.equal(atEnd.chainageM, Number(route.distanceM.toFixed(1)));
  assert.ok(Math.abs(atEnd.lat - 8.369) < 1e-6);

  const shifted = offsetCoordMeters(atMid.lat, atMid.lon, 0, 60);
  const offsetDist = geodesicDistanceM(
    { latitude: atMid.lat, longitude: atMid.lon },
    { latitude: shifted.lat, longitude: shifted.lon },
  );
  assert.ok(offsetDist >= 55 && offsetDist <= 65, `Expected ~60m offset, got ${offsetDist}`);
});
