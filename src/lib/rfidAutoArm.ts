import type { Race, WaveReadinessPhase, WaveTimingConfig, WaveTimingSettings } from '../types';

export const DEFAULT_RFID_AUTO_ARM_LEAD_MS = 5000;
export const DEFAULT_RFID_AUTO_ARM_LATE_GRACE_MS = 30_000;
export const DEFAULT_FINISH_AUTO_ARM_GRACE_MS = 120_000;
export const DEFAULT_LATE_START_WINDOW_MINUTES = 10;
export const DEFAULT_PRE_START_LEAD_MINUTES = 5;
export const DEFAULT_PRE_START_LEAD_MS = DEFAULT_PRE_START_LEAD_MINUTES * 60_000;

export const DEFAULT_WAVE_TIMING_SETTINGS: WaveTimingSettings = {
  preStartLeadMinutes: DEFAULT_PRE_START_LEAD_MINUTES,
  autoArmStartRfid: true,
  autoArmLeadSeconds: 5,
  lateStartWindowMinutes: DEFAULT_LATE_START_WINDOW_MINUTES,
  autoArmFinishAfterLateWindow: true,
};

export interface AutoArmTriggerCandidate {
  waveKey: string;
  waveStartIso: string;
  waveStartMs: number;
  armAtMs: number;
  msUntilArm: number;
  msUntilGun: number;
  state: 'waiting' | 'due-now' | 'already-triggered' | 'expired';
}

export interface AutoArmEvaluationResult {
  dueWave?: AutoArmTriggerCandidate;
  nextUpcoming?: AutoArmTriggerCandidate;
  candidates: AutoArmTriggerCandidate[];
}

export interface WaveFinishHandoffCandidate {
  waveKey: string;
  waveStartIso: string;
  waveStartMs: number;
  lateWindowEndMs: number;
  lateStartWindowMinutes: number;
  msUntilLateWindowEnd: number;
  state: 'pre-gun' | 'start-window-open' | 'due-finish-arm' | 'already-handed-off' | 'expired' | 'disabled';
}

export interface WaveLifecycleEvaluationResult {
  dueStartWave?: AutoArmTriggerCandidate;
  nextUpcomingStart?: AutoArmTriggerCandidate;
  activeStartWindowWaves: WaveFinishHandoffCandidate[];
  dueFinishHandoffWave?: WaveFinishHandoffCandidate;
  startCandidates: AutoArmTriggerCandidate[];
  finishCandidates: WaveFinishHandoffCandidate[];
}

export function makeAutoArmTriggerKey(waveKey: string, waveStartIso: string): string {
  return `${waveKey.trim()}|${waveStartIso.trim()}`;
}

export function makeFinishAutoArmTriggerKey(waveKey: string, waveStartIso: string): string {
  return `finish|${waveKey.trim()}|${waveStartIso.trim()}`;
}

export function resolveWaveTimingSettings(
  race: Pick<Race, 'waveTimingSettings'> | undefined,
  waveKey: string,
  fallbackAutoArmStart = true,
): WaveTimingSettings {
  const map = race?.waveTimingSettings;
  const trimmedKey = (waveKey || '').trim();
  const baseDistanceKey = trimmedKey.replace(/\s+(Solo|Duo|Trio|Group|Free Slots)$/i, '').trim();
  const raw = (map && (map[trimmedKey] || (baseDistanceKey ? map[baseDistanceKey] : undefined))) || undefined;

  const preStartMin = Number(raw?.preStartLeadMinutes);
  const leadSec = Number(raw?.autoArmLeadSeconds);
  const lateMin = Number(raw?.lateStartWindowMinutes);
  const minFinishMin = Number(raw?.minExpectedFinishMinutes);
  const normalizedMinFinish =
    raw?.minExpectedFinishMinutes !== undefined && Number.isFinite(minFinishMin) && minFinishMin > 0
      ? Math.max(1, Math.min(1440, Math.round(minFinishMin)))
      : undefined;
  return {
    preStartLeadMinutes: Number.isFinite(preStartMin)
      ? Math.max(0, Math.min(120, Math.round(preStartMin)))
      : DEFAULT_PRE_START_LEAD_MINUTES,
    autoArmStartRfid: typeof raw?.autoArmStartRfid === 'boolean' ? raw.autoArmStartRfid : fallbackAutoArmStart,
    autoArmLeadSeconds: Number.isFinite(leadSec) ? Math.max(0, Math.min(120, Math.round(leadSec))) : DEFAULT_WAVE_TIMING_SETTINGS.autoArmLeadSeconds,
    lateStartWindowMinutes: Number.isFinite(lateMin) ? Math.max(1, Math.min(180, Math.round(lateMin))) : DEFAULT_WAVE_TIMING_SETTINGS.lateStartWindowMinutes,
    autoArmFinishAfterLateWindow: typeof raw?.autoArmFinishAfterLateWindow === 'boolean'
      ? raw.autoArmFinishAfterLateWindow
      : DEFAULT_WAVE_TIMING_SETTINGS.autoArmFinishAfterLateWindow,
    ...(normalizedMinFinish !== undefined ? { minExpectedFinishMinutes: normalizedMinFinish } : {}),
  };
}

export function normalizeWaveIdSlug(waveKey: string): string {
  return (waveKey || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'wave';
}

export function toWaveTimingConfig(
  waveKey: string,
  scheduledGunTimeIso: string,
  settings: WaveTimingSettings,
): WaveTimingConfig {
  const normalized = resolveWaveTimingSettings({ waveTimingSettings: { [waveKey]: settings } }, waveKey, settings.autoArmStartRfid);
  const preStartMinutes = normalized.preStartLeadMinutes ?? DEFAULT_PRE_START_LEAD_MINUTES;
  return {
    waveId: normalizeWaveIdSlug(waveKey),
    distanceLabel: waveKey.trim(),
    scheduledGunTimeIso: scheduledGunTimeIso.trim(),
    preStartLeadMs: preStartMinutes * 60_000,
    autoArmRfidStart: normalized.autoArmStartRfid,
    rfidAutoArmLeadMs: normalized.autoArmLeadSeconds * 1000,
    lateFlagThresholdMs: normalized.lateStartWindowMinutes * 60_000,
    autoArmFinishAfterLate: normalized.autoArmFinishAfterLateWindow,
    ...(normalized.minExpectedFinishMinutes !== undefined
      ? { minExpectedFinishMs: normalized.minExpectedFinishMinutes * 60_000 }
      : {}),
  };
}

export function fromWaveTimingConfig(config: WaveTimingConfig): WaveTimingSettings {
  const preStartMinutes = Number.isFinite(config.preStartLeadMs)
    ? Math.max(0, Math.min(120, Math.round(config.preStartLeadMs / 60_000)))
    : DEFAULT_PRE_START_LEAD_MINUTES;
  const leadSec = Number.isFinite(config.rfidAutoArmLeadMs)
    ? Math.max(0, Math.min(120, Math.round(config.rfidAutoArmLeadMs / 1000)))
    : DEFAULT_WAVE_TIMING_SETTINGS.autoArmLeadSeconds;
  const lateMin = Number.isFinite(config.lateFlagThresholdMs)
    ? Math.max(1, Math.min(180, Math.round(config.lateFlagThresholdMs / 60_000)))
    : DEFAULT_LATE_START_WINDOW_MINUTES;
  const minFinishMin =
    config.minExpectedFinishMs !== undefined && Number.isFinite(config.minExpectedFinishMs) && config.minExpectedFinishMs > 0
      ? Math.max(1, Math.min(1440, Math.round(config.minExpectedFinishMs / 60_000)))
      : undefined;
  return {
    preStartLeadMinutes: preStartMinutes,
    autoArmStartRfid: Boolean(config.autoArmRfidStart),
    autoArmLeadSeconds: leadSec,
    lateStartWindowMinutes: lateMin,
    autoArmFinishAfterLateWindow: Boolean(config.autoArmFinishAfterLate),
    ...(minFinishMin !== undefined ? { minExpectedFinishMinutes: minFinishMin } : {}),
  };
}

export function resolveWaveReadinessPhase(
  waveStartIso: string | undefined,
  settings: WaveTimingSettings,
  nowMs: number,
): WaveReadinessPhase {
  if (!waveStartIso) return 'STANDBY';
  const gunMs = Date.parse(waveStartIso);
  if (!Number.isFinite(gunMs)) return 'STANDBY';
  const preStartLeadMs = Math.max(0, settings.preStartLeadMinutes ?? DEFAULT_PRE_START_LEAD_MINUTES) * 60_000;
  const lateThresholdMs = Math.max(1, settings.lateStartWindowMinutes || DEFAULT_LATE_START_WINDOW_MINUTES) * 60_000;
  if (nowMs < gunMs - preStartLeadMs) return 'STANDBY';
  if (nowMs < gunMs) return 'PRE_START_READY';
  if (nowMs < gunMs + lateThresholdMs) return 'START_WINDOW_OPEN';
  return 'FINISH_ARMED';
}

export interface SharedChuteRouteDecision {
  checkpointId: string;
  routeReason: 'wave-start-window' | 'wave-finish-armed' | 'early-finish-blocked' | 'fallback';
  blockedEarlyFinish: boolean;
}

/**
 * Resolves Start vs Finish checkpoint per runner wave on a shared single-chute VF-787P setup.
 * Keeps the physical reader live while routing each EPC according to its own wave clock,
 * late-start window, and minimum expected finish safety floor.
 */
export function resolveSharedChuteCheckpoint(params: {
  waveKey: string;
  scanTimestampMs: number;
  waveStartTimes?: Record<string, string>;
  waveTimingSettings?: Record<string, WaveTimingSettings>;
  startCheckpointId?: string;
  finishCheckpointId?: string;
  hasPriorStartScan: boolean;
  startScanMs?: number;
}): SharedChuteRouteDecision {
  const {
    waveKey,
    scanTimestampMs,
    waveStartTimes,
    waveTimingSettings,
    startCheckpointId,
    finishCheckpointId,
    hasPriorStartScan,
    startScanMs,
  } = params;

  const fallbackId = finishCheckpointId || startCheckpointId || '';
  if (!startCheckpointId || !finishCheckpointId || startCheckpointId === finishCheckpointId) {
    return { checkpointId: fallbackId, routeReason: 'fallback', blockedEarlyFinish: false };
  }

  const trimmed = (waveKey || '').trim();
  const base = trimmed.replace(/\s+(Solo|Duo|Trio|Group|Free Slots)$/i, '').trim();
  const gunIso = waveStartTimes?.[trimmed] || (base ? waveStartTimes?.[base] : undefined);
  const gunMs = gunIso ? Date.parse(gunIso) : Number.NaN;
  if (!Number.isFinite(gunMs)) {
    return { checkpointId: startCheckpointId, routeReason: 'fallback', blockedEarlyFinish: false };
  }

  const settings = resolveWaveTimingSettings({ waveTimingSettings }, trimmed);
  const lateWindowEndMs = gunMs + settings.lateStartWindowMinutes * 60_000;
  const minExpectedFinishMs = settings.minExpectedFinishMinutes
    ? settings.minExpectedFinishMinutes * 60_000
    : 0;
  const referenceStartMs = startScanMs && Number.isFinite(startScanMs) ? startScanMs : gunMs;

  if (scanTimestampMs < lateWindowEndMs && !hasPriorStartScan) {
    return {
      checkpointId: startCheckpointId,
      routeReason: 'wave-start-window',
      blockedEarlyFinish: false,
    };
  }

  if (minExpectedFinishMs > 0 && scanTimestampMs - referenceStartMs < minExpectedFinishMs) {
    return {
      checkpointId: startCheckpointId,
      routeReason: 'early-finish-blocked',
      blockedEarlyFinish: true,
    };
  }

  if (settings.autoArmFinishAfterLateWindow && scanTimestampMs >= lateWindowEndMs) {
    return {
      checkpointId: finishCheckpointId,
      routeReason: 'wave-finish-armed',
      blockedEarlyFinish: false,
    };
  }

  if (hasPriorStartScan) {
    return {
      checkpointId: finishCheckpointId,
      routeReason: 'wave-finish-armed',
      blockedEarlyFinish: false,
    };
  }

  return {
    checkpointId: startCheckpointId,
    routeReason: 'wave-start-window',
    blockedEarlyFinish: false,
  };
}

/**
 * Returns true when a runner has no Start scan and was scanned after the
 * wave's configured late start window (default 10 minutes after gun start).
 */
export function isLateScanWithoutStart(params: {
  scanTimestampIso: string | undefined;
  waveGunStartIso: string | undefined;
  lateStartWindowMinutes?: number;
  hasStartScan: boolean;
}): boolean {
  if (params.hasStartScan) return false;
  if (!params.scanTimestampIso || !params.waveGunStartIso) return false;
  const scanMs = Date.parse(params.scanTimestampIso);
  const gunMs = Date.parse(params.waveGunStartIso);
  if (!Number.isFinite(scanMs) || !Number.isFinite(gunMs)) return false;
  const lateMinutes = Math.max(1, Number(params.lateStartWindowMinutes) || DEFAULT_LATE_START_WINDOW_MINUTES);
  return scanMs > gunMs + lateMinutes * 60_000;
}

export function evaluateAutoArmSchedule(params: {
  enabled: boolean;
  waveStartTimes?: Record<string, string>;
  nowMs: number;
  triggeredKeys: ReadonlySet<string>;
  leadMs?: number;
  maxLateGraceMs?: number;
}): AutoArmEvaluationResult {
  const {
    enabled,
    waveStartTimes,
    nowMs,
    triggeredKeys,
    leadMs = DEFAULT_RFID_AUTO_ARM_LEAD_MS,
    maxLateGraceMs = DEFAULT_RFID_AUTO_ARM_LATE_GRACE_MS,
  } = params;

  if (!enabled || !waveStartTimes) {
    return { candidates: [] };
  }

  const safeLeadMs = Math.max(0, Math.round(leadMs));
  const safeLateGraceMs = Math.max(0, Math.round(maxLateGraceMs));
  const candidates: AutoArmTriggerCandidate[] = [];

  for (const [waveKey, waveStartIso] of Object.entries(waveStartTimes)) {
    if (typeof waveStartIso !== 'string' || !waveStartIso.trim()) continue;
    const waveStartMs = Date.parse(waveStartIso);
    if (!Number.isFinite(waveStartMs)) continue;

    const armAtMs = waveStartMs - safeLeadMs;
    const msUntilArm = Math.max(0, armAtMs - nowMs);
    const msUntilGun = waveStartMs - nowMs;
    const key = makeAutoArmTriggerKey(waveKey, waveStartIso);

    let state: AutoArmTriggerCandidate['state'];
    if (triggeredKeys.has(key)) {
      state = 'already-triggered';
    } else if (nowMs > waveStartMs + safeLateGraceMs) {
      state = 'expired';
    } else if (nowMs >= armAtMs) {
      state = 'due-now';
    } else {
      state = 'waiting';
    }

    candidates.push({
      waveKey,
      waveStartIso,
      waveStartMs,
      armAtMs,
      msUntilArm,
      msUntilGun,
      state,
    });
  }

  candidates.sort((a, b) => a.waveStartMs - b.waveStartMs || a.waveKey.localeCompare(b.waveKey, undefined, { numeric: true }));

  const dueWave = candidates.find((c) => c.state === 'due-now');
  const nextUpcoming = candidates.find((c) => c.state === 'waiting');

  return { dueWave, nextUpcoming, candidates };
}

/**
 * Full per-distance wave auto-arm lifecycle evaluator:
 * 1) Arms Start RFID at `T - waveSettings.autoArmLeadSeconds` for waves with `autoArmStartRfid: true`.
 * 2) Tracks each started wave's open late-start window `[gun, gun + lateStartWindowMinutes]`.
 * 3) Once a wave's late-start window elapses and NO other wave is currently inside its active
 *    start window (or about to start within 60 seconds), returns `dueFinishHandoffWave` so the
 *    Timing Console automatically arms the Finish Line RFID checkpoint.
 */
export function evaluateWaveAutoArmLifecycle(params: {
  globalAutoArmEnabled: boolean;
  waveStartTimes?: Record<string, string>;
  waveTimingSettings?: Record<string, WaveTimingSettings>;
  nowMs: number;
  triggeredStartKeys: ReadonlySet<string>;
  triggeredFinishKeys: ReadonlySet<string>;
  maxLateGraceMs?: number;
  maxFinishHandoffGraceMs?: number;
}): WaveLifecycleEvaluationResult {
  const {
    globalAutoArmEnabled,
    waveStartTimes,
    waveTimingSettings,
    nowMs,
    triggeredStartKeys,
    triggeredFinishKeys,
    maxLateGraceMs = DEFAULT_RFID_AUTO_ARM_LATE_GRACE_MS,
    maxFinishHandoffGraceMs = DEFAULT_FINISH_AUTO_ARM_GRACE_MS,
  } = params;

  if (!waveStartTimes) {
    return {
      activeStartWindowWaves: [],
      startCandidates: [],
      finishCandidates: [],
    };
  }

  const safeLateGraceMs = Math.max(0, Math.round(maxLateGraceMs));
  const safeFinishGraceMs = Math.max(0, Math.round(maxFinishHandoffGraceMs));
  const startCandidates: AutoArmTriggerCandidate[] = [];
  const finishCandidates: WaveFinishHandoffCandidate[] = [];

  for (const [waveKey, waveStartIso] of Object.entries(waveStartTimes)) {
    if (typeof waveStartIso !== 'string' || !waveStartIso.trim()) continue;
    const waveStartMs = Date.parse(waveStartIso);
    if (!Number.isFinite(waveStartMs)) continue;

    const settings = resolveWaveTimingSettings({ waveTimingSettings }, waveKey, globalAutoArmEnabled);
    const leadMs = settings.autoArmLeadSeconds * 1000;
    const armAtMs = waveStartMs - leadMs;
    const msUntilArm = Math.max(0, armAtMs - nowMs);
    const msUntilGun = waveStartMs - nowMs;

    if (globalAutoArmEnabled && settings.autoArmStartRfid) {
      const startKey = makeAutoArmTriggerKey(waveKey, waveStartIso);
      let startState: AutoArmTriggerCandidate['state'];
      if (triggeredStartKeys.has(startKey)) {
        startState = 'already-triggered';
      } else if (nowMs > waveStartMs + safeLateGraceMs) {
        startState = 'expired';
      } else if (nowMs >= armAtMs) {
        startState = 'due-now';
      } else {
        startState = 'waiting';
      }
      startCandidates.push({
        waveKey,
        waveStartIso,
        waveStartMs,
        armAtMs,
        msUntilArm,
        msUntilGun,
        state: startState,
      });
    }

    const lateWindowMs = settings.lateStartWindowMinutes * 60_000;
    const lateWindowEndMs = waveStartMs + lateWindowMs;
    const msUntilLateWindowEnd = Math.max(0, lateWindowEndMs - nowMs);
    const finishKey = makeFinishAutoArmTriggerKey(waveKey, waveStartIso);

    let finishState: WaveFinishHandoffCandidate['state'];
    if (!settings.autoArmFinishAfterLateWindow) {
      finishState = 'disabled';
    } else if (triggeredFinishKeys.has(finishKey)) {
      finishState = 'already-handed-off';
    } else if (nowMs < waveStartMs) {
      finishState = 'pre-gun';
    } else if (nowMs < lateWindowEndMs) {
      finishState = 'start-window-open';
    } else if (nowMs > lateWindowEndMs + safeFinishGraceMs) {
      finishState = 'expired';
    } else {
      finishState = 'due-finish-arm';
    }

    finishCandidates.push({
      waveKey,
      waveStartIso,
      waveStartMs,
      lateWindowEndMs,
      lateStartWindowMinutes: settings.lateStartWindowMinutes,
      msUntilLateWindowEnd,
      state: finishState,
    });
  }

  startCandidates.sort((a, b) => a.waveStartMs - b.waveStartMs || a.waveKey.localeCompare(b.waveKey, undefined, { numeric: true }));
  finishCandidates.sort((a, b) => a.lateWindowEndMs - b.lateWindowEndMs || a.waveKey.localeCompare(b.waveKey, undefined, { numeric: true }));

  const dueStartWave = startCandidates.find((c) => c.state === 'due-now');
  const nextUpcomingStart = startCandidates.find((c) => c.state === 'waiting');
  const activeStartWindowWaves = finishCandidates.filter((c) => c.state === 'start-window-open');
  const anotherWaveStartingSoon = startCandidates.some(
    (c) => c.state === 'waiting' && c.msUntilGun <= 60_000,
  );
  const dueFinishHandoffWave =
    !dueStartWave && activeStartWindowWaves.length === 0 && !anotherWaveStartingSoon
      ? finishCandidates.find((c) => c.state === 'due-finish-arm')
      : undefined;

  return {
    dueStartWave,
    nextUpcomingStart,
    activeStartWindowWaves,
    dueFinishHandoffWave,
    startCandidates,
    finishCandidates,
  };
}
