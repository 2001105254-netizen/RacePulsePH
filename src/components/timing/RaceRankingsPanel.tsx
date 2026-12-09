import { useEffect, useMemo, useRef, useState } from 'react';
import { doc, updateDoc } from 'firebase/firestore';
import {
  Trophy,
  FileDown,
  Maximize2,
  X,
  Keyboard,
  Search,
  Undo2,
  Folder,
  FolderOpen,
  ChevronRight,
  AlertTriangle,
  Ban,
  Pencil,
} from 'lucide-react';
import { db } from '../../firebase';
import { useAccess } from '../../lib/access';
import { evaluateCertificateEligibility, hasAnyRaceDayScan } from '../../lib/finisherCertificate';
import { buildBroadcastShortcutGuide, getDistanceLabelsForRace } from '../../lib/liveRankings';
import { formatClockTime, formatElapsedTicks, formatRaceTime } from '../../lib/preciseTime';
import {
  DEFAULT_MANDATORY_GEAR_PENALTY_MINUTES,
  formatPenaltyDuration,
  normalizePenaltyMinutes,
  penaltyMinutesToSeconds,
  penaltySecondsToMinutes,
} from '../../lib/penalties';
import { isUnnamedFreeSlot, runnerDivisionLabel } from '../../lib/raceEntry';
import { FreeSlotName } from '../ui/FreeSlotName';
import { getAvailableAgeCategoryLabels, groupRankingFolders } from '../../lib/rankingFolders';
import { downloadRankingsCsv, generateRankingsReportPdf } from '../../lib/rankingsReport';
import type { RunnerEditPersistPayload } from '../../lib/runnerEdit';
import { ChipRead, Race, RunnerProfile, RunnerResult } from '../../types';
import LiveRankingsScreen from '../LiveRankingsScreen';
import DialogSurface from '../ui/DialogSurface';
import { useFeedback } from '../ui/FeedbackProvider';
import GearPenaltyBadge from '../ui/GearPenaltyBadge';
import { MandatoryGearPenaltyControl } from './MandatoryGearPenaltyControl';
import { QuickEditRunnerForm } from './QuickEditRunnerForm';
import {
  DQ_PRESET_REASONS,
  type DequeuedFinisherRecord,
  finisherAnomalyLabels,
  normalizeScanValue,
  runnerTimingName,
} from './timingConsoleHelpers';

function runnerBasicMetaLabel(profile?: RunnerProfile): string | null {
  if (!profile) return null;
  if (profile.ageNotProvided) {
    return isUnnamedFreeSlot(profile) ? `${profile.gender === 'female' ? 'F' : 'M'} • Free Slot` : 'Age --';
  }
  return `${profile.gender === 'female' ? 'F' : 'M'} • ${profile.age}`;
}

interface RaceRankingsPanelProps {
  race: Race;
  results: RunnerResult[];
  runnerProfiles?: RunnerProfile[];
  chipReads?: ChipRead[];
  recentlyDequeued?: DequeuedFinisherRecord[];
  busyFinisherBib?: string | null;
  onDequeueFinisher?: (result: RunnerResult) => Promise<void>;
  onDisqualifyFinisher?: (result: RunnerResult, reason: string) => Promise<void>;
  onReinstateFinisher?: (result: RunnerResult) => Promise<void>;
  onSetGearPenalty?: (result: RunnerResult, missingGearNote?: string, penaltyMinutes?: number) => Promise<void>;
  onClearGearPenalty?: (result: RunnerResult) => Promise<void>;
  onTogglePenaltyAffectsCutoff?: (enabled: boolean) => Promise<void>;
  onRestoreDequeued?: (entry: DequeuedFinisherRecord) => Promise<void>;
  onDismissDequeued?: (bibNumber: string) => void;
  onPersistRunnerEdit?: (payload: RunnerEditPersistPayload) => Promise<void>;
  onRunnerEditSaved?: (
    payload: RunnerEditPersistPayload,
  ) => Promise<'live' | 'republished' | 'needs-republish'>;
}

export function RaceRankingsPanel({
  race,
  results,
  runnerProfiles = [],
  chipReads = [],
  recentlyDequeued = [],
  busyFinisherBib = null,
  onDequeueFinisher,
  onDisqualifyFinisher,
  onReinstateFinisher,
  onSetGearPenalty,
  onClearGearPenalty,
  onTogglePenaltyAffectsCutoff,
  onRestoreDequeued,
  onDismissDequeued,
  onPersistRunnerEdit,
  onRunnerEditSaved,
}: RaceRankingsPanelProps) {
  const { can, authority } = useAccess();
  const { notify } = useFeedback();
  const [presenting, setPresenting] = useState(false);
  const [reviewWindow, setReviewWindow] = useState(String(race.finishReviewWindowMs ?? 0));
  const [reviewError, setReviewError] = useState('');
  const [savingReview, setSavingReview] = useState(false);
  const [rankingSearch, setRankingSearch] = useState('');
  const [rankingFilter, setRankingFilter] = useState<'all' | 'flagged' | 'dnf' | 'dns' | 'invalidated'>('all');
  const [distanceFilter, setDistanceFilter] = useState('all');
  const [ageCategoryFilter, setAgeCategoryFilter] = useState('all');
  const [downloadingCertBib, setDownloadingCertBib] = useState<string | null>(null);
  const [managingFinisher, setManagingFinisher] = useState<RunnerResult | null>(null);
  const [editingRunner, setEditingRunner] = useState<RunnerProfile | null>(null);
  const [dqReasonInput, setDqReasonInput] = useState(DQ_PRESET_REASONS[0]);
  const [dqReasonError, setDqReasonError] = useState('');
  const [gearPenaltyChecked, setGearPenaltyChecked] = useState(false);
  const [gearPenaltyMinutes, setGearPenaltyMinutes] = useState(DEFAULT_MANDATORY_GEAR_PENALTY_MINUTES);
  const [gearPenaltyNote, setGearPenaltyNote] = useState('');
  const [savingCutoffToggle, setSavingCutoffToggle] = useState(false);
  const [cutoffToggleError, setCutoffToggleError] = useState('');
  const cancelManageRef = useRef<HTMLButtonElement>(null);

  useEffect(() => setReviewWindow(String(race.finishReviewWindowMs ?? 0)), [race.id, race.finishReviewWindowMs]);
  useEffect(() => {
    setRankingSearch('');
    setRankingFilter('all');
    setDistanceFilter('all');
    setAgeCategoryFilter('all');
    setManagingFinisher(null);
    setEditingRunner(null);
    setDqReasonError('');
    setGearPenaltyChecked(false);
    setGearPenaltyMinutes(DEFAULT_MANDATORY_GEAR_PENALTY_MINUTES);
    setGearPenaltyNote('');
    setCutoffToggleError('');
  }, [race.id]);

  const saveReviewWindow = async () => {
    const value = Number(reviewWindow);
    if (!reviewWindow.trim() || !Number.isFinite(value) || value < 0 || value > 60000) { setReviewError('Enter a window from 0 to 60000 milliseconds.'); return; }
    setSavingReview(true);
    try { await updateDoc(doc(db, 'races', race.id), { finishReviewWindowMs: value }); setReviewError(''); }
    catch { setReviewError('Could not save the review window.'); }
    finally { setSavingReview(false); }
  };

  const handleToggleCutoffRule = async (enabled: boolean) => {
    setSavingCutoffToggle(true);
    setCutoffToggleError('');
    try {
      if (onTogglePenaltyAffectsCutoff) {
        await onTogglePenaltyAffectsCutoff(enabled);
      } else {
        await updateDoc(doc(db, 'races', race.id), { penaltyAffectsCutoff: enabled });
      }
    } catch {
      setCutoffToggleError('Could not update the mandatory gear cut-off setting.');
    } finally {
      setSavingCutoffToggle(false);
    }
  };

  const canManageFinishers = Boolean(
    (onDequeueFinisher || onDisqualifyFinisher || onReinstateFinisher || onSetGearPenalty || onClearGearPenalty)
    && (authority || can('timing.correct') || (can('timing.scan') && !race.completedAt)),
  );
  const canEditRunners = can('roster.edit');

  const effectiveRunnerProfiles = useMemo(() => {
    if (runnerProfiles.length > 0) return runnerProfiles;
    const seen = new Map<string, RunnerProfile>();
    for (const item of results) {
      if (item.runnerProfile && !seen.has(item.runnerProfile.uid)) {
        seen.set(item.runnerProfile.uid, item.runnerProfile);
      }
    }
    return [...seen.values()];
  }, [runnerProfiles, results]);

  const editingRunnerHasReads = useMemo(() => {
    if (!editingRunner) return false;
    const bibKey = normalizeScanValue(editingRunner.bibNumber);
    if (chipReads.some((read) => normalizeScanValue(read.bibNumber) === bibKey)) {
      return true;
    }
    return results.some(
      (item) => normalizeScanValue(item.bibNumber) === bibKey && (item.splits.length > 0 || Boolean(item.finishTime)),
    );
  }, [editingRunner, chipReads, results]);

  const renderEditRunnerButton = (result: RunnerResult, disabled = false) => {
    const profile = result.runnerProfile;
    if (!canEditRunners || !profile) return null;
    return (
      <button
        type="button"
        disabled={disabled}
        onClick={() => setEditingRunner(profile)}
        aria-label={`Edit details for ${runnerTimingName(profile, result.bibNumber)} (Bib #${result.bibNumber})`}
        className="min-h-11 px-3 rounded-xl border border-[var(--border-default)] text-xs font-semibold text-[var(--text-primary)] hover:border-red-600 hover:text-red-700 dark:hover:text-red-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 disabled:opacity-50 transition-colors inline-flex items-center gap-1.5"
      >
        <Pencil className="w-3.5 h-3.5" aria-hidden="true" />
        <span>Edit</span>
      </button>
    );
  };

  const rankingFolders = useMemo(() => groupRankingFolders(results, '', race), [results, race]);
  const availableDistances = useMemo(
    () => rankingFolders.map((folder) => folder.distance),
    [rankingFolders],
  );
  const availableAgeCategories = useMemo(
    () => getAvailableAgeCategoryLabels(results, distanceFilter),
    [results, distanceFilter],
  );
  useEffect(() => {
    if (distanceFilter !== 'all' && !availableDistances.includes(distanceFilter)) {
      setDistanceFilter('all');
    }
  }, [availableDistances, distanceFilter]);
  useEffect(() => {
    if (ageCategoryFilter !== 'all' && !availableAgeCategories.includes(ageCategoryFilter)) {
      setAgeCategoryFilter('all');
    }
  }, [ageCategoryFilter, availableAgeCategories]);
  const flaggedResults = useMemo(
    () => results.filter((result) => result.rank !== undefined && finisherAnomalyLabels(result).length > 0),
    [results],
  );
  const disqualifiedResults = useMemo(
    () => results.filter((result) => result.disqualified),
    [results],
  );
  const raceHasStarted = Boolean(race.completedAt) || Object.keys(race.waveStartTimes || {}).length > 0 || Boolean(race.gunStartTime);

  const dnfResults = useMemo(
    () =>
      results
        .map((result) => ({
          result,
          eval: evaluateCertificateEligibility(race, result.runnerProfile, result),
        }))
        .filter((item) => item.eval.eligible && item.eval.isDnf && !item.result.disqualified),
    [race, results],
  );

  const dnsResults = useMemo(
    () =>
      raceHasStarted
        ? results.filter((result) => !result.disqualified && !hasAnyRaceDayScan(race, result))
        : [],
    [race, raceHasStarted, results],
  );

  const searchTerm = rankingSearch.trim().toLowerCase().replace(/^#/, '');
  const isSearching = searchTerm.length > 0;

  const matchesFinisherSearch = (bibNumber: string, profile?: RunnerProfile, fallbackName?: string): boolean => {
    if (!searchTerm) return true;
    const candidates = [bibNumber, `Bib ${bibNumber}`];
    if (profile && !isUnnamedFreeSlot(profile)) {
      candidates.push(profile.fullName, ...(profile.teamMembers || []));
    } else if (fallbackName) {
      candidates.push(fallbackName);
    }
    return candidates.some((value) => value.toLowerCase().includes(searchTerm));
  };

  const filteredDisqualified = useMemo(
    () => disqualifiedResults.filter((result) => matchesFinisherSearch(result.bibNumber, result.runnerProfile)),
    [disqualifiedResults, searchTerm],
  );
  const filteredDnf = useMemo(
    () => dnfResults.filter(({ result }) => matchesFinisherSearch(result.bibNumber, result.runnerProfile)),
    [dnfResults, searchTerm],
  );
  const filteredDns = useMemo(
    () => dnsResults.filter((result) => matchesFinisherSearch(result.bibNumber, result.runnerProfile)),
    [dnsResults, searchTerm],
  );
  const filteredDequeued = useMemo(
    () => recentlyDequeued.filter((entry) => matchesFinisherSearch(entry.bibNumber, undefined, entry.runnerName)),
    [recentlyDequeued, searchTerm],
  );

  const folderSourceResults = rankingFilter === 'flagged' ? flaggedResults : results;
  const visibleFolders = useMemo(
    () => groupRankingFolders(folderSourceResults, rankingSearch, race, {
      distanceFilter,
      ageCategoryFilter,
    }),
    [folderSourceResults, rankingSearch, race, distanceFilter, ageCategoryFilter],
  );
  const isFilteredByCategory = distanceFilter !== 'all' || ageCategoryFilter !== 'all';

  const matchCount = visibleFolders.reduce((sum, folder) => sum + folder.finisherCount, 0);
  const totalFinishers = rankingFolders.reduce((sum, folder) => sum + folder.finisherCount, 0);
  const flaggedCount = flaggedResults.length;
  const invalidatedCount = disqualifiedResults.length + recentlyDequeued.length;

  const openManageFinisher = (result: RunnerResult) => {
    setManagingFinisher(result);
    setGearPenaltyChecked(Boolean(result.penaltySeconds && result.penaltySeconds > 0));
    setGearPenaltyMinutes(
      result.penaltySeconds && result.penaltySeconds > 0
        ? penaltySecondsToMinutes(result.penaltySeconds)
        : DEFAULT_MANDATORY_GEAR_PENALTY_MINUTES,
    );
    setGearPenaltyNote(result.missingGearNote || '');
    setDqReasonInput(result.missingIntermediateLabels?.length ? 'Missed checkpoint or course cut' : DQ_PRESET_REASONS[0]);
    setDqReasonError('');
  };

  const handleSaveGearPenalty = async () => {
    if (!managingFinisher) return;
    const target = managingFinisher;
    if (gearPenaltyChecked && onSetGearPenalty) {
      setManagingFinisher(null);
      await onSetGearPenalty(target, gearPenaltyNote, normalizePenaltyMinutes(gearPenaltyMinutes));
      return;
    }
    if (!gearPenaltyChecked && onClearGearPenalty) {
      setManagingFinisher(null);
      await onClearGearPenalty(target);
    }
  };

  const handleConfirmDequeue = async () => {
    if (!managingFinisher || !onDequeueFinisher) return;
    const target = managingFinisher;
    setManagingFinisher(null);
    await onDequeueFinisher(target);
  };

  const handleConfirmDq = async () => {
    if (!managingFinisher || !onDisqualifyFinisher) return;
    const cleaned = dqReasonInput.trim();
    if (!cleaned) {
      setDqReasonError('Select or enter a disqualification reason.');
      return;
    }
    const target = managingFinisher;
    setManagingFinisher(null);
    await onDisqualifyFinisher(target, cleaned);
  };

  const handleDownloadCertificate = async (result: RunnerResult, forceDnf = false) => {
    setDownloadingCertBib(result.bibNumber);
    try {
      const { downloadFinisherCertificate } = await import('../../lib/finisherCertificate');
      const runner = result.runnerProfile ?? {
        fullName: runnerTimingName(result.runnerProfile, result.bibNumber),
        bibNumber: result.bibNumber,
        distance: '',
      };
      await downloadFinisherCertificate(race, runner, result, forceDnf ? { forceDnf: true } : undefined);
    } catch {
      notify({
        title: 'Certificate unavailable',
        tone: 'error',
        message: `Could not prepare the certificate for Bib #${result.bibNumber}.`,
      });
    } finally {
      setDownloadingCertBib((curr) => (curr === result.bibNumber ? null : curr));
    }
  };

  if (presenting) {
    return <LiveRankingsScreen race={race} results={results} onClose={() => setPresenting(false)} />;
  }

  const showRankedFolders = rankingFilter === 'all' || rankingFilter === 'flagged';
  const showDnfTray = rankingFilter === 'dnf';
  const showDnsTray = rankingFilter === 'dns';
  const showInvalidatedTray = rankingFilter === 'invalidated'
    || (rankingFilter === 'all' && (isSearching ? (filteredDisqualified.length > 0 || filteredDequeued.length > 0) : invalidatedCount > 0));

  return (
    <div className="flex flex-col lg:flex-1 lg:min-h-0 lg:grid lg:grid-cols-[minmax(0,64fr)_minmax(0,36fr)] gap-3 lg:gap-4 lg:overflow-hidden">
      {/* Left 64% Desktop / Bottom Mobile: Ranked Folders & Results */}
      <section className="order-2 lg:order-1 flex flex-col glass-panel p-4 gap-3 lg:min-h-0 lg:flex-1">
        {(rankingFolders.length > 0 || dnfResults.length > 0 || dnsResults.length > 0 || invalidatedCount > 0) ? (
          <>
            <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-2 shrink-0">
              <div className="relative flex-1 min-w-[200px]">
                <label htmlFor="ranking-search" className="sr-only">Search rankings by name or bib number</label>
                <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 w-4 h-4 -translate-y-1/2 text-[var(--text-secondary)]" />
                <input
                  id="ranking-search"
                  type="search"
                  value={rankingSearch}
                  onChange={(event) => setRankingSearch(event.target.value)}
                  placeholder="Search name or bib"
                  className="w-full min-h-11 glass-inset py-2 pl-9 pr-11 text-sm text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-red-600/50 [&::-webkit-search-cancel-button]:appearance-none"
                />
                {rankingSearch && (
                  <button
                    type="button"
                    onClick={() => setRankingSearch('')}
                    aria-label="Clear ranking search"
                    className="absolute right-1 top-1/2 -translate-y-1/2 w-11 h-11 flex items-center justify-center rounded-lg text-[var(--text-secondary)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600"
                  >
                    <X aria-hidden="true" className="w-4 h-4" />
                  </button>
                )}
              </div>
              <div className="flex flex-wrap gap-2 shrink-0" role="group" aria-label="Filter finisher views">
                <button
                  type="button"
                  aria-pressed={rankingFilter === 'all'}
                  onClick={() => setRankingFilter('all')}
                  className={`min-h-11 px-3 rounded-xl text-xs font-semibold border transition-colors ${rankingFilter === 'all' ? 'border-red-700 bg-red-700 text-white' : 'glass-inset border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'}`}
                >
                  All Ranked ({totalFinishers})
                </button>
                <button
                  type="button"
                  aria-pressed={rankingFilter === 'flagged'}
                  onClick={() => setRankingFilter('flagged')}
                  className={`min-h-11 px-3 rounded-xl text-xs font-semibold border transition-colors flex items-center gap-2 ${rankingFilter === 'flagged' ? 'border-amber-500 bg-amber-500 text-black' : flaggedCount > 0 ? 'border-amber-700/35 bg-amber-500/10 text-amber-800 dark:text-amber-300' : 'glass-inset border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'}`}
                >
                  <AlertTriangle className="w-3.5 h-3.5" aria-hidden="true" /> Flagged ({flaggedCount})
                </button>
                <button
                  type="button"
                  aria-pressed={rankingFilter === 'dnf'}
                  onClick={() => setRankingFilter('dnf')}
                  className={`min-h-11 px-3 rounded-xl text-xs font-semibold border transition-colors flex items-center gap-2 ${rankingFilter === 'dnf' ? 'border-red-700 bg-red-700 text-white' : dnfResults.length > 0 ? 'border-red-700/35 bg-red-500/10 text-red-700 dark:text-red-400' : 'glass-inset border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'}`}
                >
                  DNF ({dnfResults.length})
                </button>
                <button
                  type="button"
                  aria-pressed={rankingFilter === 'dns'}
                  onClick={() => setRankingFilter('dns')}
                  className={`min-h-11 px-3 rounded-xl text-xs font-semibold border transition-colors flex items-center gap-2 ${rankingFilter === 'dns' ? 'border-slate-700 bg-slate-700 text-white dark:border-slate-500 dark:bg-slate-600' : dnsResults.length > 0 ? 'border-slate-500/40 bg-slate-500/10 text-slate-700 dark:text-slate-300' : 'glass-inset border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'}`}
                >
                  DNS ({dnsResults.length})
                </button>
                <button
                  type="button"
                  aria-pressed={rankingFilter === 'invalidated'}
                  onClick={() => setRankingFilter('invalidated')}
                  className={`min-h-11 px-3 rounded-xl text-xs font-semibold border transition-colors flex items-center gap-2 ${rankingFilter === 'invalidated' ? 'border-rose-700 bg-rose-700 text-white' : invalidatedCount > 0 ? 'border-rose-700/35 bg-rose-500/10 text-rose-700 dark:text-rose-400' : 'glass-inset border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'}`}
                >
                  <Ban className="w-3.5 h-3.5" aria-hidden="true" /> DQ &amp; Dequeued ({invalidatedCount})
                </button>
              </div>
            </div>

            {showRankedFolders && (availableDistances.length > 1 || availableAgeCategories.length > 0) && (
              <div className="space-y-2 shrink-0">
                {availableDistances.length > 1 && (
                  <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter rankings by distance">
                    <button
                      type="button"
                      aria-pressed={distanceFilter === 'all'}
                      onClick={() => setDistanceFilter('all')}
                      className={`min-h-9 px-3 rounded-full border text-xs font-semibold transition-colors ${
                        distanceFilter === 'all'
                          ? 'border-red-700 bg-red-700 text-white'
                          : 'border-[var(--border-default)] bg-[var(--surface-inset)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      All distances
                    </button>
                    {availableDistances.map((dist) => (
                      <button
                        key={dist}
                        type="button"
                        aria-pressed={distanceFilter === dist}
                        onClick={() => setDistanceFilter(dist)}
                        className={`min-h-9 px-3 rounded-full border text-xs font-semibold transition-colors ${
                          distanceFilter === dist
                            ? 'border-red-700 bg-red-700 text-white'
                            : 'border-[var(--border-default)] bg-[var(--surface-inset)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                        }`}
                      >
                        {dist}
                      </button>
                    ))}
                  </div>
                )}

                {availableAgeCategories.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter rankings by age category">
                    <button
                      type="button"
                      aria-pressed={ageCategoryFilter === 'all'}
                      onClick={() => setAgeCategoryFilter('all')}
                      className={`min-h-9 px-3 rounded-full border text-xs font-semibold transition-colors ${
                        ageCategoryFilter === 'all'
                          ? 'border-amber-600 bg-amber-600 text-white'
                          : 'border-[var(--border-default)] bg-[var(--surface-inset)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      All Age Categories
                    </button>
                    {availableAgeCategories.map((cat) => (
                      <button
                        key={cat}
                        type="button"
                        aria-pressed={ageCategoryFilter === cat}
                        onClick={() => setAgeCategoryFilter(cat)}
                        className={`min-h-9 px-3 rounded-full border text-xs font-semibold transition-colors ${
                          ageCategoryFilter === cat
                            ? 'border-amber-600 bg-amber-600 text-white'
                            : 'border-amber-700/25 bg-amber-500/10 text-amber-900 dark:text-amber-300 hover:border-amber-600'
                        }`}
                      >
                        {cat}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            <div className="space-y-3 lg:flex-1 lg:min-h-0 lg:overflow-y-auto lg:pr-1">
              {showRankedFolders && (
                <div className="space-y-3">
                  <p role="status" className="text-xs text-[var(--text-secondary)]">
                    {rankingFilter === 'flagged'
                      ? (flaggedCount === 0
                        ? 'No flagged finishers right now. All ranked finishers passed checkpoint and close-finish checks.'
                        : `${matchCount} flagged finisher${matchCount === 1 ? '' : 's'} shown with official rank intact. Review or dequeue/DQ invalid scans below.`)
                      : isSearching
                        ? `${matchCount} matching finisher${matchCount === 1 ? '' : 's'}. Official ranks are shown.`
                        : 'Open a distance folder to browse entry divisions and age-category rankings.'}
                  </p>

                  {rankingFolders.length === 0 && !isSearching && (
                    <p className="glass-inset p-4 text-xs text-[var(--text-secondary)]">
                      No active ranked finishers right now. Re-scan the finish line or use Restore / Reinstate in the panel below.
                    </p>
                  )}

                  {isSearching && visibleFolders.length === 0 && filteredDisqualified.length === 0 && filteredDequeued.length === 0 && (
                    <p className="glass-inset p-4 text-sm text-[var(--text-secondary)]">
                      No rankings match "{rankingSearch.trim()}". Try another name or bib number.
                    </p>
                  )}

                  {visibleFolders.map((folder) => (
                    <details key={`${rankingFilter}-${distanceFilter}-${ageCategoryFilter}-${isSearching ? rankingSearch : 'browse'}-${folder.distance}`} open={isSearching || rankingFilter === 'flagged' || isFilteredByCategory || undefined} className="group/distance glass-inset overflow-hidden">
                      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-3 p-4 [&::-webkit-details-marker]:hidden focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-red-600">
                        <Folder aria-hidden="true" className="w-5 h-5 shrink-0 text-red-700 dark:text-red-400 group-open/distance:hidden" />
                        <FolderOpen aria-hidden="true" className="hidden w-5 h-5 shrink-0 text-red-700 dark:text-red-400 group-open/distance:block" />
                        <span className="min-w-0 flex-1">
                          <span className="block text-sm font-semibold text-[var(--text-primary)]">{folder.distance}</span>
                          <span className="block mt-1 text-xs text-[var(--text-secondary)] tabular-nums">
                            {folder.subcategories.length} subcategor{folder.subcategories.length === 1 ? 'y' : 'ies'} &bull; {folder.finisherCount} {isSearching || rankingFilter === 'flagged' ? 'matching' : 'finished'}
                          </span>
                        </span>
                        <ChevronRight aria-hidden="true" className="w-4 h-4 shrink-0 text-[var(--text-secondary)] group-open/distance:rotate-90" />
                      </summary>
                      <div className="border-t border-[var(--border-default)] px-3 pb-3 sm:px-4">
                        {folder.subcategories.map((category) => (
                          <details key={category.id} open={isSearching || rankingFilter === 'flagged' || isFilteredByCategory || undefined} className="group/category border-b last:border-b-0 border-[var(--border-default)]">
                            <summary className="flex min-h-11 cursor-pointer list-none items-center gap-3 py-3 [&::-webkit-details-marker]:hidden focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 rounded-lg">
                              <Folder aria-hidden="true" className="w-4 h-4 shrink-0 text-[var(--text-secondary)] group-open/category:hidden" />
                              <FolderOpen aria-hidden="true" className="hidden w-4 h-4 shrink-0 text-red-700 dark:text-red-400 group-open/category:block" />
                              <span className="min-w-0 flex-1 text-xs font-semibold text-[var(--text-primary)]">{category.label}</span>
                              <span className="text-xs text-[var(--text-secondary)] shrink-0 tabular-nums">
                                {category.results.length} {isSearching || rankingFilter === 'flagged' ? 'matching' : 'finished'}
                              </span>
                              <ChevronRight aria-hidden="true" className="w-4 h-4 shrink-0 text-[var(--text-secondary)] group-open/category:rotate-90" />
                            </summary>
                            <ol aria-label={`${folder.distance} ${category.label}`} className="space-y-2 pb-3">
                              {category.results.map((r) => {
                                const isPodiumIneligible = Boolean(r.podiumIneligible);
                                const rank = isPodiumIneligible
                                  ? undefined
                                  : (category.ranks?.[r.bibNumber]
                                    ?? (category.ranking === 'age' ? r.categoryRank : category.ranking === 'special' ? 1 : (r.overallRank ?? r.rank)));
                                const anomalies = finisherAnomalyLabels(r);
                                const isBusy = busyFinisherBib === r.bibNumber;
                                return (
                                  <li key={r.bibNumber} className="flex flex-col sm:flex-row sm:items-center justify-between p-3 rounded-xl bg-[var(--surface-inset)]/40 text-xs gap-2">
                                    <div className="flex items-start sm:items-center gap-3 min-w-0 flex-1">
                                      {rank !== undefined ? (
                                        <span className={`font-mono font-semibold w-9 shrink-0 tabular-nums ${rank === 1 ? 'text-amber-700 dark:text-amber-400' : rank === 2 ? 'text-[var(--text-secondary)]' : rank === 3 ? 'text-orange-700 dark:text-orange-400' : 'text-red-700 dark:text-red-400'}`}>#{rank}</span>
                                      ) : (
                                        <span className="font-mono font-semibold w-9 shrink-0 text-center rounded bg-amber-500/15 text-amber-800 dark:text-amber-300 py-0.5 uppercase">NR</span>
                                      )}
                                      <div className="min-w-0 flex-1" title={runnerTimingName(r.runnerProfile, r.bibNumber)}>
                                        <FreeSlotName runner={r.runnerProfile} fallbackBib={r.bibNumber} nameClassName="block truncate font-semibold text-[var(--text-primary)]" />
                                        <span className="block text-[var(--text-secondary)] font-mono tabular-nums">
                                          Bib #{r.bibNumber}
                                          {runnerBasicMetaLabel(r.runnerProfile) ? ` • ${runnerBasicMetaLabel(r.runnerProfile)}` : ''}
                                          {category.ranking !== 'age' && r.categoryLabel ? ` • ${r.categoryLabel}${r.categoryRank ? ` #${r.categoryRank}` : ''}` : ''}
                                        </span>
                                        {isPodiumIneligible && (
                                          <p className="mt-1 text-xs font-medium text-amber-800 dark:text-amber-300">
                                            {r.podiumIneligibleReason || 'Not eligible for podium'}
                                          </p>
                                        )}
                                        {anomalies.length > 0 && (
                                          <div className="flex flex-wrap gap-2 mt-2">
                                            {anomalies.map((label) => (
                                              <span key={label} className="inline-flex items-center gap-1 rounded-md border border-amber-700/30 bg-amber-500/10 px-2 py-1 text-xs font-semibold text-amber-800 dark:text-amber-300">
                                                <AlertTriangle className="w-3 h-3 shrink-0" aria-hidden="true" /> {label}
                                              </span>
                                            ))}
                                          </div>
                                        )}
                                      </div>
                                    </div>
                                    <div className="flex flex-wrap items-center justify-between sm:justify-end gap-2 shrink-0 pl-0">
                                      <span className="inline-flex items-center gap-1.5">
                                        <span className="font-mono font-semibold text-[var(--text-primary)] tabular-nums">{formatRaceTime(r.finishTime)}</span>
                                        <GearPenaltyBadge
                                          penaltySeconds={r.penaltySeconds}
                                          penaltyLabel={r.penaltyLabel}
                                          missingGearNote={r.missingGearNote}
                                        />
                                      </span>
                                      {renderEditRunnerButton(r, isBusy)}
                                      <button
                                        type="button"
                                        disabled={downloadingCertBib === r.bibNumber}
                                        onClick={() => { void handleDownloadCertificate(r); }}
                                        aria-label={`Download certificate for Bib #${r.bibNumber}`}
                                        className="min-h-11 px-3 rounded-xl border border-[var(--border-default)] text-xs font-semibold text-[var(--text-primary)] hover:border-red-600 hover:text-red-700 dark:hover:text-red-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 disabled:opacity-50 transition-colors inline-flex items-center gap-1.5"
                                      >
                                        <FileDown className="w-3.5 h-3.5" aria-hidden="true" />
                                        <span>{downloadingCertBib === r.bibNumber ? 'Preparing...' : 'Certificate'}</span>
                                      </button>
                                      {canManageFinishers && (
                                        <button
                                          type="button"
                                          disabled={isBusy}
                                          onClick={() => openManageFinisher(r)}
                                          aria-label={`Manage finisher Bib #${r.bibNumber}`}
                                          className="min-h-11 px-3 rounded-xl border border-[var(--border-strong)] text-xs font-semibold text-[var(--text-secondary)] hover:border-red-600 hover:text-red-700 dark:hover:text-red-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 disabled:opacity-50 transition-colors"
                                        >
                                          {isBusy ? 'Updating...' : 'Edit / Flags'}
                                        </button>
                                      )}
                                    </div>
                                  </li>
                                );
                              })}
                            </ol>
                          </details>
                        ))}
                      </div>
                    </details>
                  ))}
                </div>
              )}

              {showDnfTray && (
                <div className="space-y-3 pt-1">
                  <p role="status" className="text-xs text-[var(--text-secondary)]">
                    {dnfResults.length === 0
                      ? 'No Did Not Finish (DNF) runners right now. Runners appear here if they miss an intermediate checkpoint cutoff or do not finish before race completion.'
                      : `${filteredDnf.length} DNF runner${filteredDnf.length === 1 ? '' : 's'}${isSearching ? ' matching search' : ''}. Official certificates include a crimson DNF stamp.`}
                  </p>
                  {filteredDnf.length > 0 && (
                    <div className="space-y-2">
                      {filteredDnf.map(({ result: r, eval: certEval }) => (
                        <div key={r.bibNumber} className="glass-inset p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 border border-red-700/25">
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-mono text-xs font-semibold uppercase tracking-wider text-red-700 dark:text-red-400 px-2 py-1 rounded bg-red-500/10">DNF</span>
                              <GearPenaltyBadge
                                penaltySeconds={r.penaltySeconds}
                                penaltyLabel={r.penaltyLabel}
                                missingGearNote={r.missingGearNote}
                              />
                              <FreeSlotName runner={r.runnerProfile} fallbackBib={r.bibNumber} nameClassName="font-semibold text-xs text-[var(--text-primary)] truncate" />
                              <span className="font-mono text-xs text-[var(--text-secondary)] tabular-nums">
                                Bib #{r.bibNumber} &bull; {runnerDivisionLabel(r.runnerProfile)}
                                {runnerBasicMetaLabel(r.runnerProfile) ? ` • ${runnerBasicMetaLabel(r.runnerProfile)}` : ''}
                              </span>
                            </div>
                            <p className="text-xs text-[var(--text-secondary)] tabular-nums">
                              {certEval.reason || 'Did Not Finish'}
                              {certEval.totalCheckpoints > 0 ? ` · ${certEval.checkpointsCompleted}/${certEval.totalCheckpoints} checkpoints` : ''}
                              {certEval.lastCheckpointLabel ? ` · Last: ${certEval.lastCheckpointLabel}` : ''}
                            </p>
                            {(r.rawFinishTime || r.missingGearNote) && (
                              <p className="text-xs font-mono text-[var(--text-secondary)] tabular-nums">
                                {r.rawFinishTime ? `Raw: ${formatRaceTime(r.rawFinishTime)}` : ''}
                                {r.rawFinishTime && r.finishTime ? ` · Adjusted: ${formatRaceTime(r.finishTime)}` : ''}
                                {r.missingGearNote ? `${r.rawFinishTime ? ' · ' : ''}Missing gear: ${r.missingGearNote}` : ''}
                              </p>
                            )}
                          </div>
                          <div className="flex flex-wrap items-center gap-2 shrink-0">
                            {renderEditRunnerButton(r)}
                            {canManageFinishers && (onSetGearPenalty || onClearGearPenalty) && (r.cutoffExceededByPenalty || Boolean(r.penaltySeconds)) && (
                              <button
                                type="button"
                                disabled={busyFinisherBib === r.bibNumber}
                                onClick={() => openManageFinisher(r)}
                                className="min-h-11 px-3 rounded-xl border border-[var(--border-strong)] text-xs font-semibold text-[var(--text-secondary)] hover:border-orange-600 hover:text-orange-800 dark:hover:text-amber-300 disabled:opacity-50 transition-colors"
                              >
                                Edit / Flags
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={downloadingCertBib === r.bibNumber}
                              onClick={() => { void handleDownloadCertificate(r, true); }}
                              className="min-h-11 px-3 rounded-xl bg-red-700 hover:bg-red-600 text-white text-xs font-semibold disabled:opacity-50 transition-colors inline-flex items-center gap-1.5"
                            >
                              <FileDown className="w-3.5 h-3.5" aria-hidden="true" />
                              <span>{downloadingCertBib === r.bibNumber ? 'Preparing...' : 'DNF Certificate'}</span>
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {showDnsTray && (
                <div className="space-y-3 pt-1">
                  <p role="status" className="text-xs text-[var(--text-secondary)]">
                    {dnsResults.length === 0
                      ? 'No Did Not Start (DNS) runners right now. Registered runners with no checkpoint or corral scan on race day appear here once a wave starts.'
                      : `${filteredDns.length} DNS runner${filteredDns.length === 1 ? '' : 's'}${isSearching ? ' matching search' : ''}. No race-day checkpoint or corral scan recorded.`}
                  </p>
                  {filteredDns.length > 0 && (
                    <div className="space-y-2">
                      {filteredDns.map((r) => (
                        <div key={r.bibNumber} className="glass-inset p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 border border-[var(--border-default)]">
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-mono text-xs font-semibold uppercase tracking-wider text-slate-700 dark:text-slate-300 px-2 py-1 rounded bg-slate-500/15">DNS</span>
                              <span className="font-semibold text-xs text-[var(--text-primary)] truncate">{runnerTimingName(r.runnerProfile, r.bibNumber)}</span>
                              <span className="font-mono text-xs text-[var(--text-secondary)] tabular-nums">
                                Bib #{r.bibNumber} &bull; {runnerDivisionLabel(r.runnerProfile)}
                                {runnerBasicMetaLabel(r.runnerProfile) ? ` • ${runnerBasicMetaLabel(r.runnerProfile)}` : ''}
                              </span>
                            </div>
                            <p className="text-xs text-[var(--text-secondary)] tabular-nums">
                              Did Not Start · No race-day scan recorded
                            </p>
                          </div>
                          <div className="flex flex-wrap items-center gap-2 shrink-0">
                            {renderEditRunnerButton(r)}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {showInvalidatedTray && (
                <div className="space-y-4 pt-2 border-t border-[var(--border-default)]">
                  {invalidatedCount === 0 ? (
                    <p className="glass-inset p-4 text-xs text-[var(--text-secondary)]">
                      No disqualified or dequeued finishers right now. Use Dequeue / DQ on any finisher row to handle invalid finish scans.
                    </p>
                  ) : (
                    <>
                      {filteredDisqualified.length > 0 && (
                        <div className="space-y-2">
                          <h4 className="text-xs font-semibold uppercase tracking-wider text-rose-700 dark:text-rose-400 flex items-center gap-2">
                            <Ban className="w-3.5 h-3.5" aria-hidden="true" /> Disqualified Finishers ({filteredDisqualified.length})
                          </h4>
                          <div className="space-y-2">
                            {filteredDisqualified.map((r) => {
                              const isBusy = busyFinisherBib === r.bibNumber;
                              return (
                                <div key={r.bibNumber} className="glass-inset p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 border border-rose-700/25">
                                  <div className="min-w-0 flex-1 space-y-1">
                                    <div className="flex flex-wrap items-center gap-2">
                                      <span className="font-mono text-xs font-semibold uppercase tracking-wider text-rose-700 dark:text-rose-400 px-2 py-1 rounded bg-rose-500/10">DQ</span>
                                      <FreeSlotName runner={r.runnerProfile} fallbackBib={r.bibNumber} nameClassName="font-semibold text-xs text-[var(--text-primary)] truncate" />
                                      <span className="font-mono text-xs text-[var(--text-secondary)] tabular-nums">
                                        Bib #{r.bibNumber} &bull; {runnerDivisionLabel(r.runnerProfile)}
                                        {runnerBasicMetaLabel(r.runnerProfile) ? ` • ${runnerBasicMetaLabel(r.runnerProfile)}` : ''}
                                      </span>
                                    </div>
                                    <p className="text-xs text-[var(--text-secondary)]">
                                      Reason: <span className="font-semibold text-[var(--text-primary)]">{r.dqReason || 'Invalidated by race official'}</span>
                                      {r.finishTime ? <span className="font-mono text-[var(--text-secondary)] tabular-nums"> (Recorded scan: {formatRaceTime(r.finishTime)})</span> : null}
                                    </p>
                                  </div>
                                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                                    {renderEditRunnerButton(r, isBusy)}
                                    <button
                                      type="button"
                                      disabled={downloadingCertBib === r.bibNumber}
                                      onClick={() => { void handleDownloadCertificate(r, true); }}
                                      className="min-h-11 px-3 rounded-xl border border-red-700/35 bg-red-500/10 text-xs font-semibold text-red-700 dark:text-red-400 hover:bg-red-700 hover:text-white disabled:opacity-50 transition-colors inline-flex items-center gap-1.5"
                                    >
                                      <FileDown className="w-3.5 h-3.5" aria-hidden="true" />
                                      <span>{downloadingCertBib === r.bibNumber ? 'Preparing...' : 'DNF Certificate'}</span>
                                    </button>
                                    {canManageFinishers && r.finishTime && onDequeueFinisher && (
                                      <button
                                        type="button"
                                        disabled={isBusy}
                                        onClick={() => { void onDequeueFinisher(r); }}
                                        className="min-h-11 px-3 rounded-xl border border-amber-700/35 bg-amber-500/10 text-xs font-semibold text-amber-800 dark:text-amber-300 hover:bg-amber-500 hover:text-black disabled:opacity-50 transition-colors"
                                      >
                                        Dequeue Scan
                                      </button>
                                    )}
                                    {canManageFinishers && onReinstateFinisher && (
                                      <button
                                        type="button"
                                        disabled={isBusy}
                                        onClick={() => { void onReinstateFinisher(r); }}
                                        className="min-h-11 px-3 rounded-xl border border-emerald-700/35 bg-emerald-500/10 text-xs font-semibold text-emerald-700 dark:text-emerald-400 hover:bg-emerald-700 hover:text-white disabled:opacity-50 transition-colors"
                                      >
                                        {isBusy ? 'Updating...' : 'Reinstate'}
                                      </button>
                                    )}
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      )}

                      {filteredDequeued.length > 0 && (
                        <div className="space-y-2">
                          <h4 className="text-xs font-semibold uppercase tracking-wider text-amber-800 dark:text-amber-300 flex items-center gap-2">
                            <Undo2 className="w-3.5 h-3.5" aria-hidden="true" /> Recently Dequeued Finish Scans ({filteredDequeued.length})
                          </h4>
                          <p className="text-xs text-[var(--text-secondary)]">
                            Removed from finisher standings during this session so the bib can re-scan at the finish line.
                          </p>
                          <div className="space-y-2">
                            {filteredDequeued.map((entry) => {
                              const isBusy = busyFinisherBib === entry.bibNumber;
                              return (
                                <div key={entry.bibNumber} className="glass-inset p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 border border-amber-700/25">
                                  <div className="min-w-0 flex-1 space-y-1">
                                    <div className="flex flex-wrap items-center gap-2">
                                      <span className="font-mono text-xs font-semibold uppercase tracking-wider text-amber-800 dark:text-amber-300 px-2 py-1 rounded bg-amber-500/10">Dequeued</span>
                                      <span className="font-semibold text-xs text-[var(--text-primary)] truncate">{entry.runnerName}</span>
                                      <span className="font-mono text-xs text-[var(--text-secondary)]">Bib #{entry.bibNumber} &bull; {entry.division}</span>
                                    </div>
                                    <p className="text-xs text-[var(--text-secondary)] tabular-nums">
                                      Removed at {formatClockTime(entry.dequeuedAt)}
                                      {entry.finishTime ? <span className="font-mono text-[var(--text-secondary)]"> (Previous time: {formatRaceTime(entry.finishTime)})</span> : null}
                                    </p>
                                  </div>
                                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                                    {onRestoreDequeued && canManageFinishers && (
                                      <button
                                        type="button"
                                        disabled={isBusy}
                                        onClick={() => { void onRestoreDequeued(entry); }}
                                        className="min-h-11 px-3 rounded-xl border border-emerald-700/35 bg-emerald-500/10 text-xs font-semibold text-emerald-700 dark:text-emerald-400 hover:bg-emerald-700 hover:text-white disabled:opacity-50 transition-colors"
                                      >
                                        {isBusy ? 'Restoring...' : 'Restore Finish'}
                                      </button>
                                    )}
                                    {onDismissDequeued && (
                                      <button
                                        type="button"
                                        onClick={() => onDismissDequeued(entry.bibNumber)}
                                        className="min-h-11 px-3 rounded-xl border border-[var(--border-default)] text-xs font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors"
                                      >
                                        Dismiss
                                      </button>
                                    )}
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      )}
                    </>
                  )}
                </div>
              )}
            </div>
          </>
        ) : (
          <p className="text-xs text-[var(--text-secondary)] py-4">No finish times recorded yet. Rankings appear once runners cross both the start and finish checkpoints.</p>
        )}
      </section>

      {/* Right 36% Desktop / Top Mobile: Live Presentation & Review Calibration Dock */}
      <section className="order-1 lg:order-2 glass-panel p-4 flex flex-col gap-3 lg:h-full lg:overflow-y-auto shrink-0">
        <div>
          <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-primary)] flex items-center gap-2">
            <Trophy className="w-4 h-4 text-red-700 dark:text-red-400" aria-hidden="true" /> Live Rankings Control
          </h3>
          <p className="text-xs text-[var(--text-secondary)] mt-1 tabular-nums">
            {totalFinishers} finisher{totalFinishers === 1 ? '' : 's'} ranked
            {disqualifiedResults.length > 0 ? ` • ${disqualifiedResults.length} DQ excluded` : ''}
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-1 gap-2">
          <button
            type="button"
            onClick={() => setPresenting(true)}
            className="w-full min-h-11 text-xs font-semibold uppercase tracking-wider px-4 rounded-xl text-white bg-red-700 hover:bg-red-600 flex items-center justify-center gap-2 transition-colors"
          >
            <Maximize2 className="w-4 h-4" aria-hidden="true" /> Present on Screen
          </button>
          <button
            type="button"
            onClick={async () => {
              if (!(await generateRankingsReportPdf(race, results, distanceFilter === 'all' ? undefined : distanceFilter))) {
                notify({ tone: 'info', title: 'No ranked finishers yet', message: 'Record at least one valid finish before exporting the PDF report.' });
              }
            }}
            className="w-full min-h-11 text-xs font-semibold uppercase tracking-wider px-4 rounded-xl border border-[var(--border-strong)] bg-[var(--surface-inset)] text-[var(--text-primary)] hover:border-red-600 hover:text-red-700 dark:hover:text-red-400 flex items-center justify-center gap-2 transition-colors"
          >
            <FileDown className="w-4 h-4" aria-hidden="true" /> Download PDF{distanceFilter !== 'all' ? ` (${distanceFilter})` : ''}
          </button>
          <button
            type="button"
            onClick={() => {
              if (!downloadRankingsCsv(race, results, {
                distanceFilter: distanceFilter === 'all' ? undefined : distanceFilter,
                ageCategoryFilter: ageCategoryFilter === 'all' ? undefined : ageCategoryFilter,
              })) {
                notify({ tone: 'info', title: 'No ranked finishers yet', message: 'Record at least one valid finish before exporting CSV rankings.' });
              }
            }}
            className="w-full min-h-11 text-xs font-semibold uppercase tracking-wider px-4 rounded-xl border border-[var(--border-strong)] bg-[var(--surface-inset)] text-[var(--text-primary)] hover:border-emerald-600 hover:text-emerald-700 dark:hover:text-emerald-400 flex items-center justify-center gap-2 transition-colors"
          >
            <FileDown className="w-4 h-4" aria-hidden="true" /> Export CSV (Age Categories)
          </button>
        </div>

        <div className="grid grid-cols-3 gap-2 text-center tabular-nums">
          <div className="glass-inset px-2 py-2 rounded-xl">
            <p className="text-sm font-semibold text-[var(--text-primary)]">{totalFinishers}</p>
            <p className="text-xs text-[var(--text-secondary)]">Ranked</p>
          </div>
          <div className="glass-inset px-2 py-2 rounded-xl">
            <p className="text-sm font-semibold text-amber-800 dark:text-amber-300">{flaggedCount}</p>
            <p className="text-xs text-[var(--text-secondary)]">Flagged</p>
          </div>
          <div className="glass-inset px-2 py-2 rounded-xl">
            <p className="text-sm font-semibold text-rose-700 dark:text-rose-400">{invalidatedCount}</p>
            <p className="text-xs text-[var(--text-secondary)]">DQ / Out</p>
          </div>
        </div>

        <div className="glass-inset p-3.5 space-y-2.5 text-xs">
          <div className="flex items-center gap-2 font-semibold text-[var(--text-primary)]">
            <Keyboard className="w-4 h-4 text-red-700 dark:text-red-400 shrink-0" aria-hidden="true" />
            <span>Broadcast keyboard shortcuts</span>
          </div>
          <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
            On desktop, on-screen buttons stay hidden while presenting (use keyboard shortcuts below). On mobile and iPad, a dedicated touch control bar appears automatically.
          </p>
          {(() => {
            const guide = buildBroadcastShortcutGuide(getDistanceLabelsForRace(race, results));
            return (
              <dl className="space-y-1.5">
                {guide.distanceKeys.map((item) => (
                  <div key={item.keys} className="flex items-center justify-between gap-2">
                    <dt className="shrink-0 whitespace-nowrap">
                      <kbd className="whitespace-nowrap rounded border border-[var(--border-strong)] bg-[var(--surface-card)] px-1.5 py-0.5 font-mono text-xs font-semibold text-[var(--text-primary)]">
                        {item.keys}
                      </kbd>
                    </dt>
                    <dd className="min-w-0 text-right text-[var(--text-secondary)]">{item.label}</dd>
                  </div>
                ))}
                <div className="border-t border-[var(--border-subtle)] pt-1.5 space-y-1.5">
                  {guide.navigationKeys.map((item) => (
                    <div key={item.keys} className="flex items-center justify-between gap-2">
                      <dt className="shrink-0 whitespace-nowrap">
                        <kbd className="whitespace-nowrap rounded border border-[var(--border-strong)] bg-[var(--surface-card)] px-1.5 py-0.5 font-mono text-xs font-semibold text-[var(--text-primary)]">
                          {item.keys}
                        </kbd>
                      </dt>
                      <dd className="min-w-0 text-right text-[var(--text-secondary)]">{item.label}</dd>
                    </div>
                  ))}
                </div>
              </dl>
            );
          })()}
        </div>

        {(authority || can('timing.correct')) && (
          <div className="glass-inset p-4 space-y-3 text-xs">
            <label htmlFor="finish-review-window-ms" className="block font-semibold text-[var(--text-primary)]">
              Calibrated finish review window (ms)
            </label>
            <div className="flex gap-2">
              <input
                id="finish-review-window-ms"
                type="number"
                min="0"
                max="60000"
                step="any"
                value={reviewWindow}
                onChange={(event) => setReviewWindow(event.target.value)}
                className="min-w-0 flex-1 min-h-11 glass-inset px-3 py-2 font-mono text-xs text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-red-600/50"
              />
              <button
                type="button"
                disabled={savingReview}
                onClick={() => void saveReviewWindow()}
                className="min-h-11 px-4 rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] hover:border-red-600 text-xs font-semibold text-[var(--text-primary)] transition-colors shrink-0 disabled:opacity-50"
              >
                {savingReview ? 'Saving...' : 'Save window'}
              </button>
            </div>
            <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
              0 flags identical times only. Set a wider window after comparing reader detections with finish-line video.
            </p>
            {reviewError && <p role="alert" className="text-xs font-semibold text-red-700 dark:text-red-400">{reviewError}</p>}

            <div className="border-t border-[var(--border-subtle)] pt-3 space-y-2">
              <label htmlFor="penalty-affects-cutoff-toggle" className="flex items-start gap-3 min-h-11 cursor-pointer select-none">
                <input
                  id="penalty-affects-cutoff-toggle"
                  type="checkbox"
                  checked={race.penaltyAffectsCutoff === true}
                  disabled={savingCutoffToggle}
                  onChange={(event) => { void handleToggleCutoffRule(event.target.checked); }}
                  className="mt-0.5 h-5 w-5 shrink-0 rounded border-[var(--border-strong)] accent-orange-600 focus:ring-2 focus:ring-orange-600/60"
                />
                <span className="min-w-0 flex-1">
                  <span className="block font-semibold text-[var(--text-primary)]">
                    Count +30:00 gear penalty toward category cut-off
                  </span>
                  <span className="block text-xs text-[var(--text-secondary)] leading-relaxed mt-0.5">
                    {race.penaltyAffectsCutoff === true
                      ? 'ON: penalized Official Time exceeding final cut-off marks the finisher Over Cut-Off (DNF).'
                      : 'OFF: +30:00 adjusts Overall, Gender, and Age rankings without pushing borderline finishers past cut-off.'}
                  </span>
                </span>
              </label>
              {cutoffToggleError && <p role="alert" className="text-xs font-semibold text-red-700 dark:text-red-400">{cutoffToggleError}</p>}
            </div>
          </div>
        )}
      </section>

      {managingFinisher && (
        <DialogSurface
          className="rp-confirm !max-w-xl"
          titleId="manage-finisher-title"
          descriptionId="manage-finisher-desc"
          onRequestClose={() => setManagingFinisher(null)}
          initialFocusRef={cancelManageRef}
        >
          <div className="space-y-4">
            <div className="space-y-1">
              <h2 id="manage-finisher-title" className="text-lg font-semibold font-display text-[var(--text-primary)]">
                Manage Finisher: Bib #{managingFinisher.bibNumber}
              </h2>
              <p id="manage-finisher-desc" className="text-xs text-[var(--text-secondary)] tabular-nums">
                {runnerTimingName(managingFinisher.runnerProfile, managingFinisher.bibNumber)} ({runnerDivisionLabel(managingFinisher.runnerProfile)})
                {managingFinisher.rawFinishTime
                  ? ` · Raw ${formatRaceTime(managingFinisher.rawFinishTime)}`
                  : managingFinisher.finishTime
                    ? ` · Recorded ${formatRaceTime(managingFinisher.finishTime)}`
                    : ''}
                {managingFinisher.penaltySeconds && managingFinisher.finishTime
                  ? ` · Official ${formatRaceTime(managingFinisher.finishTime)} (${formatPenaltyDuration(managingFinisher.penaltySeconds)})`
                  : ''}
              </p>
              {finisherAnomalyLabels(managingFinisher).length > 0 && (
                <div className="flex flex-wrap gap-2 pt-2">
                  {finisherAnomalyLabels(managingFinisher).map((label) => (
                    <span key={label} className="inline-flex items-center gap-1 rounded-md border border-amber-700/30 bg-amber-500/10 px-2 py-1 text-xs font-semibold text-amber-800 dark:text-amber-300">
                      <AlertTriangle className="w-3 h-3 shrink-0" aria-hidden="true" /> {label}
                    </span>
                  ))}
                </div>
              )}
            </div>

            {(onSetGearPenalty || onClearGearPenalty) && (() => {
              const currentlyPenalized = Boolean(managingFinisher.penaltySeconds && managingFinisher.penaltySeconds > 0);
              const resolvedMinutes = normalizePenaltyMinutes(gearPenaltyMinutes);
              const resolvedSeconds = penaltyMinutesToSeconds(resolvedMinutes);
              const formattedPenalty = formatPenaltyDuration(resolvedSeconds);
              const penaltyTicks = BigInt(resolvedSeconds) * 10000000n;
              const adjustedTicks = managingFinisher.rawFinishTicks !== undefined
                ? managingFinisher.rawFinishTicks + penaltyTicks
                : undefined;
              const previewText = gearPenaltyChecked
                ? (adjustedTicks !== undefined && managingFinisher.rawFinishTime
                    ? `Raw ${formatRaceTime(managingFinisher.rawFinishTime)} -> Official ${formatRaceTime(formatElapsedTicks(adjustedTicks))} (${formattedPenalty})`
                    : `Official Time will include ${formattedPenalty} (Without Mandatory Gear).`)
                : undefined;
              const cutoffWarning =
                gearPenaltyChecked
                && race.penaltyAffectsCutoff === true
                && managingFinisher.cutoffMinutes
                && adjustedTicks !== undefined
                && adjustedTicks > BigInt(Math.round(managingFinisher.cutoffMinutes * 60)) * 10000000n
                  ? `Cut-off rule is ON: adding ${formattedPenalty} exceeds the ${managingFinisher.cutoffMinutes}-min category cut-off and marks this runner Over Cut-Off (DNF).`
                  : undefined;
              const canSaveGear = gearPenaltyChecked
                ? Boolean(onSetGearPenalty)
                : (currentlyPenalized && Boolean(onClearGearPenalty));

              return (
                <div className="space-y-3">
                  <MandatoryGearPenaltyControl
                    idPrefix={`manage-finisher-${managingFinisher.bibNumber}`}
                    checked={gearPenaltyChecked}
                    note={gearPenaltyNote}
                    penaltyMinutes={resolvedMinutes}
                    onCheckedChange={setGearPenaltyChecked}
                    onNoteChange={setGearPenaltyNote}
                    onPenaltyMinutesChange={setGearPenaltyMinutes}
                    disabled={busyFinisherBib === managingFinisher.bibNumber}
                    previewText={previewText}
                    cutoffWarning={cutoffWarning}
                  />
                  {canSaveGear && (
                    <button
                      type="button"
                      disabled={busyFinisherBib === managingFinisher.bibNumber}
                      onClick={() => { void handleSaveGearPenalty(); }}
                      className={`w-full min-h-11 rounded-xl px-4 py-2 text-xs font-semibold uppercase tracking-wider disabled:opacity-50 transition-colors ${
                        gearPenaltyChecked
                          ? 'bg-orange-700 text-white hover:bg-orange-600 dark:bg-amber-400 dark:text-zinc-950 dark:hover:bg-amber-300'
                          : 'border border-emerald-700/40 bg-emerald-500/12 text-emerald-800 hover:bg-emerald-700 hover:text-white dark:border-emerald-400/40 dark:text-emerald-300'
                      }`}
                    >
                      {gearPenaltyChecked
                        ? (currentlyPenalized ? `Update Mandatory Gear Penalty (+${resolvedMinutes}:00)` : `Apply Mandatory Gear Penalty (+${resolvedMinutes}:00)`)
                        : 'Clear Mandatory Gear Penalty'}
                    </button>
                  )}
                </div>
              );
            })()}

            {onDequeueFinisher && (
              <div className="glass-inset p-4 space-y-3 border border-amber-700/30">
                <div className="space-y-1">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-amber-800 dark:text-amber-300">
                    Dequeue Finish Scan (Return to Course)
                  </h3>
                  <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                    Removes the finish scan so subsequent finishers move up. The bib stays unlocked and can be scanned again when the runner reaches the finish line.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={busyFinisherBib === managingFinisher.bibNumber}
                  onClick={() => { void handleConfirmDequeue(); }}
                  className="w-full min-h-11 rounded-xl bg-amber-500 px-4 py-2 text-xs font-semibold uppercase tracking-wider text-black hover:bg-amber-400 disabled:opacity-50 transition-colors"
                >
                  Dequeue Finish Scan
                </button>
              </div>
            )}

            {onDisqualifyFinisher && (
              <div className="glass-inset p-4 space-y-3 border border-rose-700/30">
                <div className="space-y-1">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-rose-700 dark:text-rose-400">
                    Disqualify Finisher (Mark DQ)
                  </h3>
                  <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                    Excludes this finisher from official standings, podiums, age awards, and reports while keeping their finish scan locked against RFID re-reads.
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  {DQ_PRESET_REASONS.map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => {
                        setDqReasonInput(preset);
                        setDqReasonError('');
                      }}
                      className={`min-h-11 px-3 py-2 rounded-xl border text-xs font-semibold transition-colors ${dqReasonInput === preset ? 'border-rose-600 bg-rose-500/15 text-rose-700 dark:text-rose-400' : 'border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'}`}
                    >
                      {preset}
                    </button>
                  ))}
                </div>
                <div className="space-y-1">
                  <label htmlFor="dq-reason-input" className="block text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                    Disqualification reason
                  </label>
                  <input
                    id="dq-reason-input"
                    type="text"
                    maxLength={120}
                    value={dqReasonInput}
                    onChange={(event) => {
                      setDqReasonInput(event.target.value);
                      if (dqReasonError) setDqReasonError('');
                    }}
                    placeholder="Enter reason for official race record"
                    className="w-full min-h-11 glass-inset px-3 py-2 text-xs text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-rose-500"
                  />
                  {dqReasonError && <p role="alert" className="text-xs font-semibold text-rose-700 dark:text-rose-400">{dqReasonError}</p>}
                </div>
                <button
                  type="button"
                  disabled={busyFinisherBib === managingFinisher.bibNumber}
                  onClick={() => { void handleConfirmDq(); }}
                  className="w-full min-h-11 rounded-xl bg-red-700 px-4 py-2 text-xs font-semibold uppercase tracking-wider text-white hover:bg-red-600 disabled:opacity-50 transition-colors"
                >
                  Disqualify Finisher (DQ)
                </button>
              </div>
            )}

            <div className="flex justify-end pt-1">
              <button
                ref={cancelManageRef}
                type="button"
                onClick={() => setManagingFinisher(null)}
                className="rp-button rp-button-secondary min-h-11"
              >
                Cancel
              </button>
            </div>
          </div>
        </DialogSurface>
      )}

      {editingRunner && (
        <DialogSurface
          variant="sheet"
          maxWidthCss="38rem"
          bodyClassName="p-5 sm:p-6"
          titleId="edit-ranking-runner-title"
          descriptionId="edit-ranking-runner-desc"
          onRequestClose={() => setEditingRunner(null)}
        >
          <QuickEditRunnerForm
            key={editingRunner.uid}
            race={race}
            runner={editingRunner}
            runnerProfiles={effectiveRunnerProfiles}
            hasTimingReads={editingRunnerHasReads}
            canEditProfile={can('roster.edit')}
            canEditBib={can('roster.bibs')}
            canAdvanceBibCounter={can('roster.add') || can('roster.slots')}
            titleId="edit-ranking-runner-title"
            descriptionId="edit-ranking-runner-desc"
            onPersistUpdate={onPersistRunnerEdit}
            onSaved={async ({ summary, payload }) => {
              const syncStatus = payload && onRunnerEditSaved
                ? await onRunnerEditSaved(payload)
                : race.completedAt
                  ? 'needs-republish'
                  : 'live';
              setEditingRunner(null);
              notify({
                tone: 'success',
                title: 'Runner details updated',
                message: syncStatus === 'republished'
                  ? `${summary} Rankings and public final results updated.`
                  : syncStatus === 'needs-republish'
                    ? `${summary} Rankings updated. Use Republish in the header to update the public page.`
                    : `${summary} Rankings and age categories updated automatically.`,
              });
            }}
            onCancel={() => setEditingRunner(null)}
          />
        </DialogSurface>
      )}
    </div>
  );
}
