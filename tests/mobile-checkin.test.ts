import test from 'node:test';
import assert from 'node:assert/strict';
import type { ChipRead, Race, RunnerProfile } from '../src/types.ts';
import {
  DEFAULT_CHECKIN_KIT_MODE,
  buildCheckInCsv,
  buildCheckInReadMap,
  buildCheckInRosterGroups,
  buildDistanceCheckInSummaries,
  checkInKitModeStorageKey,
  countKitClaimed,
  isRunnerKitClaimed,
  readCheckInKitMode,
  resolveRunnerDetailNameParts,
  shouldClaimKitWithCheckIn,
  writeCheckInKitMode,
} from '../src/lib/mobileCheckIn.ts';

function makeRunner(
  overrides: Partial<RunnerProfile> & { uid: string; bibNumber: string; fullName: string },
): RunnerProfile {
  return {
    raceId: 'race-1',
    distance: '5K',
    gender: 'male',
    age: 28,
    createdAt: '2026-11-20T08:00:00.000Z',
    ...overrides,
  };
}

function makeRead(
  overrides: Partial<ChipRead> & { id: string; bibNumber: string; checkpointId: string; timestamp: string },
): ChipRead {
  return {
    raceId: 'race-1',
    source: 'manual',
    recordedBy: 'staff-1',
    createdAt: overrides.timestamp,
    ...overrides,
  };
}

const raceDistances: Race['distances'] = [
  { id: 'd-5k', km: 5, label: '5K', price: 500 },
  { id: 'd-10k', km: 10, label: '10K', price: 750 },
  { id: 'd-21k', km: 21, label: '21K', price: 1200 },
];

test('buildCheckInReadMap filters to check-in checkpoint, normalizes bibs, and keeps latest read', () => {
  const reads: ChipRead[] = [
    makeRead({ id: 'r-start', bibNumber: '5-001', checkpointId: 'cp-start', timestamp: '2026-11-30T05:30:00.000Z' }),
    makeRead({ id: 'r-early', bibNumber: ' 5-001 ', checkpointId: 'cp-checkin', timestamp: '2026-11-30T04:10:00.000Z' }),
    makeRead({ id: 'r-late', bibNumber: '5-001', checkpointId: 'cp-checkin', timestamp: '2026-11-30T04:25:00.000Z' }),
    makeRead({ id: 'r-case', bibNumber: 'ab-12', checkpointId: 'cp-checkin', timestamp: '2026-11-30T04:15:00.000Z' }),
  ];

  const map = buildCheckInReadMap(reads, 'cp-checkin');
  assert.equal(map.size, 2);
  assert.equal(map.get('5-001')?.id, 'r-late');
  assert.equal(map.get('AB-12')?.id, 'r-case');

  const empty = buildCheckInReadMap(reads, undefined);
  assert.equal(empty.size, 0);
});

test('buildDistanceCheckInSummaries computes per-distance counts, orders by raceDistances km, and ignores orphan reads', () => {
  const runners: RunnerProfile[] = [
    makeRunner({ uid: 'u-1', bibNumber: '21-002', fullName: 'Runner 21A', distance: '21K' }),
    makeRunner({ uid: 'u-2', bibNumber: '5-001', fullName: 'Runner 5A', distance: '5K' }),
    makeRunner({ uid: 'u-3', bibNumber: '5-002', fullName: 'Runner 5B', distance: '5K' }),
    makeRunner({ uid: 'u-4', bibNumber: '10-001', fullName: 'Runner 10A', distance: '10K' }),
    makeRunner({ uid: 'u-5', bibNumber: '99-001', fullName: 'Runner NoDist', distance: '' }),
  ];

  const reads: ChipRead[] = [
    makeRead({ id: 'r-1', bibNumber: '5-001', checkpointId: 'cp-checkin', timestamp: '2026-11-30T04:00:00.000Z' }),
    makeRead({ id: 'r-2', bibNumber: '10-001', checkpointId: 'cp-checkin', timestamp: '2026-11-30T04:05:00.000Z' }),
    makeRead({ id: 'r-orphan', bibNumber: '5-999', checkpointId: 'cp-checkin', timestamp: '2026-11-30T04:06:00.000Z' }),
  ];

  const map = buildCheckInReadMap(reads, 'cp-checkin');
  const summaries = buildDistanceCheckInSummaries(runners, map, raceDistances);

  assert.deepEqual(
    summaries.map((s) => s.distance),
    ['5K', '10K', '21K', 'Unspecified'],
  );
  assert.deepEqual(summaries[0], {
    distance: '5K',
    total: 2,
    checkedIn: 1,
    notCheckedIn: 1,
    progressPct: 50,
  });
  assert.deepEqual(summaries[1], {
    distance: '10K',
    total: 1,
    checkedIn: 1,
    notCheckedIn: 0,
    progressPct: 100,
  });
  assert.deepEqual(summaries[2], {
    distance: '21K',
    total: 1,
    checkedIn: 0,
    notCheckedIn: 1,
    progressPct: 0,
  });
  assert.deepEqual(summaries[3], {
    distance: 'Unspecified',
    total: 1,
    checkedIn: 0,
    notCheckedIn: 1,
    progressPct: 0,
  });
});

test('buildCheckInRosterGroups filters by distance and status, preserves group counts, and sorts bibs numerically', () => {
  const runners: RunnerProfile[] = [
    makeRunner({ uid: 'u-10', bibNumber: '5-10', fullName: 'Ten', distance: '5K' }),
    makeRunner({ uid: 'u-2', bibNumber: '5-2', fullName: 'Two', distance: '5K' }),
    makeRunner({ uid: 'u-1', bibNumber: '5-1', fullName: 'One', distance: '5K' }),
    makeRunner({ uid: 'u-21', bibNumber: '10-1', fullName: 'TenK One', distance: '10K' }),
  ];

  const reads: ChipRead[] = [
    makeRead({ id: 'r-5-1', bibNumber: '5-1', checkpointId: 'cp-checkin', timestamp: '2026-11-30T04:01:00.000Z' }),
    makeRead({ id: 'r-10-1', bibNumber: '10-1', checkpointId: 'cp-checkin', timestamp: '2026-11-30T04:02:00.000Z' }),
  ];

  const checkInReadByBib = buildCheckInReadMap(reads, 'cp-checkin');

  const notCheckedInAll = buildCheckInRosterGroups({
    runners,
    checkInReadByBib,
    distanceFilter: 'all',
    statusFilter: 'not-checked-in',
    raceDistances,
  });

  // 10K is fully checked in, so it is omitted when filtering to not-checked-in.
  assert.equal(notCheckedInAll.length, 1);
  assert.equal(notCheckedInAll[0].distance, '5K');
  assert.equal(notCheckedInAll[0].total, 3);
  assert.equal(notCheckedInAll[0].checkedIn, 1);
  assert.equal(notCheckedInAll[0].notCheckedIn, 2);
  assert.deepEqual(
    notCheckedInAll[0].entries.map((entry) => entry.runner.bibNumber),
    ['5-2', '5-10'],
  );
  assert.ok(notCheckedInAll[0].entries.every((entry) => !entry.checkedIn));

  const checkedIn5k = buildCheckInRosterGroups({
    runners,
    checkInReadByBib,
    distanceFilter: '5K',
    statusFilter: 'checked-in',
    raceDistances,
  });
  assert.equal(checkedIn5k.length, 1);
  assert.deepEqual(
    checkedIn5k[0].entries.map((entry) => entry.runner.bibNumber),
    ['5-1'],
  );
  assert.equal(checkedIn5k[0].entries[0].checkInRead?.id, 'r-5-1');

  const all5k = buildCheckInRosterGroups({
    runners,
    checkInReadByBib,
    distanceFilter: '5K',
    statusFilter: 'all',
    raceDistances,
  });
  assert.deepEqual(
    all5k[0].entries.map((entry) => entry.runner.bibNumber),
    ['5-1', '5-2', '5-10'],
  );
});

test('buildDistanceCheckInSummaries optionally includes configured distances with zero runners', () => {
  const runners: RunnerProfile[] = [
    makeRunner({ uid: 'u-1', bibNumber: '5-001', fullName: 'Runner 5A', distance: '5K' }),
  ];
  const map = buildCheckInReadMap([], 'cp-checkin');

  const withEmpty = buildDistanceCheckInSummaries(runners, map, raceDistances, {
    includeEmptyConfiguredDistances: true,
  });
  assert.deepEqual(
    withEmpty.map((s) => [s.distance, s.total, s.checkedIn, s.notCheckedIn]),
    [
      ['5K', 1, 0, 1],
      ['10K', 0, 0, 0],
      ['21K', 0, 0, 0],
    ],
  );
});

test('buildCheckInRosterGroups filters by searchQuery across bib, name, team members, and chipId while preserving group totals', () => {
  const runners: RunnerProfile[] = [
    makeRunner({ uid: 'u-1', bibNumber: '5-001', fullName: 'Juan Dela Cruz', distance: '5K', chipId: 'EPC-AAA' }),
    makeRunner({ uid: 'u-2', bibNumber: '5-002', fullName: 'Maria Santos', distance: '5K', teamMembers: ['Maria Santos', 'Pedro Reyes'] }),
    makeRunner({ uid: 'u-3', bibNumber: '10-001', fullName: 'Carlos Lopez', distance: '10K', chipId: 'EPC-999' }),
  ];
  const reads: ChipRead[] = [
    makeRead({ id: 'r-1', bibNumber: '5-001', checkpointId: 'cp-checkin', timestamp: '2026-11-30T04:01:00.000Z' }),
  ];
  const checkInReadByBib = buildCheckInReadMap(reads, 'cp-checkin');

  const byMember = buildCheckInRosterGroups({
    runners,
    checkInReadByBib,
    distanceFilter: 'all',
    statusFilter: 'all',
    searchQuery: 'pedro',
    raceDistances,
  });
  assert.equal(byMember.length, 1);
  assert.equal(byMember[0].distance, '5K');
  assert.equal(byMember[0].total, 2);
  assert.equal(byMember[0].checkedIn, 1);
  assert.deepEqual(byMember[0].entries.map((e) => e.runner.bibNumber), ['5-002']);

  const byChip = buildCheckInRosterGroups({
    runners,
    checkInReadByBib,
    distanceFilter: 'all',
    statusFilter: 'all',
    searchQuery: 'epc-999',
    raceDistances,
  });
  assert.equal(byChip.length, 1);
  assert.equal(byChip[0].distance, '10K');
  assert.deepEqual(byChip[0].entries.map((e) => e.runner.bibNumber), ['10-001']);

  const byHashBib = buildCheckInRosterGroups({
    runners,
    checkInReadByBib,
    distanceFilter: 'all',
    statusFilter: 'all',
    searchQuery: '#5-001',
    raceDistances,
  });
  assert.equal(byHashBib.length, 1);
  assert.deepEqual(byHashBib[0].entries.map((e) => e.runner.bibNumber), ['5-001']);
});

test('buildCheckInCsv exports filtered attendance by distance and escapes spreadsheet formulas', () => {
  const runners: RunnerProfile[] = [
    makeRunner({ uid: 'u-1', bibNumber: '5-001', fullName: '=SUM(A1:A2)', distance: '5K', chipId: 'EPC-01', kitClaimedAt: '2026-11-29T08:00:00.000Z' }),
    makeRunner({ uid: 'u-2', bibNumber: '5-002', fullName: 'Ana, Cruz', distance: '5K' }),
    makeRunner({ uid: 'u-3', bibNumber: '10-001', fullName: 'Ben Reyes', distance: '10K' }),
  ];
  const reads: ChipRead[] = [
    makeRead({ id: 'r-1', bibNumber: '5-001', checkpointId: 'cp-checkin', timestamp: '2026-11-30T04:01:00.000Z' }),
  ];
  const map = buildCheckInReadMap(reads, 'cp-checkin');

  const csvAll = buildCheckInCsv({
    runners,
    checkInReadByBib: map,
    distanceFilter: 'all',
    statusFilter: 'all',
    raceDistances,
  });
  const lines = csvAll.trim().split('\n');
  assert.equal(lines.length, 4);
  assert.equal(lines[0], 'Distance,Status,Check-In Time,Bib,Runner,Entry Category,RFID Chip,Kit Claimed');
  assert.ok(lines[1].startsWith('5K,Checked In,'));
  assert.ok(lines[1].includes("'=SUM(A1:A2)"));
  assert.ok(lines[1].endsWith(',EPC-01,Yes'));
  assert.ok(lines[2].includes('"Ana, Cruz"'));
  assert.ok(lines[2].includes(',Not Checked In,'));
  assert.ok(lines[3].startsWith('10K,Not Checked In,'));

  const csvUnchecked10k = buildCheckInCsv({
    runners,
    checkInReadByBib: map,
    distanceFilter: '10K',
    statusFilter: 'not-checked-in',
    raceDistances,
  });
  assert.equal(csvUnchecked10k.trim().split('\n').length, 2);
});

test('resolveRunnerDetailNameParts returns last, first, and middle name across explicit, legacy, comma, and free-slot runners', () => {
  const explicit = resolveRunnerDetailNameParts(
    makeRunner({
      uid: 'u-explicit',
      bibNumber: '8-001',
      fullName: 'MARIA ANA A. SANTOS',
      firstName: 'MARIA ANA',
      middleInitial: 'A',
      lastName: 'SANTOS',
    }),
  );
  assert.deepEqual(explicit, {
    lastName: 'SANTOS',
    firstName: 'MARIA ANA',
    middleName: 'A.',
    formatted: 'SANTOS, MARIA ANA, A.',
    isUnnamed: false,
  });

  const explicitFullMiddle = resolveRunnerDetailNameParts({
    ...makeRunner({
      uid: 'u-middle',
      bibNumber: '8-002',
      fullName: 'ALJOVIC REYES ALARIN',
      firstName: 'ALJOVIC',
      lastName: 'ALARIN',
    }),
    middleName: 'REYES',
  });
  assert.deepEqual(explicitFullMiddle, {
    lastName: 'ALARIN',
    firstName: 'ALJOVIC',
    middleName: 'REYES',
    formatted: 'ALARIN, ALJOVIC, REYES',
    isUnnamed: false,
  });

  const legacyWithInitial = resolveRunnerDetailNameParts(
    makeRunner({
      uid: 'u-legacy-mi',
      bibNumber: '8-003',
      fullName: 'FRANCIS G. VILLANUEVA',
    }),
  );
  assert.deepEqual(legacyWithInitial, {
    lastName: 'VILLANUEVA',
    firstName: 'FRANCIS',
    middleName: 'G.',
    formatted: 'VILLANUEVA, FRANCIS, G.',
    isUnnamed: false,
  });

  const compoundSurname = resolveRunnerDetailNameParts(
    makeRunner({
      uid: 'u-compound',
      bibNumber: '8-004',
      fullName: 'MARIA CLARA DE LOS SANTOS',
    }),
  );
  assert.deepEqual(compoundSurname, {
    lastName: 'DE LOS SANTOS',
    firstName: 'MARIA CLARA',
    middleName: '',
    formatted: 'DE LOS SANTOS, MARIA CLARA',
    isUnnamed: false,
  });

  const commaSeparated = resolveRunnerDetailNameParts(
    makeRunner({
      uid: 'u-comma',
      bibNumber: '8-005',
      fullName: 'REYES, CARLOS M.',
    }),
  );
  assert.deepEqual(commaSeparated, {
    lastName: 'REYES',
    firstName: 'CARLOS',
    middleName: 'M.',
    formatted: 'REYES, CARLOS, M.',
    isUnnamed: false,
  });

  const commaThreeParts = resolveRunnerDetailNameParts(
    makeRunner({
      uid: 'u-comma-3',
      bibNumber: '8-006',
      fullName: 'DELA CRUZ, JUAN, SANTOS',
    }),
  );
  assert.deepEqual(commaThreeParts, {
    lastName: 'DELA CRUZ',
    firstName: 'JUAN',
    middleName: 'SANTOS',
    formatted: 'DELA CRUZ, JUAN, SANTOS',
    isUnnamed: false,
  });

  const freeSlot = resolveRunnerDetailNameParts(
    makeRunner({
      uid: 'u-free',
      bibNumber: '8-010',
      fullName: 'Free Slot #8-010',
      isFreeSlot: true,
    }),
  );
  assert.deepEqual(freeSlot, {
    lastName: '',
    firstName: '',
    middleName: '',
    formatted: 'Free Slot #8-010',
    isUnnamed: true,
  });
});

test('DEFAULT_CHECKIN_KIT_MODE defaults to combined and storage helpers persist per-race mode safely', () => {
  assert.equal(DEFAULT_CHECKIN_KIT_MODE, 'combined');
  assert.equal(checkInKitModeStorageKey('race-abc'), 'racepulse_checkin_kit_mode_v1:race-abc');

  const backing = new Map<string, string>();
  const mockStorage = {
    getItem: (key: string) => backing.get(key) ?? null,
    setItem: (key: string, value: string) => {
      backing.set(key, value);
    },
  };

  assert.equal(readCheckInKitMode('race-abc', mockStorage), 'combined');
  backing.set(checkInKitModeStorageKey('race-abc'), 'unexpected-value');
  assert.equal(readCheckInKitMode('race-abc', mockStorage), 'combined');

  writeCheckInKitMode('race-abc', 'separate', mockStorage);
  assert.equal(readCheckInKitMode('race-abc', mockStorage), 'separate');

  writeCheckInKitMode('race-abc', 'combined', mockStorage);
  assert.equal(readCheckInKitMode('race-abc', mockStorage), 'combined');

  const throwingStorage = {
    getItem: () => {
      throw new Error('blocked');
    },
    setItem: () => {
      throw new Error('blocked');
    },
  };
  assert.equal(readCheckInKitMode('race-abc', throwingStorage), 'combined');
  assert.doesNotThrow(() => writeCheckInKitMode('race-abc', 'separate', throwingStorage));
});

test('isRunnerKitClaimed and shouldClaimKitWithCheckIn enforce mode, permission, and claim state', () => {
  assert.equal(isRunnerKitClaimed(makeRunner({ uid: 'u-1', bibNumber: '5-001', fullName: 'Runner A' })), false);
  assert.equal(
    isRunnerKitClaimed(makeRunner({ uid: 'u-2', bibNumber: '5-002', fullName: 'Runner B', kitClaimedAt: '   ' })),
    false,
  );
  assert.equal(
    isRunnerKitClaimed(makeRunner({ uid: 'u-3', bibNumber: '5-003', fullName: 'Runner C', kitClaimedAt: '2026-12-01T06:00:00.000Z' })),
    true,
  );
  assert.equal(
    isRunnerKitClaimed(makeRunner({ uid: 'u-4', bibNumber: '5-004', fullName: 'Runner D', kitClaimed: true })),
    true,
  );

  const unclaimed = makeRunner({ uid: 'u-5', bibNumber: '5-005', fullName: 'Runner E' });
  const claimed = makeRunner({ uid: 'u-6', bibNumber: '5-006', fullName: 'Runner F', kitClaimedAt: '2026-12-01T06:00:00.000Z' });

  assert.equal(shouldClaimKitWithCheckIn({ mode: 'combined', canManageKits: true, runner: unclaimed }), true);
  assert.equal(shouldClaimKitWithCheckIn({ mode: 'separate', canManageKits: true, runner: unclaimed }), false);
  assert.equal(shouldClaimKitWithCheckIn({ mode: 'combined', canManageKits: false, runner: unclaimed }), false);
  assert.equal(shouldClaimKitWithCheckIn({ mode: 'combined', canManageKits: true, runner: claimed }), false);
});

test('countKitClaimed, kit status filters, and CSV output handle kitClaimedAt and legacy kitClaimed', () => {
  const runners: RunnerProfile[] = [
    makeRunner({ uid: 'u-1', bibNumber: '5-001', fullName: 'Runner 5A', distance: '5K', kitClaimedAt: '2026-12-01T06:00:00.000Z' }),
    makeRunner({ uid: 'u-2', bibNumber: '5-002', fullName: 'Runner 5B', distance: '5K' }),
    makeRunner({ uid: 'u-3', bibNumber: '10-001', fullName: 'Runner 10A', distance: '10K', kitClaimed: true }),
    makeRunner({ uid: 'u-4', bibNumber: '10-002', fullName: 'Runner 10B', distance: '10K' }),
  ];

  assert.deepEqual(countKitClaimed(runners), { claimed: 2, unclaimed: 2, total: 4 });
  assert.deepEqual(countKitClaimed(runners, '5K'), { claimed: 1, unclaimed: 1, total: 2 });

  const checkInReadByBib = buildCheckInReadMap([], 'cp-checkin');
  const claimedGroups = buildCheckInRosterGroups({
    runners,
    checkInReadByBib,
    distanceFilter: 'all',
    statusFilter: 'kit-claimed',
    raceDistances,
  });
  assert.deepEqual(
    claimedGroups.flatMap((g) => g.entries.map((e) => e.runner.bibNumber)),
    ['5-001', '10-001'],
  );

  const unclaimedGroups = buildCheckInRosterGroups({
    runners,
    checkInReadByBib,
    distanceFilter: 'all',
    statusFilter: 'kit-unclaimed',
    raceDistances,
  });
  assert.deepEqual(
    unclaimedGroups.flatMap((g) => g.entries.map((e) => e.runner.bibNumber)),
    ['5-002', '10-002'],
  );

  const csv = buildCheckInCsv({
    runners,
    checkInReadByBib,
    distanceFilter: '10K',
    statusFilter: 'all',
    raceDistances,
  });
  const lines = csv.trim().split('\n');
  assert.ok(lines[1].endsWith(',Yes'));
  assert.ok(lines[2].endsWith(',No'));
});
