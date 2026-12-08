import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_PRE_START_LEAD_MINUTES,
  DEFAULT_PRE_START_LEAD_MS,
  fromWaveTimingConfig,
  resolveSharedChuteCheckpoint,
  resolveWaveReadinessPhase,
  resolveWaveTimingSettings,
  toWaveTimingConfig,
} from '../src/lib/rfidAutoArm';
import {
  SEQUENCE_ANOMALY_META,
  formatSequenceAnomalyLabel,
  mapSequenceFlagsToAnomalyCodes,
  validateScanSequence,
} from '../src/lib/scanSequenceValidator';
import { computeResults } from '../src/lib/timing';
import type { Checkpoint, ChipRead, RunnerProfile, WaveTimingSettings } from '../src/types';

test('Step 1.1: WaveTimingConfig conversion and default thresholds', () => {
  const settings = resolveWaveTimingSettings(undefined, '15K Solo');
  assert.equal(settings.preStartLeadMinutes, DEFAULT_PRE_START_LEAD_MINUTES);
  assert.equal(settings.autoArmStartRfid, true);
  assert.equal(settings.autoArmLeadSeconds, 5);
  assert.equal(settings.lateStartWindowMinutes, 10);
  assert.equal(settings.autoArmFinishAfterLateWindow, true);

  const gunIso = '2026-12-07T05:30:00.000Z';
  const cfg = toWaveTimingConfig('15K Solo', gunIso, {
    ...settings,
    minExpectedFinishMinutes: 45,
  });
  assert.equal(cfg.waveId, '15k-solo');
  assert.equal(cfg.distanceLabel, '15K Solo');
  assert.equal(cfg.scheduledGunTimeIso, gunIso);
  assert.equal(cfg.preStartLeadMs, DEFAULT_PRE_START_LEAD_MS);
  assert.equal(cfg.autoArmRfidStart, true);
  assert.equal(cfg.rfidAutoArmLeadMs, 5_000);
  assert.equal(cfg.lateFlagThresholdMs, 600_000);
  assert.equal(cfg.autoArmFinishAfterLate, true);
  assert.equal(cfg.minExpectedFinishMs, 45 * 60_000);

  const roundTripped = fromWaveTimingConfig(cfg);
  assert.equal(roundTripped.preStartLeadMinutes, 5);
  assert.equal(roundTripped.autoArmLeadSeconds, 5);
  assert.equal(roundTripped.lateStartWindowMinutes, 10);
  assert.equal(roundTripped.autoArmFinishAfterLateWindow, true);
  assert.equal(roundTripped.minExpectedFinishMinutes, 45);
});

test('Step 1.2: resolveWaveReadinessPhase transitions STANDBY -> PRE_START_READY -> START_WINDOW_OPEN -> FINISH_ARMED', () => {
  const gunIso = '2026-12-07T06:00:00.000Z';
  const gunMs = Date.parse(gunIso);
  const settings: WaveTimingSettings = {
    preStartLeadMinutes: 5,
    autoArmStartRfid: true,
    autoArmLeadSeconds: 5,
    lateStartWindowMinutes: 10,
    autoArmFinishAfterLateWindow: true,
  };

  assert.equal(resolveWaveReadinessPhase(undefined, settings, gunMs), 'STANDBY');
  assert.equal(resolveWaveReadinessPhase(gunIso, settings, gunMs - 6 * 60_000), 'STANDBY');
  assert.equal(resolveWaveReadinessPhase(gunIso, settings, gunMs - 5 * 60_000), 'PRE_START_READY');
  assert.equal(resolveWaveReadinessPhase(gunIso, settings, gunMs - 30_000), 'PRE_START_READY');
  assert.equal(resolveWaveReadinessPhase(gunIso, settings, gunMs), 'START_WINDOW_OPEN');
  assert.equal(resolveWaveReadinessPhase(gunIso, settings, gunMs + 9 * 60_000), 'START_WINDOW_OPEN');
  assert.equal(resolveWaveReadinessPhase(gunIso, settings, gunMs + 10 * 60_000), 'FINISH_ARMED');
});

test('Step 1.3: resolveSharedChuteCheckpoint routes overlapping waves per runner waveId without toggling physical reader', () => {
  const startCheckpointId = 'cp_start';
  const finishCheckpointId = 'cp_finish';
  const waveStartTimes = {
    '15K Solo': '2026-12-07T05:00:00.000Z',
    '5K Solo': '2026-12-07T05:45:00.000Z',
  };
  const waveTimingSettings: Record<string, WaveTimingSettings> = {
    '15K Solo': {
      preStartLeadMinutes: 5,
      autoArmStartRfid: true,
      autoArmLeadSeconds: 5,
      lateStartWindowMinutes: 10,
      autoArmFinishAfterLateWindow: true,
      minExpectedFinishMinutes: 35,
    },
    '5K Solo': {
      preStartLeadMinutes: 5,
      autoArmStartRfid: true,
      autoArmLeadSeconds: 5,
      lateStartWindowMinutes: 10,
      autoArmFinishAfterLateWindow: true,
      minExpectedFinishMinutes: 12,
    },
  };

  // At 05:50:00:
  // - 15K Solo started 50m ago (past 10m late window + past 35m minExpectedFinish) -> Finish
  // - 5K Solo started 5m ago (still inside 10m late start window) -> Start
  const scanAt0550 = Date.parse('2026-12-07T05:50:00.000Z');
  const route15k = resolveSharedChuteCheckpoint({
    waveKey: '15K Solo',
    scanTimestampMs: scanAt0550,
    waveStartTimes,
    waveTimingSettings,
    startCheckpointId,
    finishCheckpointId,
    hasPriorStartScan: true,
  });
  assert.equal(route15k.checkpointId, finishCheckpointId);
  assert.equal(route15k.routeReason, 'wave-finish-armed');

  const route5k = resolveSharedChuteCheckpoint({
    waveKey: '5K Solo',
    scanTimestampMs: scanAt0550,
    waveStartTimes,
    waveTimingSettings,
    startCheckpointId,
    finishCheckpointId,
    hasPriorStartScan: false,
  });
  assert.equal(route5k.checkpointId, startCheckpointId);
  assert.equal(route5k.routeReason, 'wave-start-window');

  // If 5K runner already has a Start scan at 05:45:05, a scan at 05:47:00 is blocked
  // from recording as an instant finish by minExpectedFinishMinutes (12m).
  const earlyCorralRead = resolveSharedChuteCheckpoint({
    waveKey: '5K Solo',
    scanTimestampMs: Date.parse('2026-12-07T05:47:00.000Z'),
    waveStartTimes,
    waveTimingSettings,
    startCheckpointId,
    finishCheckpointId,
    hasPriorStartScan: true,
    startScanMs: Date.parse('2026-12-07T05:45:05.000Z'),
  });
  assert.equal(earlyCorralRead.checkpointId, startCheckpointId);
  assert.equal(earlyCorralRead.blockedEarlyFinish, true);
});

test('Step 1.4: SASE validateScanSequence detects MISSING_CHECKIN, LATE_NO_START, and OUT_OF_SEQUENCE without dropping scans', () => {
  const gunIso = '2026-12-07T06:00:00.000Z';

  // Valid Check-In -> Start -> Finish
  const valid = validateScanSequence({
    hasCheckInCheckpoint: true,
    hasStartCheckpoint: true,
    checkInTimestampIso: '2026-12-07T05:30:00.000Z',
    startTimestampIso: '2026-12-07T06:00:05.000Z',
    finishTimestampIso: '2026-12-07T06:45:00.000Z',
    gunStartIso: gunIso,
    lateFlagThresholdMs: 600_000,
  });
  assert.equal(valid.state, 'FINISHED');
  assert.deepEqual(valid.anomalies, []);

  // Missing Check-In on Start/Finish
  const missingCheckin = validateScanSequence({
    hasCheckInCheckpoint: true,
    hasStartCheckpoint: true,
    startTimestampIso: '2026-12-07T06:00:05.000Z',
    finishTimestampIso: '2026-12-07T06:45:00.000Z',
    gunStartIso: gunIso,
    lateFlagThresholdMs: 600_000,
  });
  assert.ok(missingCheckin.anomalies.includes('MISSING_CHECKIN'));

  // Late crossing after gunTime + lateThresholdMs without Start scan -> LATE_NO_START + OUT_OF_SEQUENCE
  const lateNoStart = validateScanSequence({
    hasCheckInCheckpoint: true,
    hasStartCheckpoint: true,
    checkInTimestampIso: '2026-12-07T05:30:00.000Z',
    finishTimestampIso: '2026-12-07T06:12:00.000Z',
    gunStartIso: gunIso,
    lateFlagThresholdMs: 600_000,
  });
  assert.ok(lateNoStart.anomalies.includes('LATE_NO_START'));
  assert.ok(lateNoStart.anomalies.includes('OUT_OF_SEQUENCE'));

  // Start after Finish -> OUT_OF_SEQUENCE
  const startAfterFinish = validateScanSequence({
    hasCheckInCheckpoint: true,
    hasStartCheckpoint: true,
    checkInTimestampIso: '2026-12-07T05:30:00.000Z',
    startTimestampIso: '2026-12-07T06:50:00.000Z',
    finishTimestampIso: '2026-12-07T06:45:00.000Z',
    gunStartIso: gunIso,
    lateFlagThresholdMs: 600_000,
  });
  assert.ok(startAfterFinish.anomalies.includes('OUT_OF_SEQUENCE'));

  // Min expected finish floor triggers OUT_OF_SEQUENCE + implausibleFinishFlag in computeResults
  const checkpoints: Checkpoint[] = [
    { id: 'checkin', label: 'Check-In', order: 0, type: 'checkin' },
    { id: 'start', label: 'Start', order: 1, type: 'start' },
    { id: 'finish', label: 'Finish', order: 2, type: 'finish' },
  ];
  const runners: RunnerProfile[] = [
    { uid: 'u1', raceId: 'r1', fullName: 'Too Fast Finish', bibNumber: '501', distance: '15K', gender: 'male', age: 29, createdAt: '2026-12-01T00:00:00Z' },
  ];
  const reads: ChipRead[] = [
    { id: 'c1', raceId: 'r1', bibNumber: '501', checkpointId: 'checkin', timestamp: '2026-12-07T05:00:00.000Z', source: 'manual', recordedBy: 'op', createdAt: '2026-12-07T05:00:00.000Z' },
    { id: 's1', raceId: 'r1', bibNumber: '501', checkpointId: 'start', timestamp: '2026-12-07T05:30:02.000Z', source: 'rfid-bridge', recordedBy: 'op', createdAt: '2026-12-07T05:30:02.000Z' },
    { id: 'f1', raceId: 'r1', bibNumber: '501', checkpointId: 'finish', timestamp: '2026-12-07T05:33:00.000Z', source: 'rfid-bridge', recordedBy: 'op', createdAt: '2026-12-07T05:33:00.000Z' },
  ];
  const computed = computeResults(checkpoints, reads, runners, [], {
    waveStartTimes: { '15K Solo': '2026-12-07T05:30:00.000Z' },
    waveTimingSettings: {
      '15K Solo': {
        preStartLeadMinutes: 5,
        autoArmStartRfid: true,
        autoArmLeadSeconds: 5,
        lateStartWindowMinutes: 10,
        autoArmFinishAfterLateWindow: true,
        minExpectedFinishMinutes: 35,
      },
    },
  });
  assert.equal(computed[0].implausibleFinishFlag, true);
  assert.ok(mapSequenceFlagsToAnomalyCodes(computed[0]).includes('OUT_OF_SEQUENCE'));
});

test('Step 1.5: SEQUENCE_ANOMALY_META and formatSequenceAnomalyLabel produce plain non-technical labels with zero underscores', () => {
  assert.equal(formatSequenceAnomalyLabel('MISSING_CHECKIN'), 'Missing Check-In');
  assert.equal(formatSequenceAnomalyLabel('LATE_NO_START'), 'Late without Start');
  assert.equal(formatSequenceAnomalyLabel('OUT_OF_SEQUENCE'), 'Out of Order');

  for (const [code, meta] of Object.entries(SEQUENCE_ANOMALY_META)) {
    assert.equal(meta.label.includes('_'), false, `${code} label contains underscore: ${meta.label}`);
    assert.equal(meta.shortLabel.includes('_'), false, `${code} shortLabel contains underscore: ${meta.shortLabel}`);
    assert.equal(meta.description.includes('_'), false, `${code} description contains underscore: ${meta.description}`);
    assert.equal(meta.label.includes('\u2014'), false, `${code} label contains em dash`);
    assert.equal(meta.description.includes('\u2014'), false, `${code} description contains em dash`);
  }
});
