import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, PlayCircle, Radio, Timer } from 'lucide-react';
import { buildWaveClockEntries, dedupeWaveClockRunnerStubs, selectHeaderWaveClocks, type WaveClockEntry } from '../../lib/gunStartClock';
import { formatClockTime } from '../../lib/preciseTime';
import type { Race, RunnerProfile } from '../../types';
import { trimLiveSubMs, useNow } from './timingConsoleHelpers';

export interface GunStartHeaderIndicatorProps {
  race: Pick<Race, 'distances' | 'gunStartTime' | 'waveStartTimes' | 'waveTimingSettings' | 'completedAt'>;
  runners: Pick<RunnerProfile, 'distance' | 'entryCategory'>[];
  variant: 'header' | 'card';
  autoArmEnabled?: boolean;
  canStartWave?: boolean;
  nowMsOverride?: number;
  onOpenRaceStart?: () => void;
  onQuickStartWave?: (waveKey: string) => void;
}

export function GunStartHeaderIndicator({
  race,
  runners,
  variant,
  autoArmEnabled = false,
  canStartWave = false,
  nowMsOverride,
  onOpenRaceStart,
  onQuickStartWave,
}: GunStartHeaderIndicatorProps) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const hasActiveOrScheduledClock = Boolean(
    !race.completedAt
    && (race.gunStartTime
      || Object.keys(race.waveStartTimes || {}).length > 0
      || Object.keys(race.waveTimingSettings || {}).length > 0),
  );
  const liveNowMs = useNow(1000, nowMsOverride === undefined && (hasActiveOrScheduledClock || open));
  const nowMs = nowMsOverride ?? liveNowMs;

  const runnerWaveStubs = useMemo(() => dedupeWaveClockRunnerStubs(runners), [runners]);
  const entries = useMemo(
    () => buildWaveClockEntries({ race, runners: runnerWaveStubs, nowMs }),
    [race, runnerWaveStubs, nowMs],
  );
  const { visible: headerEntries, overflowCount: headerOverflowCount } = useMemo(
    () => selectHeaderWaveClocks(entries, 2),
    [entries],
  );

  const liveCount = entries.filter((e) => e.status === 'live').length;
  const scheduledCount = entries.filter((e) => e.status === 'scheduled').length;
  const wallClock = trimLiveSubMs(formatClockTime(nowMs)).slice(0, 8);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  if (variant === 'card') {
    return (
      <div className="space-y-2 w-full">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Timer className="w-4 h-4 text-red-700 dark:text-red-400 shrink-0" aria-hidden="true" />
            <span className="text-xs font-semibold uppercase tracking-wider text-[var(--text-primary)]">
              Gun Starts
            </span>
            <span className="text-xs font-mono text-[var(--text-secondary)] tabular-nums">
              {liveCount}/{entries.length} live
            </span>
          </div>
          {onOpenRaceStart && (
            <button
              type="button"
              onClick={onOpenRaceStart}
              className="min-h-8 px-2.5 rounded-lg border border-[var(--border-default)] bg-[var(--surface-inset)] text-xs font-semibold text-[var(--text-primary)] hover:border-red-600 transition-colors"
            >
              Manage
            </button>
          )}
        </div>
        {entries.length === 0 ? (
          <div className="glass-inset px-3 py-2 text-xs font-mono text-[var(--text-secondary)] tabular-nums">
            Clock {wallClock}
          </div>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
            {entries.map((entry) => (
              <div
                key={entry.key}
                className={`rounded-xl border px-3 py-2 flex items-center justify-between gap-2 tabular-nums ${
                  entry.status === 'live'
                    ? 'border-emerald-700/35 bg-emerald-500/10'
                    : entry.status === 'scheduled'
                      ? 'border-amber-700/35 bg-amber-500/10'
                      : 'border-[var(--border-default)] bg-[var(--surface-inset)]'
                }`}
              >
                <span className="text-xs font-semibold text-[var(--text-primary)] truncate">
                  {entry.label}
                  {entry.readinessPhase === 'PRE_START_READY' ? ' · READY' : ''}
                </span>
                <span
                  className={`font-mono text-xs font-semibold shrink-0 ${
                    entry.status === 'live'
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : entry.status === 'scheduled'
                        ? 'text-amber-800 dark:text-amber-300'
                        : 'text-[var(--text-secondary)]'
                  }`}
                >
                  {entry.displayClock}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  // Desktop top navbar indicator: shows all distances simultaneously in a crisp, scannable bar
  // with a click-to-open dropdown for full details & quick start controls.
  const pillStyle = (entry: WaveClockEntry) => {
    if (entry.status === 'live') {
      return 'border-emerald-400/40 bg-emerald-500/15 text-emerald-200';
    }
    if (entry.status === 'scheduled') {
      return 'border-amber-400/40 bg-amber-500/15 text-amber-200';
    }
    return 'border-white/15 bg-white/5 text-white/75';
  };

  return (
    <div ref={containerRef} className="relative shrink-0">
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label="Multi-distance gun start clocks"
        className="inline-flex items-center gap-2 rounded-xl border border-white/15 bg-white/5 hover:bg-white/10 px-2.5 min-h-11 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400"
      >
        <Timer
          className={`w-4 h-4 shrink-0 ${
            liveCount > 0 ? 'text-emerald-400' : scheduledCount > 0 ? 'text-amber-300' : 'text-red-400'
          }`}
          aria-hidden="true"
        />
        {entries.length === 0 ? (
          <span className="font-mono text-xs font-semibold text-white tabular-nums">Clock {wallClock}</span>
        ) : (
          <div className="flex items-center gap-1.5">
            {headerEntries.map((entry, idx) => (
              <span
                key={entry.key}
                className={`${idx === 1 ? 'hidden 2xl:inline-flex' : 'inline-flex'} items-center gap-1.5 rounded-lg border px-2 py-1 text-xs font-mono font-semibold tabular-nums whitespace-nowrap ${pillStyle(entry)}`}
              >
                <span className="font-sans text-white/95">{entry.label}</span>
                <span>{entry.displayClock}</span>
              </span>
            ))}
            {(headerOverflowCount > 0 || entries.length > 1) && (
              <>
                {entries.length > 1 && (
                  <span className="inline 2xl:hidden text-xs font-mono font-semibold text-white/75 px-1 tabular-nums">
                    +{entries.length - 1}
                  </span>
                )}
                {headerOverflowCount > 0 && (
                  <span className="hidden 2xl:inline text-xs font-mono font-semibold text-white/75 px-1 tabular-nums">
                    +{headerOverflowCount}
                  </span>
                )}
              </>
            )}
          </div>
        )}
        <ChevronDown
          className={`w-3.5 h-3.5 text-white/70 shrink-0 transition-transform duration-150 ${open ? 'rotate-180' : ''}`}
          aria-hidden="true"
        />
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Distance Gun Starts"
          className="fixed right-4 top-16 z-50 w-80 max-w-[calc(100vw-2rem)] rounded-2xl border border-[var(--border-strong)] bg-[var(--surface-card)] shadow-2xl p-3 space-y-3"
        >
          <div className="flex items-center justify-between gap-2 pb-2 border-b border-[var(--border-default)]">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wider text-[var(--text-primary)]">
                Gun Starts ({liveCount}/{entries.length} live)
              </p>
              <p className="text-xs font-mono text-[var(--text-secondary)] tabular-nums">
                Clock {wallClock}
                {autoArmEnabled ? ' · T-5s RFID On' : ''}
              </p>
            </div>
            {onOpenRaceStart && (
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  onOpenRaceStart();
                }}
                className="min-h-9 px-3 rounded-xl bg-red-700 hover:bg-red-600 text-xs font-semibold text-white transition-colors"
              >
                Race Start
              </button>
            )}
          </div>

          <div className="space-y-2 max-h-72 overflow-y-auto pr-0.5">
            {entries.length === 0 ? (
              <p className="text-xs text-[var(--text-secondary)] py-2">
                No race distances configured yet.
              </p>
            ) : (
              entries.map((entry) => (
                <div
                  key={entry.key}
                  className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] px-3 py-2 flex items-center justify-between gap-2"
                >
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-[var(--text-primary)] truncate">
                      {entry.label}
                      {entry.readinessPhase === 'PRE_START_READY' && (
                        <span className="ml-1.5 text-xs font-mono px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-700 dark:text-sky-300">
                          READY
                        </span>
                      )}
                    </p>
                    <p className="text-xs font-mono text-[var(--text-secondary)] tabular-nums">
                      {entry.startTime ? `Gun ${formatClockTime(entry.startTime).slice(0, 8)}` : 'Not started'}
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span
                      className={`font-mono text-xs font-semibold tabular-nums px-2 py-1 rounded-lg border ${
                        entry.status === 'live'
                          ? 'border-emerald-700/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
                          : entry.status === 'scheduled'
                            ? 'border-amber-700/35 bg-amber-500/10 text-amber-800 dark:text-amber-300'
                            : 'border-[var(--border-default)] bg-[var(--surface-card)] text-[var(--text-secondary)]'
                      }`}
                    >
                      {entry.displayClock}
                    </span>
                    {entry.status === 'standby' && canStartWave && !race.completedAt && onQuickStartWave && (
                      <button
                        type="button"
                        onClick={() => {
                          onQuickStartWave(entry.waveKey);
                        }}
                        className="min-h-9 px-2.5 rounded-lg bg-red-700 hover:bg-red-600 text-white text-xs font-semibold inline-flex items-center gap-1 transition-colors"
                        title={`Start ${entry.label} wave now`}
                      >
                        <PlayCircle className="w-3.5 h-3.5" aria-hidden="true" />
                        Start
                      </button>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>

          {autoArmEnabled && (
            <div className="flex items-center gap-2 rounded-xl border border-emerald-700/30 bg-emerald-500/10 px-3 py-2 text-xs font-semibold text-emerald-800 dark:text-emerald-300">
              <Radio className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>Auto-arm Start RFID active (T-5s lead)</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
