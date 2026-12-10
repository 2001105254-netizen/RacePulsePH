import { useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, Clock, ShieldAlert, XCircle } from 'lucide-react';
import {
  SEQUENCE_ANOMALY_META,
  formatSequenceAnomalyLabel,
  mapSequenceFlagsToAnomalyCodes,
} from '../../lib/scanSequenceValidator';
import { formatClockTime } from '../../lib/preciseTime';
import { runnerWaveLabel } from '../../lib/raceEntry';
import { getWaveStartTime } from '../../lib/timing';
import type { Race, RunnerResult, SequenceAnomalyCode } from '../../types';
import { DatePicker } from '../ui/DatePicker';
import { FreeSlotName } from '../ui/FreeSlotName';
import { toLocalDateTimeInputValue } from './timingConsoleHelpers';

type ExceptionFilter = 'all' | SequenceAnomalyCode;

interface ExceptionsInboxPanelProps {
  race: Race;
  results: RunnerResult[];
  hasCheckInCheckpoint: boolean;
  hasStartCheckpoint: boolean;
  disabled?: boolean;
  embeddedInTab?: boolean;
  onApproveWithGunTime: (result: RunnerResult, gunIso: string) => Promise<void> | void;
  onBackfillScan: (result: RunnerResult, kind: 'start' | 'checkin', timestampIso: string) => Promise<void> | void;
  onMarkDq: (result: RunnerResult, reason: string) => Promise<void> | void;
}

const ANOMALY_BADGE_CLASSES: Record<SequenceAnomalyCode, string> = {
  MISSING_CHECKIN: 'bg-amber-500/15 border-amber-700/35 text-amber-800 dark:text-amber-300',
  LATE_NO_START: 'bg-amber-500/20 border-amber-700/45 text-amber-900 dark:text-amber-200',
  OUT_OF_SEQUENCE: 'bg-rose-500/15 border-rose-700/35 text-rose-700 dark:text-rose-300',
};

export function ExceptionsInboxPanel({
  race,
  results,
  hasCheckInCheckpoint,
  hasStartCheckpoint,
  disabled = false,
  embeddedInTab = false,
  onApproveWithGunTime,
  onBackfillScan,
  onMarkDq,
}: ExceptionsInboxPanelProps) {
  const [filter, setFilter] = useState<ExceptionFilter>('all');
  const [editingBib, setEditingBib] = useState<string | null>(null);
  const [editingKind, setEditingKind] = useState<'start' | 'checkin'>('start');
  const [backfillInput, setBackfillInput] = useState('');
  const [busyBib, setBusyBib] = useState<string | null>(null);

  const flaggedItems = useMemo(() => {
    return results
      .filter((r) => !r.disqualified)
      .map((r) => ({
        result: r,
        codes: mapSequenceFlagsToAnomalyCodes(r),
      }))
      .filter((item) => item.codes.length > 0);
  }, [results]);

  const counts = useMemo(() => {
    let missingCheckIn = 0;
    let lateNoStart = 0;
    let outOfSequence = 0;
    for (const item of flaggedItems) {
      if (item.codes.includes('MISSING_CHECKIN')) missingCheckIn += 1;
      if (item.codes.includes('LATE_NO_START')) lateNoStart += 1;
      if (item.codes.includes('OUT_OF_SEQUENCE')) outOfSequence += 1;
    }
    return {
      all: flaggedItems.length,
      MISSING_CHECKIN: missingCheckIn,
      LATE_NO_START: lateNoStart,
      OUT_OF_SEQUENCE: outOfSequence,
    };
  }, [flaggedItems]);

  const visibleItems = useMemo(() => {
    if (filter === 'all') return flaggedItems;
    return flaggedItems.filter((item) => item.codes.includes(filter));
  }, [flaggedItems, filter]);

  if (flaggedItems.length === 0) {
    if (!embeddedInTab) {
      return null;
    }
    return (
      <section
        aria-label="Timing exceptions to review"
        className="glass-panel p-4 flex-1 min-h-0 flex flex-col justify-center items-center text-center gap-2"
      >
        <CheckCircle2 className="w-6 h-6 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
        <p className="text-sm font-semibold text-[var(--text-primary)]">No sequence exceptions</p>
        <p className="text-xs font-normal text-[var(--text-secondary)] max-w-md">
          Every scanned runner currently matches check-in and start sequence order.
        </p>
      </section>
    );
  }

  const openBackfillEditor = (result: RunnerResult, kind: 'start' | 'checkin') => {
    const waveGun = result.runnerProfile
      ? getWaveStartTime(race, result.runnerProfile.distance, result.runnerProfile.entryCategory)
      : race.gunStartTime;
    const baseMs = waveGun && Number.isFinite(Date.parse(waveGun))
      ? Date.parse(waveGun) + (kind === 'checkin' ? -15 * 60_000 : 0)
      : Date.now();
    setEditingBib(result.bibNumber);
    setEditingKind(kind);
    setBackfillInput(toLocalDateTimeInputValue(new Date(baseMs).toISOString(), race.date));
  };

  return (
    <section
      aria-label="Timing exceptions to review"
      className={
        embeddedInTab
          ? 'glass-panel p-4 flex flex-col gap-3 flex-1 min-h-0'
          : 'glass-panel border border-amber-700/40 bg-amber-500/5 p-3 space-y-2.5 shrink-0'
      }
    >
      <div className="flex flex-wrap items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <AlertTriangle className="w-4 h-4 text-amber-700 dark:text-amber-300 shrink-0" aria-hidden="true" />
          <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-primary)]">
            Exceptions to Review
          </h3>
          <span className="text-xs font-mono font-semibold px-2 py-0.5 rounded-full bg-amber-500/20 border border-amber-700/35 text-amber-900 dark:text-amber-200 tabular-nums">
            {flaggedItems.length}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="Filter scan exceptions">
          {(
            [
              { id: 'all', label: `All (${counts.all})` },
              { id: 'LATE_NO_START', label: `${formatSequenceAnomalyLabel('LATE_NO_START')} (${counts.LATE_NO_START})` },
              { id: 'MISSING_CHECKIN', label: `${formatSequenceAnomalyLabel('MISSING_CHECKIN')} (${counts.MISSING_CHECKIN})` },
              { id: 'OUT_OF_SEQUENCE', label: `${formatSequenceAnomalyLabel('OUT_OF_SEQUENCE')} (${counts.OUT_OF_SEQUENCE})` },
            ] as const
          ).map((tab) => {
            const active = filter === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setFilter(tab.id)}
                className={`min-h-10 px-3 rounded-lg border text-xs font-semibold transition-colors ${
                  active
                    ? 'border-amber-700 bg-amber-500 text-black'
                    : 'border-[var(--border-default)] bg-[var(--surface-card)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
      </div>

      <div className={embeddedInTab ? 'space-y-2 flex-1 min-h-0 overflow-y-auto pr-1' : 'space-y-2 max-h-64 overflow-y-auto pr-1'}>
        {visibleItems.map(({ result, codes }) => {
          const waveLabel = result.runnerProfile ? runnerWaveLabel(result.runnerProfile) : 'Race';
          const waveGunIso = result.runnerProfile
            ? getWaveStartTime(race, result.runnerProfile.distance, result.runnerProfile.entryCategory)
            : race.gunStartTime;
          const needsStart = codes.includes('LATE_NO_START') || result.missingStartScan || codes.includes('OUT_OF_SEQUENCE');
          const needsCheckIn = hasCheckInCheckpoint && codes.includes('MISSING_CHECKIN');
          const isEditingThis = editingBib === result.bibNumber;
          const isBusy = busyBib === result.bibNumber;

          return (
            <div
              key={result.bibNumber}
              className="rounded-xl border border-amber-700/35 bg-[var(--surface-card)] px-3 py-2.5 space-y-2 text-xs"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2 min-w-0">
                  <span className="font-mono font-semibold text-[var(--text-primary)]">#{result.bibNumber}</span>
                  <FreeSlotName
                    runner={result.runnerProfile}
                    fallbackBib={result.bibNumber}
                    nameClassName="font-semibold text-[var(--text-primary)] truncate"
                  />
                  <span className="text-xs font-mono text-[var(--text-secondary)]">{waveLabel}</span>
                  {result.finishReadAt && (
                    <span className="text-xs font-mono text-[var(--text-secondary)] tabular-nums">
                      Crossed {formatClockTime(result.finishReadAt).slice(0, 8)}
                    </span>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  {codes.map((code) => (
                    <span
                      key={code}
                      title={SEQUENCE_ANOMALY_META[code].description}
                      className={`text-xs font-sans font-semibold px-2.5 py-0.5 rounded-full border ${ANOMALY_BADGE_CLASSES[code]}`}
                    >
                      {formatSequenceAnomalyLabel(code)}
                    </span>
                  ))}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {hasStartCheckpoint && waveGunIso && needsStart && (
                  <button
                    type="button"
                    disabled={disabled || isBusy}
                    onClick={async () => {
                      setBusyBib(result.bibNumber);
                      try {
                        await onApproveWithGunTime(result, waveGunIso);
                      } finally {
                        setBusyBib(null);
                      }
                    }}
                    className="min-h-10 px-3 rounded-lg border border-emerald-700/40 bg-emerald-500/10 hover:bg-emerald-700 hover:text-white text-emerald-800 dark:text-emerald-300 text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50 transition-colors"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                    Approve with Gun Time
                  </button>
                )}

                {hasStartCheckpoint && needsStart && (
                  <button
                    type="button"
                    disabled={disabled || isBusy}
                    onClick={() => openBackfillEditor(result, 'start')}
                    className="min-h-10 px-3 rounded-lg border border-sky-700/35 bg-sky-500/10 hover:bg-sky-700 hover:text-white text-sky-800 dark:text-sky-300 text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50 transition-colors"
                  >
                    <Clock className="w-3.5 h-3.5" aria-hidden="true" />
                    Backfill Start
                  </button>
                )}

                {needsCheckIn && (
                  <button
                    type="button"
                    disabled={disabled || isBusy}
                    onClick={() => openBackfillEditor(result, 'checkin')}
                    className="min-h-10 px-3 rounded-lg border border-amber-700/35 bg-amber-500/10 hover:bg-amber-500 hover:text-black text-amber-800 dark:text-amber-300 text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50 transition-colors"
                  >
                    <ShieldAlert className="w-3.5 h-3.5" aria-hidden="true" />
                    Backfill Check-In
                  </button>
                )}

                <button
                  type="button"
                  disabled={disabled || isBusy}
                  onClick={async () => {
                    setBusyBib(result.bibNumber);
                    try {
                      await onMarkDq(result, `Timing exception (${codes.map(formatSequenceAnomalyLabel).join(', ')})`);
                    } finally {
                      setBusyBib(null);
                    }
                  }}
                  className="min-h-10 px-3 rounded-lg border border-rose-700/35 bg-rose-500/10 hover:bg-rose-700 hover:text-white text-rose-700 dark:text-rose-300 text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50 transition-colors ml-auto"
                >
                  <XCircle className="w-3.5 h-3.5" aria-hidden="true" />
                  Mark DQ
                </button>
              </div>

              {isEditingThis && (
                <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-[var(--border-default)]">
                  <label className="text-xs font-semibold text-[var(--text-secondary)]">
                    {editingKind === 'checkin' ? 'Check-In timestamp:' : 'Start timestamp:'}
                  </label>
                  <DatePicker
                    mode="datetime"
                    includeSeconds
                    aria-label={editingKind === 'checkin' ? 'Check-In timestamp' : 'Start timestamp'}
                    value={backfillInput}
                    onChange={setBackfillInput}
                    size="sm"
                    className="w-56"
                  />
                  <button
                    type="button"
                    disabled={isBusy || !backfillInput}
                    onClick={async () => {
                      const parsed = new Date(backfillInput);
                      if (Number.isNaN(parsed.getTime())) return;
                      setBusyBib(result.bibNumber);
                      try {
                        await onBackfillScan(result, editingKind, parsed.toISOString());
                        setEditingBib(null);
                      } finally {
                        setBusyBib(null);
                      }
                    }}
                    className="min-h-10 px-3 rounded-lg bg-red-700 hover:bg-red-600 text-white text-xs font-semibold disabled:opacity-50"
                  >
                    Save Backfill
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditingBib(null)}
                    className="min-h-10 px-3 rounded-lg border border-[var(--border-default)] text-xs font-semibold text-[var(--text-secondary)]"
                  >
                    Cancel
                  </button>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
