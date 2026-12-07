import type {
  ChipRead,
  PublicDnfEntry,
  PublicLeaderboardEntry,
  PublicLiveResults,
  Race,
  RunnerProfile,
  RunnerResult,
} from '../types';
import { evaluateCertificateEligibility } from './finisherCertificate';
import { buildPublicRaceStats } from './publicLandingStats';
import { isUnnamedFreeSlot, runnerDivisionLabel, runnerEntryCategory } from './raceEntry';
import { getCheckpointsByType } from './timing';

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
): PublicLeaderboardEntry {
  const unnamedFreeSlot = isUnnamedFreeSlot(result.runnerProfile);
  return {
    bibNumber: result.bibNumber,
    fullName: publicLeaderboardDisplayName(result.runnerProfile, result.bibNumber),
    ...(unnamedFreeSlot ? { isFreeSlot: true } : {}),
    distance: divisionOverride ?? runnerDivisionLabel(result.runnerProfile),
    rank: result.rank!,
    overallRank: result.overallRank ?? result.rank,
    ...(result.categoryRank ? { categoryRank: result.categoryRank } : {}),
    ...(result.categoryLabel ? { categoryLabel: result.categoryLabel } : {}),
    ...(result.specialAgeAwards?.length ? { specialAgeAwards: result.specialAgeAwards } : {}),
    ...(result.timingMethod ? { timingMethod: result.timingMethod } : {}),
    ...(result.sequenceStartTime ? { sequenceStartTime: result.sequenceStartTime } : {}),
    ...(result.chipTime ? { chipTime: result.chipTime } : {}),
    ...(result.gunTime ? { gunTime: result.gunTime } : {}),
    finishTime: result.finishTime!,
    finishReviewRequired: !!result.finishReviewRequired,
  };
}

export function buildPublicLeaders(results: RunnerResult[]): PublicLeaderboardEntry[] {
  const byDivision = new Map<string, PublicLeaderboardEntry[]>();
  for (const result of results) {
    if (!result.finishTime || !result.rank) continue;
    const division = runnerDivisionLabel(result.runnerProfile);
    const list = byDivision.get(division) ?? [];
    if (list.length >= 5) continue;
    list.push(buildPublicLeaderboardEntry(result, division));
    byDivision.set(division, list);
  }
  return Array.from(byDivision.values()).flat();
}

export function buildPublicOfficialResults(results: RunnerResult[]): PublicLeaderboardEntry[] {
  return results
    .filter((result) => result.finishTime && result.rank)
    .map((result) => buildPublicLeaderboardEntry(result))
    .sort((a, b) => a.distance.localeCompare(b.distance) || a.rank - b.rank);
}

export function buildPublicDnfEntries(
  targetRace: Race,
  sourceResults: RunnerResult[],
): PublicDnfEntry[] {
  return sourceResults
    .map((result): PublicDnfEntry | null => {
      const evalResult = evaluateCertificateEligibility(targetRace, result.runnerProfile, result);
      if (!evalResult.eligible || !evalResult.isDnf) return null;
      return {
        bibNumber: result.bibNumber,
        fullName: publicLeaderboardDisplayName(result.runnerProfile, result.bibNumber),
        ...(isUnnamedFreeSlot(result.runnerProfile) ? { isFreeSlot: true } : {}),
        distance: runnerDivisionLabel(result.runnerProfile),
        ...(result.runnerProfile ? { entryCategory: runnerEntryCategory(result.runnerProfile) } : {}),
        status: evalResult.status === 'disqualified' ? ('disqualified' as const) : ('dnf' as const),
        reason: evalResult.reason || 'Did Not Finish',
        ...(evalResult.lastCheckpointLabel ? { lastCheckpointLabel: evalResult.lastCheckpointLabel } : {}),
        ...(evalResult.lastCheckpointTime ? { lastCheckpointTime: evalResult.lastCheckpointTime } : {}),
        checkpointsCompleted: evalResult.checkpointsCompleted,
        totalCheckpoints: evalResult.totalCheckpoints,
        ...(evalResult.startedAt ? { startedAt: evalResult.startedAt } : {}),
      };
    })
    .filter((entry): entry is PublicDnfEntry => entry !== null)
    .sort((a, b) => a.distance.localeCompare(b.distance) || a.bibNumber.localeCompare(b.bibNumber));
}

export function fitLiveResultsPayload(initial: PublicLiveResults): PublicLiveResults {
  const encoder = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;
  const measureBytes = (obj: PublicLiveResults) => {
    const json = JSON.stringify(obj);
    return encoder ? encoder.encode(json).length : json.length;
  };
  let next: PublicLiveResults = {
    ...initial,
    officialResults: [...initial.officialResults],
    ...(initial.dnfResults ? { dnfResults: [...initial.dnfResults] } : {}),
  };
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

  const leaders = canPublishTiming ? (params.leaders ?? buildPublicLeaders(results)) : [];
  const officialResults = canPublishTiming
    ? [...(params.officialResults ?? buildPublicOfficialResults(results))]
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
