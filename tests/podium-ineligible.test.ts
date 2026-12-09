import test from 'node:test';
import assert from 'node:assert/strict';
import type { AgeCategory, ChipRead, Race, RunnerProfile } from '../src/types.ts';
import { computeResults } from '../src/lib/timing.ts';
import { buildPublicLiveResultsSnapshot } from '../src/lib/liveResultsPayload.ts';
import { groupRankingFolders } from '../src/lib/rankingFolders.ts';
import {
  createFinisherCertificate,
  evaluateCertificateEligibility,
} from '../src/lib/finisherCertificate.ts';

const CHECKPOINTS = [
  { id: 'start', label: 'Start', order: 0, type: 'start' as const },
  { id: 'finish', label: 'Finish', order: 1, type: 'finish' as const },
];

const AGE_CATEGORIES: AgeCategory[] = [
  { id: 'm4049', label: 'Male 40-49', gender: 'male', minAge: 40, maxAge: 49 },
];

const BASE_RACE: Race = {
  id: 'race_sub_test',
  name: 'Asturias Trail Quest',
  date: '2026-12-06',
  checkpoints: CHECKPOINTS,
  ageCategories: AGE_CATEGORIES,
  distances: [{ id: 'd30', label: '30K', km: 30, price: 2500 }],
  entryCategories: ['solo'],
  inclusions: [],
  createdBy: 'org_1',
  createdAt: '2026-11-01T00:00:00.000Z',
  waveStartTimes: { '30K Solo': '2026-12-05T18:00:00.000Z' },
  completedAt: '2026-12-06T04:43:35.432Z',
  oldestRunnerAwardEnabled: true,
  podiumIneligibleBibs: {
    '30-136': 'Not eligible for podium since he is a sub-runner',
  },
};

function makeRunner(bibNumber: string, fullName: string, age: number): RunnerProfile {
  return {
    uid: `u_${bibNumber}`,
    raceId: BASE_RACE.id,
    fullName,
    bibNumber,
    distance: '30K',
    entryCategory: 'solo',
    gender: 'male',
    age,
    createdAt: '2026-11-01T00:00:00.000Z',
  };
}

function makeFinish(bibNumber: string, timestamp: string): ChipRead {
  return {
    id: `fin_${bibNumber}`,
    raceId: BASE_RACE.id,
    bibNumber,
    checkpointId: 'finish',
    timestamp,
    source: 'manual',
    recordedBy: 'org_1',
    createdAt: timestamp,
  };
}

test('podiumIneligibleBibs keeps runner in official results without affecting overall, category, or special podiums', async () => {
  const runners = [
    makeRunner('30-001', 'FAST OVERALL 1', 25),
    makeRunner('30-002', 'FAST OVERALL 2', 26),
    makeRunner('30-003', 'FAST OVERALL 3', 27),
    makeRunner('30-040', 'COMPETITIVE FOURTH', 35),
    // Sub-runner finishes faster than Male 40-49 #1 AND is older (age 60)
    makeRunner('30-136', 'IVAN M. ALCUINO', 60),
    makeRunner('30-130', 'MARC SAVARY DE BEAUREGARD', 45),
    makeRunner('30-092', 'JOSELITO OFRIL', 44),
  ];

  const reads = [
    makeFinish('30-001', '2026-12-05T21:30:00.000Z'), // 03:30:00 -> #1
    makeFinish('30-002', '2026-12-05T21:40:00.000Z'), // 03:40:00 -> #2
    makeFinish('30-003', '2026-12-05T21:50:00.000Z'), // 03:50:00 -> #3
    makeFinish('30-040', '2026-12-05T22:22:13.000Z'), // 04:22:13 -> #4
    makeFinish('30-136', '2026-12-05T22:22:41.000Z'), // 04:22:41 -> sub-runner (unranked)
    makeFinish('30-130', '2026-12-05T22:39:36.000Z'), // 04:39:36 -> #5, Male 40-49 #1, Oldest Male
    makeFinish('30-092', '2026-12-05T23:25:45.000Z'), // 05:25:45 -> #6, Male 40-49 #2
  ];

  const results = computeResults(CHECKPOINTS, reads, runners, AGE_CATEGORIES, BASE_RACE);
  const sub = results.find((r) => r.bibNumber === '30-136')!;
  const marc = results.find((r) => r.bibNumber === '30-130')!;
  const joselito = results.find((r) => r.bibNumber === '30-092')!;

  // Sub-runner keeps official finish time and reason, but takes zero competitive ranks or awards
  assert.equal(sub.podiumIneligible, true);
  assert.equal(sub.podiumIneligibleReason, 'Not eligible for podium since he is a sub-runner');
  assert.equal(sub.finishTime, '04:22:4100000');
  assert.equal(sub.rank, undefined);
  assert.equal(sub.overallRank, undefined);
  assert.equal(sub.categoryRank, undefined);
  assert.equal(sub.categoryLabel, undefined);
  assert.equal(sub.specialAgeAwards, undefined);

  // Competitive runners keep exact unaffected ranks and awards
  assert.equal(marc.overallRank, 5);
  assert.equal(marc.categoryLabel, 'Male 40-49');
  assert.equal(marc.categoryRank, 1);
  assert.deepEqual(marc.specialAgeAwards, ['Oldest Runner · Male']);
  assert.equal(joselito.overallRank, 6);
  assert.equal(joselito.categoryRank, 2);

  // Live results snapshot: excluded from leaders, included in officialResults in chronological order, not DNF
  const snapshot = buildPublicLiveResultsSnapshot({
    race: BASE_RACE,
    runnerProfiles: runners,
    chipReads: reads,
    results,
    updatedAt: '2026-12-07T07:00:00.000Z',
    completed: true,
    canPublishTiming: true,
    hasWaveStarted: true,
  });

  assert.equal(snapshot.leaders.some((e) => e.bibNumber === '30-136'), false);
  assert.equal(snapshot.dnfResults ?? undefined, undefined);
  assert.equal(snapshot.totalFinished, 7);
  assert.deepEqual(
    snapshot.officialResults.map((e) => e.bibNumber),
    ['30-001', '30-002', '30-003', '30-040', '30-136', '30-130', '30-092'],
  );
  const pubSub = snapshot.officialResults.find((e) => e.bibNumber === '30-136')!;
  assert.equal(pubSub.podiumIneligible, true);
  assert.equal(pubSub.podiumIneligibleReason, 'Not eligible for podium since he is a sub-runner');
  assert.equal(pubSub.rank, 0);
  assert.equal(pubSub.overallRank, undefined);
  assert.equal(pubSub.categoryRank, undefined);

  // Ranking folders: visible in overall list, excluded from Male Overall, Age Category, and Special Awards
  const folders = groupRankingFolders(results, '', BASE_RACE);
  const f30 = folders.find((f) => f.distance === '30K')!;
  const overallSub = f30.subcategories.find((s) => s.ranking === 'overall')!;
  const maleSub = f30.subcategories.find((s) => s.ranking === 'male-overall')!;
  const ageSub = f30.subcategories.find((s) => s.ranking === 'age')!;
  const specialSub = f30.subcategories.find((s) => s.ranking === 'special')!;

  assert.equal(overallSub.results.some((r) => r.bibNumber === '30-136'), true);
  assert.equal(maleSub.results.some((r) => r.bibNumber === '30-136'), false);
  assert.equal(ageSub.results.some((r) => r.bibNumber === '30-136'), false);
  assert.equal(specialSub.results.some((r) => r.bibNumber === '30-136'), false);

  // Certificate eligibility & PDF generation still work cleanly for sub-runner
  const certEval = evaluateCertificateEligibility(BASE_RACE, sub.runnerProfile, sub);
  assert.equal(certEval.eligible, true);
  assert.equal(certEval.isDnf, false);
  const pdf = await createFinisherCertificate(BASE_RACE, sub.runnerProfile!, sub, { logoDataUrl: null });
  assert.ok(pdf);
});
