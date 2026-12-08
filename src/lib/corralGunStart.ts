import { buildChipReadId } from './chipReadId';
import { getRunnerCourseStatus } from './courseTracking';
import { runnerEntryCategory, runnerWaveLabel } from './raceEntry';
import { compareReadOrder, getWaveStartTime, selectValidStartRead } from './timing';
import type { ChipRead, Race, RunnerProfile, RunnerResult } from '../types';

export interface BuildCorralGunStartParams {
  race: Pick<Race, 'id' | 'gunStartTime' | 'waveStartTimes' | 'finishReviewWindowMs' | 'completedAt' | 'disqualifiedBibs'>;
  runners: RunnerProfile[];
  startCheckpointId: string;
  startCheckpointIds?: string[];
  checkInCheckpointId?: string;
  chipReads: ChipRead[];
  results?: RunnerResult[];
  recordedBy: string;
  distanceWave?: string;
  targetBibs?: string[];
  allowPending?: boolean;
}

export interface CorralGunStartBuildResult {
  records: ChipRead[];
  waveStartTime?: string;
  skippedAlreadyStarted: number;
  skippedOnCourse: number;
  skippedNotInCorral: number;
  skippedLinkedOrDisqualified: number;
  skippedNoGunTime: number;
}

function normalizeBibKey(bibNumber?: string): string {
  return (bibNumber || '').trim().toUpperCase();
}

export function isRunnerEligibleForCorralGunStart(
  runner: Pick<RunnerProfile, 'startsAfterBib'>,
  startStatus: RunnerResult['startStatus'],
  isDisqualified = false,
  allowPending = false,
): boolean {
  const statusAllowed = startStatus === 'corral-fallback' || (allowPending && startStatus === 'pending');
  return statusAllowed && !runner.startsAfterBib && !isDisqualified;
}

export function buildCorralGunStartReads({
  race,
  runners,
  startCheckpointId,
  startCheckpointIds,
  checkInCheckpointId,
  chipReads,
  results,
  recordedBy,
  distanceWave,
  targetBibs,
  allowPending = false,
}: BuildCorralGunStartParams): CorralGunStartBuildResult {
  const emptyResult: CorralGunStartBuildResult = {
    records: [],
    skippedAlreadyStarted: 0,
    skippedOnCourse: 0,
    skippedNotInCorral: 0,
    skippedLinkedOrDisqualified: 0,
    skippedNoGunTime: 0,
  };

  const trimmedStartId = startCheckpointId.trim();
  const trimmedRecordedBy = recordedBy.trim();
  if (race.completedAt || !trimmedStartId || !trimmedRecordedBy) {
    return emptyResult;
  }

  const resolvedStartIds = new Set(
    startCheckpointIds && startCheckpointIds.length > 0 ? startCheckpointIds : [trimmedStartId],
  );

  const resultByBib = new Map<string, RunnerResult>();
  for (const r of results || []) {
    const key = normalizeBibKey(r.bibNumber);
    if (key && !resultByBib.has(key)) {
      resultByBib.set(key, r);
    }
  }

  const startReadsByBib = new Map<string, ChipRead[]>();
  const checkedInBibs = new Set<string>();
  for (const read of chipReads) {
    if (read.raceId !== race.id) continue;
    const key = normalizeBibKey(read.bibNumber);
    if (!key) continue;
    if (resolvedStartIds.has(read.checkpointId)) {
      const list = startReadsByBib.get(key) ?? [];
      list.push(read);
      startReadsByBib.set(key, list);
    } else if (checkInCheckpointId && read.checkpointId === checkInCheckpointId) {
      checkedInBibs.add(key);
    }
  }
  for (const list of startReadsByBib.values()) {
    list.sort(compareReadOrder);
  }

  const targetBibSet = targetBibs
    ? new Set(targetBibs.map((bib) => normalizeBibKey(bib)).filter(Boolean))
    : null;

  const seenBibs = new Set<string>();
  const records: ChipRead[] = [];
  let resolvedWaveStartTime: string | undefined;
  let skippedAlreadyStarted = 0;
  let skippedOnCourse = 0;
  let skippedNotInCorral = 0;
  let skippedLinkedOrDisqualified = 0;
  let skippedNoGunTime = 0;

  for (const runner of runners) {
    const trimmedBib = runner.bibNumber.trim();
    const bibKey = normalizeBibKey(trimmedBib);
    if (!bibKey || seenBibs.has(bibKey)) continue;
    if (distanceWave && runnerWaveLabel(runner) !== distanceWave) continue;
    if (targetBibSet && !targetBibSet.has(bibKey)) continue;
    seenBibs.add(bibKey);

    const waveStartTime = getWaveStartTime(race, runner.distance, runnerEntryCategory(runner));
    const result = resultByBib.get(bibKey);

    let startStatus: NonNullable<RunnerResult['startStatus']>;
    if (result?.startStatus) {
      startStatus = result.startStatus;
    } else {
      const startCandidates = startReadsByBib.get(bibKey) ?? [];
      const hasValidStart = Boolean(selectValidStartRead(startCandidates, waveStartTime).validStartRead);
      if (hasValidStart) startStatus = 'scanned';
      else if (checkedInBibs.has(bibKey)) startStatus = 'corral-fallback';
      else startStatus = 'pending';
    }

    const isDisqualified = Boolean(
      result?.disqualified
      || race.disqualifiedBibs?.[trimmedBib] !== undefined
      || race.disqualifiedBibs?.[bibKey] !== undefined,
    );

    const courseStatus = result ? getRunnerCourseStatus(result) : undefined;
    if (courseStatus === 'finished') {
      skippedAlreadyStarted += 1;
      continue;
    }
    if (startStatus === 'scanned') {
      skippedAlreadyStarted += 1;
      continue;
    }
    if (startStatus === 'course-fallback') {
      skippedOnCourse += 1;
      continue;
    }
    if (startStatus !== 'corral-fallback' && !(allowPending && startStatus === 'pending')) {
      skippedNotInCorral += 1;
      continue;
    }
    if (runner.startsAfterBib || isDisqualified) {
      skippedLinkedOrDisqualified += 1;
      continue;
    }
    if (!waveStartTime || Number.isNaN(Date.parse(waveStartTime))) {
      skippedNoGunTime += 1;
      continue;
    }

    if (!resolvedWaveStartTime) {
      resolvedWaveStartTime = waveStartTime;
    }

    records.push({
      id: buildChipReadId({
        raceId: race.id,
        bibNumber: trimmedBib,
        checkpointId: trimmedStartId,
        uniqueSuffix: `corral_gun_${waveStartTime}_${trimmedRecordedBy}`,
      }),
      raceId: race.id,
      bibNumber: trimmedBib,
      checkpointId: trimmedStartId,
      timestamp: waveStartTime,
      clockSource: 'corral-gun-start',
      source: 'manual',
      recordedBy: trimmedRecordedBy,
      createdAt: waveStartTime,
    });
  }

  return {
    records,
    ...(resolvedWaveStartTime ? { waveStartTime: resolvedWaveStartTime } : {}),
    skippedAlreadyStarted,
    skippedOnCourse,
    skippedNotInCorral,
    skippedLinkedOrDisqualified,
    skippedNoGunTime,
  };
}
