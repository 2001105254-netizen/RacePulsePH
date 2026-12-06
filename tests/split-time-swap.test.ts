import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyChipReadSwapToList,
  buildSwappedChipReads,
  findSwapCandidatesForRead,
  resolveFinishReadForResult,
} from '../src/lib/splitTimeSwap.ts';
import { computeResults } from '../src/lib/timing.ts';
import type { ChipRead, Checkpoint, RunnerProfile } from '../src/types.ts';

const checkpoints: Checkpoint[] = [
  { id: 'cp_start', label: 'Start', order: 0, type: 'start' },
  { id: 'cp_finish', label: 'Finish', order: 1, type: 'finish' },
];

const runners: RunnerProfile[] = [
  {
    uid: 'u1',
    raceId: 'race_swap_1',
    fullName: 'Runner One',
    bibNumber: '10-001',
    chipId: 'EPC-AAA',
    distance: '10K',
    entryCategory: 'solo',
    gender: 'male',
    age: 28,
    createdAt: '2026-11-01T00:00:00.000Z',
  },
  {
    uid: 'u2',
    raceId: 'race_swap_1',
    fullName: 'Runner Two',
    bibNumber: '10-002',
    chipId: 'EPC-BBB',
    distance: '10K',
    entryCategory: 'solo',
    gender: 'male',
    age: 29,
    createdAt: '2026-11-01T00:00:00.000Z',
  },
];

function makeBaseReads(): ChipRead[] {
  return [
    {
      id: 'st_1',
      raceId: 'race_swap_1',
      bibNumber: '10-001',
      chipId: 'EPC-AAA',
      checkpointId: 'cp_start',
      timestamp: '2026-12-06T05:00:00.0000000Z',
      source: 'rfid-bridge',
      recordedBy: 'system',
      createdAt: '2026-12-06T05:00:00.100Z',
    },
    {
      id: 'st_2',
      raceId: 'race_swap_1',
      bibNumber: '10-002',
      chipId: 'EPC-BBB',
      checkpointId: 'cp_start',
      timestamp: '2026-12-06T05:00:00.0000000Z',
      source: 'rfid-bridge',
      recordedBy: 'system',
      createdAt: '2026-12-06T05:00:00.200Z',
    },
    {
      id: 'fn_1',
      raceId: 'race_swap_1',
      bibNumber: '10-001',
      chipId: 'EPC-AAA',
      checkpointId: 'cp_finish',
      timestamp: '2026-12-06T05:40:10.1234500Z',
      source: 'rfid-bridge',
      antenna: 1,
      readerSequence: 41,
      monotonicTicks: '100041',
      monotonicFrequency: '1000000',
      clockSource: 'bridge-receipt',
      bridgeEventId: 'evt-1',
      recordedBy: 'system',
      createdAt: '2026-12-06T05:40:10.200Z',
    },
    {
      id: 'fn_2',
      raceId: 'race_swap_1',
      bibNumber: '10-002',
      chipId: 'EPC-BBB',
      checkpointId: 'cp_finish',
      timestamp: '2026-12-06T05:42:55.9876500Z',
      source: 'manual',
      recordedBy: 'operator-1',
      createdAt: '2026-12-06T05:42:56.000Z',
    },
  ];
}

test('buildSwappedChipReads swaps timestamps and telemetry while preserving bib and chipId', () => {
  const reads = makeBaseReads();
  const readA = reads[2]; // 10-001 @ 05:40:10
  const readB = reads[3]; // 10-002 @ 05:42:55

  const swap = buildSwappedChipReads({
    readA,
    readB,
    recordedBy: 'admin_1',
    nowIso: '2026-12-06T05:45:00.000Z',
    swapNonce: 'n1',
  });

  assert.deepEqual(swap.deleteIds, ['fn_1', 'fn_2']);
  assert.ok(swap.nextReadA.id.length <= 64);
  assert.ok(swap.nextReadB.id.length <= 64);
  assert.notEqual(swap.nextReadA.id, readA.id);
  assert.notEqual(swap.nextReadB.id, readB.id);

  // Runner 1 gets Runner 2's timestamp & manual source, retains own bib/chipId
  assert.equal(swap.nextReadA.bibNumber, '10-001');
  assert.equal(swap.nextReadA.chipId, 'EPC-AAA');
  assert.equal(swap.nextReadA.timestamp, '2026-12-06T05:42:55.9876500Z');
  assert.equal(swap.nextReadA.source, 'manual');
  assert.equal(swap.nextReadA.antenna, undefined);
  assert.equal(swap.nextReadA.bridgeEventId, undefined);
  assert.equal(swap.nextReadA.recordedBy, 'admin_1');

  // Runner 2 gets Runner 1's timestamp & RFID metadata, retains own bib/chipId
  assert.equal(swap.nextReadB.bibNumber, '10-002');
  assert.equal(swap.nextReadB.chipId, 'EPC-BBB');
  assert.equal(swap.nextReadB.timestamp, '2026-12-06T05:40:10.1234500Z');
  assert.equal(swap.nextReadB.source, 'rfid-bridge');
  assert.equal(swap.nextReadB.antenna, 1);
  assert.equal(swap.nextReadB.readerSequence, 41);
  assert.equal(swap.nextReadB.monotonicTicks, '100041');
  assert.equal(swap.nextReadB.clockSource, 'bridge-receipt');
  assert.equal(swap.nextReadB.bridgeEventId, undefined);
});

test('buildSwappedChipReads rejects invalid swap pairs', () => {
  const reads = makeBaseReads();
  assert.throws(
    () => buildSwappedChipReads({ readA: reads[0], readB: reads[2], recordedBy: 'admin' }),
    /same checkpoint/i,
  );
  assert.throws(
    () => buildSwappedChipReads({ readA: reads[2], readB: reads[2], recordedBy: 'admin' }),
    /different timing reads/i,
  );
  assert.throws(
    () =>
      buildSwappedChipReads({
        readA: reads[2],
        readB: { ...reads[3], bibNumber: '10-001' },
        recordedBy: 'admin',
      }),
    /different runners/i,
  );
  assert.throws(
    () =>
      buildSwappedChipReads({
        readA: reads[2],
        readB: { ...reads[3], raceId: 'other_race' },
        recordedBy: 'admin',
      }),
    /different races/i,
  );
  assert.throws(
    () =>
      buildSwappedChipReads({
        readA: { ...reads[2], checkpointId: '__dq__' },
        readB: { ...reads[3], checkpointId: '__dq__' },
        recordedBy: 'admin',
      }),
    /Control markers/i,
  );
});

test('applyChipReadSwapToList updates computeResults finish times and ranks cleanly', () => {
  const initialReads = makeBaseReads();
  const raceTiming = { gunStartTime: '2026-12-06T05:00:00.0000000Z' };

  const before = computeResults(checkpoints, initialReads, runners, [], raceTiming);
  const r1Before = before.find((r) => r.bibNumber === '10-001')!;
  const r2Before = before.find((r) => r.bibNumber === '10-002')!;
  assert.equal(r1Before.rank, 1);
  assert.equal(r2Before.rank, 2);

  const resolved1 = resolveFinishReadForResult(r1Before, initialReads, 'cp_finish');
  const resolved2 = resolveFinishReadForResult(r2Before, initialReads, 'cp_finish');
  assert.equal(resolved1?.id, 'fn_1');
  assert.equal(resolved2?.id, 'fn_2');

  const candidates = findSwapCandidatesForRead(resolved1!, initialReads);
  assert.deepEqual(
    candidates.map((c) => c.bibNumber),
    ['10-002'],
  );

  const swap = buildSwappedChipReads({
    readA: resolved1!,
    readB: resolved2!,
    recordedBy: 'admin_1',
    nowIso: '2026-12-06T05:46:00.000Z',
    swapNonce: 'ranktest',
  });
  const afterReads = applyChipReadSwapToList(initialReads, swap);
  const after = computeResults(checkpoints, afterReads, runners, [], raceTiming);

  const r1After = after.find((r) => r.bibNumber === '10-001')!;
  const r2After = after.find((r) => r.bibNumber === '10-002')!;
  assert.equal(r2After.rank, 1);
  assert.equal(r1After.rank, 2);
  assert.equal(r2After.finishTime, r1Before.finishTime);
  assert.equal(r1After.finishTime, r2Before.finishTime);
});
