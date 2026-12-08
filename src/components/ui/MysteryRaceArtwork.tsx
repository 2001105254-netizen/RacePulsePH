import { HelpCircle, Lock } from 'lucide-react';

interface MysteryRaceArtworkProps {
  raceName?: string;
  compact?: boolean;
  className?: string;
}

export function MysteryRaceArtwork({
  raceName,
  compact = false,
  className = '',
}: MysteryRaceArtworkProps) {
  return (
    <div
      role="img"
      aria-label={raceName ? `${raceName} mystery race teaser` : 'Mystery race teaser'}
      className={`relative w-full h-full flex flex-col items-center justify-center overflow-hidden bg-[#141416] text-white select-none ${
        compact ? 'p-4 gap-1.5' : 'p-6 gap-2.5'
      } ${className}`}
    >
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_50%_40%,rgba(220,38,38,0.22),transparent_62%)]"
      />
      <div
        aria-hidden="true"
        className={`relative z-10 rounded-full border border-white/15 bg-white/5 flex items-center justify-center ${
          compact ? 'w-11 h-11' : 'w-14 h-14'
        }`}
      >
        <HelpCircle
          className={compact ? 'w-6 h-6 text-red-400' : 'w-8 h-8 text-red-400'}
          aria-hidden="true"
        />
      </div>
      <div className="relative z-10 text-center space-y-1 max-w-sm">
        <p className="inline-flex items-center gap-1.5 rounded-full border border-violet-400/35 bg-violet-500/15 px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-wider text-violet-200">
          <Lock className="w-3 h-3" aria-hidden="true" />
          <span>Mystery Race</span>
        </p>
        {raceName && !compact && (
          <p className="font-display text-base sm:text-lg font-semibold text-white line-clamp-1">
            {raceName}
          </p>
        )}
        <p className="text-xs text-zinc-300">
          Details locked until reveal
        </p>
      </div>
    </div>
  );
}

export function MysteryRaceDetailsNotice({ compact = false }: { compact?: boolean }) {
  return (
    <div
      className={`rounded-2xl border border-violet-500/30 bg-violet-500/10 text-left flex items-start gap-3 ${
        compact ? 'p-3.5' : 'p-4 sm:p-5'
      }`}
    >
      <span className="w-9 h-9 rounded-xl border border-violet-500/30 bg-violet-500/15 text-violet-700 dark:text-violet-300 flex items-center justify-center shrink-0">
        <Lock className="w-4 h-4" aria-hidden="true" />
      </span>
      <div className="min-w-0 space-y-1">
        <p className="font-display text-sm font-semibold text-[var(--text-primary)]">
          Mystery Race
        </p>
        <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
          Poster, route map, distances, inclusions, and registration stay hidden until the organizer reveals this event.
        </p>
      </div>
    </div>
  );
}
