import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { collection, onSnapshot, query, where } from 'firebase/firestore';
import { db } from '../../firebase';
import type { ChipRead, LiveRunnerPresence, Race, RunnerProfile } from '../../types';
import { authenticatedFetch } from '../../lib/access';
import { startLanJsonPoller } from '../../lib/lanBridge';
import { loadPublishedCourse } from '../../lib/routes/routeStore';
import { createEmptyRouteGeometry, processCanonicalGeometry } from '../../lib/routes/geometry';
import { locateAtChainage } from '../../lib/routes/anchoring';
import { presenceTrailSegments } from '../../lib/runs/livePositionSync';
import {
  fuseLiveParticipantTracking,
  type FusedParticipantPresence,
} from '../../lib/runs/liveTrackingFusion';
import type { PublishedRaceRoute } from '../../lib/routes/types';
import type { LiveParticipantPin } from './RouteMapCanvas';

const RouteMapCanvas = lazy(() => import('./RouteMapCanvas'));
type Connection = 'loading' | 'connected' | 'offline' | 'unavailable';

function validPresence(entry: LiveRunnerPresence) {
  return (
    entry.shareLive === true
    && Boolean(entry.publicationId)
    && Number.isFinite(entry.lat)
    && Math.abs(entry.lat) <= 90
    && Number.isFinite(entry.lon)
    && Math.abs(entry.lon) <= 180
  );
}

function statusOptionLabel(entry: FusedParticipantPresence): string {
  if (entry.trackingMode === 'finished') return 'Finished';
  if (entry.trackingMode === 'off-course') return 'Off course';
  if (entry.trackingMode === 'rfid-checkpoint') return 'RFID checkpoint';
  if (entry.trackingMode === 'last-known') return 'Last known';
  return 'Live';
}

function statusDetailLabel(entry: FusedParticipantPresence): string {
  if (entry.trackingMode === 'finished') return 'Finish checkpoint received';
  if (entry.trackingMode === 'off-course') return 'Off course';
  if (entry.trackingMode === 'rfid-checkpoint') return 'RFID checkpoint verified';
  if (entry.trackingMode === 'last-known') return 'Last known position';
  return 'Live GPS position';
}

function transportLabel(entry: FusedParticipantPresence): string {
  if (entry.transport === 'rfid-checkpoint') return 'RFID scanner (Start/Finish)';
  if (entry.transport === 'peer-mesh-relay') {
    const hops = entry.relayHopCount ? ` (${entry.relayHopCount} ${entry.relayHopCount === 1 ? 'hop' : 'hops'})` : '';
    const origin = entry.originSource === 'watch-gps' ? ' · Watch GPS' : '';
    return `Peer mesh relay${hops}${origin}`;
  }
  if (entry.transport === 'lan-relay') return 'On-site LAN relay';
  if (entry.transport === 'dtn-backfill') return 'Delayed offline sync';
  return 'Cloud GPS';
}

export default function LiveRunnerMap({
  race,
  chipReads,
  runners,
  enableLanRelay = false,
  includeRfidOnlyParticipants = false,
  fixturePositions,
  fixtureLanPositions,
  fixtureCourses,
  fixtureChipReads,
  fixtureRunners,
}: {
  race: Race;
  chipReads?: ChipRead[];
  runners?: RunnerProfile[];
  enableLanRelay?: boolean;
  includeRfidOnlyParticipants?: boolean;
  fixturePositions?: LiveRunnerPresence[];
  fixtureLanPositions?: LiveRunnerPresence[];
  fixtureCourses?: PublishedRaceRoute[];
  fixtureChipReads?: ChipRead[];
  fixtureRunners?: RunnerProfile[];
}) {
  const [cloudPositions, setCloudPositions] = useState<LiveRunnerPresence[]>([]);
  const [lanPositions, setLanPositions] = useState<LiveRunnerPresence[]>([]);
  const [cloudConnection, setCloudConnection] = useState<Connection>('loading');
  const [lanConnected, setLanConnected] = useState<boolean>(false);
  const [distanceFilter, setDistanceFilter] = useState('');
  const [selected, setSelected] = useState('');
  const [selectedMarkerId, setSelectedMarkerId] = useState('');
  const [loadedCourses, setLoadedCourses] = useState<PublishedRaceRoute[]>([]);
  const [course, setCourse] = useState<PublishedRaceRoute | null>(null);
  const [courseError, setCourseError] = useState('');
  const [camera, setCamera] = useState<{ lat: number; lon: number; zoom: number; nonce: number } | null>(null);
  const [fitNonce, setFitNonce] = useState(0);
  const [now, setNow] = useState(Date.now);
  const [theme, setTheme] = useState<'light' | 'dark'>(() =>
    typeof document !== 'undefined' && document.documentElement.classList.contains('dark') ? 'dark' : 'light',
  );

  // 1. Cloud Firestore live presence stream
  useEffect(() => {
    setCloudPositions([]);
    setSelected('');
    setDistanceFilter('');
    setCamera(null);
    setCloudConnection('loading');
    if (fixturePositions) {
      setCloudPositions(fixturePositions.filter(validPresence));
      setCloudConnection('connected');
      return;
    }
    return onSnapshot(
      query(collection(db, 'liveRunnerPresence'), where('raceId', '==', race.id), where('shareLive', '==', true)),
      { includeMetadataChanges: true },
      (snapshot) => {
        setCloudPositions(snapshot.docs.map((entry) => entry.data() as LiveRunnerPresence).filter(validPresence));
        setCloudConnection(snapshot.metadata.fromCache ? 'offline' : 'connected');
      },
      (error) => {
        if (error.code === 'permission-denied') setCloudPositions([]);
        setCloudConnection('unavailable');
      },
    );
  }, [race.id, fixturePositions]);

  // 2. On-site Local LAN relay poller (zero-internet venue tracking)
  useEffect(() => {
    if (fixtureLanPositions) {
      setLanPositions(fixtureLanPositions.filter(validPresence));
      setLanConnected(true);
      return;
    }
    if (!enableLanRelay || fixturePositions) {
      setLanPositions([]);
      setLanConnected(false);
      return;
    }
    const endpoint = `/api/live-positions?raceId=${encodeURIComponent(race.id)}`;
    return startLanJsonPoller({
      endpoint,
      fetcher: (url, init) => authenticatedFetch(url, init),
      activeIntervalMs: 5_000,
      idleBackoffMs: 25_000,
      onData: (payload) => {
        setLanConnected(true);
        const record = payload as { positions?: unknown };
        const items = Array.isArray(record?.positions)
          ? (record.positions as LiveRunnerPresence[]).filter(validPresence)
          : [];
        setLanPositions(items);
      },
      onNotModified: () => setLanConnected(true),
      onDisconnected: () => setLanConnected(false),
    });
  }, [race.id, enableLanRelay, fixturePositions, fixtureLanPositions]);

  // 3. Load published GPX courses across race distances so RFID checkpoint reads anchor to real coordinates
  useEffect(() => {
    if (fixtureCourses) {
      setLoadedCourses(fixtureCourses);
      return;
    }
    let active = true;
    void Promise.all(
      race.distances.map((dist) =>
        loadPublishedCourse(race.id, dist.id)
          .then((res) => res.publication ?? null)
          .catch(() => null),
      ),
    ).then((pubs) => {
      if (!active) return;
      setLoadedCourses(pubs.filter((p): p is PublishedRaceRoute => Boolean(p)));
    });
    return () => {
      active = false;
    };
  }, [race.id, race.distances, fixtureCourses]);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 5_000);
    return () => window.clearInterval(timer);
  }, []);

  const effectiveChipReads = fixtureChipReads ?? chipReads ?? [];
  const effectiveRunners = fixtureRunners ?? runners ?? [];
  const allCourses = fixtureCourses ?? loadedCourses;

  const fusedPositions = useMemo<FusedParticipantPresence[]>(
    () =>
      fuseLiveParticipantTracking({
        raceId: race.id,
        cloudPositions,
        lanPositions,
        chipReads: effectiveChipReads,
        checkpoints: race.checkpoints,
        courses: allCourses,
        runners: effectiveRunners,
        nowMs: now,
        cloudConnected: cloudConnection === 'connected',
        lanConnected,
        includeRfidOnlyParticipants,
      }),
    [
      race.id,
      race.checkpoints,
      cloudPositions,
      lanPositions,
      effectiveChipReads,
      allCourses,
      effectiveRunners,
      now,
      cloudConnection,
      lanConnected,
      includeRfidOnlyParticipants,
    ],
  );

  const visible = useMemo(
    () => fusedPositions.filter((entry) => !distanceFilter || entry.distance === distanceFilter),
    [fusedPositions, distanceFilter],
  );
  const runner = visible.find((entry) => entry.id === selected) || visible[0];

  const pins = useMemo<LiveParticipantPin[]>(
    () =>
      visible.map((entry) => ({
        id: entry.id,
        lat: entry.lat,
        lon: entry.lon,
        status: entry.trackingMode,
        selected: entry.id === runner?.id,
      })),
    [visible, runner?.id],
  );

  const liveCount = pins.filter((pin) => pin.status === 'live' || pin.status === 'off-course').length;
  const offCourseCount = pins.filter((pin) => pin.status === 'off-course').length;
  const rfidCheckpointCount = pins.filter((pin) => pin.status === 'rfid-checkpoint').length;
  const lastKnownCount = pins.filter((pin) => pin.status === 'last-known').length;
  const finishedCount = pins.filter((pin) => pin.status === 'finished').length;

  const distance = race.distances.find((entry) => entry.label === runner?.distance);
  useEffect(() => {
    let active = true;
    setCourseError('');
    setSelectedMarkerId('');
    const localMatch = allCourses.find(
      (entry) =>
        (runner?.publicationId && entry.id === runner.publicationId)
        || (distance && entry.distanceId === distance.id),
    );
    if (localMatch) {
      setCourse(localMatch);
      return;
    }
    setCourse(null);
    if (fixtureCourses) return;
    if (distance && runner?.publicationId) {
      void loadPublishedCourse(race.id, distance.id, runner.publicationId)
        .then((result) => {
          if (!active) return;
          setCourse(result.publication ?? null);
          if (!result.publication) setCourseError('GPX course unavailable. Participant positions are still displayed.');
        })
        .catch(() => {
          if (active) setCourseError('GPX course unavailable. Participant positions are still displayed.');
        });
    }
    return () => {
      active = false;
    };
  }, [race.id, distance?.id, runner?.publicationId, allCourses, fixtureCourses]);

  const route = useMemo(() => {
    if (course) {
      try {
        return processCanonicalGeometry(course.canonicalGeometry);
      } catch {
        /* Keep participant pins usable if a course cannot be decoded. */
      }
    }
    return processCanonicalGeometry(createEmptyRouteGeometry());
  }, [course]);

  const selectRunner = useCallback(
    (id: string) => {
      const next = visible.find((entry) => entry.id === id);
      if (!next) return;
      setSelected(id);
      setFitNonce(0);
      setCamera({ lat: next.lat, lon: next.lon, zoom: 16, nonce: Date.now() });
    },
    [visible],
  );

  const selectedMarker = course?.markers.find((marker) => marker.id === selectedMarkerId);
  const selection =
    course && route.points.length
      ? locateAtChainage(route, runner?.chainageM ?? 0)
      : {
          chainageM: 0,
          passNumber: 1,
          segmentIndex: 0,
          pointIndex: 0,
          latitude: runner?.lat ?? 12.6,
          longitude: runner?.lon ?? 121.8,
        };
  const fieldClass =
    'mt-1 block w-full min-h-11 min-w-0 rounded-lg border border-[var(--border-default)] bg-[var(--surface-inset)] px-3 text-sm text-[var(--text-primary)]';

  const connectionSummary = fixturePositions
    ? 'Simulation'
    : cloudConnection === 'connected' && lanConnected
      ? 'Cloud + LAN relay'
      : cloudConnection === 'connected'
        ? 'Receiving updates'
        : lanConnected
          ? 'On-site LAN relay'
          : cloudConnection === 'loading'
            ? 'Connecting'
            : 'Last known positions only';

  const showOfflineBanner =
    !fixturePositions
    && cloudConnection !== 'connected'
    && cloudConnection !== 'loading'
    && !lanConnected;
  const showLanOnlyBanner =
    !fixturePositions
    && cloudConnection !== 'connected'
    && cloudConnection !== 'loading'
    && lanConnected;

  return (
    <section className="space-y-4 min-w-0" aria-label="Live runner tracking">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h4 className="text-xl font-semibold text-[var(--text-primary)]">Live participant tracking</h4>
          <p className="text-sm text-[var(--text-secondary)]">
            {includeRfidOnlyParticipants
              ? 'Start and Finish are verified by RFID scanners. Intermediate checkpoints and off-grid trails sync via GPS/GPX, BLE peer mesh, and on-site LAN relay.'
              : 'Only participants who consented to share their location appear here.'}
          </p>
        </div>
        <p role="status" className="text-xs font-semibold text-[var(--text-secondary)]">
          {connectionSummary}
        </p>
      </div>

      {showOfflineBanner && (
        <p role="alert" className="rounded-lg border border-amber-600/40 p-3 text-sm text-[var(--text-primary)]">
          Location delivery is unavailable. The displayed positions are not live.
        </p>
      )}
      {showLanOnlyBanner && (
        <p role="status" className="rounded-lg border border-blue-600/40 p-3 text-sm text-[var(--text-primary)]">
          Cloud connection offline. Displaying on-site LAN relay positions and independent RFID checkpoint scans.
        </p>
      )}

      <dl className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        {[
          [liveCount, 'Live', 'text-emerald-700 dark:text-emerald-400'],
          [offCourseCount, 'Off course', 'text-orange-700 dark:text-orange-400'],
          [lastKnownCount + rfidCheckpointCount, rfidCheckpointCount > 0 ? 'Last known / RFID' : 'Last known', 'text-amber-800 dark:text-amber-300'],
          [finishedCount, 'Finished', 'text-[var(--text-primary)]'],
        ].map(([count, label, color]) => (
          <div key={String(label)} className="rounded-lg border border-[var(--border-default)] p-3">
            <dt className="text-xs text-[var(--text-secondary)]">{label}</dt>
            <dd className={`text-2xl font-semibold tabular-nums ${color}`}>{count}</dd>
          </div>
        ))}
      </dl>

      <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
        <label className="text-sm text-[var(--text-secondary)]">
          Distance
          <select
            aria-label="Distance"
            className={fieldClass}
            value={distanceFilter}
            onChange={(event) => {
              setDistanceFilter(event.target.value);
              setSelected('');
              setFitNonce(0);
            }}
          >
            <option value="">All distances</option>
            {race.distances.map((entry) => (
              <option key={entry.id} value={entry.label}>
                {entry.label}
              </option>
            ))}
          </select>
        </label>
        <label className="text-sm text-[var(--text-secondary)]">
          Participant
          <select
            aria-label="Participant"
            className={fieldClass}
            value={runner?.id || ''}
            disabled={!runner}
            onChange={(event) => selectRunner(event.target.value)}
          >
            {!runner && <option value="">No shared locations</option>}
            {visible.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.bibNumber} · {entry.displayName} · {statusOptionLabel(entry)}
              </option>
            ))}
          </select>
        </label>
      </div>

      {!runner ? (
        <p className="text-sm text-[var(--text-secondary)]">Waiting for runners sharing their race location.</p>
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-[var(--text-secondary)]">
              {course ? `Shown GPX: ${course.distanceLabel}` : 'Participant locations'}
            </p>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                className="min-h-11 rounded-lg border border-[var(--border-default)] px-3 text-sm font-semibold"
                onClick={() => {
                  setCamera(null);
                  setFitNonce(Date.now());
                }}
              >
                Fit participants
              </button>
              <button
                type="button"
                className="min-h-11 rounded-lg border border-[var(--border-default)] px-3 text-sm font-semibold"
                onClick={() => selectRunner(runner.id)}
              >
                Center participant
              </button>
            </div>
          </div>

          {courseError && <p className="text-xs text-[var(--text-secondary)]">{courseError}</p>}

          <Suspense fallback={<p role="status">Loading participant map.</p>}>
            <RouteMapCanvas
              route={route}
              routeIdentityKey={course?.id || `live-${race.id}`}
              markers={course?.markers || []}
              passedCheckpointIds={runner.passedCheckpointIds}
              selection={selection}
              selectedMarkerId={selectedMarkerId}
              onSelectMarker={(marker) => setSelectedMarkerId(marker.id)}
              theme={theme}
              onToggleMapTheme={setTheme}
              heightClassName="h-80 sm:h-[440px]"
              cursorVisible={false}
              hideHud
              compactControls
              flyToTrigger={camera}
              liveParticipantPins={pins}
              onSelectParticipant={selectRunner}
              fitParticipantPinsNonce={fitNonce}
              gpsLivePosition={
                runner.accuracyM && Number.isFinite(runner.accuracyM) && runner.trackingMode !== 'rfid-checkpoint'
                  ? {
                      lat: runner.lat,
                      lon: runner.lon,
                      accuracyM: runner.accuracyM,
                      isStale: runner.trackingMode !== 'live' && runner.trackingMode !== 'off-course',
                      offRoute: runner.trackingMode === 'off-course',
                    }
                  : null
              }
              gpsBreadcrumbSegments={presenceTrailSegments(runner.trail || [])}
            />
          </Suspense>

          <div className="flex flex-wrap gap-x-4 gap-y-2 text-xs text-[var(--text-secondary)]">
            <span className="text-emerald-700 dark:text-emerald-400">● Live</span>
            <span className="text-orange-700 dark:text-orange-400">● Off course</span>
            <span className="text-blue-700 dark:text-blue-400">● RFID checkpoint</span>
            <span className="text-amber-800 dark:text-amber-300">● Last known</span>
            <span>● Finished</span>
          </div>

          {selectedMarker && (
            <p className="text-sm text-[var(--text-secondary)]">
              Checkpoint: {selectedMarker.name} · {(selectedMarker.chainageM / 1000).toFixed(2)} km
              {runner.rfidVerifiedCheckpointIds.includes(selectedMarker.timingCheckpointId || selectedMarker.id)
                ? ' · RFID verified'
                : runner.passedCheckpointIds?.includes(selectedMarker.timingCheckpointId || selectedMarker.id)
                  ? ' · GPS passed'
                  : ''}
            </p>
          )}

          <div className="border-t border-[var(--border-default)] pt-3 space-y-1" aria-label="Selected participant details">
            <p className="text-base font-semibold text-[var(--text-primary)]">
              {runner.bibNumber} · {runner.displayName}
            </p>
            <p className="text-sm text-[var(--text-secondary)]">
              {statusDetailLabel(runner)} · {runner.distance}
            </p>
            <p className="text-xs text-[var(--text-secondary)]">
              {runner.trackingMode === 'rfid-checkpoint' ? 'RFID scan' : runner.fixAt ? 'GPS fix' : 'Last received'}:{' '}
              {Number.isFinite(Date.parse(runner.fixAt || runner.updatedAt))
                ? new Date(runner.fixAt || runner.updatedAt).toLocaleTimeString()
                : 'Unknown'}
              {runner.accuracyM && runner.trackingMode !== 'rfid-checkpoint' ? ` · ±${Math.round(runner.accuracyM)} m` : ''}
              {runner.lastCheckpointLabel ? ` · Last checkpoint: ${runner.lastCheckpointLabel}` : ''}
              {` · Source: ${transportLabel(runner)}`}
            </p>
            {(runner.rfidVerifiedCheckpointIds.length > 0 || runner.gpsOnlyCheckpointIds.length > 0) && (
              <p className="text-xs text-[var(--text-secondary)]">
                Verification: {runner.rfidVerifiedCheckpointIds.length} RFID Start/Finish
                {runner.gpsOnlyCheckpointIds.length > 0 ? ` · ${runner.gpsOnlyCheckpointIds.length} GPS/GPX checkpoints` : ''}
              </p>
            )}
            {runner.timingDiscrepancies.length > 0 && (
              <p role="alert" className="text-xs font-semibold text-amber-800 dark:text-amber-300">
                Checkpoint timing check needed: {runner.timingDiscrepancies
                  .map((d) => `${d.checkpointLabel} (${d.deltaSeconds}s GPS vs RFID delta)`)
                  .join(', ')}
              </p>
            )}
          </div>
        </>
      )}
    </section>
  );
}
