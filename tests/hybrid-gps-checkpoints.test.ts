import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeResults } from '../src/lib/timing';
import { isRunnerFlagged } from '../src/lib/courseTracking';
import {
  createCheckpointTriggerState,
  evaluateCheckpointCrossings,
  loadPendingCheckpointQueue,
  enqueuePendingCheckpointPass,
  flushPendingCheckpointQueue,
} from '../src/lib/runs/checkpointTrigger';
import type { Checkpoint, ChipRead, RunnerProfile } from '../src/types';
import type { RouteMarker } from '../src/lib/routes/types';

const baseRunner: RunnerProfile = {
  uid: 'uid_runner_1',
  raceId: 'race_trail_1',
  bibNumber: '10-001',
  fullName: 'Juan Dela Cruz',
  distance: '10K',
  gender: 'male',
  age: 29,
  createdAt: '2026-12-01T00:00:00.000Z',
};

const baseCheckpoints: Checkpoint[] = [
  { id: 'start', label: 'Start', order: 1, type: 'start', mandatory: true },
  { id: 'cp_5k', label: '5K Aid', order: 2, type: 'intermediate', mandatory: true },
  { id: 'cp_view', label: 'Ridge Viewpoint', order: 3, type: 'intermediate', mandatory: false },
  { id: 'finish', label: 'Finish', order: 4, type: 'finish', mandatory: true },
];

test('timing: optional intermediate checkpoints do not flag finisher while mandatory checkpoints do', () => {
  const readsMissingOptionalOnly: ChipRead[] = [
    {
      id: 'r1',
      raceId: 'race_trail_1',
      bibNumber: '10-001',
      checkpointId: 'start',
      timestamp: '2026-12-09T06:00:00.000Z',
      source: 'rfid-bridge',
      recordedBy: 'system',
      createdAt: '2026-12-09T06:00:00.000Z',
    },
    {
      id: 'r2',
      raceId: 'race_trail_1',
      bibNumber: '10-001',
      checkpointId: 'cp_5k',
      timestamp: '2026-12-09T06:26:00.000Z',
      source: 'gps-checkpoint',
      recordedBy: 'uid_runner_1',
      createdAt: '2026-12-09T06:26:01.000Z',
    },
    {
      id: 'r3',
      raceId: 'race_trail_1',
      bibNumber: '10-001',
      checkpointId: 'finish',
      timestamp: '2026-12-09T06:52:00.000Z',
      source: 'rfid-bridge',
      recordedBy: 'system',
      createdAt: '2026-12-09T06:52:00.000Z',
    },
  ];

  const [res] = computeResults(baseCheckpoints, readsMissingOptionalOnly, [baseRunner], [], {
    gunStartTime: '2026-12-09T06:00:00.000Z',
  });
  assert.ok(res);
  assert.equal(res.missingIntermediateLabels, undefined);
  assert.equal(isRunnerFlagged(res), false);
  const cp5kSplit = res.splits.find((s) => s.checkpointId === 'cp_5k');
  assert.ok(cp5kSplit);
  assert.equal(cp5kSplit.source, 'gps-checkpoint');

  // Now omit mandatory cp_5k -> must appear in missingIntermediateLabels (while optional cp_view does NOT)
  const readsMissingMandatory = readsMissingOptionalOnly.filter((r) => r.checkpointId !== 'cp_5k');
  const [flagged] = computeResults(baseCheckpoints, readsMissingMandatory, [baseRunner], [], {
    gunStartTime: '2026-12-09T06:00:00.000Z',
  });
  assert.deepEqual(flagged.missingIntermediateLabels, ['5K Aid']);
  assert.equal(isRunnerFlagged(flagged), true);
});

test('timing: RFID and manual reads always override gps-checkpoint regardless of timestamp order', () => {
  const mixedReads: ChipRead[] = [
    {
      id: 's_gps',
      raceId: 'race_trail_1',
      bibNumber: '10-001',
      checkpointId: 'start',
      timestamp: '2026-12-09T06:00:00.500Z',
      source: 'gps-checkpoint',
      recordedBy: 'uid_runner_1',
      createdAt: '2026-12-09T06:00:01.000Z',
    },
    {
      id: 's_rfid',
      raceId: 'race_trail_1',
      bibNumber: '10-001',
      checkpointId: 'start',
      timestamp: '2026-12-09T06:00:02.000Z',
      source: 'rfid-bridge',
      recordedBy: 'system',
      createdAt: '2026-12-09T06:00:02.000Z',
    },
    {
      id: 'cp_gps',
      raceId: 'race_trail_1',
      bibNumber: '10-001',
      checkpointId: 'cp_5k',
      timestamp: '2026-12-09T06:24:55.000Z',
      source: 'gps-checkpoint',
      recordedBy: 'uid_runner_1',
      createdAt: '2026-12-09T06:24:56.000Z',
    },
    {
      id: 'cp_manual',
      raceId: 'race_trail_1',
      bibNumber: '10-001',
      checkpointId: 'cp_5k',
      timestamp: '2026-12-09T06:25:03.000Z',
      source: 'manual',
      recordedBy: 'uid_timer_1',
      createdAt: '2026-12-09T06:25:04.000Z',
    },
    {
      id: 'fin_gps',
      raceId: 'race_trail_1',
      bibNumber: '10-001',
      checkpointId: 'finish',
      timestamp: '2026-12-09T06:51:50.000Z',
      source: 'gps-checkpoint',
      recordedBy: 'uid_runner_1',
      createdAt: '2026-12-09T06:51:51.000Z',
    },
    {
      id: 'fin_rfid',
      raceId: 'race_trail_1',
      bibNumber: '10-001',
      checkpointId: 'finish',
      timestamp: '2026-12-09T06:52:00.000Z',
      source: 'rfid-bridge',
      recordedBy: 'system',
      createdAt: '2026-12-09T06:52:00.000Z',
    },
  ];

  const [res] = computeResults(baseCheckpoints, mixedReads, [baseRunner], [], {
    gunStartTime: '2026-12-09T06:00:00.000Z',
  });
  const startSplit = res.splits.find((s) => s.checkpointId === 'start');
  const midSplit = res.splits.find((s) => s.checkpointId === 'cp_5k');
  const finSplit = res.splits.find((s) => s.checkpointId === 'finish');

  assert.equal(startSplit?.source, 'rfid-bridge');
  assert.equal(startSplit?.timestamp, '2026-12-09T06:00:02.000Z');
  assert.equal(midSplit?.source, 'manual');
  assert.equal(midSplit?.timestamp, '2026-12-09T06:25:03.000Z');
  assert.equal(finSplit?.source, 'rfid-bridge');
  assert.equal(finSplit?.timestamp, '2026-12-09T06:52:00.000Z');
});

test('checkpointTrigger: detects geofence crossing once, supports chainage pass, and queues offline retries', async () => {
  const markers: RouteMarker[] = [
    {
      id: 'm_5k',
      kind: 'timing',
      name: '5K Aid',
      description: '',
      latitude: 14.5500,
      longitude: 121.0510,
      chainageM: 110,
      segmentIndex: 0,
      pointIndex: 1,
      passNumber: 1,
      offsetMeters: 0,
      needsReview: false,
      offCourseBlocked: false,
      offCourseConfirmed: false,
      timingCheckpointId: 'cp_5k',
      services: [],
      photos: [],
      visibility: 'public',
    },
  ];

  let state = createCheckpointTriggerState();
  // Far away -> no trigger
  let eval1 = evaluateCheckpointCrossings(state, markers, {
    lat: 14.5500,
    lon: 121.0500,
    rawLat: 14.5500,
    rawLon: 121.0500,
    accuracyM: 6,
    chainageM: 10,
    onCourse: true,
    timestampMs: 10_000,
  });
  assert.equal(eval1.triggered.length, 0);
  state = eval1.nextState;

  // Inside 35m geofence -> triggers once
  let eval2 = evaluateCheckpointCrossings(state, markers, {
    lat: 14.55005,
    lon: 121.05102,
    rawLat: 14.55005,
    rawLon: 121.05102,
    accuracyM: 7,
    chainageM: 112,
    onCourse: true,
    timestampMs: 25_000,
  });
  assert.equal(eval2.triggered.length, 1);
  assert.equal(eval2.triggered[0].checkpointId, 'cp_5k');
  state = eval2.nextState;

  // Still inside geofence -> deduplicated, never triggers twice
  let eval3 = evaluateCheckpointCrossings(state, markers, {
    lat: 14.55001,
    lon: 121.05100,
    rawLat: 14.55001,
    rawLon: 121.05100,
    accuracyM: 6,
    chainageM: 114,
    onCourse: true,
    timestampMs: 27_000,
  });
  assert.equal(eval3.triggered.length, 0);

  // Offline queue round-trip
  const mem = new Map<string, string>();
  const storage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => { mem.set(k, v); },
    removeItem: (k: string) => { mem.delete(k); },
  };
  enqueuePendingCheckpointPass(
    'uid_1',
    {
      requestId: 'cp-req-1234567890123456',
      raceId: 'race_trail_1',
      distanceId: '10k',
      publicationId: 'pub_1',
      checkpointId: 'cp_5k',
      markerName: '5K Aid',
      lat: 14.55005,
      lon: 121.05102,
      rawLat: 14.55005,
      rawLon: 121.05102,
      accuracyM: 7,
      chainageM: 112,
      crossedAt: '2026-12-09T06:25:00.000Z',
    },
    storage,
  );
  assert.equal(loadPendingCheckpointQueue('uid_1', storage).length, 1);

  const delivered: string[] = [];
  const flushRes = await flushPendingCheckpointQueue(
    'uid_1',
    async (item) => {
      delivered.push(item.checkpointId);
    },
    storage,
  );
  assert.deepEqual(delivered, ['cp_5k']);
  assert.equal(flushRes.synced, 1);
  assert.equal(loadPendingCheckpointQueue('uid_1', storage).length, 0);
});
