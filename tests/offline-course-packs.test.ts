import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  listOfflineCoursePacksForRace,
  summarizeOfflinePackStatus,
} from '../src/lib/routes/offlinePacks.ts';

test('summarizeOfflinePackStatus distinguishes none, stale, and ready states', () => {
  assert.deepEqual(summarizeOfflinePackStatus(null, 'pub_v2', null), {
    state: 'none',
    buttonLabel: 'Save Offline',
    detail: null,
  });

  assert.deepEqual(
    summarizeOfflinePackStatus({ publicationId: 'pub_v1', versionNumber: 1 }, 'pub_v2', null),
    {
      state: 'stale',
      buttonLabel: 'Update Offline',
      detail: 'Saved v1 is older than live course. Tap Update Offline.',
    },
  );

  assert.deepEqual(
    summarizeOfflinePackStatus({ publicationId: 'pub_v2', versionNumber: 2 }, 'pub_v2', null),
    {
      state: 'ready',
      buttonLabel: 'Offline Ready',
      detail: 'Offline ready · v2 (route & checkpoints saved)',
    },
  );

  assert.deepEqual(
    summarizeOfflinePackStatus(
      { publicationId: 'pub_v2', versionNumber: 2 },
      'pub_v2',
      { vectorTileCount: 42, demTileCount: 12 },
    ),
    {
      state: 'ready',
      buttonLabel: 'Offline Ready',
      detail: 'Offline ready · v2 (42 map tiles, 12 3D tiles)',
    },
  );
});

test('listOfflineCoursePacksForRace returns empty array safely when IndexedDB is unavailable', async () => {
  const packs = await listOfflineCoursePacksForRace('cebu-highlands-2026');
  assert.deepEqual(packs, []);
});
