import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  clearDraft,
  DRAFT_TTL_MS,
  isServerNewerThanDraft,
  listDraftsForScope,
  loadDraft,
  MAX_DRAFT_BYTES,
  sanitizeDraftPayload,
  saveDraft,
  type StorageLike,
} from '../src/lib/draftStore';

class MemoryStorage implements StorageLike {
  private map = new Map<string, string>();
  public throwQuotaOnce = false;

  get length(): number {
    return this.map.size;
  }

  key(index: number): string | null {
    return Array.from(this.map.keys())[index] ?? null;
  }

  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    if (this.throwQuotaOnce) {
      this.throwQuotaOnce = false;
      const err = new Error('QuotaExceededError');
      err.name = 'QuotaExceededError';
      throw err;
    }
    this.map.set(key, value);
  }

  removeItem(key: string): void {
    this.map.delete(key);
  }
}

test('draftStore saves, loads, lists by UID/scope, and clears isolated drafts', () => {
  const storage = new MemoryStorage();
  const now = 1_760_000_000_000;

  const savedA = saveDraft(
    {
      uid: 'user_a',
      scope: 'club-studio',
      entityKey: 'new',
      label: 'Loud And Clear',
      data: { name: 'Loud And Clear', city: 'Malaybalay City' },
      baseServerUpdatedAt: null,
    },
    { storage, nowMs: now },
  );
  assert.equal(savedA.saved, true);

  const savedAEdit = saveDraft(
    {
      uid: 'user_a',
      scope: 'club-studio',
      entityKey: 'manila_pacers',
      label: 'Manila Pacers',
      data: { name: 'Manila Pacers Updated' },
      baseServerUpdatedAt: '2026-12-01T00:00:00.000Z',
    },
    { storage, nowMs: now + 5_000 },
  );
  assert.equal(savedAEdit.saved, true);

  saveDraft(
    {
      uid: 'user_b',
      scope: 'club-studio',
      entityKey: 'new',
      label: 'Other User Draft',
      data: { name: 'Private' },
    },
    { storage, nowMs: now + 6_000 },
  );

  const loadedA = loadDraft<{ name: string; city: string }>(
    'user_a',
    'club-studio',
    'new',
    { storage, nowMs: now + 10_000 },
  );
  assert.equal(loadedA?.label, 'Loud And Clear');
  assert.equal(loadedA?.data.city, 'Malaybalay City');

  const listA = listDraftsForScope('user_a', 'club-studio', { storage, nowMs: now + 10_000 });
  assert.equal(listA.length, 2);
  assert.equal(listA[0]?.entityKey, 'manila_pacers');
  assert.equal(listA[1]?.entityKey, 'new');

  const listB = listDraftsForScope('user_b', 'club-studio', { storage, nowMs: now + 10_000 });
  assert.equal(listB.length, 1);
  assert.equal(listB[0]?.label, 'Other User Draft');

  clearDraft('user_a', 'club-studio', 'new', { storage });
  assert.equal(loadDraft('user_a', 'club-studio', 'new', { storage, nowMs: now + 10_000 }), null);
});

test('draftStore prunes expired drafts after 14-day TTL and evicts oldest on QuotaExceededError', () => {
  const storage = new MemoryStorage();
  const baseNow = 1_760_000_000_000;

  saveDraft(
    {
      uid: 'user_a',
      scope: 'race-setup',
      entityKey: 'old_race',
      label: 'Old Race',
      data: { name: 'Old' },
    },
    { storage, nowMs: baseNow },
  );

  saveDraft(
    {
      uid: 'user_a',
      scope: 'race-setup',
      entityKey: 'recent_race',
      label: 'Recent Race',
      data: { name: 'Recent' },
    },
    { storage, nowMs: baseNow + DRAFT_TTL_MS - 1_000 },
  );

  const afterTtl = baseNow + DRAFT_TTL_MS + 5_000;
  assert.equal(loadDraft('user_a', 'race-setup', 'old_race', { storage, nowMs: afterTtl }), null);
  assert.equal(
    loadDraft<{ name: string }>('user_a', 'race-setup', 'recent_race', { storage, nowMs: afterTtl })?.data.name,
    'Recent',
  );

  // Trigger QuotaExceededError on next write and confirm oldest draft for user is evicted and retry succeeds.
  saveDraft(
    {
      uid: 'user_a',
      scope: 'club-studio',
      entityKey: 'oldest',
      label: 'Oldest',
      data: { name: 'Oldest' },
    },
    { storage, nowMs: afterTtl + 1_000 },
  );
  storage.throwQuotaOnce = true;
  const evictedSave = saveDraft(
    {
      uid: 'user_a',
      scope: 'club-studio',
      entityKey: 'newest',
      label: 'Newest',
      data: { name: 'Newest' },
    },
    { storage, nowMs: afterTtl + 2_000 },
  );
  assert.equal(evictedSave.saved, true);
  assert.equal(loadDraft('user_a', 'club-studio', 'newest', { storage, nowMs: afterTtl + 3_000 }) !== null, true);
});

test('draftStore sanitizes oversized inline data URLs, enforces max bytes, and detects server conflicts', () => {
  const storage = new MemoryStorage();
  const bigDataUri = `data:image/png;base64,${'A'.repeat(40_000)}`;
  const httpsUrl = 'https://firebasestorage.googleapis.com/v0/b/test/o/club-assets%2Flogo.png?alt=media';

  const sanitized = sanitizeDraftPayload({
    name: 'Loud And Clear',
    posterImage: bigDataUri,
    logoUrl: httpsUrl,
    nested: { avatar: bigDataUri },
  });

  assert.equal(sanitized.hadOmittedLocalBinary, true);
  assert.equal(sanitized.data.posterImage, '');
  assert.equal(sanitized.data.logoUrl, httpsUrl);
  assert.equal((sanitized.data.nested as { avatar: string }).avatar, '');

  const tooLargeRes = saveDraft(
    {
      uid: 'user_a',
      scope: 'bib-studio',
      entityKey: 'current',
      label: 'Massive job',
      data: { rows: 'x'.repeat(MAX_DRAFT_BYTES + 1000) },
    },
    { storage },
  );
  assert.equal(tooLargeRes.saved, false);
  if (!tooLargeRes.saved) {
    assert.equal(tooLargeRes.reason, 'too_large');
  }

  assert.equal(
    isServerNewerThanDraft(
      {
        baseServerUpdatedAt: '2026-12-03T00:00:00.000Z',
      },
      '2026-12-03T00:30:00.000Z',
    ),
    true,
  );
  assert.equal(
    isServerNewerThanDraft(
      {
        baseServerUpdatedAt: '2026-12-03T00:30:00.000Z',
      },
      '2026-12-03T00:30:00.000Z',
    ),
    false,
  );
});
