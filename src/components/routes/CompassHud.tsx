import React from 'react';
import { AlertTriangle, Compass as CompassIcon, Navigation } from 'lucide-react';
import {
  cardinalDirectionLabel,
  normalizeAngleDeg,
  type FusedHeadingSource,
} from '../../lib/routes/compassFusion';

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
}: CompassHudProps) {
  const hasHeading = typeof headingDeg === 'number' && Number.isFinite(headingDeg);
  const roundedDeg = hasHeading ? Math.round(normalizeAngleDeg(headingDeg!)) : null;
  const cardinal = cardinalDirectionLabel(roundedDeg);
  // Dial needle points toward true North relative to current map bearing (or device heading in north-up mode)
  const northNeedleDeg = normalizeAngleDeg(-mapBearingDeg);
  const headingPointerDeg = hasHeading ? normalizeAngleDeg(headingDeg! - mapBearingDeg) : null;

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

  return (
    <div
      role="region"
      aria-label="Live compass and map orientation"
      className="pointer-events-auto flex flex-col items-end gap-1.5"
    >
      <div className="flex items-center gap-2 rounded-2xl border border-[var(--border-default)] bg-[var(--surface-card)]/95 px-2.5 py-1.5 shadow-sm">
        {/* Interactive Compass Rose Dial (tap to reset north or toggle heading-up) */}
        <button
          type="button"
          onClick={() => {
            if (Math.abs(mapBearingDeg) > 2 && onResetNorth) {
              onResetNorth();
            } else if (onToggleHeadingUp) {
              onToggleHeadingUp();
            } else if (onResetNorth) {
              onResetNorth();
            }
          }}
          aria-pressed={headingUpMode}
          aria-label={
            roundedDeg !== null
              ? `Compass heading ${roundedDeg} degrees ${cardinal}. ${headingUpMode ? 'Heading-up active, tap for north-up.' : 'North-up active, tap for heading-up.'}`
              : 'Compass dial. Tap to align map north.'
          }
          title={headingUpMode ? 'Heading-Up active (tap for North-Up)' : 'North-Up (tap for Heading-Up)'}
          className={`relative grid size-11 shrink-0 place-items-center rounded-full border transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500 ${
            headingUpMode
              ? 'border-red-600 bg-red-700/12 text-red-700 dark:border-red-500 dark:bg-red-500/20 dark:text-red-300'
              : 'border-[var(--border-default)] bg-[var(--surface-inset)] text-[var(--text-primary)] hover:border-red-600/60'
          }`}
        >
          <svg
            viewBox="0 0 44 44"
            className="size-9 overflow-visible"
            aria-hidden="true"
          >
            {/* Outer degree ring */}
            <circle
              cx="22"
              cy="22"
              r="18"
              fill="none"
              stroke="currentColor"
              strokeOpacity="0.22"
              strokeWidth="1.5"
            />
            {/* Cardinal N/E/S/W ring rotates with map bearing */}
            <g
              style={{
                transform: `rotate(${northNeedleDeg}deg)`,
                transformOrigin: '22px 22px',
              }}
              className="motion-safe:transition-transform motion-safe:duration-200"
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

            {/* Runner fused heading needle */}
            {headingPointerDeg !== null ? (
              <g
                style={{
                  transform: `rotate(${headingPointerDeg}deg)`,
                  transformOrigin: '22px 22px',
                }}
                className="motion-safe:transition-transform motion-safe:duration-150"
              >
                <polygon points="22,11 26,23 22,20 18,23" fill="#dc2626" />
                <polygon points="22,33 25,24 22,26 19,24" fill="currentColor" fillOpacity="0.35" />
                <circle cx="22" cy="22" r="2.2" fill="#ffffff" stroke="#dc2626" strokeWidth="1.2" />
              </g>
            ) : (
              <circle cx="22" cy="22" r="3" fill="currentColor" fillOpacity="0.4" />
            )}
          </svg>
        </button>

        {!compact && (
          <div className="min-w-0 pr-1 text-left">
            <div className="flex items-baseline gap-1 font-mono text-xs font-semibold tabular-nums text-[var(--text-primary)]">
              <span>{roundedDeg !== null ? `${String(roundedDeg).padStart(3, '0')}°` : '---°'}</span>
              <span className="text-red-700 dark:text-red-400">{cardinal}</span>
            </div>
            <div className="flex items-center gap-1 text-xs text-[var(--text-secondary)]">
              <span>{headingUpMode ? 'Track Up' : 'North Up'}</span>
              <span aria-hidden="true">·</span>
              <span>{sourceLabel}</span>
            </div>
          </div>
        )}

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

      {permissionState === 'prompt' && onRequestPermission && (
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
