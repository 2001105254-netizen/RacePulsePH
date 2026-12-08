'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');

const { createCommunityService } = require('../functions/community-service');

function createMockDb(initialDocs = {}) {
  const docs = new Map(
    Object.entries(initialDocs).map(([k, v]) => [k, structuredClone(v)]),
  );
  let txLock = Promise.resolve();

  const makeSnap = (docPath, data) => ({
    exists: data !== undefined && data !== null,
    id: docPath.split('/').pop(),
    ref: { path: docPath, id: docPath.split('/').pop() },
    data: () => (data !== undefined && data !== null ? structuredClone(data) : undefined),
  });

  function getField(docId, data, fieldName) {
    if (fieldName === '__name__') return docId;
    const parts = fieldName.split('.');
    let cur = data;
    for (const part of parts) {
      if (!cur || typeof cur !== 'object') return undefined;
      cur = cur[part];
    }
    return cur;
  }

  function makeQuery(collectionName, filters = [], orderSpecs = [], limitCount = null) {
    return {
      where(field, op, value) {
        return makeQuery(
          collectionName,
          [...filters, { field, op, value }],
          orderSpecs,
          limitCount,
        );
      },
      orderBy(field, direction = 'asc') {
        return makeQuery(
          collectionName,
          filters,
          [...orderSpecs, { field, direction: String(direction).toLowerCase() }],
          limitCount,
        );
      },
      limit(n) {
        return makeQuery(collectionName, filters, orderSpecs, n);
      },
      count() {
        return {
          get: async () => {
            const snap = await this.get();
            return { data: () => ({ count: snap.docs.length }) };
          },
        };
      },
      async get() {
        const prefix = `${collectionName}/`;
        let matched = [];
        for (const [docPath, rawData] of docs.entries()) {
          if (!docPath.startsWith(prefix)) continue;
          const docId = docPath.slice(prefix.length);
          if (docId.includes('/')) continue;
          const ok = filters.every(({ field, op, value }) => {
            const actual = getField(docId, rawData, field);
            if (op === '==') return actual === value;
            if (op === '>') return typeof actual === 'number' && actual > value;
            if (op === '<') return typeof actual === 'number' && actual < value;
            if (op === '<=') return actual !== undefined && actual !== null && actual <= value;
            if (op === 'in') return Array.isArray(value) && value.includes(actual);
            if (op === 'array-contains') return Array.isArray(actual) && actual.includes(value);
            return false;
          });
          if (ok) matched.push(makeSnap(docPath, rawData));
        }

        if (orderSpecs.length > 0) {
          matched.sort((a, b) => {
            for (const spec of orderSpecs) {
              const av = getField(a.id, a.data(), spec.field);
              const bv = getField(b.id, b.data(), spec.field);
              let cmp = 0;
              if (typeof av === 'number' && typeof bv === 'number') cmp = av - bv;
              else cmp = String(av ?? '').localeCompare(String(bv ?? ''));
              if (cmp !== 0) return spec.direction === 'desc' ? -cmp : cmp;
            }
            return 0;
          });
        }

        if (typeof limitCount === 'number' && limitCount >= 0) {
          matched = matched.slice(0, limitCount);
        }
        return { docs: matched, empty: matched.length === 0 };
      },
    };
  }

  const db = {
    doc(docPath) {
      return {
        path: docPath,
        id: docPath.split('/').pop(),
        async get() {
          return makeSnap(docPath, docs.get(docPath));
        },
        async set(data, opts) {
          if (opts?.merge && docs.has(docPath)) {
            docs.set(docPath, { ...docs.get(docPath), ...structuredClone(data) });
          } else {
            docs.set(docPath, structuredClone(data));
          }
        },
        async update(patch) {
          docs.set(docPath, { ...(docs.get(docPath) || {}), ...structuredClone(patch) });
        },
      };
    },
    collection(collectionName) {
      return makeQuery(collectionName);
    },
    async getAll(...refs) {
      return refs.map((ref) => makeSnap(ref.path, docs.get(ref.path)));
    },
    async runTransaction(fn) {
      const execute = async () => {
        const pending = [];
        const tx = {
          get: async (ref) => makeSnap(ref.path, docs.get(ref.path)),
          set: (ref, data) => pending.push(() => docs.set(ref.path, structuredClone(data))),
          create: (ref, data) =>
            pending.push(() => {
              if (docs.has(ref.path)) throw new Error(`Already exists: ${ref.path}`);
              docs.set(ref.path, structuredClone(data));
            }),
          update: (ref, patch) =>
            pending.push(() => {
              if (!docs.has(ref.path)) throw new Error(`Missing: ${ref.path}`);
              docs.set(ref.path, { ...docs.get(ref.path), ...structuredClone(patch) });
            }),
          delete: (ref) => pending.push(() => docs.delete(ref.path)),
        };
        const res = await fn(tx);
        for (const op of pending) op();
        return res;
      };
      const prev = txLock;
      let release;
      txLock = new Promise((r) => {
        release = r;
      });
      await prev;
      try {
        return await execute();
      } finally {
        release();
      }
    },
  };

  return { db, docs };
}

function buildTimedTrackPayload({
  requestId,
  runId,
  distanceKm = 5,
  paceSecPerKm = 270,
  privacy = 'public',
  startedAt = '2026-12-03T05:30:00+08:00',
  startLat = 14.5547,
  startLon = 121.0244,
  stepMeters = 100,
}) {
  const totalMeters = Math.round(distanceKm * 1000);
  const steps = Math.max(12, Math.round(totalMeters / stepMeters));
  const actualStepM = totalMeters / steps;
  const movingTimeSec = Math.round(distanceKm * paceSecPerKm);
  const stepMs = (movingTimeSec * 1000) / steps;
  const startMs = Date.parse(startedAt);
  const metersPerDegLat = (Math.PI * 6_371_000) / 180;

  const trackPoints = [];
  for (let i = 0; i <= steps; i += 1) {
    trackPoints.push({
      lat: startLat + (i * actualStepM) / metersPerDegLat,
      lon: startLon,
      ele: 10,
      accuracyM: 5,
      timestampMs: Math.round(startMs + i * stepMs),
    });
  }
  const finishedAt = new Date(Math.round(startMs + steps * stepMs)).toISOString();
  return {
    requestId,
    runId,
    mode: 'free',
    privacy,
    title: `${distanceKm}K Tempo`,
    startedAt: new Date(startMs).toISOString(),
    finishedAt,
    movingTimeMs: movingTimeSec * 1000,
    clientDistanceM: totalMeters,
    trimmedHeadM: 0,
    trimmedTailM: 0,
    homePrivacyTrimEnabled: false,
    trackPoints,
  };
}

test('/runs/complete awards speed-relative XP (Marky 5km @ 4:30/km = 86 XP), updates leaderboardProfiles, and handles privacy/delete recompute', async () => {
  const store = createMockDb({
    'users/u_marky': { uid: 'u_marky', displayName: 'Marky Santos', username: 'marky', role: 'runner', approved: true },
    'userAccess/u_marky': { status: 'active', scope: 'owned-assigned', raceIds: [], overrides: {} },
  });
  const service = createCommunityService(store.db, null, { now: () => '2026-12-03T06:30:00+08:00' });

  // Marky completes 5 km at 4:30/km (270 s/km)
  const payload = buildTimedTrackPayload({
    requestId: 'req-marky-5k-430-pace-01',
    runId: 'run_marky_5k',
    distanceKm: 5,
    paceSecPerKm: 270,
    privacy: 'public',
  });
  const res = await service.execute('u_marky', '/runs/complete', payload);

  assert.equal(res.run.verificationStatus, 'verified');
  assert.equal(res.xpBreakdown.baseDistanceXp, 50);
  assert.equal(res.xpBreakdown.speedBonusPct, 71);
  assert.equal(res.xpBreakdown.speedBonusXp, 36);
  assert.equal(res.xpBreakdown.elevationXp, 0);
  assert.equal(res.xpBreakdown.totalXp, 86);
  assert.equal(res.xpEarned, 86);

  const lb = store.docs.get('leaderboardProfiles/u_marky');
  assert.ok(lb);
  assert.ok(Math.abs(lb.best5kPaceSec - 270) <= 1);
  assert.ok(Math.abs(lb.best1kPaceSec - 270) <= 1);
  assert.equal(lb.monthXp, 86);
  assert.equal(lb.totalXp, 86);
  assert.deepEqual(lb.islandGroups, ['Luzon']);

  const pub = store.docs.get('publicProfiles/u_marky');
  assert.equal(pub.level, 1);
  assert.equal(pub.totalXp, 86);
  assert.equal(pub.rankTitle, 'Pacer');

  // Changing privacy from public -> private immediately removes the 5K/1K pace from leaderboardProfiles
  await service.execute('u_marky', '/runs/update', {
    requestId: 'req-marky-priv-change-1',
    runId: 'run_marky_5k',
    privacy: 'private',
  });
  const lbAfterPrivate = store.docs.get('leaderboardProfiles/u_marky');
  assert.equal(lbAfterPrivate.best5kPaceSec, null);
  assert.equal(lbAfterPrivate.best1kPaceSec, null);
  assert.equal(lbAfterPrivate.monthXp, 86); // XP stays earned!

  // Reverting to public restores the run onto the leaderboard, then deleting removes it again
  await service.execute('u_marky', '/runs/update', {
    requestId: 'req-marky-priv-change-2',
    runId: 'run_marky_5k',
    privacy: 'public',
  });
  assert.ok(Math.abs(store.docs.get('leaderboardProfiles/u_marky').best5kPaceSec - 270) <= 1);

  await service.execute('u_marky', '/runs/delete', {
    requestId: 'req-marky-delete-run-1',
    runId: 'run_marky_5k',
  });
  assert.equal(store.docs.get('leaderboardProfiles/u_marky').best5kPaceSec, null);
  assert.equal(store.docs.get('leaderboardProfiles/u_marky').monthXp, 0);
});

test('/leaderboard/query filters Fastest KM categories, Overall Level, scopes, divisions, opt-out, blocks, and myStanding', async () => {
  const nowIso = '2026-12-03T06:30:00+08:00';
  const store = createMockDb({
    'users/u_me': { uid: 'u_me', displayName: 'Ana Reyes', username: 'anareyes', role: 'runner', approved: true, primaryClubId: 'cebu_striders', division: 'female' },
    'userAccess/u_me': { status: 'active', scope: 'owned-assigned', raceIds: [], overrides: {} },
    'users/u_marky': { uid: 'u_marky', displayName: 'Marky Santos', username: 'marky', role: 'runner', approved: true },
    'userAccess/u_marky': { status: 'active', scope: 'owned-assigned', raceIds: [], overrides: {} },
    'clubs/cebu_striders': { clubId: 'cebu_striders', name: 'Cebu Striders', status: 'active' },
    'clubMembers/cebu_striders_u_me': { id: 'cebu_striders_u_me', clubId: 'cebu_striders', uid: 'u_me', status: 'active' },
    'clubMembers/cebu_striders_u_club': { id: 'cebu_striders_u_club', clubId: 'cebu_striders', uid: 'u_club', status: 'active' },
    'friendships/u_friend_u_me': { members: ['u_friend', 'u_me'] },
    'userBlocks/u_me_u_blocked': { blockerUid: 'u_me', blockedUid: 'u_blocked' },
    'leaderboardProfiles/u_marky': {
      uid: 'u_marky', displayName: 'Marky Santos', username: 'marky',
      islandGroups: ['Luzon'], division: 'male', leaderboardOptIn: true,
      level: 8, totalXp: 3100, rankTitle: 'Trail Blazer', badgesCount: 7, pinnedBadges: [],
      best1kPaceSec: 235, best5kPaceSec: 270, best10kPaceSec: 285,
      monthKey: '2026-12', monthBest1kPaceSec: 235, monthBest5kPaceSec: 270, monthXp: 350,
    },
    'leaderboardProfiles/u_me': {
      uid: 'u_me', displayName: 'Ana Reyes', username: 'anareyes',
      primaryClubId: 'cebu_striders', primaryClubName: 'Cebu Striders',
      islandGroups: ['Visayas'], division: 'female', leaderboardOptIn: true,
      level: 10, totalXp: 4600, rankTitle: 'Marathoner', badgesCount: 11, pinnedBadges: [],
      best1kPaceSec: 260, best5kPaceSec: 295, best10kPaceSec: 310,
      monthKey: '2026-12', monthBest1kPaceSec: 260, monthBest5kPaceSec: 295, monthXp: 420,
    },
    'leaderboardProfiles/u_friend': {
      uid: 'u_friend', displayName: 'Carlo Dizon', username: 'carlo',
      islandGroups: ['Luzon'], division: 'male', leaderboardOptIn: true,
      level: 5, totalXp: 1100, rankTitle: 'Road Runner', badgesCount: 4, pinnedBadges: [],
      best1kPaceSec: 250, best5kPaceSec: 285,
      monthKey: '2026-12', monthBest5kPaceSec: 285, monthXp: 200,
    },
    'leaderboardProfiles/u_club': {
      uid: 'u_club', displayName: 'Bea Tan', username: 'beatan',
      primaryClubId: 'cebu_striders', primaryClubName: 'Cebu Striders',
      islandGroups: ['Visayas'], division: 'female', leaderboardOptIn: true,
      level: 4, totalXp: 850, rankTitle: 'Road Runner', badgesCount: 3, pinnedBadges: [],
      best1kPaceSec: 245, best5kPaceSec: 280,
      monthKey: '2026-12', monthBest5kPaceSec: 280, monthXp: 180,
    },
    'leaderboardProfiles/u_hidden': {
      uid: 'u_hidden', displayName: 'Private Runner', leaderboardOptIn: false,
      islandGroups: ['Luzon'], division: 'male', level: 25, totalXp: 30000, rankTitle: 'Alamat',
      best5kPaceSec: 180, monthKey: '2026-12', monthBest5kPaceSec: 180, monthXp: 999,
    },
    'leaderboardProfiles/u_blocked': {
      uid: 'u_blocked', displayName: 'Blocked Runner', leaderboardOptIn: true,
      islandGroups: ['Luzon'], division: 'male', level: 12, totalXp: 6800, rankTitle: 'Marathoner',
      best5kPaceSec: 175, monthKey: '2026-12', monthBest5kPaceSec: 175, monthXp: 900,
    },
  });
  const service = createCommunityService(store.db, null, { now: () => nowIso });

  // 1. All-PH 5K board: excludes opted-out & blocked users
  const ph5k = await service.execute('u_me', '/leaderboard/query', {
    board: 'fastest_km',
    category: '5k',
    timeframe: 'all_time',
    scope: 'all_ph',
  });
  assert.deepEqual(
    ph5k.entries.map((e) => e.uid),
    ['u_marky', 'u_club', 'u_friend', 'u_me'],
  );
  assert.equal(ph5k.entries[0].formattedMetric, '4:30 /km');
  assert.equal(ph5k.myStanding.ranked, true);
  assert.equal(ph5k.myStanding.rank, 4);
  assert.equal(ph5k.myStanding.gapToNext, '10s/km faster to reach #3');

  // 2. Friends scope + Women's division + Regional filter + Overall Level
  const friends5k = await service.execute('u_me', '/leaderboard/query', {
    board: 'fastest_km',
    category: '5k',
    scope: 'friends',
  });
  assert.deepEqual(friends5k.entries.map((e) => e.uid), ['u_friend', 'u_me']);

  const womenOverall = await service.execute('u_me', '/leaderboard/query', {
    board: 'overall_level',
    timeframe: 'all_time',
    scope: 'Visayas',
    division: 'female',
  });
  assert.deepEqual(womenOverall.entries.map((e) => e.uid), ['u_me', 'u_club']);
  assert.equal(womenOverall.myStanding.rank, 1);
  assert.equal(womenOverall.myStanding.gapToNext, 'Leading this board right now');

  // 3. Opt out via /leaderboard/preferences hides caller immediately
  const prefRes = await service.execute('u_me', '/leaderboard/preferences', {
    requestId: 'req-pref-opt-out-1234',
    leaderboardOptIn: false,
    division: 'female',
  });
  assert.equal(prefRes.leaderboardOptIn, false);
  const phAfterOptOut = await service.execute('u_marky', '/leaderboard/query', {
    board: 'fastest_km',
    category: '5k',
  });
  assert.equal(phAfterOptOut.entries.some((e) => e.uid === 'u_me'), false);
});

test('/badges/pin and /social/post/kudos cheers update prestige showcase and social reaction counts atomically', async () => {
  const store = createMockDb({
    'users/u_me': { uid: 'u_me', displayName: 'Ana Reyes', username: 'anareyes', role: 'runner', approved: true },
    'userAccess/u_me': { status: 'active', scope: 'owned-assigned', raceIds: [], overrides: {} },
    'users/u_cheer': { uid: 'u_cheer', displayName: 'Marco Lim', username: 'marco', role: 'runner', approved: true },
    'userAccess/u_cheer': { status: 'active', scope: 'owned-assigned', raceIds: [], overrides: {} },
    'badges/b1': { badgeId: 'b1', name: 'Sunrise 5K', tier: 'rare', emblemId: 'sunrise-burst', primaryColor: '#0EA5E9', secondaryColor: '#38BDF8', borderStyle: 'sunburst-ph' },
    'badges/b2': { badgeId: 'b2', name: 'Ten K Club', tier: 'special', emblemId: 'trophy-crest', primaryColor: '#DC2626', secondaryColor: '#FBBF24', borderStyle: 'ribbon-medal' },
    'userBadges/u_me_b1': { id: 'u_me_b1', uid: 'u_me', badgeId: 'b1', badgeName: 'Sunrise 5K', tier: 'rare' },
    'userBadges/u_me_b2': { id: 'u_me_b2', uid: 'u_me', badgeId: 'b2', badgeName: 'Ten K Club', tier: 'special' },
    'athleteProgression/u_me': { uid: 'u_me', totalXp: 350, level: 3, currentLevelXp: 300, nextLevelXp: 600, rankTitle: 'Road Runner', badgesCount: 2, runStreakWeeks: 1, runStreakGraceRemaining: 0 },
    'socialPosts/post_pub_1': {
      postId: 'post_pub_1', uid: 'u_me', visibility: 'public', text: 'BGC tempo done!',
      mediaType: 'none', mediaItems: [], kudosCount: 0, commentsCount: 0, repostsCount: 0,
      reactionCounts: {}, createdAt: '2026-12-03T01:00:00Z', updatedAt: '2026-12-03T01:00:00Z',
    },
  });
  const service = createCommunityService(store.db, null, { now: () => '2026-12-03T06:30:00+08:00' });

  // Reject pinning unowned badge
  await assert.rejects(
    service.execute('u_me', '/badges/pin', { requestId: 'req-pin-bad-unowned-1', badgeIds: ['b_unowned'] }),
    (err) => err.status === 403,
  );

  // Pin earned badges cleanly and sync to publicProfiles & leaderboardProfiles
  const pinRes = await service.execute('u_me', '/badges/pin', {
    requestId: 'req-pin-earned-123456',
    badgeIds: ['b2', 'b1'],
  });
  assert.deepEqual(pinRes.pinnedBadgeIds, ['b2', 'b1']);
  assert.equal(pinRes.pinnedBadges[0].name, 'Ten K Club');
  assert.equal(store.docs.get('publicProfiles/u_me').pinnedBadges.length, 2);
  assert.equal(store.docs.get('leaderboardProfiles/u_me').pinnedBadges.length, 2);

  // Send Lakas! cheer, then switch to Speed without incrementing kudosCount twice, then toggle Speed off
  const cheerLakas = await service.execute('u_cheer', '/social/post/kudos', {
    requestId: 'req-cheer-lakas-1234',
    postId: 'post_pub_1',
    reactionType: 'lakas',
  });
  assert.equal(cheerLakas.liked, true);
  assert.equal(cheerLakas.kudosCount, 1);
  assert.equal(cheerLakas.reactionType, 'lakas');
  assert.deepEqual(cheerLakas.reactionCounts, { lakas: 1 });

  const switchSpeed = await service.execute('u_cheer', '/social/post/kudos', {
    requestId: 'req-cheer-speed-1234',
    postId: 'post_pub_1',
    reactionType: 'speed',
  });
  assert.equal(switchSpeed.liked, true);
  assert.equal(switchSpeed.kudosCount, 1);
  assert.equal(switchSpeed.reactionType, 'speed');
  assert.deepEqual(switchSpeed.reactionCounts, { speed: 1 });

  const feed = await service.execute('u_cheer', '/social/feed', { mode: 'discover', limit: 10 });
  assert.equal(feed.posts[0].viewerReaction, 'speed');
  assert.equal(feed.posts[0].authorLevel, 3);
  assert.equal(feed.posts[0].authorRankTitle, 'Road Runner');

  const toggleOff = await service.execute('u_cheer', '/social/post/kudos', {
    requestId: 'req-cheer-off-123456',
    postId: 'post_pub_1',
    reactionType: 'speed',
  });
  assert.equal(toggleOff.liked, false);
  assert.equal(toggleOff.kudosCount, 0);
  assert.equal(toggleOff.reactionType, null);
  assert.deepEqual(toggleOff.reactionCounts, {});
});

test('leaderboard covers all 11 KM categories, Distance/Elevation boards, Open/Men/Women divisions, age groups, and lazy backfill', async () => {
  const store = createMockDb({
    'users/u_me': {
      uid: 'u_me',
      displayName: 'Pat Cruz',
      role: 'runner',
      approved: true,
      division: 'open',
      ageGroup: '30-39',
    },
    'userAccess/u_me': { status: 'active', scope: 'owned-assigned', raceIds: [], overrides: {} },
    // Legacy leaderboard doc without statsVersion (should trigger lazy recompute from recordedRuns)
    'leaderboardProfiles/u_me': {
      uid: 'u_me',
      displayName: 'Pat Cruz',
      division: 'open',
      leaderboardOptIn: true,
      level: 4,
      totalXp: 700,
      best5kPaceSec: 290,
      monthKey: '2026-12',
      monthXp: 150,
    },
    'recordedRuns/run_32k': {
      runId: 'run_32k',
      uid: 'u_me',
      privacy: 'public',
      verificationStatus: 'verified',
      pointCount: 180,
      distanceM: 32_150,
      movingTimeMs: 32_150 / 1000 * 305_000,
      avgPaceSecPerKm: 305,
      elevationGainM: 840,
      islandGroups: ['Mindanao'],
      fastestEfforts: { best1kPaceSec: 250, best5kPaceSec: 280, best10kPaceSec: 292, best21kPaceSec: 300, best42kPaceSec: null },
      startedAt: '2026-12-02T05:30:00+08:00',
    },
    'leaderboardProfiles/u_senior': {
      uid: 'u_senior',
      displayName: 'Mang Tomas',
      division: 'male',
      ageGroup: '60-69',
      leaderboardOptIn: true,
      statsVersion: 2,
      islandGroups: ['Luzon'],
      level: 8,
      totalXp: 3100,
      best50kPaceSec: 340,
      monthBest50kPaceSec: 340,
      totalDistanceM: 85_000,
      monthDistanceM: 50_000,
      totalElevationGainM: 1950,
      monthElevationGainM: 1200,
      monthKey: '2026-12',
      monthXp: 420,
    },
    'leaderboardProfiles/u_youth': {
      uid: 'u_youth',
      displayName: 'Kaye Santos',
      division: 'female',
      ageGroup: 'u18',
      leaderboardOptIn: true,
      statsVersion: 2,
      islandGroups: ['Visayas'],
      level: 5,
      totalXp: 1200,
      best3kPaceSec: 245,
      monthBest3kPaceSec: 245,
      best100kPaceSec: 390,
      totalDistanceM: 22_000,
      monthDistanceM: 22_000,
      totalElevationGainM: 410,
      monthElevationGainM: 410,
      monthKey: '2026-12',
      monthXp: 210,
    },
  });
  const service = createCommunityService(store.db, null, { now: () => '2026-12-03T08:00:00+08:00' });

  // 32K query triggers lazy backfill of u_me from recordedRuns
  const res32k = await service.execute('u_me', '/leaderboard/query', {
    board: 'fastest_km',
    category: '32k',
    timeframe: 'all_time',
    scope: 'all_ph',
    division: 'open',
    ageGroup: '30-39',
  });
  assert.equal(res32k.entries.length, 1);
  assert.equal(res32k.entries[0].uid, 'u_me');
  assert.equal(res32k.entries[0].ageGroup, '30-39');

  // 3K & 100K query filtered by u18
  const res3k = await service.execute('u_me', '/leaderboard/query', {
    board: 'fastest_km',
    category: '3k',
    timeframe: 'all_time',
    scope: 'all_ph',
    ageGroup: 'u18',
  });
  assert.deepEqual(res3k.entries.map((e) => e.uid), ['u_youth']);

  const res100k = await service.execute('u_me', '/leaderboard/query', {
    board: 'fastest_km',
    category: '100k',
    timeframe: 'all_time',
    scope: 'all_ph',
  });
  assert.deepEqual(res100k.entries.map((e) => e.uid), ['u_youth']);

  // Total Distance board ranks u_senior (85km) -> u_me (32.15km) -> u_youth (22km)
  const distBoard = await service.execute('u_me', '/leaderboard/query', {
    board: 'total_distance',
    timeframe: 'all_time',
    scope: 'all_ph',
  });
  assert.deepEqual(distBoard.entries.map((e) => e.uid), ['u_senior', 'u_me', 'u_youth']);
  assert.match(distBoard.entries[0].formattedMetric, /85\.0 km/);

  // Total Elevation board + ageGroup filter 60-69
  const elevBoard = await service.execute('u_me', '/leaderboard/query', {
    board: 'total_elevation',
    timeframe: 'month',
    scope: 'all_ph',
    ageGroup: '60-69',
  });
  assert.deepEqual(elevBoard.entries.map((e) => e.uid), ['u_senior']);
  assert.match(elevBoard.entries[0].formattedMetric, /1,200 m/);

  // Save ageGroup preference
  const prefRes = await service.execute('u_me', '/leaderboard/preferences', {
    requestId: 'req-pref-agegrp-1234',
    division: 'male',
    ageGroup: '40-49',
  });
  assert.equal(prefRes.division, 'male');
  assert.equal(prefRes.ageGroup, '40-49');
  assert.equal(store.docs.get('leaderboardProfiles/u_me').ageGroup, '40-49');
});

test('leaderboard query falls back gracefully when composite index is still building', async () => {
  const store = createMockDb({
    'users/u_me': { uid: 'u_me', displayName: 'Pat Cruz', role: 'runner', approved: true },
    'userAccess/u_me': { status: 'active', scope: 'owned-assigned', raceIds: [], overrides: {} },
    'leaderboardProfiles/u_me': {
      uid: 'u_me',
      displayName: 'Pat Cruz',
      division: 'open',
      ageGroup: '18-29',
      leaderboardOptIn: true,
      statsVersion: 2,
      best15kPaceSec: 295,
      monthKey: '2026-12',
    },
  });
  const baseCollection = store.db.collection.bind(store.db);
  store.db.collection = (name) => {
    const q = baseCollection(name);
    if (name !== 'leaderboardProfiles') return q;
    return {
      where(field, op, value) {
        const inner = q.where(field, op, value);
        const origOrderBy = inner.orderBy.bind(inner);
        inner.orderBy = (...args) => {
          const ordered = origOrderBy(...args);
          return {
            ...ordered,
            limit(n) {
              const limited = ordered.limit(n);
              return {
                ...limited,
                async get() {
                  const err = new Error('The query requires an index.');
                  err.code = 9;
                  throw err;
                },
              };
            },
          };
        };
        return inner;
      },
    };
  };

  const service = createCommunityService(store.db, null, { now: () => '2026-12-03T08:00:00+08:00' });
  const res = await service.execute('u_me', '/leaderboard/query', {
    board: 'fastest_km',
    category: '15k',
    timeframe: 'all_time',
    scope: 'all_ph',
  });
  assert.deepEqual(res.entries.map((e) => e.uid), ['u_me']);
});

test('syncOfficialRaceLeaderboards merges Marky Llandres across finalized races, handles linked vs unclaimed athletes, and skips DQ/review/freeSlot', async () => {
  const store = createMockDb({
    'users/u_admin': { uid: 'u_admin', displayName: 'Race Admin', role: 'admin', approved: true },
    'userAccess/u_admin': { status: 'active', scope: 'all', raceIds: [], overrides: {} },
    'users/u_runner': { uid: 'u_runner', displayName: 'Elena Reyes', role: 'runner', approved: true, division: 'female', ageGroup: '30-39', leaderboardOptIn: true },
    'userAccess/u_runner': { status: 'active', scope: 'owned-assigned', raceIds: [], overrides: {} },
    'users/u_optout': { uid: 'u_optout', displayName: 'Private Runner', role: 'runner', approved: true, leaderboardOptIn: false },
    'leaderboardProfiles/u_optout': { uid: 'u_optout', displayName: 'Private Runner', leaderboardOptIn: false },

    'races/race_persevere': {
      id: 'race_persevere',
      name: 'PERSEVERE RUN 2026',
      date: '2026-09-19',
      location: 'Malaybalay City, Bukidnon',
      completedAt: '2026-09-19T11:00:00+08:00',
      distances: [{ id: '10k', label: '10K Solo', km: 10 }],
    },
    'liveResults/race_persevere': {
      raceId: 'race_persevere',
      officialResults: [
        {
          bibNumber: '10-142',
          fullName: 'MARKY LLANDRES',
          distance: '10K Solo',
          rank: 1,
          overallRank: 1,
          finishTime: '00:36:55',
          chipTime: '00:36:55',
          timingMethod: 'chip',
        },
        {
          bibNumber: '10-200',
          fullName: 'Elena Reyes',
          distance: '10K Solo',
          rank: 2,
          overallRank: 2,
          finishTime: '00:42:10',
          chipTime: '00:42:10',
          timingMethod: 'chip',
        },
        {
          bibNumber: '10-901',
          fullName: 'Flagged Runner',
          distance: '10K Solo',
          rank: 3,
          finishTime: '00:30:00',
          disqualified: true,
        },
        {
          bibNumber: '10-902',
          fullName: 'Review Runner',
          distance: '10K Solo',
          rank: 4,
          finishTime: '00:31:00',
          finishReviewRequired: true,
        },
        {
          bibNumber: '10-903',
          fullName: 'Walkin Slot',
          distance: '10K Solo',
          rank: 5,
          finishTime: '00:32:00',
          isFreeSlot: true,
        },
        {
          bibNumber: '10-904',
          fullName: 'JUNE L. BASTIDA',
          distance: '10K Solo',
          rank: 6,
          finishTime: '00:46:10',
        },
      ],
    },
    'runners/race_persevere__10_904': {
      uid: 'free_race_persevere_904',
      raceId: 'race_persevere',
      fullName: 'JUNE L. BASTIDA',
      bibNumber: '10-904',
      distance: '10K Solo',
      gender: 'male',
      age: 34,
      isFreeSlot: true,
    },
    'runners/race_persevere__10_142': {
      uid: 'import_marky_1',
      raceId: 'race_persevere',
      fullName: 'MARKY LLANDRES',
      bibNumber: '10-142',
      distance: '10K Solo',
      gender: 'male',
      age: 20,
    },
    'runners/race_persevere__10_200': {
      uid: 'import_elena_claim',
      raceId: 'race_persevere',
      fullName: 'Elena Reyes',
      bibNumber: '10-200',
      distance: '10K Solo',
      gender: 'female',
      age: 32,
    },
    'runnerClaims/claim_elena_10_200': {
      uid: 'u_runner',
      raceId: 'race_persevere',
      bibNumber: '10-200',
      claimedAt: '2026-09-20T08:00:00Z',
    },
    'runners/race_persevere__10_999': {
      uid: 'u_optout',
      raceId: 'race_persevere',
      fullName: 'Private Runner',
      bibNumber: '10-999',
      distance: '10K Solo',
      gender: 'male',
      age: 29,
    },

    'races/race_sumilao': {
      id: 'race_sumilao',
      name: 'DABEST SUMILAO TRAIL RUN 2026',
      date: '2026-10-25',
      location: 'Sumilao, Bukidnon',
      completedAt: '2026-10-25T13:00:00+08:00',
      distances: [{ id: '18k', label: '18K Solo', km: 18 }],
    },
    'liveResults/race_sumilao': {
      raceId: 'race_sumilao',
      officialResults: [
        {
          bibNumber: '18-196',
          fullName: 'Marky Llandres',
          distance: '18K Solo',
          rank: 1,
          overallRank: 1,
          finishTime: '01:35:32',
          gunTime: '01:35:32',
          timingMethod: 'gun',
        },
        {
          bibNumber: '18-999',
          fullName: 'Private Runner',
          distance: '18K Solo',
          rank: 2,
          finishTime: '01:40:00',
        },
      ],
    },
    'runners/race_sumilao__18_196': {
      uid: 'import_marky_2',
      raceId: 'race_sumilao',
      fullName: 'Marky Llandres',
      bibNumber: '18-196',
      distance: '18K Solo',
      gender: 'male',
      age: 20,
    },
    'runners/race_sumilao__18_999': {
      uid: 'u_optout',
      raceId: 'race_sumilao',
      fullName: 'Private Runner',
      bibNumber: '18-999',
      distance: '18K Solo',
      gender: 'male',
      age: 29,
    },

    // Unfinalized race (no completedAt) must not appear
    'races/race_live_unfinished': {
      id: 'race_live_unfinished',
      name: 'LIVE UNFINISHED RUN',
      date: '2026-12-03',
      distances: [{ id: '5k', label: '5K', km: 5 }],
    },
    'liveResults/race_live_unfinished': {
      raceId: 'race_live_unfinished',
      officialResults: [
        { bibNumber: '5-001', fullName: 'Unfinished Sprinter', distance: '5K', rank: 1, finishTime: '00:15:00' },
      ],
    },
  });

  // First run-level query triggers lazy auto-sync because system/leaderboardSync is absent
  const service = createCommunityService(store.db, null, { now: () => '2026-12-03T10:00:00+08:00' });
  const res10k = await service.execute('u_runner', '/leaderboard/query', {
    board: 'fastest_km',
    category: '10k',
    timeframe: 'all_time',
    scope: 'all_ph',
  });

  const markyEntry = res10k.entries.find((e) => e.displayName.toUpperCase() === 'MARKY LLANDRES');
  assert.ok(markyEntry, 'Marky Llandres should appear on 10K fastest leaderboard');
  assert.equal(res10k.entries[0].uid, markyEntry.uid, 'Marky Llandres should rank #1 overall');
  assert.equal(markyEntry.division, 'male');
  assert.equal(markyEntry.ageGroup, '18-29');
  assert.deepEqual(markyEntry.islandGroups, ['Mindanao']);
  assert.equal(markyEntry.isOfficialAthlete, true);
  assert.equal(markyEntry.sourceType, 'official_race');
  assert.equal(markyEntry.verifiedRaceFinishes, 2);
  assert.equal(markyEntry.officialPodiums, 2);

  // Elena Reyes linked via runnerClaims should be ranked on u_runner without a duplicate official_ doc
  const elenaEntries = res10k.entries.filter((e) => e.displayName === 'Elena Reyes');
  assert.equal(elenaEntries.length, 1);
  assert.equal(elenaEntries[0].uid, 'u_runner');

  // Organizer-named Free Slot (free_ synthetic UID, isFreeSlot: true on runner doc) is ranked as an official athlete
  const namedFreeSlotEntry = res10k.entries.find((e) => e.displayName.toUpperCase() === 'JUNE L. BASTIDA');
  assert.ok(namedFreeSlotEntry, 'Named Free Slot should appear on official leaderboard');
  assert.equal(namedFreeSlotEntry.isOfficialAthlete, true);
  assert.ok(namedFreeSlotEntry.uid.startsWith('official_'), 'Synthetic free_ UID must map to an official athlete profile');

  // Disqualified, reviewRequired, freeSlot, opt-out, and unfinished race must not be ranked
  assert.equal(res10k.entries.some((e) => /Flagged|Review|Walkin|Private|Unfinished/i.test(e.displayName)), false);

  // 16K leaderboard picks up Marky's 18K official finish (2026 Sumilao Trail 18K)
  const res16k = await service.execute('u_runner', '/leaderboard/query', {
    board: 'fastest_km',
    category: '16k',
    timeframe: 'all_time',
    scope: 'all_ph',
  });
  assert.deepEqual(res16k.entries.map((e) => e.uid), [markyEntry.uid]);

  // Total distance merges 10km + 18km = 28.0 km for Marky
  const distBoard = await service.execute('u_runner', '/leaderboard/query', {
    board: 'total_distance',
    timeframe: 'all_time',
    scope: 'all_ph',
  });
  assert.equal(distBoard.entries[0].uid, markyEntry.uid);
  assert.match(distBoard.entries[0].formattedMetric, /28\.0 km/);

  // Non-admin runner cannot call /leaderboard/sync-official; admin can with idempotency
  await assert.rejects(
    () => service.execute('u_runner', '/leaderboard/sync-official', { requestId: 'req-sync-off-denied-1' }),
    (err) => err.status === 403,
  );
  const adminSync = await service.execute('u_admin', '/leaderboard/sync-official', {
    requestId: 'req-sync-off-admin-1234',
  });
  assert.ok(adminSync.syncedProfiles >= 2);
  const adminSyncReplay = await service.execute('u_admin', '/leaderboard/sync-official', {
    requestId: 'req-sync-off-admin-1234',
  });
  assert.deepEqual(adminSyncReplay, adminSync);
});
