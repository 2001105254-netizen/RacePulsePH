import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { processCanonicalGeometry } from '../src/lib/routes/geometry';
import { createActiveRunSession, ingestRunFix } from '../src/lib/runs/runRecorderEngine';
import { appendLiveTrackingSample, buildLivePositionBatch, classifyLivePosition, presenceTrailSegments } from '../src/lib/runs/livePositionSync';
import { createCheckpointTriggerState, enqueuePendingCheckpointPass, evaluateCheckpointCrossings, flushPendingCheckpointQueue, loadPendingCheckpointQueue, type PendingCheckpointPassPayload } from '../src/lib/runs/checkpointTrigger';
import { computeResults, getWaveStartTime } from '../src/lib/timing';
import type { Checkpoint, ChipRead, Race, RunnerProfile } from '../src/types';
import type { RouteMarker } from '../src/lib/routes/types';
import type { ActiveRunSession } from '../src/lib/runs/types';

const require = createRequire(import.meta.url);
const { createCommunityService } = require('../functions/community-service.js');

function mockDb(initial: Record<string, any>) {
  const docs = new Map(Object.entries(initial).map(([key, value]) => [key, structuredClone(value)]));
  const snap = (key: string, value = docs.get(key)) => ({ id: key.split('/').pop(), exists: value !== undefined, data: () => value === undefined ? undefined : structuredClone(value) });
  const query = (collection: string, filters: Array<[string, string, unknown]> = []) => ({
    where: (field: string, op: string, value: unknown) => query(collection, [...filters, [field, op, value]]),
    limit: (max: number) => ({ get: async () => { const matching = Array.from(docs.entries()).filter(([key, value]) => key.startsWith(`${collection}/`) && !key.slice(collection.length + 1).includes('/') && filters.every(([field, op, expected]) => op === '==' && value[field] === expected)).slice(0, max).map(([key, value]) => snap(key, value)); return { empty: !matching.length, docs: matching }; } }),
  });
  return {
    docs,
    doc: (path: string) => ({ path, get: async () => snap(path) }), collection: query,
    runTransaction: async (fn: (tx: any) => Promise<unknown>) => { const staged = new Map<string, any>(); const tx = { get: async (ref: { path: string }) => snap(ref.path, staged.get(ref.path) ?? docs.get(ref.path)), create: (ref: { path: string }, value: any) => { assert.ok(!docs.has(ref.path) && !staged.has(ref.path)); staged.set(ref.path, value); }, set: (ref: { path: string }, value: any, options?: { merge?: boolean }) => staged.set(ref.path, options?.merge ? { ...(staged.get(ref.path) ?? docs.get(ref.path) ?? {}), ...value } : value) }; const result = await fn(tx); for (const [key, value] of staged) docs.set(key, structuredClone(value)); return result; },
  };
}

test('event simulation: gun, GPX snap, detour, offline checkpoints, live reconnect and official finish stay synchronized', async () => {
  const startMs = Date.parse('2026-12-09T06:00:00Z');
  let now = startMs - 1000;
  const lat = 8.15, lon = 125.12;
  const route = processCanonicalGeometry({ version: 1, sourceKind: 'gpx', segments: [{ id: 'simulation-route', sourceKind: 'gpx', points: Array.from({ length: 21 }, (_, i) => ({ lat, lon: lon + i * 0.00025, ele: 500 + i })) }] });
  const checkpoints: Checkpoint[] = [{ id: 'start', label: 'Start', order: 0, type: 'start' }, { id: 'cp', label: 'Aid', order: 1, type: 'intermediate', mandatory: true }, { id: 'finish', label: 'Finish', order: 2, type: 'finish' }];
  const markers: RouteMarker[] = [0, 6, 20].map((index, i) => ({ id: `marker-${i}`, kind: i === 0 ? 'start' : i === 2 ? 'finish' : 'timing', name: checkpoints[i].label, description: '', latitude: route.points[index].latitude, longitude: route.points[index].longitude, chainageM: route.points[index].chainageM, segmentIndex: 0, pointIndex: index, passNumber: 1, offsetMeters: 0, needsReview: false, offCourseBlocked: false, offCourseConfirmed: false, timingCheckpointId: checkpoints[i].id, services: [], photos: [], visibility: 'public' }));
  const race: Race = { id: 'sim_race', name: 'Synthetic trail race', date: '2026-12-09', createdBy: 'sim_admin', createdAt: new Date(startMs).toISOString(), distances: [{ id: 'd1', label: '1K', km: 1, price: 0 }], checkpoints, ageCategories: [], inclusions: [], waveStartTimes: { '1K Solo': new Date(startMs).toISOString() } };
  const runner: RunnerProfile = { uid: 'sim_runner_a', raceId: race.id, fullName: 'Simulation Runner A', bibNumber: '001', distance: '1K', entryCategory: 'solo', gender: 'male', age: 30, createdAt: race.createdAt };
  const second: RunnerProfile = { ...runner, uid: 'sim_runner_b', fullName: 'Simulation Runner B', bibNumber: '002' };
  const pubId = 'sim_publication';
  const db = mockDb({ [`races/${race.id}`]: race, [`runners/a`]: runner, [`runners/b`]: second, [`users/${runner.uid}`]: { uid: runner.uid, role: 'runner', approved: true }, [`users/${second.uid}`]: { uid: second.uid, role: 'runner', approved: true }, [`publishedRaceRoutes/${pubId}`]: { id: pubId, raceId: race.id, distanceLabel: '1K', status: 'published', markers, measuredDistanceM: route.distanceM } });
  const service = createCommunityService(db, null, { now: () => new Date(now).toISOString() });
  const position = (id: string) => db.docs.get(`liveRunnerPresence/${race.id}_${id}`);
  let seq = 0;
  const execute = (uid: string, data: Record<string, unknown>) => service.execute(uid, '/runs/checkpoint-pass', { ...data, requestId: data.requestId || `simulation-request-${++seq}-000000` });
  await assert.rejects(() => execute(runner.uid, { positionOnly: true, shareLive: true, raceId: race.id, publicationId: pubId, lat, lon, accuracyM: 5, fixAt: new Date(now).toISOString() }), (error: any) => error.status === 409);
  assert.equal(getWaveStartTime(race, runner.distance, 'solo'), new Date(startMs).toISOString());
  const memory = new Map<string, string>();
  const storage = { getItem: (key: string) => memory.get(key) ?? null, setItem: (key: string, val: string) => { memory.set(key, val); }, removeItem: (key: string) => { memory.delete(key); } };
  const makeSession = (uid: string): ActiveRunSession => ({ ...createActiveRunSession({ sessionId: `session-${uid}`, uid, mode: 'course', startedAtMs: startMs, courseRef: { raceId: race.id, raceName: race.name, distanceId: 'd1', distanceLabel: '1K', publicationId: pubId, advertisedKm: 1 } }), raceArmed: true, officialGunStartAtMs: startMs, awaitingGun: false, shareLiveRace: true });
  let session = makeSession(runner.uid);
  let state = createCheckpointTriggerState();
  let ack = 0;
  let lastBeforeOutage = '';
  let wentOffCourse = false;
  let sawRecovery = false;
  let deliveredHistory = false;
  for (let i = 0; i <= 20; i++) {
    now = startMs + (i + 1) * 10_000;
    const offline = i >= 4 && i < 18;
    const deltaLat = i >= 9 && i <= 16 ? [0.00025, 0.0005, 0.0008, 0.001, 0.0008, 0.0005, 0.00025, 0][i - 9] : 0;
    session = ingestRunFix(session, { lat: lat + deltaLat, lon: lon + i * 0.00025, timestampMs: now, accuracyM: 5, speedMps: 3, headingDeg: 90 }, { route, routeSnapEnabled: true });
    const fix = session.gpsFilter.current!;
    if (fix.updatedAtMs !== now) continue;
    if (session.wasOnCourse === false) wentOffCourse = true;
    if (wentOffCourse && session.wasOnCourse) sawRecovery = true;
    session = appendLiveTrackingSample(session, { lat: fix.rawLat, lon: fix.rawLon, accuracyM: fix.accuracyM, fixAtMs: fix.updatedAtMs, onCourse: session.wasOnCourse, chainageM: session.lastSnappedChainageM });
    const result = evaluateCheckpointCrossings(state, markers, { lat: fix.lat, lon: fix.lon, rawLat: fix.rawLat, rawLon: fix.rawLon, accuracyM: fix.accuracyM, chainageM: session.lastSnappedChainageM, onCourse: session.wasOnCourse, timestampMs: fix.updatedAtMs });
    state = result.nextState;
    for (const event of result.triggered) enqueuePendingCheckpointPass(runner.uid, { ...event, requestId: `simulation-checkpoint-${event.checkpointId}-0000`, raceId: race.id, publicationId: pubId, shareLive: true, crossedAt: new Date(event.crossedAtMs).toISOString() }, storage);
    if (offline) {
      if (i === 4) lastBeforeOutage = position('001').fixAt;
      assert.equal(position('001').fixAt, lastBeforeOutage);
      if (i >= 8) assert.equal(classifyLivePosition(position('001'), now), 'last-known');
      assert.notEqual(buildLivePositionBatch(session, ack, now), null);
      continue;
    }
    const batch = buildLivePositionBatch(session, ack, now);
    if (batch) {
      const delivered = await execute(runner.uid, batch);
      if (delivered.recorded) ack = Date.parse(delivered.acceptedFixAt);
      if (i === 18) { deliveredHistory = (batch.history as unknown[]).length > 1; assert.equal(position('001').fixAt, new Date(now).toISOString()); }
    }
    const currentFixAt = position('001')?.fixAt;
    await flushPendingCheckpointQueue(runner.uid, (item) => execute(runner.uid, { ...item }), storage);
    assert.ok(Date.parse(position('001').fixAt) >= Date.parse(currentFixAt));
  }
  assert.ok(wentOffCourse && sawRecovery && deliveredHistory);
  assert.equal(loadPendingCheckpointQueue(runner.uid, storage).length, 0);
  // GPS/GPX triggers intermediate checkpoints ONLY; Start and Finish are strictly RFID scanner only.
  assert.deepEqual(Object.keys(state.triggeredCheckpointIds), ['cp']);
  assert.equal(position('001').lastCheckpointId, 'cp');
  assert.ok(position('001').trail.length > 10);
  const gpsReads = Array.from(db.docs.entries()).filter(([key]) => key.startsWith('chipReads/')).map(([, value]) => value as ChipRead);
  assert.equal(gpsReads.length, 1);
  assert.equal(gpsReads[0].checkpointId, 'cp');
  assert.equal(gpsReads[0].source, 'gps-checkpoint');
  // Official Start and Finish come from RFID scanner mats
  const rfidStartRead: ChipRead = { id: 'rfid_start_001', raceId: race.id, bibNumber: runner.bibNumber, checkpointId: 'start', timestamp: new Date(startMs + 2_000).toISOString(), source: 'rfid-bridge', recordedBy: 'system', createdAt: new Date(startMs + 2_000).toISOString() };
  const rfidFinishRead: ChipRead = { id: 'rfid_finish_001', raceId: race.id, bibNumber: runner.bibNumber, checkpointId: 'finish', timestamp: new Date(now + 2_000).toISOString(), source: 'rfid-bridge', recordedBy: 'system', createdAt: new Date(now + 2_000).toISOString() };
  const [official] = computeResults(checkpoints, [rfidStartRead, ...gpsReads, rfidFinishRead], [runner], [], { waveStartTimes: race.waveStartTimes });
  assert.ok(official.finishReadAt);
  assert.equal(official.missingIntermediateLabels, undefined);
  assert.equal(official.finishReadAt, rfidFinishRead.timestamp);
  assert.equal(official.splits.find((s) => s.checkpointId === 'start')?.source, 'rfid-bridge');
  assert.equal(official.splits.find((s) => s.checkpointId === 'cp')?.source, 'gps-checkpoint');
  assert.equal(official.splits.find((s) => s.checkpointId === 'finish')?.source, 'rfid-bridge');
  const secondSession = appendLiveTrackingSample(makeSession(second.uid), { lat, lon: lon + 0.001, accuracyM: 8, fixAtMs: now, onCourse: true });
  const secondBatch = buildLivePositionBatch(secondSession, 0, now)!;
  await execute(second.uid, secondBatch);
  assert.equal(classifyLivePosition(position('002'), now), 'live');
  assert.equal(classifyLivePosition(position('001'), now), 'live');
  assert.equal(db.docs.size > 0, true);
  assert.equal(buildLivePositionBatch({ ...secondSession, shareLiveRace: false }, 0, now), null);
});

test('checkpoint retry keeps newly captured checkpoints and serializes overlapping flushes', async () => {
  const map = new Map<string, string>();
  const storage = { getItem: (key: string) => map.get(key) ?? null, setItem: (key: string, val: string) => { map.set(key, val); }, removeItem: (key: string) => { map.delete(key); } };
  const first: PendingCheckpointPassPayload = { requestId: 'checkpoint-first-000000', raceId: 'race', publicationId: 'pub', checkpointId: 'start', markerName: 'Start', lat: 8, lon: 125, rawLat: 8, rawLon: 125, accuracyM: 5, crossedAt: '2026-12-09T06:00:00Z' };
  enqueuePendingCheckpointPass('u', first, storage);
  let release!: () => void;
  const delayed = new Promise<void>((resolve) => { release = resolve; });
  let sends = 0;
  const a = flushPendingCheckpointQueue('u', async () => { sends++; await delayed; }, storage);
  const b = flushPendingCheckpointQueue('u', async () => { sends++; }, storage);
  enqueuePendingCheckpointPass('u', { ...first, requestId: 'checkpoint-later-000000', checkpointId: 'finish', crossedAt: '2026-12-09T06:10:00Z' }, storage);
  release();
  await Promise.all([a, b]);
  assert.equal(sends, 1);
  assert.equal(loadPendingCheckpointQueue('u', storage)[0].checkpointId, 'finish');
});

test('live trail does not invent a path across missing observations', () => {
  const start = Date.parse('2026-12-09T06:00:00Z');
  const samples = [0, 5000, 60000, 65000].map((offset, i) => ({ lat: 8, lon: 125 + i * 0.001, fixAt: new Date(start + offset).toISOString() }));
  assert.equal(presenceTrailSegments(samples).length, 2);
  assert.equal(classifyLivePosition({ updatedAt: new Date(start).toISOString() }, start), 'last-known', 'Legacy receipt timestamps are not verified fixes');
});
