import assert from 'node:assert/strict';
import test from 'node:test';
import { createRunnerDataStore, type RunnerDataStoreDeps } from '../src/lib/runnerDataStore.ts';
import type { FriendActivity, FriendProfile, RunnerProfile } from '../src/types.ts';

function createMockDeps() {
  let runnerProfilesSubCount = 0;
  let runnerProfilesUnsubCount = 0;
  let friendDocSubs = new Map<string, { onProfile: (p: FriendProfile | null) => void; onActivity: (a: FriendActivity | null) => void }>();
  let friendDocAttachCount = 0;
  let friendDocDetachCount = 0;
  let friendshipsCb: ((uids: string[]) => void) | null = null;
  let runnerProfilesCb: ((profiles: RunnerProfile[]) => void) | null = null;
  let eligibleCallCount = 0;

  const deps: RunnerDataStoreDeps = {
    subscribeRunnerProfiles: (_uid, onNext) => {
      runnerProfilesSubCount += 1;
      runnerProfilesCb = onNext;
      return () => {
        runnerProfilesUnsubCount += 1;
        runnerProfilesCb = null;
      };
    },
    subscribeRecordedRuns: (_uid, onNext) => {
      onNext([], true, null);
      return () => {};
    },
    subscribeBadgeCatalog: (onNext) => {
      onNext([], true, null);
      return () => {};
    },
    subscribeUserBadges: (_uid, onNext) => {
      onNext([], true, null);
      return () => {};
    },
    subscribeAthleteProgression: (uid, onNext) => {
      onNext({
        uid,
        totalXp: 0,
        level: 1,
        currentLevelXp: 0,
        nextLevelXp: 100,
        rankTitle: 'Pacer',
        badgesCount: 0,
        runStreakWeeks: 0,
        runStreakGraceRemaining: 0,
        updatedAt: '2026-06-01T00:00:00.000Z',
      });
      return () => {};
    },
    subscribeIncomingRequests: (_uid, onNext) => {
      onNext([]);
      return () => {};
    },
    subscribeRaceInvites: (_uid, onNext) => {
      onNext([]);
      return () => {};
    },
    subscribeFriendships: (_uid, onNext) => {
      friendshipsCb = onNext;
      return () => {
        friendshipsCb = null;
      };
    },
    subscribeFriendDoc: (friendUid, onProfile, onActivity) => {
      friendDocAttachCount += 1;
      friendDocSubs.set(friendUid, { onProfile, onActivity });
      return () => {
        friendDocDetachCount += 1;
        friendDocSubs.delete(friendUid);
      };
    },
    fetchEligibleBadges: async () => {
      eligibleCallCount += 1;
      return { eligibleBadgeIds: ['badge-1', 'badge-2'] };
    },
  };

  return {
    deps,
    emitRunnerProfiles: (profiles: RunnerProfile[]) => runnerProfilesCb?.(profiles),
    emitFriendships: (uids: string[]) => friendshipsCb?.(uids),
    emitFriendDoc: (uid: string, profile: FriendProfile | null, activity: FriendActivity | null) => {
      const entry = friendDocSubs.get(uid);
      if (!entry) return;
      entry.onProfile(profile);
      entry.onActivity(activity);
    },
    getCounts: () => ({
      runnerProfilesSubCount,
      runnerProfilesUnsubCount,
      friendDocAttachCount,
      friendDocDetachCount,
      activeFriendDocs: friendDocSubs.size,
      eligibleCallCount,
    }),
  };
}

test('runnerDataStore keeps runnerProfiles warm across workspace switches and tears down after idle', async () => {
  const mock = createMockDeps();
  const store = createRunnerDataStore(mock.deps, { idleTeardownMs: 40 });

  const receivedA: Array<RunnerProfile[] | undefined> = [];
  const unsubA = store.subscribeRunnerProfiles('u1', (snap) => {
    receivedA.push(snap.profiles);
  });

  const sampleProfile = { raceId: 'r1', uid: 'u1', bibNumber: '101' } as RunnerProfile;
  mock.emitRunnerProfiles([sampleProfile]);
  assert.equal(receivedA.at(-1)?.length, 1);
  assert.equal(mock.getCounts().runnerProfilesSubCount, 1);

  // Switch away to Socials and immediately switch back to Participation:
  unsubA();
  assert.equal(mock.getCounts().runnerProfilesUnsubCount, 0);

  // Synchronous warm snapshot must be ready immediately (zero skeleton flash):
  const warmSnap = store.getRunnerProfilesSnapshot('u1');
  assert.equal(warmSnap.loaded, true);
  assert.equal(warmSnap.profiles?.length, 1);

  const receivedB: Array<RunnerProfile[] | undefined> = [];
  const unsubB = store.subscribeRunnerProfiles('u1', (snap) => {
    receivedB.push(snap.profiles);
  });
  assert.equal(receivedB[0]?.length, 1);
  assert.equal(mock.getCounts().runnerProfilesSubCount, 1);

  // Unsubscribe and wait past idleTeardownMs -> cleans up listener.
  unsubB();
  await new Promise((resolve) => setTimeout(resolve, 65));
  assert.equal(mock.getCounts().runnerProfilesUnsubCount, 1);
});

test('runnerDataStore isolates users on UID change and clears caches on sign-out', () => {
  const mock = createMockDeps();
  const store = createRunnerDataStore(mock.deps, { idleTeardownMs: 5_000 });

  const unsub1 = store.subscribeRunnerProfiles('u1', () => {});
  mock.emitRunnerProfiles([{ raceId: 'r1', uid: 'u1', bibNumber: '101' } as RunnerProfile]);
  assert.equal(store.getRunnerProfilesSnapshot('u1').profiles?.length, 1);

  // Reading snapshot for a different UID must never leak u1 data:
  assert.equal(store.getRunnerProfilesSnapshot('u2').loaded, false);
  assert.equal(store.getRunnerProfilesSnapshot('u2').profiles, undefined);

  unsub1();
  store.clearAll();
  assert.equal(store.getRunnerProfilesSnapshot('u1').loaded, false);
  assert.equal(mock.getCounts().runnerProfilesUnsubCount, 1);
});

test('runnerDataStore attaches friend detail listeners lazily and batches bursts into one commit', async () => {
  const mock = createMockDeps();
  const store = createRunnerDataStore(mock.deps, { idleTeardownMs: 50 });

  // Subscribing only to friendships (Home -> Upcoming) must attach ZERO per-friend doc listeners!
  const unsubFriendships = store.subscribeFriendships('u1', () => {});
  const friendUids = Array.from({ length: 25 }, (_, i) => `friend_${i}`);
  mock.emitFriendships(friendUids);
  assert.equal(mock.getCounts().friendDocAttachCount, 0);

  // Now open Friends / Following view -> attaches 25 doc listeners and batches initial burst.
  let emitCount = 0;
  let lastCount = 0;
  const unsubDetails = store.subscribeFriendDetails('u1', (snap) => {
    emitCount += 1;
    lastCount = Object.keys(snap.profilesByUid).length;
  });

  assert.equal(mock.getCounts().friendDocAttachCount, 25);
  const initialEmitCount = emitCount;

  // Simulate all 25 friend profiles + 25 friend activities arriving synchronously in one snapshot burst:
  for (const uid of friendUids) {
    mock.emitFriendDoc(
      uid,
      { uid, username: uid, displayName: `Runner ${uid}`, updatedAt: '2026-06-01T00:00:00.000Z' },
      { uid, recentRaces: [], updatedAt: '2026-06-01T00:00:00.000Z' },
    );
  }

  // Wait one microtask tick for the coalesced flush:
  await Promise.resolve();
  await Promise.resolve();

  assert.equal(lastCount, 25);
  assert.equal(emitCount - initialEmitCount, 1, '50 friend doc events should coalesce into 1 React flush');

  unsubDetails();
  unsubFriendships();
  store.clearAll();
  assert.equal(mock.getCounts().friendDocDetachCount, 25);
});

test('runnerDataStore deduplicates and caches fetchEligibleBadges by UID and fingerprint', async () => {
  const mock = createMockDeps();
  const store = createRunnerDataStore(mock.deps, { eligibleTtlMs: 60_000 });

  const [a, b] = await Promise.all([
    store.fetchEligibleBadgesCached('u1', 'fp-1'),
    store.fetchEligibleBadgesCached('u1', 'fp-1'),
  ]);
  assert.deepEqual(a, ['badge-1', 'badge-2']);
  assert.deepEqual(b, ['badge-1', 'badge-2']);
  assert.equal(mock.getCounts().eligibleCallCount, 1);

  // Cached hit:
  const c = await store.fetchEligibleBadgesCached('u1', 'fp-1');
  assert.deepEqual(c, ['badge-1', 'badge-2']);
  assert.equal(mock.getCounts().eligibleCallCount, 1);

  // Invalidate forces refresh:
  store.invalidateEligibleBadges('u1');
  await store.fetchEligibleBadgesCached('u1', 'fp-1');
  assert.equal(mock.getCounts().eligibleCallCount, 2);
});
