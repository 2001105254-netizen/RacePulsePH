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
        set(ref, data) {
          staged.set(ref.path, structuredClone(data));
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
