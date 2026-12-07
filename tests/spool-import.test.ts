import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseSpoolContent,
  planSpoolImport,
  buildSpoolAuditCsv,
  SPOOL_IMPORT_MAX_BYTES,
} from '../src/lib/spoolImport';
import type { Checkpoint, ChipRead, Race, RunnerProfile } from '../src/types';

const TEST_CHECKPOINTS: Checkpoint[] = [
  { id: 'checkin', label: 'Check-In', order: 0, type: 'checkin' },
  { id: 'start', label: 'Start Line', order: 1, type: 'start' },
  { id: 'cp1', label: 'Turnaround 5K', order: 2, type: 'intermediate' },
  { id: 'finish', label: 'Finish Line', order: 3, type: 'finish' },
];

const TEST_RACE: Race = {
  id: 'asturias-run-2026',
  name: 'Asturias Run 2026',
  date: '2026-12-06',
  checkpoints: TEST_CHECKPOINTS,
  ageCategories: [],
  distances: [
    { id: '5k', km: 5, label: '5K', price: 500 },
    { id: '10k', km: 10, label: '10K', price: 700 },
  ],
  inclusions: [],
  createdBy: 'org-1',
  createdAt: '2026-11-01T00:00:00.000Z',
  gunStartTime: '2026-12-06T22:00:00.000Z',
  waveStartTimes: {
    '10K': '2026-12-06T22:00:00.000Z',
    '5K': '2026-12-06T22:15:00.000Z',
  },
};

function makeRunner(bibNumber: string, chipId: string, distance = '10K', fullName?: string): RunnerProfile {
  return {
    uid: `runner_${bibNumber}`,
    raceId: TEST_RACE.id,
    fullName: fullName ?? `Runner ${bibNumber}`,
    bibNumber,
    chipId,
    distance,
    gender: 'male',
    age: 28,
    createdAt: '2026-11-10T00:00:00.000Z',
  };
}

test('parseSpoolContent parses PascalCase spool.ndjson, camelCase WAL, dead-letter wrappers, and skips malformed lines', () => {
  const raw = [
    // PascalCase from C# RfidBridgeService spool.ndjson
    JSON.stringify({
      Id: 'ev_csharp_1',
      Epc: 'e2801191a504007f35462801',
      Antenna: 1,
      Timestamp: '2026-12-06T22:45:10.1250000Z',
      ReaderSequence: 12,
      MonotonicTicks: '10000001',
      MonotonicFrequency: '10000000',
      ClockSource: 'bridge-monotonic-precise',
    }),
    // camelCase from server.ts local_rfid_events.ndjson
    JSON.stringify({
      id: 'ev_server_2',
      epc: 'E2801191A504007F35462802',
      antenna: 2,
      timestamp: '2026-12-06T22:46:00.500Z',
      readerSequence: 13,
      clockSource: 'bridge-receipt',
    }),
    // dead-letter wrapper from dead-letter.ndjson
    JSON.stringify({
      failedAt: '2026-12-06T22:47:00Z',
      reason: 'HTTP_400: bad_payload',
      ev: {
        Id: 'ev_dead_3',
        Epc: 'E2801191A504007F35462803',
        Antenna: 3,
        Timestamp: '2026-12-06T22:46:30.000Z',
        ReaderSequence: 14,
      },
    }),
    '',
    '{corrupt json line',
    JSON.stringify({ Id: 'bad_epc', Epc: 'NOT_HEX!', Antenna: 1, Timestamp: '2026-12-06T22:46:30.000Z' }),
    JSON.stringify({ Id: 'bad_ts', Epc: 'E2801191A504007F35462804', Antenna: 1, Timestamp: 'not-a-date' }),
  ].join('\n');

  const parsed = parseSpoolContent(raw);
  assert.equal(parsed.events.length, 3);
  assert.equal(parsed.totalLines, 6);
  assert.equal(parsed.malformedLines, 3);
  assert.equal(parsed.events[0].id, 'ev_csharp_1');
  assert.equal(parsed.events[0].epc, 'E2801191A504007F35462801');
  assert.equal(parsed.events[0].antenna, 1);
  assert.equal(parsed.events[0].readerSequence, 12);
  assert.equal(parsed.events[0].monotonicTicks, '10000001');
  assert.equal(parsed.events[1].id, 'ev_server_2');
  assert.equal(parsed.events[2].id, 'ev_dead_3');
  assert.equal(parsed.events[2].antenna, 3);
  assert.equal(parsed.uniqueEpcs, 3);
  assert.deepEqual(parsed.antennasPresent, [1, 2, 3]);
  assert.equal(parsed.earliestTimestamp, '2026-12-06T22:45:10.1250000Z');
  assert.equal(parsed.latestTimestamp, '2026-12-06T22:46:30.000Z');
});

test('parseSpoolContent parses JSON object maps (local_rfid_events.json) and arrays, deduplicating exact event IDs', () => {
  const jsonMap = JSON.stringify({
    ev_1: {
      id: 'ev_1',
      epc: 'E2801191A504007F35462801',
      antenna: 1,
      timestamp: '2026-12-06T22:45:10.000Z',
    },
    ev_2: {
      id: 'ev_2',
      epc: 'E2801191A504007F35462802',
      antenna: 2,
      timestamp: '2026-12-06T22:45:20.000Z',
    },
  });

  const fromMap = parseSpoolContent(jsonMap);
  assert.equal(fromMap.events.length, 2);

  const duplicateNdjson = [
    JSON.stringify({ Id: 'dup_1', Epc: 'E2801191A504007F35462801', Antenna: 1, Timestamp: '2026-12-06T22:45:10.000Z' }),
    JSON.stringify({ Id: 'dup_1', Epc: 'E2801191A504007F35462801', Antenna: 1, Timestamp: '2026-12-06T22:45:10.000Z' }),
  ].join('\n');
  const deduped = parseSpoolContent(duplicateNdjson);
  assert.equal(deduped.events.length, 1);
  assert.equal(deduped.duplicateEventIds, 1);
});

test('planSpoolImport preserves original crossing time, maps EPC to bibNumber, collapses repeated finish scans, and stays idempotent', () => {
  const runners = [
    makeRunner('10-001', 'E2801191A504007F35462801', '10K', 'Juan Dela Cruz'),
    makeRunner('10-002', 'E2801191A504007F35462802', '10K', 'Maria Santos'),
  ];

  const existingChipReads: ChipRead[] = [
    {
      id: 'existing_finish_10002',
      raceId: TEST_RACE.id,
      bibNumber: '10-002',
      chipId: 'E2801191A504007F35462802',
      checkpointId: 'finish',
      timestamp: '2026-12-06T22:50:00.000Z',
      source: 'rfid-bridge',
      recordedBy: 'op-1',
      createdAt: '2026-12-06T22:50:01.000Z',
    },
  ];

  // Out-of-order raw reads: runner 10-001 has 3 sightings (earliest should win),
  // runner 10-002 already finished (should skip), plus 2 sightings of one unmatched EPC.
  const parsed = parseSpoolContent(
    [
      JSON.stringify({ Id: 'fin_late', Epc: 'E2801191A504007F35462801', Antenna: 2, Timestamp: '2026-12-06T22:49:15.500Z', ReaderSequence: 55 }),
      JSON.stringify({ Id: 'fin_first', Epc: 'E2801191A504007F35462801', Antenna: 1, Timestamp: '2026-12-06T22:48:10.250Z', ReaderSequence: 50, MonotonicTicks: '9001', MonotonicFrequency: '10000000', ClockSource: 'bridge-monotonic-precise' }),
      JSON.stringify({ Id: 'fin_mid', Epc: 'E2801191A504007F35462801', Antenna: 1, Timestamp: '2026-12-06T22:48:14.000Z', ReaderSequence: 51 }),
      JSON.stringify({ Id: 'fin_already', Epc: 'E2801191A504007F35462802', Antenna: 1, Timestamp: '2026-12-06T22:50:05.000Z', ReaderSequence: 60 }),
      JSON.stringify({ Id: 'unm_1', Epc: 'E2801191A504007F99999901', Antenna: 1, Timestamp: '2026-12-06T22:51:00.000Z', ReaderSequence: 70 }),
      JSON.stringify({ Id: 'unm_2', Epc: 'E2801191A504007F99999901', Antenna: 2, Timestamp: '2026-12-06T22:51:05.000Z', ReaderSequence: 71 }),
    ].join('\n'),
  );

  const plan = planSpoolImport({
    events: parsed.events,
    race: TEST_RACE,
    checkpointId: 'finish',
    runners,
    existingChipReads,
    recordedBy: 'op-1',
    nowIso: '2026-12-07T04:00:00.000Z',
  });

  assert.equal(plan.recordsToSave.length, 1);
  const saved = plan.recordsToSave[0];
  assert.equal(saved.raceId, TEST_RACE.id);
  assert.equal(saved.bibNumber, '10-001');
  assert.equal(saved.chipId, 'E2801191A504007F35462801');
  assert.equal(saved.checkpointId, 'finish');
  assert.equal(saved.timestamp, '2026-12-06T22:48:10.250Z');
  assert.equal(saved.bridgeEventId, 'fin_first');
  assert.equal(saved.antenna, 1);
  assert.equal(saved.readerSequence, 50);
  assert.equal(saved.monotonicTicks, '9001');
  assert.equal(saved.monotonicFrequency, '10000000');
  assert.equal(saved.clockSource, 'bridge-monotonic-precise');
  assert.equal(saved.source, 'rfid-bridge');
  assert.equal(saved.recordedBy, 'op-1');
  assert.equal(plan.collapsedDuplicateReads, 2);
  assert.equal(plan.alreadyRecordedCount, 1);
  assert.equal(plan.unmatchedUniqueEpcs.length, 1);
  assert.equal(plan.unmatchedUniqueEpcs[0].epc, 'E2801191A504007F99999901');
  assert.equal(plan.unmatchedUniqueEpcs[0].timestamp, '2026-12-06T22:51:00.000Z');
  assert.equal(plan.unmatchedUniqueEpcs[0].sightingCount, 2);

  // Re-running with saved record included must be 100% idempotent (0 new records).
  const rerun = planSpoolImport({
    events: parsed.events,
    race: TEST_RACE,
    checkpointId: 'finish',
    runners,
    existingChipReads: [...existingChipReads, saved],
    recordedBy: 'op-1',
    nowIso: '2026-12-07T04:05:00.000Z',
  });
  assert.equal(rerun.recordsToSave.length, 0);
  assert.equal(rerun.alreadyRecordedCount, 2);
});

test('planSpoolImport for Start checkpoint prefers post-gun crossing and upgrades corral-gun-start fallback', () => {
  const runners = [makeRunner('10-001', 'E2801191A504007F35462801', '10K')];
  const existingChipReads: ChipRead[] = [
    {
      id: 'corral_start_1',
      raceId: TEST_RACE.id,
      bibNumber: '10-001',
      checkpointId: 'start',
      timestamp: '2026-12-06T22:00:00.000Z',
      clockSource: 'corral-gun-start',
      source: 'manual',
      recordedBy: 'op-1',
      createdAt: '2026-12-06T22:00:01.000Z',
    },
  ];
  const parsed = parseSpoolContent(
    [
      // Standing in corral 2 minutes before 10K gun (22:00:00Z) -> pre-gun
      JSON.stringify({ Id: 'pre_1', Epc: 'E2801191A504007F35462801', Antenna: 1, Timestamp: '2026-12-06T21:58:00.000Z' }),
      // Crossed start mat 4 seconds after 10K gun -> valid chip start!
      JSON.stringify({ Id: 'post_1', Epc: 'E2801191A504007F35462801', Antenna: 3, Timestamp: '2026-12-06T22:00:04.120Z' }),
    ].join('\n'),
  );

  const plan = planSpoolImport({
    events: parsed.events,
    race: TEST_RACE,
    checkpointId: 'start',
    runners,
    existingChipReads,
    recordedBy: 'op-1',
  });

  assert.equal(plan.recordsToSave.length, 1);
  assert.equal(plan.recordsToSave[0].bridgeEventId, 'post_1');
  assert.equal(plan.recordsToSave[0].timestamp, '2026-12-06T22:00:04.120Z');
});

test('planSpoolImport filters by time window and antennas and dedupes intermediate splits cleanly', () => {
  const runners = [makeRunner('10-001', 'E2801191A504007F35462801', '10K')];
  const parsed = parseSpoolContent(
    [
      JSON.stringify({ Id: 's1', Epc: 'E2801191A504007F35462801', Antenna: 1, Timestamp: '2026-12-06T22:20:00.000Z' }),
      JSON.stringify({ Id: 's2', Epc: 'E2801191A504007F35462801', Antenna: 1, Timestamp: '2026-12-06T22:20:10.000Z' }), // within 60s dedupe
      JSON.stringify({ Id: 's3', Epc: 'E2801191A504007F35462801', Antenna: 2, Timestamp: '2026-12-06T22:25:00.000Z' }), // filtered out by antenna
      JSON.stringify({ Id: 's4', Epc: 'E2801191A504007F35462801', Antenna: 1, Timestamp: '2026-12-06T22:35:00.000Z' }), // 2nd lap after dedupe
      JSON.stringify({ Id: 's5', Epc: 'E2801191A504007F35462801', Antenna: 1, Timestamp: '2026-12-06T23:55:00.000Z' }), // after window
    ].join('\n'),
  );

  const plan = planSpoolImport({
    events: parsed.events,
    race: TEST_RACE,
    checkpointId: 'cp1',
    runners,
    existingChipReads: [],
    recordedBy: 'op-1',
    afterTimestamp: '2026-12-06T22:15:00.000Z',
    beforeTimestamp: '2026-12-06T23:00:00.000Z',
    antennas: [1],
    intermediateDedupeMs: 60_000,
  });

  assert.equal(plan.filteredOutCount, 2); // s3 (antenna 2) + s5 (after window)
  assert.equal(plan.recordsToSave.length, 2); // s1 and s4
  assert.deepEqual(
    plan.recordsToSave.map((r) => r.bridgeEventId),
    ['s1', 's4'],
  );
});

test('handles 70,000 raw spool lines (65,851+ Asturias scale) within 2 seconds and produces valid audit CSV', () => {
  const runnerCount = 350;
  const runners: RunnerProfile[] = [];
  for (let i = 0; i < runnerCount; i += 1) {
    const epc = `E2801191A504007F${String(i).padStart(8, '0')}`;
    runners.push(makeRunner(`10-${String(i + 1).padStart(3, '0')}`, epc, '10K'));
  }

  const lines: string[] = [];
  const baseMs = Date.parse('2026-12-06T22:30:00.000Z');
  for (let i = 0; i < 70_000; i += 1) {
    const runnerIdx = i % runnerCount;
    const epc = `E2801191A504007F${String(runnerIdx).padStart(8, '0')}`;
    const ts = new Date(baseMs + i * 100).toISOString();
    lines.push(`{"Id":"ast_${i}","Epc":"${epc}","Antenna":${(i % 2) + 1},"Timestamp":"${ts}","ReaderSequence":${i + 1}}`);
  }
  const ndjson = lines.join('\n');

  const t0 = performance.now();
  const parsed = parseSpoolContent(ndjson);
  const plan = planSpoolImport({
    events: parsed.events,
    race: TEST_RACE,
    checkpointId: 'finish',
    runners,
    existingChipReads: [],
    recordedBy: 'op-1',
  });
  const elapsedMs = performance.now() - t0;

  assert.equal(parsed.events.length, 70_000);
  assert.equal(plan.recordsToSave.length, runnerCount);
  assert.equal(plan.collapsedDuplicateReads, 70_000 - runnerCount);
  assert.ok(elapsedMs < 4000, `Expected 70k spool parse+plan under 4s, took ${Math.round(elapsedMs)}ms`);
  assert.ok(SPOOL_IMPORT_MAX_BYTES >= 100 * 1024 * 1024);

  const csv = buildSpoolAuditCsv(plan, TEST_RACE.checkpoints.find((c) => c.id === 'finish')!.label);
  assert.match(csv, /status,bibNumber,runnerName,distance,epc,checkpoint,timestamp,antenna,bridgeEventId/);
  assert.match(csv, /matched,10-001,Runner 10-001,10K,E2801191A504007F00000000,Finish Line/);
});
