import { test } from 'node:test';
import assert from 'node:assert/strict';

import { computeRunnerRewind } from '../src/lib/rewind/computeRunnerRewind.ts';
import type { AthleteProgression, BadgeDefinition, UserBadgeAward } from '../src/lib/badges/types.ts';
import type { RecordedRunSummary } from '../src/lib/runs/types.ts';

function makeRun(overrides: Partial<RecordedRunSummary> = {}): RecordedRunSummary {
  return {
    runId: 'run_1',
    uid: 'u_marky',
    mode: 'free',
    privacy: 'public',
    title: 'Morning BGC Tempo',
    startedAt: '2026-12-02T05:30:00+08:00',
    finishedAt: '2026-12-02T05:52:30+08:00',
    elapsedTimeMs: 1_350_000,
    movingTimeMs: 1_350_000,
    distanceM: 5000,
    elevationGainM: 42,
    elevationLossM: 40,
    caloriesKcal: 340,
    calorieEstimate: {
      totalKcal: 340,
      netKcal: 300,
      restingKcal: 40,
      weightKgUsed: 65,
      usedReferenceWeight: false,
      methodVersion: 'minetti2002-herrmann2024-v1',
    },
    avgPaceSecPerKm: 270,
    avgSpeedMps: 3.7,
    maxSpeedMps: 4.3,
    splits: [],
    fastestEfforts: {
      best1kPaceSec: 255,
      best5kPaceSec: 270,
      best10kPaceSec: null,
      best21kPaceSec: null,
      best42kPaceSec: null,
    },
    previewPolyline: [],
    islandGroups: ['Luzon'],
    homePrivacyTrimEnabled: true,
    trimmedHeadM: 0,
    trimmedTailM: 0,
    pointCount: 60,
    verificationStatus: 'verified',
    verificationFlags: [],
    createdAt: '2026-12-02T05:53:00+08:00',
    ...overrides,
  };
}

const sampleProgression: AthleteProgression = {
  uid: 'u_marky',
  totalXp: 1580,
  level: 6,
  currentLevelXp: 1500,
  nextLevelXp: 2100,
  rankTitle: 'Trail Blazer',
  badgesCount: 2,
  runStreakWeeks: 4,
  runStreakGraceRemaining: 1,
  updatedAt: '2026-12-03T06:00:00+08:00',
};

const sampleCatalog: BadgeDefinition[] = [
  {
    badgeId: 'ten_k_club',
    name: '10K Club',
    description: 'Run 10 km.',
    tier: 'epic',
    category: 'distance',
    artworkType: 'emblem',
    emblemId: 'trophy-crest',
    artworkUrl: '',
    borderStyle: 'ribbon-medal',
    primaryColor: '#10B981',
    secondaryColor: '#A3E635',
    animationEffect: 'shimmer-sweep',
    xpReward: 250,
    rule: { type: 'run_single_distance_km', threshold: 10 },
    hiddenUntilEarned: false,
    status: 'active',
    sortOrder: 20,
    createdAt: '2026-01-01T00:00:00Z',
    createdBy: 'system',
    updatedAt: '2026-01-01T00:00:00Z',
    updatedBy: 'system',
  },
];

const sampleAwards: UserBadgeAward[] = [
  {
    id: 'u_marky_ten_k_club',
    uid: 'u_marky',
    badgeId: 'ten_k_club',
    earnedAt: '2026-12-02T06:00:00+08:00',
    seenByUser: true,
    source: 'run',
    xpAwarded: 250,
    badgeName: '10K Club',
    tier: 'epic',
    category: 'distance',
  },
];

test('computeRunnerRewind aggregates verified runs only, identifies Dawn Pacer archetype, PH peak landmark, and builds non-empty slides', () => {
  const runs: RecordedRunSummary[] = [
    makeRun({
      runId: 'run_fast_5k',
      title: 'Marky Tempo 5K',
      startedAt: '2026-12-02T05:15:00+08:00',
      distanceM: 5000,
      avgPaceSecPerKm: 270,
      elevationGainM: 400,
      islandGroups: ['Luzon'],
    }),
    makeRun({
      runId: 'run_cebu_10k',
      title: 'Busay Ridge Climb',
      startedAt: '2026-12-01T05:45:00+08:00',
      movingTimeMs: 3_000_000,
      distanceM: 10_000,
      avgPaceSecPerKm: 300,
      elevationGainM: 720,
      fastestEfforts: {
        best1kPaceSec: 272,
        best5kPaceSec: 290,
        best10kPaceSec: 300,
        best21kPaceSec: null,
        best42kPaceSec: null,
      },
      islandGroups: ['Visayas'],
    }),
    makeRun({
      runId: 'run_flagged_ignored',
      distanceM: 50_000,
      avgPaceSecPerKm: 90,
      verificationStatus: 'flagged',
    }),
  ];

  const rewind = computeRunnerRewind({
    runs,
    progression: sampleProgression,
    awards: sampleAwards,
    badges: sampleCatalog,
    timeframe: 'month',
    nowIso: '2026-12-03T08:00:00+08:00',
  });

  assert.equal(rewind.totalRuns, 2);
  assert.equal(rewind.totalDistanceKm, 15);
  assert.equal(rewind.totalElevationM, 1120);
  assert.equal(rewind.runningArchetype, 'Dawn Pacer');
  assert.equal(rewind.fastest1kPaceSec, 255);
  assert.equal(rewind.fastest5kPaceSec, 270);
  assert.equal(rewind.longestRunKm, 10);
  assert.equal(rewind.highestXpRun?.runId, 'run_cebu_10k');
  assert.deepEqual(rewind.islandGroupsExplored, ['Luzon', 'Visayas']);
  assert.equal(rewind.elevationLandmark?.name, 'Mt. Makiling');
  assert.equal(rewind.rarestTier, 'epic');
  assert.ok(rewind.slides.length >= 3);

  const emptyRewind = computeRunnerRewind({
    runs: [],
    progression: sampleProgression,
    awards: [],
    badges: sampleCatalog,
    timeframe: 'month',
    nowIso: '2026-12-03T08:00:00+08:00',
  });
  assert.equal(emptyRewind.totalRuns, 0);
  assert.equal(emptyRewind.slides.length, 1);
  assert.equal(emptyRewind.slides[0].id, 'prestige');
});
