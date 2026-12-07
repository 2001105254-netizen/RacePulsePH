import { runnerEntryCategory, runnerWaveLabel } from './raceEntry';
import { getCheckpointByType, getWaveStartTime } from './timing';
import type { Race, RunnerCourseStatus, RunnerResult } from '../types';

export interface CategoryRemainingSummary {
  key: string;
  label: string;
  distance: string;
  registered: number;
  started: number;
  finished: number;
  flaggedFinished: number;
  disqualified: number;
  inCorral: number;
  pending: number;
  remainingOnCourse: number;
  waveLive: boolean;
}

export interface RemainingRunnersSummary {
  categories: CategoryRemainingSummary[];
  totalRegistered: number;
  totalFinished: number;
  totalFlaggedFinished: number;
  totalDisqualified: number;
  totalRemainingOnCourse: number;
}

export function getRunnerCourseStatus(
  result: Pick<RunnerResult, 'disqualified' | 'finishTime' | 'finishSeconds' | 'startStatus' | 'splits' | 'courseStatus'> | undefined,
  finishCheckpointId?: string,
): RunnerCourseStatus {
  if (!result) return 'pending';
  if (result.disqualified) return 'disqualified';
  const hasFinishSplit = Boolean(
    finishCheckpointId && result.splits?.some((split) => split.checkpointId === finishCheckpointId),
  );
  if (result.finishTime !== undefined || result.finishSeconds !== undefined || hasFinishSplit) {
    return 'finished';
  }
  if (result.courseStatus === 'finished') return 'finished';
  if (result.startStatus === 'scanned' || result.startStatus === 'course-fallback') {
    return 'on-course';
  }
  if (result.startStatus === 'corral-fallback') {
    return 'in-corral';
  }
  return 'pending';
}

export function isRunnerFlagged(
  result: Pick<RunnerResult, 'missingStartScan' | 'implausibleFinishFlag' | 'finishReviewRequired' | 'missingIntermediateLabels' | 'penaltySeconds'> | undefined,
): boolean {
  if (!result) return false;
  return Boolean(
    result.missingStartScan
    || result.implausibleFinishFlag
    || result.finishReviewRequired
    || (result.penaltySeconds && result.penaltySeconds > 0)
    || (result.missingIntermediateLabels && result.missingIntermediateLabels.length > 0),
  );
}

function isWaveActiveNow(waveStart?: string, nowMs = Date.now()): boolean {
  if (!waveStart) return false;
  const parsed = Date.parse(waveStart);
  return Number.isFinite(parsed) && parsed <= nowMs;
}

function parseDistanceSortKm(distance: string, configuredDistances?: Race['distances']): number {
  const configured = configuredDistances?.find(
    (d) => d.label.trim().toUpperCase() === distance.trim().toUpperCase(),
  );
  if (configured && Number.isFinite(configured.km)) return configured.km;
  const match = /(\d+(?:\.\d+)?)\s*(?:k|km)?\b/i.exec(distance.trim());
  return match ? Number(match[1]) : Number.POSITIVE_INFINITY;
}

export function computeRemainingRunnersByCategory(params: {
  results: RunnerResult[];
  race: Pick<Race, 'distances' | 'checkpoints' | 'gunStartTime' | 'waveStartTimes'>;
  nowMs?: number;
}): RemainingRunnersSummary {
  const { results, race, nowMs = Date.now() } = params;
  const finishCheckpoint = getCheckpointByType(race.checkpoints || [], 'finish')
    || [...(race.checkpoints || [])].sort((a, b) => a.order - b.order).at(-1);
  const finishCheckpointId = finishCheckpoint?.id;

  const categoriesPerDistance = new Map<string, Set<string>>();
  for (const result of results) {
    const profile = result.runnerProfile;
    if (!profile) continue;
    const dist = (profile.distance || 'Unassigned').trim();
    const entryCat = runnerEntryCategory(profile);
    const set = categoriesPerDistance.get(dist) ?? new Set<string>();
    set.add(entryCat);
    categoriesPerDistance.set(dist, set);
  }

  interface BucketAccumulator {
    key: string;
    label: string;
    distance: string;
    entryCategory?: ReturnType<typeof runnerEntryCategory>;
    registered: number;
    explicitStartedOrCorral: number;
    onCourseDirect: number;
    finished: number;
    flaggedFinished: number;
    disqualified: number;
    inCorral: number;
    pending: number;
  }

  const buckets = new Map<string, BucketAccumulator>();
  const ensureBucket = (
    key: string,
    label: string,
    distance: string,
    entryCategory?: ReturnType<typeof runnerEntryCategory>,
  ): BucketAccumulator => {
    const existing = buckets.get(key);
    if (existing) return existing;
    const created: BucketAccumulator = {
      key,
      label,
      distance,
      entryCategory,
      registered: 0,
      explicitStartedOrCorral: 0,
      onCourseDirect: 0,
      finished: 0,
      flaggedFinished: 0,
      disqualified: 0,
      inCorral: 0,
      pending: 0,
    };
    buckets.set(key, created);
    return created;
  };

  for (const dist of race.distances || []) {
    const clean = dist.label.trim();
    if (!clean) continue;
    const entryCats = categoriesPerDistance.get(clean);
    if (!entryCats || (entryCats.size <= 1 && (entryCats.size === 0 || entryCats.has('solo')))) {
      ensureBucket(clean, clean, clean, 'solo');
    }
  }

  for (const result of results) {
    const profile = result.runnerProfile;
    const distance = (profile?.distance || 'Unassigned').trim();
    const entryCat = profile ? runnerEntryCategory(profile) : 'solo';
    const hasMultiEntryCats = (categoriesPerDistance.get(distance)?.size ?? 0) > 1 || entryCat !== 'solo';
    const key = hasMultiEntryCats && profile ? runnerWaveLabel(profile) : distance;
    const label = key;
    const bucket = ensureBucket(key, label, distance, entryCat);

    bucket.registered += 1;
    const status = getRunnerCourseStatus(result, finishCheckpointId);
    if (status === 'disqualified') {
      bucket.disqualified += 1;
      continue;
    }
    if (result.startStatus === 'scanned' || result.corralVerified) {
      bucket.explicitStartedOrCorral += 1;
    }
    if (status === 'finished') {
      bucket.finished += 1;
      if (result.missingStartScan) bucket.flaggedFinished += 1;
      continue;
    }
    if (status === 'on-course') {
      bucket.onCourseDirect += 1;
      continue;
    }
    if (status === 'in-corral') {
      bucket.inCorral += 1;
      continue;
    }
    bucket.pending += 1;
  }

  const categories: CategoryRemainingSummary[] = [...buckets.values()]
    .map((bucket) => {
      const waveStart = getWaveStartTime(race, bucket.distance, bucket.entryCategory);
      const waveLive = isWaveActiveNow(waveStart, nowMs);
      const hasCorralOrStartTracking = bucket.explicitStartedOrCorral > 0 || bucket.inCorral > 0;
      const remainingOnCourse = waveLive
        ? hasCorralOrStartTracking
          ? bucket.onCourseDirect + bucket.inCorral
          : bucket.onCourseDirect + bucket.pending
        : bucket.onCourseDirect;
      const started = bucket.finished + remainingOnCourse;
      return {
        key: bucket.key,
        label: bucket.label,
        distance: bucket.distance,
        registered: bucket.registered,
        started,
        finished: bucket.finished,
        flaggedFinished: bucket.flaggedFinished,
        disqualified: bucket.disqualified,
        inCorral: waveLive ? 0 : bucket.inCorral,
        pending: waveLive && !hasCorralOrStartTracking ? 0 : bucket.pending,
        remainingOnCourse,
        waveLive,
      };
    })
    .sort((a, b) => {
      const kmA = parseDistanceSortKm(a.distance, race.distances);
      const kmB = parseDistanceSortKm(b.distance, race.distances);
      if (kmA !== kmB) return kmA - kmB;
      return a.label.localeCompare(b.label, undefined, { numeric: true });
    });

  return {
    categories,
    totalRegistered: categories.reduce((sum, c) => sum + c.registered, 0),
    totalFinished: categories.reduce((sum, c) => sum + c.finished, 0),
    totalFlaggedFinished: categories.reduce((sum, c) => sum + c.flaggedFinished, 0),
    totalDisqualified: categories.reduce((sum, c) => sum + c.disqualified, 0),
    totalRemainingOnCourse: categories.reduce((sum, c) => sum + c.remainingOnCourse, 0),
  };
}
