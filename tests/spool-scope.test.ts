import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  doesSpoolEventBelongToRace,
  filterScopedSpoolEvents,
  type ScopedSpoolEventLike,
} from '../src/lib/spoolScope.ts';

test('tagged raceId spool events stay strictly isolated to their own race', () => {
  const asturiasEvent: ScopedSpoolEventLike = {
    id: 'ev_ast_1',
    epc: 'E2801191A504007F00000001',
    raceId: 'asturias_trail_quest',
  };
  const lilingayonEpcs = new Set(['E2801191A504007F00000001']);

  assert.equal(doesSpoolEventBelongToRace(asturiasEvent, 'asturias_trail_quest', new Set()), true);
  assert.equal(doesSpoolEventBelongToRace(asturiasEvent, 'lilingayon_ultra', lilingayonEpcs), false);
});

test('untagged legacy spool events only match races whose registered runner EPCs overlap', () => {
  const spoolEvents: ScopedSpoolEventLike[] = [
    { id: 'sp_1', epc: 'e2801191a504007f00000001' },
    { id: 'sp_2', epc: 'E2801191A504007F00000002' },
    { id: 'sp_3', epc: 'E2801191A504007F99999999', raceId: 'asturias_trail_quest' },
  ];
  const deadLetterEvents: ScopedSpoolEventLike[] = [
    { id: 'dl_1', epc: 'E2801191A504007F00000001', fromDeadLetter: true },
  ];

  // Asturias has runners with EPC ...0001 and ...0002
  const asturiasResult = filterScopedSpoolEvents(spoolEvents, deadLetterEvents, {
    raceId: 'asturias_trail_quest',
    allowedEpcs: ['E2801191A504007F00000001', 'E2801191A504007F00000002'],
  });
  assert.equal(asturiasResult.pendingSpoolEvents.length, 3);
  assert.equal(asturiasResult.pendingDeadLetterEvents.length, 1);
  assert.equal(asturiasResult.matchedTotalCount, 4);

  // Unrelated race (even with 0 runners or different EPCs) never displays Asturias's queued scans
  const emptyRaceResult = filterScopedSpoolEvents(spoolEvents, deadLetterEvents, {
    raceId: 'lilingayon_ultra',
    allowedEpcs: [],
  });
  assert.equal(emptyRaceResult.pendingSpoolEvents.length, 0);
  assert.equal(emptyRaceResult.pendingDeadLetterEvents.length, 0);
  assert.equal(emptyRaceResult.matchedTotalCount, 0);

  const otherRaceResult = filterScopedSpoolEvents(spoolEvents, deadLetterEvents, {
    raceId: 'lilingayon_ultra',
    allowedEpcs: ['E2801191A504007F000000AA'],
  });
  assert.equal(otherRaceResult.pendingSpoolEvents.length, 0);
  assert.equal(otherRaceResult.pendingDeadLetterEvents.length, 0);
});

test('acknowledged and already-recorded scans drop pending count to 0 while preserving transferred total', () => {
  const spoolEvents: ScopedSpoolEventLike[] = [
    { id: 'sp_1', epc: 'E2801191A504007F00000001' },
    { id: 'sp_2', epc: 'E2801191A504007F00000002' },
  ];
  const deadLetterEvents: ScopedSpoolEventLike[] = [
    { id: 'dl_1', epc: 'E2801191A504007F00000001', fromDeadLetter: true },
  ];

  const afterTransfer = filterScopedSpoolEvents(spoolEvents, deadLetterEvents, {
    raceId: 'asturias_trail_quest',
    allowedEpcs: ['E2801191A504007F00000001', 'E2801191A504007F00000002'],
    ackedEventIds: ['sp_1', 'dl_1'],
    recordedBridgeEventIds: ['sp_2'],
  });
  assert.equal(afterTransfer.pendingSpoolEvents.length, 0);
  assert.equal(afterTransfer.pendingDeadLetterEvents.length, 0);
  assert.equal(afterTransfer.matchedTotalCount, 3);
  assert.equal(afterTransfer.transferredMatchedCount, 3);

  // New scan arriving after transfer still shows up as pending (1)
  const afterNewArrival = filterScopedSpoolEvents(
    [...spoolEvents, { id: 'sp_new', epc: 'E2801191A504007F00000001' }],
    deadLetterEvents,
    {
      raceId: 'asturias_trail_quest',
      allowedEpcs: ['E2801191A504007F00000001', 'E2801191A504007F00000002'],
      ackedEventIds: ['sp_1', 'sp_2', 'dl_1'],
    },
  );
  assert.equal(afterNewArrival.pendingSpoolEvents.map((e) => e.id).join(','), 'sp_new');
  assert.equal(afterNewArrival.transferredMatchedCount, 3);
});
