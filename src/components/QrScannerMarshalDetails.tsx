import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronDown,
  Cpu,
  HeartPulse,
  PackageCheck,
  Pencil,
  Phone,
  ShieldAlert,
  ShieldCheck,
  Undo2,
  UserPlus,
  X,
} from 'lucide-react';
import {
  DEFAULT_MANDATORY_GEAR_PENALTY_MINUTES,
  MANDATORY_GEAR_PENALTY_PRESET_MINUTES,
  MISSING_GEAR_PRESET_ITEMS,
  normalizePenaltyMinutes,
  penaltySecondsToMinutes,
} from '../lib/penalties';
import {
  buildRecentStationScans,
  buildRunnerSplitNodes,
  countStationScans,
  formatGearPenaltyCompact,
  normalizeMarshalCode,
  resolveMarshalRunnerMeta,
  type MarshalScanEvaluation,
} from '../lib/qrScannerMarshal';
import type { RunnerEditPersistPayload } from '../lib/runnerEdit';
import type {
  Checkpoint,
  ChipRead,
  MandatoryGearPenalty,
  Race,
  RunnerProfile,
} from '../types';
import ManualRunnerPanel from './timing/ManualRunnerPanel';
import { QuickEditRunnerForm } from './timing/QuickEditRunnerForm';
import { FreeSlotName } from './ui/FreeSlotName';

export interface QrScannerMarshalContext {
  race?: Race;
  raceId: string;
  checkpoints: Checkpoint[];
  activeCheckpointId: string;
  onSelectCheckpoint?: (checkpointId: string) => void;
  runners: RunnerProfile[];
  chipReads: ChipRead[];
  gearPenaltiesByBib?: Map<string, MandatoryGearPenalty>;
  pendingScanCount?: number;
  isOnline?: boolean;
  onRetrySync?: () => void;
  raceCompleted?: boolean;
  canUndo?: boolean;
  onUndoRead?: (read: ChipRead) => Promise<void>;
  canEditGearPenalty?: boolean;
  onUpdateGearPenalty?: (
    runner: RunnerProfile,
    enabled: boolean,
    note?: string,
    penaltyMinutes?: number,
  ) => Promise<void>;
  canEditRunner?: boolean;
  canEditBib?: boolean;
  canAdvanceBibCounter?: boolean;
  canAddRunner?: boolean;
  canManageKits?: boolean;
  onToggleKitClaim?: (runner: RunnerProfile) => Promise<void>;
  onPersistRunnerEdit?: (payload: RunnerEditPersistPayload) => Promise<void>;
  onRunnerEditSaved?: (
    payload: RunnerEditPersistPayload,
  ) => Promise<'live' | 'republished' | 'needs-republish'>;
  onPersistRunnerCreate?: (runner: RunnerProfile) => Promise<void>;
  onRecordRunner?: (runner: RunnerProfile) => Promise<boolean>;
}

interface QrScannerMarshalDetailsProps {
  context: QrScannerMarshalContext;
  activeScan: MarshalScanEvaluation | null;
  onSelectRecentRunner: (runner: RunnerProfile, read: ChipRead) => void;
  onClearToStandby: () => void;
  onRunnerCreated?: (runner: RunnerProfile) => void;
  onRunnerUpdated?: (nextBib: string) => void;
}

export default function QrScannerMarshalDetails({
  context,
  activeScan,
  onSelectRecentRunner,
  onClearToStandby,
  onRunnerCreated,
  onRunnerUpdated,
}: QrScannerMarshalDetailsProps) {
  const {
    race,
    checkpoints,
    activeCheckpointId,
    runners,
    chipReads,
    gearPenaltiesByBib,
    raceCompleted = false,
    canUndo = false,
    onUndoRead,
    canEditGearPenalty = false,
    onUpdateGearPenalty,
    canEditRunner = false,
    canEditBib = false,
    canAdvanceBibCounter = false,
    canAddRunner = false,
    canManageKits = false,
    onToggleKitClaim,
    onPersistRunnerEdit,
    onRunnerEditSaved,
    onPersistRunnerCreate,
  } = context;

  const [undoing, setUndoing] = useState(false);
  const [togglingKit, setTogglingKit] = useState(false);
  const [gearDrawerOpen, setGearDrawerOpen] = useState(false);
  const [gearNoteDraft, setGearNoteDraft] = useState('');
  const [gearMinutesDraft, setGearMinutesDraft] = useState<number>(DEFAULT_MANDATORY_GEAR_PENALTY_MINUTES);
  const [savingGear, setSavingGear] = useState(false);
  const [editingRunner, setEditingRunner] = useState<RunnerProfile | null>(null);
  const [assigningSpareBib, setAssigningSpareBib] = useState<string | null>(null);

  const activeCheckpoint = useMemo(
    () => checkpoints.find((cp) => cp.id === activeCheckpointId),
    [checkpoints, activeCheckpointId],
  );
  const activeCheckpointLabel = (activeCheckpoint?.label || 'Checkpoint').trim();

  const stationScanCount = useMemo(
    () => countStationScans(chipReads, activeCheckpointId),
    [chipReads, activeCheckpointId],
  );

  const recentScans = useMemo(
    () => buildRecentStationScans(chipReads, runners, activeCheckpointId, 6),
    [chipReads, runners, activeCheckpointId],
  );

  const liveRunner = useMemo(() => {
    if (!activeScan?.runner) return undefined;
    const bibKey = normalizeMarshalCode(activeScan.runner.bibNumber);
    return (
      runners.find((r) => r.uid === activeScan.runner?.uid)
      ?? runners.find((r) => normalizeMarshalCode(r.bibNumber) === bibKey)
      ?? activeScan.runner
    );
  }, [activeScan, runners]);

  const liveBibKey = liveRunner ? normalizeMarshalCode(liveRunner.bibNumber) : '';
  const liveGearPenalty = liveBibKey ? gearPenaltiesByBib?.get(liveBibKey) : undefined;

  const liveStationRead = useMemo(() => {
    if (!liveBibKey || !activeScan) return undefined;
    const matches = chipReads.filter(
      (read) =>
        read.checkpointId === activeScan.checkpointId
        && normalizeMarshalCode(read.bibNumber) === liveBibKey,
    );
    if (matches.length === 0) return activeScan.priorRead;
    return matches.sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp))[0];
  }, [activeScan, chipReads, liveBibKey]);

  const splitNodes = useMemo(() => {
    if (!liveRunner) return [];
    return buildRunnerSplitNodes({
      checkpoints,
      runner: liveRunner,
      chipReads,
      activeCheckpointId: activeScan?.checkpointId || activeCheckpointId,
    });
  }, [activeCheckpointId, activeScan?.checkpointId, checkpoints, chipReads, liveRunner]);

  const runnerMeta = useMemo(
    () => (liveRunner ? resolveMarshalRunnerMeta(liveRunner) : null),
    [liveRunner],
  );

  const openGearDrawer = () => {
    if (!liveRunner) return;
    setGearNoteDraft(liveGearPenalty?.missingGearNote || '');
    setGearMinutesDraft(
      liveGearPenalty
        ? penaltySecondsToMinutes(liveGearPenalty.penaltySeconds)
        : DEFAULT_MANDATORY_GEAR_PENALTY_MINUTES,
    );
    setGearDrawerOpen((prev) => !prev);
  };

  const togglePresetItem = (item: string) => {
    const existing = gearNoteDraft
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean);
    const exists = existing.some((part) => part.toLowerCase() === item.toLowerCase());
    const next = exists
      ? existing.filter((part) => part.toLowerCase() !== item.toLowerCase())
      : [...existing, item];
    setGearNoteDraft(next.join(', ').slice(0, 120));
  };

  const handleSaveGearPenalty = async (enabled: boolean) => {
    if (!liveRunner || !onUpdateGearPenalty) return;
    setSavingGear(true);
    try {
      await onUpdateGearPenalty(
        liveRunner,
        enabled,
        enabled ? gearNoteDraft.trim() : '',
        normalizePenaltyMinutes(gearMinutesDraft),
      );
      setGearDrawerOpen(false);
    } finally {
      setSavingGear(false);
    }
  };

  const handleUndo = async () => {
    if (!onUndoRead || !liveStationRead) return;
    setUndoing(true);
    try {
      await onUndoRead(liveStationRead);
    } finally {
      setUndoing(false);
    }
  };

  const handleToggleKit = async () => {
    if (!liveRunner || !onToggleKitClaim) return;
    setTogglingKit(true);
    try {
      await onToggleKitClaim(liveRunner);
    } finally {
      setTogglingKit(false);
    }
  };

  // Inline Edit Runner Sheet (reuses QuickEditRunnerForm with real RBAC & persistence)
  if (editingRunner && race) {
    const runnerHasReads = chipReads.some(
      (read) => normalizeMarshalCode(read.bibNumber) === normalizeMarshalCode(editingRunner.bibNumber),
    );
    return (
      <div className="p-3.5 space-y-3 bg-[var(--surface-card)]">
        <div className="flex items-center justify-between gap-2 pb-2 border-b border-[var(--border-default)]">
          <div className="min-w-0">
            <p className="text-xs font-semibold uppercase tracking-wider text-red-600 dark:text-red-400">
              Edit Runner #{editingRunner.bibNumber}
            </p>
            <p className="text-xs text-[var(--text-secondary)] truncate">{editingRunner.fullName}</p>
          </div>
          <button
            type="button"
            onClick={() => setEditingRunner(null)}
            aria-label="Back to scanned runner details"
            className="min-h-11 min-w-11 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] hover:bg-[var(--surface-hover)] text-[var(--text-primary)] inline-flex items-center justify-center shrink-0"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>
        <QuickEditRunnerForm
          race={race}
          runner={editingRunner}
          runnerProfiles={runners}
          hasTimingReads={runnerHasReads}
          canEditProfile={canEditRunner}
          canEditBib={canEditBib}
          canAdvanceBibCounter={canAdvanceBibCounter}
          onPersistUpdate={onPersistRunnerEdit}
          onSaved={async (result) => {
            if (result.payload && onRunnerEditSaved) {
              await onRunnerEditSaved(result.payload);
            }
            setEditingRunner(null);
            onRunnerUpdated?.(result.nextBib);
          }}
          onCancel={() => setEditingRunner(null)}
        />
      </div>
    );
  }

  // Inline Assign Spare Bib Sheet (reuses ManualRunnerPanel pre-filled with scanned bib)
  if (assigningSpareBib && race) {
    return (
      <div className="p-3.5 space-y-3 bg-[var(--surface-card)]">
        <div className="flex items-center justify-between gap-2 pb-2 border-b border-[var(--border-default)]">
          <div className="min-w-0">
            <p className="text-xs font-semibold uppercase tracking-wider text-red-600 dark:text-red-400">
              Assign Spare Bib #{assigningSpareBib}
            </p>
            <p className="text-xs text-[var(--text-secondary)]">
              Register this runner to the race roster, then return to scanning.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setAssigningSpareBib(null)}
            aria-label="Cancel spare bib assignment"
            className="min-h-11 min-w-11 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] hover:bg-[var(--surface-hover)] text-[var(--text-primary)] inline-flex items-center justify-center shrink-0"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>
        <ManualRunnerPanel
          race={race}
          runnerProfiles={runners}
          initialBibNumber={assigningSpareBib}
          onPersistRunnerCreate={onPersistRunnerCreate}
          onRunnerCreated={(created) => {
            setAssigningSpareBib(null);
            onRunnerCreated?.(created);
          }}
        />
      </div>
    );
  }

  // Standby State: Station summary + clickable Recent Scans
  if (!activeScan || activeScan.kind === 'standby') {
    const progressPct = runners.length > 0 ? Math.min(100, Math.round((stationScanCount / runners.length) * 100)) : 0;
    return (
      <div className="p-3.5 space-y-3" data-scanner-state="standby">
        <div className="rounded-2xl border border-[var(--border-default)] bg-[var(--surface-inset)] p-3 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <span className="h-2 w-2 rounded-full bg-emerald-500 shrink-0" aria-hidden="true" />
              <p className="text-xs font-semibold uppercase tracking-wider text-[var(--text-primary)] truncate">
                Standby · {activeCheckpointLabel}
              </p>
            </div>
            <span className="text-xs font-mono font-semibold text-[var(--text-secondary)] tabular-nums shrink-0">
              {stationScanCount} / {runners.length}
            </span>
          </div>
          <div
            role="progressbar"
            aria-valuenow={progressPct}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label={`${activeCheckpointLabel} scan progress`}
            className="h-1.5 rounded-full bg-[var(--border-default)] overflow-hidden"
          >
            <div
              className="h-full rounded-full bg-emerald-600 dark:bg-emerald-500 transition-[width] duration-200"
              style={{ width: `${progressPct}%` }}
            />
          </div>
          <p className="text-xs text-[var(--text-secondary)]">
            Align a runner bib QR inside the square above. Scanned runner details stay anchored here.
          </p>
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2 px-0.5">
            <p className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
              Recent Scans ({activeCheckpointLabel})
            </p>
            {recentScans.length > 0 && (
              <span className="text-xs text-[var(--text-secondary)]">Tap to inspect</span>
            )}
          </div>
          {recentScans.length === 0 ? (
            <div className="rounded-xl border border-dashed border-[var(--border-default)] px-3 py-4 text-center text-xs text-[var(--text-secondary)]">
              No runners recorded at {activeCheckpointLabel} yet.
            </div>
          ) : (
            <ul role="list" className="space-y-1.5">
              {recentScans.map((item) => {
                const penalty = gearPenaltiesByBib?.get(normalizeMarshalCode(item.bibNumber));
                return (
                  <li key={item.read.id}>
                    <button
                      type="button"
                      disabled={!item.runner}
                      onClick={() => {
                        if (item.runner) onSelectRecentRunner(item.runner, item.read);
                      }}
                      className="w-full min-h-11 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] hover:bg-[var(--surface-hover)] hover:border-red-600/40 px-3 py-2 flex items-center justify-between gap-2.5 text-left transition-colors disabled:opacity-70"
                    >
                      <span className="font-mono text-xs font-semibold text-[var(--text-primary)] px-2 py-0.5 rounded-md bg-[var(--surface-card)] border border-[var(--border-default)] shrink-0">
                        #{item.bibNumber}
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="text-xs font-semibold text-[var(--text-primary)] truncate">
                          {item.runnerName}
                        </p>
                        <p className="text-xs text-[var(--text-secondary)] truncate">
                          {item.distanceLabel || 'Runner'}
                          {penalty ? ` · ${formatGearPenaltyCompact(penalty)}` : ''}
                        </p>
                      </div>
                      <span className="font-mono text-xs text-[var(--text-secondary)] tabular-nums shrink-0">
                        {item.formattedTime}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    );
  }

  // Unregistered Spare Bib State (Red Banner + Assign & Edit CTA)
  if (activeScan.kind === 'unregistered' || !liveRunner || !runnerMeta) {
    return (
      <div className="p-3.5 space-y-3" data-scanner-state="unregistered">
        <div className="rounded-2xl border border-red-600/45 bg-[var(--surface-card)] overflow-hidden">
          <div className="px-3.5 py-2.5 bg-red-600/15 dark:bg-red-500/18 border-b border-red-600/30 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0 text-red-700 dark:text-red-300">
              <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span className="text-xs font-mono font-semibold uppercase tracking-wide truncate">
                {activeScan.bannerText}
              </span>
            </div>
            <button
              type="button"
              onClick={onClearToStandby}
              aria-label="Clear unregistered bib alert"
              className="min-h-8 min-w-8 rounded-lg border border-red-600/30 bg-[var(--surface-card)] hover:bg-[var(--surface-hover)] text-red-700 dark:text-red-300 inline-flex items-center justify-center shrink-0"
            >
              <X className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          </div>
          <div className="p-3.5 space-y-3">
            <div className="flex items-center gap-3">
              <span className="rounded-xl border border-red-600/40 bg-red-600/10 px-3 py-2 font-mono text-sm font-semibold text-red-700 dark:text-red-300 shrink-0">
                #{activeScan.bibNumber || 'UNKNOWN'}
              </span>
              <div className="min-w-0">
                <p className="text-sm font-semibold text-[var(--text-primary)]">
                  Unregistered Spare Bib
                </p>
                <p className="text-xs text-[var(--text-secondary)]">
                  No runner profile is linked to this bib yet. No split time was recorded.
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2 pt-1">
              <button
                type="button"
                onClick={onClearToStandby}
                className="min-h-11 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] hover:bg-[var(--surface-hover)] px-3.5 text-xs font-semibold text-[var(--text-primary)] transition-colors"
              >
                Standby
              </button>
              {canAddRunner && race ? (
                <button
                  type="button"
                  onClick={() => setAssigningSpareBib(activeScan.bibNumber)}
                  className="min-h-11 flex-1 rounded-xl bg-red-600 hover:bg-red-700 px-4 text-xs font-semibold text-white inline-flex items-center justify-center gap-2 transition-colors"
                >
                  <UserPlus className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span className="truncate">Assign &amp; Edit Bib #{activeScan.bibNumber}</span>
                  <ArrowRight className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                </button>
              ) : (
                <p className="flex-1 text-xs text-[var(--text-secondary)]">
                  Contact Race Control to register Bib #{activeScan.bibNumber}.
                </p>
              )}
            </div>
          </div>
        </div>
      </div>
    );
  }

  // Matched Runner State (Recorded / Duplicate Cooldown / Missing Start / Missing Gear)
  const effectiveTone: 'emerald' | 'amber' | 'crimson' =
    activeScan.kind === 'duplicate-cooldown' || activeScan.kind === 'missing-start'
      ? 'amber'
      : liveGearPenalty || activeScan.kind === 'missing-gear'
        ? 'crimson'
        : 'emerald';

  const bannerClasses =
    effectiveTone === 'amber'
      ? 'bg-amber-500/15 dark:bg-amber-500/18 border-amber-600/35 text-amber-900 dark:text-amber-300'
      : effectiveTone === 'crimson'
        ? 'bg-red-600/15 dark:bg-red-500/18 border-red-600/35 text-red-800 dark:text-red-300'
        : 'bg-emerald-500/15 dark:bg-emerald-500/18 border-emerald-600/35 text-emerald-800 dark:text-emerald-300';

  const cardBorderClass =
    effectiveTone === 'amber'
      ? 'border-amber-600/40 dark:border-amber-400/35'
      : effectiveTone === 'crimson'
        ? 'border-red-600/45 dark:border-red-500/40'
        : 'border-emerald-700/30 dark:border-emerald-500/30';

  const showUndoButton =
    Boolean(canUndo && onUndoRead && liveStationRead && !raceCompleted)
    && activeScan.kind !== 'duplicate-cooldown';

  const penaltyMinutes = liveGearPenalty
    ? penaltySecondsToMinutes(liveGearPenalty.penaltySeconds)
    : DEFAULT_MANDATORY_GEAR_PENALTY_MINUTES;

  return (
    <div className="p-2.5 space-y-2" data-scanner-state={activeScan.kind}>
      <div className={`rounded-2xl border ${cardBorderClass} bg-[var(--surface-card)] overflow-hidden`}>
        {/* Status Banner Bar */}
        <div className={`px-3 py-1.5 border-b flex items-center justify-between gap-2 ${bannerClasses}`}>
          <div className="flex items-center gap-1.5 min-w-0">
            {effectiveTone === 'amber' ? (
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            ) : effectiveTone === 'crimson' ? (
              <ShieldAlert className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            ) : (
              <Check className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            )}
            <span className="text-[11px] font-mono font-semibold uppercase tracking-tight truncate">
              {activeScan.bannerText}
            </span>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {showUndoButton && (
              <button
                type="button"
                disabled={undoing}
                onClick={() => { void handleUndo(); }}
                className="min-h-8 rounded-lg border border-current/25 bg-[var(--surface-card)]/90 hover:bg-[var(--surface-hover)] px-2.5 text-xs font-semibold text-[var(--text-primary)] inline-flex items-center gap-1 transition-colors disabled:opacity-55"
              >
                <Undo2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>{undoing ? 'Undoing...' : 'Undo'}</span>
              </button>
            )}
            <button
              type="button"
              onClick={onClearToStandby}
              aria-label="Clear runner details to standby"
              className="min-h-8 min-w-8 rounded-lg border border-current/20 bg-[var(--surface-card)]/75 hover:bg-[var(--surface-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center justify-center transition-colors"
            >
              <X className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Runner Details Body */}
        <div className="p-2.5 space-y-2">
          {/* Identity Header */}
          <div className="flex items-center gap-2.5">
            <span className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] px-2.5 py-1.5 font-mono text-sm font-semibold text-[var(--text-primary)] tabular-nums shrink-0">
              #{liveRunner.bibNumber}
            </span>
            <div className="min-w-0 flex-1">
              <div className="text-sm font-display font-semibold uppercase tracking-tight text-[var(--text-primary)] truncate">
                <FreeSlotName runner={liveRunner} nameClassName="text-sm font-display font-semibold uppercase tracking-tight text-[var(--text-primary)] truncate" />
              </div>
              <p className="text-xs text-[var(--text-secondary)] truncate">
                {runnerMeta.subtitle}
              </p>
            </div>
            <span className="rounded-lg border border-red-600/35 bg-red-600/12 px-2 py-1 text-xs font-semibold uppercase tracking-wider text-red-700 dark:text-red-300 shrink-0">
              {runnerMeta.distanceBadge}
            </span>
          </div>

          {/* 2x2 High-Density Telemetry Grid */}
          <div className="grid grid-cols-2 gap-1.5">
            {/* Mandatory Gear */}
            <div
              className={`rounded-xl border px-2.5 py-1.5 min-w-0 ${
                liveGearPenalty
                  ? 'border-red-600/45 bg-red-600/10 dark:border-red-500/45 dark:bg-red-500/12'
                  : 'border-[var(--border-default)] bg-[var(--surface-inset)]'
              }`}
            >
              <p className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                Mandatory Gear
              </p>
              <p
                className={`mt-0.5 text-xs font-semibold flex items-center gap-1.5 min-w-0 ${
                  liveGearPenalty
                    ? 'text-red-700 dark:text-red-300'
                    : 'text-emerald-700 dark:text-emerald-400'
                }`}
              >
                {liveGearPenalty ? (
                  <ShieldAlert className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                ) : (
                  <ShieldCheck className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                )}
                <span className="truncate">
                  {liveGearPenalty
                    ? formatGearPenaltyCompact(liveGearPenalty)
                    : 'Gear Checked'}
                </span>
              </p>
            </div>

            {/* Chip & Waiver */}
            <div className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] px-2.5 py-1.5 min-w-0">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                Chip &amp; Waiver
              </p>
              <p className="mt-0.5 text-xs font-semibold text-[var(--text-primary)] flex items-center gap-1.5 min-w-0">
                <Cpu
                  className={`w-3.5 h-3.5 shrink-0 ${
                    runnerMeta.chipVerified
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : 'text-[var(--text-secondary)]'
                  }`}
                  aria-hidden="true"
                />
                <span className="truncate">
                  {runnerMeta.chipSummary} · {runnerMeta.waiverSummary}
                </span>
              </p>
            </div>

            {/* Medical Alert */}
            <div
              className={`rounded-xl border px-2.5 py-1.5 min-w-0 ${
                runnerMeta.hasMedicalAlert
                  ? 'border-amber-600/45 bg-amber-500/12 dark:border-amber-400/40 dark:bg-amber-500/14'
                  : 'border-[var(--border-default)] bg-[var(--surface-inset)]'
              }`}
            >
              <p
                className={`text-[10px] font-semibold uppercase tracking-wider ${
                  runnerMeta.hasMedicalAlert
                    ? 'text-amber-800 dark:text-amber-300'
                    : 'text-[var(--text-secondary)]'
                }`}
              >
                Medical Alert
              </p>
              <p
                className={`mt-0.5 text-xs font-semibold flex items-center gap-1.5 min-w-0 ${
                  runnerMeta.hasMedicalAlert
                    ? 'text-amber-900 dark:text-amber-200'
                    : 'text-[var(--text-secondary)]'
                }`}
              >
                <HeartPulse className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span className="truncate">{runnerMeta.medicalText}</span>
              </p>
            </div>

            {/* Emergency (ICE) */}
            <div className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] px-2.5 py-1.5 min-w-0">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                Emergency (ICE)
              </p>
              {runnerMeta.icePhone ? (
                <a
                  href={`tel:${runnerMeta.icePhone.replace(/[^+\d]/g, '')}`}
                  className="mt-0.5 text-xs font-semibold text-[var(--text-primary)] hover:text-red-600 dark:hover:text-red-400 flex items-center gap-1.5 min-w-0"
                >
                  <Phone className="w-3.5 h-3.5 shrink-0 text-red-600 dark:text-red-400" aria-hidden="true" />
                  <span className="truncate">{runnerMeta.iceText}</span>
                </a>
              ) : (
                <p className="mt-0.5 text-xs font-semibold text-[var(--text-secondary)] flex items-center gap-1.5 min-w-0">
                  <Phone className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span className="truncate">{runnerMeta.iceText}</span>
                </p>
              )}
            </div>
          </div>

          {/* Horizontal Checkpoint Splits Bar */}
          {splitNodes.length > 0 && (
            <div
              role="region"
              aria-label="Checkpoint splits"
              tabIndex={0}
              className="flex items-stretch gap-1.5 overflow-x-auto pb-0.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500 rounded-xl"
            >
              {splitNodes.map((node) => {
                const nodeToneClass =
                  node.status === 'completed'
                    ? 'border-emerald-700/40 bg-emerald-500/12 text-emerald-800 dark:border-emerald-500/40 dark:bg-emerald-500/14 dark:text-emerald-300'
                    : node.status === 'missing'
                      ? 'border-amber-600/50 bg-amber-500/15 text-amber-900 dark:border-amber-400/50 dark:bg-amber-500/18 dark:text-amber-300'
                      : 'border-[var(--border-default)] bg-[var(--surface-inset)] text-[var(--text-secondary)]';
                return (
                  <div
                    key={node.checkpointId}
                    data-split-status={node.status}
                    className={`flex-1 min-w-[74px] rounded-xl border px-1.5 py-1.5 text-center ${nodeToneClass}`}
                  >
                    <p className="text-[10px] font-semibold uppercase tracking-tight truncate flex items-center justify-center gap-0.5">
                      {node.status === 'completed' && (
                        <CheckCircle2 className="w-2.5 h-2.5 shrink-0" aria-hidden="true" />
                      )}
                      {node.status === 'missing' && (
                        <AlertTriangle className="w-2.5 h-2.5 shrink-0" aria-hidden="true" />
                      )}
                      <span className="truncate">{node.shortLabel}</span>
                    </p>
                    <p className="mt-0.5 font-mono text-[10px] font-semibold tabular-nums truncate">
                      {node.status === 'completed'
                        ? node.formattedTime
                        : node.status === 'missing'
                          ? 'Missing'
                          : '-'}
                    </p>
                  </div>
                );
              })}
            </div>
          )}

          {/* Native Collapsible More Details Accordion */}
          <details className="rp-qr-accordion rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)]">
            <summary className="min-h-10 px-3 py-1.5 flex items-center justify-between gap-2 cursor-pointer text-xs font-semibold text-[var(--text-primary)] select-none">
              <span className="truncate">More Details (RFID Hex, Shirt Size, Notes)</span>
              <ChevronDown
                className="rp-qr-accordion-chevron w-4 h-4 shrink-0 text-[var(--text-secondary)]"
                aria-hidden="true"
              />
            </summary>
            <div className="px-3 pb-3 pt-2 border-t border-[var(--border-default)] space-y-2.5 text-xs">
              <dl className="grid grid-cols-2 gap-x-3 gap-y-2">
                <div className="col-span-2">
                  <dt className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                    RFID Hex
                  </dt>
                  <dd className="mt-0.5 font-mono font-semibold text-[var(--text-primary)] break-all">
                    {runnerMeta.rfidHex}
                  </dd>
                </div>
                <div>
                  <dt className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                    Shirt Size
                  </dt>
                  <dd className="mt-0.5 font-semibold text-[var(--text-primary)]">
                    {runnerMeta.shirtSize}
                  </dd>
                </div>
                <div>
                  <dt className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                    Payment
                  </dt>
                  <dd className="mt-0.5 font-semibold text-[var(--text-primary)]">
                    {runnerMeta.paymentSummary}
                  </dd>
                </div>
                <div className="col-span-2 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <dt className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                      Race Kit
                    </dt>
                    <dd className="mt-0.5 font-semibold text-[var(--text-primary)]">
                      {runnerMeta.kitSummary}
                    </dd>
                  </div>
                  {canManageKits && onToggleKitClaim && !raceCompleted && (
                    <button
                      type="button"
                      disabled={togglingKit}
                      onClick={() => { void handleToggleKit(); }}
                      className="min-h-10 rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] hover:border-red-600/50 px-3 text-xs font-semibold text-[var(--text-primary)] inline-flex items-center gap-1.5 shrink-0 disabled:opacity-55"
                    >
                      <PackageCheck className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                      <span>
                        {togglingKit
                          ? 'Saving...'
                          : runnerMeta.kitClaimed
                            ? 'Undo Kit'
                            : 'Claim Kit'}
                      </span>
                    </button>
                  )}
                </div>
                {runnerMeta.teamSummary && (
                  <div className="col-span-2">
                    <dt className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                      Team / Club
                    </dt>
                    <dd className="mt-0.5 font-semibold text-[var(--text-primary)]">
                      {runnerMeta.teamSummary}
                    </dd>
                  </div>
                )}
                {liveGearPenalty?.missingGearNote && (
                  <div className="col-span-2">
                    <dt className="text-[11px] font-semibold uppercase tracking-wider text-red-700 dark:text-red-300">
                      Missing Gear Note
                    </dt>
                    <dd className="mt-0.5 font-semibold text-[var(--text-primary)]">
                      {liveGearPenalty.missingGearNote}
                    </dd>
                  </div>
                )}
              </dl>
            </div>
          </details>

          {/* Compact Inline Gear Penalty Drawer */}
          {gearDrawerOpen && canEditGearPenalty && onUpdateGearPenalty && !raceCompleted && (
            <div className="rounded-xl border border-red-600/35 bg-red-600/8 dark:bg-red-500/10 p-3 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-semibold uppercase tracking-wider text-red-700 dark:text-red-300">
                  Mandatory Gear Penalty
                </p>
                <button
                  type="button"
                  onClick={() => setGearDrawerOpen(false)}
                  aria-label="Close gear penalty options"
                  className="min-h-8 min-w-8 rounded-lg border border-[var(--border-default)] bg-[var(--surface-card)] text-[var(--text-secondary)] inline-flex items-center justify-center"
                >
                  <X className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
              </div>
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="Penalty minutes">
                {MANDATORY_GEAR_PENALTY_PRESET_MINUTES.map((mins) => {
                  const selected = gearMinutesDraft === mins;
                  return (
                    <button
                      key={mins}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => setGearMinutesDraft(mins)}
                      className={`min-h-9 rounded-lg border px-2.5 text-xs font-mono font-semibold transition-colors ${
                        selected
                          ? 'border-red-600 bg-red-600 text-white'
                          : 'border-[var(--border-default)] bg-[var(--surface-card)] text-[var(--text-primary)]'
                      }`}
                    >
                      +{mins}m
                    </button>
                  );
                })}
              </div>
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="Missing gear items">
                {MISSING_GEAR_PRESET_ITEMS.map((item) => {
                  const active = gearNoteDraft
                    .split(',')
                    .map((p) => p.trim().toLowerCase())
                    .includes(item.toLowerCase());
                  return (
                    <button
                      key={item}
                      type="button"
                      aria-pressed={active}
                      onClick={() => togglePresetItem(item)}
                      className={`min-h-9 rounded-lg border px-2.5 text-xs font-semibold transition-colors ${
                        active
                          ? 'border-red-600 bg-red-600 text-white'
                          : 'border-[var(--border-default)] bg-[var(--surface-card)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      {item}
                    </button>
                  );
                })}
              </div>
              <input
                type="text"
                maxLength={120}
                value={gearNoteDraft}
                onChange={(e) => setGearNoteDraft(e.target.value)}
                placeholder="Missing gear note (e.g., No Headlamp)"
                aria-label="Missing gear note"
                className="w-full min-h-10 rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] px-3 py-1.5 text-xs font-semibold text-[var(--text-primary)] placeholder-[var(--text-secondary)] focus:outline-none focus:ring-2 focus:ring-red-500/60"
              />
              <div className="flex items-center gap-2">
                {liveGearPenalty && (
                  <button
                    type="button"
                    disabled={savingGear}
                    onClick={() => { void handleSaveGearPenalty(false); }}
                    className="min-h-10 rounded-xl border border-emerald-700/40 bg-emerald-500/12 hover:bg-emerald-600 hover:text-white px-3 text-xs font-semibold text-emerald-800 dark:text-emerald-300 transition-colors disabled:opacity-55"
                  >
                    Clear Flag
                  </button>
                )}
                <button
                  type="button"
                  disabled={savingGear}
                  onClick={() => { void handleSaveGearPenalty(true); }}
                  className="min-h-10 flex-1 rounded-xl bg-red-600 hover:bg-red-700 px-3 text-xs font-semibold text-white transition-colors disabled:opacity-55"
                >
                  {savingGear ? 'Saving...' : `Apply +${gearMinutesDraft}m Penalty`}
                </button>
              </div>
            </div>
          )}

          {/* Action Row */}
          <div className="flex items-center gap-2 pt-0.5">
            {canEditGearPenalty && onUpdateGearPenalty && !raceCompleted && (
              <button
                type="button"
                aria-expanded={gearDrawerOpen}
                onClick={openGearDrawer}
                className={`min-h-11 rounded-xl border px-3 text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors shrink-0 ${
                  liveGearPenalty
                    ? 'border-red-600/50 bg-red-600/12 text-red-700 dark:text-red-300 hover:bg-red-600/20'
                    : 'border-[var(--border-default)] bg-[var(--surface-inset)] text-[var(--text-primary)] hover:border-red-600/45 hover:bg-[var(--surface-hover)]'
                }`}
              >
                <ShieldAlert className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>{liveGearPenalty ? `+${penaltyMinutes}m Flagged` : '+30m No Gear'}</span>
              </button>
            )}

            {canEditRunner && race ? (
              <button
                type="button"
                onClick={() => setEditingRunner(liveRunner)}
                className="min-h-11 flex-1 rounded-xl bg-red-600 hover:bg-red-700 px-4 text-xs font-semibold text-white inline-flex items-center justify-center gap-2 transition-colors"
              >
                <Pencil className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>Edit Runner</span>
                <ArrowRight className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              </button>
            ) : (
              <button
                type="button"
                onClick={onClearToStandby}
                className="min-h-11 flex-1 rounded-xl bg-red-600 hover:bg-red-700 px-4 text-xs font-semibold text-white inline-flex items-center justify-center gap-2 transition-colors"
              >
                <span>Ready for Next Scan</span>
                <ArrowRight className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
