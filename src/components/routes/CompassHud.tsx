import React, { useCallback, useEffect, useRef } from 'react';
import { AlertTriangle, Compass as CompassIcon, Navigation } from 'lucide-react';
import {
  cardinalDirectionLabel,
  normalizeAngleDeg,
  shortestAngleDeltaDeg,
  type FusedHeadingSource,
} from '../../lib/routes/compassFusion';
import type { HeadingStream } from '../../lib/routes/headingStream';

export interface CompassHudProps {
  headingDeg: number | null;
  mapBearingDeg?: number;
  source?: FusedHeadingSource;
  needsCalibration?: boolean;
  headingUpMode?: boolean;
  onToggleHeadingUp?: () => void;
  onResetNorth?: () => void;
  permissionState?: 'granted' | 'prompt' | 'denied' | 'unsupported';
  onRequestPermission?: () => void;
  compact?: boolean;
  headingStream?: HeadingStream | null;
  subscribeMapBearing?: (listener: (bearingDeg: number) => void) => () => void;
  getMapBearingDeg?: () => number;
}

export default function CompassHud({
  headingDeg,
  mapBearingDeg = 0,
  source = 'none',
  needsCalibration = false,
  headingUpMode = false,
  onToggleHeadingUp,
  onResetNorth,
  permissionState = 'granted',
  onRequestPermission,
  compact = false,
  headingStream = null,
  subscribeMapBearing,
  getMapBearingDeg,
}: CompassHudProps) {
  const northRingRef = useRef<SVGGElement | null>(null);
  const needleGroupRef = useRef<SVGGElement | null>(null);
  const standbyDotRef = useRef<SVGCircleElement | null>(null);
  const compactBadgeRef = useRef<HTMLSpanElement | null>(null);
  const expandedDegRef = useRef<HTMLSpanElement | null>(null);
  const expandedCardinalRef = useRef<HTMLSpanElement | null>(null);

  const liveHeadingRef = useRef<number | null>(
    headingStream ? headingStream.getSnapshot().headingDeg : headingDeg,
  );
  const liveBearingRef = useRef<number>(
    getMapBearingDeg ? getMapBearingDeg() : mapBearingDeg,
  );

  if (!headingStream) {
    liveHeadingRef.current = headingDeg;
  }
  if (!subscribeMapBearing) {
    liveBearingRef.current = getMapBearingDeg ? getMapBearingDeg() : mapBearingDeg;
  }

  const isImperative = Boolean(headingStream || subscribeMapBearing);

  const syncDomAngles = useCallback(() => {
    const bearing = liveBearingRef.current;
    const heading = liveHeadingRef.current;
    const hasHeading = typeof heading === 'number' && Number.isFinite(heading);
    const northNeedleDeg = normalizeAngleDeg(-bearing);

    if (northRingRef.current) {
      northRingRef.current.style.transform = `rotate(${northNeedleDeg}deg)`;
    }

    if (hasHeading) {
      const pointerDeg = normalizeAngleDeg(heading! - bearing);
      if (needleGroupRef.current) {
        needleGroupRef.current.style.display = 'inline';
        needleGroupRef.current.style.transform = `rotate(${pointerDeg}deg)`;
      }
      if (standbyDotRef.current) {
        standbyDotRef.current.style.display = 'none';
      }
      const rounded = Math.round(normalizeAngleDeg(heading!));
      const cardinal = cardinalDirectionLabel(rounded);
      const degStr = `${String(rounded).padStart(3, '0')}°`;
      if (compactBadgeRef.current) {
        compactBadgeRef.current.style.display = 'inline-flex';
        compactBadgeRef.current.textContent = `${degStr} ${cardinal}`;
      }
      if (expandedDegRef.current) {
        expandedDegRef.current.textContent = degStr;
      }
      if (expandedCardinalRef.current) {
        expandedCardinalRef.current.textContent = cardinal;
      }
    } else {
      if (needleGroupRef.current) {
        needleGroupRef.current.style.display = 'none';
      }
      if (standbyDotRef.current) {
        standbyDotRef.current.style.display = 'inline';
      }
      if (compactBadgeRef.current) {
        compactBadgeRef.current.style.display = 'none';
        compactBadgeRef.current.textContent = '';
      }
      if (expandedDegRef.current) {
        expandedDegRef.current.textContent = '---°';
      }
      if (expandedCardinalRef.current) {
        expandedCardinalRef.current.textContent = '--';
      }
    }
  }, []);

  useEffect(() => {
    if (headingStream) {
      liveHeadingRef.current = headingStream.getSnapshot().headingDeg;
    } else {
      liveHeadingRef.current = headingDeg;
    }
    if (getMapBearingDeg) {
      liveBearingRef.current = getMapBearingDeg();
    } else {
      liveBearingRef.current = mapBearingDeg;
    }
    syncDomAngles();

    const unsubHeading = headingStream
      ? headingStream.subscribe((snapshot) => {
          liveHeadingRef.current = snapshot.headingDeg;
          syncDomAngles();
        })
      : undefined;

    const unsubBearing = subscribeMapBearing
      ? subscribeMapBearing((bearingDeg) => {
          liveBearingRef.current = bearingDeg;
          syncDomAngles();
        })
      : undefined;

    return () => {
      unsubHeading?.();
      unsubBearing?.();
    };
  }, [headingStream, subscribeMapBearing, headingDeg, mapBearingDeg, getMapBearingDeg, syncDomAngles]);

  const initialHeading = liveHeadingRef.current;
  const hasHeading = typeof initialHeading === 'number' && Number.isFinite(initialHeading);
  const roundedDeg = hasHeading ? Math.round(normalizeAngleDeg(initialHeading!)) : null;
  const cardinal = cardinalDirectionLabel(roundedDeg);
  const initialBearing = liveBearingRef.current;
  const northNeedleDeg = normalizeAngleDeg(-initialBearing);
  const headingPointerDeg = hasHeading ? normalizeAngleDeg(initialHeading! - initialBearing) : 0;

  const sourceLabel =
    source === 'fused'
      ? 'Fused'
      : source === 'compass'
        ? 'Compass'
        : source === 'gps'
          ? 'GPS'
          : source === 'route-tangent'
            ? 'Route'
            : 'Standby';

  const handleDialClick = () => {
    if (permissionState === 'prompt' && onRequestPermission) {
      onRequestPermission();
    }
    const liveBearing = getMapBearingDeg ? getMapBearingDeg() : mapBearingDeg;
    const offNorth = Math.abs(shortestAngleDeltaDeg(0, liveBearing)) > 2;
    if (headingUpMode) {
      if (onResetNorth) onResetNorth();
      else onToggleHeadingUp?.();
    } else if (offNorth && onResetNorth) {
      onResetNorth();
    } else if (onToggleHeadingUp) {
      onToggleHeadingUp();
    } else if (onResetNorth) {
      onResetNorth();
    }
  };

  const dialSvg = (
    <svg
      viewBox="0 0 44 44"
      className="size-9 overflow-visible"
      aria-hidden="true"
    >
      <circle
        cx="22"
        cy="22"
        r="18"
        fill="none"
        stroke="currentColor"
        strokeOpacity="0.22"
        strokeWidth="1.5"
      />
      <g
        ref={northRingRef}
        style={{
          transform: `rotate(${northNeedleDeg}deg)`,
          transformOrigin: '22px 22px',
        }}
        className={isImperative ? undefined : 'motion-safe:transition-transform motion-safe:duration-200'}
      >
        <text
          x="22"
          y="9.5"
          textAnchor="middle"
          fontSize="7"
          fontWeight="700"
          fill="#dc2626"
        >
          N
        </text>
        <line x1="22" y1="36.5" x2="22" y2="39.5" stroke="currentColor" strokeOpacity="0.4" strokeWidth="1.5" />
        <line x1="36.5" y1="22" x2="39.5" y2="22" stroke="currentColor" strokeOpacity="0.4" strokeWidth="1.5" />
        <line x1="4.5" y1="22" x2="7.5" y2="22" stroke="currentColor" strokeOpacity="0.4" strokeWidth="1.5" />
      </g>

      <g
        ref={needleGroupRef}
        style={{
          display: hasHeading ? 'inline' : 'none',
          transform: `rotate(${headingPointerDeg}deg)`,
          transformOrigin: '22px 22px',
        }}
        className={isImperative ? undefined : 'motion-safe:transition-transform motion-safe:duration-150'}
      >
        <polygon points="22,11 26,23 22,20 18,23" fill="#dc2626" />
        <polygon points="22,33 25,24 22,26 19,24" fill="currentColor" fillOpacity="0.35" />
        <circle cx="22" cy="22" r="2.2" fill="#ffffff" stroke="#dc2626" strokeWidth="1.2" />
      </g>
      <circle
        ref={standbyDotRef}
        cx="22"
        cy="22"
        r="3"
        fill="currentColor"
        fillOpacity="0.4"
        style={{ display: hasHeading ? 'none' : 'inline' }}
      />
    </svg>
  );

  const dialAriaLabel =
    roundedDeg !== null
      ? `Compass heading ${roundedDeg} degrees ${cardinal}. ${headingUpMode ? 'Track-up active, tap to reset north.' : 'North-up active, tap for track-up.'}`
      : headingUpMode
        ? 'Track-up active. Tap to reset north.'
        : 'Compass dial. Tap to rotate map with your heading.';

  return (
    <div
      role="region"
      aria-label="Live compass and map orientation"
      className={`pointer-events-auto flex flex-col gap-1.5 ${compact ? 'items-start' : 'items-end'}`}
    >
      {compact ? (
        <div className="flex flex-col items-center">
          <button
            type="button"
            onClick={handleDialClick}
            aria-pressed={headingUpMode}
            aria-label={dialAriaLabel}
            title={headingUpMode ? 'Track-Up active (tap for North-Up)' : 'North-Up (tap for Track-Up)'}
            className={`relative grid size-11 shrink-0 place-items-center rounded-full border shadow-sm transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500 ${
              headingUpMode
                ? 'border-red-600 bg-[var(--surface-card)]/95 ring-2 ring-red-600/40 text-red-700 dark:border-red-500 dark:text-red-400'
                : 'border-[var(--border-default)] bg-[var(--surface-card)]/95 text-[var(--text-primary)] hover:border-red-600/60'
            }`}
          >
            {dialSvg}
          </button>
          <span
            ref={compactBadgeRef}
            style={{ display: hasHeading ? 'inline-flex' : 'none' }}
            className="-mt-1.5 z-10 items-center rounded-full border border-[var(--border-default)] bg-[var(--surface-card)]/95 px-1.5 py-0.5 font-mono text-[10px] font-semibold leading-none tabular-nums text-[var(--text-primary)] shadow-sm"
          >
            {roundedDeg !== null ? `${String(roundedDeg).padStart(3, '0')}° ${cardinal}` : ''}
          </span>
        </div>
      ) : (
        <div className="flex items-center gap-2 rounded-2xl border border-[var(--border-default)] bg-[var(--surface-card)]/95 px-2.5 py-1.5 shadow-sm">
          <button
            type="button"
            onClick={handleDialClick}
            aria-pressed={headingUpMode}
            aria-label={dialAriaLabel}
            title={headingUpMode ? 'Track-Up active (tap for North-Up)' : 'North-Up (tap for Track-Up)'}
            className={`relative grid size-11 shrink-0 place-items-center rounded-full border transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500 ${
              headingUpMode
                ? 'border-red-600 bg-red-700/12 text-red-700 dark:border-red-500 dark:bg-red-500/20 dark:text-red-300'
                : 'border-[var(--border-default)] bg-[var(--surface-inset)] text-[var(--text-primary)] hover:border-red-600/60'
            }`}
          >
            {dialSvg}
          </button>

          <div className="min-w-0 pr-1 text-left">
            <div className="flex items-baseline gap-1 font-mono text-xs font-semibold tabular-nums text-[var(--text-primary)]">
              <span ref={expandedDegRef}>
                {roundedDeg !== null ? `${String(roundedDeg).padStart(3, '0')}°` : '---°'}
              </span>
              <span ref={expandedCardinalRef} className="text-red-700 dark:text-red-400">
                {cardinal}
              </span>
            </div>
            <div className="flex items-center gap-1 text-xs text-[var(--text-secondary)]">
              <span>{headingUpMode ? 'Track Up' : 'North Up'}</span>
              <span aria-hidden="true">·</span>
              <span>{sourceLabel}</span>
            </div>
          </div>

          {onToggleHeadingUp && (
            <button
              type="button"
              onClick={onToggleHeadingUp}
              aria-pressed={headingUpMode}
              aria-label={headingUpMode ? 'Switch map to North-Up mode' : 'Switch map to Heading-Up mode'}
              title={headingUpMode ? 'Switch to North-Up' : 'Rotate map to my heading'}
              className={`min-h-9 px-2.5 rounded-xl border text-xs font-semibold inline-flex items-center gap-1 cursor-pointer transition-colors ${
                headingUpMode
                  ? 'border-red-600 bg-red-700 text-white'
                  : 'border-[var(--border-default)] bg-[var(--surface-inset)] text-[var(--text-primary)] hover:border-red-600/60'
              }`}
            >
              {headingUpMode ? (
                <Navigation className="size-3.5 shrink-0" aria-hidden="true" />
              ) : (
                <CompassIcon className="size-3.5 shrink-0" aria-hidden="true" />
              )}
              <span className="hidden sm:inline">{headingUpMode ? 'Track Up' : 'North'}</span>
            </button>
          )}
        </div>
      )}

      {!compact && permissionState === 'prompt' && onRequestPermission && (
        <button
          type="button"
          onClick={onRequestPermission}
          className="min-h-9 rounded-xl border border-red-600/40 bg-[var(--surface-card)]/95 px-2.5 text-xs font-semibold text-red-700 dark:text-red-300 shadow-sm hover:bg-red-600/10 cursor-pointer transition-colors"
        >
          Enable compass sensor
        </button>
      )}

      {needsCalibration && (
        <div
          role="status"
          className="flex items-center gap-1.5 rounded-xl border border-amber-600/45 bg-[var(--surface-card)]/95 px-2.5 py-1 text-xs font-semibold text-amber-900 dark:text-amber-300 shadow-sm max-w-[220px]"
        >
          <AlertTriangle className="size-3.5 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden="true" />
          <span className="truncate">Wave phone in figure-8 to calibrate compass</span>
        </div>
      )}
    </div>
  );
}
