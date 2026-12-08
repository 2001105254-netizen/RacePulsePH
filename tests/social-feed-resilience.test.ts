import assert from 'node:assert/strict';
import test from 'node:test';
import {
  extractLikedPostIdsFromPosts,
  formatSocialPostDisplayDate,
  getSafePostMediaItems,
  getSocialVisibilityLabel,
  isVideoMediaItem,
} from '../src/lib/social/feedHelpers.ts';
import type { SocialPostRecord } from '../src/lib/social/types.ts';

test('getSocialVisibilityLabel handles valid and malformed visibility values without throwing', () => {
  assert.equal(getSocialVisibilityLabel('public'), 'Public');
  assert.equal(getSocialVisibilityLabel('friends'), 'Friends Only');
  assert.equal(getSocialVisibilityLabel('close_friends'), 'Close Friends');
  assert.equal(getSocialVisibilityLabel(undefined), 'Public');
  assert.equal(getSocialVisibilityLabel(null), 'Public');
  assert.equal(getSocialVisibilityLabel('legacy_unknown'), 'Public');
});

test('formatSocialPostDisplayDate handles missing, malformed, and valid ISO timestamps safely', () => {
  const nowMs = Date.parse('2026-06-15T12:00:00.000Z');
  assert.equal(formatSocialPostDisplayDate('2026-06-15T11:55:00.000Z', nowMs), '5m');
  assert.equal(formatSocialPostDisplayDate('2026-05-01T10:00:00.000Z', nowMs), 'May 1');
  assert.equal(formatSocialPostDisplayDate('2025-11-20T10:00:00.000Z', nowMs), 'Nov 20, 2025');
  assert.equal(formatSocialPostDisplayDate('not-a-date', nowMs), 'not-a-date');
  assert.equal(formatSocialPostDisplayDate(undefined, nowMs), 'Recently');
  assert.equal(formatSocialPostDisplayDate(null, nowMs), 'Recently');
  assert.equal(formatSocialPostDisplayDate('', nowMs), 'Recently');
});

test('getSafePostMediaItems and isVideoMediaItem guard undefined arrays and missing mimeType', () => {
  assert.deepEqual(getSafePostMediaItems(undefined), []);
  assert.deepEqual(getSafePostMediaItems({ mediaItems: undefined }), []);
  assert.deepEqual(
    getSafePostMediaItems({
      mediaItems: [
        null as unknown as SocialPostRecord['mediaItems'][number],
        { storagePath: 'social_media/u1/p1.jpg', mimeType: 'image/jpeg', sizeBytes: 100, url: '' },
      ],
    }),
    [{ storagePath: 'social_media/u1/p1.jpg', mimeType: 'image/jpeg', sizeBytes: 100, url: '' }],
  );

  assert.equal(isVideoMediaItem('video', undefined), true);
  assert.equal(isVideoMediaItem('photo', 'video/mp4'), true);
  assert.equal(isVideoMediaItem('photo', 'image/jpeg'), false);
  assert.equal(isVideoMediaItem('photo', undefined), false);
  assert.equal(isVideoMediaItem(undefined, null), false);
});

test('extractLikedPostIdsFromPosts collects reacted post IDs from hydrated viewerReaction', () => {
  const posts = [
    { postId: 'p1', viewerReaction: 'kudos' },
    { postId: 'p2', viewerReaction: null },
    { postId: 'p3', viewerReaction: 'fire' },
    { postId: 'p4' },
  ] as unknown as SocialPostRecord[];

  const liked = extractLikedPostIdsFromPosts(posts);
  assert.deepEqual(Array.from(liked).sort(), ['p1', 'p3']);
});
