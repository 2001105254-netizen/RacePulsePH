export const DEFAULT_RFID_AUTO_ARM_LEAD_MS = 5000;
export const DEFAULT_RFID_AUTO_ARM_LATE_GRACE_MS = 30_000;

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

export function makeAutoArmTriggerKey(waveKey: string, waveStartIso: string): string {
  return `${waveKey.trim()}|${waveStartIso.trim()}`;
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
