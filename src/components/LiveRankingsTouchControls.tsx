import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Maximize2,
  Minimize2,
  Pause,
  Play,
  SlidersHorizontal,
  X,
} from 'lucide-react';

export interface LiveRankingsTouchControlsProps {
  distanceLabels: string[];
  selectedDistance: string;
  activeDivisionLabel?: string;
  divisionIndex: number;
  divisionCount: number;
  autoRotatePaused: boolean;
  canPageNext: boolean;
  pageLabel?: string;
  supportsFullscreen: boolean;
  isFullscreen: boolean;
  collapsed: boolean;
  onSelectAll: () => void;
  onSelectDistance: (distance: string) => void;
  onPrevDivision: () => void;
  onNextDivision: () => void;
  onNextPage: () => void;
  onTogglePause: () => void;
  onToggleFullscreen: () => void;
  onToggleCollapsed: () => void;
  onExit: () => void;
}

export default function LiveRankingsTouchControls({
  distanceLabels,
  selectedDistance,
  activeDivisionLabel,
  divisionIndex,
  divisionCount,
  autoRotatePaused,
  canPageNext,
  pageLabel,
  supportsFullscreen,
  isFullscreen,
  collapsed,
  onSelectAll,
  onSelectDistance,
  onPrevDivision,
  onNextDivision,
  onNextPage,
  onTogglePause,
  onToggleFullscreen,
  onToggleCollapsed,
  onExit,
}: LiveRankingsTouchControlsProps) {
  if (collapsed) {
    return (
      <nav
        aria-label="Mobile and iPad broadcast controls"
        className="fixed bottom-[max(1rem,env(safe-area-inset-bottom))] right-[max(1rem,env(safe-area-inset-right))] z-[130] flex items-center gap-2"
      >
        <button
          type="button"
          onClick={onToggleCollapsed}
          aria-label="Show touch controls"
          className="min-h-11 px-4 rounded-full border border-white/25 bg-[#111216]/95 backdrop-blur-md text-xs font-semibold text-[#f4f4f5] shadow-lg hover:bg-[#1f2028] transition-colors inline-flex items-center gap-1.5"
        >
          <SlidersHorizontal className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>Controls</span>
        </button>
        <button
          type="button"
          onClick={onExit}
          aria-label="Exit live rankings"
          className="min-h-11 px-4 rounded-full border border-[#ef4444]/60 bg-[#dc2626] hover:bg-[#b91c1c] text-xs font-semibold text-white shadow-lg transition-colors inline-flex items-center gap-1.5"
        >
          <X className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>Exit</span>
        </button>
      </nav>
    );
  }

  return (
    <nav
      aria-label="Mobile and iPad broadcast controls"
      className="sticky bottom-0 z-[130] mt-3 -mx-4 lg:-mx-6 shrink-0 border-t border-white/15 bg-[#111216]/95 backdrop-blur-md px-4 lg:px-6 pt-2.5 pb-[max(0.75rem,env(safe-area-inset-bottom))] space-y-2"
    >
      <div
        className="flex items-center gap-2 overflow-x-auto racepulse-horizontal-scroll pb-0.5"
        role="group"
        aria-label="Distance filter"
      >
        <button
          type="button"
          aria-pressed={selectedDistance === 'all'}
          onClick={onSelectAll}
          className={`min-h-11 shrink-0 rounded-xl border px-3.5 text-xs font-semibold transition-colors ${
            selectedDistance === 'all'
              ? 'border-[#dc2626] bg-[#dc2626] text-white'
              : 'border-white/15 bg-[#09090b] text-[#e4e4e7] hover:bg-white/10'
          }`}
        >
          All distances
        </button>
        {distanceLabels.map((label) => (
          <button
            key={label}
            type="button"
            aria-pressed={selectedDistance === label}
            onClick={() => onSelectDistance(label)}
            className={`min-h-11 shrink-0 rounded-xl border px-3.5 text-xs font-semibold tabular-nums transition-colors ${
              selectedDistance === label
                ? 'border-[#dc2626] bg-[#dc2626] text-white'
                : 'border-white/15 bg-[#09090b] text-[#e4e4e7] hover:bg-white/10'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          {selectedDistance !== 'all' && divisionCount > 1 && (
            <div className="flex items-center gap-1 rounded-xl border border-white/15 bg-[#09090b] p-0.5">
              <button
                type="button"
                onClick={onPrevDivision}
                aria-label="Previous category"
                className="min-h-11 min-w-11 rounded-lg px-2 text-xs font-semibold text-[#e4e4e7] hover:bg-white/10 transition-colors inline-flex items-center justify-center"
              >
                <ChevronLeft className="w-4 h-4" aria-hidden="true" />
              </button>
              <span className="px-2 text-xs font-semibold text-[#f4f4f5] tabular-nums truncate max-w-[160px] sm:max-w-[240px]">
                {activeDivisionLabel || 'Overall'} · {divisionIndex + 1}/{divisionCount}
              </span>
              <button
                type="button"
                onClick={onNextDivision}
                aria-label="Next category"
                className="min-h-11 min-w-11 rounded-lg px-2 text-xs font-semibold text-[#e4e4e7] hover:bg-white/10 transition-colors inline-flex items-center justify-center"
              >
                <ChevronRight className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>
          )}

          {selectedDistance === 'all' && distanceLabels.length > 0 && (
            <button
              type="button"
              onClick={onNextDivision}
              className="min-h-11 rounded-xl border border-white/15 bg-[#09090b] px-3 text-xs font-semibold text-[#e4e4e7] hover:bg-white/10 transition-colors inline-flex items-center gap-1.5"
            >
              <span>Categories</span>
              <ChevronRight className="w-4 h-4" aria-hidden="true" />
            </button>
          )}

          <button
            type="button"
            aria-pressed={autoRotatePaused}
            onClick={onTogglePause}
            className={`min-h-11 rounded-xl border px-3 text-xs font-semibold transition-colors inline-flex items-center gap-1.5 ${
              autoRotatePaused
                ? 'border-[#f59e0b]/60 bg-[#f59e0b]/20 text-[#fcd34d]'
                : 'border-white/15 bg-[#09090b] text-[#e4e4e7] hover:bg-white/10'
            }`}
          >
            {autoRotatePaused ? (
              <Play className="w-3.5 h-3.5" aria-hidden="true" />
            ) : (
              <Pause className="w-3.5 h-3.5" aria-hidden="true" />
            )}
            <span>{autoRotatePaused ? 'Resume' : 'Pause'}</span>
          </button>

          {canPageNext && (
            <button
              type="button"
              onClick={onNextPage}
              className="min-h-11 rounded-xl border border-white/15 bg-[#09090b] px-3 text-xs font-semibold text-[#e4e4e7] hover:bg-white/10 transition-colors inline-flex items-center gap-1.5 tabular-nums"
            >
              <span>{pageLabel ? `Page ${pageLabel}` : 'Next page'}</span>
              <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {supportsFullscreen && (
            <button
              type="button"
              aria-pressed={isFullscreen}
              onClick={onToggleFullscreen}
              aria-label={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
              className="min-h-11 rounded-xl border border-white/15 bg-[#09090b] px-3 text-xs font-semibold text-[#e4e4e7] hover:bg-white/10 transition-colors inline-flex items-center gap-1.5"
            >
              {isFullscreen ? (
                <Minimize2 className="w-3.5 h-3.5" aria-hidden="true" />
              ) : (
                <Maximize2 className="w-3.5 h-3.5" aria-hidden="true" />
              )}
              <span className="hidden sm:inline">{isFullscreen ? 'Window' : 'Fullscreen'}</span>
            </button>
          )}

          <button
            type="button"
            onClick={onToggleCollapsed}
            aria-label="Hide touch controls"
            className="min-h-11 rounded-xl border border-white/15 bg-[#09090b] px-3 text-xs font-semibold text-[#d4d4d8] hover:bg-white/10 transition-colors inline-flex items-center gap-1.5"
          >
            <ChevronDown className="w-4 h-4" aria-hidden="true" />
            <span>Hide</span>
          </button>

          <button
            type="button"
            onClick={onExit}
            aria-label="Exit live rankings"
            className="min-h-11 rounded-xl border border-[#ef4444]/60 bg-[#dc2626] hover:bg-[#b91c1c] px-3.5 text-xs font-semibold text-white transition-colors inline-flex items-center gap-1.5"
          >
            <X className="w-4 h-4" aria-hidden="true" />
            <span>Exit</span>
          </button>
        </div>
      </div>
    </nav>
  );
}
