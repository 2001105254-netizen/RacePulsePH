import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeGeigerIntervalMs,
  createAntennaAudioState,
  getAntennaAudioProfile,
  shouldEmitAntennaTone,
  consumeAuthenticatedTestRfidStream,
  type StreamedTestRfidEvent,
} from '../src/lib/antennaAudio';
import {
  TIMING_WORKSPACES,
  buildBridgeSummaryPayload,
  getSubTabsForWorkspace,
  getWorkspaceForMode,
  resolveRecommendedWorkspace,
} from '../src/lib/timingWorkspaces';

test('getAntennaAudioProfile maps VF-787P antennas 1..8 to chute zones, pitches, and stereo pan', () => {
  const preL = getAntennaAudioProfile(1);
  const preR = getAntennaAudioProfile(2);
  const postL = getAntennaAudioProfile(3);
  const postR = getAntennaAudioProfile(4);
  const mat1 = getAntennaAudioProfile(5);
  const mat4 = getAntennaAudioProfile(8);

  assert.equal(preL.zone, 'pre-left');
  assert.equal(preL.frequencyHz, 440);
  assert.ok(preL.pan < -0.5);

  assert.equal(preR.zone, 'pre-right');
  assert.equal(preR.frequencyHz, 494);
  assert.ok(preR.pan > 0.5);

  assert.equal(postL.zone, 'post-left');
  assert.equal(postL.frequencyHz, 1047);
  assert.ok(postL.pan < -0.5);

  assert.equal(postR.zone, 'post-right');
  assert.equal(postR.frequencyHz, 1175);
  assert.ok(postR.pan > 0.5);

  assert.equal(mat1.zone, 'finish-mat');
  assert.equal(mat1.frequencyHz, 784);
  assert.equal(mat1.secondaryFrequencyHz, 988);
  assert.equal(mat1.pan, 0);

  assert.equal(mat4.zone, 'finish-mat');
  assert.equal(mat4.label, 'Finish Mat 4');
});

test('computeGeigerIntervalMs maps RSSI linearly from -72 dBm (320 ms) to -48 dBm (55 ms)', () => {
  assert.equal(computeGeigerIntervalMs(-85), 320);
  assert.equal(computeGeigerIntervalMs(-72), 320);
  assert.equal(computeGeigerIntervalMs(-48), 55);
  assert.equal(computeGeigerIntervalMs(-30), 55);
  const mid = computeGeigerIntervalMs(-60);
  assert.ok(mid > 170 && mid < 205, `Expected midpoint ~187ms, got ${mid}`);
});

test('shouldEmitAntennaTone respects global mute, per-antenna mute, solo, and Geiger cooldown', () => {
  const state = createAntennaAudioState();
  assert.equal(shouldEmitAntennaTone(state, 5, -55, 1000), true);
  assert.equal(shouldEmitAntennaTone(state, 5, -55, 1020), false);
  assert.equal(shouldEmitAntennaTone(state, 5, -55, 1400), true);

  state.soloAntenna = 1;
  assert.equal(shouldEmitAntennaTone(state, 5, -50, 2000), false);
  assert.equal(shouldEmitAntennaTone(state, 1, -50, 2000), true);

  state.soloAntenna = null;
  state.mutedAntennas.add(2);
  assert.equal(shouldEmitAntennaTone(state, 2, -50, 3000), false);

  state.muted = true;
  assert.equal(shouldEmitAntennaTone(state, 1, -50, 4000), false);
});

test('consumeAuthenticatedTestRfidStream parses test-rfid SSE frames cleanly', async () => {
  const encoder = new TextEncoder();
  const payload: StreamedTestRfidEvent = {
    id: 'test-1',
    epc: 'E280117000000201',
    antenna: 5,
    rssi: -52.4,
    phase: 1.2,
    frequencyKhz: 920750,
    zone: 'FinishMat',
    timestamp: '2026-10-28T05:30:00.000Z',
    receivedAt: '2026-10-28T05:30:00.010Z',
  };
  const sseText = `event: ready\ndata: {"ok":true}\n\nevent: test-rfid\ndata: ${JSON.stringify({ events: [payload] })}\n\n`;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(sseText.slice(0, 45)));
      controller.enqueue(encoder.encode(sseText.slice(45)));
      controller.close();
    },
  });

  const received: StreamedTestRfidEvent[] = [];
  let readyCalled = false;
  const controller = new AbortController();
  const res = await consumeAuthenticatedTestRfidStream({
    url: '/api/rfid-test-events/stream',
    fetcher: async () => new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } }),
    signal: controller.signal,
    onReady: () => { readyCalled = true; },
    onEvents: (events) => { received.push(...events); },
  });

  assert.equal(res.ok, true);
  assert.equal(readyCalled, true);
  assert.equal(received.length, 1);
  assert.equal(received[0].epc, 'E280117000000201');
  assert.equal(received[0].antenna, 5);
  assert.equal(received[0].rssi, -52.4);
});

test('timingWorkspaces organizes modes into 4 lifecycle workspaces and builds station summary payloads', () => {
  assert.deepEqual(
    TIMING_WORKSPACES.map((w) => w.id),
    ['pre-race', 'start-line', 'live-timing', 'results'],
  );
  assert.equal(getWorkspaceForMode('roster'), 'pre-race');
  assert.equal(getWorkspaceForMode('assign'), 'pre-race');
  assert.equal(getWorkspaceForMode('mobile-checkin'), 'pre-race');
  assert.equal(getWorkspaceForMode('payments'), 'pre-race');
  assert.equal(getWorkspaceForMode('zone-test'), 'pre-race');
  assert.equal(getWorkspaceForMode('rollcall'), 'start-line');
  assert.equal(getWorkspaceForMode('record'), 'live-timing');
  assert.equal(getWorkspaceForMode('rankings'), 'results');

  const preRaceWithPayments = getSubTabsForWorkspace('pre-race', { canPayments: true });
  const preRaceNoPayments = getSubTabsForWorkspace('pre-race', { canPayments: false });
  assert.ok(preRaceWithPayments.some((t) => t.key === 'payments'));
  assert.ok(!preRaceNoPayments.some((t) => t.key === 'payments'));
  assert.ok(preRaceNoPayments.some((t) => t.key === 'zone-test'));

  assert.equal(resolveRecommendedWorkspace({ completedAt: '2026-10-28T09:00:00Z' }, 50), 'results');
  assert.equal(resolveRecommendedWorkspace({ gunStartTime: '2026-10-28T06:00:00Z' }, 0), 'live-timing');
  assert.equal(resolveRecommendedWorkspace({}, 0), 'pre-race');

  const summary = buildBridgeSummaryPayload({
    race: {
      id: 'race_cebu_2026',
      name: 'Cebu Coastal Marathon',
      completedAt: undefined,
      gunStartTime: '2026-10-28T06:00:00.000Z',
      waveStartTimes: { '21K': '2026-10-28T05:30:00.000Z', '10K': '2026-10-28T06:00:00.000Z' },
    },
    activeCheckpoint: 'Finish Line',
    operatorLabel: 'Timer Desk 1',
    counts: { registered: 420, checkedIn: 398, started: 390, finished: 125 },
  });
  assert.equal(summary.raceId, 'race_cebu_2026');
  assert.equal(summary.raceName, 'Cebu Coastal Marathon');
  assert.equal(summary.status, 'live');
  assert.equal(summary.activeCheckpoint, 'Finish Line');
  assert.equal(summary.waveClocks.length, 2);
  assert.equal(summary.counts.finished, 125);
});
