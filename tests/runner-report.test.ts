import test from 'node:test';
import assert from 'node:assert/strict';
import type { RunnerProfile } from '../src/types.ts';
import {
  parseRosterTimestampMs,
  formatRosterRegistrationDate,
  formatRunnerRosterPdfName,
  groupRunnersForReport,
  sortRosterRunners,
  groupRunnersByDistance,
} from '../src/lib/runnerReport.ts';

function makeRunner(overrides: Partial<RunnerProfile> & { uid: string; bibNumber: string; fullName: string }): RunnerProfile {
  return {
    raceId: 'race-1',
    distance: '10K',
    gender: 'male',
    age: 30,
    createdAt: '2026-11-20T08:00:00.000Z',
    ...overrides,
  };
}

test('parseRosterTimestampMs parses ISO strings, numbers, and Firestore-like timestamps', () => {
  const iso = '2026-11-24T08:30:00.000Z';
  assert.equal(parseRosterTimestampMs(iso), Date.parse(iso));
  assert.equal(parseRosterTimestampMs(1700000000000), 1700000000000);
  assert.equal(parseRosterTimestampMs({ toMillis: () => 1700000000123 }), 1700000000123);
  assert.equal(parseRosterTimestampMs({ seconds: 1700000000, nanoseconds: 500_000_000 }), 1700000000500);

  assert.equal(parseRosterTimestampMs(''), null);
  assert.equal(parseRosterTimestampMs('not-a-date'), null);
  assert.equal(parseRosterTimestampMs(undefined), null);
  assert.equal(parseRosterTimestampMs(null), null);
  assert.equal(parseRosterTimestampMs(Number.NaN), null);
});

test('formatRosterRegistrationDate formats valid timestamps and avoids em dash on missing values', () => {
  assert.equal(formatRosterRegistrationDate('2026-11-24T08:30:00.000Z'), 'Nov 24, 2026');
  assert.equal(formatRosterRegistrationDate(''), 'No date');
  assert.equal(formatRosterRegistrationDate('invalid'), 'No date');
  assert.equal(formatRosterRegistrationDate(undefined), 'No date');
  assert.equal(formatRosterRegistrationDate(null), 'No date');
});

test('sortRosterRunners sorts by bib, alphabetical, and date in asc/desc without mutating input', () => {
  const runners: RunnerProfile[] = [
    makeRunner({ uid: 'u-3', bibNumber: '10-010', fullName: '  lorenzo villanueva', createdAt: '2026-11-22T10:00:00.000Z' }),
    makeRunner({ uid: 'u-1', bibNumber: '2', fullName: 'ARC DE NIKKO S. RAPADA', createdAt: '2026-11-24T09:00:00.000Z' }),
    makeRunner({ uid: 'u-4', bibNumber: '10-002', fullName: 'Marivic Blanquera', createdAt: '' }),
    makeRunner({ uid: 'u-2', bibNumber: '10-001', fullName: 'marivic blanquera', createdAt: '2026-11-21T07:00:00.000Z' }),
    makeRunner({ uid: 'u-5', bibNumber: '10', fullName: 'Bobby Kent Adaya', createdAt: '2026-11-23T12:00:00.000Z' }),
  ];
  const originalOrder = runners.map((r) => r.uid);

  const bibAsc = sortRosterRunners(runners);
  assert.deepEqual(
    bibAsc.map((r) => r.bibNumber),
    ['2', '10', '10-001', '10-002', '10-010'],
  );
  assert.deepEqual(runners.map((r) => r.uid), originalOrder);

  const bibDesc = sortRosterRunners(runners, { sortBy: 'bib', sortDirection: 'desc' });
  assert.deepEqual(
    bibDesc.map((r) => r.bibNumber),
    ['10-010', '10-002', '10-001', '10', '2'],
  );

  const alphaAsc = sortRosterRunners(runners, { sortBy: 'alphabetical', sortDirection: 'asc' });
  assert.deepEqual(
    alphaAsc.map((r) => `${r.fullName.trim().toLowerCase()}:${r.bibNumber}`),
    [
      'arc de nikko s. rapada:2',
      'bobby kent adaya:10',
      'lorenzo villanueva:10-010',
      'marivic blanquera:10-001',
      'marivic blanquera:10-002',
    ],
  );

  const alphaDesc = sortRosterRunners(runners, { sortBy: 'alphabetical', sortDirection: 'desc' });
  assert.deepEqual(
    alphaDesc.map((r) => `${r.fullName.trim().toLowerCase()}:${r.bibNumber}`),
    [
      'marivic blanquera:10-001',
      'marivic blanquera:10-002',
      'lorenzo villanueva:10-010',
      'bobby kent adaya:10',
      'arc de nikko s. rapada:2',
    ],
  );

  const dateAsc = sortRosterRunners(runners, { sortBy: 'date', sortDirection: 'asc' });
  assert.deepEqual(
    dateAsc.map((r) => r.uid),
    ['u-2', 'u-3', 'u-5', 'u-1', 'u-4'],
  );

  const dateDesc = sortRosterRunners(runners, { sortBy: 'date', sortDirection: 'desc' });
  assert.deepEqual(
    dateDesc.map((r) => r.uid),
    ['u-1', 'u-5', 'u-3', 'u-2', 'u-4'],
  );
});

test('groupRunnersByDistance orders distances naturally and applies sort options within each group', () => {
  const runners: RunnerProfile[] = [
    makeRunner({ uid: 'r1', distance: '21K', bibNumber: '21-002', fullName: 'Frances Mae Minoza', createdAt: '2026-11-22T08:00:00.000Z' }),
    makeRunner({ uid: 'r2', distance: '21K', bibNumber: '21-001', fullName: 'Nova Mae Robinson', createdAt: '2026-11-25T08:00:00.000Z' }),
    makeRunner({ uid: 'r3', distance: '42K', bibNumber: '42-001', fullName: 'Zedric Cruz', createdAt: '2026-11-20T08:00:00.000Z' }),
    makeRunner({ uid: 'r4', distance: '5K', bibNumber: '5-001', fullName: 'Ana Santos', createdAt: '2026-11-19T08:00:00.000Z' }),
    makeRunner({ uid: 'r5', distance: '10K', bibNumber: '10-002', fullName: 'Marivic Blanquera', createdAt: '2026-11-21T08:00:00.000Z' }),
    makeRunner({ uid: 'r6', distance: '10K', bibNumber: '10-001', fullName: 'Arc De Nikko S. Rapada', createdAt: '2026-11-24T08:00:00.000Z' }),
  ];

  const defaultGroups = groupRunnersByDistance(runners);
  assert.deepEqual(
    defaultGroups.map((g) => g.distance),
    ['5K Solo', '10K Solo', '21K Solo', '42K Solo'],
  );
  assert.deepEqual(defaultGroups[1].runners.map((r) => r.bibNumber), ['10-001', '10-002']);

  const alphaDescGroups = groupRunnersByDistance(runners, { sortBy: 'alphabetical', sortDirection: 'desc' });
  assert.deepEqual(alphaDescGroups[1].runners.map((r) => r.fullName), ['Marivic Blanquera', 'Arc De Nikko S. Rapada']);
  assert.deepEqual(alphaDescGroups[2].runners.map((r) => r.fullName), ['Nova Mae Robinson', 'Frances Mae Minoza']);

  const dateDescGroups = groupRunnersByDistance(runners, { sortBy: 'date', sortDirection: 'desc' });
  assert.deepEqual(dateDescGroups[1].runners.map((r) => r.bibNumber), ['10-001', '10-002']);
  assert.deepEqual(dateDescGroups[2].runners.map((r) => r.bibNumber), ['21-001', '21-002']);
});

test('formatRunnerRosterPdfName and groupRunnersForReport sort solo runners by last name first', () => {
  const runners: RunnerProfile[] = [
    makeRunner({ uid: 'r1', bibNumber: '10-001', fullName: 'ZEDRIC CRUZ', firstName: 'ZEDRIC', lastName: 'CRUZ' }),
    makeRunner({ uid: 'r2', bibNumber: '10-002', fullName: 'MARIVIC S. BLANQUERA', firstName: 'MARIVIC', middleInitial: 'S', lastName: 'BLANQUERA' }),
    makeRunner({ uid: 'r3', bibNumber: '10-003', fullName: 'BOBBY KENT ADAYA JR.' }),
    makeRunner({ uid: 'r4', bibNumber: '10-004', fullName: 'ANA SANTOS' }),
  ];

  assert.equal(formatRunnerRosterPdfName(runners[0]), 'CRUZ, ZEDRIC');
  assert.equal(formatRunnerRosterPdfName(runners[1]), 'BLANQUERA, MARIVIC S.');
  assert.equal(formatRunnerRosterPdfName(runners[2]), 'ADAYA, BOBBY KENT JR.');
  assert.equal(formatRunnerRosterPdfName(runners[3]), 'SANTOS, ANA');

  const groups = groupRunnersForReport(runners, []);
  assert.equal(groups.length, 1);
  assert.deepEqual(
    groups[0].runners.map((r) => formatRunnerRosterPdfName(r)),
    ['ADAYA, BOBBY KENT JR.', 'BLANQUERA, MARIVIC S.', 'CRUZ, ZEDRIC', 'SANTOS, ANA'],
  );
});
