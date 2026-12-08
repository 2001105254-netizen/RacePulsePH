import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCalendarMonthGrid,
  buildCalendarWeekDays,
  buildRaceDayAgendaGroups,
  buildRaceScheduleBlocks,
} from '../src/lib/scheduleCalendar';
import { buildRunnerEditDraft, buildRunnerEditUpdate } from '../src/lib/runnerEdit';
import { formatFreeSlotDisplayName, parseFreeSlotNames } from '../src/lib/raceEntry';
import { buildAdaptiveQualityLadder, choosePreferredImageMime, computeContainDimensions, computeCoverCrop } from '../src/lib/image';
import { computeResults } from '../src/lib/timing';
import {
  evaluateWaveAutoArmLifecycle,
  isLateScanWithoutStart,
  makeFinishAutoArmTriggerKey,
  resolveWaveTimingSettings,
} from '../src/lib/rfidAutoArm';
import type { Checkpoint, ChipRead, Race, RunnerProfile } from '../src/types';

test('Note 2: buildCalendarMonthGrid builds a 42-day grid mapping races onto their scheduled dates', () => {
  const races = [
    { id: 'r1', name: 'Cebu Sunrise 21K', date: '2026-10-18', distances: [], checkpoints: [], createdBy: 'u1', createdAt: '2026-09-01T00:00:00Z' },
    { id: 'r2', name: 'Manila Night 10K', date: '2026-10-18', distances: [], checkpoints: [], createdBy: 'u1', createdAt: '2026-09-02T00:00:00Z' },
    { id: 'r3', name: 'Davao Trail 50K', date: '2026-11-01', distances: [], checkpoints: [], createdBy: 'u1', createdAt: '2026-09-03T00:00:00Z' },
  ] as unknown as Race[];

  const grid = buildCalendarMonthGrid(2026, 9, races, '2026-10-18'); // October 2026 (0-indexed = 9)
  assert.equal(grid.length, 42);
  const oct18 = grid.find((cell) => cell.dateKey === '2026-10-18');
  assert.ok(oct18);
  assert.equal(oct18.inCurrentMonth, true);
  assert.equal(oct18.isToday, true);
  assert.equal(oct18.races.length, 2);
  assert.equal(oct18.races[0].id, 'r1');
});

test('Note 3: Free slots require real runner names and display real name with Free-slot label flag above', () => {
  const missing = parseFreeSlotNames('   ', 1);
  assert.ok(missing.error);

  const placeholder = parseFreeSlotNames('FREE SOLO SLOT', 1);
  assert.ok(placeholder.error);

  const mismatch = parseFreeSlotNames('Juan Dela Cruz', 2);
  assert.ok(mismatch.error);

  const valid = parseFreeSlotNames('Juan Dela Cruz\nMaria Santos', 2);
  assert.equal(valid.error, undefined);
  assert.deepEqual(valid.names, ['Juan Dela Cruz', 'Maria Santos']);

  const namedFreeSlot = formatFreeSlotDisplayName({
    fullName: 'Juan Dela Cruz',
    bibNumber: '104',
    isFreeSlot: true,
  });
  assert.equal(namedFreeSlot.displayName, 'Juan Dela Cruz');
  assert.equal(namedFreeSlot.showFreeSlotLabel, true);

  const legacyUnnamed = formatFreeSlotDisplayName({
    fullName: 'FREE SOLO SLOT',
    bibNumber: '105',
    isFreeSlot: true,
  });
  assert.equal(legacyUnnamed.displayName, 'Bib 105');
  assert.equal(legacyUnnamed.showFreeSlotLabel, true);

  const regularRunner = formatFreeSlotDisplayName({
    fullName: 'Ana Reyes',
    bibNumber: '201',
    isFreeSlot: false,
  });
  assert.equal(regularRunner.displayName, 'Ana Reyes');
  assert.equal(regularRunner.showFreeSlotLabel, false);
});

test('Note 4: Image compression helpers pick WebP-first perceptually lossless quality ladder and exact crop/contain sizes', () => {
  assert.equal(choosePreferredImageMime({ supportsWebp: true, hasAlpha: false }), 'image/webp');
  assert.equal(choosePreferredImageMime({ supportsWebp: true, hasAlpha: true }), 'image/webp');
  assert.equal(choosePreferredImageMime({ supportsWebp: false, hasAlpha: true }), 'image/png');
  assert.equal(choosePreferredImageMime({ supportsWebp: false, hasAlpha: false }), 'image/jpeg');

  const ladder = buildAdaptiveQualityLadder(0.88);
  assert.equal(ladder[0], 0.88);
  assert.ok(ladder[ladder.length - 1] >= 0.8);

  const contain = computeContainDimensions(4000, 3000, 1200, 1200);
  assert.deepEqual(contain, { width: 1200, height: 900 });

  const crop = computeCoverCrop(2000, 1000, 1000, 1000);
  assert.equal(crop.sx, 500);
  assert.equal(crop.sw, 1000);
  assert.equal(crop.sh, 1000);
});

test('Note 5: Sequential scan integrity flags missing check-in, missing start, out-of-order, and late without start', () => {
  const checkpoints: Checkpoint[] = [
    { id: 'checkin', label: 'Check-In', order: 0, type: 'checkin' },
    { id: 'start', label: 'Start Line', order: 1, type: 'start' },
    { id: 'finish', label: 'Finish Line', order: 2, type: 'finish' },
  ];
  const runners: RunnerProfile[] = [
    { uid: 'u1', raceId: 'r1', fullName: 'Valid Runner', bibNumber: '101', distance: '10K', gender: 'male', age: 28, createdAt: '2026-10-01T00:00:00Z' },
    { uid: 'u2', raceId: 'r1', fullName: 'Missed Checkin', bibNumber: '102', distance: '10K', gender: 'female', age: 30, createdAt: '2026-10-01T00:00:00Z' },
    { uid: 'u3', raceId: 'r1', fullName: 'Late No Start', bibNumber: '103', distance: '10K', gender: 'male', age: 31, createdAt: '2026-10-01T00:00:00Z' },
    { uid: 'u4', raceId: 'r1', fullName: 'Out Of Order', bibNumber: '104', distance: '10K', gender: 'female', age: 26, createdAt: '2026-10-01T00:00:00Z' },
  ];
  const reads: ChipRead[] = [
    // Runner 101: valid Check-in -> Start -> Finish
    { id: 'r101_c', raceId: 'r1', bibNumber: '101', checkpointId: 'checkin', timestamp: '2026-10-28T05:30:00.000Z', source: 'manual', recordedBy: 'op', createdAt: '2026-10-28T05:30:00.000Z' },
    { id: 'r101_s', raceId: 'r1', bibNumber: '101', checkpointId: 'start', timestamp: '2026-10-28T06:00:05.000Z', source: 'rfid-bridge', recordedBy: 'op', createdAt: '2026-10-28T06:00:05.000Z' },
    { id: 'r101_f', raceId: 'r1', bibNumber: '101', checkpointId: 'finish', timestamp: '2026-10-28T06:45:00.000Z', source: 'rfid-bridge', recordedBy: 'op', createdAt: '2026-10-28T06:45:00.000Z' },
    // Runner 102: Start -> Finish without Check-in
    { id: 'r102_s', raceId: 'r1', bibNumber: '102', checkpointId: 'start', timestamp: '2026-10-28T06:00:08.000Z', source: 'rfid-bridge', recordedBy: 'op', createdAt: '2026-10-28T06:00:08.000Z' },
    { id: 'r102_f', raceId: 'r1', bibNumber: '102', checkpointId: 'finish', timestamp: '2026-10-28T06:48:00.000Z', source: 'rfid-bridge', recordedBy: 'op', createdAt: '2026-10-28T06:48:00.000Z' },
    // Runner 103: Check-in, NO start scan, crosses after 10 min late window
    { id: 'r103_c', raceId: 'r1', bibNumber: '103', checkpointId: 'checkin', timestamp: '2026-10-28T05:35:00.000Z', source: 'manual', recordedBy: 'op', createdAt: '2026-10-28T05:35:00.000Z' },
    { id: 'r103_f', raceId: 'r1', bibNumber: '103', checkpointId: 'finish', timestamp: '2026-10-28T06:12:30.000Z', source: 'rfid-bridge', recordedBy: 'op', createdAt: '2026-10-28T06:12:30.000Z' },
    // Runner 104: Check-in recorded AFTER Start -> out of order
    { id: 'r104_s', raceId: 'r1', bibNumber: '104', checkpointId: 'start', timestamp: '2026-10-28T06:00:10.000Z', source: 'rfid-bridge', recordedBy: 'op', createdAt: '2026-10-28T06:00:10.000Z' },
    { id: 'r104_c', raceId: 'r1', bibNumber: '104', checkpointId: 'checkin', timestamp: '2026-10-28T06:05:00.000Z', source: 'manual', recordedBy: 'op', createdAt: '2026-10-28T06:05:00.000Z' },
    { id: 'r104_f', raceId: 'r1', bibNumber: '104', checkpointId: 'finish', timestamp: '2026-10-28T06:50:00.000Z', source: 'rfid-bridge', recordedBy: 'op', createdAt: '2026-10-28T06:50:00.000Z' },
  ];

  const results = computeResults(checkpoints, reads, runners, [], {
    waveStartTimes: { '10K Solo': '2026-10-28T06:00:00.000Z' },
    waveTimingSettings: {
      '10K Solo': {
        autoArmStartRfid: true,
        autoArmLeadSeconds: 5,
        lateStartWindowMinutes: 10,
        autoArmFinishAfterLateWindow: true,
      },
    },
  });

  const r101 = results.find((r) => r.bibNumber === '101')!;
  const r102 = results.find((r) => r.bibNumber === '102')!;
  const r103 = results.find((r) => r.bibNumber === '103')!;
  const r104 = results.find((r) => r.bibNumber === '104')!;

  assert.equal(r101.sequenceStatus, 'valid');
  assert.deepEqual(r101.sequenceFlags || [], []);

  assert.equal(r102.sequenceStatus, 'flagged');
  assert.ok(r102.sequenceFlags?.includes('missing_checkin'));

  assert.equal(r103.sequenceStatus, 'flagged');
  assert.ok(r103.sequenceFlags?.includes('missing_start'));
  assert.ok(r103.sequenceFlags?.includes('late_without_start'));
  assert.equal(r103.lateWithoutStartScan, true);

  assert.equal(r104.sequenceStatus, 'flagged');
  assert.ok(r104.sequenceFlags?.includes('out_of_order'));
});

test('Note 6: Per-distance wave auto-arm arms Start at T-lead and auto-arms Finish after configurable late window once no other wave is starting', () => {
  const gun10k = '2026-10-28T06:00:00.000Z';
  const gun5k = '2026-10-28T06:08:00.000Z';
  const waveTimingSettings = {
    '10K Solo': {
      autoArmStartRfid: true,
      autoArmLeadSeconds: 8,
      lateStartWindowMinutes: 10,
      autoArmFinishAfterLateWindow: true,
    },
    '5K Solo': {
      autoArmStartRfid: true,
      autoArmLeadSeconds: 5,
      lateStartWindowMinutes: 6,
      autoArmFinishAfterLateWindow: true,
    },
  };

  assert.equal(resolveWaveTimingSettings({ waveTimingSettings }, '10K Solo').lateStartWindowMinutes, 10);
  assert.equal(resolveWaveTimingSettings({ waveTimingSettings }, '21K Solo').lateStartWindowMinutes, 10);

  // At 05:59:53 (T-7s for 10K with 8s lead) -> 10K due to auto-arm Start
  const preGun = evaluateWaveAutoArmLifecycle({
    globalAutoArmEnabled: true,
    waveStartTimes: { '10K Solo': gun10k, '5K Solo': gun5k },
    waveTimingSettings,
    nowMs: Date.parse('2026-10-28T05:59:53.000Z'),
    triggeredStartKeys: new Set(),
    triggeredFinishKeys: new Set(),
  });
  assert.equal(preGun.dueStartWave?.waveKey, '10K Solo');
  assert.equal(preGun.dueFinishHandoffWave, undefined);

  // At 06:11:00: 10K late window (10m -> 06:10) has elapsed, BUT 5K (06:08 + 6m = 06:14) is STILL inside its Start window!
  // So Finish must NOT auto-arm yet!
  const midOverlap = evaluateWaveAutoArmLifecycle({
    globalAutoArmEnabled: true,
    waveStartTimes: { '10K Solo': gun10k, '5K Solo': gun5k },
    waveTimingSettings,
    nowMs: Date.parse('2026-10-28T06:11:00.000Z'),
    triggeredStartKeys: new Set(['10K Solo|' + gun10k, '5K Solo|' + gun5k]),
    triggeredFinishKeys: new Set(),
  });
  assert.equal(midOverlap.activeStartWindowWaves.length, 1);
  assert.equal(midOverlap.activeStartWindowWaves[0].waveKey, '5K Solo');
  assert.equal(midOverlap.dueFinishHandoffWave, undefined);

  // At 06:14:05: both waves' late start windows have elapsed -> Finish auto-arm triggers!
  const afterAllWindows = evaluateWaveAutoArmLifecycle({
    globalAutoArmEnabled: true,
    waveStartTimes: { '10K Solo': gun10k, '5K Solo': gun5k },
    waveTimingSettings,
    nowMs: Date.parse('2026-10-28T06:14:05.000Z'),
    triggeredStartKeys: new Set(['10K Solo|' + gun10k, '5K Solo|' + gun5k]),
    triggeredFinishKeys: new Set(),
  });
  assert.equal(afterAllWindows.activeStartWindowWaves.length, 0);
  assert.ok(afterAllWindows.dueFinishHandoffWave);

  // Once marked triggered, it does not re-fire
  const alreadyTriggered = evaluateWaveAutoArmLifecycle({
    globalAutoArmEnabled: true,
    waveStartTimes: { '10K Solo': gun10k, '5K Solo': gun5k },
    waveTimingSettings,
    nowMs: Date.parse('2026-10-28T06:15:00.000Z'),
    triggeredStartKeys: new Set(['10K Solo|' + gun10k, '5K Solo|' + gun5k]),
    triggeredFinishKeys: new Set([
      makeFinishAutoArmTriggerKey('10K Solo', gun10k),
      makeFinishAutoArmTriggerKey('5K Solo', gun5k),
    ]),
  });
  assert.equal(alreadyTriggered.dueFinishHandoffWave, undefined);

  // Hours later, past the 2-minute real-time handoff grace window, Finish does not auto-arm retroactively
  const hoursLater = evaluateWaveAutoArmLifecycle({
    globalAutoArmEnabled: true,
    waveStartTimes: { '10K Solo': gun10k, '5K Solo': gun5k },
    waveTimingSettings,
    nowMs: Date.parse('2026-10-28T09:00:00.000Z'),
    triggeredStartKeys: new Set(['10K Solo|' + gun10k, '5K Solo|' + gun5k]),
    triggeredFinishKeys: new Set(),
  });
  assert.equal(hoursLater.dueFinishHandoffWave, undefined);
  assert.ok(hoursLater.finishCandidates.every((c) => c.state === 'expired'));

  assert.equal(
    isLateScanWithoutStart({
      scanTimestampIso: '2026-10-28T06:11:00.000Z',
      waveGunStartIso: gun10k,
      lateStartWindowMinutes: 10,
      hasStartScan: false,
    }),
    true,
  );
  assert.equal(
    isLateScanWithoutStart({
      scanTimestampIso: '2026-10-28T06:05:00.000Z',
      waveGunStartIso: gun10k,
      lateStartWindowMinutes: 10,
      hasStartScan: false,
    }),
    false,
  );
  assert.equal(
    isLateScanWithoutStart({
      scanTimestampIso: '2026-10-28T06:45:00.000Z',
      waveGunStartIso: gun10k,
      lateStartWindowMinutes: 10,
      hasStartScan: true,
    }),
    false,
  );
});

test('Step 6: Calendar Week/Agenda views, color-coded blocks, and Free-slot edit validation', () => {
  const race = {
    id: 'r_cal',
    name: 'Bukidnon 21K',
    date: '2026-12-09',
    distances: [{ id: 'd21', label: '21K', km: 21, price: 1500, cutoffMinutes: 240 }],
    checkpoints: [{ id: 'c1', label: 'Kit Check-In', order: 0, type: 'checkin' }],
    waveStartTimes: { '21K Solo': '2026-12-09T05:30:00.000Z' },
    createdBy: 'u1',
    createdAt: '2026-11-01T00:00:00Z',
  } as unknown as Race;

  const blocks = buildRaceScheduleBlocks([race]);
  assert.ok(blocks.some((b) => b.kind === 'race-day'));
  assert.ok(blocks.some((b) => b.kind === 'checkin-window'));
  const waveBlock = blocks.find((b) => b.kind === 'wave-start');
  assert.ok(waveBlock);
  assert.equal(waveBlock?.waveKey, '21K Solo');
  assert.ok(blocks.some((b) => b.kind === 'course-cutoff' && b.cutoffMinutes === 240));

  const week = buildCalendarWeekDays('2026-12-09', [race], '2026-12-09');
  assert.equal(week.length, 7);
  const wed = week.find((c) => c.dateKey === '2026-12-09');
  assert.ok(wed && wed.races.length === 1 && wed.blocks.length >= 4);

  const agenda = buildRaceDayAgendaGroups([race], '2026-12-01');
  assert.equal(agenda.length, 1);
  assert.equal(agenda[0].dateKey, '2026-12-09');

  const freeRunner: RunnerProfile = {
    uid: 'free_1',
    raceId: 'r_cal',
    fullName: 'Juan Dela Cruz',
    bibNumber: '21-001',
    distance: '21K',
    entryCategory: 'solo',
    gender: 'male',
    age: 28,
    isFreeSlot: true,
    createdAt: '2026-12-01T00:00:00Z',
  };
  const draft = buildRunnerEditDraft(freeRunner, race);
  const badEdit = buildRunnerEditUpdate({
    runner: freeRunner,
    race,
    runnerProfiles: [freeRunner],
    hasTimingReads: false,
    canEditProfile: true,
    canEditBib: true,
    draft: { ...draft, fullName: 'FREE SOLO SLOT' },
  });
  assert.equal(badEdit.ok, false);

  const goodEdit = buildRunnerEditUpdate({
    runner: freeRunner,
    race,
    runnerProfiles: [freeRunner],
    hasTimingReads: false,
    canEditProfile: true,
    canEditBib: true,
    draft: { ...draft, fullName: 'Maria Clara' },
  });
  assert.equal(goodEdit.ok, true);
});
