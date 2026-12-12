import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import { QrCode, CheckCircle2, Circle, Smartphone, Search, UserCheck, ShieldAlert, FileDown, Undo2, X, PackageCheck, SlidersHorizontal } from 'lucide-react';
import { useAccess } from '../../lib/access';
import {
  DEFAULT_CHECKIN_KIT_MODE,
  buildCheckInReadMap,
  buildCheckInRosterGroups,
  buildDistanceCheckInSummaries,
  countKitClaimed,
  downloadCheckInCsv,
  isRunnerKitClaimed,
  normalizeCheckInBib,
  resolveRunnerDetailNameParts,
  shouldClaimKitWithCheckIn,
  type CheckInKitMode,
  type CheckInStatusFilter,
} from '../../lib/mobileCheckIn';
import {
  DEFAULT_MANDATORY_GEAR_PENALTY_MINUTES,
  normalizePenaltyMinutes,
  penaltySecondsToMinutes,
} from '../../lib/penalties';
import { formatClockTime } from '../../lib/preciseTime';
import { entryCategoryLabels, isUnnamedFreeSlot, runnerEntryCategory } from '../../lib/raceEntry';
import { FreeSlotName } from '../ui/FreeSlotName';
import DialogSurface from '../ui/DialogSurface';
import GearPenaltyBadge from '../ui/GearPenaltyBadge';
import { ChipRead, MandatoryGearPenalty, Race, RunnerProfile } from '../../types';
import type { RunnerEditPersistPayload } from '../../lib/runnerEdit';
import { MandatoryGearPenaltyControl } from './MandatoryGearPenaltyControl';
import { ScanFeedback, normalizeScanValue, runnerTimingName } from './timingConsoleHelpers';

const QrScannerModal = lazy(() => import('../QrScannerModal'));

export interface CheckInGearOptions {
  withoutMandatoryGear?: boolean;
  missingGearNote?: string;
  penaltyMinutes?: number;
  claimKit?: boolean;
}

interface RunnerGearDraft {
  checked: boolean;
  penaltyMinutes: number;
  note: string;
}

interface MobileCheckInPanelProps {
  race?: Race;
  raceId: string;
  raceName: string;
  raceDistances?: Race['distances'];
  checkpoints?: Race['checkpoints'];
  runners: RunnerProfile[];
  chipReads: ChipRead[];
  checkInCheckpoint?: Race['checkpoints'][number];
  checkedInCount: number;
  pendingScanCount?: number;
  onRetrySync?: () => void;
  raceCompleted: boolean;
  checkingBib: string | null;
  claimingKitBib?: string | null;
  kitMode?: CheckInKitMode;
  onKitModeChange?: (mode: CheckInKitMode) => void;
  feedback: ScanFeedback | null;
  gearPenaltiesByBib?: Map<string, MandatoryGearPenalty>;
  onCheckIn: (runner: RunnerProfile, gearOptions?: CheckInGearOptions) => Promise<void>;
  onToggleKitClaim?: (runner: RunnerProfile) => Promise<void>;
  onUpdateGearPenalty?: (runner: RunnerProfile, enabled: boolean, missingGearNote?: string, penaltyMinutes?: number) => Promise<void>;
  canUndoCheckIn?: boolean;
  onUndoCheckIn?: (read: ChipRead) => Promise<void>;
  onPersistRunnerEdit?: (payload: RunnerEditPersistPayload) => Promise<void>;
  onRunnerEditSaved?: (
    payload: RunnerEditPersistPayload,
  ) => Promise<'live' | 'republished' | 'needs-republish'>;
  onPersistRunnerCreate?: (runner: RunnerProfile) => Promise<void>;
}

export function MobileCheckInPanel({
  race,
  raceId,
  raceName,
  raceDistances,
  checkpoints,
  runners,
  chipReads,
  checkInCheckpoint,
  checkedInCount,
  pendingScanCount = 0,
  onRetrySync,
  raceCompleted,
  checkingBib,
  claimingKitBib = null,
  kitMode = DEFAULT_CHECKIN_KIT_MODE,
  onKitModeChange,
  feedback,
  gearPenaltiesByBib,
  onCheckIn,
  onToggleKitClaim,
  onUpdateGearPenalty,
  canUndoCheckIn = false,
  onUndoCheckIn,
  onPersistRunnerEdit,
  onRunnerEditSaved,
  onPersistRunnerCreate,
}: MobileCheckInPanelProps) {
  const { can } = useAccess();
  const [search, setSearch] = useState('');
  const [distanceFilter, setDistanceFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<CheckInStatusFilter>('all');
  const [showStationSettings, setShowStationSettings] = useState(false);
  const [showQrScanner, setShowQrScanner] = useState(false);
  const [qrScanError, setQrScanError] = useState('');
  const [pendingQrRunner, setPendingQrRunner] = useState<RunnerProfile | null>(null);
  const [detailRunnerBib, setDetailRunnerBib] = useState<string | null>(null);
  const [runnerGearDrafts, setRunnerGearDrafts] = useState<Record<string, RunnerGearDraft>>({});
  const [savingDetailGearBib, setSavingDetailGearBib] = useState<string | null>(null);
  const [pendingQrMissingGear, setPendingQrMissingGear] = useState(false);
  const [pendingQrPenaltyMinutes, setPendingQrPenaltyMinutes] = useState(DEFAULT_MANDATORY_GEAR_PENALTY_MINUTES);
  const [pendingQrGearNote, setPendingQrGearNote] = useState('');
  const [gearEditRunner, setGearEditRunner] = useState<RunnerProfile | null>(null);
  const [gearEditChecked, setGearEditChecked] = useState(false);
  const [gearEditPenaltyMinutes, setGearEditPenaltyMinutes] = useState(DEFAULT_MANDATORY_GEAR_PENALTY_MINUTES);
  const [gearEditNote, setGearEditNote] = useState('');
  const [savingGearEdit, setSavingGearEdit] = useState(false);
  const normalizedSearch = normalizeScanValue(search);

  const checkInReadByBib = useMemo(
    () => buildCheckInReadMap(chipReads, checkInCheckpoint?.id),
    [chipReads, checkInCheckpoint?.id],
  );
  const runnerByBib = useMemo(
    () => new Map(runners.map((runner) => [normalizeCheckInBib(runner.bibNumber), runner])),
    [runners],
  );
  const detailRunner = detailRunnerBib ? runnerByBib.get(detailRunnerBib) ?? null : null;

  const distanceSummaries = useMemo(
    () => buildDistanceCheckInSummaries(runners, checkInReadByBib, raceDistances, {
      includeEmptyConfiguredDistances: true,
    }),
    [runners, checkInReadByBib, raceDistances],
  );

  const effectiveDistanceFilter = useMemo(
    () => (distanceFilter === 'all' || distanceSummaries.some((d) => d.distance === distanceFilter) ? distanceFilter : 'all'),
    [distanceFilter, distanceSummaries],
  );
  const isSeparateKitMode = kitMode === 'separate';
  const effectiveStatusFilter: CheckInStatusFilter =
    !isSeparateKitMode && (statusFilter === 'kit-claimed' || statusFilter === 'kit-unclaimed')
      ? 'all'
      : statusFilter;

  useEffect(() => {
    if (!isSeparateKitMode && (statusFilter === 'kit-claimed' || statusFilter === 'kit-unclaimed')) {
      setStatusFilter('all');
    }
  }, [isSeparateKitMode, statusFilter]);

  const kitSummary = useMemo(
    () => countKitClaimed(runners, effectiveDistanceFilter === 'all' ? undefined : effectiveDistanceFilter),
    [runners, effectiveDistanceFilter],
  );

  const overallCheckedIn = useMemo(
    () => distanceSummaries.reduce((sum, summary) => sum + summary.checkedIn, 0),
    [distanceSummaries],
  );
  const overallNotCheckedIn = Math.max(0, runners.length - overallCheckedIn);

  const activeScope = useMemo(() => {
    if (effectiveDistanceFilter !== 'all') {
      const match = distanceSummaries.find((summary) => summary.distance === effectiveDistanceFilter);
      if (match) {
        return {
          label: match.distance,
          total: match.total,
          checkedIn: match.checkedIn,
          notCheckedIn: match.notCheckedIn,
          progressPct: match.progressPct,
        };
      }
    }
    const total = runners.length;
    const checked = runners.length > 0 ? overallCheckedIn : checkedInCount;
    const progressPct = total > 0 ? Math.round((checked / total) * 100) : 0;
    return {
      label: 'All distances',
      total,
      checkedIn: checked,
      notCheckedIn: overallNotCheckedIn,
      progressPct,
    };
  }, [effectiveDistanceFilter, distanceSummaries, runners.length, overallCheckedIn, overallNotCheckedIn, checkedInCount]);

  const rosterGroups = useMemo(
    () =>
      buildCheckInRosterGroups({
        runners,
        checkInReadByBib,
        distanceFilter: effectiveDistanceFilter,
        statusFilter: effectiveStatusFilter,
        searchQuery: search,
        raceDistances,
      }),
    [runners, checkInReadByBib, effectiveDistanceFilter, effectiveStatusFilter, search, raceDistances],
  );

  const visibleRosterCount = useMemo(
    () => rosterGroups.reduce((sum, group) => sum + group.entries.length, 0),
    [rosterGroups],
  );

  const results = useMemo(() => {
    if (!normalizedSearch) return [];
    return runners
      .filter((runner) => {
        if (isUnnamedFreeSlot(runner)) return normalizeScanValue(runner.bibNumber).includes(normalizedSearch);
        const memberNames = (runner.teamMembers || []).join(' ');
        return normalizeScanValue(runner.bibNumber).includes(normalizedSearch)
          || normalizeScanValue(`${runner.fullName} ${memberNames}`).includes(normalizedSearch);
      })
      .sort((a, b) => {
        const aExact = normalizeScanValue(a.bibNumber) === normalizedSearch ? -1 : 0;
        const bExact = normalizeScanValue(b.bibNumber) === normalizedSearch ? -1 : 0;
        return aExact - bExact || a.bibNumber.localeCompare(b.bibNumber, undefined, { numeric: true });
      })
      .slice(0, 15);
  }, [normalizedSearch, runners]);

  const recentCheckIns = useMemo(() => chipReads
    .filter((read) => read.checkpointId === checkInCheckpoint?.id)
    .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime())
    .slice(0, 6), [checkInCheckpoint?.id, chipReads]);

  const handleCheckInQr = async (text: string): Promise<boolean> => {
    const parts = text.trim().split('|');
    if (parts[0] !== 'RPCHIPv1') {
      setQrScanError('This is not a RacePulsePH race bib QR code.');
      return false;
    }
    if (parts[1] !== raceId) {
      setQrScanError('This race bib belongs to a different event.');
      return false;
    }
    const bibNumber = normalizeCheckInBib(parts[2] || '');
    const runner = runnerByBib.get(bibNumber);
    if (!runner) {
      setQrScanError(`Bib ${bibNumber || 'unknown'} is not in this race roster.`);
      return false;
    }
    setQrScanError('');
    setSearch(runner.bibNumber);
    setShowQrScanner(false);
    const existingPenalty = gearPenaltiesByBib?.get(normalizeCheckInBib(runner.bibNumber));
    setPendingQrMissingGear(Boolean(existingPenalty));
    setPendingQrPenaltyMinutes(
      existingPenalty ? penaltySecondsToMinutes(existingPenalty.penaltySeconds) : DEFAULT_MANDATORY_GEAR_PENALTY_MINUTES,
    );
    setPendingQrGearNote(existingPenalty?.missingGearNote || '');
    setPendingQrRunner(runner);
    return true;
  };

  const confirmQrCheckIn = async () => {
    if (!pendingQrRunner) return;
    await onCheckIn(pendingQrRunner, {
      withoutMandatoryGear: pendingQrMissingGear,
      missingGearNote: pendingQrGearNote,
      penaltyMinutes: normalizePenaltyMinutes(pendingQrPenaltyMinutes),
    });
    setPendingQrRunner(null);
    setPendingQrMissingGear(false);
    setPendingQrPenaltyMinutes(DEFAULT_MANDATORY_GEAR_PENALTY_MINUTES);
    setPendingQrGearNote('');
  };

  const getRunnerGearDraft = (runner: RunnerProfile, existingPenalty?: MandatoryGearPenalty): RunnerGearDraft => {
    const bibKey = normalizeCheckInBib(runner.bibNumber);
    const existingDraft = runnerGearDrafts[bibKey];
    if (existingDraft) return existingDraft;
    return {
      checked: Boolean(existingPenalty),
      penaltyMinutes: existingPenalty
        ? penaltySecondsToMinutes(existingPenalty.penaltySeconds)
        : DEFAULT_MANDATORY_GEAR_PENALTY_MINUTES,
      note: existingPenalty?.missingGearNote || '',
    };
  };

  const updateRunnerGearDraft = (
    runner: RunnerProfile,
    patch: Partial<RunnerGearDraft>,
    existingPenalty?: MandatoryGearPenalty,
  ) => {
    const bibKey = normalizeCheckInBib(runner.bibNumber);
    setRunnerGearDrafts((prev) => {
      const base = prev[bibKey] ?? {
        checked: Boolean(existingPenalty),
        penaltyMinutes: existingPenalty
          ? penaltySecondsToMinutes(existingPenalty.penaltySeconds)
          : DEFAULT_MANDATORY_GEAR_PENALTY_MINUTES,
        note: existingPenalty?.missingGearNote || '',
      };
      return {
        ...prev,
        [bibKey]: { ...base, ...patch },
      };
    });
  };

  const clearRunnerGearDraft = (bibNumber: string) => {
    const bibKey = normalizeCheckInBib(bibNumber);
    setRunnerGearDrafts((prev) => {
      if (!(bibKey in prev)) return prev;
      const next = { ...prev };
      delete next[bibKey];
      return next;
    });
  };

  const handleQuickCheckIn = async (runner: RunnerProfile) => {
    const existingPenalty = gearPenaltiesByBib?.get(normalizeCheckInBib(runner.bibNumber));
    const draft = getRunnerGearDraft(runner, existingPenalty);
    await onCheckIn(
      runner,
      draft.checked
        ? {
            withoutMandatoryGear: true,
            missingGearNote: draft.note,
            penaltyMinutes: normalizePenaltyMinutes(draft.penaltyMinutes),
          }
        : undefined,
    );
    clearRunnerGearDraft(runner.bibNumber);
  };

  const handleSaveDetailGear = async (runner: RunnerProfile, existingPenalty?: MandatoryGearPenalty) => {
    if (!onUpdateGearPenalty) return;
    const draft = getRunnerGearDraft(runner, existingPenalty);
    setSavingDetailGearBib(runner.bibNumber);
    try {
      await onUpdateGearPenalty(
        runner,
        draft.checked,
        draft.note,
        normalizePenaltyMinutes(draft.penaltyMinutes),
      );
      clearRunnerGearDraft(runner.bibNumber);
    } finally {
      setSavingDetailGearBib(null);
    }
  };

  const openGearEdit = (runner: RunnerProfile) => {
    const existingPenalty = gearPenaltiesByBib?.get(normalizeCheckInBib(runner.bibNumber));
    setGearEditRunner(runner);
    setGearEditChecked(Boolean(existingPenalty));
    setGearEditPenaltyMinutes(
      existingPenalty ? penaltySecondsToMinutes(existingPenalty.penaltySeconds) : DEFAULT_MANDATORY_GEAR_PENALTY_MINUTES,
    );
    setGearEditNote(existingPenalty?.missingGearNote || '');
  };

  const saveGearEdit = async () => {
    if (!gearEditRunner || !onUpdateGearPenalty) return;
    setSavingGearEdit(true);
    try {
      await onUpdateGearPenalty(
        gearEditRunner,
        gearEditChecked,
        gearEditNote,
        normalizePenaltyMinutes(gearEditPenaltyMinutes),
      );
      clearRunnerGearDraft(gearEditRunner.bibNumber);
      setGearEditRunner(null);
    } finally {
      setSavingGearEdit(false);
    }
  };

  const canCheckInRunner = Boolean(checkInCheckpoint) && can('timing.scan') && !raceCompleted;
  const canManageKits = Boolean(onToggleKitClaim) && can('roster.kits') && !raceCompleted;
  const canEditGearFlag = Boolean(onUpdateGearPenalty) && (can('timing.scan') || can('timing.correct')) && !raceCompleted;
  const anyActionBusy = Boolean(checkingBib || claimingKitBib);

  const renderKitClaimButton = (runner: RunnerProfile, compactLabel = false) => {
    const kitClaimed = isRunnerKitClaimed(runner);
    const isKitBusy = claimingKitBib === runner.bibNumber;
    if (!canManageKits) {
      return kitClaimed ? (
        <span className="shrink-0 inline-flex items-center gap-1 text-xs font-semibold text-emerald-700 dark:text-emerald-400">
          <PackageCheck className="w-3.5 h-3.5" aria-hidden="true" />
          <span>Kit claimed</span>
        </span>
      ) : null;
    }
    return (
      <button
        type="button"
        disabled={anyActionBusy}
        onClick={(event) => {
          event.stopPropagation();
          void onToggleKitClaim?.(runner);
        }}
        aria-label={`${kitClaimed ? 'Undo kit claim' : 'Claim kit'} for ${runnerTimingName(runner)} bib ${runner.bibNumber}`}
        className={`relative z-10 shrink-0 min-h-11 rounded-xl border px-3 text-xs font-semibold uppercase tracking-wider transition-colors inline-flex items-center justify-center gap-1.5 disabled:opacity-55 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400 ${
          kitClaimed
            ? 'border-emerald-700/35 bg-emerald-500/12 text-emerald-800 hover:bg-emerald-500/20 dark:border-emerald-400/35 dark:text-emerald-300'
            : 'border-[var(--border-default)] bg-[var(--surface-card)] text-[var(--text-primary)] hover:border-red-600/50 hover:bg-[var(--surface-hover)]'
        }`}
      >
        <PackageCheck className="w-4 h-4 shrink-0" aria-hidden="true" />
        <span>
          {isKitBusy
            ? 'Saving...'
            : kitClaimed
              ? compactLabel ? 'Kit' : 'Kit claimed'
              : 'Claim kit'}
        </span>
      </button>
    );
  };

  const formatRunnerInlineMeta = (
    runner: RunnerProfile,
    gearPenalty?: MandatoryGearPenalty,
    options?: { includeDistance?: boolean },
  ) => {
    const entryCategory = runnerEntryCategory(runner);
    const categoryLabel = isUnnamedFreeSlot(runner)
      ? 'Free Slot'
      : entryCategoryLabels[entryCategory] || entryCategory;
    const genderAge = !isUnnamedFreeSlot(runner)
      ? `${runner.gender === 'female' ? 'Female' : 'Male'} · ${runner.ageNotProvided ? 'Age --' : `${runner.age} yrs`}`
      : '';
    const paymentLabel = runner.paymentStatus === 'paid'
      ? 'Paid'
      : runner.paymentStatus === 'pending'
        ? 'Pending payment'
        : '';
    return [
      options?.includeDistance ? runner.distance : '',
      categoryLabel,
      genderAge,
      runner.shirtSize ? `Shirt ${runner.shirtSize}` : '',
      runner.chipId ? `Chip ${runner.chipId.slice(-6)}` : '',
      paymentLabel,
      isRunnerKitClaimed(runner) ? 'Kit claimed' : '',
      gearPenalty?.missingGearNote ? `Missing: ${gearPenalty.missingGearNote}` : '',
    ].filter(Boolean).join(' · ');
  };

  return (
    <div className="flex flex-col lg:flex-1 lg:min-h-0 lg:grid lg:grid-cols-[minmax(0,64fr)_minmax(0,36fr)] lg:grid-rows-[auto_minmax(0,1fr)] gap-3 lg:gap-4 lg:overflow-hidden">
      {/* Top Mobile / Right Top Desktop: QR Scan & Quick Lookup */}
      <section className="order-1 lg:col-start-2 lg:row-start-1 flex flex-col gap-3">
        {!checkInCheckpoint ? (
          <div className="glass-panel p-4 text-sm font-semibold text-amber-800 dark:text-amber-300 bg-amber-500/10 border border-amber-700/30">
            Add a Check-In checkpoint in Race Setup first. This tool records attendance only and never creates a split time.
          </div>
        ) : (
          <div className="glass-panel p-4 space-y-3">
            <button
              hidden={!can('timing.scan')}
              type="button"
              onClick={() => { setQrScanError(''); setShowQrScanner(true); }}
              disabled={raceCompleted}
              className="w-full min-h-12 rounded-xl bg-red-700 hover:bg-red-600 disabled:opacity-55 px-4 py-3 text-xs font-semibold uppercase tracking-wider text-white transition-colors flex items-center justify-center gap-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400"
            >
              <QrCode className="w-4 h-4" aria-hidden="true" /> Scan race bib QR
            </button>

            <div className="relative">
              <label className="sr-only" htmlFor="mobile-checkin-search">Search runner</label>
              <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[var(--text-secondary)]" aria-hidden="true" />
              <input
                id="mobile-checkin-search"
                type="search"
                inputMode="search"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Search bib or runner name"
                autoComplete="off"
                className="w-full min-h-12 rounded-xl glass-inset pl-10 pr-4 py-3 text-sm font-semibold text-[var(--text-primary)] placeholder-[var(--text-secondary)] focus:outline-none focus:ring-2 focus:ring-red-600/60"
              />
            </div>

            {feedback && (
              <p
                role="status"
                className={`text-xs font-semibold px-3 py-3 rounded-xl border ${
                  feedback.type === 'success'
                    ? 'text-emerald-700 dark:text-emerald-400 bg-emerald-500/10 border-emerald-700/25'
                    : feedback.type === 'warning'
                      ? 'text-amber-800 dark:text-amber-300 bg-amber-500/10 border-amber-700/30'
                      : 'text-red-700 dark:text-red-400 bg-red-500/10 border-red-700/25'
                }`}
              >
                {feedback.type === 'success' ? 'Saved' : feedback.type === 'warning' ? 'Notice' : 'Issue'}: <span className="font-normal">{feedback.text}</span>
              </p>
            )}

            {search.trim() && (
              <div className="space-y-2 max-h-96 overflow-y-auto pr-1">
                {results.length === 0 ? (
                  <p className="text-center text-xs text-[var(--text-secondary)] py-4">No runner matches "{search}".</p>
                ) : results.map((runner) => {
                  const bibKey = normalizeCheckInBib(runner.bibNumber);
                  const checkInRead = checkInReadByBib.get(bibKey);
                  const alreadyCheckedIn = Boolean(checkInRead);
                  const kitClaimed = isRunnerKitClaimed(runner);
                  const claimWithCheckIn = shouldClaimKitWithCheckIn({ mode: kitMode, canManageKits, runner });
                  const gearPenalty = gearPenaltiesByBib?.get(bibKey);
                  const isBusy = checkingBib === runner.bibNumber;
                  const inlineMeta = formatRunnerInlineMeta(runner, gearPenalty, { includeDistance: true });
                  return (
                    <div
                      key={`${runner.uid}_${runner.bibNumber}`}
                      data-checkin-card={runner.bibNumber}
                      className={`relative rounded-xl border p-3 cursor-pointer transition-colors ${
                        alreadyCheckedIn
                          ? 'border-emerald-700/30 bg-emerald-500/10 hover:border-emerald-600/50 hover:bg-emerald-500/15'
                          : 'glass-inset border-[var(--border-default)] hover:border-red-600/45 hover:bg-[var(--surface-hover)]'
                      }`}
                    >
                      <div className="flex flex-wrap items-center gap-2.5">
                        <span className="shrink-0 font-mono font-semibold text-xs text-[var(--text-primary)]">#{runner.bibNumber}</span>
                        <button
                          type="button"
                          onClick={() => setDetailRunnerBib(bibKey)}
                          aria-label={`View details for ${runnerTimingName(runner)} bib ${runner.bibNumber}`}
                          className="min-w-0 flex-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 rounded-lg after:absolute after:inset-0 after:rounded-xl after:content-['']"
                        >
                          <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                            <FreeSlotName runner={runner} nameClassName="font-semibold text-sm text-[var(--text-primary)] truncate" />
                            {gearPenalty && (
                              <GearPenaltyBadge
                                penaltySeconds={gearPenalty.penaltySeconds}
                                penaltyLabel={gearPenalty.penaltyLabel}
                                missingGearNote={gearPenalty.missingGearNote}
                              />
                            )}
                          </div>
                          {inlineMeta && (
                            <p className="text-xs text-[var(--text-secondary)] truncate">
                              {inlineMeta}
                            </p>
                          )}
                        </button>
                        <div className="shrink-0 flex flex-wrap items-center justify-end gap-1.5 ml-auto">
                          {isSeparateKitMode && renderKitClaimButton(runner, true)}
                          {alreadyCheckedIn ? (
                            <>
                              {!isSeparateKitMode && !kitClaimed && canManageKits && renderKitClaimButton(runner, true)}
                              <span className="shrink-0 inline-flex items-center gap-1 text-xs font-semibold uppercase tracking-wider text-emerald-700 dark:text-emerald-400">
                                <CheckCircle2 className="w-4 h-4" aria-hidden="true" /> Done
                              </span>
                            </>
                          ) : canCheckInRunner ? (
                            <button
                              type="button"
                              disabled={raceCompleted || anyActionBusy}
                              onClick={(event) => {
                                event.stopPropagation();
                                void handleQuickCheckIn(runner);
                              }}
                              aria-label={`Check in ${runnerTimingName(runner)} bib ${runner.bibNumber}`}
                              className="relative z-10 shrink-0 min-h-11 rounded-xl bg-red-700 hover:bg-red-600 disabled:opacity-55 px-3 text-xs font-semibold uppercase tracking-wider text-white transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400"
                            >
                              {isBusy ? 'Saving...' : (
                                <span className="inline-flex items-center gap-1.5">
                                  <UserCheck className="w-4 h-4" aria-hidden="true" />
                                  <span>{claimWithCheckIn ? 'Check in + Kit' : 'Check in'}</span>
                                </span>
                              )}
                            </button>
                          ) : (
                            <span className="shrink-0 text-xs font-semibold text-[var(--text-secondary)]">
                              Not checked in
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </section>

      {/* Middle Mobile / Left Full-Height Desktop: Attendance by Distance */}
      <section className="order-2 lg:col-start-1 lg:row-start-1 lg:row-span-2 flex flex-col glass-panel overflow-hidden lg:min-h-0">
        <div className="px-4 py-3 bg-zinc-950 text-white border-b border-white/10 shrink-0 space-y-2">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-xs font-semibold uppercase tracking-wider text-red-400 flex items-center gap-2">
                <Smartphone className="w-4 h-4 shrink-0" aria-hidden="true" /> Attendance Check-In
              </p>
              <p className="text-xs text-white/75 mt-1 truncate">
                {raceName}{checkInCheckpoint ? ` · ${checkInCheckpoint.label}` : ''} · {isSeparateKitMode ? 'Separate stations: Kit claim & Check-in' : 'Same station: Check-in + Kit claim'} · Kits {kitSummary.claimed}/{kitSummary.total}
              </p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {onKitModeChange && (
                <button
                  type="button"
                  onClick={() => setShowStationSettings(true)}
                  aria-label="Check-in and kit claim station settings"
                  className="min-h-11 rounded-xl border border-white/20 bg-white/10 hover:bg-white/15 px-3 text-xs font-semibold text-white inline-flex items-center gap-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400"
                >
                  <SlidersHorizontal className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span className="hidden sm:inline">Station settings</span>
                </button>
              )}
              {(can('roster.export') || can('timing.scan')) && visibleRosterCount > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    downloadCheckInCsv(raceName, {
                      runners,
                      checkInReadByBib,
                      distanceFilter: effectiveDistanceFilter,
                      statusFilter: effectiveStatusFilter,
                      searchQuery: search,
                      raceDistances,
                    });
                  }}
                  aria-label="Export filtered check-in tracker as CSV"
                  className="min-h-11 rounded-xl border border-white/20 bg-white/10 hover:bg-white/15 px-3 text-xs font-semibold text-white inline-flex items-center gap-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400"
                >
                  <FileDown className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span className="hidden sm:inline">Export CSV</span>
                </button>
              )}
              <div className="text-right rounded-xl border border-white/15 bg-white/5 px-3 py-2 tabular-nums">
                <div>
                  <span className="font-mono font-semibold text-lg text-white">{activeScope.checkedIn}</span>
                  <span className="text-xs text-white/75 ml-1">/ {activeScope.total}</span>
                </div>
                <p className="text-xs text-white/75">
                  {effectiveDistanceFilter === 'all'
                    ? `${activeScope.notCheckedIn} not checked in`
                    : `${activeScope.label} · ${activeScope.notCheckedIn} left`}
                </p>
              </div>
            </div>
          </div>
          <div
            role="progressbar"
            aria-valuenow={activeScope.progressPct}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label={`Check-in progress for ${activeScope.label}`}
            className="h-2 rounded-full bg-white/10 overflow-hidden"
          >
            <div className="h-full rounded-full bg-red-600 transition-[width] duration-200" style={{ width: `${activeScope.progressPct}%` }} />
          </div>
        </div>

        <div className="px-4 py-3 border-b border-[var(--border-default)] bg-[var(--surface-card)] space-y-2 shrink-0">
          {distanceSummaries.length > 0 && (
            <div role="group" aria-label="Filter attendance by distance" className="flex flex-wrap gap-2">
              <button
                type="button"
                aria-pressed={effectiveDistanceFilter === 'all'}
                onClick={() => setDistanceFilter('all')}
                className={`min-h-11 rounded-xl border px-3 py-2 text-xs font-semibold transition-colors inline-flex items-center gap-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400 ${
                  effectiveDistanceFilter === 'all'
                    ? 'border-red-700 bg-red-700 text-white'
                    : 'border-[var(--border-default)] bg-[var(--surface-inset)] text-[var(--text-primary)] hover:bg-[var(--surface-hover)]'
                }`}
              >
                <span>All</span>
                <span className="font-mono tabular-nums opacity-90">{overallCheckedIn}/{runners.length}</span>
              </button>
              {distanceSummaries.map((summary) => {
                const active = effectiveDistanceFilter === summary.distance;
                return (
                  <button
                    key={summary.distance}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setDistanceFilter(summary.distance)}
                    className={`min-h-11 rounded-xl border px-3 py-2 text-xs font-semibold transition-colors inline-flex items-center gap-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400 ${
                      active
                        ? 'border-red-700 bg-red-700 text-white'
                        : 'border-[var(--border-default)] bg-[var(--surface-inset)] text-[var(--text-primary)] hover:bg-[var(--surface-hover)]'
                    }`}
                  >
                    <span>{summary.distance}</span>
                    <span className="font-mono tabular-nums">{summary.checkedIn}/{summary.total}</span>
                    <span className={`font-normal tabular-nums ${active ? 'text-white/85' : 'text-[var(--text-secondary)]'}`}>
                      {summary.notCheckedIn === 0 ? 'All in' : `${summary.notCheckedIn} left`}
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          <div role="group" aria-label="Filter runners by check-in and kit status" className="flex flex-wrap gap-2">
            {([
              ['all', `All (${activeScope.total})`],
              ['checked-in', `Checked in (${activeScope.checkedIn})`],
              ['not-checked-in', `Not checked in (${activeScope.notCheckedIn})`],
              ...(isSeparateKitMode
                ? ([
                    ['kit-unclaimed', `Kit unclaimed (${kitSummary.unclaimed})`],
                    ['kit-claimed', `Kit claimed (${kitSummary.claimed})`],
                  ] as const)
                : []),
            ] as const).map(([value, label]) => {
              const active = effectiveStatusFilter === value;
              return (
                <button
                  key={value}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setStatusFilter(value)}
                  className={`min-h-11 rounded-xl border px-3 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400 ${
                    active
                      ? 'border-red-700 bg-red-700 text-white'
                      : 'border-[var(--border-default)] bg-[var(--surface-inset)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="pb-4 pt-0 scroll-pt-11 space-y-4 max-h-[28rem] sm:max-h-[32rem] overflow-y-auto lg:flex-1 lg:min-h-0 lg:max-h-none">
          {runners.length === 0 ? (
            <p className="px-4 text-xs text-[var(--text-secondary)] py-3">No runners registered yet.</p>
          ) : rosterGroups.length === 0 ? (
            <p className="px-4 text-xs text-[var(--text-secondary)] py-3">
              {search.trim()
                ? `No runners in ${activeScope.label} match "${search.trim()}".`
                : effectiveStatusFilter === 'checked-in'
                  ? `No runners checked in for ${activeScope.label} yet.`
                  : effectiveStatusFilter === 'not-checked-in'
                    ? activeScope.total === 0
                      ? `No runners registered in ${activeScope.label} yet.`
                      : `Everyone in ${activeScope.label} is checked in.`
                    : effectiveStatusFilter === 'kit-claimed'
                      ? `No runners have claimed a kit in ${activeScope.label} yet.`
                      : effectiveStatusFilter === 'kit-unclaimed'
                        ? activeScope.total === 0
                          ? `No runners registered in ${activeScope.label} yet.`
                          : `Everyone in ${activeScope.label} has claimed their kit.`
                        : `No runners registered in ${activeScope.label} yet.`}
            </p>
          ) : (
            rosterGroups.map((group) => (
              <div key={group.distance} className="space-y-2 [overflow-anchor:none]">
                <div className="rp-sticky-group-container sticky top-0 z-20">
                  <div className="rp-sticky-group-header flex items-center justify-between gap-2 px-4 pt-2.5 pb-2 border-b border-[var(--border-default)]">
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-red-700 dark:text-red-400">
                      {group.distance}
                    </h3>
                    <span className="text-xs font-mono font-semibold text-[var(--text-secondary)] tabular-nums">
                      {group.checkedIn}/{group.total} in · {group.notCheckedIn} left
                    </span>
                  </div>
                </div>
                <ul role="list" className="px-4 space-y-2">
                  {group.entries.map((entry) => {
                    const { runner, checkedIn, checkInRead } = entry;
                    const bibKey = normalizeCheckInBib(runner.bibNumber);
                    const kitClaimed = isRunnerKitClaimed(runner);
                    const claimWithCheckIn = shouldClaimKitWithCheckIn({ mode: kitMode, canManageKits, runner });
                    const gearPenalty = gearPenaltiesByBib?.get(bibKey);
                    const isBusy = checkingBib === runner.bibNumber;
                    const inlineMeta = formatRunnerInlineMeta(runner, gearPenalty);
                    return (
                      <li
                        key={`${runner.uid}_${runner.bibNumber}`}
                        data-checkin-card={runner.bibNumber}
                        className={`relative rounded-xl border px-3 py-3 cursor-pointer transition-colors ${
                          checkedIn
                            ? 'border-emerald-700/30 bg-emerald-500/10 hover:border-emerald-600/50 hover:bg-emerald-500/15'
                            : 'glass-inset border-[var(--border-default)] hover:border-red-600/45 hover:bg-[var(--surface-hover)]'
                        }`}
                      >
                        <div className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-2.5">
                          <div className="flex items-center gap-2.5 min-w-0 sm:flex-1">
                            {checkedIn ? (
                              <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-700 dark:text-emerald-400" aria-hidden="true" />
                            ) : (
                              <Circle className="w-4 h-4 shrink-0 text-[var(--text-secondary)]" aria-hidden="true" />
                            )}
                            <span className="font-mono font-semibold text-xs text-[var(--text-primary)] w-16 shrink-0">
                              #{runner.bibNumber}
                            </span>
                            <button
                              type="button"
                              onClick={() => setDetailRunnerBib(bibKey)}
                              aria-label={`View details for ${runnerTimingName(runner)} bib ${runner.bibNumber}`}
                              className="min-w-0 flex-1 text-left rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 after:absolute after:inset-0 after:rounded-xl after:content-['']"
                            >
                              <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                                <FreeSlotName runner={runner} nameClassName="text-sm font-semibold text-[var(--text-primary)] truncate" />
                                {gearPenalty && (
                                  <GearPenaltyBadge
                                    penaltySeconds={gearPenalty.penaltySeconds}
                                    penaltyLabel={gearPenalty.penaltyLabel}
                                    missingGearNote={gearPenalty.missingGearNote}
                                  />
                                )}
                              </div>
                              {inlineMeta && (
                                <p className="text-xs text-[var(--text-secondary)] truncate">
                                  {inlineMeta}
                                </p>
                              )}
                            </button>
                          </div>
                          <div className="shrink-0 flex flex-wrap items-center justify-between sm:justify-end gap-2 pt-2 border-t border-[var(--border-default)]/60 sm:border-t-0 sm:pt-0 sm:ml-auto">
                            {isSeparateKitMode && (
                              <div className="shrink-0 sm:order-1">
                                {renderKitClaimButton(runner)}
                              </div>
                            )}
                            {checkedIn ? (
                              <>
                                <div className="text-left sm:text-right sm:order-3">
                                  <p className="text-xs font-semibold text-emerald-700 dark:text-emerald-400">Checked in</p>
                                  {checkInRead && (
                                    <p className="font-mono text-xs text-[var(--text-secondary)] tabular-nums">
                                      {formatClockTime(checkInRead.timestamp)}
                                    </p>
                                  )}
                                </div>
                                <div className="flex flex-wrap items-center gap-2 sm:contents">
                                  {!isSeparateKitMode && !kitClaimed && (
                                    <div className="shrink-0 sm:order-1">
                                      {renderKitClaimButton(runner)}
                                    </div>
                                  )}
                                  {canEditGearFlag && (
                                    <button
                                      type="button"
                                      onClick={(event) => {
                                        event.stopPropagation();
                                        openGearEdit(runner);
                                      }}
                                      aria-label={`Gear check for ${runnerTimingName(runner)} bib ${runner.bibNumber}`}
                                      className={`relative z-10 sm:order-2 min-h-11 px-2.5 rounded-xl border text-xs font-semibold transition-colors inline-flex items-center gap-1 ${
                                        gearPenalty
                                          ? 'border-orange-700/45 bg-orange-500/15 text-orange-900 dark:text-amber-300'
                                          : 'border-[var(--border-default)] bg-[var(--surface-card)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                                      }`}
                                    >
                                      <ShieldAlert className="w-3.5 h-3.5" aria-hidden="true" />
                                      <span>{gearPenalty ? 'Edit Gear' : 'Gear'}</span>
                                    </button>
                                  )}
                                  {canUndoCheckIn && onUndoCheckIn && checkInRead && (
                                    <button
                                      type="button"
                                      onClick={(event) => {
                                        event.stopPropagation();
                                        void onUndoCheckIn(checkInRead);
                                      }}
                                      aria-label={`Undo check-in for ${runnerTimingName(runner)} bib ${runner.bibNumber}`}
                                      title="Remove check-in scan"
                                      className="relative z-10 sm:order-4 min-h-11 min-w-11 rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] hover:border-red-600/50 hover:text-red-700 dark:hover:text-red-400 text-[var(--text-secondary)] flex items-center justify-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600"
                                    >
                                      <Undo2 className="w-4 h-4" aria-hidden="true" />
                                    </button>
                                  )}
                                </div>
                              </>
                            ) : canCheckInRunner ? (
                              <>
                                {!isSeparateKitMode && (
                                  <span className="sm:hidden text-xs font-semibold text-[var(--text-secondary)]">
                                    Not checked in
                                  </span>
                                )}
                                <button
                                  type="button"
                                  disabled={anyActionBusy}
                                  onClick={(event) => {
                                    event.stopPropagation();
                                    void handleQuickCheckIn(runner);
                                  }}
                                  aria-label={`Check in ${runnerTimingName(runner)} bib ${runner.bibNumber}`}
                                  className="relative z-10 sm:order-2 min-h-11 rounded-xl bg-red-700 hover:bg-red-600 disabled:opacity-55 px-3 text-xs font-semibold uppercase tracking-wider text-white transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400"
                                >
                                  {isBusy ? 'Saving...' : claimWithCheckIn ? 'Check in + Kit' : 'Check in'}
                                </button>
                              </>
                            ) : (
                              <span className="sm:order-2 text-xs font-semibold text-[var(--text-secondary)]">
                                Not checked in
                              </span>
                            )}
                          </div>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))
          )}
        </div>
      </section>

      {/* Bottom Mobile / Right Bottom Desktop: Recent Check-Ins */}
      <section className="order-3 lg:col-start-2 lg:row-start-2 flex flex-col glass-panel overflow-hidden lg:min-h-0">
        <div className="px-4 py-3 border-b border-[var(--border-default)] flex items-center justify-between gap-2 shrink-0">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
            Recent check-ins
          </h3>
          <span className="text-xs font-mono text-[var(--text-secondary)] tabular-nums">Live sync</span>
        </div>
        <div className="p-4 space-y-2 max-h-64 overflow-y-auto lg:flex-1 lg:min-h-0 lg:max-h-none">
          {recentCheckIns.length === 0 ? (
            <p className="text-xs text-[var(--text-secondary)] py-3">No runners checked in yet.</p>
          ) : recentCheckIns.map((read) => {
            const matchedRunner = runnerByBib.get(normalizeCheckInBib(read.bibNumber));
            return (
              <div key={read.id} className="flex items-center gap-3 glass-inset px-3 py-3 rounded-xl">
                <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-700 dark:text-emerald-400" aria-hidden="true" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold text-[var(--text-primary)]">
                    {runnerTimingName(matchedRunner, read.bibNumber)}
                  </p>
                  {matchedRunner?.distance && (
                    <p className="text-xs text-[var(--text-secondary)] truncate">{matchedRunner.distance}</p>
                  )}
                </div>
                <span className="font-mono text-xs font-semibold text-[var(--text-secondary)] shrink-0">#{read.bibNumber}</span>
                <span className="font-mono text-xs text-[var(--text-secondary)] tabular-nums shrink-0">{formatClockTime(read.timestamp)}</span>
              </div>
            );
          })}
        </div>
      </section>

      {showQrScanner && checkInCheckpoint && (
        <Suspense fallback={null}>
          <QrScannerModal
            onClose={() => setShowQrScanner(false)}
            onScanSuccess={handleCheckInQr}
            successMessage=""
            errorMessage={qrScanError}
            title="Mobile Race Bib Scanner"
            subtitle="SCAN TO CHECK IN"
            instructions="Align the runner bib QR code inside the 184x184 square to record attendance immediately."
            marshalContext={{
              race,
              raceId,
              checkpoints: checkpoints && checkpoints.length > 0 ? checkpoints : [checkInCheckpoint],
              activeCheckpointId: checkInCheckpoint.id,
              runners,
              chipReads,
              gearPenaltiesByBib,
              pendingScanCount,
              onRetrySync,
              raceCompleted,
              canUndo: canUndoCheckIn,
              onUndoRead: onUndoCheckIn,
              canEditGearPenalty: canEditGearFlag,
              onUpdateGearPenalty,
              canEditRunner: can('roster.edit') || can('roster.bibs'),
              canEditBib: can('roster.bibs'),
              canAdvanceBibCounter: can('roster.bibs'),
              canAddRunner: can('roster.add'),
              canManageKits,
              onToggleKitClaim,
              onPersistRunnerEdit,
              onRunnerEditSaved,
              onPersistRunnerCreate,
              onRecordRunner: async (runner) => {
                await onCheckIn(runner);
                return true;
              },
            }}
          />
        </Suspense>
      )}

      {detailRunner && (() => {
        const bibKey = normalizeCheckInBib(detailRunner.bibNumber);
        const checkInRead = checkInReadByBib.get(bibKey);
        const checkedIn = Boolean(checkInRead);
        const detailKitClaimed = isRunnerKitClaimed(detailRunner);
        const claimWithCheckIn = shouldClaimKitWithCheckIn({ mode: kitMode, canManageKits, runner: detailRunner });
        const gearPenalty = gearPenaltiesByBib?.get(bibKey);
        const entry = runnerEntryCategory(detailRunner);
        const draft = getRunnerGearDraft(detailRunner, gearPenalty);
        const isBusy =
          checkingBib === detailRunner.bibNumber ||
          claimingKitBib === detailRunner.bibNumber ||
          savingDetailGearBib === detailRunner.bibNumber;
        const emergencyContact = [detailRunner.emergencyContactName, detailRunner.emergencyContactPhone].filter(Boolean).join(' · ');
        const canModifyGear = checkedIn ? canEditGearFlag : canCheckInRunner;
        const showGearAction = checkedIn && canEditGearFlag && (draft.checked || Boolean(gearPenalty));
        const nameParts = resolveRunnerDetailNameParts(detailRunner);

        return (
          <DialogSurface
            className="rp-confirm !max-w-lg"
            titleId="checkin-runner-details-title"
            descriptionId="checkin-runner-details-desc"
            dismissOnBackdropClick={!isBusy}
            onRequestClose={() => { if (!isBusy) setDetailRunnerBib(null); }}
          >
            <div className="space-y-4">
              <div className="flex items-start justify-between gap-3 border-b border-[var(--border-default)] pb-3">
                <div className="min-w-0">
                  <h3 id="checkin-runner-details-title" className="font-display text-lg font-semibold text-[var(--text-primary)]">
                    Runner Details
                  </h3>
                  <p id="checkin-runner-details-desc" className="mt-1 text-xs font-semibold text-[var(--text-secondary)]">
                    {detailRunner.distance || 'Unspecified'} ·{' '}
                    <span className={checkedIn ? 'text-emerald-700 dark:text-emerald-400' : 'text-[var(--text-secondary)]'}>
                      {checkedIn ? 'Checked in' : 'Not checked in'}
                    </span>
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <span className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] px-3 py-2 font-mono text-xs font-semibold text-[var(--text-primary)]">
                    #{detailRunner.bibNumber}
                  </span>
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => setDetailRunnerBib(null)}
                    aria-label="Close runner details"
                    className="rp-icon-button border border-[var(--border-default)] bg-[var(--surface-inset)] hover:text-[var(--text-primary)] disabled:opacity-55"
                  >
                    <X className="w-4 h-4" aria-hidden="true" />
                  </button>
                </div>
              </div>

              <div className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] p-3.5 space-y-2.5">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                      Name
                    </p>
                    <p className="mt-0.5 text-base font-semibold text-[var(--text-primary)] break-words">
                      {nameParts.isUnnamed ? (
                        <FreeSlotName runner={detailRunner} nameClassName="text-base font-semibold text-[var(--text-primary)]" />
                      ) : (
                        nameParts.formatted || runnerTimingName(detailRunner)
                      )}
                    </p>
                  </div>
                  {gearPenalty && (
                    <GearPenaltyBadge
                      penaltySeconds={gearPenalty.penaltySeconds}
                      penaltyLabel={gearPenalty.penaltyLabel}
                      missingGearNote={gearPenalty.missingGearNote}
                    />
                  )}
                </div>
                {!nameParts.isUnnamed && (
                  <dl className="grid grid-cols-1 min-[420px]:grid-cols-3 gap-x-4 gap-y-2 pt-2.5 border-t border-[var(--border-default)] text-xs">
                    <div>
                      <dt className="font-semibold uppercase tracking-wider text-[var(--text-secondary)]">Last name</dt>
                      <dd className="mt-0.5 font-semibold text-[var(--text-primary)] break-words">{nameParts.lastName || '--'}</dd>
                    </div>
                    <div>
                      <dt className="font-semibold uppercase tracking-wider text-[var(--text-secondary)]">First name</dt>
                      <dd className="mt-0.5 font-semibold text-[var(--text-primary)] break-words">{nameParts.firstName || '--'}</dd>
                    </div>
                    <div>
                      <dt className="font-semibold uppercase tracking-wider text-[var(--text-secondary)]">Middle name</dt>
                      <dd className="mt-0.5 font-semibold text-[var(--text-primary)] break-words">{nameParts.middleName || '--'}</dd>
                    </div>
                  </dl>
                )}
              </div>

              <dl className="grid grid-cols-2 sm:grid-cols-3 gap-x-4 gap-y-3 text-xs">
                <div>
                  <dt className="font-semibold uppercase tracking-wider text-[var(--text-secondary)]">Race bib</dt>
                  <dd className="mt-0.5 font-mono font-semibold text-[var(--text-primary)]">#{detailRunner.bibNumber}</dd>
                </div>
                <div>
                  <dt className="font-semibold uppercase tracking-wider text-[var(--text-secondary)]">Distance</dt>
                  <dd className="mt-0.5 font-semibold text-[var(--text-primary)]">{detailRunner.distance || '--'}</dd>
                </div>
                <div>
                  <dt className="font-semibold uppercase tracking-wider text-[var(--text-secondary)]">Category</dt>
                  <dd className="mt-0.5 font-semibold text-[var(--text-primary)]">
                    {isUnnamedFreeSlot(detailRunner) ? 'Free Slot' : entryCategoryLabels[entry] || entry}
                  </dd>
                </div>
                {!isUnnamedFreeSlot(detailRunner) && (
                  <>
                    <div>
                      <dt className="font-semibold uppercase tracking-wider text-[var(--text-secondary)]">Gender</dt>
                      <dd className="mt-0.5 font-semibold capitalize text-[var(--text-primary)]">{detailRunner.gender}</dd>
                    </div>
                    <div>
                      <dt className="font-semibold uppercase tracking-wider text-[var(--text-secondary)]">Age</dt>
                      <dd className="mt-0.5 font-semibold text-[var(--text-primary)]">
                        {detailRunner.ageNotProvided ? 'Not provided' : detailRunner.age}
                      </dd>
                    </div>
                  </>
                )}
                <div>
                  <dt className="font-semibold uppercase tracking-wider text-[var(--text-secondary)]">Shirt size</dt>
                  <dd className="mt-0.5 font-semibold text-[var(--text-primary)]">{detailRunner.shirtSize || '--'}</dd>
                </div>
                <div className="col-span-2 sm:col-span-2">
                  <dt className="font-semibold uppercase tracking-wider text-[var(--text-secondary)]">RFID chip</dt>
                  <dd className="mt-0.5 break-all font-mono font-semibold text-[var(--text-primary)]">
                    {detailRunner.chipId || 'Not assigned'}
                  </dd>
                </div>
                <div>
                  <dt className="font-semibold uppercase tracking-wider text-[var(--text-secondary)]">Kit claim</dt>
                  <dd className="mt-0.5 font-semibold text-[var(--text-primary)]">
                    {detailRunner.kitClaimedAt ? formatClockTime(detailRunner.kitClaimedAt) : detailKitClaimed ? 'Claimed' : 'Unclaimed'}
                  </dd>
                </div>
                {detailRunner.paymentStatus && (
                  <div>
                    <dt className="font-semibold uppercase tracking-wider text-[var(--text-secondary)]">Payment</dt>
                    <dd className="mt-0.5 font-semibold capitalize text-[var(--text-primary)]">
                      {detailRunner.paymentStatus}
                      {detailRunner.paymentMethod ? ` (${detailRunner.paymentMethod})` : ''}
                    </dd>
                  </div>
                )}
                <div>
                  <dt className="font-semibold uppercase tracking-wider text-[var(--text-secondary)]">Check-in</dt>
                  <dd className="mt-0.5 font-mono font-semibold text-[var(--text-primary)]">
                    {checkedIn && checkInRead ? formatClockTime(checkInRead.timestamp) : 'Not checked in'}
                  </dd>
                </div>
              </dl>

              {(detailRunner.teamName || (detailRunner.teamMembers?.length || 0) > 1) && (
                <div className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] px-3 py-2.5 text-xs">
                  <p className="font-semibold uppercase tracking-wider text-[var(--text-secondary)]">Team / members</p>
                  <p className="mt-0.5 font-semibold text-[var(--text-primary)]">
                    {detailRunner.teamName || detailRunner.teamMembers?.join(' · ')}
                  </p>
                </div>
              )}

              {emergencyContact && (
                <div className="rounded-xl border border-amber-700/30 bg-amber-500/10 px-3 py-2.5 text-xs">
                  <p className="font-semibold uppercase tracking-wider text-amber-800 dark:text-amber-300">Emergency contact</p>
                  <p className="mt-0.5 font-semibold text-[var(--text-primary)]">{emergencyContact}</p>
                </div>
              )}

              {canModifyGear && (
                <MandatoryGearPenaltyControl
                  idPrefix={`checkin-detail-${bibKey}`}
                  checked={draft.checked}
                  note={draft.note}
                  penaltyMinutes={draft.penaltyMinutes}
                  onCheckedChange={(checked) => updateRunnerGearDraft(detailRunner, { checked }, gearPenalty)}
                  onNoteChange={(note) => updateRunnerGearDraft(detailRunner, { note }, gearPenalty)}
                  onPenaltyMinutesChange={(penaltyMinutes) => updateRunnerGearDraft(detailRunner, { penaltyMinutes }, gearPenalty)}
                  disabled={raceCompleted || isBusy}
                  compact
                />
              )}

              <div className="flex flex-wrap gap-2 pt-3 border-t border-[var(--border-default)]">
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => setDetailRunnerBib(null)}
                  className="min-h-11 flex-1 rounded-xl border border-[var(--border-default)] px-4 text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-55"
                >
                  Close
                </button>
                {canManageKits && (isSeparateKitMode || checkedIn || detailKitClaimed) && (
                  <button
                    type="button"
                    disabled={raceCompleted || isBusy || anyActionBusy}
                    onClick={() => { void onToggleKitClaim?.(detailRunner); }}
                    className={`min-h-11 rounded-xl border px-4 text-xs font-semibold uppercase tracking-wider transition-colors inline-flex items-center justify-center gap-1.5 disabled:opacity-55 ${
                      detailKitClaimed
                        ? 'border-emerald-700/40 bg-emerald-500/12 text-emerald-800 hover:bg-emerald-500/20 dark:border-emerald-400/40 dark:text-emerald-300'
                        : 'border-[var(--border-default)] bg-[var(--surface-inset)] text-[var(--text-primary)] hover:border-red-600/50 hover:bg-[var(--surface-hover)]'
                    }`}
                  >
                    <PackageCheck className="w-4 h-4" aria-hidden="true" />
                    <span>{claimingKitBib === detailRunner.bibNumber ? 'Saving...' : detailKitClaimed ? 'Undo kit claim' : 'Claim kit'}</span>
                  </button>
                )}
                {checkedIn && canUndoCheckIn && onUndoCheckIn && checkInRead && (
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => { void onUndoCheckIn(checkInRead); }}
                    className="min-h-11 rounded-xl border border-red-600/40 bg-red-500/10 hover:bg-red-700 hover:text-white px-4 text-xs font-semibold uppercase tracking-wider text-red-700 dark:text-red-300 transition-colors inline-flex items-center justify-center gap-1.5 disabled:opacity-55"
                  >
                    <Undo2 className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Undo check-in</span>
                  </button>
                )}
                {!checkedIn && canCheckInRunner && (
                  <button
                    type="button"
                    disabled={raceCompleted || isBusy || anyActionBusy}
                    onClick={() => { void handleQuickCheckIn(detailRunner); }}
                    className="min-h-11 flex-[1.4] rounded-xl bg-red-700 hover:bg-red-600 disabled:opacity-55 px-4 text-xs font-semibold uppercase tracking-wider text-white transition-colors inline-flex items-center justify-center gap-2"
                  >
                    <UserCheck className="w-4 h-4" aria-hidden="true" />
                    <span>
                      {checkingBib === detailRunner.bibNumber
                        ? 'Saving...'
                        : claimWithCheckIn
                          ? draft.checked
                            ? `Check in + Kit + Flag (+${draft.penaltyMinutes}m)`
                            : 'Check in + Kit'
                          : draft.checked
                            ? `Check in + Flag (+${draft.penaltyMinutes}m)`
                            : 'Confirm Check-In'}
                    </span>
                  </button>
                )}
                {showGearAction && (
                  <button
                    type="button"
                    disabled={raceCompleted || isBusy}
                    onClick={() => { void handleSaveDetailGear(detailRunner, gearPenalty); }}
                    className={`min-h-11 flex-[1.4] rounded-xl px-4 text-xs font-semibold uppercase tracking-wider transition-colors disabled:opacity-55 ${
                      draft.checked
                        ? 'bg-orange-700 hover:bg-orange-600 text-white'
                        : 'border border-emerald-700/40 bg-emerald-500/12 text-emerald-800 hover:bg-emerald-700 hover:text-white dark:border-emerald-400/40 dark:text-emerald-300'
                    }`}
                  >
                    {savingDetailGearBib === detailRunner.bibNumber
                      ? 'Saving...'
                      : draft.checked
                        ? `Save Gear Flag (+${draft.penaltyMinutes}m)`
                        : 'Clear Gear Penalty'}
                  </button>
                )}
              </div>
            </div>
          </DialogSurface>
        );
      })()}

      {pendingQrRunner && (() => {
        const livePendingQrRunner = runnerByBib.get(normalizeCheckInBib(pendingQrRunner.bibNumber)) ?? pendingQrRunner;
        const alreadyCheckedIn = checkInReadByBib.has(normalizeCheckInBib(livePendingQrRunner.bibNumber));
        const qrKitClaimed = isRunnerKitClaimed(livePendingQrRunner);
        const claimWithCheckIn = shouldClaimKitWithCheckIn({ mode: kitMode, canManageKits, runner: livePendingQrRunner });
        const isSaving = checkingBib === livePendingQrRunner.bibNumber || claimingKitBib === livePendingQrRunner.bibNumber;
        const entry = runnerEntryCategory(livePendingQrRunner);
        const emergencyContact = [livePendingQrRunner.emergencyContactName, livePendingQrRunner.emergencyContactPhone].filter(Boolean).join(' · ');
        const qrNameParts = resolveRunnerDetailNameParts(livePendingQrRunner);
        return (
          <DialogSurface
            className="rp-confirm !max-w-lg"
            titleId="checkin-confirm-title"
            descriptionId="checkin-confirm-desc"
            dismissOnBackdropClick={!isSaving}
            onRequestClose={() => { if (!isSaving) setPendingQrRunner(null); }}
          >
            <div className="space-y-4">
              <div className="flex items-start justify-between gap-3 border-b border-[var(--border-default)] pb-3">
                <div>
                  <h3 id="checkin-confirm-title" className="font-display text-xl font-semibold text-[var(--text-primary)]">Confirm Runner</h3>
                  <p className="mt-1 text-xs font-semibold uppercase tracking-wider text-red-700 dark:text-red-400">Race bib verified</p>
                  <p id="checkin-confirm-desc" className="mt-1 text-xs text-[var(--text-secondary)]">Review the details before recording attendance.</p>
                </div>
                <span className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] px-3 py-2 font-mono text-sm font-semibold text-[var(--text-primary)]">
                  #{pendingQrRunner.bibNumber}
                </span>
              </div>

              <div className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] p-4 space-y-2.5">
                <div>
                  <p className="text-base font-semibold text-[var(--text-primary)] break-words">
                    {qrNameParts.isUnnamed ? runnerTimingName(pendingQrRunner) : qrNameParts.formatted || runnerTimingName(pendingQrRunner)}
                  </p>
                  <p className="mt-1 text-xs font-semibold uppercase tracking-wider text-red-700 dark:text-red-400">
                    {pendingQrRunner.distance} &bull; {entryCategoryLabels[entry]}
                  </p>
                </div>
                {!qrNameParts.isUnnamed && (
                  <dl className="grid grid-cols-1 min-[420px]:grid-cols-3 gap-x-4 gap-y-2 pt-2.5 border-t border-[var(--border-default)] text-xs">
                    <div>
                      <dt className="font-semibold uppercase tracking-wider text-[var(--text-secondary)]">Last name</dt>
                      <dd className="mt-0.5 font-semibold text-[var(--text-primary)] break-words">{qrNameParts.lastName || '--'}</dd>
                    </div>
                    <div>
                      <dt className="font-semibold uppercase tracking-wider text-[var(--text-secondary)]">First name</dt>
                      <dd className="mt-0.5 font-semibold text-[var(--text-primary)] break-words">{qrNameParts.firstName || '--'}</dd>
                    </div>
                    <div>
                      <dt className="font-semibold uppercase tracking-wider text-[var(--text-secondary)]">Middle name</dt>
                      <dd className="mt-0.5 font-semibold text-[var(--text-primary)] break-words">{qrNameParts.middleName || '--'}</dd>
                    </div>
                  </dl>
                )}
              </div>

              <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-xs">
                <div><dt className="font-semibold uppercase tracking-wider text-[var(--text-secondary)]">Race bib</dt><dd className="mt-1 font-mono font-semibold text-[var(--text-primary)]">#{pendingQrRunner.bibNumber}</dd></div>
                <div><dt className="font-semibold uppercase tracking-wider text-[var(--text-secondary)]">Category</dt><dd className="mt-1 font-semibold text-[var(--text-primary)]">{entryCategoryLabels[entry]}</dd></div>
                {!isUnnamedFreeSlot(pendingQrRunner) && (
                  <>
                    <div><dt className="font-semibold uppercase tracking-wider text-[var(--text-secondary)]">Gender</dt><dd className="mt-1 font-semibold capitalize text-[var(--text-primary)]">{pendingQrRunner.gender}</dd></div>
                    <div><dt className="font-semibold uppercase tracking-wider text-[var(--text-secondary)]">Age</dt><dd className="mt-1 font-semibold text-[var(--text-primary)]">{pendingQrRunner.ageNotProvided ? 'Not provided' : pendingQrRunner.age}</dd></div>
                  </>
                )}
                {livePendingQrRunner.shirtSize && <div><dt className="font-semibold uppercase tracking-wider text-[var(--text-secondary)]">Shirt size</dt><dd className="mt-1 font-semibold text-[var(--text-primary)]">{livePendingQrRunner.shirtSize}</dd></div>}
                {livePendingQrRunner.chipId && <div><dt className="font-semibold uppercase tracking-wider text-[var(--text-secondary)]">RFID chip</dt><dd className="mt-1 truncate font-mono font-semibold text-[var(--text-primary)]">{livePendingQrRunner.chipId}</dd></div>}
                <div>
                  <dt className="font-semibold uppercase tracking-wider text-[var(--text-secondary)]">Kit claim</dt>
                  <dd className="mt-1 font-semibold text-[var(--text-primary)]">
                    {livePendingQrRunner.kitClaimedAt ? formatClockTime(livePendingQrRunner.kitClaimedAt) : qrKitClaimed ? 'Claimed' : 'Unclaimed'}
                  </dd>
                </div>
              </dl>

              {(pendingQrRunner.teamName || (pendingQrRunner.teamMembers?.length || 0) > 1) && (
                <div className="rounded-xl border border-[var(--border-default)] px-3 py-3 text-xs">
                  <p className="font-semibold uppercase tracking-wider text-[var(--text-secondary)]">Team / members</p>
                  <p className="mt-1 font-semibold text-[var(--text-primary)]">{pendingQrRunner.teamName || pendingQrRunner.teamMembers?.join(' · ')}</p>
                </div>
              )}

              {emergencyContact && (
                <div className="rounded-xl border border-amber-700/30 bg-amber-500/10 px-3 py-3 text-xs">
                  <p className="font-semibold uppercase tracking-wider text-amber-800 dark:text-amber-300">Emergency contact</p>
                  <p className="mt-1 font-semibold text-[var(--text-primary)]">{emergencyContact}</p>
                </div>
              )}

              {alreadyCheckedIn && (
                <p className="rounded-xl border border-amber-700/30 bg-amber-500/10 px-3 py-3 text-xs font-semibold text-amber-800 dark:text-amber-300">
                  This runner is already checked in. You can still update their mandatory gear check below.
                </p>
              )}

              <MandatoryGearPenaltyControl
                idPrefix="checkin-qr-modal"
                checked={pendingQrMissingGear}
                note={pendingQrGearNote}
                penaltyMinutes={pendingQrPenaltyMinutes}
                onCheckedChange={setPendingQrMissingGear}
                onNoteChange={setPendingQrGearNote}
                onPenaltyMinutesChange={setPendingQrPenaltyMinutes}
                disabled={raceCompleted || isSaving}
                compact
              />

              <div className="flex flex-wrap gap-2 pt-2 border-t border-[var(--border-default)]">
                <button
                  type="button"
                  onClick={() => setPendingQrRunner(null)}
                  disabled={isSaving}
                  className="min-h-11 flex-1 rounded-xl border border-[var(--border-default)] px-4 text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-55"
                >
                  {alreadyCheckedIn ? 'Close' : 'Cancel'}
                </button>
                {canManageKits && (isSeparateKitMode || (alreadyCheckedIn && !qrKitClaimed)) && (
                  <button
                    type="button"
                    onClick={() => { void onToggleKitClaim?.(livePendingQrRunner); }}
                    disabled={raceCompleted || isSaving || anyActionBusy}
                    className={`min-h-11 rounded-xl border px-4 text-xs font-semibold uppercase tracking-wider transition-colors inline-flex items-center justify-center gap-1.5 disabled:opacity-55 ${
                      qrKitClaimed
                        ? 'border-emerald-700/40 bg-emerald-500/12 text-emerald-800 hover:bg-emerald-500/20 dark:border-emerald-400/40 dark:text-emerald-300'
                        : 'border-[var(--border-default)] bg-[var(--surface-inset)] text-[var(--text-primary)] hover:border-red-600/50 hover:bg-[var(--surface-hover)]'
                    }`}
                  >
                    <PackageCheck className="w-4 h-4" aria-hidden="true" />
                    <span>{claimingKitBib === livePendingQrRunner.bibNumber ? 'Saving...' : qrKitClaimed ? 'Undo Kit Claim' : 'Claim Kit'}</span>
                  </button>
                )}
                {alreadyCheckedIn && onUpdateGearPenalty ? (
                  <button
                    type="button"
                    onClick={async () => {
                      await onUpdateGearPenalty(
                        livePendingQrRunner,
                        pendingQrMissingGear,
                        pendingQrGearNote,
                        normalizePenaltyMinutes(pendingQrPenaltyMinutes),
                      );
                      setPendingQrRunner(null);
                    }}
                    disabled={raceCompleted || isSaving}
                    className="min-h-11 flex-[1.4] rounded-xl bg-orange-700 hover:bg-orange-600 px-4 text-xs font-semibold uppercase tracking-wider text-white disabled:opacity-55"
                  >
                    Save Gear Flag
                  </button>
                ) : !alreadyCheckedIn ? (
                  <button
                    type="button"
                    onClick={() => { void confirmQrCheckIn(); }}
                    disabled={raceCompleted || isSaving || anyActionBusy}
                    className="min-h-11 flex-[1.4] rounded-xl bg-red-700 hover:bg-red-600 px-4 text-xs font-semibold uppercase tracking-wider text-white disabled:opacity-55"
                  >
                    {checkingBib === livePendingQrRunner.bibNumber
                      ? 'Checking in...'
                      : claimWithCheckIn
                        ? pendingQrMissingGear
                          ? `Check-In + Kit + Flag (+${normalizePenaltyMinutes(pendingQrPenaltyMinutes)}m)`
                          : 'Confirm Check-In + Kit'
                        : pendingQrMissingGear
                          ? `Check-In + Flag (+${normalizePenaltyMinutes(pendingQrPenaltyMinutes)}m)`
                          : 'Confirm Check-In'}
                  </button>
                ) : null}
              </div>
            </div>
          </DialogSurface>
        );
      })()}

      {showStationSettings && onKitModeChange && (
        <DialogSurface
          className="rp-confirm !max-w-lg"
          titleId="checkin-station-settings-title"
          descriptionId="checkin-station-settings-desc"
          onRequestClose={() => setShowStationSettings(false)}
        >
          <div className="space-y-4">
            <div className="flex items-start justify-between gap-3 border-b border-[var(--border-default)] pb-3">
              <div>
                <h3 id="checkin-station-settings-title" className="font-display text-lg font-semibold text-[var(--text-primary)]">
                  Check-In Station Settings
                </h3>
                <p id="checkin-station-settings-desc" className="mt-1 text-xs text-[var(--text-secondary)]">
                  Choose whether kit claiming happens at the check-in desk or at a separate station for this race.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowStationSettings(false)}
                aria-label="Close station settings"
                className="rp-icon-button border border-[var(--border-default)] bg-[var(--surface-inset)] hover:text-[var(--text-primary)]"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>

            <div role="radiogroup" aria-labelledby="checkin-station-settings-title" className="space-y-2.5">
              {([
                {
                  value: 'combined' as const,
                  title: 'Same station (Default)',
                  description: "Check-in also marks the runner's race kit as claimed in one tap.",
                },
                {
                  value: 'separate' as const,
                  title: 'Separate stations',
                  description: 'Show independent Kit claim and Check-in buttons next to each other for separate desks.',
                },
              ]).map((option) => {
                const selected = kitMode === option.value;
                return (
                  <button
                    key={option.value}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    onClick={() => {
                      onKitModeChange(option.value);
                      if (option.value === 'combined' && (statusFilter === 'kit-claimed' || statusFilter === 'kit-unclaimed')) {
                        setStatusFilter('all');
                      }
                    }}
                    className={`w-full min-h-11 rounded-xl border p-3.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400 ${
                      selected
                        ? 'border-red-700 bg-red-500/10'
                        : 'border-[var(--border-default)] bg-[var(--surface-inset)] hover:border-red-600/45 hover:bg-[var(--surface-hover)]'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="space-y-1">
                        <p className="text-sm font-semibold text-[var(--text-primary)]">{option.title}</p>
                        <p className="text-xs text-[var(--text-secondary)]">{option.description}</p>
                      </div>
                      <span
                        aria-hidden="true"
                        className={`mt-0.5 h-5 w-5 shrink-0 rounded-full border flex items-center justify-center ${
                          selected
                            ? 'border-red-700 bg-red-700 text-white'
                            : 'border-[var(--border-default)] bg-[var(--surface-card)]'
                        }`}
                      >
                        {selected && <span className="h-2 w-2 rounded-full bg-white" />}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>

            {!can('roster.kits') && (
              <p className="rounded-xl border border-amber-700/30 bg-amber-500/10 px-3 py-2.5 text-xs text-amber-800 dark:text-amber-300">
                Kit claim actions require kit management permission (roster.kits). Your account currently sees check-in status only.
              </p>
            )}

            <div className="flex justify-end pt-2 border-t border-[var(--border-default)]">
              <button
                type="button"
                onClick={() => setShowStationSettings(false)}
                className="min-h-11 rounded-xl bg-red-700 hover:bg-red-600 px-5 text-xs font-semibold uppercase tracking-wider text-white transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400"
              >
                Done
              </button>
            </div>
          </div>
        </DialogSurface>
      )}

      {gearEditRunner && (
        <DialogSurface
          className="rp-confirm !max-w-lg"
          titleId="checkin-gear-edit-title"
          descriptionId="checkin-gear-edit-desc"
          onRequestClose={() => { if (!savingGearEdit) setGearEditRunner(null); }}
        >
          <div className="space-y-4">
            <div className="space-y-1 border-b border-[var(--border-default)] pb-3">
              <h3 id="checkin-gear-edit-title" className="font-display text-lg font-semibold text-[var(--text-primary)]">
                Mandatory Gear Check: Bib #{gearEditRunner.bibNumber}
              </h3>
              <p id="checkin-gear-edit-desc" className="text-xs text-[var(--text-secondary)]">
                {runnerTimingName(gearEditRunner)} ({gearEditRunner.distance})
              </p>
            </div>
            <MandatoryGearPenaltyControl
              idPrefix="checkin-gear-edit"
              checked={gearEditChecked}
              note={gearEditNote}
              penaltyMinutes={gearEditPenaltyMinutes}
              onCheckedChange={setGearEditChecked}
              onNoteChange={setGearEditNote}
              onPenaltyMinutesChange={setGearEditPenaltyMinutes}
              disabled={raceCompleted || savingGearEdit}
            />
            <div className="flex gap-2 pt-2 border-t border-[var(--border-default)]">
              <button
                type="button"
                disabled={savingGearEdit}
                onClick={() => setGearEditRunner(null)}
                className="min-h-11 flex-1 rounded-xl border border-[var(--border-default)] px-4 text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-55"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={raceCompleted || savingGearEdit}
                onClick={() => { void saveGearEdit(); }}
                className="min-h-11 flex-[1.4] rounded-xl bg-red-700 hover:bg-red-600 px-4 text-xs font-semibold uppercase tracking-wider text-white disabled:opacity-55"
              >
                {savingGearEdit ? 'Saving...' : 'Save Gear Status'}
              </button>
            </div>
          </div>
        </DialogSurface>
      )}
    </div>
  );
}
