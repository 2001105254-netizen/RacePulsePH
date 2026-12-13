'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');

const { createCommunityService } = require('../functions/community-service');

function createMockDb(initialDocs = {}) {
  const docs = new Map(
    Object.entries(initialDocs).map(([k, v]) => [k, structuredClone(v)]),
  );

  const makeSnap = (docPath, data) => ({
    exists: data !== undefined && data !== null,
    id: docPath.split('/').pop(),
    ref: { path: docPath },
    data: () => (data !== undefined && data !== null ? structuredClone(data) : undefined),
  });

  function makeQuery(collectionName, filters = []) {
    return {
      where(field, op, value) {
        return makeQuery(collectionName, [...filters, { field, op, value }]);
      },
      limit(n) {
        return {
          async get() {
            const matched = [];
            for (const [key, val] of docs.entries()) {
              if (!key.startsWith(`${collectionName}/`)) continue;
              const rel = key.slice(collectionName.length + 1);
              if (rel.includes('/')) continue;
              const ok = filters.every((f) => f.op === '==' && val?.[f.field] === f.value);
              if (ok) matched.push(makeSnap(key, val));
              if (matched.length >= n) break;
            }
            return { empty: matched.length === 0, docs: matched };
          },
        };
      },
      async get() {
        return this.limit(1000).get();
      },
    };
  }

  const db = {
    _docs: docs,
    doc(docPath) {
      return {
        path: docPath,
        async get() {
          return makeSnap(docPath, docs.get(docPath));
        },
        async set(data) {
          docs.set(docPath, structuredClone(data));
        },
      };
    },
    collection(name) {
      return makeQuery(name);
    },
    async runTransaction(fn) {
      const staged = new Map();
      const tx = {
        async get(ref) {
          if (staged.has(ref.path)) return makeSnap(ref.path, staged.get(ref.path));
          return makeSnap(ref.path, docs.get(ref.path));
        },
        create(ref, data) {
          if (docs.has(ref.path) || staged.has(ref.path)) {
            throw new Error(`ALREADY_EXISTS: ${ref.path}`);
          }
          staged.set(ref.path, structuredClone(data));
        },
        set(ref, data, options) {
          staged.set(ref.path, structuredClone(options?.merge ? { ...(staged.get(ref.path) || docs.get(ref.path) || {}), ...data } : data));
        },
        update(ref, patch) {
          const prev = staged.get(ref.path) ?? docs.get(ref.path) ?? {};
          staged.set(ref.path, structuredClone({ ...prev, ...patch }));
        },
      };
      const result = await fn(tx);
      for (const [k, v] of staged.entries()) {
        docs.set(k, v);
      }
      return result;
    },
  };
  return db;
}

function seedRaceDb() {
  return createMockDb({
    'users/runner_1': {
      uid: 'runner_1',
      email: 'juan@example.com',
      displayName: 'Juan Dela Cruz',
      role: 'runner',
      approved: true,
    },
    'users/outsider_1': {
      uid: 'outsider_1',
      email: 'outsider@example.com',
      displayName: 'Outsider',
      role: 'runner',
      approved: true,
    },
    'races/race_1': {
      id: 'race_1',
      name: 'Cordillera Trail 21K',
      date: '2026-12-09',
      gunStartTime: '2026-12-09T06:00:00.000Z',
      checkpoints: [
        { id: 'start', label: 'Start', order: 1, type: 'start', mandatory: true },
        { id: 'cp_5k', label: '5K Aid', order: 2, type: 'intermediate', mandatory: true },
        { id: 'finish', label: 'Finish', order: 3, type: 'finish', mandatory: true },
      ],
    },
    'runners/reg_runner_1': {
      id: 'reg_runner_1',
      raceId: 'race_1',
      uid: 'runner_1',
      bibNumber: '21-042',
      fullName: 'Juan Dela Cruz',
      distance: '21K',
      gender: 'male',
      age: 30,
    },
    'publishedRaceRoutes/pub_21k': {
      id: 'pub_21k',
      raceId: 'race_1',
      distanceId: '21k',
      distanceLabel: '21K',
      status: 'published',
      markers: [
        {
          id: 'm_cp5k',
          kind: 'timing',
          name: '5K Aid',
          latitude: 14.5500,
          longitude: 121.0510,
          chainageM: 5000,
          timingCheckpointId: 'cp_5k',
          visibility: 'public',
        },
      ],
    },
  });
}

test('checkpoint-pass API: verifies registration, geofence, idempotency, writes gps-checkpoint ChipRead and liveRunnerPresence', async () => {
  const db = seedRaceDb();
  const service = createCommunityService(db, null, {
    now: () => '2026-12-09T06:28:15.000Z',
  });

  // Unregistered runner denied (403)
  await assert.rejects(
    () =>
      service.execute('outsider_1', '/runs/checkpoint-pass', {
        requestId: 'req-outsider-000000000001',
        raceId: 'race_1',
        publicationId: 'pub_21k',
        checkpointId: 'cp_5k',
        lat: 14.55002,
        lon: 121.05101,
        rawLat: 14.55002,
        rawLon: 121.05101,
        accuracyM: 8,
        chainageM: 5005,
        headingDeg: 90,
        crossedAt: '2026-12-09T06:28:10.000Z',
      }),
    (err) => err.status === 403,
  );

  // Far off-geofence coordinates rejected (400)
  await assert.rejects(
    () =>
      service.execute('runner_1', '/runs/checkpoint-pass', {
        requestId: 'req-spoof-000000000000001',
        raceId: 'race_1',
        publicationId: 'pub_21k',
        checkpointId: 'cp_5k',
        lat: 14.5600,
        lon: 121.0600,
        rawLat: 14.5600,
        rawLon: 121.0600,
        accuracyM: 8,
        chainageM: 5005,
        crossedAt: '2026-12-09T06:28:10.000Z',
      }),
    (err) => err.status === 400,
  );

  // Valid passage writes deterministic gps-checkpoint ChipRead + liveRunnerPresence
  const res = await service.execute('runner_1', '/runs/checkpoint-pass', {
    requestId: 'req-valid-000000000000001',
    raceId: 'race_1',
    publicationId: 'pub_21k',
    checkpointId: 'cp_5k',
    lat: 14.55005,
    lon: 121.05102,
    rawLat: 14.55005,
    rawLon: 121.05102,
    accuracyM: 8,
    chainageM: 5002,
    headingDeg: 88,
    crossedAt: '2026-12-09T06:28:10.000Z',
  });
  assert.equal(res.recorded, true);
  assert.equal(res.replayed, false);
  assert.equal(res.chipRead.source, 'gps-checkpoint');
  assert.equal(res.chipRead.bibNumber, '21-042');
  assert.equal(res.chipRead.checkpointId, 'cp_5k');

  const storedRead = db._docs.get(`chipReads/${res.chipRead.id}`);
  assert.ok(storedRead);
  assert.equal(storedRead.source, 'gps-checkpoint');

  const livePresence = db._docs.get('liveRunnerPresence/race_1_21-042');
  assert.ok(livePresence);
  assert.equal(livePresence.displayName, 'Juan Dela Cruz');
  assert.equal(livePresence.lastCheckpointId, 'cp_5k');
  assert.equal(livePresence.bibNumber, '21-042');

  // Replay with new requestId stays idempotent (no duplicate chipRead)
  const replay = await service.execute('runner_1', '/runs/checkpoint-pass', {
    requestId: 'req-valid-000000000000002',
    raceId: 'race_1',
    publicationId: 'pub_21k',
    checkpointId: 'cp_5k',
    lat: 14.55005,
    lon: 121.05102,
    rawLat: 14.55005,
    rawLon: 121.05102,
    accuracyM: 8,
    chainageM: 5002,
    crossedAt: '2026-12-09T06:28:12.000Z',
  });
  assert.equal(replay.replayed, true);
  assert.equal(replay.chipRead.id, res.chipRead.id);
});

test('GPS live position requires consent and a started wave, and retains the trail', async () => {
  const db = seedRaceDb();
  let now = '2026-12-09T05:59:59.000Z';
  const service = createCommunityService(db, null, { now: () => now });
  const input = { requestId: 'req-live-position-00000001', positionOnly: true, raceId: 'race_1', publicationId: 'pub_21k', lat: 14.55, lon: 121.051, accuracyM: 8, shareLive: true };
  await assert.rejects(() => service.execute('runner_1', '/runs/checkpoint-pass', input), (err) => err.status === 409);
  now = '2026-12-09T06:01:00.000Z';
  await assert.rejects(() => service.execute('runner_1', '/runs/checkpoint-pass', { ...input, shareLive: false }), (err) => err.status === 400);
  await service.execute('runner_1', '/runs/checkpoint-pass', input);
  now = '2026-12-09T06:01:05.000Z';
  await service.execute('runner_1', '/runs/checkpoint-pass', { ...input, requestId: 'req-live-position-00000002', lat: 14.5501 });
  const presence = db._docs.get('liveRunnerPresence/race_1_21-042');
  assert.equal(presence.trail.length, 2);
  assert.equal(presence.shareLive, true);
  assert.equal(presence.lat, 14.5501);
  const pub = db._docs.get('publishedRaceRoutes/pub_21k');
  pub.markers.push({ id: 'm_route_only', kind: 'timing', name: 'Route checkpoint', latitude: 14.55, longitude: 121.051, chainageM: 5100 });
  pub.markers.push({ id: 'm_finish', kind: 'finish', name: 'Finish', latitude: 14.55, longitude: 121.051, chainageM: 21000, timingCheckpointId: 'finish' });
  const crossing = { requestId: 'req-route-only-00000001', raceId: 'race_1', publicationId: 'pub_21k', checkpointId: 'm_route_only', lat: 14.55, lon: 121.051, accuracyM: 8, chainageM: 5100, shareLive: true, crossedAt: now };
  const routePass = await service.execute('runner_1', '/runs/checkpoint-pass', crossing);
  assert.equal(routePass.recorded, true);
  assert.equal(routePass.chipRead, undefined);
  // GPS finish crossing is rejected because Start and Finish are RFID scanner only
  await assert.rejects(
    () => service.execute('runner_1', '/runs/checkpoint-pass', { ...crossing, requestId: 'req-finish-crossing-00001', checkpointId: 'finish', chainageM: 21000 }),
    (err) => err.status === 400,
  );
  // Once presence is marked finished (e.g., via RFID finish scanner), further live GPS updates stop
  db._docs.set('liveRunnerPresence/race_1_21-042', { ...db._docs.get('liveRunnerPresence/race_1_21-042'), finished: true });
  now = '2026-12-09T06:01:10.000Z';
  const afterFinish = await service.execute('runner_1', '/runs/checkpoint-pass', { ...input, requestId: 'req-live-position-00000003' });
  assert.equal(afterFinish.recorded, false);
});

test('GPS live position accepts delayed DTN offline backfill within race window and merges history without regressing newer fix', async () => {
  const db = seedRaceDb();
  let now = '2026-12-09T06:25:00.000Z';
  const service = createCommunityService(db, null, { now: () => now });

  // Runner reconnects 12 minutes after their last outdoor fix (still valid inside 48h window and >= gunStart)
  const backfillRes = await service.execute('runner_1', '/runs/checkpoint-pass', {
    requestId: 'req-dtn-backfill-00000001',
    positionOnly: true,
    backfill: true,
    shareLive: true,
    raceId: 'race_1',
    publicationId: 'pub_21k',
    lat: 14.5512,
    lon: 121.0522,
    accuracyM: 12,
    fixAt: '2026-12-09T06:13:00.000Z',
    history: [
      { lat: 14.5502, lon: 121.0512, accuracyM: 9, fixAt: '2026-12-09T06:05:00.000Z' },
      { lat: 14.5508, lon: 121.0518, accuracyM: 10, fixAt: '2026-12-09T06:09:00.000Z' },
    ],
  });
  assert.equal(backfillRes.recorded, true);
  assert.equal(backfillRes.acceptedFixAt, '2026-12-09T06:13:00.000Z');
  const afterBackfill = db._docs.get('liveRunnerPresence/race_1_21-042');
  assert.equal(afterBackfill.fixAt, '2026-12-09T06:13:00.000Z');
  assert.equal(afterBackfill.transport, 'dtn-backfill');
  assert.equal(afterBackfill.trail.length, 3);

  // Older late-arriving backfill chunk must merge missing trail points chronologically WITHOUT regressing latest lat/lon/fixAt
  now = '2026-12-09T06:25:06.000Z';
  const lateRes = await service.execute('runner_1', '/runs/checkpoint-pass', {
    requestId: 'req-dtn-backfill-00000002',
    positionOnly: true,
    backfill: true,
    shareLive: true,
    raceId: 'race_1',
    publicationId: 'pub_21k',
    lat: 14.5505,
    lon: 121.0515,
    accuracyM: 9,
    fixAt: '2026-12-09T06:07:00.000Z',
    history: [{ lat: 14.5505, lon: 121.0515, accuracyM: 9, fixAt: '2026-12-09T06:07:00.000Z' }],
  });
  assert.equal(lateRes.recorded, true);
  const afterLate = db._docs.get('liveRunnerPresence/race_1_21-042');
  assert.equal(afterLate.fixAt, '2026-12-09T06:13:00.000Z', 'Latest pin timestamp must not regress');
  assert.equal(afterLate.lat, 14.5512, 'Latest pin coordinate must not regress');
  assert.equal(afterLate.trail.length, 4, 'Missing historical trail point merged chronologically');

  // Non-backfill live update older than 30s without backfill flag is still rejected, and >48h backfill is rejected
  await assert.rejects(
    () => service.execute('runner_1', '/runs/checkpoint-pass', {
      requestId: 'req-dtn-too-old-00000001',
      positionOnly: true,
      backfill: true,
      shareLive: true,
      raceId: 'race_1',
      publicationId: 'pub_21k',
      lat: 14.551,
      lon: 121.052,
      accuracyM: 10,
      fixAt: '2026-12-07T05:00:00.000Z',
    }),
    (err) => err.status === 400,
  );
});

test('GPS checkpoint-pass rejects Start and Finish checkpoints (RFID scanner only) and supports signed peer-mesh relay', async () => {
  const db = seedRaceDb();
  const pub = db._docs.get('publishedRaceRoutes/pub_21k');
  pub.markers.push(
    { id: 'm_start', kind: 'start', name: 'Start', latitude: 14.54, longitude: 121.05, chainageM: 0, timingCheckpointId: 'start' },
    { id: 'm_finish', kind: 'finish', name: 'Finish', latitude: 14.56, longitude: 121.06, chainageM: 21000, timingCheckpointId: 'finish' },
  );
  // Add a second registered runner who acts as the carrier/mule phone
  db._docs.set('users/carrier_2', { uid: 'carrier_2', email: 'carrier@example.com', displayName: 'Carrier Runner', role: 'runner', approved: true });
  db._docs.set('runners/reg_carrier_2', { id: 'reg_carrier_2', raceId: 'race_1', uid: 'carrier_2', bibNumber: '21-099', fullName: 'Carrier Runner', distance: '21K' });

  const now = '2026-12-09T06:30:00.000Z';
  const service = createCommunityService(db, null, { now: () => now });

  // GPS Start and Finish MUST be rejected (RFID scanner only!)
  await assert.rejects(
    () => service.execute('runner_1', '/runs/checkpoint-pass', {
      requestId: 'req-gps-start-reject-001',
      raceId: 'race_1',
      publicationId: 'pub_21k',
      checkpointId: 'start',
      lat: 14.54,
      lon: 121.05,
      accuracyM: 6,
      chainageM: 0,
      crossedAt: '2026-12-09T06:00:05.000Z',
    }),
    (err) => err.status === 400 && /RFID/i.test(err.message),
  );
  await assert.rejects(
    () => service.execute('runner_1', '/runs/checkpoint-pass', {
      requestId: 'req-gps-finish-reject-01',
      raceId: 'race_1',
      publicationId: 'pub_21k',
      checkpointId: 'finish',
      lat: 14.56,
      lon: 121.06,
      accuracyM: 6,
      chainageM: 21000,
      crossedAt: '2026-12-09T06:29:50.000Z',
    }),
    (err) => err.status === 400 && /RFID/i.test(err.message),
  );

  // Runner 1 obtains race-scoped beaconKey while online before race
  const keyRes = await service.execute('runner_1', '/runs/beacon-key', {
    requestId: 'req-beacon-key-00000001',
    raceId: 'race_1',
  });
  assert.ok(typeof keyRes.beaconKey === 'string' && keyRes.beaconKey.length >= 32);
  assert.equal(keyRes.bibNumber, '21-042');

  // Offline on trail, Runner 1 signs a GPS beacon; Carrier 2 carries it over BLE and relays it!
  const { signBeaconPayload } = require('../functions/mesh-beacon-crypto');
  const unsigned = {
    v: 1,
    raceId: 'race_1',
    publicationId: 'pub_21k',
    bibNumber: '21-042',
    lat: 14.552,
    lon: 121.053,
    accuracyM: 8,
    fixAtMs: Date.parse('2026-12-09T06:29:48.000Z'),
    onCourse: true,
    chainageM: 6100,
    shareLive: true,
    hopCount: 1,
    originSource: 'watch-gps',
  };
  const validBeacon = { ...unsigned, sig: signBeaconPayload(unsigned, keyRes.beaconKey) };
  const tamperedBeacon = { ...validBeacon, lat: 14.999 };

  const relayRes = await service.execute('carrier_2', '/runs/relay-beacons', {
    requestId: 'req-relay-beacons-00001',
    beacons: [validBeacon, tamperedBeacon],
  });
  assert.equal(relayRes.accepted, 1);
  assert.equal(relayRes.rejected, 1);
  const presence = db._docs.get('liveRunnerPresence/race_1_21-042');
  assert.ok(presence);
  assert.equal(presence.transport, 'peer-mesh-relay');
  assert.equal(presence.relayHopCount, 1);
  assert.equal(presence.originSource, 'watch-gps');
  assert.equal(presence.lat, 14.552);
});

test('virtual race: GPS checkpoint counts only between the runner\'s own Start and Finish photos', async () => {
  const db = seedRaceDb();
  // Turn the seeded race into a virtual race: no gun start, own-time runs.
  const race = db._docs.get('races/race_1');
  delete race.gunStartTime;
  race.raceMode = 'virtual';
  race.virtualWindowStart = '2026-12-01';
  race.virtualWindowEnd = '2026-12-20';
  db._docs.set('races/race_1', race);

  let now = '2026-12-09T06:28:15.000Z';
  const service = createCommunityService(db, null, { now: () => now });
  const pass = (requestId, crossedAt) =>
    service.execute('runner_1', '/runs/checkpoint-pass', {
      requestId,
      raceId: 'race_1',
      publicationId: 'pub_21k',
      checkpointId: 'cp_5k',
      lat: 14.55005,
      lon: 121.05102,
      rawLat: 14.55005,
      rawLon: 121.05102,
      accuracyM: 8,
      chainageM: 5002,
      crossedAt,
    });

  // No Start photo yet: rejected with guidance instead of a gun-start error.
  await assert.rejects(
    () => pass('req-virtual-nostart-00001', '2026-12-09T06:28:10.000Z'),
    (err) => err.status === 409 && /Start photo/.test(err.message),
  );

  db._docs.set('virtualProofs/runner_1_race_1', {
    id: 'runner_1_race_1',
    raceId: 'race_1',
    uid: 'runner_1',
    bibNumber: '21-042',
    runnerName: 'Juan Dela Cruz',
    distance: '21K',
    startTimestamp: '2026-12-09T06:00:00.000Z',
    status: 'draft',
    createdAt: '2026-12-09T06:00:00.000Z',
    updatedAt: '2026-12-09T06:00:00.000Z',
  });

  // A crossing before the runner's Start photo never counts.
  await assert.rejects(
    () => pass('req-virtual-early-0000001', '2026-12-09T05:59:00.000Z'),
    (err) => err.status === 409,
  );

  // A crossing after the Start photo is recorded as a GPS checkpoint split.
  const res = await pass('req-virtual-valid-0000001', '2026-12-09T06:28:10.000Z');
  assert.equal(res.recorded, true);
  assert.equal(res.chipRead.source, 'gps-checkpoint');

  // Once the Finish photo exists, crossings well after it are rejected.
  const proof = db._docs.get('virtualProofs/runner_1_race_1');
  proof.finishTimestamp = '2026-12-09T08:00:00.000Z';
  db._docs.set('virtualProofs/runner_1_race_1', proof);
  db._docs.delete(`chipReads/${res.chipRead.id}`);
  now = '2026-12-09T09:00:00.000Z';
  await assert.rejects(
    () => pass('req-virtual-late-00000001', '2026-12-09T08:30:00.000Z'),
    (err) => err.status === 409,
  );
});
