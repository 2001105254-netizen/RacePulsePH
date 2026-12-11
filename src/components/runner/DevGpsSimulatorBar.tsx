import { useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  Compass,
  Flag,
  FlaskConical,
  MapPin,
  Pause,
  Play,
  Radio,
  RefreshCw,
} from 'lucide-react';
import type { RouteMarker } from '../../lib/routes/types';
import type { LiveCheckpointStatusItem } from './RunnerRecordViews';

interface DevGpsSimulatorBarProps {
  isCourseMode: boolean;
  totalDistanceM: number;
  currentChainageM: number;
  currentLat: number | null;
  currentLon: number | null;
  autoRunning: boolean;
  speedMultiplier: 1 | 5 | 20 | 50;
  offCourse: boolean;
  tapToTeleport: boolean;
  awaitingGun: boolean;
  liveShareStatus?: string;
  markers: RouteMarker[];
  liveCheckpoints: LiveCheckpointStatusItem[];
  onToggleAutoRun: () => void;
  onChangeSpeed: (speed: 1 | 5 | 20 | 50) => void;
  onJumpToChainage: (chainageM: number) => void;
  onJumpToCheckpoint: (marker: RouteMarker) => void;
  onStepFreeDirection: (northM: number, eastM: number) => void;
  onToggleOffCourse: () => void;
  onToggleTapToTeleport: () => void;
  onForceSyncHub: () => void;
}

export default function DevGpsSimulatorBar({
  isCourseMode,
  totalDistanceM,
  currentChainageM,
  currentLat,
  currentLon,
  autoRunning,
  speedMultiplier,
  offCourse,
  tapToTeleport,
  awaitingGun,
  liveShareStatus,
  markers,
  liveCheckpoints,
  onToggleAutoRun,
  onChangeSpeed,
  onJumpToChainage,
  onJumpToCheckpoint,
  onStepFreeDirection,
  onToggleOffCourse,
  onToggleTapToTeleport,
  onForceSyncHub,
}: DevGpsSimulatorBarProps) {
  const [expanded, setExpanded] = useState(true);
  const statusByCpId = new Map(liveCheckpoints.map((cp) => [cp.checkpointId, cp.status]));
  const totalKm = totalDistanceM > 0 ? (totalDistanceM / 1000).toFixed(2) : '0.00';
  const currentKm = (Math.max(0, currentChainageM) / 1000).toFixed(2);
  const maxSliderM = Math.max(1, Math.round(totalDistanceM));
  const clampedSliderM = Math.max(0, Math.min(maxSliderM, Math.round(currentChainageM)));

  return (
    <section
      role="region"
      aria-label="Developer Simulated GPS Controls"
      className="mb-2 rounded-2xl border-2 border-amber-500/70 bg-[#181611]/95 text-white shadow-xl p-3 space-y-2.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5 min-w-0">
          <span className="inline-flex items-center gap-1 rounded-lg bg-amber-500 px-2 py-0.5 text-[11px] font-semibold text-black shrink-0">
            <FlaskConical className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Dev GPS Sim</span>
          </span>
          {currentLat !== null && currentLon !== null && (
            <span className="font-mono text-[11px] text-amber-200 tabular-nums">
              {currentLat.toFixed(5)}, {currentLon.toFixed(5)}
            </span>
          )}
          {isCourseMode && totalDistanceM > 0 && (
            <span className="font-mono text-[11px] text-zinc-300 tabular-nums">
              {currentKm}/{totalKm} km
            </span>
          )}
        </div>

        <button
          type="button"
          onClick={() => setExpanded((prev) => !prev)}
          aria-expanded={expanded}
          className="min-h-9 px-2.5 rounded-lg border border-amber-500/40 bg-white/5 hover:bg-white/10 text-[11px] font-semibold text-amber-100 inline-flex items-center gap-1 shrink-0"
        >
          <span>{expanded ? 'Hide' : 'Show'}</span>
          <ChevronDown className={`w-3.5 h-3.5 transition-transform ${expanded ? 'rotate-180' : ''}`} aria-hidden="true" />
        </button>
      </div>

      {awaitingGun && (
        <p className="rounded-xl border border-amber-500/40 bg-amber-500/15 px-2.5 py-2 text-[11px] text-amber-100">
          Waiting for wave gun start. Start the wave in Timing Console or tap Start GPS-Only below to stream fixes to Live Hub.
        </p>
      )}

      {expanded && (
        <div className="space-y-2 pt-1.5 border-t border-white/10">
          <div className="flex flex-wrap items-center gap-1.5">
            {isCourseMode && totalDistanceM > 0 && (
              <>
                <button
                  type="button"
                  onClick={onToggleAutoRun}
                  className={`min-h-9 px-2.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1 transition-colors ${
                    autoRunning
                      ? 'bg-amber-500 text-black hover:bg-amber-400'
                      : 'bg-emerald-700 hover:bg-emerald-600 text-white'
                  }`}
                >
                  {autoRunning ? <Pause className="w-3.5 h-3.5" aria-hidden="true" /> : <Play className="w-3.5 h-3.5" aria-hidden="true" />}
                  <span>{autoRunning ? 'Pause Sim' : 'Auto-Run'}</span>
                </button>
                {([1, 5, 20, 50] as const).map((speed) => (
                  <button
                    key={speed}
                    type="button"
                    aria-pressed={speedMultiplier === speed}
                    onClick={() => onChangeSpeed(speed)}
                    className={`min-h-9 px-2 rounded-lg border text-[11px] font-mono font-semibold transition-colors ${
                      speedMultiplier === speed
                        ? 'border-amber-400 bg-amber-500 text-black'
                        : 'border-white/15 bg-white/5 text-zinc-200 hover:bg-white/10'
                    }`}
                  >
                    {speed}x
                  </button>
                ))}
                <button
                  type="button"
                  aria-pressed={offCourse}
                  onClick={onToggleOffCourse}
                  className={`min-h-9 px-2.5 rounded-lg border text-[11px] font-semibold transition-colors ${
                    offCourse
                      ? 'border-rose-400 bg-rose-600 text-white'
                      : 'border-white/15 bg-white/5 text-zinc-200 hover:bg-white/10'
                  }`}
                >
                  Off-Course +60m
                </button>
              </>
            )}

            <button
              type="button"
              aria-pressed={tapToTeleport}
              onClick={onToggleTapToTeleport}
              className={`min-h-9 px-2.5 rounded-lg border text-[11px] font-semibold inline-flex items-center gap-1 transition-colors ${
                tapToTeleport
                  ? 'border-sky-400 bg-sky-600 text-white'
                  : 'border-white/15 bg-white/5 text-zinc-200 hover:bg-white/10'
              }`}
            >
              <MapPin className="w-3 h-3" aria-hidden="true" />
              <span>Tap Map</span>
            </button>

            <button
              type="button"
              onClick={onForceSyncHub}
              className="min-h-9 px-2.5 rounded-lg border border-emerald-500/45 bg-emerald-600/20 hover:bg-emerald-600 text-emerald-100 text-[11px] font-semibold inline-flex items-center gap-1 transition-colors"
            >
              <RefreshCw className="w-3 h-3" aria-hidden="true" />
              <span>Sync Hub</span>
            </button>

            {liveShareStatus && (
              <span className="inline-flex items-center gap-1 rounded-lg border border-white/15 bg-white/5 px-2 py-1 text-[11px] text-emerald-300">
                <Radio className="w-3 h-3" aria-hidden="true" />
                <span>{liveShareStatus}</span>
              </span>
            )}
          </div>

          {isCourseMode && totalDistanceM > 0 ? (
            <div className="space-y-1.5">
              <div className="flex items-center gap-2">
                <label htmlFor="dev-gps-chainage-slider" className="sr-only">Simulated distance along course</label>
                <input
                  id="dev-gps-chainage-slider"
                  type="range"
                  min={0}
                  max={maxSliderM}
                  step={10}
                  value={clampedSliderM}
                  onChange={(e) => onJumpToChainage(Number(e.target.value))}
                  className="flex-1 accent-amber-500 cursor-pointer"
                />
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => onJumpToChainage(Math.max(0, currentChainageM - 50))}
                    className="min-h-9 px-2 rounded-lg border border-white/15 bg-white/5 hover:bg-white/10 font-mono text-[11px]"
                  >
                    -50m
                  </button>
                  <button
                    type="button"
                    onClick={() => onJumpToChainage(Math.min(totalDistanceM, currentChainageM + 50))}
                    className="min-h-9 px-2 rounded-lg border border-white/15 bg-white/5 hover:bg-white/10 font-mono text-[11px]"
                  >
                    +50m
                  </button>
                  <button
                    type="button"
                    onClick={() => onJumpToChainage(Math.min(totalDistanceM, currentChainageM + 250))}
                    className="min-h-9 px-2 rounded-lg border border-white/15 bg-white/5 hover:bg-white/10 font-mono text-[11px]"
                  >
                    +250m
                  </button>
                </div>
              </div>

              {markers.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-amber-300 mr-0.5">
                    Jump:
                  </span>
                  {markers.map((marker) => {
                    const cpId = marker.timingCheckpointId || marker.id;
                    const cpStatus = statusByCpId.get(cpId);
                    const passed = cpStatus === 'synced' || cpStatus === 'detected' || cpStatus === 'queued';
                    return (
                      <button
                        key={marker.id}
                        type="button"
                        onClick={() => onJumpToCheckpoint(marker)}
                        className={`min-h-9 px-2.5 rounded-lg border text-[11px] font-semibold inline-flex items-center gap-1 transition-colors ${
                          passed
                            ? 'border-emerald-500/50 bg-emerald-600/25 text-emerald-200'
                            : 'border-white/15 bg-white/5 hover:border-amber-400 text-zinc-100'
                        }`}
                      >
                        {passed ? (
                          <CheckCircle2 className="w-3 h-3 text-emerald-400 shrink-0" aria-hidden="true" />
                        ) : (
                          <Flag className="w-3 h-3 text-amber-400 shrink-0" aria-hidden="true" />
                        )}
                        <span>{marker.name}</span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-amber-300 inline-flex items-center gap-1 mr-1">
                <Compass className="w-3 h-3" aria-hidden="true" />
                <span>Step 50m:</span>
              </span>
              {[
                { label: 'North', northM: 50, eastM: 0 },
                { label: 'South', northM: -50, eastM: 0 },
                { label: 'East', northM: 0, eastM: 50 },
                { label: 'West', northM: 0, eastM: -50 },
              ].map((dir) => (
                <button
                  key={dir.label}
                  type="button"
                  onClick={() => onStepFreeDirection(dir.northM, dir.eastM)}
                  className="min-h-9 px-3 rounded-lg border border-white/15 bg-white/5 hover:border-amber-400 text-xs font-semibold text-zinc-100"
                >
                  {dir.label}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
