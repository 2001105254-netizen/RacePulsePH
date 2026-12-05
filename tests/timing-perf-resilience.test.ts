import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startLanJsonPoller } from '../src/lib/lanBridge';
import { computeResults } from '../src/lib/timing';
import type { Checkpoint, ChipRead, RunnerProfile } from '../src/types';

test('startLanJsonPoller sends If-None-Match ETag and treats 304 Not Modified as connected without re-emitting data', async () => {
  const originalWindow = (globalThis as { window?: unknown }).window;
  (globalThis as { window?: unknown }).window = Object.assign(globalThis, {
    location: { protocol: 'http:', hostname: '127.0.0.1' },
  });

  let pollCall = 0;
  let dataCount = 0;
  let notModifiedCount = 0;
  let disconnectedCount = 0;
  let seenIfNoneMatch: string | null = null;

  const stop = startLanJsonPoller({
    endpoint: '/api/chip-reads?raceId=r1',
    activeIntervalMs: 20,
    fetcher: async (_url, init) => {
      pollCall += 1;
      const headers = new Headers(init?.headers);
      if (pollCall === 1) {
        return new Response(JSON.stringify({ chipReads: [{ id: 'c1' }] }), {
          status: 200,
          headers: {
            'Content-Type': 'application/json',
            ETag: 'W/"cr-1-r1"',
          },
        });
      }
      seenIfNoneMatch = headers.get('If-None-Match');
      return new Response(null, { status: 304 });
    },
    onData: () => {
      dataCount += 1;
    },
    onNotModified: () => {
      notModifiedCount += 1;
    },
    onDisconnected: () => {
      disconnectedCount += 1;
    },
  });

  try {
    await new Promise((resolve) => setTimeout(resolve, 90));
    assert.ok(pollCall >= 2, `Expected at least 2 polls, got ${pollCall}`);
    assert.equal(dataCount, 1, 'onData should fire only on 200 payload changes, not 304');
    assert.ok(notModifiedCount >= 1, 'onNotModified should fire on 304 Not Modified');
    assert.equal(seenIfNoneMatch, 'W/"cr-1-r1"');
    assert.equal(disconnectedCount, 0);
  } finally {
    stop();
    if (originalWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = originalWindow;
    }
  }
});

test('computeResults handles burst reads and dequeue/restore/dq controls accurately', () => {
  const checkpoints: Checkpoint[] = [
    { id: 'cp_start', label: 'Start', order: 0, type: 'start' },
    { id: 'cp_finish', label: 'Finish', order: 1, type: 'finish' },
  ];
  const runners: RunnerProfile[] = Array.from({ length: 100 }, (_, i) => ({
    uid: `u_${i}`,
    raceId: 'r1',
    bibNumber: `5-${String(i + 1).padStart(3, '0')}`,
    fullName: `Runner ${i + 1}`,
    distance: '5KM',
    gender: i % 2 === 0 ? 'male' : 'female',
    age: 28,
    chipId: `EPC${String(i + 1).padStart(4, '0')}`,
    createdAt: '2026-10-28T00:00:00.000Z',
  }));

  const chipReads: ChipRead[] = [];
  for (let i = 0; i < 100; i += 1) {
    const bib = `5-${String(i + 1).padStart(3, '0')}`;
    chipReads.push({
      id: `s_${i}`,
      raceId: 'r1',
      bibNumber: bib,
      checkpointId: 'cp_start',
      timestamp: '2026-10-28T06:00:01.000Z',
      source: 'rfid-bridge',
      recordedBy: 'op1',
      createdAt: '2026-10-28T06:00:01.000Z',
    });
    chipReads.push({
      id: `f_${i}`,
      raceId: 'r1',
      bibNumber: bib,
      checkpointId: 'cp_finish',
      timestamp: new Date(Date.parse('2026-10-28T06:20:00.000Z') + i * 1000).toISOString(),
      source: 'rfid-bridge',
      recordedBy: 'op1',
      createdAt: '2026-10-28T06:20:00.000Z',
    });
  }

  // Dequeue bib 5-001's finish at 06:25:00 -> removes earlier finish at 06:20:00
  chipReads.push({
    id: 'dq_1',
    raceId: 'r1',
    bibNumber: '5-001',
    checkpointId: '__dequeue__',
    timestamp: '2026-10-28T06:25:00.000Z',
    source: 'manual',
    recordedBy: 'op1',
    createdAt: '2026-10-28T06:25:00.000Z',
  });
  // DQ bib 5-002
  chipReads.push({
    id: 'rule_dq_2',
    raceId: 'r1',
    bibNumber: '5-002',
    chipId: 'Course cut',
    checkpointId: '__dq__',
    timestamp: '2026-10-28T06:26:00.000Z',
    source: 'manual',
    recordedBy: 'op1',
    createdAt: '2026-10-28T06:26:00.000Z',
  });

  const results = computeResults(checkpoints, chipReads, runners, []);
  const r1 = results.find((r) => r.bibNumber === '5-001');
  const r2 = results.find((r) => r.bibNumber === '5-002');
  const r3 = results.find((r) => r.bibNumber === '5-003');
  assert.equal(r1?.finishTime, undefined);
  assert.equal(r2?.disqualified, true);
  assert.equal(r2?.dqReason, 'Course cut');
  assert.equal(r3?.rank, 1);
});
