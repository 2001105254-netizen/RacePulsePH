import { test } from 'node:test';
import assert from 'node:assert/strict';
import { processCanonicalGeometry } from '../src/lib/routes/geometry';
import { createActiveRunSession, ingestRunFix } from '../src/lib/runs/runRecorderEngine';
import {
  appendLiveTrackingSample,
  buildLivePositionBatch,
  classifyLivePosition,
  MAX_LIVE_TRACK_SAMPLES,
  presenceTrailSegments,
  reconcileOfflineSessionWithGunStart,
} from '../src/lib/runs/livePositionSync';
import {
  loadOfflineRaceContext,
  saveOfflineRaceContext,
  sanitizePrivateLanRelayUrl,
} from '../src/lib/runs/offlineRaceContext';
import {
  createHybridTransportState,
  dispatchLivePositionHybrid,
} from '../src/lib/runs/livePositionTransport';
import {
  fuseLiveParticipantTracking,
} from '../src/lib/runs/liveTrackingFusion';
import type { Checkpoint, ChipRead, LiveRunnerPresence, Race, RunnerProfile } from '../src/types';
import type { PublishedRaceRoute, RouteMarker } from '../src/lib/routes/types';
import type { ActiveRunSession } from '../src/lib/runs/types';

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

test('offlineRaceContext caches verified race metadata and blocks untrusted public relay URLs', () => {
  const storage = createMemoryStorage();
  const race: Race = {
    id: 'trail_cordillera_2026',
    name: 'Cordillera Ridge 21K',
    date: '2026-12-13',
    createdBy: 'org_1',
    createdAt: '2026-12-01T00:00:00Z',
    distances: [{ id: '21k', label: '21K', km: 21, price: 1500 }],
    checkpoints: [
      { id: 'start', label: 'Start', order: 0, type: 'start', mandatory: true },
      { id: 'cp1', label: 'Ridge Aid', order: 1, type: 'intermediate', mandatory: true },
      { id: 'finish', label: 'Finish', order: 2, type: 'finish', mandatory: true },
    ],
    ageCategories: [],
    inclusions: [],
    waveStartTimes: { '21K Solo': '2026-12-13T06:00:00.000Z' },
  };
  const registration: RunnerProfile = {
    uid: 'runner_ph_1',
    raceId: race.id,
    bibNumber: '21-108',
    fullName: 'Maria Santos',
    distance: '21K',
    entryCategory: 'solo',
    gender: 'female',
    age: 28,
    createdAt: '2026-12-02T00:00:00Z',
  };

  saveOfflineRaceContext(
    registration.uid,
    {
      race,
      registration,
      publicationId: 'pub_21k_v1',
      lanRelayUrl: 'http://192.168.1.50:3000/',
    },
    storage,
  );

  const loaded = loadOfflineRaceContext(registration.uid, race.id, '21K', storage);
  assert.ok(loaded);
  assert.equal(loaded.registration.bibNumber, '21-108');
  assert.equal(loaded.race.waveStartTimes?.['21K Solo'], '2026-12-13T06:00:00.000Z');
  assert.equal(loaded.lanRelayUrl, 'http://192.168.1.50:3000');

  // Private RFC1918 and localhost allowed; public hosts and credentials rejected
  assert.equal(sanitizePrivateLanRelayUrl('http://10.0.0.15:3000/'), 'http://10.0.0.15:3000');
  assert.equal(sanitizePrivateLanRelayUrl('http://172.16.4.2:3000'), 'http://172.16.4.2:3000');
  assert.equal(sanitizePrivateLanRelayUrl('http://localhost:3000'), 'http://localhost:3000');
  assert.equal(sanitizePrivateLanRelayUrl('https://evil.example.com'), null);
  assert.equal(sanitizePrivateLanRelayUrl('http://user:pass@192.168.1.50:3000'), null);
  assert.equal(sanitizePrivateLanRelayUrl('javascript:alert(1)'), null);
});

test('GPS-only offline start records immediately and reconciles pre-gun warm-up fixes when gun start arrives', () => {
  const gunMs = Date.parse('2026-12-13T06:00:00.000Z');
  const route = processCanonicalGeometry({
    version: 1,
    sourceKind: 'gpx',
    segments: [
      {
        id: 'trail-seg',
        sourceKind: 'gpx',
        points: Array.from({ length: 12 }, (_, i) => ({
          lat: 16.41,
          lon: 120.59 + i * 0.0004,
          ele: 1450 + i * 2,
        })),
      },
    ],
  });

  // Runner arms and starts in GPS-only offline mode 20 seconds before official gun fires
  let session: ActiveRunSession = {
    ...createActiveRunSession({
      sessionId: 'offline_gps_only_1',
      uid: 'runner_ph_1',
      mode: 'course',
      startedAtMs: gunMs - 20_000,
      courseRef: {
        raceId: 'trail_cordillera_2026',
        distanceId: '21k',
        publicationId: 'pub_21k_v1',
        raceName: 'Cordillera Ridge 21K',
        distanceLabel: '21K',
        advertisedKm: 21,
      },
    }),
    raceArmed: true,
    awaitingGun: false,
    provisionalOfflineStart: true,
    shareLiveRace: true,
  };

  for (let i = 0; i < 6; i += 1) {
    const ts = gunMs - 20_000 + i * 10_000;
    session = ingestRunFix(
      session,
      { lat: 16.41, lon: 120.59 + i * 0.0004, accuracyM: 6, speedMps: 3, timestampMs: ts },
      { route, routeSnapEnabled: true },
    );
    const cur = session.gpsFilter.current!;
    session = appendLiveTrackingSample(session, {
      lat: cur.rawLat,
      lon: cur.rawLon,
      accuracyM: cur.accuracyM,
      fixAtMs: cur.updatedAtMs,
      onCourse: session.wasOnCourse,
      chainageM: session.lastSnappedChainageM,
    });
  }

  // Recorded all 6 fixes locally without blocking on cloud gun push
  assert.equal(session.liveTrackingSamples?.length, 6);

  // Reconnect reveals official wave gun start at gunMs -> trims pre-gun warm-up samples
  const reconciled = reconcileOfflineSessionWithGunStart(session, gunMs);
  assert.equal(reconciled.provisionalOfflineStart, false);
  assert.equal(reconciled.officialGunStartAtMs, gunMs);
  assert.equal(reconciled.startedAtMs, gunMs);
  assert.ok((reconciled.liveTrackingSamples?.length ?? 0) === 4);
  assert.ok(reconciled.liveTrackingSamples!.every((s) => s.fixAtMs >= gunMs));
});

test('multi-hour mountain outage preserves RDP detour peaks, gap breaks, and builds delayed DTN backfill batch', () => {
  const startMs = Date.parse('2026-12-13T06:00:00.000Z');
  let session: ActiveRunSession = {
    ...createActiveRunSession({
      sessionId: 'ultra_outage_1',
      uid: 'runner_ph_1',
      mode: 'course',
      startedAtMs: startMs,
      courseRef: {
        raceId: 'trail_cordillera_2026',
        distanceId: '21k',
        publicationId: 'pub_21k_v1',
        raceName: 'Cordillera Ridge 21K',
        distanceLabel: '21K',
        advertisedKm: 21,
      },
    }),
    raceArmed: true,
    awaitingGun: false,
    officialGunStartAtMs: startMs,
    shareLiveRace: true,
  };

  // Simulate 90 minutes offline (1,080 fixes every 5s) with an off-course detour at i=300 and a 120s canyon dropout at i=600
  let clockMs = startMs;
  for (let i = 0; i < 1080; i += 1) {
    clockMs += i === 600 ? 120_000 : 5_000;
    const detourLat = i >= 295 && i <= 305 ? 0.003 * (1 - Math.abs(i - 300) / 6) : 0;
    session = appendLiveTrackingSample(session, {
      lat: 16.41 + detourLat,
      lon: 120.59 + i * 0.00005,
      accuracyM: 8,
      fixAtMs: clockMs,
      onCourse: detourLat === 0,
      chainageM: i * 5,
    });
  }

  assert.ok(
    (session.liveTrackingSamples?.length ?? 0) <= MAX_LIVE_TRACK_SAMPLES,
    'Offline live buffer must stay bounded',
  );
  assert.ok(
    (session.liveTrackingSamples?.length ?? 0) > 500,
    'Offline buffer must hold multi-hour trail data beyond 41 minutes',
  );

  // Runner walks into a covered aid tent with Wi-Fi 10 minutes AFTER last outdoor GPS fix
  const reconnectNowMs = clockMs + 10 * 60_000;
  const batch = buildLivePositionBatch(session, 0, reconnectNowMs);
  assert.ok(batch, 'Delayed DTN backfill must still build a valid batch after >30s without a fresh GPS fix');
  assert.equal(batch.backfill, true);
  const history = batch.history as Array<{ lat: number; lon: number; fixAt: string }>;
  assert.ok(history.length <= 120 && history.length >= 10);

  // RDP compression must preserve the off-course detour apex (~16.413)
  const maxLat = Math.max(...history.map((p) => p.lat));
  assert.ok(maxLat >= 16.4125, `Expected RDP history to preserve detour peak, got maxLat=${maxLat}`);

  // Trail segmentation must keep the 120s canyon dropout broken into separate segments
  const segments = presenceTrailSegments(history);
  assert.ok(segments.length >= 2, 'Expected canyon GPS dropout to split polyline segments');

  // Delayed backfill fix must be classified strictly as last-known, never live
  assert.equal(
    classifyLivePosition({ fixAt: String(batch.fixAt), updatedAt: new Date(reconnectNowMs).toISOString() }, reconnectNowMs),
    'last-known',
  );
});

test('hybrid live position transport fails over to local LAN relay offline and preserves cloud watermark for later sync', async () => {
  const startMs = Date.parse('2026-12-13T06:00:00.000Z');
  let session: ActiveRunSession = {
    ...createActiveRunSession({
      sessionId: 'hybrid_tx_1',
      uid: 'runner_ph_1',
      mode: 'course',
      startedAtMs: startMs,
      courseRef: {
        raceId: 'trail_cordillera_2026',
        distanceId: '21k',
        publicationId: 'pub_21k_v1',
        raceName: 'Cordillera Ridge 21K',
        distanceLabel: '21K',
        advertisedKm: 21,
      },
    }),
    raceArmed: true,
    awaitingGun: false,
    officialGunStartAtMs: startMs,
    shareLiveRace: true,
  };
  session = appendLiveTrackingSample(session, {
    lat: 16.41,
    lon: 120.59,
    accuracyM: 6,
    fixAtMs: startMs + 5_000,
    onCourse: true,
    chainageM: 20,
  });

  const state = createHybridTransportState(session.sessionId);
  const lanDelivered: Array<Record<string, unknown>> = [];
  const cloudDelivered: Array<Record<string, unknown>> = [];

  // 1. Internet down, local venue Wi-Fi LAN relay reachable
  const lanResult = await dispatchLivePositionHybrid({
    session,
    state,
    nowMs: startMs + 6_000,
    online: false,
    sendCloud: async () => {
      throw new Error('No internet');
    },
    sendLan: async (payload) => {
      lanDelivered.push(payload);
      return { recorded: true, acceptedFixAt: String(payload.fixAt) };
    },
  });

  assert.equal(lanResult.mode, 'lan-relay');
  assert.equal(lanDelivered.length, 1);
  assert.equal(state.lanAcknowledgedAtMs, startMs + 5_000);
  assert.equal(state.cloudAcknowledgedAtMs, 0, 'Cloud watermark must stay unacknowledged until cloud syncs');

  // 2. Runner records another sample, then cellular/internet returns
  session = appendLiveTrackingSample(session, {
    lat: 16.4102,
    lon: 120.5903,
    accuracyM: 5,
    fixAtMs: startMs + 15_000,
    onCourse: true,
    chainageM: 55,
  });

  const cloudResult = await dispatchLivePositionHybrid({
    session,
    state,
    nowMs: startMs + 16_000,
    online: true,
    sendCloud: async (payload) => {
      cloudDelivered.push(payload);
      return { recorded: true, acceptedFixAt: String(payload.fixAt) };
    },
    sendLan: async (payload) => {
      lanDelivered.push(payload);
      return { recorded: true, acceptedFixAt: String(payload.fixAt) };
    },
  });

  assert.equal(cloudResult.mode, 'cloud');
  assert.equal(cloudDelivered.length, 1);
  assert.equal((cloudDelivered[0].history as unknown[]).length, 2, 'Cloud backfill includes sample previously sent only to LAN');
  assert.equal(state.cloudAcknowledgedAtMs, startMs + 15_000);
});

test('multi-modal tracking fusion blends Cloud + LAN GPS with independent UHF RFID checkpoint verification', () => {
  const nowMs = Date.parse('2026-12-13T07:00:00.000Z');
  const iso = (deltaMs: number) => new Date(nowMs + deltaMs).toISOString();

  const checkpoints: Checkpoint[] = [
    { id: 'start', label: 'Start', order: 0, type: 'start', mandatory: true },
    { id: 'cp_aid', label: 'Ridge Aid', order: 1, type: 'intermediate', mandatory: true },
    { id: 'finish', label: 'Finish', order: 2, type: 'finish', mandatory: true },
  ];
  const markers: RouteMarker[] = [
    { id: 'm_start', kind: 'start', name: 'Start', description: '', latitude: 16.41, longitude: 120.59, chainageM: 0, segmentIndex: 0, pointIndex: 0, passNumber: 1, offsetMeters: 0, needsReview: false, offCourseBlocked: false, offCourseConfirmed: false, timingCheckpointId: 'start', services: [], photos: [], visibility: 'public' },
    { id: 'm_aid', kind: 'timing', name: 'Ridge Aid', description: '', latitude: 16.415, longitude: 120.60, chainageM: 5000, segmentIndex: 0, pointIndex: 5, passNumber: 1, offsetMeters: 0, needsReview: false, offCourseBlocked: false, offCourseConfirmed: false, timingCheckpointId: 'cp_aid', services: [], photos: [], visibility: 'public' },
    { id: 'm_fin', kind: 'finish', name: 'Finish', description: '', latitude: 16.42, longitude: 120.61, chainageM: 10000, segmentIndex: 0, pointIndex: 10, passNumber: 1, offsetMeters: 0, needsReview: false, offCourseBlocked: false, offCourseConfirmed: false, timingCheckpointId: 'finish', services: [], photos: [], visibility: 'public' },
  ];
  const canonicalGeometry = {
    version: 1 as const,
    sourceKind: 'gpx' as const,
    segments: [{ id: 's1', sourceKind: 'gpx' as const, points: markers.map((m) => ({ lat: m.latitude, lon: m.longitude })) }],
  };
  const processedCourse = processCanonicalGeometry(canonicalGeometry);
  const course: PublishedRaceRoute = {
    id: 'pub_10k',
    raceId: 'r1',
    raceName: 'Ridge 10K',
    raceDate: '2026-12-13',
    distanceId: '10k',
    distanceLabel: '10K',
    advertisedKm: 10,
    measuredDistanceM: 10000,
    elevationGainM: 300,
    elevationLossM: 300,
    presetId: 'p1',
    versionId: 'v1',
    versionNumber: 1,
    geometryHash: 'h1',
    canonicalGeometry,
    elevationProvenance: processedCourse.elevationProvenance,
    markers,
    chapters: [],
    status: 'published',
    publishedAt: iso(-3600_000),
    publishedBy: 'org',
    reviewedAt: iso(-3600_000),
  };

  // Runner 001: Cloud GPS fix is stale (15 min old — phone is GPS-only in dead zone), but RFID just scanned them at Ridge Aid 10s ago!
  const cloudPresence: LiveRunnerPresence[] = [
    {
      id: 'r1_001',
      raceId: 'r1',
      bibNumber: '001',
      displayName: 'Juan Cruz',
      distance: '10K',
      publicationId: 'pub_10k',
      lat: 16.411,
      lon: 120.592,
      accuracyM: 7,
      source: 'gps-checkpoint',
      fixAt: iso(-15 * 60_000),
      updatedAt: iso(-15 * 60_000),
      shareLive: true,
      onCourse: true,
      passedCheckpointIds: ['start'],
      trail: [{ lat: 16.41, lon: 120.59, fixAt: iso(-30 * 60_000) }, { lat: 16.411, lon: 120.592, fixAt: iso(-15 * 60_000) }],
    },
  ];

  // Runner 002: Only reached the on-site LAN relay (venue has no internet!)
  const lanPresence: LiveRunnerPresence[] = [
    {
      id: 'r1_002',
      raceId: 'r1',
      bibNumber: '002',
      displayName: 'Ana Reyes',
      distance: '10K',
      publicationId: 'pub_10k',
      lat: 16.416,
      lon: 120.602,
      accuracyM: 6,
      source: 'gps-checkpoint',
      transport: 'lan-relay',
      fixAt: iso(-4_000),
      updatedAt: iso(-4_000),
      shareLive: true,
      onCourse: true,
      passedCheckpointIds: ['start', 'cp_aid'],
      trail: [{ lat: 16.416, lon: 120.602, fixAt: iso(-4_000) }],
    },
  ];

  // Independent UHF RFID reads (Start/Finish ONLY: Runner 001 RFID Start + GPS intermediate; Runner 003 RFID Finish!)
  const chipReads: ChipRead[] = [
    { id: 'cr_1_start_rfid', raceId: 'r1', bibNumber: '001', checkpointId: 'start', timestamp: iso(-30 * 60_000), source: 'rfid-bridge', recordedBy: 'system', createdAt: iso(-30 * 60_000) },
    { id: 'cr_1_aid_gps', raceId: 'r1', bibNumber: '001', checkpointId: 'cp_aid', timestamp: iso(-10_000), source: 'gps-checkpoint', recordedBy: 'u1', createdAt: iso(-10_000) },
    { id: 'cr_3_fin_rfid', raceId: 'r1', bibNumber: '003', checkpointId: 'finish', timestamp: iso(-20_000), source: 'rfid-bridge', recordedBy: 'system', createdAt: iso(-20_000) },
  ];

  const runners: RunnerProfile[] = [
    { uid: 'u1', raceId: 'r1', bibNumber: '001', fullName: 'Juan Cruz', distance: '10K', gender: 'male', age: 30, createdAt: iso(-86400_000) },
    { uid: 'u2', raceId: 'r1', bibNumber: '002', fullName: 'Ana Reyes', distance: '10K', gender: 'female', age: 29, createdAt: iso(-86400_000) },
    { uid: 'u3', raceId: 'r1', bibNumber: '003', fullName: 'Carlo Lim', distance: '10K', gender: 'male', age: 35, createdAt: iso(-86400_000) },
  ];

  const organizerFused = fuseLiveParticipantTracking({
    raceId: 'r1',
    cloudPositions: cloudPresence,
    lanPositions: lanPresence,
    chipReads,
    checkpoints,
    courses: [course],
    runners,
    nowMs,
    includeRfidOnlyParticipants: true,
  });

  const p001 = organizerFused.find((p) => p.bibNumber === '001')!;
  assert.ok(p001);
  // Start is RFID-verified while intermediate cp_aid is GPS/GPX-tracked; offline GPS stays last-known
  assert.equal(p001.lat, 16.411);
  assert.equal(p001.lon, 120.592);
  assert.equal(p001.trackingMode, 'last-known');
  assert.ok(p001.rfidVerifiedCheckpointIds.includes('start'));
  assert.ok(p001.gpsOnlyCheckpointIds.includes('cp_aid'));
  assert.equal(p001.trail?.length, 2, 'Earlier GPS trail is preserved');

  const p002 = organizerFused.find((p) => p.bibNumber === '002')!;
  assert.ok(p002);
  assert.equal(p002.trackingMode, 'live');
  assert.equal(p002.transport, 'lan-relay');

  const p003 = organizerFused.find((p) => p.bibNumber === '003')!;
  assert.ok(p003);
  assert.equal(p003.finished, true);
  assert.equal(p003.trackingMode, 'finished');
  assert.equal(p003.verificationSource, 'rfid-verified');

  // Public hub mode MUST NOT expose RFID-only non-consenting runner 003
  const publicFused = fuseLiveParticipantTracking({
    raceId: 'r1',
    cloudPositions: cloudPresence,
    lanPositions: [],
    chipReads,
    checkpoints,
    courses: [course],
    runners,
    nowMs,
    includeRfidOnlyParticipants: false,
  });
  assert.equal(publicFused.some((p) => p.bibNumber === '003'), false);
});
