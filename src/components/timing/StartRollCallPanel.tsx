import { useMemo, useState } from 'react';
import { deleteField, doc, updateDoc } from 'firebase/firestore';
import { RefreshCw, ListChecks, CheckCircle2, Circle, PlayCircle, RotateCcw, Search, AlertTriangle, ShieldCheck, History, CalendarClock, Radio, Settings2 } from 'lucide-react';
import { db } from '../../firebase';
import { authenticatedFetch, useAccess } from '../../lib/access';
import { formatClockTime, formatDateTime } from '../../lib/preciseTime';
import { runnerWaveLabel } from '../../lib/raceEntry';
import { isRunnerEligibleForCorralGunStart } from '../../lib/corralGunStart';
import { getRunnerCourseStatus } from '../../lib/courseTracking';
import { deriveEffectiveGunStartTime, formatCountdownClock } from '../../lib/gunStartClock';
import { DEFAULT_RFID_AUTO_ARM_LEAD_MS, resolveWaveTimingSettings } from '../../lib/rfidAutoArm';
import { getCheckpointByType, getWaveStartTime } from '../../lib/timing';
import { ChipRead, Race, RunnerProfile, RunnerResult, WaveTimingSettings } from '../../types';
import { useFeedback } from '../ui/FeedbackProvider';
import { FreeSlotName } from '../ui/FreeSlotName';
import { Select } from '../ui/Select';
import { LiveClock, normalizeScanValue, runnerTimingName, toLocalDateTimeInputValue, useNow } from './timingConsoleHelpers';

interface StartRollCallPanelProps {
  race: Race;
  runnerProfiles: RunnerProfile[];
  chipReads: ChipRead[];
  results?: RunnerResult[];
  startCheckpointId?: string;
  startCheckpointIds?: string[];
  checkInCheckpointId?: string;
  autoArmRfidOnGunStart?: boolean;
  onToggleAutoArmRfid?: (enabled: boolean) => void;
  autoArmStatusText?: string;
  onOpenStartScanner: (distance: string, startedAt?: string, options?: { stayOnRollCall?: boolean }) => void;
  onWaveUpdate?: (distance: string, action: 'start' | 'reset', startedAt?: string) => void;
  onSaveWaveTimingSettings?: (waveKey: string, settings: WaveTimingSettings) => Promise<void> | void;
  onRecoverStartWindow?: (distance: string, waveStartIso: string) => Promise<void>;
  onManualStartCorral?: (options: {
    distanceWave?: string;
    targetBibs?: string[];
    allowPending?: boolean;
  }) => Promise<{ startedCount: number; skippedAlreadyStarted: number; skippedNoGunTime: number }>;
}

type StartChecklistStatusFilter = 'all' | 'started' | 'finished' | 'corral' | 'pending';

// Roster checklist for the gun start: tracks start mat scans, pre-start corral
// check-ins, and downstream course splits so missed starts can be spotted and
// replayed from the local RFID WAL at a glance.
export function StartRollCallPanel({
  race,
  runnerProfiles,
  chipReads,
  results,
  startCheckpointId,
  startCheckpointIds,
  checkInCheckpointId,
  autoArmRfidOnGunStart = true,
  onToggleAutoArmRfid,
  autoArmStatusText,
  onOpenStartScanner,
  onWaveUpdate,
  onSaveWaveTimingSettings,
  onRecoverStartWindow,
  onManualStartCorral,
}: StartRollCallPanelProps) {
  const { can } = useAccess();
  const { confirm, notify } = useFeedback();
  const nowMs = useNow(250);
  const [settingDistance, setSettingDistance] = useState<string | null>(null);
  const [recoveringDistance, setRecoveringDistance] = useState<string | null>(null);
  const [startingRunnerBib, setStartingRunnerBib] = useState<string | null>(null);
  const [startingCorralWave, setStartingCorralWave] = useState<string | null>(null);
  const [editingGunTimeDistance, setEditingGunTimeDistance] = useState<string | null>(null);
  const [gunTimeInput, setGunTimeInput] = useState('');
  const [settingsWaveKey, setSettingsWaveKey] = useState<string | null>(null);
  const [waveSettingsDraft, setWaveSettingsDraft] = useState<WaveTimingSettings | null>(null);
  const [savingWaveSettings, setSavingWaveSettings] = useState(false);
  const [rollCallSearch, setRollCallSearch] = useState('');
  const [rollCallDistanceFilter, setRollCallDistanceFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState<StartChecklistStatusFilter>('all');

  const resolvedStartIds = useMemo(() => {
    const ids = startCheckpointIds && startCheckpointIds.length > 0
      ? startCheckpointIds
      : startCheckpointId
        ? [startCheckpointId]
        : [];
    return new Set(ids);
  }, [startCheckpointId, startCheckpointIds]);

  const resultByBib = useMemo(() => {
    const map = new Map<string, RunnerResult>();
    for (const r of results || []) {
      map.set(normalizeScanValue(r.bibNumber), r);
    }
    return map;
  }, [results]);

  const fallbackStartedBibs = useMemo(() => {
    if (resolvedStartIds.size === 0) return new Set<string>();
    const set = new Set<string>();
    for (const read of chipReads) {
      if (resolvedStartIds.has(read.checkpointId)) {
        set.add(normalizeScanValue(read.bibNumber));
      }
    }
    return set;
  }, [chipReads, resolvedStartIds]);

  const fallbackCheckedInBibs = useMemo(() => {
    if (!checkInCheckpointId) return new Set<string>();
    const set = new Set<string>();
    for (const read of chipReads) {
      if (read.checkpointId === checkInCheckpointId) {
        set.add(normalizeScanValue(read.bibNumber));
      }
    }
    return set;
  }, [chipReads, checkInCheckpointId]);

  const finishCheckpointId = useMemo(() => {
    const ordered = [...(race.checkpoints || [])].sort((a, b) => a.order - b.order);
    return getCheckpointByType(ordered, 'finish')?.id ?? ordered.at(-1)?.id;
  }, [race.checkpoints]);

  const getRunnerStartStatus = (runner: RunnerProfile): NonNullable<RunnerResult['startStatus']> => {
    const bibKey = normalizeScanValue(runner.bibNumber);
    const computed = resultByBib.get(bibKey);
    if (computed?.startStatus) return computed.startStatus;
    if (fallbackStartedBibs.has(bibKey)) return 'scanned';
    if (fallbackCheckedInBibs.has(bibKey)) return 'corral-fallback';
    return 'pending';
  };

  const getRunnerCourse = (runner: RunnerProfile) => {
    const bibKey = normalizeScanValue(runner.bibNumber);
    const computed = resultByBib.get(bibKey);
    if (computed) return getRunnerCourseStatus(computed, finishCheckpointId);
    if (fallbackStartedBibs.has(bibKey)) return 'on-course' as const;
    if (fallbackCheckedInBibs.has(bibKey)) return 'in-corral' as const;
    return 'pending' as const;
  };

  // Free Slots must leave with their matching entry-category wave.  Grouping
  // by the timing wave (rather than display division) prevents a separate
  // Free Slots gun-start button and makes all runners share one official time.
  const distanceGroups = useMemo(() => {
    const groups = new Map<string, RunnerProfile[]>();
    runnerProfiles.forEach((runner) => {
      const wave = runnerWaveLabel(runner);
      const runners = groups.get(wave) || [];
      runners.push(runner);
      groups.set(wave, runners);
    });
    return Array.from(groups.entries())
      .map(([distance, runners]) => ({
        distance,
        runners: runners.sort((a, b) => a.bibNumber.localeCompare(b.bibNumber, undefined, { numeric: true })),
      }))
      .sort((a, b) => a.distance.localeCompare(b.distance, undefined, { numeric: true }));
  }, [runnerProfiles]);
  const canManualStart = Boolean(
    onManualStartCorral
    && can('timing.scan')
    && can('timing.manual')
    && !race.completedAt
    && resolvedStartIds.size > 0,
  );
  const eligibleCorralByDistance = useMemo(() => {
    const map = new Map<string, RunnerProfile[]>();
    for (const group of distanceGroups) {
      const eligible: RunnerProfile[] = [];
      for (const runner of group.runners) {
        const bibKey = normalizeScanValue(runner.bibNumber);
        const status = getRunnerStartStatus(runner);
        const courseStatus = getRunnerCourse(runner);
        const isDisqualified = Boolean(resultByBib.get(bibKey)?.disqualified) || courseStatus === 'disqualified';
        if (courseStatus !== 'finished' && isRunnerEligibleForCorralGunStart(runner, status, isDisqualified)) {
          eligible.push(runner);
        }
      }
      map.set(group.distance, eligible);
    }
    return map;
  }, [distanceGroups, resultByBib, fallbackStartedBibs, fallbackCheckedInBibs, finishCheckpointId]);
  const summaryCounts = useMemo(() => {
    let scanned = 0;
    let finished = 0;
    let flaggedFinished = 0;
    let corral = 0;
    let courseFallback = 0;
    for (const runner of runnerProfiles) {
      const bibKey = normalizeScanValue(runner.bibNumber);
      const computed = resultByBib.get(bibKey);
      const startStatus = getRunnerStartStatus(runner);
      const courseStatus = getRunnerCourse(runner);
      if (courseStatus === 'finished') {
        finished += 1;
        if (computed?.missingStartScan) flaggedFinished += 1;
        if (startStatus === 'scanned') scanned += 1;
      } else if (courseStatus === 'on-course') {
        if (startStatus === 'scanned') scanned += 1;
        else if (startStatus === 'course-fallback') courseFallback += 1;
      } else if (courseStatus === 'in-corral') {
        corral += 1;
      }
    }
    return { scanned, finished, flaggedFinished, corral, courseFallback };
  }, [runnerProfiles, resultByBib, fallbackStartedBibs, fallbackCheckedInBibs, finishCheckpointId]);

  const scopedChecklistStats = useMemo(() => {
    const scopedGroups = distanceGroups.filter(
      (group) => rollCallDistanceFilter === 'all' || group.distance === rollCallDistanceFilter,
    );
    let total = 0;
    let started = 0;
    let finished = 0;
    let corral = 0;
    let pending = 0;
    for (const group of scopedGroups) {
      for (const r of group.runners) {
        total += 1;
        const courseStatus = getRunnerCourse(r);
        if (courseStatus === 'finished') {
          started += 1;
          finished += 1;
        } else if (courseStatus === 'on-course') {
          started += 1;
        } else if (courseStatus === 'in-corral') {
          corral += 1;
        } else if (courseStatus === 'pending') {
          pending += 1;
        }
      }
    }
    return { total, started, finished, corral, pending };
  }, [distanceGroups, rollCallDistanceFilter, resultByBib, fallbackStartedBibs, fallbackCheckedInBibs, finishCheckpointId]);

  const visibleChecklistGroups = useMemo(() => {
    const term = rollCallSearch.trim().toUpperCase().replace(/^#/, '');
    return distanceGroups
      .filter((group) => rollCallDistanceFilter === 'all' || group.distance === rollCallDistanceFilter)
      .map((group) => {
        let groupStarted = 0;
        let groupFinished = 0;
        const corralRunners: RunnerProfile[] = [];
        for (const r of group.runners) {
          const courseStatus = getRunnerCourse(r);
          if (courseStatus === 'finished') {
            groupStarted += 1;
            groupFinished += 1;
          } else if (courseStatus === 'on-course') {
            groupStarted += 1;
          } else if (courseStatus === 'in-corral') {
            corralRunners.push(r);
          }
        }
        const filteredRunners = group.runners.filter((r) => {
          const matchesSearch = !term
            || r.bibNumber.toUpperCase().includes(term)
            || runnerTimingName(r).toUpperCase().includes(term);
          if (!matchesSearch) return false;
          if (statusFilter === 'all') return true;
          const courseStatus = getRunnerCourse(r);
          if (statusFilter === 'started') return courseStatus === 'on-course' || courseStatus === 'finished';
          if (statusFilter === 'finished') return courseStatus === 'finished';
          if (statusFilter === 'corral') return courseStatus === 'in-corral';
          return courseStatus === 'pending';
        });
        return {
          distance: group.distance,
          totalCount: group.runners.length,
          groupStarted,
          groupFinished,
          corralRunners,
          runners: filteredRunners,
        };
      })
      .filter((group) => group.runners.length > 0);
  }, [distanceGroups, rollCallDistanceFilter, rollCallSearch, statusFilter, resultByBib, fallbackStartedBibs, fallbackCheckedInBibs, finishCheckpointId]);

  const persistWaveAction = async (
    distance: string,
    action: 'start' | 'reset',
    startedAt?: string,
    skipOptimisticUpdate = false,
  ) => {
    if (!skipOptimisticUpdate) {
      onWaveUpdate?.(distance, action, startedAt);
    }
    void authenticatedFetch('/api/wave-starts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ raceId: race.id, distance, action, ...(startedAt ? { startedAt } : {}) }),
    }).catch(() => undefined);

    const raceRef = doc(db, 'races', race.id);
    const waveStartTimes = { ...(race.waveStartTimes || {}) };
    if (action === 'start' && startedAt) {
      waveStartTimes[distance] = startedAt;
      delete waveStartTimes[`${distance} Free Slots`];
      const nextEarliestGun = deriveEffectiveGunStartTime(waveStartTimes);
      const needsGunStart = !race.gunStartTime || race.gunStartTime.trim() === '';
      await updateDoc(raceRef, {
        waveStartTimes,
        ...(needsGunStart ? { gunStartTime: nextEarliestGun || startedAt } : {}),
      });
    } else {
      delete waveStartTimes[distance];
      delete waveStartTimes[`${distance} Free Slots`];
      const nextEarliestGun = deriveEffectiveGunStartTime(waveStartTimes);
      await updateDoc(raceRef, {
        waveStartTimes,
        ...(nextEarliestGun ? { gunStartTime: nextEarliestGun } : { gunStartTime: deleteField() }),
      });
    }
  };

  const handleStartWave = async (distance: string, leadDelayMs = 0) => {
    if (race.completedAt) {
      notify({
        tone: 'info',
        title: 'Race timing is closed',
        message: 'Reopen timing before starting another wave.',
      });
      return;
    }
    setSettingDistance(distance);
    const startedAt = new Date(Date.now() + Math.max(0, leadDelayMs)).toISOString();
    onWaveUpdate?.(distance, 'start', startedAt);
    if (autoArmRfidOnGunStart) {
      onOpenStartScanner(distance, startedAt, { stayOnRollCall: leadDelayMs > 0 });
    }
    try {
      await persistWaveAction(distance, 'start', startedAt, true);
      if (leadDelayMs > 0) {
        notify({
          tone: 'success',
          title: `${distance} 5s countdown started`,
          message: autoArmRfidOnGunStart
            ? `Start RFID armed early (T-5s). Gun fires at ${formatClockTime(startedAt).slice(0, 8)}.`
            : `Gun fires at ${formatClockTime(startedAt).slice(0, 8)}.`,
        });
      }
    } catch (err: any) {
      if (typeof navigator !== 'undefined' && !navigator.onLine) return;
      notify({ tone: 'error', title: 'Start wave failed', message: err.message || `Failed to start the ${distance} clock.` });
    } finally {
      setSettingDistance(null);
    }
  };

  const handleRecoverWindow = async (distance: string, waveStartIso: string) => {
    if (!onRecoverStartWindow || recoveringDistance) return;
    setRecoveringDistance(distance);
    try {
      await onRecoverStartWindow(distance, waveStartIso);
    } finally {
      setRecoveringDistance(null);
    }
  };

  const handleManualStartRunner = async (runner: RunnerProfile, distance: string, waveStartTime?: string) => {
    if (!canManualStart || !onManualStartCorral || !waveStartTime || startingRunnerBib !== null || startingCorralWave !== null) {
      return;
    }
    setStartingRunnerBib(runner.bibNumber);
    try {
      await onManualStartCorral({ distanceWave: distance, targetBibs: [runner.bibNumber], allowPending: true });
    } finally {
      setStartingRunnerBib(null);
    }
  };

  const handleManualStartWaveCorral = async (distance: string, eligibleCount: number, waveStartTime?: string) => {
    if (!canManualStart || !onManualStartCorral || !waveStartTime || eligibleCount === 0 || startingRunnerBib !== null || startingCorralWave !== null) {
      return;
    }
    const approved = await confirm({
      title: `Start all ${eligibleCount} in ${distance} corral?`,
      message: `Records a manual Start at ${formatClockTime(waveStartTime)} (${distance} official gun time) for ${eligibleCount} checked-in runner${eligibleCount === 1 ? '' : 's'} not yet scanned at the start line. Any RFID crossing recovered later will still upgrade them to chip time.`,
      confirmLabel: 'Start at gun time',
      cancelLabel: 'Cancel',
    });
    if (!approved) return;
    setStartingCorralWave(distance);
    try {
      await onManualStartCorral({ distanceWave: distance });
    } finally {
      setStartingCorralWave(null);
    }
  };

  const handleResetWave = async (distance: string) => {
    const approved = await confirm({
      title: `Reset ${distance} gun time?`,
      message: 'Only reset the wave clock before runners leave the start line. Existing individual chip starts remain intact.',
      confirmLabel: 'Reset gun time',
      cancelLabel: 'Keep gun time',
      destructive: true,
    });
    if (!approved) return;
    setSettingDistance(distance);
    try {
      await persistWaveAction(distance, 'reset');
      notify({ tone: 'info', title: `${distance} clock reset`, message: 'The wave gun start time was cleared.' });
    } catch (err: any) {
      notify({ tone: 'error', title: 'Reset failed', message: err.message || `Failed to reset the ${distance} clock.` });
    } finally {
      setSettingDistance(null);
    }
  };

  const openGunTimeEditor = (distance: string) => {
    setGunTimeInput(toLocalDateTimeInputValue(getWaveStartTime(race, distance), race.date));
    setEditingGunTimeDistance(distance);
  };

  const handleSaveGunTime = async (distance: string) => {
    const parsedTime = new Date(gunTimeInput);
    if (!gunTimeInput || Number.isNaN(parsedTime.getTime())) {
      notify({ tone: 'error', title: 'Gun time required', message: 'Enter the verified gun start date and time first.' });
      return;
    }
    const approved = await confirm({
      title: `Save official ${distance} gun time?`,
      message: `Sets ${formatDateTime(parsedTime)} as the official ${distance} gun time. Finishers without an individual Start read will recalculate using this time.`,
      confirmLabel: 'Save gun time',
      cancelLabel: 'Cancel',
    });
    if (!approved) return;

    setSettingDistance(distance);
    try {
      const startedAt = parsedTime.toISOString();
      await persistWaveAction(distance, 'start', startedAt);
      setEditingGunTimeDistance(null);
      setGunTimeInput('');
      notify({ tone: 'success', title: `${distance} gun time saved`, message: formatDateTime(parsedTime) });
    } catch (err: any) {
      notify({ tone: 'error', title: 'Save failed', message: err.message || `Failed to save the ${distance} gun time.` });
    } finally {
      setSettingDistance(null);
    }
  };

  return (
    <div className="flex flex-col lg:flex-1 lg:min-h-0 lg:grid lg:grid-cols-[minmax(0,64fr)_minmax(0,36fr)] gap-3 lg:gap-4 lg:overflow-hidden">
      {/* Left 64% Desktop / Bottom Mobile: Start Line Checklist */}
      <section className="order-2 lg:order-1 flex flex-col glass-panel p-4 gap-3 lg:min-h-0 lg:flex-1">
        <div className="flex flex-wrap items-center justify-between gap-2 shrink-0">
          <div>
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-primary)] flex items-center gap-2">
              <ListChecks className="w-4 h-4 text-red-700 dark:text-red-400" aria-hidden="true" /> Who's In The Race
            </h3>
            <p className="text-xs text-[var(--text-secondary)] mt-1">Post-gun Start scans, corral check-ins, and manual gun starts update live.</p>
          </div>
          <div className="flex flex-wrap items-center gap-2 min-w-0 max-w-full tabular-nums">
            <span className="text-xs font-mono font-semibold text-[var(--text-primary)]">{summaryCounts.scanned} / {runnerProfiles.length} started</span>
            {summaryCounts.finished > 0 && (
              <span className="text-xs font-mono font-semibold px-2 py-0.5 rounded-full bg-emerald-500/10 border border-emerald-700/30 text-emerald-700 dark:text-emerald-400">
                {summaryCounts.finished} finished{summaryCounts.flaggedFinished > 0 ? ` (${summaryCounts.flaggedFinished} flagged)` : ''}
              </span>
            )}
            {summaryCounts.corral > 0 && (
              <span className="text-xs font-mono font-semibold px-2 py-0.5 rounded-full bg-sky-500/10 border border-sky-700/30 text-sky-700 dark:text-sky-300">
                {summaryCounts.corral} in corral
              </span>
            )}
            {summaryCounts.courseFallback > 0 && (
              <span className="text-xs font-mono font-semibold px-2 py-0.5 rounded-full bg-amber-500/10 border border-amber-700/30 text-amber-800 dark:text-amber-300">
                {summaryCounts.courseFallback} on course (no start)
              </span>
            )}
          </div>
        </div>

        <div className="flex flex-col sm:flex-row gap-2 shrink-0">
          <div className="relative flex-1 min-w-0">
            <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[var(--text-secondary)]" aria-hidden="true" />
            <input
              type="search"
              value={rollCallSearch}
              onChange={(event) => setRollCallSearch(event.target.value)}
              placeholder="Search name or bib"
              className="w-full min-h-11 glass-inset pl-9 pr-3 py-2 text-xs font-mono text-[var(--text-primary)] placeholder-[var(--text-secondary)] focus:outline-none focus:ring-2 focus:ring-red-600/50"
            />
          </div>
          {distanceGroups.length > 1 && (
            <Select
              aria-label="Filter start checklist by wave"
              value={rollCallDistanceFilter}
              onChange={setRollCallDistanceFilter}
              surface="inset"
              size="md"
              className="w-full sm:w-auto sm:min-w-[150px] shrink-0"
              triggerClassName="text-xs"
              options={[
                { value: 'all', label: 'All waves' },
                ...distanceGroups.map((group) => ({ value: group.distance, label: group.distance })),
              ]}
            />
          )}
        </div>

        <div role="group" aria-label="Filter start checklist by status" className="flex flex-wrap gap-2 shrink-0">
          {([
            ['all', `All (${scopedChecklistStats.total})`],
            ['started', `Started (${scopedChecklistStats.started})`],
            ['finished', `Finished (${scopedChecklistStats.finished})`],
            ['corral', `In corral (${scopedChecklistStats.corral})`],
            ['pending', `Pending (${scopedChecklistStats.pending})`],
          ] as const).map(([value, label]) => {
            const active = statusFilter === value;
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

        <div className="space-y-4 max-h-[28rem] overflow-y-auto pr-1 lg:flex-1 lg:min-h-0 lg:max-h-none">
          {resolvedStartIds.size === 0 ? (
            <p className="text-xs font-semibold text-red-700 dark:text-red-400 py-2">This race has no Start checkpoint configured yet. Add one in Race Setup first.</p>
          ) : distanceGroups.length === 0 ? (
            <p className="text-xs text-[var(--text-secondary)] py-2">No runners registered yet.</p>
          ) : visibleChecklistGroups.length === 0 ? (
            <p className="text-xs text-[var(--text-secondary)] py-2">No runners match your filter.</p>
          ) : (
            visibleChecklistGroups.map((group) => {
              const waveStartTime = getWaveStartTime(race, group.distance);
              const eligibleCorralRunners = eligibleCorralByDistance.get(group.distance) ?? [];
              const startingThisWaveCorral = startingCorralWave === group.distance;
              return (
                <div key={group.distance} className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2 sticky top-0 bg-[var(--surface-card)] py-2 z-10 border-b border-[var(--border-default)]">
                    <h4 className="text-xs font-semibold uppercase tracking-wider text-red-700 dark:text-red-400">{group.distance}</h4>
                    <div className="flex flex-wrap items-center justify-end gap-2">
                      <span className="text-xs font-mono font-semibold text-[var(--text-secondary)] tabular-nums">
                        {group.groupStarted}/{group.totalCount} started{group.groupFinished > 0 ? ` · ${group.groupFinished} fin` : ''}{eligibleCorralRunners.length > 0 ? ` · ${eligibleCorralRunners.length} in corral` : ''}
                      </span>
                      {canManualStart && eligibleCorralRunners.length > 0 && (
                        <button
                          type="button"
                          onClick={() => void handleManualStartWaveCorral(group.distance, eligibleCorralRunners.length, waveStartTime)}
                          disabled={!waveStartTime || startingRunnerBib !== null || startingCorralWave !== null}
                          title={!waveStartTime ? `Fire ${group.distance} gun start first` : `Start all ${eligibleCorralRunners.length} checked-in ${group.distance} runners at gun time`}
                          className="min-h-11 px-3 rounded-xl border border-emerald-700/35 bg-emerald-500/10 text-xs font-semibold uppercase tracking-wider text-emerald-800 dark:text-emerald-300 hover:bg-emerald-700 hover:text-white disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400"
                        >
                          {startingThisWaveCorral ? <RefreshCw className="w-3.5 h-3.5 animate-spin" aria-hidden="true" /> : <PlayCircle className="w-3.5 h-3.5" aria-hidden="true" />}
                          {startingThisWaveCorral ? 'Starting...' : `Start all in corral (${eligibleCorralRunners.length})`}
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="space-y-2">
                    {group.runners.map((r) => {
                      const status = getRunnerStartStatus(r);
                      const courseStatus = getRunnerCourse(r);
                      const rowKey = `${r.uid}_${r.bibNumber}`;
                      const computedResult = resultByBib.get(normalizeScanValue(r.bibNumber));
                      const isDisqualified = courseStatus === 'disqualified' || Boolean(computedResult?.disqualified);
                      const isFinished = courseStatus === 'finished';
                      const isMissingStartFlagged = Boolean(computedResult?.missingStartScan);
                      const canStartThisRunner = canManualStart && !isFinished && !isDisqualified && (
                        isRunnerEligibleForCorralGunStart(r, status, isDisqualified, false)
                        || (Boolean(waveStartTime) && isRunnerEligibleForCorralGunStart(r, status, isDisqualified, true))
                      );
                      const startingThisRunner = startingRunnerBib === r.bibNumber;
                      const rowClass = isDisqualified
                        ? 'bg-rose-500/10 border-rose-700/30'
                        : isFinished || status === 'scanned'
                          ? 'bg-emerald-500/10 border-emerald-700/25'
                          : status === 'course-fallback'
                            ? 'bg-amber-500/10 border-amber-700/30'
                            : status === 'corral-fallback'
                              ? 'bg-sky-500/10 border-sky-700/30'
                              : 'glass-inset border-transparent';
                      const statusLabel = isDisqualified
                        ? 'Disqualified'
                        : isFinished
                          ? 'Finished'
                          : status === 'scanned'
                            ? 'Started'
                            : status === 'course-fallback'
                              ? 'On course (no start)'
                              : status === 'corral-fallback'
                                ? 'In corral'
                                : 'Pending';
                      const statusTextClass = isDisqualified
                        ? 'text-rose-700 dark:text-rose-400'
                        : isFinished || status === 'scanned'
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : status === 'course-fallback'
                            ? 'text-amber-800 dark:text-amber-300'
                            : status === 'corral-fallback'
                              ? 'text-sky-700 dark:text-sky-300'
                              : 'text-[var(--text-secondary)]';
                      return (
                        <div key={rowKey} className={`flex flex-wrap sm:flex-nowrap items-center justify-between px-3 py-2 text-xs gap-2 rounded-xl border ${rowClass}`}>
                          <div className="flex items-center gap-2 min-w-0 flex-1">
                            {isFinished || status === 'scanned' ? (
                              <CheckCircle2 className="w-4 h-4 text-emerald-700 dark:text-emerald-400 shrink-0" aria-hidden="true" />
                            ) : isDisqualified || status === 'course-fallback' ? (
                              <AlertTriangle className={`w-4 h-4 shrink-0 ${isDisqualified ? 'text-rose-700 dark:text-rose-400' : 'text-amber-700 dark:text-amber-300'}`} aria-hidden="true" />
                            ) : status === 'corral-fallback' ? (
                              <ShieldCheck className="w-4 h-4 text-sky-700 dark:text-sky-300 shrink-0" aria-hidden="true" />
                            ) : (
                              <Circle className="w-4 h-4 text-[var(--text-secondary)] shrink-0" aria-hidden="true" />
                            )}
                            <span className="font-mono font-semibold text-[var(--text-primary)] w-16 shrink-0">#{r.bibNumber}</span>
                            <div className="min-w-0 flex-1">
                              <FreeSlotName runner={r} nameClassName="block truncate text-[var(--text-primary)] font-semibold" />
                            </div>
                          </div>
                          <div className="flex flex-wrap items-center gap-2 shrink-0 ml-auto">
                            {resultByBib.get(normalizeScanValue(r.bibNumber))?.sequenceFlags?.includes('missing_checkin') && (
                              <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-amber-500/15 border border-amber-700/30 text-amber-800 dark:text-amber-300 shrink-0">
                                Missing Check-In
                              </span>
                            )}
                            {resultByBib.get(normalizeScanValue(r.bibNumber))?.sequenceFlags?.includes('out_of_order') && (
                              <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-rose-500/15 border border-rose-700/30 text-rose-700 dark:text-rose-300 shrink-0">
                                Out of Order
                              </span>
                            )}
                            {resultByBib.get(normalizeScanValue(r.bibNumber))?.lateWithoutStartScan ? (
                              <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-amber-500/20 border border-amber-700/40 text-amber-900 dark:text-amber-200 shrink-0">
                                Late Scan (No Start)
                              </span>
                            ) : isFinished && isMissingStartFlagged && (
                              <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-amber-500/15 border border-amber-700/30 text-amber-800 dark:text-amber-300 shrink-0">
                                Flagged: No Start Scan
                              </span>
                            )}
                            <span className={`text-xs font-semibold uppercase tracking-wider shrink-0 ${statusTextClass}`}>
                              {statusLabel}
                            </span>
                            {status === 'corral-fallback' && r.startsAfterBib && (
                              <span className="text-xs font-normal text-[var(--text-secondary)] shrink-0">
                                After #{r.startsAfterBib}
                              </span>
                            )}
                            {canStartThisRunner && (
                              <button
                                type="button"
                                onClick={() => void handleManualStartRunner(r, group.distance, waveStartTime)}
                                disabled={!waveStartTime || startingRunnerBib !== null || startingCorralWave !== null}
                                title={!waveStartTime ? `Fire ${group.distance} gun start first` : `Start #${r.bibNumber} at ${group.distance} gun time`}
                                aria-label={`Start bib #${r.bibNumber} at ${group.distance} gun time`}
                                className="min-h-11 px-3 rounded-xl border border-emerald-700/35 bg-emerald-500/10 text-xs font-semibold uppercase tracking-wider text-emerald-800 dark:text-emerald-300 hover:bg-emerald-700 hover:text-white disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400"
                              >
                                {startingThisRunner ? <RefreshCw className="w-3.5 h-3.5 animate-spin" aria-hidden="true" /> : <PlayCircle className="w-3.5 h-3.5" aria-hidden="true" />}
                                {startingThisRunner ? 'Starting...' : 'Start at gun'}
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </section>

      {/* Right 36% Desktop / Top Mobile: Distance Wave Start Controls */}
      <section className="order-1 lg:order-2 glass-panel p-4 flex flex-col gap-3 lg:min-h-0 lg:h-full">
        <div className="shrink-0 space-y-2.5">
          <div>
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-primary)] flex items-center gap-2">
              <PlayCircle className="w-4 h-4 text-red-700 dark:text-red-400" aria-hidden="true" /> Distance Wave Starts
            </h3>
            <p className="text-xs text-[var(--text-secondary)] mt-1">Fire or schedule each wave independently. Free Slots inherit their matching division's gun clock.</p>
          </div>

          <label className="flex items-start gap-2.5 rounded-xl border border-emerald-700/30 bg-emerald-500/10 px-3 py-2.5 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={autoArmRfidOnGunStart}
              onChange={(event) => onToggleAutoArmRfid?.(event.target.checked)}
              className="mt-0.5 h-4 w-4 rounded border-emerald-700/50 text-emerald-700 focus:ring-2 focus:ring-emerald-600 shrink-0"
            />
            <span className="min-w-0 space-y-0.5">
              <span className="flex items-center gap-1.5 text-xs font-semibold text-emerald-900 dark:text-emerald-200">
                <Radio className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                Auto-arm Start RFID on Gun Start (T-5s advance)
              </span>
              <span className="block text-xs text-emerald-800/85 dark:text-emerald-300/85 leading-snug">
                Automatically arms the RFID timing system 5 seconds before each scheduled or countdown start to capture early crossings.
              </span>
              {autoArmStatusText && (
                <span className="block text-xs font-mono font-semibold text-emerald-800 dark:text-emerald-200 pt-0.5">
                  {autoArmStatusText}
                </span>
              )}
            </span>
          </label>
        </div>

        <div className="space-y-3 lg:flex-1 lg:min-h-0 lg:overflow-y-auto lg:pr-1">
          {distanceGroups.length === 0 && <p className="text-xs text-[var(--text-secondary)]">Wave controls appear once runners are registered.</p>}
          {distanceGroups.map((group) => {
            const waveStartTime = getWaveStartTime(race, group.distance);
            const waveStartMs = waveStartTime ? Date.parse(waveStartTime) : Number.NaN;
            const isScheduledFuture = Number.isFinite(waveStartMs) && waveStartMs > nowMs;
            const waveSettings = resolveWaveTimingSettings(race, group.distance, autoArmRfidOnGunStart);
            const lateWindowEndMs = Number.isFinite(waveStartMs)
              ? waveStartMs + waveSettings.lateStartWindowMinutes * 60_000
              : Number.NaN;
            const inLateStartWindow = Number.isFinite(waveStartMs) && !isScheduledFuture && nowMs < lateWindowEndMs;
            const lateWindowElapsed = Number.isFinite(waveStartMs) && !isScheduledFuture && nowMs >= lateWindowEndMs;
            const editingWaveSettings = settingsWaveKey === group.distance && waveSettingsDraft !== null;
            const canEditWaveSettings = can('timing.start') || can('timing.correct') || can('race.categories');
            const eligibleCorralRunners = eligibleCorralByDistance.get(group.distance) ?? [];
            const startingThisWaveCorral = startingCorralWave === group.distance;
            const settingThisWave = settingDistance === group.distance;
            const editingThisWave = editingGunTimeDistance === group.distance;
            const canSaveEditor = waveStartTime ? can('timing.reset') : (can('timing.start') || can('timing.reset'));

            const openWaveSettingsEditor = () => {
              if (editingWaveSettings) {
                setSettingsWaveKey(null);
                setWaveSettingsDraft(null);
                return;
              }
              setSettingsWaveKey(group.distance);
              setWaveSettingsDraft({ ...waveSettings });
            };

            const saveWaveSettings = async () => {
              if (!waveSettingsDraft) return;
              const sanitized: WaveTimingSettings = {
                autoArmStartRfid: Boolean(waveSettingsDraft.autoArmStartRfid),
                autoArmLeadSeconds: Math.max(0, Math.min(120, Math.round(Number(waveSettingsDraft.autoArmLeadSeconds) || 0))),
                lateStartWindowMinutes: Math.max(1, Math.min(180, Math.round(Number(waveSettingsDraft.lateStartWindowMinutes) || 10))),
                autoArmFinishAfterLateWindow: Boolean(waveSettingsDraft.autoArmFinishAfterLateWindow),
              };
              setSavingWaveSettings(true);
              try {
                if (onSaveWaveTimingSettings) {
                  await onSaveWaveTimingSettings(group.distance, sanitized);
                } else {
                  const nextMap: Record<string, WaveTimingSettings> = {
                    ...(race.waveTimingSettings || {}),
                    [group.distance]: sanitized,
                  };
                  await updateDoc(doc(db, 'races', race.id), { waveTimingSettings: nextMap });
                }
                notify({
                  tone: 'success',
                  title: `${group.distance} wave rules saved`,
                  message: `Late start window: ${sanitized.lateStartWindowMinutes} min · Auto-arm Finish: ${sanitized.autoArmFinishAfterLateWindow ? 'On' : 'Off'}.`,
                });
                setSettingsWaveKey(null);
                setWaveSettingsDraft(null);
              } catch (error: any) {
                notify({
                  tone: 'error',
                  title: 'Could not save wave settings',
                  message: error?.message || 'Check your connection and try again.',
                });
              } finally {
                setSavingWaveSettings(false);
              }
            };

            return (
              <div key={group.distance} className="glass-inset px-4 py-3 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="text-sm font-semibold font-display text-[var(--text-primary)]">{group.distance}</span>
                    {canEditWaveSettings && !race.completedAt && (
                      <button
                        type="button"
                        onClick={openWaveSettingsEditor}
                        aria-expanded={editingWaveSettings}
                        aria-label={`Wave settings for ${group.distance}`}
                        title="Configure Start auto-arm, late flag window, and Finish auto-arm"
                        className={`min-h-8 px-2 rounded-lg border text-[11px] font-semibold inline-flex items-center gap-1 transition-colors ${
                          editingWaveSettings
                            ? 'border-red-600 bg-red-600/15 text-red-700 dark:text-red-300'
                            : 'border-[var(--border-default)] bg-[var(--surface-card)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                        }`}
                      >
                        <Settings2 className="w-3 h-3" aria-hidden="true" />
                        <span>{waveSettings.lateStartWindowMinutes}m rule</span>
                      </button>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {!waveStartTime && eligibleCorralRunners.length > 0 && !race.completedAt && (
                      <span className="text-xs font-mono font-semibold px-2 py-0.5 rounded-full bg-sky-500/10 border border-sky-700/30 text-sky-700 dark:text-sky-300 tabular-nums">
                        {eligibleCorralRunners.length} in corral
                      </span>
                    )}
                    {isScheduledFuture ? (
                      <span className="text-xs font-mono font-semibold px-2 py-0.5 rounded-full bg-amber-500/15 border border-amber-700/35 text-amber-800 dark:text-amber-300 tabular-nums">
                        {formatCountdownClock(waveStartMs - nowMs)}
                      </span>
                    ) : waveStartTime ? (
                      <LiveClock gunStartTime={waveStartTime} />
                    ) : (
                      <span className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">Standby</span>
                    )}
                  </div>
                </div>

                {editingWaveSettings && waveSettingsDraft && (
                  <div className="rounded-xl border border-[var(--border-strong)] bg-[var(--surface-card)] p-3 space-y-2.5 text-xs">
                    <p className="font-semibold text-[var(--text-primary)]">{group.distance} Wave Automation Rules</p>
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={waveSettingsDraft.autoArmStartRfid}
                        onChange={(e) => setWaveSettingsDraft({ ...waveSettingsDraft, autoArmStartRfid: e.target.checked })}
                        className="h-4 w-4 rounded accent-red-600"
                      />
                      <span className="text-[var(--text-primary)]">Auto-arm Start RFID before gun start</span>
                    </label>
                    <div className="grid grid-cols-2 gap-2">
                      <label className="block space-y-1">
                        <span className="text-[11px] font-semibold text-[var(--text-secondary)] block">Start lead (sec)</span>
                        <input
                          type="number"
                          min={0}
                          max={120}
                          value={waveSettingsDraft.autoArmLeadSeconds}
                          onChange={(e) => setWaveSettingsDraft({ ...waveSettingsDraft, autoArmLeadSeconds: Number(e.target.value) })}
                          className="w-full min-h-10 rounded-lg border border-[var(--border-default)] bg-[var(--surface-inset)] px-2.5 font-mono font-semibold text-[var(--text-primary)]"
                        />
                      </label>
                      <label className="block space-y-1">
                        <span className="text-[11px] font-semibold text-[var(--text-secondary)] block">Late flag window (min)</span>
                        <input
                          type="number"
                          min={1}
                          max={180}
                          value={waveSettingsDraft.lateStartWindowMinutes}
                          onChange={(e) => setWaveSettingsDraft({ ...waveSettingsDraft, lateStartWindowMinutes: Number(e.target.value) })}
                          className="w-full min-h-10 rounded-lg border border-[var(--border-default)] bg-[var(--surface-inset)] px-2.5 font-mono font-semibold text-[var(--text-primary)]"
                        />
                      </label>
                    </div>
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={waveSettingsDraft.autoArmFinishAfterLateWindow}
                        onChange={(e) => setWaveSettingsDraft({ ...waveSettingsDraft, autoArmFinishAfterLateWindow: e.target.checked })}
                        className="h-4 w-4 rounded accent-emerald-600"
                      />
                      <span className="text-[var(--text-primary)]">Auto-arm Finish Line once {waveSettingsDraft.lateStartWindowMinutes}m window passes</span>
                    </label>
                    <div className="flex items-center gap-2 pt-1">
                      <button
                        type="button"
                        disabled={savingWaveSettings}
                        onClick={() => void saveWaveSettings()}
                        className="flex-1 min-h-10 rounded-xl bg-red-700 hover:bg-red-600 text-white font-semibold disabled:opacity-50 transition-colors"
                      >
                        {savingWaveSettings ? 'Saving...' : 'Save Rules'}
                      </button>
                      <button
                        type="button"
                        disabled={savingWaveSettings}
                        onClick={() => { setSettingsWaveKey(null); setWaveSettingsDraft(null); }}
                        className="min-h-10 px-3 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] text-[var(--text-secondary)] font-semibold"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}

                {!editingThisWave && waveStartTime && (inLateStartWindow || lateWindowElapsed) && (
                  <p className={`text-[11px] font-mono tabular-nums ${
                    inLateStartWindow
                      ? 'text-sky-700 dark:text-sky-300'
                      : 'text-amber-800 dark:text-amber-300'
                  }`}>
                    {inLateStartWindow
                      ? `Start window open · ${formatCountdownClock(lateWindowEndMs - nowMs).replace(/^T-/, '')} until ${waveSettings.autoArmFinishAfterLateWindow ? 'Finish auto-arm' : 'late flag cutoff'}`
                      : `Late window (${waveSettings.lateStartWindowMinutes}m) passed · ${waveSettings.autoArmFinishAfterLateWindow ? 'Finish RFID auto-arm eligible' : 'Late scans without start flagged'}`}
                  </p>
                )}

                {editingThisWave ? (
                  <div className="space-y-2">
                    <label className="block text-xs font-semibold uppercase tracking-wider text-amber-800 dark:text-amber-300">
                      {waveStartTime ? 'Verified official gun time' : 'Schedule wave gun start time'}
                    </label>
                    <input
                      type="datetime-local"
                      step="1"
                      value={gunTimeInput}
                      onChange={(event) => setGunTimeInput(event.target.value)}
                      disabled={!!settingDistance}
                      className="w-full min-h-11 glass-inset px-3 py-2 text-xs font-semibold font-mono text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-amber-500/50 disabled:opacity-60"
                    />
                    <p className="text-xs font-mono text-[var(--text-secondary)] tabular-nums">{gunTimeInput ? formatClockTime(new Date(gunTimeInput)) : '--'}</p>
                    <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
                      {waveStartTime
                        ? 'Applies to finishers without an individual Start read. Chip-start times stay unchanged.'
                        : autoArmRfidOnGunStart
                          ? 'When this scheduled start reaches T-5s, Start RFID will arm automatically.'
                          : 'Set a scheduled gun time for this distance wave.'}
                    </p>
                    <div className="flex gap-2">
                      <button hidden={!canSaveEditor} type="button" onClick={() => void handleSaveGunTime(group.distance)} disabled={!!settingDistance} className="flex-1 min-h-11 rounded-xl bg-amber-500 hover:bg-amber-400 px-3 text-xs font-semibold uppercase tracking-wider text-black disabled:opacity-60">
                        {settingThisWave ? 'Saving...' : waveStartTime ? 'Save gun time' : 'Schedule start'}
                      </button>
                      <button type="button" onClick={() => { setEditingGunTimeDistance(null); setGunTimeInput(''); }} disabled={!!settingDistance} className="min-h-11 rounded-xl border border-[var(--border-default)] glass-inset px-3 text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)] disabled:opacity-60">Cancel</button>
                    </div>
                  </div>
                ) : waveStartTime ? (
                  <div className="space-y-3">
                    <p className={`text-xs font-mono font-semibold tabular-nums ${isScheduledFuture ? 'text-amber-800 dark:text-amber-300' : 'text-emerald-700 dark:text-emerald-400'}`}>
                      {isScheduledFuture
                        ? `Scheduled: ${formatClockTime(waveStartTime)}${autoArmRfidOnGunStart ? ' · RFID auto-arms at T-5s' : ''}`
                        : `Gun fired: ${formatClockTime(waveStartTime)}`}
                    </p>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => onOpenStartScanner(group.distance, waveStartTime)}
                        disabled={!!settingDistance}
                        className="min-h-11 px-3 rounded-xl border border-emerald-700/35 bg-emerald-500/10 text-xs font-semibold uppercase tracking-wider text-emerald-700 dark:text-emerald-400 hover:bg-emerald-700 hover:text-white disabled:opacity-50 transition-colors"
                      >
                        Arm Start RFID
                      </button>
                      {canManualStart && !isScheduledFuture && eligibleCorralRunners.length > 0 && (
                        <button
                          type="button"
                          onClick={() => void handleManualStartWaveCorral(group.distance, eligibleCorralRunners.length, waveStartTime)}
                          disabled={!!settingDistance || startingRunnerBib !== null || startingCorralWave !== null}
                          className="min-h-11 px-3 rounded-xl border border-emerald-700/35 bg-emerald-500/10 text-xs font-semibold uppercase tracking-wider text-emerald-800 dark:text-emerald-300 hover:bg-emerald-700 hover:text-white disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400"
                        >
                          {startingThisWaveCorral ? <RefreshCw className="w-3.5 h-3.5 animate-spin" aria-hidden="true" /> : <PlayCircle className="w-3.5 h-3.5" aria-hidden="true" />}
                          {startingThisWaveCorral ? 'Starting...' : `Start corral (${eligibleCorralRunners.length})`}
                        </button>
                      )}
                      {onRecoverStartWindow && !race.completedAt && !isScheduledFuture && (
                        <button
                          type="button"
                          onClick={() => void handleRecoverWindow(group.distance, waveStartTime)}
                          disabled={!!settingDistance || recoveringDistance === group.distance}
                          className="min-h-11 px-3 rounded-xl border border-sky-700/35 bg-sky-500/10 text-xs font-semibold uppercase tracking-wider text-sky-700 dark:text-sky-300 hover:bg-sky-700 hover:text-white disabled:opacity-50 flex items-center gap-2 transition-colors"
                        >
                          {recoveringDistance === group.distance ? <RefreshCw className="w-3.5 h-3.5 animate-spin" aria-hidden="true" /> : <History className="w-3.5 h-3.5" aria-hidden="true" />}
                          {recoveringDistance === group.distance ? 'Recovering...' : 'Recover Start Window'}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => openGunTimeEditor(group.distance)}
                        disabled={!!settingDistance}
                        className="min-h-11 px-3 rounded-xl border border-amber-700/35 bg-amber-500/10 text-xs font-semibold uppercase tracking-wider text-amber-800 dark:text-amber-300 hover:bg-amber-500 hover:text-black disabled:opacity-50 transition-colors"
                      >
                        Correct gun time
                      </button>
                      <button
                        hidden={!can('timing.reset')}
                        type="button"
                        onClick={() => void handleResetWave(group.distance)}
                        disabled={!!settingDistance}
                        className="min-h-11 px-3 rounded-xl border border-red-600/35 bg-red-600/10 text-xs font-semibold uppercase tracking-wider text-red-700 dark:text-red-400 hover:bg-red-700 hover:text-white disabled:opacity-50 flex items-center gap-2 transition-colors"
                      >
                        {settingThisWave ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <RotateCcw className="w-3.5 h-3.5" />} Reset
                      </button>
                    </div>
                  </div>
                ) : race.completedAt ? (
                  <button
                    type="button"
                    onClick={() => openGunTimeEditor(group.distance)}
                    disabled={!!settingDistance}
                    className="w-full min-h-11 text-xs font-semibold uppercase tracking-wider px-4 rounded-xl text-black bg-amber-500 hover:bg-amber-400 flex items-center justify-center gap-2 transition-colors disabled:opacity-60"
                  >
                    Set official gun time
                  </button>
                ) : (
                  <div className="space-y-2">
                    <button
                      type="button"
                      onClick={() => void handleStartWave(group.distance, 0)}
                      disabled={!!settingDistance}
                      className="w-full min-h-11 text-xs font-semibold uppercase tracking-wider px-4 rounded-xl text-white bg-red-700 hover:bg-red-600 flex items-center justify-center gap-2 transition-colors disabled:opacity-60"
                    >
                      {settingThisWave ? <RefreshCw className="w-4 h-4 animate-spin" /> : <PlayCircle className="w-4 h-4" />}
                      {settingThisWave
                        ? 'Starting...'
                        : autoArmRfidOnGunStart
                          ? `Start ${group.distance} & Arm RFID`
                          : `Start ${group.distance} Gun`}
                    </button>
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => void handleStartWave(group.distance, DEFAULT_RFID_AUTO_ARM_LEAD_MS)}
                        disabled={!!settingDistance}
                        className="min-h-11 text-xs font-semibold uppercase tracking-wider px-3 rounded-xl border border-emerald-700/35 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300 hover:bg-emerald-700 hover:text-white flex items-center justify-center gap-1.5 transition-colors disabled:opacity-60"
                        title="Arms Start RFID immediately and starts the official gun clock 5 seconds later"
                      >
                        <Radio className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                        <span>5s Lead Start</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => openGunTimeEditor(group.distance)}
                        disabled={!!settingDistance}
                        className="min-h-11 text-xs font-semibold uppercase tracking-wider px-3 rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] text-[var(--text-primary)] hover:border-amber-600 flex items-center justify-center gap-1.5 transition-colors disabled:opacity-60"
                      >
                        <CalendarClock className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                        <span>Schedule</span>
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}
