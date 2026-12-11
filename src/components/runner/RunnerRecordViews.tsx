import React, { Suspense, lazy } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Compass,
  Download,
  Flag,
  LocateFixed,
  Navigation,
  Pause,
  Play,
  Radio,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldCheck,
  Square,
  Trash2,
  Watch,
} from 'lucide-react';
import { computeRunXpBreakdown } from '../../lib/badges/progression';
import {
  cardinalDirectionLabel,
  type FusedHeadingSource,
} from '../../lib/routes/compassFusion';
import type { MapLocationButtonState } from '../../lib/routes/compassSmoothing';
import type { HeadingStream } from '../../lib/routes/headingStream';
import type { ProcessedRoute } from '../../lib/routes/geometry';
import type {
  CourseMapLayerProvenance,
  RouteMarker,
  RouteSelectionState,
} from '../../lib/routes/types';
import { isLocationDisabledMessage } from '../../lib/runs/nativeRunTracking';
import type { RunnerLocationProjection } from '../../lib/routes/useRunnerGeolocation';
import type { LiveTrailSegment } from '../../lib/runs/liveTrailTrack';
import {
  formatDuration,
  formatPace,
  formatShortDistance,
  PRIVACY_OPTIONS,
  type SummaryComputation,
} from '../../lib/runs/runLiveHelpers';
import type { ActiveRunSession, RecordedRunPrivacy, RunSplitKm } from '../../lib/runs/types';
import DialogSurface from '../ui/DialogSurface';

const RouteMapCanvas = lazy(() => import('../routes/RouteMapCanvas'));

export interface LiveCheckpointStatusItem {
  checkpointId: string;
  label: string;
  chainageM: number;
  status: 'upcoming' | 'detected' | 'synced' | 'queued' | 'review';
  passedAtMs?: number;
}

export interface RecordLiveViewProps {
  session: ActiveRunSession;
  theme: 'light' | 'dark';
  onToggleMapTheme?: (next: 'light' | 'dark') => void;
  mapRoute: ProcessedRoute;
  routeIdentityKey: string;
  markers: RouteMarker[];
  selection: RouteSelectionState;
  provenance?: CourseMapLayerProvenance;
  courseScopeId?: string;
  liveGpsPosition: {
    lat: number;
    lon: number;
    accuracyM: number;
    headingDeg?: number | null;
    isStale?: boolean;
    routeSnapped?: boolean;
    offRoute?: boolean;
    headingSource?: FusedHeadingSource;
  } | null;
  headingUpMode?: boolean;
  onToggleHeadingUp?: (next: boolean) => void;
  headingStream?: HeadingStream | null;
  locationState?: MapLocationButtonState;
  compassHud?: {
    headingDeg: number | null;
    source?: FusedHeadingSource;
    needsCalibration?: boolean;
    permissionState?: 'granted' | 'prompt' | 'denied' | 'unsupported';
    onRequestPermission?: () => void;
  } | null;
  routeSnapEnabled?: boolean;
  onToggleRouteSnap?: (next: boolean) => void;
  liveCheckpoints?: LiveCheckpointStatusItem[];
  pendingCheckpointCount?: number;
  liveShareStatus?: string;
  canStartGpsOnlyOffline?: boolean;
  onStartGpsOnlyOffline?: () => void;
  wearConnected?: boolean;
  onRecalibrateLive?: () => void;
  liveBreadcrumbPoints: Array<{ lat: number; lon: number }>;
  liveTrailSegments: LiveTrailSegment[];
  matchedCourseSegments?: LiveTrailSegment[];
  isAutoFollowing: boolean;
  is3DEnabled: boolean;
  onToggle3D: (enabled: boolean) => void;
  onUserPanMap: () => void;
  liveCorridor: RunnerLocationProjection | null;
  liveTrackingError: string | null;
  liveElapsedMs: number;
  liveAvgPaceSecPerKm: number | null;
  liveCurrentPaceSecPerKm: number | null;
  liveSplits: RunSplitKm[];
  splitsOpen: boolean;
  onToggleSplits: () => void;
  flyToTrigger: { lat: number; lon: number; zoom?: number; nonce: number } | null;
  onMapFirstCameraReady: () => void;
  onLocateMe: () => void;
  onCenterOnUser: () => void;
  onEnableLocation?: () => void;
  onPauseRun: () => void;
  onResumeRun: () => void;
  onFinishRun: () => void;
  onDiscardRun: () => void;
  devGpsOverlay?: React.ReactNode;
  onSimulatedGpsMapTap?: (lat: number, lon: number) => void;
}

export function RecordLiveView({
  session,
  theme,
  onToggleMapTheme,
  mapRoute,
  routeIdentityKey,
  markers,
  selection,
  provenance,
  courseScopeId,
  liveGpsPosition,
  headingUpMode = false,
  onToggleHeadingUp,
  headingStream = null,
  locationState,
  compassHud = null,
  routeSnapEnabled = true,
  onToggleRouteSnap,
  liveCheckpoints = [],
  pendingCheckpointCount = 0,
  liveShareStatus,
  canStartGpsOnlyOffline = false,
  onStartGpsOnlyOffline,
  wearConnected = false,
  onRecalibrateLive,
  liveBreadcrumbPoints,
  liveTrailSegments,
  matchedCourseSegments,
  isAutoFollowing,
  is3DEnabled,
  onToggle3D,
  onUserPanMap,
  liveCorridor,
  liveTrackingError,
  liveElapsedMs,
  liveAvgPaceSecPerKm,
  liveCurrentPaceSecPerKm,
  liveSplits,
  splitsOpen,
  onToggleSplits,
  flyToTrigger,
  onMapFirstCameraReady,
  onLocateMe,
  onCenterOnUser,
  onEnableLocation,
  onPauseRun,
  onResumeRun,
  onFinishRun,
  onDiscardRun,
  devGpsOverlay,
  onSimulatedGpsMapTap,
}: RecordLiveViewProps) {
  const [cardCollapsed, setCardCollapsed] = React.useState(false);
  const isPaused = session.status === 'paused';
  const activeRunTitle =
    session.mode === 'course' && session.courseRef
      ? `${session.courseRef.raceName} (${session.courseRef.distanceLabel})`
      : 'Free Run';
  const liveLocateStatus = isPaused
    ? 'idle'
    : liveTrackingError
      ? 'error'
      : liveGpsPosition
        ? 'active'
        : 'locating';

  const progressPct =
    session.mode === 'course' && liveCorridor
      ? Math.max(0, Math.min(100, liveCorridor.onCourse && !liveGpsPosition?.isStale ? liveCorridor.progressPct : (session.lastSnappedChainageM ?? 0) / Math.max(1, mapRoute.distanceM) * 100))
      : session.distanceM > 0
        ? Math.min(100, ((session.distanceM % 1000) / 1000) * 100)
        : 0;
  const knobPct = Math.max(2, Math.min(98, progressPct));
  const currentKmIndex = Math.floor(session.distanceM / 1000) + 1;
  const currentKmRemainderM = Math.round(session.distanceM % 1000);
  const progressLeftLabel =
    session.mode === 'course' && liveCorridor
      ? `Course ${progressPct.toFixed(0)}%`
      : `KM ${currentKmIndex} · ${currentKmRemainderM} m`;

  const liveTopLeftOverlay = (
    <div className="flex flex-col items-start gap-2 max-w-full">
      <div
        aria-label={
          session.mode === 'course' && liveCorridor
            ? 'Route progress'
            : 'Location signal'
        }
        className="rounded-2xl border border-[var(--border-default)] bg-[var(--surface-card)]/95 px-3 py-2 shadow-sm flex items-center gap-2.5 max-w-[260px]"
      >
        {session.mode === 'course' && liveCorridor ? (
          <>
            <span
              className={`size-9 rounded-xl flex items-center justify-center shrink-0 ${
                liveCorridor.onCourse
                  ? 'bg-emerald-600/15 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300'
                  : 'bg-amber-500/20 text-amber-900 dark:text-amber-300'
              }`}
              aria-hidden="true"
            >
              {liveCorridor.onCourse ? (
                <Flag className="w-4 h-4" />
              ) : (
                <Navigation
                  className="w-4 h-4 motion-safe:transition-transform motion-safe:duration-200"
                  style={
                    typeof liveCorridor.bearingToCourseDeg === 'number'
                      ? { transform: `rotate(${liveCorridor.bearingToCourseDeg}deg)` }
                      : undefined
                  }
                />
              )}
            </span>
            <div className="min-w-0">
              <p className="font-mono text-xs font-semibold tabular-nums text-[var(--text-primary)] truncate">
                {liveGpsPosition?.isStale || (liveGpsPosition?.accuracyM ?? 0) > 65
                  ? 'Waiting for reliable GPS'
                  : liveCorridor.onCourse
                  ? `${formatShortDistance(liveCorridor.distanceRemainingM)} left`
                  : `Stay on trail: ${Math.round(liveCorridor.offRouteMeters)} m away`}
              </p>
              <p className="text-xs text-[var(--text-secondary)]">
                {liveGpsPosition?.isStale || (liveGpsPosition?.accuracyM ?? 0) > 65
                  ? 'Location is uncertain. Check GPS reception.'
                  : liveCorridor.onCourse
                  ? liveCorridor.nextMarker
                    ? `${routeSnapEnabled ? 'Route-snapped · ' : ''}Next: ${liveCorridor.nextMarker.name}`
                    : `${routeSnapEnabled ? 'Route-snapped' : 'On course'} · ${liveCorridor.progressPct.toFixed(0)}%`
                  : typeof liveCorridor.bearingToCourseDeg === 'number'
                    ? `Head ${Math.round(liveCorridor.bearingToCourseDeg)}° ${cardinalDirectionLabel(liveCorridor.bearingToCourseDeg)} to course`
                    : 'Return toward course polyline'}
              </p>
            </div>
          </>
        ) : (
          <>
            <span
              className={`size-9 rounded-xl flex items-center justify-center shrink-0 ${
                isPaused
                  ? 'bg-amber-500/20 text-amber-900 dark:text-amber-300'
                  : liveGpsPosition
                    ? 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-300'
                    : 'bg-[var(--surface-inset)] text-[var(--text-secondary)]'
              }`}
              aria-hidden="true"
            >
              {liveGpsPosition ? <Navigation className="w-4 h-4" /> : <Radio className="w-4 h-4" />}
            </span>
            <div className="min-w-0">
              <p className="font-mono text-xs font-semibold tabular-nums text-[var(--text-primary)] truncate">
                {liveGpsPosition
                  ? `Signal ±${liveGpsPosition.accuracyM} m`
                  : isPaused
                    ? 'Paused'
                    : 'Finding location...'}
              </p>
              <p className="font-mono text-[11px] tabular-nums text-[var(--text-secondary)] truncate">
                Pace {formatPace(liveCurrentPaceSecPerKm)}
              </p>
            </div>
          </>
        )}
      </div>

      {session.mode === 'course' && !isPaused && !liveGpsPosition?.isStale && liveCorridor && !liveCorridor.onCourse && (liveGpsPosition?.accuracyM ?? Infinity) <= 65 && (
        <div role="alert" className="max-w-[260px] rounded-xl border border-amber-600/50 bg-[var(--surface-card)] px-3 py-2 text-sm font-semibold text-amber-900 dark:text-amber-200">Return to the marked GPX trail. GPS checkpoints resume when you are back on course.</div>
      )}

      {liveTrackingError && (
        <div
          role="alert"
          className="rounded-2xl border border-amber-600/45 bg-[var(--surface-card)]/95 px-3 py-2 shadow-sm text-xs font-semibold text-amber-900 dark:text-amber-200 flex flex-wrap items-center gap-2 max-w-[290px]"
        >
          <div className="flex items-start gap-1.5 min-w-0 flex-1">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" aria-hidden="true" />
            <span>{liveTrackingError}</span>
          </div>
          {onEnableLocation && isLocationDisabledMessage(liveTrackingError) && (
            <button
              type="button"
              onClick={onEnableLocation}
              className="min-h-9 shrink-0 rounded-xl bg-red-700 hover:bg-red-600 px-2.5 text-xs font-semibold text-white cursor-pointer transition-colors"
            >
              Turn on Location
            </button>
          )}
        </div>
      )}
    </div>
  );

  return (
    <div className="flex-1 min-h-0 h-full w-full flex flex-col overflow-y-auto overscroll-y-contain md:grid md:grid-cols-[minmax(0,1fr)_350px] md:overflow-hidden lg:block lg:relative lg:overflow-hidden bg-[var(--surface-page)]">
      {/* Full-bleed Map Canvas */}
      <div className={`relative flex-1 ${liveShareStatus ? 'min-h-[clamp(16rem,44dvh,38rem)]' : 'min-h-[clamp(16rem,46dvh,38rem)]'} md:h-full md:min-h-0 lg:h-full lg:w-full`}>
        <Suspense
          fallback={
            <div
              role="status"
              aria-label="Loading live map"
              className="grid h-full w-full place-items-center bg-[var(--surface-inset)] text-sm text-[var(--text-secondary)]"
            >
              Loading Philippine route map...
            </div>
          }
        >
          <RouteMapCanvas
            route={mapRoute}
            routeIdentityKey={routeIdentityKey}
            markers={markers}
            passedCheckpointIds={liveCheckpoints.filter((checkpoint) => checkpoint.status === 'synced' || checkpoint.status === 'detected' || checkpoint.status === 'queued').map((checkpoint) => checkpoint.checkpointId)}
            selection={selection}
            theme={theme}
            onToggleMapTheme={onToggleMapTheme}
            heightClassName="h-full rounded-none! border-0!"
            editable={false}
            cursorVisible={false}
            hideHud
            compactControls
            topLeftOverlay={liveTopLeftOverlay}
            provenance={provenance}
            courseScopeId={courseScopeId}
            is3DEnabled={is3DEnabled}
            onToggle3D={onToggle3D}
            gpsLivePosition={liveGpsPosition}
            headingUpMode={headingUpMode}
            onToggleHeadingUp={onToggleHeadingUp}
            headingStream={headingStream}
            compassHud={compassHud}
            gpsBreadcrumbPoints={liveBreadcrumbPoints}
            gpsBreadcrumbSegments={liveTrailSegments}
            gpsMatchedCourseSegments={matchedCourseSegments}
            locateStatus={
              !isAutoFollowing && liveLocateStatus === 'active' ? 'idle' : liveLocateStatus
            }
            locationState={locationState}
            flyToTrigger={flyToTrigger}
            onCameraMove={onMapFirstCameraReady}
            onUserPanMap={onUserPanMap}
            onLocateMe={
              locationState === 'off' && onEnableLocation
                ? onEnableLocation
                : onLocateMe
            }
            onCenterOnUser={onCenterOnUser}
            onSimulatedGpsMapTap={onSimulatedGpsMapTap}
          />
        </Suspense>
      </div>

      {/* Collapsible Floating Run Card (stays unobtrusive on the map) */}
      <div className="relative z-10 -mt-6 px-3 pb-[max(0.75rem,var(--rp-safe-bottom))] md:mt-0 md:p-3 md:flex md:flex-col md:justify-center md:bg-[var(--surface-page)] md:border-l md:border-[var(--border-default)] md:overflow-y-auto lg:p-0 lg:bg-transparent lg:border-0 lg:overflow-visible lg:absolute lg:bottom-5 lg:left-5 lg:w-[440px] lg:max-w-[calc(100%-2.5rem)] lg:z-20">
        {devGpsOverlay}
        <section
          aria-label="Live run progress"
          className="rounded-[24px] bg-[#121316] dark:bg-[#0e0f12] text-white border border-white/12 shadow-xl p-4 space-y-3.5 lg:max-h-[calc(100dvh-7.5rem)] lg:overflow-y-auto"
        >
          {/* Title, Live Status Pill & Collapse Toggle */}
          <div className="flex items-center justify-between gap-2">
            <h2 className="font-display font-semibold text-base text-white truncate min-w-0 flex-1">
              {activeRunTitle}
            </h2>
            {wearConnected && (
              <span
                title="Wear OS watch synced"
                className="inline-flex items-center gap-1 px-2 py-1 rounded-full border border-emerald-400/40 bg-emerald-500/15 text-xs font-semibold text-emerald-200 shrink-0"
              >
                <Watch className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span className="sr-only">Wear OS watch connected</span>
              </span>
            )}
            <span
              role="status"
              aria-label="Active run status"
              className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full border text-xs font-semibold shrink-0 ${
                isPaused
                  ? 'border-amber-400/40 bg-amber-400/15 text-amber-200'
                  : 'border-red-500/45 bg-red-600/20 text-red-200'
              }`}
            >
              <span
                className={`size-2 rounded-full ${
                  isPaused ? 'bg-amber-400' : 'bg-red-500'
                }`}
                aria-hidden="true"
              />
              <span>{isPaused ? 'Paused' : 'Live'}</span>
            </span>
            <button
              type="button"
              onClick={() => setCardCollapsed((c) => !c)}
              aria-expanded={!cardCollapsed}
              aria-label={cardCollapsed ? 'Expand run details' : 'Collapse run details'}
              className="min-h-11 min-w-11 -mr-1 rounded-full bg-white/10 hover:bg-white/15 text-zinc-200 inline-flex items-center justify-center shrink-0 cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400"
            >
              {cardCollapsed ? (
                <ChevronUp className="w-4 h-4" aria-hidden="true" />
              ) : (
                <ChevronDown className="w-4 h-4" aria-hidden="true" />
              )}
            </button>
          </div>

          {cardCollapsed ? (
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0 flex items-center gap-3 font-mono text-xs tabular-nums">
                <span className="font-semibold text-white">
                  {(session.distanceM / 1000).toFixed(2)} km
                </span>
                <span className="text-zinc-300">{formatDuration(liveElapsedMs)}</span>
                <span className="text-zinc-400 truncate">{formatPace(liveAvgPaceSecPerKm)}</span>
              </div>
              <button
                type="button"
                onClick={isPaused ? onResumeRun : onPauseRun}
                className="min-h-11 px-3.5 rounded-full bg-red-700 hover:bg-red-600 text-white text-xs font-semibold inline-flex items-center gap-1.5 shrink-0 cursor-pointer transition-colors"
              >
                {isPaused ? (
                  <>
                    <Play className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    <span>Resume</span>
                  </>
                ) : (
                  <>
                    <Pause className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    <span>Pause</span>
                  </>
                )}
              </button>
            </div>
          ) : (
            <>
              {/* 3-Column Live Metrics */}
              <dl className="grid grid-cols-3 gap-2 text-left">
                <div className="min-w-0">
                  <dt className="text-xs text-zinc-400">Distance</dt>
                  <dd className="mt-0.5 flex items-baseline gap-1 font-display text-2xl sm:text-3xl leading-none font-semibold tabular-nums text-white">
                    <span>{(session.distanceM / 1000).toFixed(2)}</span>
                    <span className="text-xs font-sans font-normal text-zinc-400">km</span>
                  </dd>
                </div>
                <div className="min-w-0">
                  <dt className="text-xs text-zinc-400">Time</dt>
                  <dd className="mt-0.5 font-mono text-lg sm:text-xl leading-tight font-semibold tabular-nums text-white truncate">
                    {formatDuration(liveElapsedMs)}
                  </dd>
                  <dd className="font-mono text-[11px] tabular-nums text-zinc-400 truncate">
                    Moving {formatDuration(session.movingTimeMs)}
                  </dd>
                </div>
                <div className="min-w-0">
                  <dt className="text-xs text-zinc-400">Avg Pace</dt>
                  <dd className="mt-0.5 font-mono text-lg sm:text-xl leading-tight font-semibold tabular-nums text-white truncate">
                    {formatPace(liveAvgPaceSecPerKm)}
                  </dd>
                  <dd className="font-mono text-[11px] tabular-nums text-zinc-400 truncate">
                    Now {formatPace(liveCurrentPaceSecPerKm)}
                  </dd>
                </div>
              </dl>

              {/* Route / Current-KM Progress Track */}
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2 font-mono text-xs tabular-nums text-zinc-300">
                  <span>{progressLeftLabel}</span>
                  <span>
                    +{Math.round(session.elevationGainM)} m · {session.totalKcal.toFixed(0)} kcal
                  </span>
                </div>
                <div
                  role="progressbar"
                  aria-label="Run distance progress"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={Math.round(progressPct)}
                  className="relative h-1.5 w-full rounded-full bg-white/15"
                >
                  <div
                    style={{ width: `${progressPct}%` }}
                    className="h-full rounded-full bg-red-500 motion-safe:transition-[width] motion-safe:duration-200"
                  />
                  <span
                    style={{ left: `${knobPct}%` }}
                    aria-hidden="true"
                    className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 size-3.5 rounded-full bg-white shadow ring-2 ring-red-600/80"
                  />
                </div>

                {/* Course Route-Snap + Live Checkpoint Progress Strip */}
                {session.mode === 'course' && (
                  <div className="space-y-2 pt-1">
                    {liveShareStatus && (
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p role="status" className="text-xs text-zinc-200">{liveShareStatus}</p>
                        {canStartGpsOnlyOffline && onStartGpsOnlyOffline && (
                          <button
                            type="button"
                            onClick={onStartGpsOnlyOffline}
                            className="min-h-11 px-3 rounded-full border border-amber-400/60 bg-amber-500/20 hover:bg-amber-500/30 text-xs font-semibold text-amber-100 cursor-pointer transition-colors"
                          >
                            Start GPS-only now
                          </button>
                        )}
                      </div>
                    )}
                    <div className="flex flex-wrap items-center gap-3 text-xs text-zinc-200"><span className="inline-flex items-center gap-2"><span className="h-1 w-5 rounded-full bg-emerald-400" aria-hidden="true" />Recorded on GPX</span><span className="inline-flex items-center gap-2"><span className="h-1 w-5 rounded-full bg-sky-400" aria-hidden="true" />GPS track</span></div>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      {onToggleRouteSnap && (
                        <button
                          type="button"
                          onClick={() => onToggleRouteSnap(!routeSnapEnabled)}
                          aria-pressed={routeSnapEnabled}
                          className={`min-h-10 px-3 rounded-full border text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                            routeSnapEnabled
                              ? 'border-emerald-400/50 bg-emerald-500/15 text-emerald-200'
                              : 'border-white/15 bg-white/5 text-zinc-300'
                          }`}
                        >
                          <LocateFixed className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                          <span>{routeSnapEnabled ? 'GPX Route Lock On' : 'GPX Route Lock Off'}</span>
                        </button>
                      )}
                      {onRecalibrateLive && (
                        <button
                          type="button"
                          onClick={onRecalibrateLive}
                          className="min-h-10 px-3 rounded-full border border-white/15 bg-white/8 hover:bg-white/15 text-xs font-semibold text-zinc-200 inline-flex items-center gap-1.5 cursor-pointer transition-colors"
                        >
                          <Compass className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                          <span>Recalibrate</span>
                        </button>
                      )}
                    </div>

                    {liveCheckpoints.length > 0 && (
                      <div
                        role="list"
                        aria-label="Course timing checkpoints"
                        className="flex items-center gap-1.5 overflow-x-auto pb-0.5 racepulse-horizontal-scroll"
                      >
                        {liveCheckpoints.map((cp) => (
                          <div
                            key={cp.checkpointId}
                            role="listitem"
                            className={`shrink-0 inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold ${
                              cp.status === 'synced' || cp.status === 'detected'
                                ? 'border-emerald-400/50 bg-emerald-500/20 text-emerald-200'
                                : cp.status === 'queued' || cp.status === 'review'
                                  ? 'border-amber-400/50 bg-amber-500/20 text-amber-200'
                                  : 'border-white/12 bg-white/5 text-zinc-300'
                            }`}
                          >
                            {cp.status === 'synced' || cp.status === 'detected' ? (
                              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                            ) : (
                              <Flag className="w-3 h-3 shrink-0 opacity-75" aria-hidden="true" />
                            )}
                            <span className="max-w-[120px] truncate">{cp.label}</span>
                            <span>{cp.status === 'synced' ? 'Synced' : cp.status === 'detected' ? 'Passed' : cp.status === 'queued' ? 'Queued' : cp.status === 'review' ? 'Review' : 'Next'}</span>
                            <span className="font-mono text-zinc-400">
                              {(cp.chainageM / 1000).toFixed(1)}k
                            </span>
                          </div>
                        ))}
                        {pendingCheckpointCount > 0 && (
                          <span className="shrink-0 rounded-full border border-amber-400/40 bg-amber-500/15 px-2.5 py-1 text-xs font-semibold text-amber-200">
                            {pendingCheckpointCount} queued offline
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Expandable Per-KM Splits Drawer */}
              {splitsOpen && (
                <div className="rounded-2xl border border-white/10 bg-white/5 max-h-40 overflow-y-auto px-3 py-2">
                  {liveSplits.length === 0 ? (
                    <p className="text-xs text-zinc-300 py-1">
                      Kilometer splits appear once you start moving.
                    </p>
                  ) : (
                    <table className="w-full text-left text-xs font-mono tabular-nums">
                      <thead className="text-zinc-400 border-b border-white/10">
                        <tr>
                          <th scope="col" className="py-1 pr-2 font-semibold">
                            KM
                          </th>
                          <th scope="col" className="py-1 pr-2 font-semibold">
                            Pace
                          </th>
                          <th scope="col" className="py-1 pr-2 font-semibold">
                            Climb
                          </th>
                          <th scope="col" className="py-1 font-semibold text-right">
                            kcal
                          </th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-white/10 text-zinc-100">
                        {liveSplits.map((split) => (
                          <tr key={split.kmIndex}>
                            <td className="py-1.5 pr-2">
                              {split.kmIndex}
                              {split.distanceM < 990 ? ` (${Math.round(split.distanceM)}m)` : ''}
                            </td>
                            <td className="py-1.5 pr-2">{formatPace(split.paceSecPerKm)}</td>
                            <td className="py-1.5 pr-2">+{Math.round(split.elevationGainM)}m</td>
                            <td className="py-1.5 text-right">{split.caloriesKcal.toFixed(1)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              )}

              {/* Bottom Control Row */}
              <div className="flex items-center justify-between gap-2 pt-2.5 border-t border-white/10">
                <button
                  type="button"
                  onClick={onToggleSplits}
                  aria-expanded={splitsOpen}
                  className="min-h-11 px-3 rounded-full bg-white/10 hover:bg-white/15 text-xs font-semibold text-zinc-100 inline-flex items-center gap-1.5 cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400"
                >
                  <span className="font-mono tabular-nums">Splits ({liveSplits.length})</span>
                  {splitsOpen ? (
                    <ChevronUp className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  ) : (
                    <ChevronDown className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  )}
                </button>

                <div className="flex items-center gap-2 shrink-0">
                  {isPaused && (
                    <button
                      type="button"
                      onClick={onDiscardRun}
                      aria-label="Discard Run"
                      title="Discard Run"
                      className="size-11 rounded-full bg-white/10 hover:bg-red-600/35 text-zinc-200 hover:text-white inline-flex items-center justify-center cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400"
                    >
                      <Trash2 className="w-4 h-4" aria-hidden="true" />
                    </button>
                  )}

                  {isPaused ? (
                    <button
                      type="button"
                      onClick={onResumeRun}
                      className="min-h-11 px-4 rounded-full bg-red-700 hover:bg-red-600 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400"
                    >
                      <Play className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                      <span>Resume</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={onPauseRun}
                      className="min-h-11 px-4 rounded-full bg-red-700 hover:bg-red-600 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400"
                    >
                      <Pause className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                      <span>Pause</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={onFinishRun}
                    className="min-h-11 px-4 rounded-full bg-white hover:bg-zinc-200 text-zinc-950 text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
                  >
                    <Square className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    <span>Finish</span>
                  </button>
                </div>
              </div>
            </>
          )}
        </section>
      </div>
    </div>
  );
}

export interface RecordSummaryViewProps {
  baseId: string;
  summaryData: SummaryComputation;
  summaryTitleId: string;
  summaryTitleErrorId: string;
  summaryTitle: string;
  summaryTitleError: string | null;
  summaryPrivacy: RecordedRunPrivacy;
  enrichingSummary: boolean;
  savingRun: boolean;
  saveError: string | null;
  onChangeTitle: (next: string) => void;
  onChangePrivacy: (next: RecordedRunPrivacy) => void;
  onExportGpx: () => void;
  onResumeRun: () => void;
  onDiscardRun: () => void;
  onSaveRun: () => void;
}

export function RecordSummaryView({
  baseId,
  summaryData,
  summaryTitleId,
  summaryTitleErrorId,
  summaryTitle,
  summaryTitleError,
  summaryPrivacy,
  enrichingSummary,
  savingRun,
  saveError,
  onChangeTitle,
  onChangePrivacy,
  onExportGpx,
  onResumeRun,
  onDiscardRun,
  onSaveRun,
}: RecordSummaryViewProps) {
  const avgPaceSec =
    summaryData.clientDistanceM > 0 && summaryData.movingTimeMs > 0
      ? (summaryData.movingTimeMs / 1000 / summaryData.clientDistanceM) * 1000
      : null;

  const xpPreview = computeRunXpBreakdown({
    distanceM: summaryData.clientDistanceM,
    elevationGainM: summaryData.elevationGainM,
    movingTimeMs: summaryData.movingTimeMs,
    avgPaceSecPerKm: avgPaceSec,
    verificationStatus: 'verified',
  });

  return (
    <div className="flex-1 min-h-0 h-full overflow-y-auto overscroll-y-contain rp-runner-scroll px-3 sm:px-4 py-3 pb-[max(1.5rem,var(--rp-safe-bottom))]">
      <div className="w-full max-w-4xl mx-auto space-y-4">
        <section
          aria-labelledby={`${baseId}-summary-heading`}
          className="rounded-[24px] border border-[var(--border-default)] bg-[var(--surface-card)] p-4 sm:p-5 space-y-4 shadow-sm"
        >
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h2
                id={`${baseId}-summary-heading`}
                className="font-display font-semibold text-lg text-[var(--text-primary)]"
              >
                Run Summary
              </h2>
              <p className="text-xs font-normal text-[var(--text-secondary)]">
                Review your metrics, choose visibility, and save to your RacePulsePH profile.
              </p>
            </div>

            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border border-[var(--border-default)] bg-[var(--surface-inset)] text-xs font-semibold text-[var(--text-primary)]">
              <ShieldCheck
                className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400 shrink-0"
                aria-hidden="true"
              />
              <span>
                {summaryData.homePrivacyTrimEnabled
                  ? summaryData.trimmedPoints.length === 0
                    ? 'Short run: location hidden'
                    : `Start & finish hidden (${Math.round(summaryData.trimmedHeadM)}m / ${Math.round(summaryData.trimmedTailM)}m)`
                  : 'Full route saved'}
              </span>
            </span>
          </div>

          {enrichingSummary && (
            <div
              role="status"
              aria-live="polite"
              className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-inset)] px-3 py-2 text-xs font-semibold text-[var(--text-primary)] flex items-center gap-2"
            >
              <RefreshCw
                className="w-3.5 h-3.5 motion-safe:animate-spin shrink-0"
                aria-hidden="true"
              />
              <span>Calculating elevation and kilometer splits...</span>
            </div>
          )}

          {/* Obsidian Hero Telemetry Banner */}
          <dl className="rounded-2xl bg-[#121316] dark:bg-[#0e0f12] text-white border border-white/10 p-4 grid grid-cols-3 gap-3">
            <div className="min-w-0">
              <dt className="text-xs text-zinc-400">Distance</dt>
              <dd className="mt-0.5 font-display text-2xl sm:text-3xl font-semibold tabular-nums leading-none text-white">
                {(summaryData.clientDistanceM / 1000).toFixed(2)}{' '}
                <span className="text-xs font-sans font-normal text-zinc-400">km</span>
              </dd>
            </div>
            <div className="min-w-0">
              <dt className="text-xs text-zinc-400">Moving Time</dt>
              <dd className="mt-0.5 font-mono text-lg sm:text-xl font-semibold tabular-nums text-white truncate">
                {formatDuration(summaryData.movingTimeMs)}
              </dd>
              <dd className="font-mono text-[11px] tabular-nums text-zinc-400 truncate">
                Elapsed {formatDuration(summaryData.elapsedTimeMs)}
              </dd>
            </div>
            <div className="min-w-0">
              <dt className="text-xs text-zinc-400">Avg Pace</dt>
              <dd className="mt-0.5 font-mono text-lg sm:text-xl font-semibold tabular-nums text-white truncate">
                {formatPace(avgPaceSec)}
              </dd>
            </div>
          </dl>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label
                htmlFor={summaryTitleId}
                className="block text-xs font-semibold text-[var(--text-primary)]"
              >
                Run Title
              </label>
              <input
                id={summaryTitleId}
                type="text"
                maxLength={120}
                value={summaryTitle}
                onChange={(e) => onChangeTitle(e.target.value)}
                aria-invalid={Boolean(summaryTitleError)}
                aria-describedby={summaryTitleError ? summaryTitleErrorId : undefined}
                placeholder="Morning Free Run"
                className="w-full min-h-11 px-3 rounded-xl border border-[var(--border-control)] bg-[var(--surface-inset)] text-sm text-[var(--text-primary)] placeholder-[var(--text-secondary)] focus:outline-none focus:ring-2 focus:ring-red-600 dark:focus:ring-red-400"
              />
              {summaryTitleError && (
                <p
                  id={summaryTitleErrorId}
                  role="alert"
                  className="text-xs font-semibold text-red-700 dark:text-red-400"
                >
                  {summaryTitleError}
                </p>
              )}
            </div>

            <div className="space-y-1.5">
              <span className="block text-xs font-semibold text-[var(--text-primary)]">
                Visibility
              </span>
              <div
                role="group"
                aria-label="Run privacy visibility"
                className="grid grid-cols-3 gap-1.5"
              >
                {PRIVACY_OPTIONS.map((opt) => {
                  const active = summaryPrivacy === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => onChangePrivacy(opt.value)}
                      aria-pressed={active}
                      className={`min-h-11 px-2.5 rounded-xl border text-xs font-semibold inline-flex items-center justify-center gap-1 cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400 ${
                        active
                          ? 'border-red-600 bg-red-700 text-white'
                          : 'border-[var(--border-control)] bg-[var(--surface-inset)] text-[var(--text-primary)] hover:bg-[var(--surface-hover)]'
                      }`}
                    >
                      {active && <Check className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />}
                      <span>{opt.label}</span>
                    </button>
                  );
                })}
              </div>
              <p className="text-xs text-[var(--text-secondary)]">
                {PRIVACY_OPTIONS.find((opt) => opt.value === summaryPrivacy)?.hint}
              </p>
            </div>
          </div>

          <dl className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-inset)] p-3">
              <dt className="text-xs text-[var(--text-secondary)]">Elevation</dt>
              <dd className="font-mono text-base font-semibold tabular-nums text-[var(--text-primary)]">
                +{Math.round(summaryData.elevationGainM)} m / -
                {Math.round(summaryData.elevationLossM)} m
              </dd>
              <dd className="text-xs text-[var(--text-secondary)]">
                Source: {summaryData.elevationSource.toUpperCase()}
              </dd>
            </div>
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-inset)] p-3">
              <dt className="text-xs text-[var(--text-secondary)]">Calories</dt>
              <dd className="font-mono text-base font-semibold tabular-nums text-[var(--text-primary)]">
                {summaryData.calorieEstimate.totalKcal.toFixed(1)} kcal
              </dd>
              <dd className="font-mono text-xs tabular-nums text-[var(--text-secondary)]">
                Net {summaryData.calorieEstimate.netKcal.toFixed(1)} + Rest{' '}
                {summaryData.calorieEstimate.restingKcal.toFixed(1)} (
                {summaryData.calorieEstimate.weightKgUsed} kg)
              </dd>
            </div>
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-inset)] p-3">
              <dt className="text-xs text-[var(--text-secondary)]">Island Groups</dt>
              <dd className="text-sm font-semibold text-[var(--text-primary)]">
                {summaryData.islandGroups.length > 0
                  ? summaryData.islandGroups.join(', ')
                  : 'Not classified'}
              </dd>
            </div>
          </dl>

          {/* Estimated Run XP Breakdown */}
          <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/5 p-3 space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-[var(--text-primary)]">
                Estimated Run XP ({xpPreview.paceTierLabel})
              </span>
              <span className="font-mono text-sm font-semibold tabular-nums text-emerald-700 dark:text-emerald-300">
                +{xpPreview.totalXp} XP
              </span>
            </div>
            <p className="text-xs font-mono tabular-nums text-[var(--text-secondary)]">
              +{xpPreview.baseDistanceXp} Distance
              {xpPreview.speedBonusXp > 0
                ? ` · +${xpPreview.speedBonusXp} Speed Bonus (+${xpPreview.speedBonusPct}%)`
                : ' · +0 Speed Bonus'}
              {` · +${xpPreview.elevationXp} Climb`}
            </p>
            <p className="text-[11px] text-[var(--text-secondary)]">
              Private and friends runs earn full XP. Public verified runs also count toward Fastest KM rankings.
            </p>
          </div>

          {summaryData.splits.length > 0 && (
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-inset)] p-3 space-y-2">
              <h3 className="font-display font-semibold text-sm text-[var(--text-primary)]">
                Kilometer Splits
              </h3>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs font-mono tabular-nums">
                  <thead className="text-[var(--text-secondary)] border-b border-[var(--border-subtle)]">
                    <tr>
                      <th scope="col" className="py-1.5 pr-3 font-semibold">
                        KM
                      </th>
                      <th scope="col" className="py-1.5 pr-3 font-semibold">
                        Distance
                      </th>
                      <th scope="col" className="py-1.5 pr-3 font-semibold">
                        Pace
                      </th>
                      <th scope="col" className="py-1.5 pr-3 font-semibold">
                        Elev Gain
                      </th>
                      <th scope="col" className="py-1.5 font-semibold text-right">
                        Calories
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-subtle)] text-[var(--text-primary)]">
                    {summaryData.splits.map((split) => (
                      <tr key={split.kmIndex}>
                        <td className="py-1.5 pr-3">{split.kmIndex}</td>
                        <td className="py-1.5 pr-3">{Math.round(split.distanceM)} m</td>
                        <td className="py-1.5 pr-3">{formatPace(split.paceSecPerKm)}</td>
                        <td className="py-1.5 pr-3">+{Math.round(split.elevationGainM)} m</td>
                        <td className="py-1.5 text-right">{split.caloriesKcal.toFixed(1)} kcal</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {saveError && (
            <div
              role="alert"
              className="rounded-xl border border-red-600/35 bg-red-500/10 px-3 py-2 text-xs font-semibold text-red-800 dark:text-red-300 flex items-start gap-2"
            >
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
              <span>{saveError}</span>
            </div>
          )}

          <div className="flex flex-col sm:flex-row flex-wrap items-stretch sm:items-center justify-between gap-2.5 pt-1">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={onExportGpx}
                disabled={savingRun}
                className="min-h-11 px-4 rounded-full border border-[var(--border-button)] bg-[var(--surface-inset)] hover:bg-[var(--surface-hover)] text-xs font-semibold text-[var(--text-primary)] inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400"
              >
                <Download className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>Export GPX</span>
              </button>

              <button
                type="button"
                onClick={onResumeRun}
                disabled={savingRun || enrichingSummary}
                className="min-h-11 px-4 rounded-full border border-[var(--border-button)] bg-[var(--surface-inset)] hover:bg-[var(--surface-hover)] text-xs font-semibold text-[var(--text-primary)] inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400"
              >
                <RotateCcw className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>Resume Run</span>
              </button>

              <button
                type="button"
                onClick={onDiscardRun}
                disabled={savingRun}
                className="min-h-11 px-4 rounded-full border border-[var(--border-default)] bg-[var(--surface-inset)] hover:bg-[var(--surface-hover)] text-xs font-semibold text-[var(--text-secondary)] hover:text-red-700 dark:hover:text-red-400 inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400"
              >
                <Trash2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>Discard Run</span>
              </button>
            </div>

            <button
              type="button"
              onClick={onSaveRun}
              disabled={savingRun || enrichingSummary}
              className="min-h-12 px-6 rounded-full bg-red-700 hover:bg-red-600 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400"
            >
              {savingRun ? (
                <>
                  <RefreshCw
                    className="w-4 h-4 motion-safe:animate-spin shrink-0"
                    aria-hidden="true"
                  />
                  <span>Saving Run...</span>
                </>
              ) : (
                <>
                  <Save className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>Save Run</span>
                </>
              )}
            </button>
          </div>
        </section>
      </div>
    </div>
  );
}

export function RecordCalorieInfoDialog({
  titleId,
  descriptionId,
  weightLabel,
  onClose,
}: {
  titleId: string;
  descriptionId: string;
  weightLabel: string;
  onClose: () => void;
}) {
  return (
    <DialogSurface
      variant="sheet"
      maxWidthCss="34rem"
      titleId={titleId}
      descriptionId={descriptionId}
      onRequestClose={onClose}
      dismissOnBackdropClick
    >
      <div className="p-5 space-y-4">
        <div className="space-y-1">
          <h2 id={titleId} className="font-display font-semibold text-lg text-[var(--text-primary)]">
            How Calories Are Calculated
          </h2>
          <p id={descriptionId} className="text-xs text-[var(--text-secondary)]">
            Both live telemetry and server verification run the exact same metabolic formula.
          </p>
        </div>

        <div className="space-y-2.5 text-xs text-[var(--text-secondary)] leading-relaxed">
          <p>
            <strong className="text-[var(--text-primary)]">
              Net Exercise Cost (Minetti et al., 2002):
            </strong>{' '}
            Published in <em>J Appl Physiol 93:1039-1046</em>, this fifth-order grade polynomial
            models the energetic cost of running (at 1.8 m/s or faster) and walking (below 1.8 m/s)
            across terrain grades clamped between -45% and +45%.
          </p>
          <p>
            <strong className="text-[var(--text-primary)]">
              Resting Baseline (Herrmann et al., 2024):
            </strong>{' '}
            From the 2024 Adult Compendium of Physical Activities, a resting 1-MET baseline (1.05
            kcal/kg/hr) is added for active moving duration so total calories match exercise science
            totals.
          </p>
          <p>
            <strong className="text-[var(--text-primary)]">
              Weight &amp; Stationary Protection:
            </strong>{' '}
            Calculations scale by your saved body weight ({weightLabel}). Stationary gaps longer
            than 180 seconds with under 10 meters of movement are excluded so forgotten pauses do not
            accrue ghost calories.
          </p>
        </div>

        <div className="flex justify-end pt-1">
          <button
            type="button"
            onClick={onClose}
            className="min-h-11 px-4 rounded-xl bg-red-700 hover:bg-red-600 text-white text-xs font-semibold cursor-pointer transition-colors"
          >
            Close
          </button>
        </div>
      </div>
    </DialogSurface>
  );
}
