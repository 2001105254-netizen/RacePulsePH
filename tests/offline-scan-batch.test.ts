import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  FIRESTORE_BATCH_LIMIT,
  LAN_BATCH_LIMIT,
  mergeQueuedBatchEntries,
  runDecoupledLanAndCloudWorkers,
  type QueuedScanEntry,
} from '../src/lib/offlineScanQueue';
import type { ChipRead } from '../src/types';

function makeRead(id: string, overrides: Partial<ChipRead> = {}): ChipRead {
  return {
    id,
    raceId: 'race_a',
    bibNumber: '5-001',
    checkpointId: 'start',
    timestamp: '2026-10-28T06:00:01.000Z',
    source: 'rfid-bridge',
    recordedBy: 'op1',
    createdAt: '2026-10-28T06:00:01.000Z',
    ...overrides,
  };
}

test('mergeQueuedBatchEntries deduplicates existing and intra-batch records in one pass and skips wrong actor/race', () => {
  const existing: QueuedScanEntry[] = [
    {
      storageKey: 'op1:race_a:r_existing',
      uid: 'op1',
      raceId: 'race_a',
      record: makeRead('r_existing'),
      lanSynced: true,
      cloudSynced: false,
      attempts: 0,
      nextRetryAt: 0,
    },
  ];

  const incoming: ChipRead[] = [
    makeRead('r_existing'), // already queued
    makeRead('r_wrong_race', { raceId: 'race_b' }),
    makeRead('r_wrong_actor', { recordedBy: 'op2' }),
    ...Array.from({ length: 120 }, (_, i) => makeRead(`r_new_${i}`, { bibNumber: `5-${i + 1}` })),
    makeRead('r_new_0'), // duplicate inside incoming batch
  ];

  const result = mergeQueuedBatchEntries(existing, incoming, 'op1', 'race_a');
  assert.equal(result.added.length, 120);
  assert.equal(result.next.length, 121);
  assert.equal(result.added[0].storageKey, 'op1:race_a:r_new_0');
  assert.equal(result.added[0].lanSynced, false);
  assert.equal(result.added[0].cloudSynced, false);
});

test('LAN and Firestore batch limits are raised to 250 and decoupled workers let LAN finish while Cloud is slow', async () => {
  assert.equal(LAN_BATCH_LIMIT, 250);
  assert.equal(FIRESTORE_BATCH_LIMIT, 250);

  let lanDoneAt = 0;
  let cloudDoneAt = 0;
  const startedAt = Date.now();
  const outcome = await runDecoupledLanAndCloudWorkers({
    runLan: async () => {
      await new Promise((r) => setTimeout(r, 20));
      lanDoneAt = Date.now() - startedAt;
      return 250;
    },
    runCloud: async () => {
      await new Promise((r) => setTimeout(r, 180));
      cloudDoneAt = Date.now() - startedAt;
      return 250;
    },
  });

  assert.equal(outcome.lanOk, true);
  assert.equal(outcome.cloudOk, true);
  assert.equal(outcome.lanValue, 250);
  assert.equal(outcome.cloudValue, 250);
  assert.ok(lanDoneAt < cloudDoneAt - 80, `Expected LAN (${lanDoneAt}ms) to finish well ahead of slow Cloud (${cloudDoneAt}ms)`);
});
