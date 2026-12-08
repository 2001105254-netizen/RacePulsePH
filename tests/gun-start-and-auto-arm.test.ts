import test from 'node:test';
import assert from 'node:assert/strict';
import { buildWaveClockEntries, deriveEffectiveGunStartTime, formatCountdownClock, selectHeaderWaveClocks } from '../src/lib/gunStartClock';
import { DEFAULT_RFID_AUTO_ARM_LEAD_MS, evaluateAutoArmSchedule, makeAutoArmTriggerKey } from '../src/lib/rfidAutoArm';
import type { Race, RunnerProfile } from '../src/types';

test('buildWaveClockEntries shows all race distances simultaneously with live, scheduled T-minus, and standby states', () => {
  const race: Pick<Race, 'distances' | 'gunStartTime' | 'waveStartTimes'> = {
    distances: [
      { id: 'd21', km: 21, label: '21K', price: 1500 },
      { id: 'd5', km: 5, label: '5K', price: 700 },
      { id: 'd10', km: 10, label: '10K', price: 1000 },
    ],
    waveStartTimes: {
      '21K Solo': '2026-12-06T05:30:00.000Z',
      '10K Solo': '2026-12-06T06:00:05.000Z',
    },
  };
  const runners: Pick<RunnerProfile, 'distance' | 'entryCategory'>[] = [
    { distance: '21K', entryCategory: 'solo' },
    { distance: '10K', entryCategory: 'solo' },
    { distance: '5K', entryCategory: 'solo' },
  ];

  const nowMs = Date.parse('2026-12-06T06:00:00.000Z');
  const entries = buildWaveClockEntries({ race, runners, nowMs });

  // Ordered numerically by distance: 5K, 10K, 21K
  assert.deepEqual(entries.map((e) => e.label), ['5K', '10K', '21K']);

  // 5K not started -> standby
  assert.equal(entries[0].status, 'standby');
  assert.equal(entries[0].displayClock, 'Standby');

  // 10K starts in 5 seconds -> scheduled T-00:05
  assert.equal(entries[1].status, 'scheduled');
  assert.equal(entries[1].displayClock, 'T-00:05');

  // 21K started 30 minutes ago -> live 00:30:00
  assert.equal(entries[2].status, 'live');
  assert.equal(entries[2].displayClock, '00:30:00');
});

test('deriveEffectiveGunStartTime resolves earliest active wave start and clears when all waves reset', () => {
  assert.equal(
    deriveEffectiveGunStartTime({
      '10K Solo': '2026-12-06T06:00:00.000Z',
      '21K Solo': '2026-12-06T05:30:00.000Z',
    }),
    '2026-12-06T05:30:00.000Z',
  );
  // After resetting 21K, earliest active wave becomes 10K
  assert.equal(
    deriveEffectiveGunStartTime({ '10K Solo': '2026-12-06T06:00:00.000Z' }),
    '2026-12-06T06:00:00.000Z',
  );
  // Empty waves and empty gunStartTime returns undefined
  assert.equal(deriveEffectiveGunStartTime({}, ''), undefined);
  assert.equal(formatCountdownClock(5000), 'T-00:05');
  assert.equal(formatCountdownClock(3665000), 'T-01:01:05');
});

test('evaluateAutoArmSchedule triggers RFID arming exactly 5 seconds ahead of Gun Start without double-firing', () => {
  assert.equal(DEFAULT_RFID_AUTO_ARM_LEAD_MS, 5000);
  const waveStartIso = '2026-12-06T06:00:00.000Z';
  const waveStartMs = Date.parse(waveStartIso);
  const triggered = new Set<string>();

  // At T-12s: waiting, not due yet
  const atTMinus12 = evaluateAutoArmSchedule({
    enabled: true,
    waveStartTimes: { '10K Solo': waveStartIso },
    nowMs: waveStartMs - 12_000,
    triggeredKeys: triggered,
  });
  assert.equal(atTMinus12.dueWave, undefined);
  assert.equal(atTMinus12.nextUpcoming?.waveKey, '10K Solo');
  assert.equal(atTMinus12.nextUpcoming?.msUntilArm, 7000);

  // At T-5s: due immediately!
  const atTMinus5 = evaluateAutoArmSchedule({
    enabled: true,
    waveStartTimes: { '10K Solo': waveStartIso },
    nowMs: waveStartMs - 5_000,
    triggeredKeys: triggered,
  });
  assert.equal(atTMinus5.dueWave?.waveKey, '10K Solo');
  assert.equal(atTMinus5.dueWave?.waveStartIso, waveStartIso);

  // Mark triggered -> at T-4s must NOT double-fire
  triggered.add(makeAutoArmTriggerKey('10K Solo', waveStartIso));
  const atTMinus4 = evaluateAutoArmSchedule({
    enabled: true,
    waveStartTimes: { '10K Solo': waveStartIso },
    nowMs: waveStartMs - 4_000,
    triggeredKeys: triggered,
  });
  assert.equal(atTMinus4.dueWave, undefined);

  // Disabled checkbox -> never arms
  const disabled = evaluateAutoArmSchedule({
    enabled: false,
    waveStartTimes: { '10K Solo': waveStartIso },
    nowMs: waveStartMs - 5_000,
    triggeredKeys: new Set<string>(),
  });
  assert.equal(disabled.dueWave, undefined);
  assert.equal(disabled.candidates.length, 0);

  // Already-running wave from 5 minutes ago -> expired, does not hijack scanner on reload
  const oldWave = evaluateAutoArmSchedule({
    enabled: true,
    waveStartTimes: { '21K Solo': '2026-12-06T05:30:00.000Z' },
    nowMs: Date.parse('2026-12-06T05:35:00.000Z'),
    triggeredKeys: new Set<string>(),
  });
  assert.equal(oldWave.dueWave, undefined);
});

test('selectHeaderWaveClocks prioritizes live then soonest scheduled then standby waves with overflow count', () => {
  const empty = selectHeaderWaveClocks([], 2);
  assert.deepEqual(empty, { visible: [], overflowCount: 0 });

  const race: Pick<Race, 'distances' | 'gunStartTime' | 'waveStartTimes'> = {
    distances: [
      { id: 'd5', km: 5, label: '5K', price: 700 },
      { id: 'd10', km: 10, label: '10K', price: 1000 },
      { id: 'd21', km: 21, label: '21K', price: 1500 },
      { id: 'd42', km: 42, label: '42K', price: 2200 },
    ],
    waveStartTimes: {
      '42K Solo': '2026-12-06T04:00:00.000Z',
      '21K Solo': '2026-12-06T06:15:00.000Z',
      '10K Solo': '2026-12-06T06:03:00.000Z',
    },
  };
  const nowMs = Date.parse('2026-12-06T06:00:00.000Z');
  const entries = buildWaveClockEntries({ race, nowMs });

  const top2 = selectHeaderWaveClocks(entries, 2);
  assert.deepEqual(top2.visible.map((e) => e.label), ['42K', '10K']);
  assert.equal(top2.overflowCount, 2);

  const top1 = selectHeaderWaveClocks(entries, 1);
  assert.deepEqual(top1.visible.map((e) => e.label), ['42K']);
  assert.equal(top1.overflowCount, 3);
});
