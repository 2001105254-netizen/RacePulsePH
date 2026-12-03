import { useEffect, useId, useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, Share2, Sparkles, X } from 'lucide-react';
import type { AthleteProgression, BadgeDefinition, UserBadgeAward } from '../../lib/badges/types';
import {
  computeRunnerRewind,
  type RewindSlide,
  type RewindTimeframe,
} from '../../lib/rewind/computeRunnerRewind';
import type { RecordedRunSummary } from '../../lib/runs/types';
import DialogSurface from '../ui/DialogSurface';

export interface RunnerRewindModalProps {
  open: boolean;
  onClose: () => void;
  runs: readonly RecordedRunSummary[];
  progression: AthleteProgression;
  awards: readonly UserBadgeAward[];
  badges: readonly BadgeDefinition[];
  runnerName: string;
  onShareSlide?: (slide: RewindSlide) => void;
}

const TIMEFRAME_OPTIONS: readonly { key: RewindTimeframe; label: string }[] = [
  { key: 'month', label: 'This Month' },
  { key: 'year', label: 'This Year' },
  { key: 'all_time', label: 'All-Time' },
];

export default function RunnerRewindModal({
  open,
  onClose,
  runs,
  progression,
  awards,
  badges,
  runnerName,
  onShareSlide,
}: RunnerRewindModalProps) {
  const baseId = useId();
  const [timeframe, setTimeframe] = useState<RewindTimeframe>('month');
  const [slideIdx, setSlideIdx] = useState(0);

  const rewind = useMemo(
    () =>
      computeRunnerRewind({
        runs,
        progression,
        awards,
        badges,
        timeframe,
      }),
    [runs, progression, awards, badges, timeframe],
  );

  useEffect(() => {
    setSlideIdx(0);
  }, [timeframe, open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'ArrowRight') {
        setSlideIdx((prev) => Math.min(rewind.slides.length - 1, prev + 1));
      } else if (e.key === 'ArrowLeft') {
        setSlideIdx((prev) => Math.max(0, prev - 1));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, rewind.slides.length]);

  if (!open) return null;

  const activeSlide = rewind.slides[Math.min(slideIdx, Math.max(0, rewind.slides.length - 1))];

  return (
    <DialogSurface
      variant="sheet"
      dismissOnBackdropClick
      maxWidthCss="32rem"
      titleId={`${baseId}-title`}
      onRequestClose={onClose}
      bodyClassName="p-4 sm:p-5 space-y-4"
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2
            id={`${baseId}-title`}
            className="font-display font-semibold text-lg text-[var(--text-primary)] inline-flex items-center gap-2"
          >
            <Sparkles className="w-4 h-4 text-red-600 dark:text-red-400 shrink-0" aria-hidden="true" />
            <span>Your Running Rewind</span>
          </h2>
          <p className="text-xs text-[var(--text-secondary)]">
            {runnerName} · Verified RacePulsePH highlights
          </p>
        </div>

        <button
          type="button"
          onClick={onClose}
          aria-label="Close Running Rewind"
          className="min-h-11 min-w-11 flex items-center justify-center rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer shrink-0"
        >
          <X className="w-4 h-4" aria-hidden="true" />
        </button>
      </div>

      {/* Timeframe selector */}
      <div className="grid grid-cols-3 gap-1.5 p-1 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)]">
        {TIMEFRAME_OPTIONS.map((opt) => (
          <button
            key={opt.key}
            type="button"
            aria-pressed={timeframe === opt.key}
            onClick={() => setTimeframe(opt.key)}
            className={`min-h-11 px-2.5 rounded-lg text-xs font-semibold cursor-pointer transition-colors ${
              timeframe === opt.key
                ? 'bg-red-700 text-white'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            {opt.label}
          </button>
        ))}
      </div>

      {/* Story Card Stage */}
      {activeSlide && (
        <section
          aria-live="polite"
          className="rounded-2xl border border-red-600/35 bg-[#121318] text-white p-5 space-y-4 shadow-md"
        >
          {/* Progress segments */}
          <div className="flex items-center gap-1.5" role="tablist" aria-label="Rewind slides">
            {rewind.slides.map((s, idx) => (
              <button
                key={s.id}
                type="button"
                role="tab"
                aria-selected={idx === slideIdx}
                aria-label={`Slide ${idx + 1}: ${s.title}`}
                onClick={() => setSlideIdx(idx)}
                className="flex-1 py-2 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400 rounded"
              >
                <span
                  className={`block h-1.5 rounded-full transition-colors duration-200 ${
                    idx <= slideIdx ? 'bg-red-500' : 'bg-white/20'
                  }`}
                />
              </button>
            ))}
          </div>

          <div className="space-y-1">
            <p className="text-xs font-mono uppercase tracking-wide text-red-400">
              {activeSlide.kicker}
            </p>
            <h3 className="font-display font-semibold text-lg text-white leading-snug">
              {activeSlide.title}
            </h3>
          </div>

          <p className="font-display font-bold text-4xl sm:text-5xl tabular-nums text-white tracking-tight">
            {activeSlide.headlineStat}
          </p>

          <p className="text-xs text-zinc-300 leading-relaxed">{activeSlide.subtitle}</p>

          <dl className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-2">
            {activeSlide.stats.map((stat) => (
              <div
                key={stat.label}
                className="rounded-xl border border-white/10 bg-white/5 px-3 py-2"
              >
                <dt className="text-[11px] text-zinc-400">{stat.label}</dt>
                <dd className="font-mono text-sm font-semibold tabular-nums text-white mt-0.5">
                  {stat.value}
                </dd>
              </div>
            ))}
          </dl>
        </section>
      )}

      {/* Navigation & Share Footer */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={slideIdx === 0}
            onClick={() => setSlideIdx((prev) => Math.max(0, prev - 1))}
            aria-label="Previous rewind slide"
            className="min-h-11 min-w-11 px-3 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] text-[var(--text-primary)] disabled:opacity-40 cursor-pointer inline-flex items-center justify-center"
          >
            <ChevronLeft className="w-4 h-4" aria-hidden="true" />
          </button>
          <span className="text-xs font-mono tabular-nums text-[var(--text-secondary)]">
            {slideIdx + 1} / {rewind.slides.length}
          </span>
          <button
            type="button"
            disabled={slideIdx >= rewind.slides.length - 1}
            onClick={() => setSlideIdx((prev) => Math.min(rewind.slides.length - 1, prev + 1))}
            aria-label="Next rewind slide"
            className="min-h-11 min-w-11 px-3 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] text-[var(--text-primary)] disabled:opacity-40 cursor-pointer inline-flex items-center justify-center"
          >
            <ChevronRight className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>

        {onShareSlide && activeSlide && (
          <button
            type="button"
            onClick={() => onShareSlide(activeSlide)}
            className="min-h-11 px-4 rounded-xl bg-red-700 hover:bg-red-600 text-white text-xs font-semibold inline-flex items-center gap-2 cursor-pointer"
          >
            <Share2 className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>Share Slide</span>
          </button>
        )}
      </div>
    </DialogSurface>
  );
}
