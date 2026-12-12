import test from 'node:test';
import assert from 'node:assert/strict';
import type { Checkpoint, ChipRead, MandatoryGearPenalty, RunnerProfile } from '../src/types.ts';
import {
  MARSHAL_DUPLICATE_COOLDOWN_MS,
  QR_SCANNER_VIEWFINDER_SPEC,
  buildRecentStationScans,
  buildRunnerSplitNodes,
  countStationScans,
  evaluateMarshalScan,
  formatMarshalWallClock,
  parseQrBibPayload,
  readScannerSoundEnabled,
  resolveMarshalRunnerMeta,
  writeScannerSoundEnabled,
} from '../src/lib/qrScannerMarshal.ts';

function makeRunner(
  overrides: Partial<RunnerProfile> & { uid: string; bibNumber: string; fullName: string },
): RunnerProfile {
  return {
    raceId: 'race-1',
    distance: '32K Trail',
    gender: 'male',
    age: 34,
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

const checkpoints: Checkpoint[] = [
  { id: 'cp-checkin', label: 'Check-In', order: 0, type: 'checkin' },
  { id: 'cp-start', label: 'Start', order: 1, type: 'start' },
  { id: 'cp-1', label: 'CP1 (KM 18)', order: 2, type: 'intermediate' },
  { id: 'cp-finish', label: 'Finish', order: 3, type: 'finish' },
];

test('QR_SCANNER_VIEWFINDER_SPEC enforces 28px safe top clearance and 184x184 square target', () => {
  assert.equal(QR_SCANNER_VIEWFINDER_SPEC.SAFE_TOP_CLEARANCE_PX, 28);
  assert.equal(QR_SCANNER_VIEWFINDER_SPEC.SQUARE_TARGET_SIZE_PX, 184);
  assert.equal(MARSHAL_DUPLICATE_COOLDOWN_MS, 30_000);
});

test('parseQrBibPayload decodes RPCHIPv1, RXPv2, and manual bib/chip entries while rejecting cross-race QR codes', () => {
  assert.deepEqual(parseQrBibPayload('RPCHIPv1|race-1|104', 'race-1'), {
    ok: true,
    value: '104',
    sourceFormat: 'rpchip',
  });

  const wrongRace = parseQrBibPayload('RPCHIPv1|race-other|104', 'race-1');
  assert.equal(wrongRace.ok, false);
  if (!wrongRace.ok) {
    assert.equal(wrongRace.reason, 'wrong-race');
    assert.equal(wrongRace.message.includes('\u2014'), false);
  }

  assert.deepEqual(parseQrBibPayload('RXPv2|race-1|ticket-1|219', 'race-1'), {
    ok: true,
    value: '219',
    sourceFormat: 'rxp',
  });

  assert.deepEqual(parseQrBibPayload(' #308 ', 'race-1'), {
    ok: true,
    value: '308',
    sourceFormat: 'direct',
  });

  const empty = parseQrBibPayload('   ', 'race-1');
  assert.equal(empty.ok, false);
  if (!empty.ok) {
    assert.equal(empty.reason, 'empty');
  }
});

test('evaluateMarshalScan returns recorded state for valid check-in and detects 30s duplicate cooldown without writing extra split', () => {
  const juan = makeRunner({
    uid: 'u-104',
    bibNumber: '104',
    fullName: 'Juan Dela Cruz',
    chipId: 'E280117000000201',
    medicalNotes: 'Asthma Inhaler',
    emergencyContactName: 'Maria',
    emergencyContactPhone: '0917-555-0142',
    termsAcceptedAt: '2026-11-20T08:00:00.000Z',
  });

  const t0 = Date.parse('2026-12-01T04:08:41.000Z');
  const first = evaluateMarshalScan({
    scannedValue: '104',
    runners: [juan],
    chipReads: [],
    checkpoints,
    activeCheckpointId: 'cp-checkin',
    nowMs: t0,
    isOnline: true,
  });

  assert.equal(first.kind, 'recorded');
  assert.equal(first.shouldRecord, true);
  assert.equal(first.runner?.bibNumber, '104');
  assert.equal(first.missingStart, false);
  assert.equal(first.bannerText.includes('\u2014'), false);

  // Re-scan 12 seconds later at same checkpoint -> duplicate cooldown (no extra split)
  const existingCheckIn = makeRead({
    id: 'r-104-checkin',
    bibNumber: '104',
    checkpointId: 'cp-checkin',
    timestamp: '2026-12-01T04:08:41.000Z',
  });

  const dup = evaluateMarshalScan({
    scannedValue: '104',
    runners: [juan],
    chipReads: [existingCheckIn],
    checkpoints,
    activeCheckpointId: 'cp-checkin',
    nowMs: t0 + 12_000,
    isOnline: true,
  });

  assert.equal(dup.kind, 'duplicate-cooldown');
  assert.equal(dup.shouldRecord, false);
  assert.equal(dup.priorRead?.id, 'r-104-checkin');
  assert.equal(dup.cooldownSecondsElapsed, 12);
  assert.equal(dup.bannerText.includes('\u2014'), false);

  // Intermediate checkpoint respects 30s cooldown then allows another split after 30s
  const existingCp1 = makeRead({
    id: 'r-104-cp1',
    bibNumber: '104',
    checkpointId: 'cp-1',
    timestamp: '2026-12-01T05:10:00.000Z',
  });
  const startRead = makeRead({
    id: 'r-104-start',
    bibNumber: '104',
    checkpointId: 'cp-start',
    timestamp: '2026-12-01T04:30:00.000Z',
  });
  const cp1StartMs = Date.parse('2026-12-01T05:10:00.000Z');

  const cp1Dup = evaluateMarshalScan({
    scannedValue: '104',
    runners: [juan],
    chipReads: [startRead, existingCp1],
    checkpoints,
    activeCheckpointId: 'cp-1',
    nowMs: cp1StartMs + 18_000,
    isOnline: true,
  });
  assert.equal(cp1Dup.kind, 'duplicate-cooldown');
  assert.equal(cp1Dup.shouldRecord, false);

  const cp1AllowedAfterCooldown = evaluateMarshalScan({
    scannedValue: '104',
    runners: [juan],
    chipReads: [startRead, existingCp1],
    checkpoints,
    activeCheckpointId: 'cp-1',
    nowMs: cp1StartMs + 35_000,
    isOnline: true,
  });
  assert.equal(cp1AllowedAfterCooldown.kind, 'recorded');
  assert.equal(cp1AllowedAfterCooldown.shouldRecord, true);
});

test('evaluateMarshalScan flags missing Start at CP1/Finish and buildRunnerSplitNodes highlights Start node as missing', () => {
  const maria = makeRunner({
    uid: 'u-219',
    bibNumber: '219',
    fullName: 'Maria Santos',
    gender: 'female',
    age: 29,
  });

  const checkInRead = makeRead({
    id: 'r-219-checkin',
    bibNumber: '219',
    checkpointId: 'cp-checkin',
    timestamp: '2026-12-01T04:05:00.000Z',
  });

  const scan = evaluateMarshalScan({
    scannedValue: '219',
    runners: [maria],
    chipReads: [checkInRead],
    checkpoints,
    activeCheckpointId: 'cp-1',
    nowMs: Date.parse('2026-12-01T05:45:00.000Z'),
    isOnline: true,
  });

  assert.equal(scan.kind, 'missing-start');
  assert.equal(scan.shouldRecord, true);
  assert.equal(scan.missingStart, true);

  const cp1Read = makeRead({
    id: 'r-219-cp1',
    bibNumber: '219',
    checkpointId: 'cp-1',
    timestamp: '2026-12-01T05:45:00.000Z',
  });

  const nodes = buildRunnerSplitNodes({
    checkpoints,
    runner: maria,
    chipReads: [checkInRead, cp1Read],
    activeCheckpointId: 'cp-1',
  });

  assert.deepEqual(
    nodes.map((node) => [node.checkpointId, node.status]),
    [
      ['cp-checkin', 'completed'],
      ['cp-start', 'missing'],
      ['cp-1', 'completed'],
      ['cp-finish', 'pending'],
    ],
  );
});

test('evaluateMarshalScan handles missing-gear penalty and unregistered spare bib #999 cleanly', () => {
  const carlo = makeRunner({
    uid: 'u-308',
    bibNumber: '308',
    fullName: 'Carlo Reyes',
    distance: '50K',
  });
  const penaltyMap = new Map<string, MandatoryGearPenalty>([
    [
      '308',
      {
        penaltySeconds: 1800,
        penaltyLabel: 'Without Mandatory Gear',
        missingGearNote: 'No Headlamp',
      },
    ],
  ]);

  const gearScan = evaluateMarshalScan({
    scannedValue: '308',
    runners: [carlo],
    chipReads: [],
    checkpoints,
    activeCheckpointId: 'cp-checkin',
    gearPenaltiesByBib: penaltyMap,
    nowMs: Date.parse('2026-12-01T04:10:00.000Z'),
    isOnline: false,
  });

  assert.equal(gearScan.kind, 'missing-gear');
  assert.equal(gearScan.shouldRecord, true);
  assert.equal(gearScan.queuedOffline, true);
  assert.equal(gearScan.gearPenalty?.missingGearNote, 'No Headlamp');

  const spare = evaluateMarshalScan({
    scannedValue: '999',
    runners: [carlo],
    chipReads: [],
    checkpoints,
    activeCheckpointId: 'cp-checkin',
    nowMs: Date.parse('2026-12-01T04:12:00.000Z'),
    isOnline: true,
  });

  assert.equal(spare.kind, 'unregistered');
  assert.equal(spare.shouldRecord, false);
  assert.equal(spare.bibNumber, '999');
  assert.equal(spare.runner, undefined);
});

test('countStationScans, buildRecentStationScans, and resolveMarshalRunnerMeta compute real station telemetry without fabricated data', () => {
  const juan = makeRunner({
    uid: 'u-104',
    bibNumber: '104',
    fullName: 'Juan Dela Cruz',
    teamName: 'Bukidnon Trail Club',
    chipId: 'E280117000000201',
    shirtSize: 'M',
    termsAcceptedAt: '2026-11-20T08:00:00.000Z',
    emergencyContactName: 'Maria',
    emergencyContactPhone: '0917-555-0142',
  });
  const maria = makeRunner({
    uid: 'u-219',
    bibNumber: '219',
    fullName: 'Maria Santos',
    gender: 'female',
    ageNotProvided: true,
  });

  const reads: ChipRead[] = [
    makeRead({ id: 'r-1', bibNumber: '104', checkpointId: 'cp-checkin', timestamp: '2026-12-01T04:01:00.000Z' }),
    makeRead({ id: 'r-2', bibNumber: '104', checkpointId: 'cp-checkin', timestamp: '2026-12-01T04:02:00.000Z' }),
    makeRead({ id: 'r-3', bibNumber: '219', checkpointId: 'cp-checkin', timestamp: '2026-12-01T04:05:00.000Z' }),
    makeRead({ id: 'r-pen', bibNumber: '104', checkpointId: '__penalty_gear__', timestamp: '2026-12-01T04:06:00.000Z' }),
  ];

  assert.equal(countStationScans(reads, 'cp-checkin'), 2);
  const recent = buildRecentStationScans(reads, [juan, maria], 'cp-checkin', 6);
  assert.equal(recent.length, 2);
  assert.equal(recent[0].bibNumber, '219');
  assert.equal(recent[1].bibNumber, '104');

  const metaJuan = resolveMarshalRunnerMeta(juan);
  assert.equal(metaJuan.subtitle.includes('\u2014'), false);
  assert.ok(metaJuan.subtitle.includes('M'));
  assert.ok(metaJuan.subtitle.includes('34'));
  assert.ok(metaJuan.subtitle.includes('Bukidnon Trail Club'));
  assert.equal(metaJuan.hasMedicalAlert, false);
  assert.equal(metaJuan.medicalText, 'None recorded');
  assert.equal(metaJuan.iceText, 'Maria · 0917-555-0142');
  assert.equal(metaJuan.chipVerified, true);
  assert.equal(metaJuan.waiverVerified, true);

  const metaMaria = resolveMarshalRunnerMeta(maria);
  assert.equal(metaMaria.iceText, 'Not provided');
  assert.equal(metaMaria.chipVerified, false);
});

test('scanner sound preference storage defaults on and persists safely', () => {
  const store = new Map<string, string>();
  const adapter = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v); },
  };
  assert.equal(readScannerSoundEnabled(adapter), true);
  writeScannerSoundEnabled(false, adapter);
  assert.equal(readScannerSoundEnabled(adapter), false);
  writeScannerSoundEnabled(true, adapter);
  assert.equal(readScannerSoundEnabled(adapter), true);
});

test('formatMarshalWallClock renders compact HH:MM:SS timestamps without 7-digit sub-ms ticks', () => {
  const withPeriod = formatMarshalWallClock('2026-12-01T04:08:41.1234500Z');
  assert.match(withPeriod, /^\d{2}:\d{2}:\d{2} (AM|PM)$/);
  const compact = formatMarshalWallClock('2026-12-01T04:08:41.1234500Z', { includePeriod: false });
  assert.match(compact, /^\d{2}:\d{2}:\d{2}$/);
  assert.equal(formatMarshalWallClock('invalid'), '--:--:--');
});
