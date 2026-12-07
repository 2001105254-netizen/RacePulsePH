import test from 'node:test';
import assert from 'node:assert/strict';
import { computeResults } from '../src/lib/timing';
import { groupRankingFolders, filterPublicLeaderboardByAgeCategory } from '../src/lib/rankingFolders';
import { buildRankingsCsv } from '../src/lib/rankingsReport';
import { groupRunnersForReport } from '../src/lib/runnerReport';
import type { AgeCategory, Checkpoint, ChipRead, PublicLeaderboardEntry, Race, RunnerProfile } from '../src/types';

const CHECKPOINTS: Checkpoint[] = [
  { id: 'start', label: 'Start', order: 0, type: 'start' },
  { id: 'finish', label: 'Finish', order: 1, type: 'finish' },
];

const AGE_CATEGORIES: AgeCategory[] = [
  { id: 'm-18-29', label: 'Male 18-29', gender: 'male', minAge: 18, maxAge: 29 },
  { id: 'm-30-39', label: 'Male 30-39', gender: 'male', minAge: 30, maxAge: 39 },
  { id: 'f-18-29', label: 'Female 18-29', gender: 'female', minAge: 18, maxAge: 29 },
  { id: 'f-30-39', label: 'Female 30-39', gender: 'female', minAge: 30, maxAge: 39 },
];

function makeRunner(bib: string, distance: string, gender: 'male' | 'female', age: number, extra: Partial<RunnerProfile> = {}): RunnerProfile {
  return {
    uid: `u_${bib}`,
    raceId: 'race_age',
    fullName: `Runner ${bib}`,
    bibNumber: bib,
    distance,
    entryCategory: 'solo',
    gender,
    age,
    createdAt: '2026-12-01T00:00:00.000Z',
    ...extra,
  };
}

function makeFinish(id: string, bibNumber: string, min: number): ChipRead {
  const ts = new Date(Date.parse('2026-12-06T06:00:00.000Z') + min * 60_000).toISOString();
  return {
    id,
    raceId: 'race_age',
    bibNumber,
    checkpointId: 'finish',
    timestamp: ts,
    source: 'rfid-bridge',
    recordedBy: 'op1',
    createdAt: ts,
  };
}

test('ageNotProvided runners are excluded from age categories in rankings and roster reports', () => {
  const runners = [
    makeRunner('10-01', '10K', 'male', 22), // 1st overall (excluded from age award)
    makeRunner('10-02', '10K', 'male', 24), // 2nd overall (excluded)
    makeRunner('10-03', '10K', 'male', 26), // 3rd overall (excluded)
    makeRunner('10-04', '10K', 'male', 18, { ageNotProvided: true }), // MUST NOT be placed in Male 18-29!
    makeRunner('10-05', '10K', 'male', 25), // 1st Male 18-29
    makeRunner('10-06', '10K', 'male', 34), // 1st Male 30-39
  ];
  const reads = [
    makeFinish('f1', '10-01', 40),
    makeFinish('f2', '10-02', 41),
    makeFinish('f3', '10-03', 42),
    makeFinish('f4', '10-04', 43),
    makeFinish('f5', '10-05', 44),
    makeFinish('f6', '10-06', 45),
  ];

  const results = computeResults(CHECKPOINTS, reads, runners, AGE_CATEGORIES, {
    waveStartTimes: { '10K Solo': '2026-12-06T06:00:00.000Z' },
  });

  const r04 = results.find((r) => r.bibNumber === '10-04')!;
  const r05 = results.find((r) => r.bibNumber === '10-05')!;
  const r06 = results.find((r) => r.bibNumber === '10-06')!;
  assert.equal(r04.categoryLabel, undefined);
  assert.equal(r04.categoryRank, undefined);
  assert.equal(r05.categoryLabel, 'Male 18-29');
  assert.equal(r05.categoryRank, 1);
  assert.equal(r06.categoryLabel, 'Male 30-39');
  assert.equal(r06.categoryRank, 1);

  const reportGroups = groupRunnersForReport(runners, AGE_CATEGORIES);
  const unclassified = reportGroups.find((g) => g.categoryLabel === 'Unclassified');
  assert.ok(unclassified?.runners.some((r) => r.bibNumber === '10-04'));
  const m18Group = reportGroups.find((g) => g.categoryLabel === 'Male 18-29');
  assert.equal(m18Group?.runners.some((r) => r.bibNumber === '10-04'), false);
});

test('groupRankingFolders filters by distance and ageCategoryFilter and buildRankingsCsv includes Age Category columns', () => {
  const race: Pick<Race, 'name' | 'femaleOverallRankOverrides'> = {
    name: 'Asturias Trail Quest',
  };
  const runners = [
    makeRunner('5-01', '5K', 'male', 21),
    makeRunner('5-02', '5K', 'male', 22),
    makeRunner('5-03', '5K', 'male', 23),
    makeRunner('5-04', '5K', 'male', 25), // Male 18-29 #1
    makeRunner('10-01', '10K', 'male', 21),
    makeRunner('10-02', '10K', 'male', 22),
    makeRunner('10-03', '10K', 'male', 23),
    makeRunner('10-04', '10K', 'male', 35), // Male 30-39 #1
    makeRunner('10-05', '10K', 'male', 27), // Male 18-29 #1
  ];
  const reads = [
    makeFinish('a1', '5-01', 20),
    makeFinish('a2', '5-02', 21),
    makeFinish('a3', '5-03', 22),
    makeFinish('a4', '5-04', 24),
    makeFinish('b1', '10-01', 40),
    makeFinish('b2', '10-02', 41),
    makeFinish('b3', '10-03', 42),
    makeFinish('b4', '10-04', 44),
    makeFinish('b5', '10-05', 45),
  ];

  const results = computeResults(CHECKPOINTS, reads, runners, AGE_CATEGORIES, {
    waveStartTimes: {
      '5K Solo': '2026-12-06T06:00:00.000Z',
      '10K Solo': '2026-12-06T06:00:00.000Z',
    },
  });

  const filtered = groupRankingFolders(results, '', race, {
    distanceFilter: '10K',
    ageCategoryFilter: 'Male 30-39',
  });
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].distance, '10K');
  assert.equal(filtered[0].subcategories.length, 1);
  assert.equal(filtered[0].subcategories[0].ranking, 'age');
  assert.deepEqual(filtered[0].subcategories[0].results.map((r) => r.bibNumber), ['10-04']);

  const csv = buildRankingsCsv(results, { distanceFilter: '10K', ageCategoryFilter: 'Male 30-39' });
  const lines = csv.trim().split('\n');
  assert.equal(lines.length, 2);
  assert.match(lines[0], /Age Category/);
  assert.match(lines[0], /Category Rank/);
  assert.match(lines[1], /10-04/);
  assert.match(lines[1], /Male 30-39/);
});

test('filterPublicLeaderboardByAgeCategory sorts by categoryRank and separates distances numerically', () => {
  const entries: PublicLeaderboardEntry[] = [
    { bibNumber: '10-09', fullName: 'Late 10K', distance: '10K Solo', rank: 9, overallRank: 9, categoryLabel: 'Male 30-39', categoryRank: 2, finishTime: '00:52:00' },
    { bibNumber: '5-05', fullName: 'Fast 5K', distance: '5K Solo', rank: 5, overallRank: 5, categoryLabel: 'Male 30-39', categoryRank: 1, finishTime: '00:25:00' },
    { bibNumber: '10-06', fullName: 'Fast 10K', distance: '10K Solo', rank: 6, overallRank: 6, categoryLabel: 'Male 30-39', categoryRank: 1, finishTime: '00:48:00' },
    { bibNumber: '10-01', fullName: 'Overall 1', distance: '10K Solo', rank: 1, overallRank: 1, finishTime: '00:39:00' },
  ];

  const byAge = filterPublicLeaderboardByAgeCategory(entries, {
    distance: 'all',
    categoryLabel: 'Male 30-39',
  });
  // Numeric distance order: 5K Solo first, then 10K Solo sorted by categoryRank (1 before 2)
  assert.deepEqual(byAge.map((e) => e.bibNumber), ['5-05', '10-06', '10-09']);
});
