import { formatClockTime, formatDateTime, parseRaceDurationSeconds } from '../lib/preciseTime';
import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Calendar, CheckCircle2, ExternalLink, FileDown, Medal, RefreshCw, Search, ShieldAlert, Trophy, UserPlus, X } from 'lucide-react';
import { ResultsSkeletonList } from './ui/MotionPrimitives';
import GearPenaltyBadge from './ui/GearPenaltyBadge';
import RaceTimeText from './ui/RaceTimeText';
import { Select } from './ui/Select';
import { subscribeLiveResultByRace } from '../lib/liveResultsStore';
import { buildFinisherCertificateViewModel, downloadFinisherCertificate } from '../lib/finisherCertificate';
import { formatPenaltyDuration, formatPenaltyNoticeLabel } from '../lib/penalties';
import { isUnnamedFreeSlot } from '../lib/raceEntry';
import { FreeSlotName } from './ui/FreeSlotName';
import {
  getRaceRegistrationRedirectUrl,
  isRaceRegistrationOpen,
  openExternalRegistrationUrl,
} from '../lib/raceRegistration';
import { isMysteryRace } from '../lib/raceModes';
import { MysteryRaceDetailsNotice } from './ui/MysteryRaceArtwork';
import { filterPublicLeaderboardByAgeCategory } from '../lib/rankingFolders';
import { PublicDnfEntry, PublicLeaderboardEntry, PublicLiveResults, Race, RunnerResult } from '../types';
import EventCourseRunnerPanel from './routes/LazyEventCourseRunnerPanel';

interface PublicRaceResultsProps {
  race: Race;
  initialBib?: string;
  onRegister: (raceId: string) => void;
  registerLabel?: string;
  embedded?: boolean;
  hideCoursePreview?: boolean;
}

function certificateResult(entry: PublicLeaderboardEntry): RunnerResult {
  const podiumIneligible = Boolean(entry.podiumIneligible);
  return {
    bibNumber: entry.bibNumber,
    finishTime: entry.finishTime,
    ...(entry.rawFinishTime ? { rawFinishTime: entry.rawFinishTime } : {}),
    ...(entry.penaltySeconds ? { penaltySeconds: entry.penaltySeconds, penaltyLabel: entry.penaltyLabel } : {}),
    ...(entry.missingGearNote ? { missingGearNote: entry.missingGearNote } : {}),
    finishReviewRequired: entry.finishReviewRequired,
    rank: podiumIneligible ? undefined : (entry.rank > 0 ? entry.rank : undefined),
    overallRank: podiumIneligible ? undefined : (entry.overallRank ?? (entry.rank > 0 ? entry.rank : undefined)),
    ...(!podiumIneligible && entry.genderRank ? { genderRank: entry.genderRank } : {}),
    categoryRank: podiumIneligible ? undefined : entry.categoryRank,
    categoryLabel: podiumIneligible ? undefined : entry.categoryLabel,
    specialAgeAwards: podiumIneligible ? undefined : entry.specialAgeAwards,
    ...(podiumIneligible ? { podiumIneligible: true } : {}),
    ...(podiumIneligible && entry.podiumIneligibleReason ? { podiumIneligibleReason: entry.podiumIneligibleReason } : {}),
    timingMethod: entry.timingMethod,
    sequenceStartTime: entry.sequenceStartTime,
    chipTime: entry.chipTime,
    gunTime: entry.gunTime,
    splits: (entry.splits || []).map((split) => ({
      checkpointId: split.checkpointId,
      timestamp: split.timestamp,
    })),
  };
}

// Read-only results view. It deliberately reads only the compact public
// `liveResults` record published by the timing console: never raw scan data or
// runner contact details.
export default function PublicRaceResults({
  race,
  initialBib,
  onRegister,
  registerLabel = 'Sign up to register',
  embedded = false,
  hideCoursePreview = false,
}: PublicRaceResultsProps) {
  const [summary, setSummary] = useState<PublicLiveResults | null | undefined>(undefined);
  const [search, setSearch] = useState('');
  const [distance, setDistance] = useState('all');
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [resultsView, setResultsView] = useState<'finishers' | 'dnf' | 'dns'>('finishers');
  const [selectedBib, setSelectedBib] = useState<string | null>(() => (initialBib?.trim() || null));
  const [downloadingKey, setDownloadingKey] = useState<string | null>(null);
  const [certError, setCertError] = useState('');

  useEffect(() => {
    setSummary(undefined);
    setSearch('');
    setDistance('all');
    setCategoryFilter('all');
    setResultsView('finishers');
    setSelectedBib(initialBib?.trim() || null);
    setDownloadingKey(null);
    setCertError('');
    return subscribeLiveResultByRace(race.id, setSummary);
  }, [race.id, initialBib]);

  const handleDownloadCertificate = async (entry: PublicLeaderboardEntry) => {
    const entryKey = `${entry.distance}_${entry.rank}_${entry.bibNumber}`;
    setDownloadingKey(entryKey);
    setCertError('');
    try {
      await downloadFinisherCertificate(race, entry, certificateResult(entry));
    } catch {
      const who = isUnnamedFreeSlot(entry) ? `Bib #${entry.bibNumber}` : entry.fullName;
      setCertError(`Could not prepare the certificate for ${who}. Please try again.`);
    } finally {
      setDownloadingKey((curr) => (curr === entryKey ? null : curr));
    }
  };

  const handleDownloadDnfCertificate = async (entry: PublicDnfEntry) => {
    const entryKey = `dnf_${entry.distance}_${entry.bibNumber}`;
    setDownloadingKey(entryKey);
    setCertError('');
    try {
      await downloadFinisherCertificate(race, entry, null, {
        forceDnf: true,
        dnfReason: entry.reason,
        lastCheckpointLabel: entry.lastCheckpointLabel,
        lastCheckpointTime: entry.lastCheckpointTime,
        checkpointsCompleted: entry.checkpointsCompleted,
        totalCheckpoints: entry.totalCheckpoints,
      });
    } catch {
      const who = isUnnamedFreeSlot(entry) ? `Bib #${entry.bibNumber}` : entry.fullName;
      setCertError(`Could not prepare the DNF certificate for ${who}. Please try again.`);
    } finally {
      setDownloadingKey((curr) => (curr === entryKey ? null : curr));
    }
  };

  // Do not trust an old/stale leaderboard document on its own: the actual
  // race settings decide when results may become public. This hides any
  // pre-race scanner test records until an organizer starts a wave.
  const raceHasStarted = Object.keys(race.waveStartTimes || {}).length > 0 || !!race.gunStartTime;
  const resultsArePublic = !!race.completedAt || raceHasStarted;
  const officialResults = resultsArePublic
    ? (summary?.officialResults || []).filter((entry) => entry.distance !== 'Unknown')
    : [];
  const nonFinisherResults = useMemo(
    () => (resultsArePublic ? (summary?.dnfResults || []).filter((entry) => entry.distance !== 'Unknown') : []),
    [resultsArePublic, summary?.dnfResults],
  );
  const dnfResults = useMemo(
    () => nonFinisherResults.filter((entry) => entry.status !== 'dns'),
    [nonFinisherResults],
  );
  const dnsResults = useMemo(
    () => nonFinisherResults.filter((entry) => entry.status === 'dns'),
    [nonFinisherResults],
  );
  const distances = useMemo(
    () => [...new Set([...officialResults.map((entry) => entry.distance), ...nonFinisherResults.map((entry) => entry.distance)])]
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true })),
    [nonFinisherResults, officialResults],
  );

  useEffect(() => {
    if (resultsView === 'dnf' && dnfResults.length === 0) {
      setResultsView(officialResults.length > 0 ? 'finishers' : dnsResults.length > 0 ? 'dns' : 'finishers');
    } else if (resultsView === 'dns' && dnsResults.length === 0) {
      setResultsView(officialResults.length > 0 ? 'finishers' : dnfResults.length > 0 ? 'dnf' : 'finishers');
    } else if (officialResults.length === 0 && resultsView === 'finishers') {
      if (dnfResults.length > 0) setResultsView('dnf');
      else if (dnsResults.length > 0) setResultsView('dns');
    }
  }, [dnfResults.length, dnsResults.length, officialResults.length, resultsView]);

  const categories = useMemo(() => {
    const counts = new Map<string, { label: string; count: number; fastestSecs: number | null; fastestRaw: string }>();
    for (const entry of officialResults) {
      if (distance !== 'all' && entry.distance !== distance) continue;
      const label = entry.categoryLabel?.trim();
      if (!label) continue;
      const secs = parseRaceDurationSeconds(entry.finishTime);
      const prev = counts.get(label);
      if (!prev) {
        counts.set(label, { label, count: 1, fastestSecs: secs, fastestRaw: entry.finishTime });
      } else {
        prev.count += 1;
        if (secs !== null && (prev.fastestSecs === null || secs < prev.fastestSecs)) {
          prev.fastestSecs = secs;
          prev.fastestRaw = entry.finishTime;
        }
      }
    }
    return [...counts.values()].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
  }, [distance, officialResults]);

  useEffect(() => {
    if (categoryFilter !== 'all' && !categories.some((cat) => cat.label === categoryFilter)) {
      setCategoryFilter('all');
    }
  }, [categories, categoryFilter]);

  const scopedResultsForStats = useMemo(
    () => officialResults.filter((entry) =>
      (distance === 'all' || entry.distance === distance)
      && (categoryFilter === 'all' || entry.categoryLabel === categoryFilter),
    ),
    [categoryFilter, distance, officialResults],
  );

  const raceStats = useMemo(() => {
    if (scopedResultsForStats.length === 0) return null;
    const sortedTimes = scopedResultsForStats
      .map((entry) => ({ secs: parseRaceDurationSeconds(entry.finishTime), raw: entry.finishTime }))
      .filter((item): item is { secs: number; raw: string } => item.secs !== null)
      .sort((a, b) => a.secs - b.secs);
    const chipCount = scopedResultsForStats.filter((entry) => entry.timingMethod !== 'gun').length;
    const gunCount = scopedResultsForStats.length - chipCount;
    const specialAwardsCount = scopedResultsForStats.filter((entry) => (entry.specialAgeAwards?.length ?? 0) > 0).length;
    const registered = distance === 'all' && categoryFilter === 'all' ? (summary?.totalRegistered ?? 0) : 0;
    const finishRatePct = registered > 0 ? Math.min(100, Math.round((scopedResultsForStats.length / registered) * 100)) : null;

    return {
      finished: scopedResultsForStats.length,
      registered,
      finishRatePct,
      fastestTime: sortedTimes[0]?.raw ?? '',
      medianTime: sortedTimes.length > 0 ? sortedTimes[Math.floor(sortedTimes.length / 2)].raw : '',
      chipCount,
      gunCount,
      specialAwardsCount,
    };
  }, [categoryFilter, distance, scopedResultsForStats, summary?.totalRegistered]);

  const filteredResults = useMemo(
    () => filterPublicLeaderboardByAgeCategory(officialResults, {
      distance,
      categoryLabel: categoryFilter,
      search,
    }),
    [categoryFilter, distance, officialResults, search],
  );
  const filteredDnfResults = useMemo(() => {
    const term = search.trim().toLowerCase();
    return dnfResults.filter((entry) => {
      const matchesDistance = distance === 'all' || entry.distance === distance;
      const matchesSearch = !term || entry.fullName.toLowerCase().includes(term) || entry.bibNumber.toLowerCase().includes(term);
      return matchesDistance && matchesSearch;
    });
  }, [distance, dnfResults, search]);
  const filteredDnsResults = useMemo(() => {
    const term = search.trim().toLowerCase();
    return dnsResults.filter((entry) => {
      const matchesDistance = distance === 'all' || entry.distance === distance;
      const matchesSearch = !term || entry.fullName.toLowerCase().includes(term) || entry.bibNumber.toLowerCase().includes(term);
      return matchesDistance && matchesSearch;
    });
  }, [distance, dnsResults, search]);
  const registrationOpen = isRaceRegistrationOpen(race);
  const registrationRedirectUrl = getRaceRegistrationRedirectUrl(race);
  const mystery = isMysteryRace(race);
  const verifiedFinisher = useMemo(() => {
    if (!selectedBib) return null;
    const key = selectedBib.trim().toLowerCase();
    return officialResults.find((entry) => entry.bibNumber.trim().toLowerCase() === key) || null;
  }, [officialResults, selectedBib]);
  const verifiedDnf = useMemo(() => {
    if (!selectedBib || verifiedFinisher) return null;
    const key = selectedBib.trim().toLowerCase();
    return dnfResults.find((entry) => entry.bibNumber.trim().toLowerCase() === key) || null;
  }, [dnfResults, selectedBib, verifiedFinisher]);
  const verifiedViewModel = useMemo(
    () => (verifiedFinisher ? buildFinisherCertificateViewModel(race, verifiedFinisher, certificateResult(verifiedFinisher)) : null),
    [race, verifiedFinisher],
  );
  const checkpointLabels = useMemo(
    () => new Map((race.checkpoints || []).map((cp) => [cp.id, cp.label])),
    [race.checkpoints],
  );

  return (
    <section
      className={embedded ? 'space-y-4' : 'glass-panel overflow-hidden scroll-mt-[84px] animate-fadeIn'}
      aria-label={`${race.name} official results`}
    >
      {!embedded && (
        <div className="p-4 sm:p-6 border-b border-[var(--border-default)] bg-[var(--surface-card)]">
          <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
            <div className="min-w-0">
              <p className="font-display text-base sm:text-lg font-semibold tracking-tight text-[var(--text-primary)]">
                {mystery
                  ? 'Mystery race teaser'
                  : resultsArePublic
                    ? 'Official leaderboard & finisher certificates'
                    : 'Event schedule, distances & route preview'}
              </p>
              <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-2">
                <p className="flex items-center gap-2 text-xs text-[var(--text-secondary)]">
                  <Calendar className="w-3.5 h-3.5 text-red-700 dark:text-red-400" aria-hidden="true" />
                  <span>{race.date}</span>
                </p>
                {mystery ? (
                  <span className="inline-flex items-center gap-2 rounded-lg border border-violet-500/30 bg-violet-500/10 px-3 py-1 text-xs font-semibold text-violet-800 dark:text-violet-300">
                    Mystery Race
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-2 rounded-lg border border-emerald-700/30 bg-emerald-700/10 px-3 py-1 text-xs font-semibold text-emerald-800 dark:border-emerald-500/30 dark:bg-emerald-500/15 dark:text-emerald-300">
                    <Trophy className="w-3.5 h-3.5" aria-hidden="true" />{' '}
                    {resultsArePublic ? 'Official results' : registrationOpen ? 'Registration open' : 'Upcoming event'}
                  </span>
                )}
              </div>
            </div>
            {registrationOpen && !mystery && (
              <button
                type="button"
                onClick={() => {
                  if (registrationRedirectUrl) {
                    openExternalRegistrationUrl(registrationRedirectUrl);
                    return;
                  }
                  onRegister(race.id);
                }}
                className="shrink-0 min-h-11 h-11 px-5 rounded-xl font-semibold text-xs text-white bg-red-700 hover:bg-red-600 border border-red-800 dark:border-red-500/40 cursor-pointer transition-[background-color,transform] duration-150 flex items-center justify-center gap-2 motion-safe:active:scale-[0.98]"
              >
                {registrationRedirectUrl ? (
                  <ExternalLink className="w-4 h-4" aria-hidden="true" />
                ) : (
                  <UserPlus className="w-4 h-4" aria-hidden="true" />
                )}{' '}
                <span>{registrationRedirectUrl ? 'Register' : registerLabel}</span>
                {registrationRedirectUrl && (
                  <span className="sr-only"> (opens external registration in a new tab)</span>
                )}
              </button>
            )}
          </div>
        </div>
      )}

      <div className={embedded ? 'space-y-3' : 'p-3 sm:p-5 space-y-4'}>
        {mystery ? (
          <MysteryRaceDetailsNotice />
        ) : (
          <>
        {!hideCoursePreview && (
          <EventCourseRunnerPanel race={race} preferredDistance={distance !== 'all' ? distance : undefined} />
        )}
        {summary === undefined ? (
          <ResultsSkeletonList rows={5} />
        ) : summary === null || (officialResults.length === 0 && dnfResults.length === 0 && dnsResults.length === 0) ? (
          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-inset)] px-4 py-6 text-center space-y-1.5">
            <Medal className="w-7 h-7 mx-auto text-[var(--text-secondary)]" aria-hidden="true" />
            <p className="text-sm font-semibold text-[var(--text-primary)]">Official results are not published yet</p>
            <p className="text-xs text-[var(--text-secondary)]">Results and E-certificates become available after the organizer starts the race and records finishers.</p>
          </div>
        ) : (
          <>
            <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                  {resultsView === 'dnf'
                    ? 'Did Not Finish (DNF) records'
                    : resultsView === 'dns'
                      ? 'Did Not Start (DNS) records'
                      : 'Official ranking'}
                </h3>
                <p className="mt-0.5 text-xs tabular-nums text-[var(--text-secondary)]">
                  {resultsView === 'dnf'
                    ? `${dnfResults.length} DNF participant${dnfResults.length === 1 ? '' : 's'} · Search name or bib to download stamped DNF certificate`
                    : resultsView === 'dns'
                      ? `${dnsResults.length} DNS participant${dnsResults.length === 1 ? '' : 's'} · Registered runners with no race-day scan`
                      : `${officialResults.length} official finishers · Search name or bib to download certificate`}
                </p>
              </div>
              {summary.updatedAt && <span className="text-xs tabular-nums text-[var(--text-secondary)]">Updated {formatDateTime(summary.updatedAt)}</span>}
            </div>
            {(dnfResults.length > 0 || dnsResults.length > 0) && (
              <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Result view">
                <button
                  type="button"
                  aria-pressed={resultsView === 'finishers'}
                  onClick={() => setResultsView('finishers')}
                  className={`min-h-11 px-3.5 rounded-xl border text-xs font-semibold tabular-nums transition-colors ${
                    resultsView === 'finishers'
                      ? 'border-red-700 bg-red-700 text-white'
                      : 'border-[var(--border-default)] bg-[var(--surface-inset)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  Official finishers ({officialResults.length})
                </button>
                {dnfResults.length > 0 && (
                  <button
                    type="button"
                    aria-pressed={resultsView === 'dnf'}
                    onClick={() => setResultsView('dnf')}
                    className={`min-h-11 px-3.5 rounded-xl border text-xs font-semibold tabular-nums transition-colors ${
                      resultsView === 'dnf'
                        ? 'border-red-700 bg-red-700 text-white'
                        : 'border-red-700/30 bg-red-500/10 text-red-700 dark:text-red-400 hover:bg-red-700 hover:text-white'
                    }`}
                  >
                    Did Not Finish ({dnfResults.length})
                  </button>
                )}
                {dnsResults.length > 0 && (
                  <button
                    type="button"
                    aria-pressed={resultsView === 'dns'}
                    onClick={() => setResultsView('dns')}
                    className={`min-h-11 px-3.5 rounded-xl border text-xs font-semibold tabular-nums transition-colors ${
                      resultsView === 'dns'
                        ? 'border-slate-700 bg-slate-700 text-white dark:border-slate-500 dark:bg-slate-600'
                        : 'border-slate-500/35 bg-slate-500/10 text-slate-700 dark:text-slate-300 hover:bg-slate-700 hover:text-white'
                    }`}
                  >
                    Did Not Start ({dnsResults.length})
                  </button>
                )}
              </div>
            )}

            {raceStats && (
              <div className="overflow-x-auto racepulse-horizontal-scroll rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)]">
                <dl
                  className="grid grid-flow-col auto-cols-[minmax(112px,1fr)] divide-x divide-[var(--border-subtle)]"
                  aria-label="Race finish statistics"
                >
                  <div className="px-2.5 py-2">
                    <dt className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)] truncate">Finishers</dt>
                    <dd className="mt-0.5 font-mono text-xs sm:text-sm font-semibold tabular-nums text-[var(--text-primary)] truncate">
                      {raceStats.finished}{raceStats.registered > 0 ? `/${raceStats.registered}` : ''}
                      {raceStats.finishRatePct !== null && (
                        <span className="ml-1.5 text-xs text-emerald-700 dark:text-emerald-400">({raceStats.finishRatePct}%)</span>
                      )}
                    </dd>
                  </div>
                  <div className="px-2.5 py-2">
                    <dt className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)] truncate">Fastest</dt>
                    <dd className="mt-0.5 font-mono text-xs sm:text-sm font-semibold tabular-nums text-emerald-700 dark:text-emerald-400 truncate">
                      <RaceTimeText value={raceStats.fastestTime} fallback="--:--:--" />
                    </dd>
                  </div>
                  <div className="px-2.5 py-2">
                    <dt className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)] truncate">Median</dt>
                    <dd className="mt-0.5 font-mono text-xs sm:text-sm font-semibold tabular-nums text-[var(--text-primary)] truncate">
                      <RaceTimeText value={raceStats.medianTime} fallback="--:--:--" />
                    </dd>
                  </div>
                  <div className="px-2.5 py-2">
                    <dt className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)] truncate">Chip Timing</dt>
                    <dd className="mt-0.5 font-mono text-xs sm:text-sm font-semibold tabular-nums text-[var(--text-primary)] truncate">
                      {raceStats.chipCount} chip{raceStats.specialAwardsCount > 0 ? ` · ${raceStats.specialAwardsCount} awd` : ''}
                    </dd>
                  </div>
                </dl>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-[1fr_auto] gap-2">
              <label className="relative block">
                <span className="sr-only">Search official finishers by name or bib number</span>
                <Search className="pointer-events-none absolute left-3 top-1/2 w-4 h-4 -translate-y-1/2 text-[var(--text-secondary)]" aria-hidden="true" />
                <input
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder="Search name or bib number"
                  className="w-full min-h-11 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] py-2 pl-9 pr-3 text-sm text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-red-700 dark:focus:ring-red-400"
                />
              </label>
              {distances.length > 1 && (
                <Select
                  aria-label="Filter results by distance"
                  value={distance}
                  onChange={setDistance}
                  surface="inset"
                  size="md"
                  className="sm:w-auto sm:min-w-[160px]"
                  triggerClassName="text-xs"
                  options={[
                    { value: 'all', label: 'All distances' },
                    ...distances.map((item) => ({ value: item, label: item })),
                  ]}
                />
              )}
            </div>

            {resultsView === 'finishers' && categories.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter results by age division">
                <button
                  type="button"
                  onClick={() => setCategoryFilter('all')}
                  aria-pressed={categoryFilter === 'all'}
                  className={`min-h-11 px-3 py-1.5 rounded-full border text-xs font-semibold tabular-nums transition-colors ${
                    categoryFilter === 'all'
                      ? 'border-red-600 bg-red-700 text-white'
                      : 'border-[var(--border-default)] bg-[var(--surface-inset)] text-[var(--text-primary)] hover:border-red-600'
                  }`}
                >
                  All divisions ({distance === 'all' ? officialResults.length : officialResults.filter((e) => e.distance === distance).length})
                </button>
                {categories.map((cat) => (
                  <button
                    key={cat.label}
                    type="button"
                    onClick={() => setCategoryFilter(cat.label)}
                    aria-pressed={categoryFilter === cat.label}
                    className={`min-h-11 px-3 py-1.5 rounded-full border text-xs font-semibold tabular-nums transition-colors inline-flex items-center gap-1.5 ${
                      categoryFilter === cat.label
                        ? 'border-red-600 bg-red-700 text-white'
                        : 'border-[var(--border-default)] bg-[var(--surface-inset)] text-[var(--text-primary)] hover:border-red-600'
                    }`}
                  >
                    <span>{cat.label}</span>
                    <span className="font-mono text-xs opacity-85">({cat.count})</span>
                  </button>
                ))}
              </div>
            )}

            {certError && (
              <div
                role="alert"
                className="rounded-xl border border-red-700/30 bg-red-50 dark:bg-red-950/35 px-3 py-2 text-xs font-semibold text-red-700 dark:text-red-300 flex items-center justify-between gap-2"
              >
                <span className="flex items-center gap-2 min-w-0">
                  <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>{certError}</span>
                </span>
                <button
                  type="button"
                  onClick={() => setCertError('')}
                  aria-label="Dismiss certificate error"
                  className="min-h-11 min-w-11 shrink-0 rounded-lg inline-flex items-center justify-center hover:bg-red-500/10"
                >
                  <X className="w-4 h-4" aria-hidden="true" />
                </button>
              </div>
            )}

            {verifiedFinisher && verifiedViewModel && (
              <div
                aria-label={`Verified race result for Bib #${verifiedFinisher.bibNumber}`}
                className={`rounded-xl border p-4 space-y-3 ${
                  verifiedViewModel.hasPenalty
                    ? 'border-orange-700/40 bg-orange-500/5 dark:border-amber-400/40 dark:bg-amber-500/10'
                    : 'border-emerald-700/35 bg-emerald-500/5 dark:border-emerald-500/35'
                }`}
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-emerald-800 dark:text-emerald-300">
                        <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
                        Verified Result
                      </span>
                      <span className="font-mono text-xs font-semibold text-[var(--text-secondary)]">
                        Bib #{verifiedFinisher.bibNumber} · {verifiedFinisher.distance}
                      </span>
                    </div>
                    <h4 className="font-display text-base sm:text-lg font-semibold text-[var(--text-primary)] truncate">
                      <FreeSlotName runner={verifiedFinisher} nameClassName="block truncate font-display text-base sm:text-lg font-semibold text-[var(--text-primary)]" />
                    </h4>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      disabled={downloadingKey === `${verifiedFinisher.distance}_${verifiedFinisher.rank}_${verifiedFinisher.bibNumber}`}
                      onClick={() => { void handleDownloadCertificate(verifiedFinisher); }}
                      className="min-h-11 px-3.5 rounded-xl bg-red-700 hover:bg-red-600 text-white text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-60 transition-colors"
                    >
                      <FileDown className="w-4 h-4" aria-hidden="true" />
                      <span>Download Certificate</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setSelectedBib(null)}
                      aria-label="Close verified result breakdown"
                      className="min-h-11 min-w-11 rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center justify-center"
                    >
                      <X className="w-4 h-4" aria-hidden="true" />
                    </button>
                  </div>
                </div>

                <div className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] p-3.5 space-y-2">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <div>
                      <p className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                        {verifiedViewModel.primaryStatLabel}
                      </p>
                      <p className="font-mono text-2xl sm:text-3xl font-semibold tabular-nums text-[var(--text-primary)]">
                        {verifiedViewModel.primaryStatValue}
                      </p>
                    </div>
                    {verifiedViewModel.hasPenalty && (
                      <GearPenaltyBadge
                        penaltySeconds={verifiedViewModel.penaltySeconds}
                        penaltyLabel={verifiedViewModel.penaltyLabel}
                        missingGearNote={verifiedViewModel.missingGearNote}
                      />
                    )}
                  </div>
                  <p className="font-mono text-xs tabular-nums text-[var(--text-secondary)]">
                    {verifiedViewModel.timeBreakdownSubLine}
                  </p>
                  {verifiedViewModel.secondaryChipTimeLine && (
                    <p className="font-mono text-xs tabular-nums text-[var(--text-secondary)]">
                      {verifiedViewModel.secondaryChipTimeLine}
                    </p>
                  )}
                  {verifiedViewModel.penaltyNoticeBadge && (
                    <div className="pt-1 space-y-1">
                      <span className="inline-flex items-center gap-1.5 rounded-full border border-orange-700/45 bg-orange-500/12 px-3 py-1 font-mono text-xs font-semibold text-orange-900 dark:border-amber-400/50 dark:bg-amber-500/15 dark:text-amber-300">
                        <ShieldAlert className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                        <span>{verifiedViewModel.penaltyNoticeBadge}</span>
                      </span>
                      {verifiedViewModel.missingGearNote && (
                        <p className="text-xs text-[var(--text-secondary)]">
                          Logged missing gear note: <strong className="text-[var(--text-primary)]">{verifiedViewModel.missingGearNote}</strong>
                        </p>
                      )}
                    </div>
                  )}
                </div>

                <dl className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs tabular-nums">
                  <div className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] p-2.5">
                    <dt className="text-[var(--text-secondary)] font-semibold uppercase tracking-wider">Avg Pace</dt>
                    <dd className="mt-0.5 font-mono text-sm font-semibold text-[var(--text-primary)]">{verifiedViewModel.averagePace}</dd>
                  </div>
                  <div className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] p-2.5">
                    <dt className="text-[var(--text-secondary)] font-semibold uppercase tracking-wider">Overall</dt>
                    <dd className="mt-0.5 font-mono text-sm font-semibold text-[var(--text-primary)]">{verifiedViewModel.overallRankLabel}</dd>
                  </div>
                  <div className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] p-2.5">
                    <dt className="text-[var(--text-secondary)] font-semibold uppercase tracking-wider">Gender Rank</dt>
                    <dd className="mt-0.5 font-mono text-sm font-semibold text-[var(--text-primary)]">{verifiedViewModel.genderRankLabel}</dd>
                  </div>
                  <div className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] p-2.5">
                    <dt className="text-[var(--text-secondary)] font-semibold uppercase tracking-wider truncate">{verifiedViewModel.ageCategoryLabel}</dt>
                    <dd className="mt-0.5 font-mono text-sm font-semibold text-[var(--text-primary)]">{verifiedViewModel.ageRankLabel}</dd>
                  </div>
                </dl>

                {verifiedFinisher.splits && verifiedFinisher.splits.length > 0 && (
                  <div className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] p-3 space-y-2">
                    <p className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                      Checkpoint Split Breakdown
                    </p>
                    <ol className="divide-y divide-[var(--border-subtle)] text-xs">
                      {verifiedFinisher.splits.map((split) => (
                        <li key={`${split.checkpointId}_${split.timestamp}`} className="py-1.5 flex items-center justify-between gap-2">
                          <span className="font-semibold text-[var(--text-primary)] truncate">
                            {split.label || checkpointLabels.get(split.checkpointId) || split.checkpointId}
                          </span>
                          <span className="font-mono tabular-nums text-[var(--text-secondary)] shrink-0">
                            {formatClockTime(split.timestamp)}
                          </span>
                        </li>
                      ))}
                    </ol>
                  </div>
                )}
              </div>
            )}

            {verifiedDnf && (
              <div
                aria-label={`Verified DNF record for Bib #${verifiedDnf.bibNumber}`}
                className="rounded-xl border border-red-700/35 bg-red-500/5 p-4 space-y-2"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded px-2 py-0.5 font-mono text-xs font-semibold uppercase bg-red-500/15 text-red-700 dark:text-red-400">
                        {verifiedDnf.status === 'disqualified' ? 'DQ' : 'DNF'}
                      </span>
                      <GearPenaltyBadge
                        penaltySeconds={verifiedDnf.penaltySeconds}
                        penaltyLabel={verifiedDnf.penaltyLabel}
                        missingGearNote={verifiedDnf.missingGearNote}
                      />
                      <span className="font-mono text-xs text-[var(--text-secondary)]">
                        Bib #{verifiedDnf.bibNumber} · {verifiedDnf.distance}
                      </span>
                    </div>
                    <h4 className="font-display text-base font-semibold text-[var(--text-primary)]">
                      <FreeSlotName runner={verifiedDnf} nameClassName="block font-display text-base font-semibold text-[var(--text-primary)]" />
                    </h4>
                    <p className="text-xs text-[var(--text-secondary)]">
                      {verifiedDnf.reason}
                      {verifiedDnf.penaltySeconds && verifiedDnf.penaltySeconds > 0
                        ? ` · ${formatPenaltyNoticeLabel(verifiedDnf.penaltySeconds, verifiedDnf.penaltyLabel)}`
                        : ''}
                      {verifiedDnf.missingGearNote ? ` · Missing gear: ${verifiedDnf.missingGearNote}` : ''}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setSelectedBib(null)}
                    aria-label="Close verified DNF record"
                    className="min-h-11 min-w-11 rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center justify-center shrink-0"
                  >
                    <X className="w-4 h-4" aria-hidden="true" />
                  </button>
                </div>
              </div>
            )}

            {resultsView === 'dns' ? (
              filteredDnsResults.length === 0 ? (
                <p className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-inset)] px-4 py-6 text-center text-xs text-[var(--text-secondary)]">
                  {search.trim() ? `No DNS record matches "${search}".` : 'No Did Not Start records for the selected distance.'}
                </p>
              ) : (
                <div className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] divide-y divide-[var(--border-subtle)] max-h-[38rem] overflow-y-auto">
                  {filteredDnsResults.map((entry) => {
                    const entryKey = `dns_${entry.distance}_${entry.bibNumber}`;
                    const participantLabel = isUnnamedFreeSlot(entry) ? `Bib ${entry.bibNumber}` : entry.fullName;
                    return (
                      <div key={entryKey} className="px-3 py-2.5 flex items-center gap-2.5">
                        <span className="px-2 py-1 rounded bg-slate-500/15 font-mono text-xs font-semibold tabular-nums text-slate-700 dark:text-slate-300 shrink-0">
                          DNS
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-semibold text-[var(--text-primary)]">{participantLabel}</span>
                          <span className="block truncate text-xs tabular-nums text-[var(--text-secondary)]">
                            Bib {entry.bibNumber} · {entry.distance} · {entry.reason || 'No race-day scan recorded'}
                          </span>
                        </span>
                      </div>
                    );
                  })}
                </div>
              )
            ) : resultsView === 'dnf' ? (
              filteredDnfResults.length === 0 ? (
                <p className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-inset)] px-4 py-6 text-center text-xs text-[var(--text-secondary)]">
                  {search.trim() ? `No DNF record matches "${search}".` : 'No Did Not Finish records for the selected distance.'}
                </p>
              ) : (
                <div className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] divide-y divide-[var(--border-subtle)] max-h-[38rem] overflow-y-auto">
                  {filteredDnfResults.map((entry) => {
                    const entryKey = `dnf_${entry.distance}_${entry.bibNumber}`;
                    const isDownloading = downloadingKey === entryKey;
                    const participantLabel = isUnnamedFreeSlot(entry) ? `Bib ${entry.bibNumber}` : entry.fullName;
                    return (
                      <div key={entryKey} className="px-3 py-2.5 flex items-center gap-2.5">
                        <span className="px-2 py-1 rounded bg-red-500/10 font-mono text-xs font-semibold tabular-nums text-red-700 dark:text-red-400 shrink-0">
                          {entry.status === 'disqualified' ? 'DQ' : 'DNF'}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="flex flex-wrap items-center gap-1.5">
                            <FreeSlotName runner={entry} nameClassName="truncate text-sm font-semibold text-[var(--text-primary)]" />
                            <GearPenaltyBadge
                              penaltySeconds={entry.penaltySeconds}
                              penaltyLabel={entry.penaltyLabel}
                              missingGearNote={entry.missingGearNote}
                            />
                          </span>
                          <span className="block truncate text-xs tabular-nums text-[var(--text-secondary)]">
                            Bib {entry.bibNumber} · {entry.distance}
                            {entry.reason ? ` · ${entry.reason}` : ''}
                            {entry.missingGearNote ? ` · Missing: ${entry.missingGearNote}` : ''}
                            {entry.totalCheckpoints && entry.totalCheckpoints > 0
                              ? ` · ${entry.checkpointsCompleted ?? 0}/${entry.totalCheckpoints} CPs`
                              : ''}
                            {entry.lastCheckpointLabel ? ` · Last: ${entry.lastCheckpointLabel}` : ''}
                          </span>
                        </span>
                        <button
                          type="button"
                          disabled={isDownloading}
                          onClick={() => handleDownloadDnfCertificate(entry)}
                          className="shrink-0 min-h-11 px-3 rounded-full border border-red-700/30 bg-red-500/10 text-xs font-semibold text-red-700 dark:text-red-400 hover:bg-red-700 hover:text-white disabled:opacity-60 transition-colors inline-flex items-center gap-1.5"
                          title={`Download ${participantLabel}'s DNF certificate`}
                          aria-label={`Download DNF certificate for ${participantLabel}`}
                        >
                          {isDownloading ? <RefreshCw className="w-4 h-4 motion-safe:animate-spin" aria-hidden="true" /> : <FileDown className="w-4 h-4" aria-hidden="true" />}
                          <span>DNF Certificate</span>
                        </button>
                      </div>
                    );
                  })}
                </div>
              )
            ) : filteredResults.length === 0 ? (
              <p className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-inset)] px-4 py-6 text-center text-xs text-[var(--text-secondary)]">
                No official result matches &ldquo;{search}&rdquo;.
              </p>
            ) : (
              <div className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] divide-y divide-[var(--border-subtle)] max-h-[38rem] overflow-y-auto">
                {filteredResults.map((entry) => {
                  const entryKey = `${entry.distance}_${entry.rank}_${entry.bibNumber}`;
                  const isDownloading = downloadingKey === entryKey;
                  const finisherLabel = isUnnamedFreeSlot(entry) ? `Bib ${entry.bibNumber}` : entry.fullName;
                  const isPodiumIneligible = Boolean(entry.podiumIneligible);
                  const showingCategoryRank = !isPodiumIneligible && categoryFilter !== 'all' && entry.categoryRank !== undefined;
                  const primaryRank = isPodiumIneligible
                    ? undefined
                    : showingCategoryRank
                      ? entry.categoryRank!
                      : (entry.overallRank ?? (entry.rank > 0 ? entry.rank : undefined));
                  return (
                    <div key={entryKey} className="px-3 py-2.5 flex items-center gap-2.5">
                      {primaryRank !== undefined ? (
                        <span className="w-8 text-center font-mono text-xs font-semibold tabular-nums text-red-700 dark:text-red-400 shrink-0">
                          #{primaryRank}
                        </span>
                      ) : (
                        <span
                          title={entry.podiumIneligibleReason || 'Not eligible for podium'}
                          className="w-8 text-center font-mono text-[11px] font-semibold uppercase rounded bg-amber-500/15 text-amber-800 dark:text-amber-300 py-0.5 shrink-0"
                        >
                          NR
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={() => setSelectedBib(entry.bibNumber)}
                        className="min-w-0 flex-1 text-left rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600"
                        title={`View verified split breakdown for ${finisherLabel}`}
                      >
                        <FreeSlotName runner={entry} nameClassName="block truncate text-sm font-semibold text-[var(--text-primary)] hover:text-red-700 dark:hover:text-red-400 transition-colors" />
                        <span className="block mt-0.5 text-xs tabular-nums text-[var(--text-secondary)] truncate">
                          {entry.distance} · Bib #{entry.bibNumber}
                          {!isPodiumIneligible && (showingCategoryRank
                            ? ` · Overall #${entry.overallRank ?? entry.rank}`
                            : entry.categoryRank
                              ? ` · ${entry.categoryLabel || 'Cat'} #${entry.categoryRank}`
                              : '')}
                          {!isPodiumIneligible && entry.specialAgeAwards?.length ? ` · ${entry.specialAgeAwards.join(' / ')}` : ''}
                          {entry.timingMethod === 'gun' ? ' · Gun' : ''}
                          {entry.penaltySeconds ? ` · ${formatPenaltyDuration(entry.penaltySeconds)}` : ''}
                        </span>
                        {isPodiumIneligible && (
                          <span className="block mt-0.5 text-xs font-medium text-amber-800 dark:text-amber-300">
                            {entry.podiumIneligibleReason || 'Not eligible for podium'}
                          </span>
                        )}
                      </button>
                      <span className="shrink-0 text-right font-mono text-xs sm:text-sm font-semibold tabular-nums text-emerald-800 dark:text-emerald-300">
                        <span className="inline-flex flex-wrap items-center justify-end gap-1.5">
                          <RaceTimeText value={entry.finishTime} />
                          <GearPenaltyBadge
                            penaltySeconds={entry.penaltySeconds}
                            penaltyLabel={entry.penaltyLabel}
                            missingGearNote={entry.missingGearNote}
                          />
                        </span>
                        {entry.finishReviewRequired && <span className="block text-xs text-amber-800 dark:text-amber-300">Provisional</span>}
                      </span>
                      <button
                        type="button"
                        disabled={isDownloading}
                        onClick={() => handleDownloadCertificate(entry)}
                        className="shrink-0 min-h-11 min-w-11 rounded-full border border-red-700/30 bg-red-500/10 text-red-700 dark:text-red-400 hover:bg-red-700 hover:text-white disabled:opacity-60 transition-colors flex items-center justify-center"
                        title={`Download ${finisherLabel}'s certificate`}
                        aria-label={`Download certificate for ${finisherLabel}`}
                      >
                        {isDownloading ? <RefreshCw className="w-4 h-4 motion-safe:animate-spin" aria-hidden="true" /> : <FileDown className="w-4 h-4" aria-hidden="true" />}
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}
          </>
        )}
      </div>
    </section>
  );
}
