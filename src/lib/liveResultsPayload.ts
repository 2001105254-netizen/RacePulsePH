import type {
  ChipRead,
  PublicDnfEntry,
  PublicLeaderboardEntry,
  PublicLeaderboardSplit,
  PublicLiveResults,
  Race,
  RunnerProfile,
  RunnerResult,
} from '../types';
import { evaluateCertificateEligibility } from './finisherCertificate';
import { MANDATORY_GEAR_PENALTY_LABEL } from './penalties';
import { buildPublicRaceStats } from './publicLandingStats';
import { isUnnamedFreeSlot, runnerDivisionLabel, runnerEntryCategory } from './raceEntry';
import { getCheckpointsByType } from './timing';

const DISTANCE_COLLATOR = new Intl.Collator(undefined, { numeric: true });
const UTF8_ENCODER = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;

function normalizeBib(value: string): string {
  return value.trim().toUpperCase();
}

export function publicLeaderboardDisplayName(
  profile: Pick<RunnerProfile, 'fullName' | 'bibNumber' | 'isFreeSlot'> | undefined,
  fallbackBib = '',
): string {
  if (!profile) return `Bib ${fallbackBib}`.trim();
  return isUnnamedFreeSlot(profile)
    ? `Bib ${profile.bibNumber}`
    : (profile.fullName || `Bib ${profile.bibNumber || fallbackBib}`).trim();
}

export function buildPublicLeaderboardEntry(
  result: RunnerResult,
  divisionOverride?: string,
  checkpoints?: Race['checkpoints'],
  precomputedLabelById?: Map<string, string> | null,
): PublicLeaderboardEntry {
  const unnamedFreeSlot = isUnnamedFreeSlot(result.runnerProfile);
  const podiumIneligible = Boolean(result.podiumIneligible);
  const effectiveOverallRank = podiumIneligible ? undefined : (result.overallRank ?? result.rank);
  const labelById = precomputedLabelById ?? (checkpoints ? new Map(checkpoints.map((cp) => [cp.id, cp.label])) : null);
  const splits: PublicLeaderboardSplit[] = labelById
    ? result.splits.map((split) => ({
        checkpointId: split.checkpointId,
        label: labelById.get(split.checkpointId) || split.checkpointId,
        timestamp: split.timestamp,
      }))
    : [];
  return {
    bibNumber: result.bibNumber,
    fullName: publicLeaderboardDisplayName(result.runnerProfile, result.bibNumber),
    ...(unnamedFreeSlot ? { isFreeSlot: true } : {}),
    ...(result.runnerProfile && !unnamedFreeSlot ? { gender: result.runnerProfile.gender } : {}),
    distance: divisionOverride ?? runnerDivisionLabel(result.runnerProfile),
    rank: podiumIneligible ? 0 : (result.rank ?? 0),
    ...(effectiveOverallRank !== undefined ? { overallRank: effectiveOverallRank } : {}),
    ...(!podiumIneligible && result.genderRank ? { genderRank: result.genderRank } : {}),
    ...(!podiumIneligible && result.categoryRank ? { categoryRank: result.categoryRank } : {}),
    ...(!podiumIneligible && result.categoryLabel ? { categoryLabel: result.categoryLabel } : {}),
    ...(!podiumIneligible && result.specialAgeAwards?.length ? { specialAgeAwards: result.specialAgeAwards } : {}),
    ...(podiumIneligible ? { podiumIneligible: true } : {}),
    ...(podiumIneligible && result.podiumIneligibleReason ? { podiumIneligibleReason: result.podiumIneligibleReason } : {}),
    ...(result.timingMethod ? { timingMethod: result.timingMethod } : {}),
    ...(result.sequenceStartTime ? { sequenceStartTime: result.sequenceStartTime } : {}),
    ...(result.chipTime ? { chipTime: result.chipTime } : {}),
    ...(result.gunTime ? { gunTime: result.gunTime } : {}),
    ...(result.rawFinishTime ? { rawFinishTime: result.rawFinishTime } : {}),
    finishTime: result.finishTime!,
    ...(result.penaltySeconds ? { penaltySeconds: result.penaltySeconds, penaltyLabel: result.penaltyLabel || MANDATORY_GEAR_PENALTY_LABEL } : {}),
    ...(result.missingGearNote ? { missingGearNote: result.missingGearNote } : {}),
    ...(splits.length > 0 ? { splits } : {}),
    finishReviewRequired: !!result.finishReviewRequired,
    ...(result.missingStartScan ? { missingStartScan: true } : {}),
    ...(result.missingIntermediateLabels?.length ? { missingIntermediateLabels: result.missingIntermediateLabels } : {}),
  };
}

export function buildPublicLeaders(
  results: RunnerResult[],
  checkpoints?: Race['checkpoints'],
): PublicLeaderboardEntry[] {
  const labelById = checkpoints ? new Map(checkpoints.map((cp) => [cp.id, cp.label])) : null;
  const byDivision = new Map<string, PublicLeaderboardEntry[]>();
  for (const result of results) {
    if (!result.finishTime || !result.rank || result.disqualified || result.podiumIneligible) continue;
    const division = runnerDivisionLabel(result.runnerProfile);
    const list = byDivision.get(division) ?? [];
    if (list.length >= 5) continue;
    list.push(buildPublicLeaderboardEntry(result, division, checkpoints, labelById));
    byDivision.set(division, list);
  }
  return Array.from(byDivision.values()).flat();
}

export function buildPublicOfficialResults(
  results: RunnerResult[],
  checkpoints?: Race['checkpoints'],
): PublicLeaderboardEntry[] {
  const labelById = checkpoints ? new Map(checkpoints.map((cp) => [cp.id, cp.label])) : null;
  return results
    .map((result, sourceIndex) => ({ result, sourceIndex }))
    .filter(({ result }) => Boolean(result.finishTime) && !result.disqualified && (Boolean(result.rank) || Boolean(result.podiumIneligible)))
    .map(({ result, sourceIndex }) => ({
      entry: buildPublicLeaderboardEntry(result, undefined, checkpoints, labelById),
      sourceIndex,
      finishSeconds: result.finishSeconds,
    }))
    .sort((a, b) => {
      const divCmp = DISTANCE_COLLATOR.compare(a.entry.distance, b.entry.distance);
      if (divCmp !== 0) return divCmp;
      if (a.finishSeconds !== undefined && b.finishSeconds !== undefined && a.finishSeconds !== b.finishSeconds) {
        return a.finishSeconds - b.finishSeconds;
      }
      if (!a.entry.podiumIneligible && !b.entry.podiumIneligible && a.entry.rank !== b.entry.rank) {
        return a.entry.rank - b.entry.rank;
      }
      return a.sourceIndex - b.sourceIndex;
    })
    .map(({ entry }) => entry);
}

export function buildPublicDnfEntries(
  targetRace: Race,
  sourceResults: RunnerResult[],
): PublicDnfEntry[] {
  return sourceResults
    .map((result): PublicDnfEntry | null => {
      const evalResult = evaluateCertificateEligibility(targetRace, result.runnerProfile, result);
      if (!((evalResult.eligible && evalResult.isDnf) || evalResult.isDns)) return null;
      return {
        bibNumber: result.bibNumber,
        fullName: publicLeaderboardDisplayName(result.runnerProfile, result.bibNumber),
        ...(isUnnamedFreeSlot(result.runnerProfile) ? { isFreeSlot: true } : {}),
        distance: runnerDivisionLabel(result.runnerProfile),
        ...(result.runnerProfile ? { entryCategory: runnerEntryCategory(result.runnerProfile) } : {}),
        status:
          evalResult.status === 'disqualified'
            ? ('disqualified' as const)
            : evalResult.status === 'dns'
              ? ('dns' as const)
              : ('dnf' as const),
        reason: evalResult.reason || (evalResult.isDns ? 'No race-day scan recorded' : 'Did Not Finish'),
        ...(evalResult.lastCheckpointLabel ? { lastCheckpointLabel: evalResult.lastCheckpointLabel } : {}),
        ...(evalResult.lastCheckpointTime ? { lastCheckpointTime: evalResult.lastCheckpointTime } : {}),
        checkpointsCompleted: evalResult.checkpointsCompleted,
        totalCheckpoints: evalResult.totalCheckpoints,
        ...(evalResult.startedAt && !evalResult.isDns ? { startedAt: evalResult.startedAt } : {}),
        ...(result.rawFinishTime ? { rawFinishTime: result.rawFinishTime } : {}),
        ...(result.finishTime ? { finishTime: result.finishTime } : {}),
        ...(result.penaltySeconds ? { penaltySeconds: result.penaltySeconds, penaltyLabel: result.penaltyLabel || MANDATORY_GEAR_PENALTY_LABEL } : {}),
        ...(result.missingGearNote ? { missingGearNote: result.missingGearNote } : {}),
      };
    })
    .filter((entry): entry is PublicDnfEntry => entry !== null)
    .sort((a, b) => DISTANCE_COLLATOR.compare(a.distance, b.distance) || a.bibNumber.localeCompare(b.bibNumber));
}

export function fitLiveResultsPayload(initial: PublicLiveResults): PublicLiveResults {
  const measureBytes = (obj: PublicLiveResults) => {
    const json = JSON.stringify(obj);
    return UTF8_ENCODER ? UTF8_ENCODER.encode(json).length : json.length;
  };
  let next: PublicLiveResults = {
    ...initial,
    officialResults: [...initial.officialResults],
    ...(initial.dnfResults ? { dnfResults: [...initial.dnfResults] } : {}),
  };
  if (measureBytes(next) > 850_000) {
    next = {
      ...next,
      officialResults: next.officialResults.map(({ splits: _splits, ...entry }) => entry),
    };
  }
  while (measureBytes(next) > 850_000 && next.dnfResults && next.dnfResults.length > 0) {
    const nextLen = Math.max(0, Math.floor(next.dnfResults.length * 0.8) - 1);
    const trimmedDnf = next.dnfResults.slice(0, nextLen);
    next = {
      ...next,
      dnfResults: trimmedDnf.length > 0 ? trimmedDnf : undefined,
    };
  }
  while (measureBytes(next) > 850_000 && next.officialResults.length > 0) {
    const nextLen = Math.max(0, Math.floor(next.officialResults.length * 0.85) - 1);
    next = {
      ...next,
      officialResults: next.officialResults.slice(0, nextLen),
      officialResultsTruncated: true,
    };
  }
  return next;
}

export function buildPublicLiveResultsSnapshot(params: {
  race: Race;
  runnerProfiles: RunnerProfile[];
  chipReads: ChipRead[];
  results: RunnerResult[];
  updatedAt: string;
  completed?: boolean;
  canPublishTiming?: boolean;
  hasWaveStarted?: boolean;
  startCheckpointIds?: string[];
  leaders?: PublicLeaderboardEntry[];
  officialResults?: PublicLeaderboardEntry[];
  dnfResults?: PublicDnfEntry[];
}): PublicLiveResults {
  const {
    race,
    runnerProfiles,
    chipReads,
    results,
    updatedAt,
    completed = Boolean(race.completedAt),
    hasWaveStarted = Object.keys(race.waveStartTimes || {}).length > 0 || Boolean(race.gunStartTime),
    canPublishTiming = completed || hasWaveStarted,
  } = params;

  const resolvedStartIds = (() => {
    if (params.startCheckpointIds) return params.startCheckpointIds;
    const ordered = [...race.checkpoints].sort((a, b) => a.order - b.order);
    const explicit = getCheckpointsByType(ordered, 'start');
    if (explicit.length > 0) return explicit.map((cp) => cp.id);
    return ordered[0] ? [ordered[0].id] : [];
  })();

  const totalStarted = new Set(
    chipReads
      .filter((read) => resolvedStartIds.includes(read.checkpointId))
      .map((read) => normalizeBib(read.bibNumber)),
  ).size;

  const totalFinished = results.reduce(
    (count, result) => count + (result.finishTime && !result.disqualified ? 1 : 0),
    0,
  );

  const leaders = canPublishTiming ? (params.leaders ?? buildPublicLeaders(results, race.checkpoints)) : [];
  const officialResults = canPublishTiming
    ? [...(params.officialResults ?? buildPublicOfficialResults(results, race.checkpoints))]
    : [];
  const dnfResults = canPublishTiming && completed
    ? [...(params.dnfResults ?? buildPublicDnfEntries(race, results))]
    : [];

  const publicStats = buildPublicRaceStats({
    race,
    raceRunners: runnerProfiles,
    chipReads,
    completed,
    canPublishTiming,
    precomputedResults: results,
  });

  return fitLiveResultsPayload({
    raceId: race.id,
    raceName: race.name,
    updatedAt,
    status: completed ? 'completed' : hasWaveStarted ? 'live' : 'upcoming',
    totalRegistered: runnerProfiles.length,
    totalStarted,
    totalFinished,
    leaders,
    officialResults,
    ...(dnfResults.length > 0 ? { dnfResults } : {}),
    publicStats,
  });
}
