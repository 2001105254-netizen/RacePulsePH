import { elapsedSeconds, elapsedTicks, formatElapsed, formatElapsedTicks, timestampTicks } from './preciseTime';
import { AgeCategory, Checkpoint, CheckpointType, ChipRead, Race, RaceEntryCategory, RunnerProfile, RunnerResult, RunnerSplit } from '../types';
import { entryCategoryLabels, runnerDivisionLabel, runnerEntryCategory } from './raceEntry';

// A staggered race stores one gun time for each distance. When no wave has
// been started yet, retain the old single gun time behavior for legacy races.
export function getWaveStartTime(
  race: Pick<Race, 'gunStartTime' | 'waveStartTimes' | 'finishReviewWindowMs'>,
  distance: string,
  entryCategory?: RaceEntryCategory,
): string | undefined {
  const waveStartTimes = race.waveStartTimes;
  if (waveStartTimes && Object.keys(waveStartTimes).length > 0) {
    // Start Roll Call stores wave keys by the complete division (for example
    // "21K Solo"), while imported runners commonly retain the base distance
    // "21K" plus a separate entryCategory.  Resolve both forms so a valid
    // Finish scan can receive its correct division-specific gun-time fallback.
    const division = entryCategory ? `${distance} ${entryCategoryLabels[entryCategory]}` : distance;
    if (waveStartTimes[division]) return waveStartTimes[division];
    if (waveStartTimes[distance]) return waveStartTimes[distance];

    const normalise = (value: string) => value.replace(/[^a-z0-9]/gi, '').toUpperCase();
    const target = normalise(division);
    const matchingKey = Object.keys(waveStartTimes).find((key) => normalise(key) === target);
    if (matchingKey) return waveStartTimes[matchingKey];
    return undefined;
  }
  return race.gunStartTime || undefined;
}

export const DEFAULT_PRE_GUN_START_GRACE_MS = 5000;

export function checkpointType(checkpoint: Checkpoint, index: number, total: number): CheckpointType {
  if (checkpoint.type) return checkpoint.type;
  return index === 0 ? 'start' : index === total - 1 ? 'finish' : 'intermediate';
}

export function getCheckpointsByType(checkpoints: Checkpoint[], type: CheckpointType): Checkpoint[] {
  const ordered = [...checkpoints].sort((a, b) => a.order - b.order);
  return ordered.filter((checkpoint, index) => checkpointType(checkpoint, index, ordered.length) === type);
}

export function getCheckpointByType(checkpoints: Checkpoint[], type: CheckpointType): Checkpoint | undefined {
  return getCheckpointsByType(checkpoints, type)[0];
}

export function findRunnerAgeCategory(
  ageCategories: AgeCategory[],
  runner: Pick<RunnerProfile, 'gender' | 'age' | 'ageCategoryOverrideId' | 'ageNotProvided'>,
): AgeCategory | undefined {
  const override = runner.ageCategoryOverrideId
    ? ageCategories.find((category) => category.id === runner.ageCategoryOverrideId && category.gender === runner.gender)
    : undefined;
  if (override) return override;
  if (runner.ageNotProvided) return undefined;
  return ageCategories.find((category) => category.gender === runner.gender
    && runner.age >= category.minAge
    && runner.age <= category.maxAge);
}

function preciseTimestampTicks(value?: string): bigint | undefined {
  if (!value) return undefined;
  const exact = timestampTicks(value);
  if (exact !== undefined) return exact;
  const ms = new Date(value).getTime();
  return Number.isNaN(ms) ? undefined : BigInt(Math.trunc(ms)) * 10000n;
}

function compareOptionalTimestamps(a?: string, b?: string): number {
  const ta = preciseTimestampTicks(a);
  const tb = preciseTimestampTicks(b);
  if (ta !== undefined && tb !== undefined) return ta === tb ? 0 : (ta < tb ? -1 : 1);
  if (ta !== undefined) return -1;
  if (tb !== undefined) return 1;
  return 0;
}

function normalizeBibKey(bibNumber?: string): string {
  return (bibNumber || '').trim().toUpperCase();
}

function parseDistanceKm(distance?: string): number | undefined {
  if (!distance) return undefined;
  const match = /(\d+(?:\.\d+)?)\s*(?:k|km)\b/i.exec(distance.trim());
  if (!match) return undefined;
  const parsed = Number(match[1]);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

function compareMonotonicReads(a: ChipRead, b: ChipRead): number {
  if (
    a.monotonicTicks && b.monotonicTicks
    && (a.monotonicFrequency ?? '') === (b.monotonicFrequency ?? '')
    && (a.clockSource ?? '') === (b.clockSource ?? '')
  ) {
    try {
      const ma = BigInt(a.monotonicTicks);
      const mb = BigInt(b.monotonicTicks);
      if (ma !== mb) return ma < mb ? -1 : 1;
    } catch {
      // Ignore malformed monotonic counters and fall through to sequence/createdAt.
    }
  }
  if (typeof a.readerSequence === 'number' && Number.isFinite(a.readerSequence)
    && typeof b.readerSequence === 'number' && Number.isFinite(b.readerSequence)
    && a.readerSequence !== b.readerSequence) {
    return a.readerSequence - b.readerSequence;
  }
  return 0;
}

function compareFinishMeasurements(a: RunnerResult, b: RunnerResult): number {
  if (a.finishTicks !== undefined && b.finishTicks !== undefined) {
    if (a.finishTicks !== b.finishTicks) return a.finishTicks < b.finishTicks ? -1 : 1;
    return 0;
  }
  if (a.finishSeconds !== undefined && b.finishSeconds !== undefined) {
    return a.finishSeconds - b.finishSeconds;
  }
  return 0;
}

function sameFinishMeasurement(a?: RunnerResult, b?: RunnerResult): boolean {
  if (!a || !b) return false;
  if (a.finishTicks !== undefined && b.finishTicks !== undefined) {
    return a.finishTicks === b.finishTicks;
  }
  return a.finishSeconds !== undefined && a.finishSeconds === b.finishSeconds;
}

export function compareReadOrder(a: ChipRead, b: ChipRead): number {
  return (
    compareOptionalTimestamps(a.timestamp, b.timestamp)
    || compareMonotonicReads(a, b)
    || compareOptionalTimestamps(a.createdAt, b.createdAt)
    || (a.id || '').localeCompare(b.id || '')
    || (a.bibNumber || '').localeCompare(b.bibNumber || '')
  );
}

// Results display whole seconds. Keep the actual crossing sequence (to 7-digit ticks)
// as the second tie-break so an earlier finisher is never displaced by bib number.
export function compareResultFinishOrder(a: RunnerResult, b: RunnerResult): number {
  return (
    compareOptionalTimestamps(a.finishReadAt, b.finishReadAt)
    || compareOptionalTimestamps(a.finishReadRecordedAt, b.finishReadRecordedAt)
    || a.bibNumber.localeCompare(b.bibNumber)
  );
}

export function orderFemaleOverallResults(
  results: RunnerResult[],
  division: string,
  race?: Pick<Race, 'femaleOverallRankOverrides'>,
): RunnerResult[] {
  const automatic = [...results]
    .filter((result) => result.finishSeconds !== undefined
      && !result.disqualified
      && !result.podiumIneligible
      && Boolean(result.runnerProfile)
      && runnerEntryCategory(result.runnerProfile!) === 'solo'
      && result.runnerProfile!.gender === 'female')
    .sort((a, b) => compareFinishMeasurements(a, b) || compareResultFinishOrder(a, b));
  const byBib = new Map(automatic.map((result) => [result.bibNumber.toUpperCase(), result]));
  const placed = new Set<string>();
  const manual = (race?.femaleOverallRankOverrides?.[division] || [])
    .map((bib) => byBib.get(bib.trim().toUpperCase()))
    .filter((result): result is RunnerResult => !!result)
    .filter((result) => {
      const key = result.bibNumber.toUpperCase();
      if (placed.has(key)) return false;
      placed.add(key);
      return true;
    });
  return [...manual, ...automatic.filter((result) => !placed.has(result.bibNumber.toUpperCase()))];
}

export function selectValidStartRead(
  candidates: ChipRead[],
  gunStart?: string,
  preGunGraceMs = DEFAULT_PRE_GUN_START_GRACE_MS,
): { validStartRead?: ChipRead; ignoredPreGunStartReads: number } {
  if (candidates.length === 0) return { ignoredPreGunStartReads: 0 };
  const gunTicks = gunStart ? preciseTimestampTicks(gunStart) : undefined;
  if (gunTicks === undefined) {
    const chipCandidate = candidates.find((c) => c.clockSource !== 'corral-gun-start');
    return { validStartRead: chipCandidate ?? candidates[0], ignoredPreGunStartReads: 0 };
  }
  const graceTicks = BigInt(Math.max(0, Math.round(preGunGraceMs))) * 10000n;
  const minAllowedTicks = gunTicks - graceTicks;
  let ignoredPreGunStartReads = 0;
  let firstCorralFallback: ChipRead | undefined;
  for (const candidate of candidates) {
    const readTicks = preciseTimestampTicks(candidate.timestamp);
    if (readTicks !== undefined && readTicks < minAllowedTicks) {
      ignoredPreGunStartReads += 1;
      continue;
    }
    if (candidate.clockSource === 'corral-gun-start') {
      if (!firstCorralFallback) firstCorralFallback = candidate;
      continue;
    }
    return { validStartRead: candidate, ignoredPreGunStartReads };
  }
  return { validStartRead: firstCorralFallback, ignoredPreGunStartReads };
}

// Derives per-runner splits, finish time and rank from raw checkpoint scans.
// Works identically whether the ChipRead came from manual/QR entry today or a
// real RFID reader bridge later (source is irrelevant to the computation).
export function computeResults(
  checkpoints: Checkpoint[],
  chipReads: ChipRead[],
  runnerProfiles: RunnerProfile[],
  ageCategories: AgeCategory[] = [],
  raceTiming?: Pick<Race, 'gunStartTime' | 'waveStartTimes' | 'finishReviewWindowMs' | 'femaleOverallRankOverrides' | 'youngestRunnerAwardEnabled' | 'oldestRunnerAwardEnabled' | 'disqualifiedBibs' | 'podiumIneligibleBibs'>
): RunnerResult[] {
  const orderedCheckpoints = [...checkpoints].sort((a, b) => a.order - b.order);
  // Check-in is operational only. It must never become the timing start just
  // because it appears first in the configured checkpoint sequence.
  const checkInCheckpoints = getCheckpointsByType(orderedCheckpoints, 'checkin');
  const explicitStartCheckpoints = getCheckpointsByType(orderedCheckpoints, 'start');
  const startCheckpoints = explicitStartCheckpoints.length > 0
    ? explicitStartCheckpoints
    : (orderedCheckpoints[0] ? [orderedCheckpoints[0]] : []);
  const startCheckpoint = startCheckpoints[0];
  const finishCheckpoint = getCheckpointByType(orderedCheckpoints, 'finish') || orderedCheckpoints[orderedCheckpoints.length - 1];
  const startCheckpointIds = new Set(startCheckpoints.map((cp) => cp.id));

  // Control markers allow operators to dequeue a false finish scan, restore it,
  // or mark/reinstate a disqualified finisher across Firestore and LAN sync.
  const controlMarkers = new Set(['__dequeue__', '__restore__', '__dq__', '__reinstate__']);
  const controlByBib = new Map<string, Map<string, ChipRead>>();
  for (const read of chipReads) {
    if (!controlMarkers.has(read.checkpointId) || timestampTicks(read.timestamp) === undefined) continue;
    const bibKey = normalizeBibKey(read.bibNumber);
    if (!bibKey) continue;
    let map = controlByBib.get(bibKey);
    if (!map) {
      map = new Map();
      controlByBib.set(bibKey, map);
    }
    const existing = map.get(read.checkpointId);
    if (!existing || compareReadOrder(read, existing) > 0) {
      map.set(read.checkpointId, read);
    }
  }

  const activeDequeueByBib = new Map<string, ChipRead>();
  for (const [bibKey, controls] of controlByBib.entries()) {
    const dequeueRead = controls.get('__dequeue__');
    const restoreRead = controls.get('__restore__');
    if (dequeueRead && (!restoreRead || compareReadOrder(dequeueRead, restoreRead) > 0)) {
      activeDequeueByBib.set(bibKey, dequeueRead);
    }
  }

  // bibKey -> checkpointId -> earliest valid scan; start and finish scans are ordered so pre-gun staging reads can be skipped once wave start time is known.
  const readsByBib = new Map<string, Map<string, ChipRead>>();
  const startReadsByBib = new Map<string, Map<string, ChipRead[]>>();
  const finishReadsByBib = new Map<string, ChipRead[]>();
  for (const read of chipReads) {
    if (controlMarkers.has(read.checkpointId) || timestampTicks(read.timestamp) === undefined) continue;
    const bibKey = normalizeBibKey(read.bibNumber);
    if (!bibKey) continue;
    const activeDequeueRead = activeDequeueByBib.get(bibKey);
    if (finishCheckpoint && read.checkpointId === finishCheckpoint.id) {
      if (activeDequeueRead && compareReadOrder(read, activeDequeueRead) <= 0) continue;
      const list = finishReadsByBib.get(bibKey) ?? [];
      list.push(read);
      finishReadsByBib.set(bibKey, list);
      continue;
    }
    if (startCheckpointIds.has(read.checkpointId)) {
      let startMap = startReadsByBib.get(bibKey);
      if (!startMap) {
        startMap = new Map();
        startReadsByBib.set(bibKey, startMap);
      }
      const list = startMap.get(read.checkpointId) ?? [];
      list.push(read);
      startMap.set(read.checkpointId, list);
      continue;
    }
    let checkpointMap = readsByBib.get(bibKey);
    if (!checkpointMap) {
      checkpointMap = new Map();
      readsByBib.set(bibKey, checkpointMap);
    }
    const existing = checkpointMap.get(read.checkpointId);
    if (!existing || compareReadOrder(read, existing) < 0) {
      checkpointMap.set(read.checkpointId, read);
    }
  }
  for (const list of finishReadsByBib.values()) {
    list.sort(compareReadOrder);
  }
  for (const startMap of startReadsByBib.values()) {
    for (const list of startMap.values()) {
      list.sort(compareReadOrder);
    }
  }

  const profilesByBib = new Map<string, RunnerProfile>();
  for (const runner of runnerProfiles) {
    const key = normalizeBibKey(runner.bibNumber);
    if (key && !profilesByBib.has(key)) {
      profilesByBib.set(key, runner);
    }
  }
  const computed = new Map<string, RunnerResult>();
  const computing = new Set<string>();
  // A timing read without a current roster record is useful audit data, but
  // it can never be an official result. Iterate the registered roster rather
  // than raw reads so deleted/test/typo bibs cannot become an “Unknown” rank.
  // If the organizer later imports the matching runner with the same bib,
  // their existing reads are automatically picked up on the next calculation.
  const computeEntry = (runnerProfile: RunnerProfile): RunnerResult | undefined => {
    const bibNumber = runnerProfile.bibNumber;
    const bibKey = normalizeBibKey(bibNumber);
    if (computed.has(bibKey)) return computed.get(bibKey);
    if (computing.has(bibKey)) return undefined;
    computing.add(bibKey);
    const checkpointMap = new Map(readsByBib.get(bibKey) || []);
    const startMap = startReadsByBib.get(bibKey);

    let finishTime: string | undefined;
    let finishSeconds: number | undefined;
    let finishTicks: bigint | undefined;
    let chipTime: string | undefined;
    let chipSeconds: number | undefined;
    let gunTime: string | undefined;
    let gunSeconds: number | undefined;
    let sequenceStartTime: string | undefined;
    let ignoredPreStartFinishReads = 0;
    let ignoredPreGunStartReads = 0;
    let implausibleFinishFlag = false;
    if (runnerProfile.startsAfterBib) {
      const previous = profilesByBib.get(normalizeBibKey(runnerProfile.startsAfterBib));
      const previousResult = previous ? computeEntry(previous) : undefined;
      if (previousResult?.finishTime && !previousResult.disqualified && finishCheckpoint) {
        sequenceStartTime = previousResult.splits.find((split) => split.checkpointId === finishCheckpoint.id)?.timestamp;
      }
    }

    // The Roll Call gun time is official for normal divisions. Filter pre-gun
    // start sightings against this wave time so staging near the mat never locks
    // out or corrupts the runner's true post-gun crossing.
    const gunStart = runnerProfile && raceTiming
      ? getWaveStartTime(raceTiming, runnerProfile.distance, runnerEntryCategory(runnerProfile))
      : undefined;

    let validStartRead: ChipRead | undefined;
    if (startMap) {
      for (const cp of startCheckpoints) {
        const candidates = startMap.get(cp.id);
        if (!candidates || candidates.length === 0) continue;
        const selection = selectValidStartRead(candidates, gunStart);
        ignoredPreGunStartReads += selection.ignoredPreGunStartReads;
        if (selection.validStartRead) {
          checkpointMap.set(cp.id, selection.validStartRead);
          if (!validStartRead) {
            validStartRead = selection.validStartRead;
          }
        }
      }
    }

    let validFinishRead: ChipRead | undefined;
    if (finishCheckpoint) {
      const candidateFinishReads = finishReadsByBib.get(bibKey) ?? [];
      const chipStart = validStartRead?.timestamp;
      const effectiveBasisStart = runnerProfile.startsAfterBib ? sequenceStartTime : (gunStart ?? chipStart);
      const effectiveStartTicks = effectiveBasisStart ? preciseTimestampTicks(effectiveBasisStart) : undefined;
      for (const candidate of candidateFinishReads) {
        const readTicks = preciseTimestampTicks(candidate.timestamp);
        if (effectiveStartTicks !== undefined && readTicks !== undefined && readTicks < effectiveStartTicks) {
          ignoredPreStartFinishReads += 1;
          continue;
        }
        validFinishRead = candidate;
        break;
      }
      if (validFinishRead) {
        checkpointMap.set(finishCheckpoint.id, validFinishRead);
      }

      if (startCheckpoint && startCheckpoint.id !== finishCheckpoint.id && validFinishRead) {
        const chipTicks = elapsedTicks(chipStart, validFinishRead.timestamp);
        const gunTicks = elapsedTicks(gunStart, validFinishRead.timestamp);
        chipSeconds = chipTicks !== undefined && chipTicks <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(chipTicks) / 10000000 : undefined;
        gunSeconds = gunTicks !== undefined && gunTicks <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(gunTicks) / 10000000 : undefined;
        chipTime = chipTicks === undefined ? undefined : formatElapsedTicks(chipTicks);
        gunTime = gunTicks === undefined ? undefined : formatElapsedTicks(gunTicks);
        // A linked entry waits for its predecessor's official finish. Never
        // substitute the division gun or a later chip scan for that handoff.
        finishTicks = runnerProfile.startsAfterBib
          ? elapsedTicks(sequenceStartTime, validFinishRead.timestamp)
          : (gunTicks ?? chipTicks);
        if (finishTicks !== undefined) {
          finishSeconds = finishTicks <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(finishTicks) / 10000000 : undefined;
          finishTime = formatElapsedTicks(finishTicks);
          const distanceKm = parseDistanceKm(runnerProfile.distance);
          if (distanceKm !== undefined && distanceKm >= 3 && finishSeconds !== undefined && finishSeconds > 0 && (finishSeconds / distanceKm) < 120) {
            implausibleFinishFlag = true;
          }
        }
      }
    }

    const splits: RunnerSplit[] = orderedCheckpoints
      .filter((cp) => checkpointMap.has(cp.id))
      .map((cp) => ({ checkpointId: cp.id, timestamp: checkpointMap.get(cp.id)!.timestamp }));

    const controls = controlByBib.get(bibKey);
    const dqRead = controls?.get('__dq__');
    const reinstateRead = controls?.get('__reinstate__');
    const activeDequeueRead = activeDequeueByBib.get(bibKey);
    const dqReadActive = !!dqRead
      && (!reinstateRead || compareReadOrder(dqRead, reinstateRead) > 0)
      && (!activeDequeueRead || compareReadOrder(dqRead, activeDequeueRead) > 0);
    const raceDqReason = raceTiming?.disqualifiedBibs?.[bibNumber]
      ?? raceTiming?.disqualifiedBibs?.[bibKey];
    const disqualified = Boolean(raceDqReason !== undefined || dqReadActive);
    const dqReason = disqualified
      ? (raceDqReason || dqRead?.chipId || 'Invalidated by race official').trim()
      : undefined;
    const racePodiumIneligibleReason = raceTiming?.podiumIneligibleBibs?.[bibNumber]
      ?? raceTiming?.podiumIneligibleBibs?.[bibKey];
    const podiumIneligible = racePodiumIneligibleReason !== undefined;
    const podiumIneligibleReason = podiumIneligible
      ? (String(racePodiumIneligibleReason || '').trim() || 'Not eligible for podium')
      : undefined;
    const hasValidStart = Boolean(validStartRead);
    const corralVerified = checkInCheckpoints.some((cp) => checkpointMap.has(cp.id));
    const hasPostStartActivity = Boolean(validFinishRead)
      || orderedCheckpoints.some((cp, index) => checkpointType(cp, index, orderedCheckpoints.length) === 'intermediate' && checkpointMap.has(cp.id));
    const startStatus: RunnerResult['startStatus'] = hasValidStart
      ? 'scanned'
      : hasPostStartActivity
        ? 'course-fallback'
        : corralVerified
          ? 'corral-fallback'
          : 'pending';
    const missingStartScan = Boolean(finishTime && startCheckpoint && !hasValidStart && !runnerProfile.startsAfterBib);
    const missingIntermediateLabels = finishTime
      ? orderedCheckpoints
          .filter((cp, index) => checkpointType(cp, index, orderedCheckpoints.length) === 'intermediate' && !checkpointMap.has(cp.id))
          .map((cp) => cp.label)
      : [];

    const result: RunnerResult = {
      bibNumber,
      runnerProfile,
      splits,
      finishTime,
      finishSeconds,
      ...(finishTicks !== undefined ? { finishTicks } : {}),
      ...(implausibleFinishFlag ? { implausibleFinishFlag: true, finishReviewRequired: true } : {}),
      ...(ignoredPreStartFinishReads > 0 ? { ignoredPreStartFinishReads } : {}),
      ...(ignoredPreGunStartReads > 0 ? { ignoredPreGunStartReads } : {}),
      ...(corralVerified ? { corralVerified: true } : {}),
      startStatus,
      ...(disqualified ? { disqualified: true, dqReason } : {}),
      ...(podiumIneligible ? { podiumIneligible: true, podiumIneligibleReason } : {}),
      ...(missingStartScan ? { missingStartScan: true } : {}),
      ...(missingIntermediateLabels.length > 0 ? { missingIntermediateLabels } : {}),
      ...(chipTime ? { chipTime, chipSeconds } : {}),
      ...(gunTime ? { gunTime, gunSeconds } : {}),
      ...(sequenceStartTime ? { sequenceStartTime } : {}),
      ...(finishTime ? { timingMethod: runnerProfile.startsAfterBib ? 'transition' as const : gunTime ? 'gun' as const : 'chip' as const } : {}),
      ...(finishCheckpoint && checkpointMap.get(finishCheckpoint.id) ? {
        finishReadAt: checkpointMap.get(finishCheckpoint.id)!.timestamp,
        finishReadRecordedAt: checkpointMap.get(finishCheckpoint.id)!.createdAt,
      } : {}),
    };
    computing.delete(bibKey);
    computed.set(bibKey, result);
    return result;
  };
  const results = runnerProfiles.map(computeEntry).filter((result): result is RunnerResult => !!result);

  // Overall rank is within each distance + entry category. A 10K Duo team
  // must never compete in the same official list as a 10K Solo runner.
  const byDivision = new Map<string, RunnerResult[]>();
  for (const result of results) {
    const division = runnerDivisionLabel(result.runnerProfile);
    const list = byDivision.get(division) ?? [];
    list.push(result);
    byDivision.set(division, list);
  }
  const thresholdTicks = BigInt(Math.max(0, Math.round((raceTiming?.finishReviewWindowMs ?? 0) * 10000)));
  for (const list of byDivision.values()) {
    const ranked = list.filter(r => r.finishSeconds !== undefined && !r.disqualified && !r.podiumIneligible)
      .sort((a, b) => compareFinishMeasurements(a, b) || compareResultFinishOrder(a, b));
    ranked.forEach((r, idx) => {
      const previous = ranked[idx - 1];
      r.overallRank = sameFinishMeasurement(previous, r) ? previous.overallRank : idx + 1;
      r.rank = r.overallRank;
      const isCloseFinish = [previous, ranked[idx + 1]].some((other) => {
        if (!other) return false;
        if (other.finishTicks !== undefined && r.finishTicks !== undefined) {
          const diff = other.finishTicks >= r.finishTicks ? other.finishTicks - r.finishTicks : r.finishTicks - other.finishTicks;
          return diff <= thresholdTicks;
        }
        return Math.abs(Math.round(other.finishSeconds! * 10000000) - Math.round(r.finishSeconds! * 10000000)) <= Number(thresholdTicks);
      });
      if (isCloseFinish) r.finishReviewRequired = true;
    });
  }

  // Overall top-three and Female Overall top-three do not also receive an age
  // category award. Tied top-3 overall finishers are all excluded so none double-dip.
  const ageCategoryAwardExclusions = new Set<string>();
  for (const [division, list] of byDivision.entries()) {
    const eligibleSolo = list
      .filter((result) => result.finishSeconds !== undefined && !result.disqualified && !result.podiumIneligible && runnerEntryCategory(result.runnerProfile) === 'solo')
      .sort((a, b) => compareFinishMeasurements(a, b) || compareResultFinishOrder(a, b));
    let soloRank = 0;
    eligibleSolo.forEach((result, idx) => {
      const prev = eligibleSolo[idx - 1];
      soloRank = sameFinishMeasurement(prev, result) ? soloRank : idx + 1;
      if (soloRank <= 3 || (result.overallRank !== undefined && result.overallRank <= 3)) {
        ageCategoryAwardExclusions.add(normalizeBibKey(result.bibNumber));
      }
    });
    const femaleOrdered = orderFemaleOverallResults(list, division, raceTiming);
    const hasFemaleOverrides = Boolean(raceTiming?.femaleOverallRankOverrides?.[division]?.length);
    let femaleRank = 0;
    femaleOrdered.forEach((result, idx) => {
      const prev = femaleOrdered[idx - 1];
      femaleRank = (!hasFemaleOverrides && sameFinishMeasurement(prev, result)) ? femaleRank : idx + 1;
      if (femaleRank <= 3) {
        ageCategoryAwardExclusions.add(normalizeBibKey(result.bibNumber));
      }
    });
  }

  // Age-category places are only calculated when the organizer configured
  // categories for this race. The category remains inside the same official
  // distance/entry division, so a 5K runner can never rank against a 10K one.
  const byAgeCategory = new Map<string, RunnerResult[]>();
  for (const result of results) {
    if (result.finishSeconds === undefined || result.disqualified || result.podiumIneligible || !result.runnerProfile) continue;
    // Duo and Trio are team divisions: the representative/captain's age must
    // not decide the team's ranking. They receive their own overall division
    // rank only (e.g. 10K Duo #1), while age categories stay Solo-only.
    if (runnerEntryCategory(result.runnerProfile) !== 'solo') continue;
    if (ageCategoryAwardExclusions.has(normalizeBibKey(result.bibNumber))) continue;
    const category = findRunnerAgeCategory(ageCategories, result.runnerProfile);
    if (!category) continue;
    result.categoryLabel = category.label;
    const key = `${runnerDivisionLabel(result.runnerProfile)}|${category.id}`;
    const list = byAgeCategory.get(key) ?? [];
    list.push(result);
    byAgeCategory.set(key, list);
  }
  for (const list of byAgeCategory.values()) {
    list
      .sort((a, b) => compareFinishMeasurements(a, b) || compareResultFinishOrder(a, b))
      .forEach((result, index) => {
        const previous = list[index - 1];
        result.categoryRank = sameFinishMeasurement(previous, result) ? previous.categoryRank : index + 1;
      });
  }

  // Recognition awards intentionally stay separate from age brackets. For
  // each distance and gender, choose one completed Solo finisher by age; an
  // earlier finish only breaks a tie between runners of the same age.
  const specialAwards = [
    { enabled: raceTiming?.youngestRunnerAwardEnabled === true, label: 'Youngest Runner', direction: 1 },
    { enabled: raceTiming?.oldestRunnerAwardEnabled === true, label: 'Oldest Runner', direction: -1 },
  ];
  for (const award of specialAwards) {
    if (!award.enabled) continue;
    const candidatesByDivisionAndGender = new Map<string, RunnerResult[]>();
    for (const result of results) {
      const runner = result.runnerProfile;
      if (!runner || result.finishSeconds === undefined || result.disqualified || result.podiumIneligible || runner.ageNotProvided || runnerEntryCategory(runner) !== 'solo') continue;
      const key = `${runnerDivisionLabel(runner)}|${runner.gender}`;
      const list = candidatesByDivisionAndGender.get(key) || [];
      list.push(result);
      candidatesByDivisionAndGender.set(key, list);
    }
    for (const list of candidatesByDivisionAndGender.values()) {
      const winner = list.sort((a, b) => {
        const ageDifference = (a.runnerProfile!.age - b.runnerProfile!.age) * award.direction;
        return ageDifference || compareFinishMeasurements(a, b) || compareResultFinishOrder(a, b);
      })[0];
      if (!winner) continue;
      const genderLabel = winner.runnerProfile!.gender === 'female' ? 'Female' : 'Male';
      winner.specialAgeAwards = [...(winner.specialAgeAwards || []), `${award.label} · ${genderLabel}`];
    }
  }

  return results.sort((a, b) => {
    const aValid = a.finishSeconds !== undefined && !a.disqualified;
    const bValid = b.finishSeconds !== undefined && !b.disqualified;
    if (aValid && bValid) return compareFinishMeasurements(a, b) || compareResultFinishOrder(a, b);
    if (aValid) return -1;
    if (bValid) return 1;
    if (a.finishSeconds !== undefined && b.finishSeconds !== undefined) return compareFinishMeasurements(a, b) || compareResultFinishOrder(a, b);
    if (a.finishSeconds !== undefined) return -1;
    if (b.finishSeconds !== undefined) return 1;
    return b.splits.length - a.splits.length;
  });
}

export function getResultForBib(
  checkpoints: Checkpoint[],
  chipReads: ChipRead[],
  runnerProfiles: RunnerProfile[],
  bibNumber: string,
  ageCategories: AgeCategory[] = [],
  raceTiming?: Pick<Race, 'gunStartTime' | 'waveStartTimes' | 'finishReviewWindowMs' | 'femaleOverallRankOverrides' | 'youngestRunnerAwardEnabled' | 'oldestRunnerAwardEnabled' | 'disqualifiedBibs' | 'podiumIneligibleBibs'>
): RunnerResult | undefined {
  const targetKey = normalizeBibKey(bibNumber);
  return computeResults(checkpoints, chipReads, runnerProfiles, ageCategories, raceTiming).find((r) => normalizeBibKey(r.bibNumber) === targetKey);
}
