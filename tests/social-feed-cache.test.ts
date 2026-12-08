import assert from 'node:assert/strict';
import test from 'node:test';
import { createSocialFeedCache } from '../src/lib/social/feedCache.ts';
import type { SocialCommentRecord, SocialPostRecord } from '../src/lib/social/types.ts';

function makePost(overrides: Partial<SocialPostRecord> & { postId: string }): SocialPostRecord {
  return {
    uid: 'u_author',
    visibility: 'public',
    text: 'Morning tempo run',
    mediaType: 'none',
    mediaItems: [],
    attachedBadgeId: null,
    attachedClubId: null,
    attachedRaceId: null,
    attachedRunId: null,
    location: null,
    repostOfPostId: null,
    kudosCount: 0,
    commentsCount: 0,
    repostsCount: 0,
    createdAt: '2026-06-15T06:00:00.000Z',
    updatedAt: '2026-06-15T06:00:00.000Z',
    deletedAt: null,
    authorDisplayName: 'Runner',
    ...overrides,
  };
}

test('socialFeedCache serves warm cache synchronously and deduplicates in-flight fetches', async () => {
  const cache = createSocialFeedCache({ freshTtlMs: 30_000 });
  let fetchCount = 0;

  const fetcher = async () => {
    fetchCount += 1;
    await new Promise((resolve) => setTimeout(resolve, 15));
    return {
      posts: [makePost({ postId: 'p1', viewerReaction: 'kudos' })],
      nextCursor: 'cur_1',
      signedUrls: { 'social-media/u_author/p1/a.jpg': 'https://signed.example/a.jpg' },
    };
  };

  const [a, b] = await Promise.all([
    cache.loadFeed('u1', 'discover', fetcher),
    cache.loadFeed('u1', 'discover', fetcher),
  ]);
  assert.equal(fetchCount, 1);
  assert.equal(a.posts.length, 1);
  assert.equal(b.posts.length, 1);

  const warm = cache.getEntry('u1', 'discover');
  assert.ok(warm);
  assert.equal(warm.posts[0].postId, 'p1');
  assert.equal(warm.nextCursor, 'cur_1');
  assert.equal(cache.isFresh('u1', 'discover'), true);
});

test('socialFeedCache isolates UIDs and supports optimistic updates across modes', () => {
  const cache = createSocialFeedCache({ freshTtlMs: 30_000 });
  const p1 = makePost({ postId: 'p1', uid: 'u2', visibility: 'public', kudosCount: 1 });
  const p2 = makePost({ postId: 'p2', uid: 'u3', visibility: 'friends', kudosCount: 0 });

  cache.setFeed('u1', 'discover', { posts: [p1], nextCursor: null });
  cache.setFeed('u1', 'following', { posts: [p1, p2], nextCursor: null });

  // Different UID must never read u1's cached feed:
  assert.equal(cache.getEntry('u_other', 'discover'), null);

  // Optimistic prepend of a new public post updates both discover and following:
  const pNew = makePost({ postId: 'p_new', uid: 'u1', visibility: 'public' });
  cache.prependPost('u1', pNew);
  assert.equal(cache.getEntry('u1', 'discover')?.posts[0].postId, 'p_new');
  assert.equal(cache.getEntry('u1', 'following')?.posts[0].postId, 'p_new');

  // Optimistic prepend of a friends-only post only updates following:
  const pFriends = makePost({ postId: 'p_fr', uid: 'u1', visibility: 'friends' });
  cache.prependPost('u1', pFriends);
  assert.equal(cache.getEntry('u1', 'discover')?.posts[0].postId, 'p_new');
  assert.equal(cache.getEntry('u1', 'following')?.posts[0].postId, 'p_fr');

  // Blocking u2 removes u2's posts from both feeds:
  cache.removeBlockedAuthor('u1', 'u2');
  assert.equal(
    cache.getEntry('u1', 'discover')?.posts.some((p) => p.uid === 'u2'),
    false,
  );
  assert.equal(
    cache.getEntry('u1', 'following')?.posts.some((p) => p.uid === 'u2'),
    false,
  );

  // Clearing cache wipes all entries:
  cache.clear();
  assert.equal(cache.getEntry('u1', 'discover'), null);
  assert.equal(cache.getEntry('u1', 'following'), null);
});

test('socialFeedCache caches per-post comments per UID', () => {
  const cache = createSocialFeedCache();
  const comment: SocialCommentRecord = {
    commentId: 'c1',
    postId: 'p1',
    uid: 'u1',
    replyToCommentId: null,
    authorDisplayName: 'Runner',
    text: 'Solid splits!',
    createdAt: '2026-06-15T06:05:00.000Z',
    deletedAt: null,
  };

  cache.setComments('u1', 'p1', [comment]);
  assert.equal(cache.getComments('u1', 'p1')?.length, 1);
  assert.equal(cache.getComments('u2', 'p1'), null);

  cache.appendComment('u1', 'p1', { ...comment, commentId: 'c2', text: 'Lakas!' });
  assert.equal(cache.getComments('u1', 'p1')?.length, 2);
});
