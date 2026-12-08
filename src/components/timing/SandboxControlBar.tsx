import { useState } from 'react';
import { ChevronDown, FastForward, FlaskConical, Play, RotateCcw, X } from 'lucide-react';
import { formatClockTime } from '../../lib/preciseTime';

export type SyntheticScenarioKind = 'valid-flow' | 'missing-checkin' | 'late-no-start' | 'out-of-sequence';

interface SandboxControlBarProps {
  sessionId: string;
  virtualNowMs: number;
  speedMultiplier: 1 | 10 | 60;
  onChangeSpeed: (speed: 1 | 10 | 60) => void;
  onAdvanceTimeMs: (deltaMs: number) => void;
  onInjectScenario: (scenario: SyntheticScenarioKind) => Promise<void> | void;
  onTriggerSimulatedGunStart: () => Promise<void> | void;
  onResetSandbox: () => Promise<void> | void;
  onExitTestMode: () => void;
}

export function SandboxControlBar({
  sessionId,
  virtualNowMs,
  speedMultiplier,
  onChangeSpeed,
  onAdvanceTimeMs,
  onInjectScenario,
  onTriggerSimulatedGunStart,
  onResetSandbox,
  onExitTestMode,
}: SandboxControlBarProps) {
  const [expanded, setExpanded] = useState(true);

  return (
    <section
      role="region"
      aria-label="Practice Mode Controls"
      className="mx-0 lg:mx-4 mt-2 rounded-2xl border-2 border-amber-500/70 bg-amber-500/15 px-4 py-3 space-y-2 shrink-0"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <span className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-2.5 py-1 text-xs font-sans font-semibold text-black">
            <FlaskConical className="w-3.5 h-3.5" aria-hidden="true" />
            Practice Mode
          </span>
          <span className="text-xs font-mono font-semibold text-amber-900 dark:text-amber-200 tabular-nums">
            Clock: {formatClockTime(new Date(virtualNowMs).toISOString()).slice(0, 8)}
          </span>
          <span
            title={`Practice session ${sessionId}`}
            className="hidden sm:inline text-xs font-sans font-semibold px-2 py-0.5 rounded border border-amber-700/35 bg-amber-500/10 text-amber-900 dark:text-amber-200 truncate"
          >
            Practice Session
          </span>
          <span className="text-xs font-semibold text-amber-900/90 dark:text-amber-200/90">
            Practice data only: live race records and public results are locked.
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setExpanded((prev) => !prev)}
            aria-expanded={expanded}
            className="min-h-10 px-3 rounded-lg border border-amber-700/40 bg-[var(--surface-card)] hover:border-amber-600 text-xs font-semibold text-[var(--text-primary)] inline-flex items-center gap-1.5 transition-colors"
          >
            <span>{expanded ? 'Hide Controls' : 'Show Controls'}</span>
            <ChevronDown className={`w-3.5 h-3.5 transition-transform ${expanded ? 'rotate-180' : ''}`} aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => void onResetSandbox()}
            className="min-h-10 px-3 rounded-lg border border-amber-700/40 bg-[var(--surface-card)] hover:border-red-600 text-xs font-semibold text-[var(--text-primary)] inline-flex items-center gap-1.5 transition-colors"
          >
            <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
            Reset
          </button>
          <button
            type="button"
            onClick={onExitTestMode}
            className="min-h-10 px-3 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-xs font-semibold inline-flex items-center gap-1 transition-colors"
          >
            <X className="w-3.5 h-3.5" aria-hidden="true" />
            Exit Test Mode
          </button>
        </div>
      </div>

      {expanded && (
        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-amber-700/25">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-xs font-semibold uppercase tracking-wider text-amber-900 dark:text-amber-200 mr-1">
              Clock:
            </span>
            {([1, 10, 60] as const).map((speed) => (
              <button
                key={speed}
                type="button"
                aria-pressed={speedMultiplier === speed}
                onClick={() => onChangeSpeed(speed)}
                className={`min-h-9 px-2.5 rounded-lg border text-xs font-mono font-semibold transition-colors ${
                  speedMultiplier === speed
                    ? 'border-amber-700 bg-amber-500 text-black'
                    : 'border-amber-700/35 bg-[var(--surface-card)] text-[var(--text-primary)]'
                }`}
              >
                {speed}x
              </button>
            ))}
            <button
              type="button"
              onClick={() => onAdvanceTimeMs(60_000)}
              className="min-h-9 px-2.5 rounded-lg border border-amber-700/35 bg-[var(--surface-card)] hover:border-amber-600 text-xs font-mono font-semibold text-[var(--text-primary)] inline-flex items-center gap-1"
            >
              <FastForward className="w-3 h-3" aria-hidden="true" /> +1m
            </button>
            <button
              type="button"
              onClick={() => onAdvanceTimeMs(5 * 60_000)}
              className="min-h-9 px-2.5 rounded-lg border border-amber-700/35 bg-[var(--surface-card)] hover:border-amber-600 text-xs font-mono font-semibold text-[var(--text-primary)]"
            >
              +5m
            </button>
            <button
              type="button"
              onClick={() => onAdvanceTimeMs(10 * 60_000)}
              className="min-h-9 px-2.5 rounded-lg border border-amber-700/35 bg-[var(--surface-card)] hover:border-amber-600 text-xs font-mono font-semibold text-[var(--text-primary)]"
            >
              +10m
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-xs font-semibold uppercase tracking-wider text-amber-900 dark:text-amber-200 mr-1">
              Simulate:
            </span>
            <button
              type="button"
              onClick={() => void onTriggerSimulatedGunStart()}
              className="min-h-9 px-2.5 rounded-lg border border-emerald-700/40 bg-emerald-500/15 hover:bg-emerald-700 hover:text-white text-emerald-900 dark:text-emerald-200 text-xs font-semibold inline-flex items-center gap-1 transition-colors"
            >
              <Play className="w-3 h-3" aria-hidden="true" /> Test Gun Start
            </button>
            <button
              type="button"
              onClick={() => void onInjectScenario('valid-flow')}
              className="min-h-9 px-2.5 rounded-lg border border-amber-700/35 bg-[var(--surface-card)] hover:border-emerald-600 text-xs font-semibold text-[var(--text-primary)]"
            >
              Test Normal Run
            </button>
            <button
              type="button"
              onClick={() => void onInjectScenario('missing-checkin')}
              className="min-h-9 px-2.5 rounded-lg border border-amber-700/35 bg-[var(--surface-card)] hover:border-amber-600 text-xs font-semibold text-[var(--text-primary)]"
            >
              Test Missing Check-In
            </button>
            <button
              type="button"
              onClick={() => void onInjectScenario('late-no-start')}
              className="min-h-9 px-2.5 rounded-lg border border-amber-700/35 bg-[var(--surface-card)] hover:border-amber-600 text-xs font-semibold text-[var(--text-primary)]"
            >
              Test Late without Start
            </button>
            <button
              type="button"
              onClick={() => void onInjectScenario('out-of-sequence')}
              className="min-h-9 px-2.5 rounded-lg border border-amber-700/35 bg-[var(--surface-card)] hover:border-rose-600 text-xs font-semibold text-[var(--text-primary)]"
            >
              Test Out of Order
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
