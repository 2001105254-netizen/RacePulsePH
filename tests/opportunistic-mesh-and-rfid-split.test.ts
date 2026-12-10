import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { computeResults } from '../src/lib/timing';
import {
  createCheckpointTriggerState,
  evaluateCheckpointCrossings,
} from '../src/lib/runs/checkpointTrigger';
import {
  computeAdaptiveBeaconIntervalMs,
  createSignedMeshBeacon,
  decodeMeshBeacon,
  encodeMeshBeacon,
  ingestPeerMeshBeacon,
  loadMeshMuleBuffer,
  markRelayBeaconsUploaded,
  MAX_MESH_HOPS,
  selectCarriedBeaconsForRebroadcast,
  selectPendingRelayBeacons,
  type SignedMeshBeacon,
} from '../src/lib/runs/opportunisticMeshRelay';
import { fuseLiveParticipantTracking } from '../src/lib/runs/liveTrackingFusion';
import { processCanonicalGeometry } from '../src/lib/routes/geometry';
import type { Checkpoint, ChipRead, LiveRunnerPresence, RunnerProfile } from '../src/types';
import type { PublishedRaceRoute, RouteMarker } from '../src/lib/routes/types';

const require = createRequire(import.meta.url);
const {
  deriveRunnerBeaconKey,
  verifyBeaconSignature,
} = require('../functions/mesh-beacon-crypto.js');

function createMemoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, val: string) => {
      map.set(key, val);
    },
    removeItem: (key: string) => {
      map.delete(key);
    },
  };
}

test('authority separation: GPS never triggers Start or Finish markers and only triggers intermediate GPX checkpoints', () => {
  const markers: RouteMarker[] = [
    { id: 'm_start', kind: 'start', name: 'Start Arch', description: '', latitude: 16.41, longitude: 120.59, chainageM: 0, segmentIndex: 0, pointIndex: 0, passNumber: 1, offsetMeters: 0, needsReview: false, offCourseBlocked: false, offCourseConfirmed: false, timingCheckpointId: 'start', services: [], photos: [], visibility: 'public' },
    { id: 'm_cp1', kind: 'timing', name: 'Ridge 5K', description: '', latitude: 16.415, longitude: 120.60, chainageM: 5000, segmentIndex: 0, pointIndex: 5, passNumber: 1, offsetMeters: 0, needsReview: false, offCourseBlocked: false, offCourseConfirmed: false, timingCheckpointId: 'cp_5k', services: [], photos: [], visibility: 'public' },
    { id: 'm_fin', kind: 'finish', name: 'Finish Arch', description: '', latitude: 16.42, longitude: 120.61, chainageM: 10000, segmentIndex: 0, pointIndex: 10, passNumber: 1, offsetMeters: 0, needsReview: false, offCourseBlocked: false, offCourseConfirmed: false, timingCheckpointId: 'finish', services: [], photos: [], visibility: 'public' },
  ];

  let state = createCheckpointTriggerState();
  // Standing directly on Start Arch -> must NOT trigger via GPS
  const atStart = evaluateCheckpointCrossings(state, markers, {
    lat: 16.41, lon: 120.59, rawLat: 16.41, rawLon: 120.59, accuracyM: 4, chainageM: 0, onCourse: true, timestampMs: 10_000,
  });
  assert.equal(atStart.triggered.length, 0);
  state = atStart.nextState;

  // Passing intermediate GPX checkpoint -> MUST trigger via GPS
  const atMid = evaluateCheckpointCrossings(state, markers, {
    lat: 16.415, lon: 120.60, rawLat: 16.415, rawLon: 120.60, accuracyM: 5, chainageM: 5000, onCourse: true, timestampMs: 1_500_000,
  });
  assert.equal(atMid.triggered.length, 1);
  assert.equal(atMid.triggered[0].checkpointId, 'cp_5k');
  state = atMid.nextState;

  // Standing directly on Finish Arch -> must NOT trigger via GPS (RFID scanner only!)
  const atFinish = evaluateCheckpointCrossings(state, markers, {
    lat: 16.42, lon: 120.61, rawLat: 16.42, rawLon: 120.61, accuracyM: 4, chainageM: 10000, onCourse: true, timestampMs: 3_000_000,
  });
  assert.equal(atFinish.triggered.length, 0);
});

test('authority separation: computeResults requires RFID for Start/Finish and GPS/GPX for intermediate checkpoints', () => {
  const checkpoints: Checkpoint[] = [
    { id: 'start', label: 'Start', order: 0, type: 'start', mandatory: true },
    { id: 'cp_5k', label: '5K Ridge', order: 1, type: 'intermediate', mandatory: true },
    { id: 'finish', label: 'Finish', order: 2, type: 'finish', mandatory: true },
  ];
  const runner: RunnerProfile = {
    uid: 'u1',
    raceId: 'r1',
    bibNumber: '10-001',
    fullName: 'Juan Cruz',
    distance: '10K',
    gender: 'male',
    age: 30,
    createdAt: '2026-12-10T00:00:00Z',
  };

  // GPS-only Start and Finish MUST be ignored (no official start/finish without RFID scanner!)
  const gpsStartFinishReads: ChipRead[] = [
    { id: 'g1', raceId: 'r1', bibNumber: '10-001', checkpointId: 'start', timestamp: '2026-12-10T06:00:02.000Z', source: 'gps-checkpoint', recordedBy: 'u1', createdAt: '2026-12-10T06:00:02.000Z' },
    { id: 'g2', raceId: 'r1', bibNumber: '10-001', checkpointId: 'cp_5k', timestamp: '2026-12-10T06:25:00.000Z', source: 'gps-checkpoint', recordedBy: 'u1', createdAt: '2026-12-10T06:25:00.000Z' },
    { id: 'g3', raceId: 'r1', bibNumber: '10-001', checkpointId: 'finish', timestamp: '2026-12-10T06:50:00.000Z', source: 'gps-checkpoint', recordedBy: 'u1', createdAt: '2026-12-10T06:50:00.000Z' },
  ];
  const [noRfidRes] = computeResults(checkpoints, gpsStartFinishReads, [runner], [], {
    gunStartTime: '2026-12-10T06:00:00.000Z',
  });
  assert.equal(noRfidRes.finishReadAt, undefined, 'GPS finish read must NOT produce an official finish');
  assert.equal(noRfidRes.splits.some((s) => s.checkpointId === 'start'), false, 'GPS start read must NOT count as official start');
  assert.equal(noRfidRes.splits.some((s) => s.checkpointId === 'cp_5k' && s.source === 'gps-checkpoint'), true, 'Intermediate GPS checkpoint counts');

  // RFID on Start & Finish + RFID on intermediate -> intermediate RFID ignored (missing mandatory GPX checkpoint flagged!)
  const rfidOnlyReads: ChipRead[] = [
    { id: 'r1', raceId: 'r1', bibNumber: '10-001', checkpointId: 'start', timestamp: '2026-12-10T06:00:03.000Z', source: 'rfid-bridge', recordedBy: 'sys', createdAt: '2026-12-10T06:00:03.000Z' },
    { id: 'r2', raceId: 'r1', bibNumber: '10-001', checkpointId: 'cp_5k', timestamp: '2026-12-10T06:25:10.000Z', source: 'rfid-bridge', recordedBy: 'sys', createdAt: '2026-12-10T06:25:10.000Z' },
    { id: 'r3', raceId: 'r1', bibNumber: '10-001', checkpointId: 'finish', timestamp: '2026-12-10T06:51:00.000Z', source: 'rfid-bridge', recordedBy: 'sys', createdAt: '2026-12-10T06:51:00.000Z' },
  ];
  const [rfidMidIgnored] = computeResults(checkpoints, rfidOnlyReads, [runner], [], {
    gunStartTime: '2026-12-10T06:00:00.000Z',
  });
  assert.equal(rfidMidIgnored.finishReadAt, '2026-12-10T06:51:00.000Z');
  assert.deepEqual(rfidMidIgnored.missingIntermediateLabels, ['5K Ridge'], 'RFID scan on intermediate checkpoint must not replace GPS/GPX checkpoint');

  // Hybrid official: RFID Start + GPS Intermediate + RFID Finish -> clean official finisher!
  const [cleanHybrid] = computeResults(
    checkpoints,
    [rfidOnlyReads[0], gpsStartFinishReads[1], rfidOnlyReads[2]],
    [runner],
    [],
    { gunStartTime: '2026-12-10T06:00:00.000Z' },
  );
  assert.equal(cleanHybrid.finishReadAt, '2026-12-10T06:51:00.000Z');
  assert.equal(cleanHybrid.missingIntermediateLabels, undefined);
  assert.equal(cleanHybrid.splits.find((s) => s.checkpointId === 'start')?.source, 'rfid-bridge');
  assert.equal(cleanHybrid.splits.find((s) => s.checkpointId === 'cp_5k')?.source, 'gps-checkpoint');
  assert.equal(cleanHybrid.splits.find((s) => s.checkpointId === 'finish')?.source, 'rfid-bridge');
});

test('opportunistic BLE/Wi-Fi Direct mesh beacon signs, encodes compactly, verifies in constant time, and rejects tampering', async () => {
  const secret = 'test-racepulse-mesh-beacon-secret-0123456789abcdef';
  const key = deriveRunnerBeaconKey(secret, 'race_cordillera', '21-042', 'uid_runner_a');
  const fixAtMs = Date.parse('2026-12-10T06:35:00.000Z');

  const beacon = await createSignedMeshBeacon(
    {
      raceId: 'race_cordillera',
      publicationId: 'pub_21k',
      bibNumber: '21-042',
      lat: 16.415234,
      lon: 120.601987,
      accuracyM: 9,
      fixAtMs,
      onCourse: false,
      chainageM: 6420,
      lastCheckpointId: 'cp_5k',
      shareLive: true,
      originSource: 'watch-gps',
    },
    key,
  );

  const wire = encodeMeshBeacon(beacon);
  const decoded = decodeMeshBeacon(wire);
  assert.ok(decoded);
  assert.equal(decoded.bibNumber, '21-042');
  assert.equal(decoded.originSource, 'watch-gps');
  assert.equal(decoded.onCourse, false);
  assert.equal(verifyBeaconSignature(decoded, key), true);

  // Tampering with lat/lon/bib/fixAt MUST fail cryptographic verification
  assert.equal(verifyBeaconSignature({ ...decoded, lat: decoded.lat + 0.01 }, key), false);
  assert.equal(verifyBeaconSignature({ ...decoded, bibNumber: '21-999' }, key), false);
  assert.equal(verifyBeaconSignature({ ...decoded, fixAtMs: decoded.fixAtMs + 1000 }, key), false);
});

test('ElastiCast / smartwatch battery-adaptive cadence & multi-hop store-carry-and-forward mule buffer', async () => {
  // Adaptive cadence (Li et al. INFOCOM 2023 + Hochreiter ECSA-12 2025)
  assert.equal(computeAdaptiveBeaconIntervalMs({ onCourse: false, batteryPct: 80 }), 5_000);
  assert.equal(computeAdaptiveBeaconIntervalMs({ onCourse: true, batteryPct: 15 }), 30_000);
  assert.equal(computeAdaptiveBeaconIntervalMs({ onCourse: true, batteryPct: 75, watchBatterySaver: true }), 30_000);
  assert.equal(computeAdaptiveBeaconIntervalMs({ onCourse: true, batteryPct: 75 }), 15_000);

  const storage = createMemoryStorage();
  const key = deriveRunnerBeaconKey('secret-01234567890123456789012345678901', 'r1', '21-042', 'u1');
  const nowMs = Date.parse('2026-12-10T06:40:00.000Z');
  const beacon = await createSignedMeshBeacon(
    {
      raceId: 'r1',
      publicationId: 'pub_21k',
      bibNumber: '21-042',
      lat: 16.415,
      lon: 120.601,
      accuracyM: 8,
      fixAtMs: nowMs - 10_000,
      onCourse: true,
      chainageM: 5200,
      shareLive: true,
      originSource: 'phone-gps',
    },
    key,
  );

  // Peer carrier ingests beacon -> hopCount increments 0 -> 1
  const ingested = ingestPeerMeshBeacon('carrier_uid', beacon, nowMs, storage);
  assert.equal(ingested.accepted, true);
  assert.equal(ingested.carriedCount, 1);
  const carried = loadMeshMuleBuffer('carrier_uid', storage);
  assert.equal(carried[0].beacon.hopCount, 1);

  // Reject beacons exceeding MAX_MESH_HOPS or lacking shareLive consent
  const tooManyHops: SignedMeshBeacon = { ...beacon, hopCount: MAX_MESH_HOPS };
  assert.equal(ingestPeerMeshBeacon('carrier_uid', tooManyHops, nowMs, storage).accepted, false);
  const unconsented: SignedMeshBeacon = { ...beacon, shareLive: false };
  assert.equal(ingestPeerMeshBeacon('carrier_uid', unconsented, nowMs, storage).accepted, false);

  // Separate LAN vs Cloud upload watermarks on the carrier phone!
  const forLan = selectPendingRelayBeacons('carrier_uid', 'lan', nowMs, storage);
  assert.equal(forLan.length, 1);
  markRelayBeaconsUploaded('carrier_uid', 'lan', [forLan[0].key], storage);
  assert.equal(selectPendingRelayBeacons('carrier_uid', 'lan', nowMs, storage).length, 0);
  assert.equal(selectPendingRelayBeacons('carrier_uid', 'cloud', nowMs, storage).length, 1, 'Cloud upload stays pending after LAN relay');
});

test('multi-modal fusion respects RFID-only Start/Finish, GPS-only intermediate checkpoints, and peer-mesh-relay transport', () => {
  const nowMs = Date.parse('2026-12-10T07:00:00.000Z');
  const iso = (d: number) => new Date(nowMs + d).toISOString();
  const checkpoints: Checkpoint[] = [
    { id: 'start', label: 'Start', order: 0, type: 'start', mandatory: true },
    { id: 'cp_5k', label: '5K Ridge', order: 1, type: 'intermediate', mandatory: true },
    { id: 'finish', label: 'Finish', order: 2, type: 'finish', mandatory: true },
  ];
  const markers: RouteMarker[] = [
    { id: 'm_s', kind: 'start', name: 'Start', description: '', latitude: 16.41, longitude: 120.59, chainageM: 0, segmentIndex: 0, pointIndex: 0, passNumber: 1, offsetMeters: 0, needsReview: false, offCourseBlocked: false, offCourseConfirmed: false, timingCheckpointId: 'start', services: [], photos: [], visibility: 'public' },
    { id: 'm_mid', kind: 'timing', name: '5K Ridge', description: '', latitude: 16.415, longitude: 120.60, chainageM: 5000, segmentIndex: 0, pointIndex: 5, passNumber: 1, offsetMeters: 0, needsReview: false, offCourseBlocked: false, offCourseConfirmed: false, timingCheckpointId: 'cp_5k', services: [], photos: [], visibility: 'public' },
    { id: 'm_f', kind: 'finish', name: 'Finish', description: '', latitude: 16.42, longitude: 120.61, chainageM: 10000, segmentIndex: 0, pointIndex: 10, passNumber: 1, offsetMeters: 0, needsReview: false, offCourseBlocked: false, offCourseConfirmed: false, timingCheckpointId: 'finish', services: [], photos: [], visibility: 'public' },
  ];
  const geom = { version: 1 as const, sourceKind: 'gpx' as const, segments: [{ id: 's1', sourceKind: 'gpx' as const, points: markers.map((m) => ({ lat: m.latitude, lon: m.longitude })) }] };
  const course: PublishedRaceRoute = {
    id: 'pub_10k', raceId: 'r1', raceName: 'Ridge 10K', raceDate: '2026-12-10', distanceId: '10k', distanceLabel: '10K', advertisedKm: 10, measuredDistanceM: 10000, elevationGainM: 300, elevationLossM: 300, presetId: 'p1', versionId: 'v1', versionNumber: 1, geometryHash: 'h1', canonicalGeometry: geom, elevationProvenance: processCanonicalGeometry(geom).elevationProvenance, markers, chapters: [], status: 'published', publishedAt: iso(-3600_000), publishedBy: 'org', reviewedAt: iso(-3600_000),
  };

  // Runner 001 is offline on trail, relayed via passing peer mesh 8 seconds ago!
  const meshPresence: LiveRunnerPresence[] = [
    {
      id: 'r1_001', raceId: 'r1', bibNumber: '001', displayName: 'Maria Santos', distance: '10K', publicationId: 'pub_10k',
      lat: 16.416, lon: 120.602, accuracyM: 7, source: 'gps-checkpoint', transport: 'peer-mesh-relay', relayHopCount: 2, originSource: 'watch-gps',
      fixAt: iso(-8_000), updatedAt: iso(-2_000), shareLive: true, onCourse: true, passedCheckpointIds: ['cp_5k'],
      trail: [{ lat: 16.415, lon: 120.60, fixAt: iso(-120_000) }, { lat: 16.416, lon: 120.602, fixAt: iso(-8_000) }],
    },
  ];
  const chipReads: ChipRead[] = [
    { id: 'rfid_start', raceId: 'r1', bibNumber: '001', checkpointId: 'start', timestamp: iso(-1800_000), source: 'rfid-bridge', recordedBy: 'sys', createdAt: iso(-1800_000) },
    { id: 'gps_mid', raceId: 'r1', bibNumber: '001', checkpointId: 'cp_5k', timestamp: iso(-120_000), source: 'gps-checkpoint', recordedBy: 'u1', createdAt: iso(-120_000) },
    // RFID on intermediate checkpoint must NOT anchor or count as RFID-verified intermediate
    { id: 'rfid_mid_ignored', raceId: 'r1', bibNumber: '001', checkpointId: 'cp_5k', timestamp: iso(-1_000), source: 'rfid-bridge', recordedBy: 'sys', createdAt: iso(-1_000) },
  ];

  const fused = fuseLiveParticipantTracking({
    raceId: 'r1', cloudPositions: meshPresence, lanPositions: [], chipReads, checkpoints, courses: [course], nowMs,
  });
  const p = fused[0];
  assert.ok(p);
  assert.equal(p.transport, 'peer-mesh-relay');
  assert.equal(p.relayHopCount, 2);
  assert.equal(p.lat, 16.416, 'Intermediate RFID scan must not override GPS/mesh location');
  assert.equal(p.trackingMode, 'live');
  assert.deepEqual(p.rfidVerifiedCheckpointIds, ['start']);
  assert.deepEqual(p.gpsOnlyCheckpointIds, ['cp_5k']);
});

test('multi-hop BLE re-advertising (Phone A -> Phone B -> Phone C) prioritizes off-course peers and preserves HMAC signature', async () => {
  const storageB = createMemoryStorage();
  const storageC = createMemoryStorage();
  const nowMs = Date.parse('2026-12-10T07:20:00.000Z');
  const secret = 'multi-hop-test-secret-0123456789';

  const keyA = deriveRunnerBeaconKey(secret, 'race_trail', '001', 'uid_a');
  const keyD = deriveRunnerBeaconKey(secret, 'race_trail', '004', 'uid_d');

  const beaconOnCourse = await createSignedMeshBeacon(
    {
      raceId: 'race_trail',
      publicationId: 'pub_21k',
      bibNumber: '001',
      lat: 16.412,
      lon: 120.594,
      accuracyM: 6,
      fixAtMs: nowMs - 2_000,
      onCourse: true,
      shareLive: true,
      originSource: 'watch-gps',
    },
    keyA,
  );
  const beaconOffCourse = await createSignedMeshBeacon(
    {
      raceId: 'race_trail',
      publicationId: 'pub_21k',
      bibNumber: '004',
      lat: 16.418,
      lon: 120.605,
      accuracyM: 9,
      fixAtMs: nowMs - 4_000,
      onCourse: false,
      shareLive: true,
      originSource: 'phone-gps',
    },
    keyD,
  );

  // Phone B (bib 002) ingests both beacons from nearby runners at hopCount 0 -> stored at hopCount 1
  assert.equal(ingestPeerMeshBeacon('uid_b', beaconOnCourse, nowMs, storageB).accepted, true);
  assert.equal(ingestPeerMeshBeacon('uid_b', beaconOffCourse, nowMs, storageB).accepted, true);

  // Phone B selects beacons to re-advertise over BLE; off-course runner 004 takes priority over on-course 001
  const toRebroadcast = selectCarriedBeaconsForRebroadcast('uid_b', nowMs, {
    excludeBibNumber: '002',
    storage: storageB,
  });
  assert.equal(toRebroadcast.length, 2);
  assert.equal(toRebroadcast[0].bibNumber, '004', 'Off-course runner must be prioritized for BLE re-broadcast');
  assert.equal(toRebroadcast[0].hopCount, 1);
  assert.equal(toRebroadcast[1].bibNumber, '001');
  assert.equal(toRebroadcast[1].hopCount, 1);

  // Phone C receives Phone B's re-advertised wire for Runner 004, decodes, stores at hopCount 2, and server verifies signature
  const wireFromB = encodeMeshBeacon(toRebroadcast[0]);
  const decodedAtC = decodeMeshBeacon(wireFromB);
  assert.ok(decodedAtC);
  assert.equal(decodedAtC.hopCount, 1);
  assert.equal(ingestPeerMeshBeacon('uid_c', decodedAtC, nowMs + 3_000, storageC).accepted, true);

  const pendingAtC = selectPendingRelayBeacons('uid_c', 'cloud', nowMs + 3_000, storageC);
  assert.equal(pendingAtC.length, 1);
  assert.equal(pendingAtC[0].beacon.hopCount, 2);
  assert.equal(verifyBeaconSignature(pendingAtC[0].beacon, keyD), true, 'HMAC stays valid across Phone A -> B -> C hops');
});
