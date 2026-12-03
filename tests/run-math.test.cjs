'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');

const {
  FASTEST_EFFORT_CATEGORIES,
  computeFastestKmEfforts,
  geodesicDistanceM,
} = require('../functions/run-math');

function buildTimedTrack(segments, startLat = 14.5547, startLon = 121.0244) {
  const points = [
    {
      lat: startLat,
      lon: startLon,
      ele: 10,
      accuracyM: 5,
      timestampMs: 1_700_000_000_000,
    },
  ];
  let currLat = startLat;
  let currMs = points[0].timestampMs;
  let currEle = 10;
  const metersPerDegLat = (Math.PI * 6_371_000) / 180;

  for (const seg of segments) {
    const steps = seg.steps || 20;
    const stepDistM = seg.distanceM / steps;
    const stepMs = (seg.durationSec * 1000) / steps;
    const stepEle = (seg.deltaEleM || 0) / steps;
    for (let i = 0; i < steps; i += 1) {
      currLat += stepDistM / metersPerDegLat;
      currMs += stepMs;
      currEle += stepEle;
      points.push({
        lat: currLat,
        lon: startLon,
        ele: currEle,
        accuracyM: 5,
        timestampMs: Math.round(currMs),
        ...(seg.segmentBreak && i === 0 ? { segmentBreak: true } : {}),
      });
    }
  }
  const actualDistM = geodesicDistanceM(
    { latitude: startLat, longitude: startLon },
    { latitude: currLat, longitude: startLon },
  );
  return { points, actualDistM };
}

test('computeFastestKmEfforts extracts fastest continuous 1K and 5K efforts using sliding window', () => {
  assert.ok(FASTEST_EFFORT_CATEGORIES['1k']);
  assert.ok(FASTEST_EFFORT_CATEGORIES['5k']);
  assert.ok(FASTEST_EFFORT_CATEGORIES['10k']);
  assert.ok(FASTEST_EFFORT_CATEGORIES['21k']);
  assert.ok(FASTEST_EFFORT_CATEGORIES['42k']);

  // 5 km total: first 500m @ 6:00/km (180s), middle 1000m @ 4:00/km (240s), final 3500m @ 4:30/km (~945s)
  const { points, actualDistM } = buildTimedTrack([
    { distanceM: 500, durationSec: 180, steps: 10 },
    { distanceM: 1000, durationSec: 240, steps: 20 },
    { distanceM: 3500, durationSec: 945, steps: 70 },
  ]);

  const efforts = computeFastestKmEfforts({
    trackPoints: points,
    splits: [],
    distanceM: actualDistM,
    movingTimeMs: 1365_000,
    avgPaceSecPerKm: 273,
    pointCount: points.length,
    verificationStatus: 'verified',
  });

  // Sliding window finds the mid-run 1000m @ 4:00/km (240s), not just fixed buckets!
  assert.ok(efforts.best1kPaceSec !== null);
  assert.ok(Math.abs(efforts.best1kPaceSec - 240) <= 2, `Expected ~240s/km 1K split, got ${efforts.best1kPaceSec}`);
  assert.ok(efforts.best5kPaceSec !== null);
  assert.ok(Math.abs(efforts.best5kPaceSec - 273) <= 2, `Expected ~273s/km 5K effort, got ${efforts.best5kPaceSec}`);
  assert.equal(efforts.best10kPaceSec, null);
});

test('computeFastestKmEfforts rejects flagged runs, low point counts, burst speed > 7.5 m/s, and steep cliff drops', () => {
  const { points, actualDistM } = buildTimedTrack([
    { distanceM: 1200, durationSec: 120, steps: 20 }, // 10 m/s = 1:40/km vehicle burst
  ]);

  assert.equal(
    computeFastestKmEfforts({
      trackPoints: points,
      splits: [],
      distanceM: actualDistM,
      movingTimeMs: 120_000,
      avgPaceSecPerKm: 100,
      pointCount: points.length,
      verificationStatus: 'verified',
    }).best1kPaceSec,
    null,
  );

  // Steep downhill (-150m over 1000m = -15% grade)
  const cliff = buildTimedTrack([
    { distanceM: 1050, durationSec: 189, deltaEleM: -160, steps: 20 },
  ]);
  assert.equal(
    computeFastestKmEfforts({
      trackPoints: cliff.points,
      splits: [],
      distanceM: cliff.actualDistM,
      movingTimeMs: 189_000,
      avgPaceSecPerKm: 180,
      pointCount: cliff.points.length,
      verificationStatus: 'verified',
    }).best1kPaceSec,
    null,
  );

  // Too few GPS points (< 10)
  const sparse = buildTimedTrack([{ distanceM: 1100, durationSec: 270, steps: 5 }]);
  assert.equal(
    computeFastestKmEfforts({
      trackPoints: sparse.points,
      splits: [],
      distanceM: sparse.actualDistM,
      movingTimeMs: 270_000,
      avgPaceSecPerKm: 245,
      pointCount: sparse.points.length,
      verificationStatus: 'verified',
    }).best1kPaceSec,
    null,
  );

  // Flagged status
  const clean = buildTimedTrack([{ distanceM: 1100, durationSec: 270, steps: 20 }]);
  assert.equal(
    computeFastestKmEfforts({
      trackPoints: clean.points,
      splits: [],
      distanceM: clean.actualDistM,
      movingTimeMs: 270_000,
      avgPaceSecPerKm: 245,
      pointCount: clean.points.length,
      verificationStatus: 'flagged',
    }).best1kPaceSec,
    null,
  );
});

test('computeFastestKmEfforts covers all standard road and ultra KM distances (1K through 100K)', () => {
  const expectedKeys = ['1k', '3k', '5k', '10k', '15k', '16k', '21k', '32k', '42k', '50k', '100k'];
  for (const key of expectedKeys) {
    assert.ok(FASTEST_EFFORT_CATEGORIES[key], `Missing FASTEST_EFFORT_CATEGORIES['${key}']`);
  }

  const thirtyTwoKm = computeFastestKmEfforts({
    trackPoints: [],
    splits: [],
    distanceM: 32_100,
    movingTimeMs: 32_100 / 1000 * 300_000,
    avgPaceSecPerKm: 300,
    pointCount: 120,
    verificationStatus: 'verified',
  });
  assert.equal(thirtyTwoKm.best3kPaceSec, 300);
  assert.equal(thirtyTwoKm.best5kPaceSec, 300);
  assert.equal(thirtyTwoKm.best10kPaceSec, 300);
  assert.equal(thirtyTwoKm.best15kPaceSec, 300);
  assert.equal(thirtyTwoKm.best16kPaceSec, 300);
  assert.equal(thirtyTwoKm.best21kPaceSec, 300);
  assert.equal(thirtyTwoKm.best32kPaceSec, 300);
  assert.equal(thirtyTwoKm.best42kPaceSec, null);
  assert.equal(thirtyTwoKm.best50kPaceSec, null);
  assert.equal(thirtyTwoKm.best100kPaceSec, null);

  const hundredKm = computeFastestKmEfforts({
    trackPoints: [],
    splits: [],
    distanceM: 100_200,
    movingTimeMs: 100_200 / 1000 * 360_000,
    avgPaceSecPerKm: 360,
    pointCount: 500,
    verificationStatus: 'verified',
  });
  assert.equal(hundredKm.best42kPaceSec, 360);
  assert.equal(hundredKm.best50kPaceSec, 360);
  assert.equal(hundredKm.best100kPaceSec, 360);
});
