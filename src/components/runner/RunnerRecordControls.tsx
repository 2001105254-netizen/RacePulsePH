import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronsRight, RefreshCw } from 'lucide-react';

export interface SlideToStartControlProps {
  label?: string;
  loadingLabel?: string;
  disabled?: boolean;
  loading?: boolean;
  onComplete: () => void;
}

const THUMB_SIZE_PX = 44;
const TRACK_PADDING_PX = 6;
const COMPLETE_THRESHOLD = 0.72;
const DRAG_INTENT_PX = 6;

/**
 * Tactile slide-to-start pill control matching RacePulsePH System Red accents.
 * Supports pointer drag, single-tap fallback, and keyboard activation.
 */
export function SlideToStartControl({
  label = 'Slide to start run',
  loadingLabel = 'Loading course...',
  disabled = false,
  loading = false,
  onComplete,
}: SlideToStartControlProps) {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const pointerStateRef = useRef<{
    pointerId: number;
    startX: number;
    maxTravel: number;
    dragged: boolean;
  } | null>(null);

  const [offsetPx, setOffsetPx] = useState(0);
  const [maxTravelPx, setMaxTravelPx] = useState(200);
  const [isDragging, setIsDragging] = useState(false);

  const inactive = disabled || loading;

  const measureMaxTravel = useCallback(() => {
    const el = trackRef.current;
    if (!el) return 200;
    const travel = Math.max(1, el.clientWidth - TRACK_PADDING_PX * 2 - THUMB_SIZE_PX);
    setMaxTravelPx(travel);
    return travel;
  }, []);

  useEffect(() => {
    measureMaxTravel();
    const el = trackRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(() => {
      measureMaxTravel();
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [measureMaxTravel]);

  useEffect(() => {
    if (inactive) {
      pointerStateRef.current = null;
      setIsDragging(false);
      setOffsetPx(0);
    }
  }, [inactive]);

  const progress = maxTravelPx > 0 ? Math.min(1, Math.max(0, offsetPx / maxTravelPx)) : 0;
  const labelOpacity = progress > 0.35 ? Math.max(0.15, 1 - (progress - 0.35) * 1.4) : 1;

  const triggerComplete = useCallback(() => {
    if (inactive) return;
    setIsDragging(false);
    setOffsetPx(0);
    onComplete();
  }, [inactive, onComplete]);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (inactive) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const maxTravel = measureMaxTravel();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore pointer capture failures in synthetic environments.
    }
    pointerStateRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      maxTravel,
      dragged: false,
    };
    setIsDragging(true);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const state = pointerStateRef.current;
    if (!state || state.pointerId !== e.pointerId) return;
    const dx = e.clientX - state.startX;
    if (!state.dragged && Math.abs(dx) >= DRAG_INTENT_PX) {
      state.dragged = true;
    }
    const clamped = Math.min(state.maxTravel, Math.max(0, dx));
    setOffsetPx(clamped);
  };

  const finishPointer = (e: React.PointerEvent<HTMLDivElement>, cancelled: boolean) => {
    const state = pointerStateRef.current;
    if (!state || state.pointerId !== e.pointerId) return;
    pointerStateRef.current = null;
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // Ignore release errors when pointer already left capture.
    }
    setIsDragging(false);

    if (cancelled) {
      setOffsetPx(0);
      return;
    }

    const dx = e.clientX - state.startX;
    const clamped = Math.min(state.maxTravel, Math.max(0, dx));
    if (state.dragged) {
      if (clamped >= state.maxTravel * COMPLETE_THRESHOLD) {
        triggerComplete();
      } else {
        setOffsetPx(0);
      }
      return;
    }

    // Single tap / click triggers start immediately for accessibility and desktop ease.
    triggerComplete();
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (inactive) return;
    if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowRight') {
      e.preventDefault();
      triggerComplete();
    }
  };

  const fillWidthPx = THUMB_SIZE_PX + offsetPx;

  return (
    <div
      ref={trackRef}
      role="button"
      tabIndex={inactive ? -1 : 0}
      aria-label={loading ? loadingLabel : `${label} (slide or tap)`}
      aria-disabled={inactive}
      data-testid="slide-to-start-run"
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={(e) => finishPointer(e, false)}
      onPointerCancel={(e) => finishPointer(e, true)}
      onKeyDown={handleKeyDown}
      className={`relative h-14 w-full rounded-full border border-[var(--border-default)] bg-[var(--surface-inset)] p-1.5 select-none touch-none overflow-hidden focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400 ${
        inactive ? 'opacity-60 cursor-not-allowed' : 'cursor-pointer hover:border-red-600/45'
      }`}
    >
      <div
        aria-hidden="true"
        style={{ width: `${fillWidthPx}px` }}
        className={`pointer-events-none absolute inset-y-1.5 left-1.5 rounded-full bg-red-700/15 dark:bg-red-500/20 ${
          isDragging ? '' : 'motion-safe:transition-[width] motion-safe:duration-200'
        }`}
      />

      <div
        aria-hidden="true"
        style={{
          transform: `translateX(${offsetPx}px)`,
        }}
        className={`relative z-10 size-11 rounded-full bg-red-700 hover:bg-red-600 text-white shadow-sm flex items-center justify-center ${
          isDragging ? '' : 'motion-safe:transition-transform motion-safe:duration-200'
        }`}
      >
        {loading ? (
          <RefreshCw className="size-5 motion-safe:animate-spin" aria-hidden="true" />
        ) : (
          <ChevronsRight className="size-5" aria-hidden="true" />
        )}
      </div>

      <span
        style={{ opacity: labelOpacity }}
        className="pointer-events-none absolute inset-0 flex items-center justify-center pl-12 pr-4 text-sm font-semibold text-[var(--text-primary)] truncate"
      >
        {loading ? loadingLabel : label}
      </span>
    </div>
  );
}
