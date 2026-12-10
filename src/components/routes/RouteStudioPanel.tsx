import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Activity,
  AlertTriangle,
  Archive,
  ArrowLeftRight,
  Camera,
  CheckCircle2,
  ChevronDown,
  Compass,
  Copy,
  Crosshair,
  Download,
  Eraser,
  Flag,
  Hand,
  History,
  Layers,
  LocateFixed,
  Lock,
  MapPin,
  Maximize2,
  Minimize2,
  Mountain,
  Move,
  Navigation,
  Paintbrush,
  PenTool,
  Pencil,
  Play,
  Plus,
  Redo2,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldAlert,
  SlidersHorizontal,
  Square,
  Trash2,
  Undo2,
  Unlock,
  Upload,
  X,
} from 'lucide-react';
import { fetchGpxText, parseGpxRoute } from '../../lib/gpxRoute';
import { useAccess, useScopedRaces } from '../../lib/access';
import { useFormDraft } from '../../hooks/useFormDraft';
import {
  buildRouteMarkersFromGpxWaypoints,
  locateAtChainage,
  projectCoordinateToRoute,
  reanchorMarkersForRoute,
} from '../../lib/routes/anchoring';
import { buildCourseAnalytics } from '../../lib/routes/courseAnalytics';
import { reconcileRouteCheckpoints, routeCheckpointId, sameCheckpointConfiguration } from '../../lib/routes/checkpointSync';
import {
  createEmptyRouteGeometry,
  exportSanitizedGpx,
  geodesicDistanceM,
  processCanonicalGeometry,
  reverseCanonicalGeometry,
} from '../../lib/routes/geometry';
import {
  defaultBasemapForTheme,
  MAP_BASEMAP_OPTIONS,
  type MapBasemapStyle,
  type MapThemeMode,
} from '../../lib/routes/mapProviders';
import {
  prepareCourseMapLayerManifest,
  RACEPULSE_TERRAIN_LABEL,
} from '../../lib/routes/philippinesMapTiles';
import { createSyntheticLandmarkPhoto, processLandmarkPhotoFile } from '../../lib/routes/photoProcessor';
import {
  archivePresetCommand,
  bindAndPublishRaceRouteCommand,
  createPresetDraftCommand,
  createPresetVersionCommand,
  DEMO_BAGUIO_RACE,
  describePresetConfigStatus,
  duplicatePresetCommand,
  ensureDemoCoursesSeeded,
  getRouteStoreSnapshot,
  isDemoSeedEnabled,
  migrateLegacyRaceGpxCommand,
  resyncRacePublicationsToCloud,
  retryPublicationCloudSync,
  rollbackPublicationCommand,
  runQuarterlyNationalMosaicRefreshCommand,
  runWeeklyClearImageryCheckCommand,
  savePresetDraftCommand,
  sortRoutePresetsForDistance,
  subscribePublicationCloudSync,
  subscribeRouteStore,
  validatePublicationReadiness,
  withdrawPublicationCommand,
  type LegacyMigrationResult,
  type PublicationCloudSyncEntry,
  type RouteWorkspaceStore,
} from '../../lib/routes/routeStore';
import {
  appendPaintedStrokeToGeometry,
  applyTerrainScenarioToRange,
  clearRouteCanvas,
  commitGpsTrackToGeometry,
  createGpsTrailState,
  densifyAndElevateDrawnSegments,
  erasePointsInRadius,
  estimatePhilippineTopographicElevationM,
  generateSimulatedGpsWalk,
  generateSplitKmMarkers,
  isDefaultStarterGeometry,
  mirrorOutAndBackRoute,
  processGpsBreadcrumbFix,
  relocateStartPointInGeometry,
  removeStartPointFromGeometry,
  sampleTerrainElevationForGeometry,
  smoothEntireGeometry,
  SURFACE_LABELS,
  TERRAIN_SCENARIO_LABELS,
  type GpsBreadcrumbFix,
  type GpsTrailState,
} from '../../lib/routes/trailTools';
import { buildRaceCoursePath } from '../../lib/routes/routing';
import {
  hasOpenTopLayerOverlay,
  resolveFullscreenEscapeAction,
  selectStudioTabInFullscreen,
  toggleStudioFullscreen,
  type RouteStudioTab,
} from '../../lib/routes/fullscreenStudio';
import {
  deleteRouteMarker,
  moveRouteMarker,
  relocateEndpointVertex,
  renameRouteMarker,
} from '../../lib/routes/markerActions';
import { appendCourseLeg, distanceBetween, nearestMappedRoad, repeatFirstCourseLap, resolveRoadLeg, syncCourseEndpoints, type CourseCoordinate } from '../../lib/routes/courseEditing';
import type {
  CanonicalRouteGeometry,
  RouteAnchorCandidate,
  RouteMarker,
  RouteMarkerKind,
  RouteSelectionState,
  RouteSurfaceType,
  TerrainScenarioTag,
} from '../../lib/routes/types';
import { useWorkspaceHeader } from '../../lib/workspaceHeader';
import type { Race, UserProfile } from '../../types';
import RouteElevationProfile from '../RouteElevationProfile';
import RouteMapCanvas, { type MapColorMode, type MapDrawMode } from './RouteMapCanvas';
import {
  isGeolocationAvailable,
  requestDeviceLocationPermission,
  watchDeviceLocation,
} from '../../lib/routes/deviceGeolocation';
import { Select } from '../ui/Select';
import DraftStatusBanner from '../ui/DraftStatusBanner';
import { useFeedback } from '../ui/FeedbackProvider';

type StudioTab = RouteStudioTab;
type TrailEditOption = 'draw' | 'gps';

const SERVICE_OPTIONS = [
  'Water',
  'Electrolytes',
  'Energy gels',
  'First aid',
  'Restrooms',
  'Bag drop',
  'Timing mat',
] as const;

const MARKER_KINDS: RouteMarkerKind[] = [
  'start',
  'finish',
  'timing',
  'aid',
  'water',
  'medical',
  'hazard',
  'landmark',
];

interface RouteStudioPanelProps {
  profile: UserProfile;
  theme?: MapThemeMode;
  initialPresetId?: string;
  racesOverride?: Race[];
  onNavigateUrl?: (url: string) => void;
  onBackHome?: () => void;
}

export default function RouteStudioPanel({
  profile,
  theme: propTheme,
  initialPresetId,
  racesOverride,
  onNavigateUrl,
  onBackHome,
}: RouteStudioPanelProps) {
  const { confirm } = useFeedback();
  const { can } = useAccess();
  const canCreateRoute = can('routes.create');
  const canEditRoute = can('routes.edit');
  const canUploadRouteMedia = can('routes.media');
  const canPublishRoute = can('routes.publish');
  const canAssignRoute = can('routes.assign');
  const canArchiveRoute = can('routes.archive');
  const scopedRaces = useScopedRaces();
  const demoMode = isDemoSeedEnabled();
  const [store, setStore] = useState<RouteWorkspaceStore>(() => getRouteStoreSnapshot());
  const [activeTab, setActiveTab] = useState<StudioTab>('course');
  const [trailOption, setTrailOption] = useState<TrailEditOption>('draw');
  const [selectedPresetId, setSelectedPresetId] = useState<string>(initialPresetId || '');

  // Draft working copy with Undo / Redo history
  const [draftTitle, setDraftTitle] = useState('');
  const [draftRegion, setDraftRegion] = useState('');
  const [editSummary, setEditSummary] = useState('');
  const [sourceFileName, setSourceFileName] = useState('');
  const [rawGpxText, setRawGpxText] = useState('');
  const [selectedTracks, setSelectedTracks] = useState<number[]>([0]);
  const [geometry, setGeometry] = useState<CanonicalRouteGeometry>(createEmptyRouteGeometry);
  const [markers, setMarkers] = useState<RouteMarker[]>([]);
  const [undoStack, setUndoStack] = useState<Array<{ geometry: CanonicalRouteGeometry; markers: RouteMarker[] }>>([]);
  const [redoStack, setRedoStack] = useState<Array<{ geometry: CanonicalRouteGeometry; markers: RouteMarker[] }>>([]);
  const [expectedRevision, setExpectedRevision] = useState(1);
  const [dirty, setDirty] = useState(false);

  // Interactive Map + Draw + Paintbrush + Terrain Scenario + Color Layer State
  const [drawMode, setDrawMode] = useState<MapDrawMode>('view');
  const [roadBusy, setRoadBusy] = useState(false);
  const roadBusyRef = useRef(false);
  const editContextRef = useRef({ geometry, drawMode, markers });
  editContextRef.current = { geometry, drawMode, markers };
  const roadLinesRef = useRef<CourseCoordinate[][]>([]);
  const [colorMode, setColorMode] = useState<MapColorMode>('default');
  const [paintSpacingM, setPaintSpacingM] = useState<number>(12);
  const [eraseRadiusM, setEraseRadiusM] = useState<number>(50);
  const [mapPanLocked, setMapPanLocked] = useState<boolean>(false);
  const [studioFullscreen, setStudioFullscreen] = useState<boolean>(false);
  const [fullscreenInspectorOpen, setFullscreenInspectorOpen] = useState<boolean>(false);
  const [fullscreenElevationOpen, setFullscreenElevationOpen] = useState<boolean>(false);
  const [desktopInspectorOpen, setDesktopInspectorOpen] = useState<boolean>(true);
  const [desktopElevationOpen, setDesktopElevationOpen] = useState<boolean>(true);
  const [showMarkerLabels, setShowMarkerLabels] = useState<boolean>(true);
  const [customBasemap, setCustomBasemap] = useState<MapBasemapStyle | null>(null);
  const [importFitNonce, setImportFitNonce] = useState<number>(0);
  const justCreatedPresetIdRef = useRef<string | null>(null);
  const [activeSurfaceType, setActiveSurfaceType] = useState<RouteSurfaceType>('singletrack');
  const [activeTerrainScenario, setActiveTerrainScenario] = useState<TerrainScenarioTag>('normal');
  const [rangeFromKm, setRangeFromKm] = useState('');
  const [rangeToKm, setRangeToKm] = useState('');
  const [selection, setSelection] = useState<RouteSelectionState | null>(null);
  const [selectedMarkerId, setSelectedMarkerId] = useState<string>('');
  const [routeLineMenu, setRouteLineMenu] = useState<{
    latitude: number;
    longitude: number;
    chainageM: number;
    passNumber: number;
    candidates: RouteAnchorCandidate[];
  } | null>(null);
  const [pendingPassChoice, setPendingPassChoice] = useState<{
    mode: 'add' | 'move';
    latitude: number;
    longitude: number;
    kind?: RouteMarkerKind;
    markerId?: string;
    candidates: RouteAnchorCandidate[];
  } | null>(null);
  const [markerContextMenu, setMarkerContextMenu] = useState<{
    markerId: string;
    mode: 'actions' | 'rename';
    draftName: string;
  } | null>(null);
  const [movingMarkerId, setMovingMarkerId] = useState<string | null>(null);
  const [coordLat, setCoordLat] = useState('');
  const [coordLon, setCoordLon] = useState('');
  const [coordEle, setCoordEle] = useState('');

  // Live Accurate GPS Trail Tracking State + Refs to avoid stale closure in GNSS callback
  const [gpsState, setGpsState] = useState<GpsTrailState>(() => createGpsTrailState({ maxAccuracyM: 25 }));
  const [gpsError, setGpsError] = useState('');
  const [flyToTrigger, setFlyToTrigger] = useState<{
    lat: number;
    lon: number;
    zoom?: number;
    nonce: number;
  } | null>(null);
  const initialGpsCenteredRef = useRef(false);
  const currentMapCenterRef = useRef<{ lat: number; lon: number }>({ lat: 16.4121, lon: 120.595 });
  const gpsCleanupWatchRef = useRef<(() => void) | null>(null);
  const gpsFixReceivedRef = useRef(false);
  const activeSurfaceTypeRef = useRef(activeSurfaceType);
  activeSurfaceTypeRef.current = activeSurfaceType;
  const activeTerrainScenarioRef = useRef(activeTerrainScenario);
  activeTerrainScenarioRef.current = activeTerrainScenario;
  const [mobileInspectorOpen, setMobileInspectorOpen] = useState(false);
  const [mobileControlsOpen, setMobileControlsOpen] = useState(false);

  const headerCtx = useWorkspaceHeader();
  const setDesktopLocked = headerCtx?.setDesktopLocked;
  const setSplitViewportLocked = headerCtx?.setSplitViewportLocked;

  useEffect(() => {
    if (!onBackHome) return;
    setDesktopLocked?.(true);
    setSplitViewportLocked?.(true);
    return () => {
      setDesktopLocked?.(false);
      setSplitViewportLocked?.(false);
    };
  }, [onBackHome, setDesktopLocked, setSplitViewportLocked]);

  // Photo Upload State
  const [photoCaption, setPhotoCaption] = useState('');
  const [photoAlt, setPhotoAlt] = useState('');
  const [photoCredit, setPhotoCredit] = useState('');
  const [photoRights, setPhotoRights] = useState(false);
  const [photoBusy, setPhotoBusy] = useState(false);

  // Versioning, Race Binding, Publish, Withdraw & Migration State
  const [reviewNotes, setReviewNotes] = useState('');
  const requestedUrlParamsRef = useRef<{ raceId: string; distanceId: string; applied: boolean }>(
    (() => {
      if (typeof window === 'undefined') return { raceId: '', distanceId: '', applied: true };
      const params = new URLSearchParams(window.location.search);
      return {
        raceId: params.get('raceId') || '',
        distanceId: params.get('distanceId') || '',
        applied: false,
      };
    })(),
  );
  const [targetRaceId, setTargetRaceId] = useState('');
  const [targetDistanceId, setTargetDistanceId] = useState('');
  const [selectedVersionId, setSelectedVersionId] = useState('');
  const [checkpointLinks, setCheckpointLinks] = useState<Record<string, string>>({});
  const [overrideFreeze, setOverrideFreeze] = useState(false);
  const [publishReason, setPublishReason] = useState('');
  const [withdrawReason, setWithdrawReason] = useState('');
  const [simulatedRaceFreeze, setSimulatedRaceFreeze] = useState(false);
  const [migrationDistanceByRace, setMigrationDistanceByRace] = useState<Record<string, string>>({});
  const [migrationResults, setMigrationResults] = useState<Record<string, LegacyMigrationResult>>({});

  // Status / Error banners
  const [statusNotice, setStatusNotice] = useState('');
  const [errorNotice, setErrorNotice] = useState('');
  const [cloudSyncByPubId, setCloudSyncByPubId] = useState<Record<string, PublicationCloudSyncEntry>>({});
  const [resyncBusy, setResyncBusy] = useState(false);
  const [resyncSummary, setResyncSummary] = useState('');

  const gpxInputRef = useRef<HTMLInputElement>(null);
  const photoInputRef = useRef<HTMLInputElement>(null);
  const toolRailRef = useRef<HTMLElement>(null);

  const detectedTheme: MapThemeMode =
    propTheme ||
    (typeof document !== 'undefined' && document.documentElement.classList.contains('dark')
      ? 'dark'
      : 'light');
  const activeBasemapStyle: MapBasemapStyle = customBasemap ?? defaultBasemapForTheme(detectedTheme);

  const handleExportCourseGpx = () => {
    if (!hasRoutePath) {
      setErrorNotice('Draw or import a route with at least 2 points before exporting GPX.');
      return;
    }
    const title = (draftTitle || activePreset?.title || targetRace?.name || 'racepulse-route').trim();
    const targetDistance = targetRace?.distances?.find((d) => d.id === targetDistanceId);
    const xml = exportSanitizedGpx(geometry, {
      title,
      description: editSummary.trim() || reviewNotes.trim() || undefined,
      region: (draftRegion || activePreset?.region || '').trim() || undefined,
      activity: activePreset?.activity,
      raceName: targetRace?.name,
      raceDate: targetRace?.date,
      distanceLabel: targetDistance?.label,
      advertisedKm: targetDistance?.km,
      distanceM: processedRoute.distanceM,
      elevationGainM: processedRoute.elevationGainM,
      elevationLossM: processedRoute.elevationLossM,
      minElevationM: processedRoute.minElevationM,
      maxElevationM: processedRoute.maxElevationM,
      markers,
      includeDraftMarkers: true,
    });
    const slug = title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 64) || 'racepulse-route';
    const blob = new Blob([xml], { type: 'application/gpx+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${slug}.gpx`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    setErrorNotice('');
    setStatusNotice(`Exported ${slug}.gpx (${processedRoute.validationReport.pointCount} pts, ${markers.length} checkpoints).`);
  };

  const handleJumpToPhilippineVenue = (label: string, lat: number, lon: number, zoom = 14.5) => {
    setFlyToTrigger({ lat, lon, zoom, nonce: Date.now() });
    setStatusNotice(`Centered map on ${label}.`);
  };

  const handleToolbarKeyDown = (ev: React.KeyboardEvent<HTMLElement>, orientation: 'horizontal' | 'vertical') => {
    if (typeof HTMLElement !== 'undefined' && 'focusGroup' in HTMLElement.prototype) return;
    const prevKey = orientation === 'vertical' ? 'ArrowUp' : 'ArrowLeft';
    const nextKey = orientation === 'vertical' ? 'ArrowDown' : 'ArrowRight';
    if (![prevKey, nextKey, 'Home', 'End'].includes(ev.key)) return;
    const container = ev.currentTarget;
    const items = Array.from(
      container.querySelectorAll<HTMLElement>('button:not([hidden]), [role="combobox"]:not([hidden])'),
    ).filter((el) => el.offsetParent !== null);
    if (items.length === 0) return;
    const activeEl = document.activeElement as HTMLElement | null;
    const idx = items.indexOf(activeEl as HTMLElement);
    if (idx === -1) return;
    ev.preventDefault();
    let nextIdx = idx;
    if (ev.key === nextKey) nextIdx = (idx + 1) % items.length;
    else if (ev.key === prevKey) nextIdx = (idx - 1 + items.length) % items.length;
    else if (ev.key === 'Home') nextIdx = 0;
    else if (ev.key === 'End') nextIdx = items.length - 1;
    items[nextIdx]?.focus();
  };

  useEffect(() => {
    if (demoMode) {
      void ensureDemoCoursesSeeded();
    }
    return subscribeRouteStore(setStore);
  }, [demoMode]);

  useEffect(() => subscribePublicationCloudSync(setCloudSyncByPubId), []);

  useEffect(() => {
    return () => {
      if (gpsCleanupWatchRef.current) {
        gpsCleanupWatchRef.current();
        gpsCleanupWatchRef.current = null;
      }
    };
  }, []);

  const applyFullscreenState = (next: ReturnType<typeof toggleStudioFullscreen>) => {
    const entering = !studioFullscreen && next.studioFullscreen;
    setStudioFullscreen(next.studioFullscreen);
    setFullscreenInspectorOpen(next.fullscreenInspectorOpen);
    setFullscreenElevationOpen(next.fullscreenElevationOpen);
    setMobileInspectorOpen(next.mobileInspectorOpen);
    setMobileControlsOpen(next.mobileControlsOpen);
    setActiveTab(next.activeTab);
    if (entering) {
      window.requestAnimationFrame(() => {
        toolRailRef.current?.scrollTo({ left: 0, top: 0 });
      });
    }
  };

  const handleToggleFullscreen = (forceNext?: boolean) => {
    applyFullscreenState(
      toggleStudioFullscreen(
        {
          studioFullscreen,
          fullscreenInspectorOpen,
          fullscreenElevationOpen,
          mobileInspectorOpen,
          mobileControlsOpen,
          activeTab,
        },
        forceNext,
      ),
    );
  };

  const handleSelectInspectorTab = (nextTab: StudioTab) => {
    if (studioFullscreen) {
      applyFullscreenState(
        selectStudioTabInFullscreen(
          {
            studioFullscreen,
            fullscreenInspectorOpen,
            fullscreenElevationOpen,
            mobileInspectorOpen,
            mobileControlsOpen,
            activeTab,
          },
          nextTab,
        ),
      );
      return;
    }
    setActiveTab(nextTab);
    if (nextTab === 'versions' || nextTab === 'publish') {
      setMobileInspectorOpen(false);
    }
  };

  useEffect(() => {
    if (drawMode !== 'view') {
      setRouteLineMenu(null);
      setMarkerContextMenu(null);
      setMovingMarkerId(null);
    }
    if (drawMode !== 'place-marker' && drawMode !== 'view') {
      setPendingPassChoice(null);
    }
  }, [drawMode]);

  // Photoshop-style quick keyboard tool switching (V/B/P/E/A/M), Undo/Redo (Ctrl+Z/Y), and layered Escape
  useEffect(() => {
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        const escapeAction = resolveFullscreenEscapeAction({
          defaultPrevented: ev.defaultPrevented,
          hasBlockingTopOverlay: hasOpenTopLayerOverlay(document),
          movingMarkerActive: Boolean(movingMarkerId),
          mapMenuOpen: Boolean(routeLineMenu || markerContextMenu || pendingPassChoice),
          studioFullscreen,
          fullscreenInspectorOpen,
          mobileInspectorOpen,
        });
        if (escapeAction === 'cancel-move-marker') {
          ev.preventDefault();
          setMovingMarkerId(null);
          setPendingPassChoice(null);
        } else if (escapeAction === 'close-map-menu') {
          ev.preventDefault();
          setRouteLineMenu(null);
          setMarkerContextMenu(null);
          setPendingPassChoice(null);
        } else if (escapeAction === 'close-inspector') {
          ev.preventDefault();
          setFullscreenInspectorOpen(false);
        } else if (escapeAction === 'exit-fullscreen') {
          ev.preventDefault();
          handleToggleFullscreen(false);
        } else if (escapeAction === 'close-mobile-inspector') {
          ev.preventDefault();
          setMobileInspectorOpen(false);
        }
        return;
      }
      const targetTag = (document.activeElement?.tagName || '').toUpperCase();
      if (targetTag === 'INPUT' || targetTag === 'TEXTAREA' || targetTag === 'SELECT') return;
      if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'z') {
        ev.preventDefault();
        if (ev.shiftKey) {
          if (redoStack.length > 0) {
            const next = redoStack[0];
            setUndoStack((u) => [...u, { geometry, markers }]);
            setRedoStack(redoStack.slice(1));
            setGeometry(next.geometry);
            setMarkers(next.markers);
            setDirty(true);
          }
        } else if (undoStack.length > 0) {
          const prev = undoStack[undoStack.length - 1];
          setRedoStack((r) => [{ geometry, markers }, ...r]);
          setUndoStack(undoStack.slice(0, -1));
          setGeometry(prev.geometry);
          setMarkers(prev.markers);
          setDirty(true);
        }
        return;
      }
      if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'y') {
        ev.preventDefault();
        if (redoStack.length > 0) {
          const next = redoStack[0];
          setUndoStack((u) => [...u, { geometry, markers }]);
          setRedoStack(redoStack.slice(1));
          setGeometry(next.geometry);
          setMarkers(next.markers);
          setDirty(true);
        }
        return;
      }
      if (ev.ctrlKey || ev.metaKey || ev.altKey) return;
      switch (ev.key.toLowerCase()) {
        case 'v':
          setDrawMode('view');
          break;
        case 's':
          setDrawMode('set-start');
          break;
        case 'b':
          setDrawMode('paint');
          setTrailOption('draw');
          break;
        case 'p':
          setDrawMode('draw');
          setTrailOption('draw');
          break;
        case 'e':
          setDrawMode('erase');
          setTrailOption('draw');
          break;
        case 'a':
          setDrawMode('edit');
          break;
        case 'm':
          setDrawMode('place-marker');
          break;
        case 'f':
          handleToggleFullscreen();
          break;
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    undoStack,
    redoStack,
    geometry,
    markers,
    movingMarkerId,
    routeLineMenu,
    pendingPassChoice,
    markerContextMenu,
    studioFullscreen,
    fullscreenInspectorOpen,
    fullscreenElevationOpen,
    mobileInspectorOpen,
    mobileControlsOpen,
    activeTab,
  ]);

  const allRaces = useMemo(() => {
    if (racesOverride) return racesOverride;
    const map = new Map<string, Race>();
    if (demoMode) {
      map.set(DEMO_BAGUIO_RACE.id, DEMO_BAGUIO_RACE);
    }
    for (const r of scopedRaces) map.set(r.id, r);
    return Array.from(map.values());
  }, [racesOverride, demoMode, scopedRaces]);

  useEffect(() => {
    if (allRaces.length === 0) {
      if (targetRaceId) setTargetRaceId('');
      return;
    }
    if (!requestedUrlParamsRef.current.applied && requestedUrlParamsRef.current.raceId) {
      const requestedRace = allRaces.find((r) => r.id === requestedUrlParamsRef.current.raceId);
      if (requestedRace) {
        requestedUrlParamsRef.current.applied = true;
        setTargetRaceId(requestedRace.id);
        const reqDist = requestedUrlParamsRef.current.distanceId;
        if (reqDist && requestedRace.distances.some((d) => d.id === reqDist)) {
          setTargetDistanceId(reqDist);
        }
        return;
      }
    }
    if (!targetRaceId || !allRaces.some((r) => r.id === targetRaceId)) {
      setTargetRaceId(allRaces[0].id);
    }
  }, [allRaces, targetRaceId]);

  const targetRace = useMemo<Race | null>(() => {
    if (allRaces.length === 0) return null;
    const found = allRaces.find((r) => r.id === targetRaceId) || allRaces[0];
    if (simulatedRaceFreeze && demoMode && found.id === DEMO_BAGUIO_RACE.id) {
      return { ...found, gunStartTime: '2026-12-13T05:00:00+08:00' };
    }
    return found;
  }, [allRaces, targetRaceId, simulatedRaceFreeze, demoMode]);

  useEffect(() => {
    if (!targetRace) {
      if (targetDistanceId) setTargetDistanceId('');
      return;
    }
    if (!targetRace.distances.some((d) => d.id === targetDistanceId)) {
      setTargetDistanceId(targetRace.distances[0]?.id || '');
    }
  }, [targetRace, targetDistanceId]);

  // Scope presets to the selected race and sort Active configuration first, Archived last.
  const presetList = useMemo(() => {
    if (!targetRace) return [];
    const boundIdsForRace = new Set(
      Object.values(store.bindings)
        .filter((b) => b.raceId === targetRace.id)
        .map((b) => b.presetId),
    );
    const scoped = Object.values(store.presets).filter(
      (p) => p.raceId === targetRace.id || boundIdsForRace.has(p.id),
    );
    return sortRoutePresetsForDistance(scoped, store, targetRace.id, targetDistanceId);
  }, [store, targetRace, targetDistanceId]);

  const lastContextKeyRef = useRef<string>('');

  const resetWorkspaceToEmpty = (keepNotices = false) => {
    setSelectedPresetId('');
    setDraftTitle('');
    setDraftRegion('');
    setEditSummary('');
    setSourceFileName('');
    setRawGpxText('');
    setSelectedTracks([0]);
    setGeometry(createEmptyRouteGeometry());
    setMarkers([]);
    setUndoStack([]);
    setRedoStack([]);
    setExpectedRevision(1);
    setDirty(false);
    setSelectedMarkerId('');
    setSelectedVersionId('');
    setCoordLat('');
    setCoordLon('');
    setCoordEle('');
    setRangeFromKm('');
    setRangeToKm('');
    if (!keepNotices) {
      setStatusNotice('');
      setErrorNotice('');
    }
  };

  useEffect(() => {
    if (!targetRace) return;
    const contextKey = `${targetRace.id}::${targetDistanceId || ''}`;
    const contextChanged = lastContextKeyRef.current !== contextKey;
    if (!contextChanged && selectedPresetId && presetList.some((p) => p.id === selectedPresetId)) {
      return;
    }
    if (!contextChanged) {
      return;
    }
    lastContextKeyRef.current = contextKey;

    const boundPresetId = targetDistanceId
      ? store.bindings[`${targetRace.id}_${targetDistanceId}`]?.presetId
      : undefined;
    const boundMatch = boundPresetId
      ? presetList.find((p) => p.id === boundPresetId)
      : undefined;
    const initialMatch = initialPresetId
      ? presetList.find(
          (p) =>
            p.id === initialPresetId &&
            (!targetDistanceId || !p.distanceId || p.distanceId === targetDistanceId),
        )
      : undefined;
    const distMatch = presetList.find((p) => p.distanceId === targetDistanceId);
    const fallbackMatch = !targetDistanceId ? presetList[0] : undefined;
    const match = boundMatch || initialMatch || distMatch || fallbackMatch;

    if (match) {
      setSelectedPresetId(match.id);
      return;
    }
    resetWorkspaceToEmpty();
  }, [presetList, selectedPresetId, initialPresetId, targetRace, targetDistanceId, store.bindings]);

  const activePreset = store.presets[selectedPresetId];
  const activeDraft = activePreset
    ? store.drafts[`${activePreset.id}::${activePreset.latestDraftId}`]
    : undefined;

  // Hydrate editor working copy when switching presets
  useEffect(() => {
    if (!activePreset || !activeDraft) return;
    if (justCreatedPresetIdRef.current === activePreset.id) {
      justCreatedPresetIdRef.current = null;
      setSelectedVersionId(activePreset.latestVersionId || '');
      return;
    }
    setDraftTitle(activeDraft.title);
    setDraftRegion(activeDraft.region);
    setSourceFileName(activeDraft.sourceFileName || '');
    setSelectedTracks(activeDraft.selectedTrackIndices || [0]);
    const hydratedGeom = structuredClone(activeDraft.canonicalGeometry);
    if (!hydratedGeom.isCanvasCleared && hydratedGeom.segments.some((s) => s.sourceKind === 'drawn')) {
      hydratedGeom.segments = densifyAndElevateDrawnSegments(hydratedGeom.segments);
    }
    setGeometry(hydratedGeom);
    setMarkers(syncCourseEndpoints(hydratedGeom, structuredClone(activeDraft.markers)));
    setExpectedRevision(activeDraft.revision);
    setUndoStack([]);
    setRedoStack([]);
    setDirty(false);
    setSelectedMarkerId(activeDraft.markers[0]?.id || '');
    setSelectedVersionId(activePreset.latestVersionId || '');
    setRawGpxText('');
    setStatusNotice('');
    setErrorNotice('');
  }, [activePreset?.id, activeDraft?.id]);

  const processedRoute = useMemo(() => {
    try {
      return processCanonicalGeometry(geometry);
    } catch {
      return processCanonicalGeometry(createEmptyRouteGeometry());
    }
  }, [geometry]);

  const isCanvasEmpty = Boolean(
    processedRoute.canonicalGeometry.isCanvasCleared && processedRoute.points.length === 0,
  );
  const hasRoutePath =
    !processedRoute.canonicalGeometry.isCanvasCleared && processedRoute.points.length >= 2;

  const analyticsBundle = useMemo(
    () => buildCourseAnalytics(processedRoute, markers, { targetFlatPaceMinPerKm: 6.0, race: targetRace }),
    [processedRoute, markers, targetRace],
  );

  useEffect(() => {
    setSelection((curr) =>
      locateAtChainage(processedRoute, curr ? Math.min(curr.chainageM, processedRoute.distanceM) : 0, 1),
    );
  }, [processedRoute]);

  const presetVersions = useMemo(
    () =>
      Object.values(store.versions)
        .filter((v) => v.presetId === selectedPresetId)
        .sort((a, b) => b.versionNumber - a.versionNumber),
    [store.versions, selectedPresetId],
  );

  const selectedVersion =
    store.versions[selectedVersionId] || presetVersions[0] || undefined;

  const currentBinding = targetRace ? store.bindings[`${targetRace.id}_${targetDistanceId}`] : undefined;
  const currentPublication = currentBinding?.currentPublicationId
    ? store.publications[currentBinding.currentPublicationId]
    : undefined;
  const checkpointBackfillAttempts = useRef(new Set<string>());
  const canSyncRaceCheckpoints = can('race.categories');
  useEffect(() => {
    if (demoMode || racesOverride || !canPublishRoute || !canAssignRoute || !canSyncRaceCheckpoints || !targetRace || !currentPublication || currentPublication.status !== 'published') return;
    if (targetRace.gunStartTime || targetRace.completedAt || Object.keys(targetRace.waveStartTimes || {}).length) return;
    if (cloudSyncByPubId[currentPublication.id]?.state === 'pending' || checkpointBackfillAttempts.current.has(currentPublication.id)) return;
    const needsSync = currentPublication.markers.some((marker) => marker.kind === 'timing' && (!marker.timingCheckpointId || !targetRace.checkpoints.some((cp) => cp.id === marker.timingCheckpointId)));
    if (!needsSync) return;
    checkpointBackfillAttempts.current.add(currentPublication.id);
    void retryPublicationCloudSync(currentPublication.id);
  }, [demoMode, racesOverride, canPublishRoute, canAssignRoute, canSyncRaceCheckpoints, targetRace, currentPublication, cloudSyncByPubId]);
  const priorPublications = useMemo(
    () =>
      targetRace
        ? Object.values(store.publications)
            .filter(
              (p) =>
                p.raceId === targetRace.id &&
                p.distanceId === targetDistanceId &&
                p.id !== currentPublication?.id,
            )
            .sort((a, b) => b.publishedAt.localeCompare(a.publishedAt))
        : [],
    [store.publications, targetRace, targetDistanceId, currentPublication?.id],
  );

  const readiness = useMemo(() => {
    const checkGeom = selectedVersion?.canonicalGeometry || geometry;
    const checkMarkers = (selectedVersion?.markers || markers).map((m) => ({
      ...m,
      timingCheckpointId: checkpointLinks[m.id] || m.timingCheckpointId,
    }));
    let reconciled;
    try {
      reconciled = targetRace && targetDistanceId ? reconcileRouteCheckpoints(targetRace, targetDistanceId, checkMarkers) : undefined;
    } catch (error) {
      const result = validatePublicationReadiness({ title: selectedVersion?.title || draftTitle, geometry: checkGeom, markers: checkMarkers, race: targetRace, distanceId: targetDistanceId });
      return { ...result, ready: false, issues: [...result.issues, { code: 'checkpoint_sync', severity: 'error' as const, message: error instanceof Error ? error.message : 'Unable to synchronize checkpoints.' }] };
    }
    const result = validatePublicationReadiness({
      title: selectedVersion?.title || draftTitle,
      geometry: checkGeom,
      markers: reconciled?.markers || checkMarkers,
      race: targetRace && reconciled ? { ...targetRace, checkpoints: reconciled.checkpoints } : targetRace,
      distanceId: targetDistanceId,
    });
    if (targetRace && reconciled && !canSyncRaceCheckpoints && !sameCheckpointConfiguration(targetRace.checkpoints, reconciled.checkpoints)) {
      return { ...result, ready: false, issues: [...result.issues, { code: 'checkpoint_permission', severity: 'error' as const, message: 'Race category permission is required to sync timing checkpoints.' }] };
    }
    return result;
  }, [selectedVersion, geometry, markers, checkpointLinks, draftTitle, targetRace, targetDistanceId, canSyncRaceCheckpoints]);

  const pushHistory = (nextGeom: CanonicalRouteGeometry, nextMarkers: RouteMarker[]) => {
    setUndoStack((prev) => [...prev.slice(-24), { geometry: structuredClone(geometry), markers: structuredClone(markers) }]);
    setRedoStack([]);
    setGeometry(nextGeom);
    setMarkers(syncCourseEndpoints(nextGeom, nextMarkers));
    setDirty(true);
  };

  const routeBufferKey = `${targetRace?.id || 'unassigned'}_${targetDistanceId || 'default'}_${selectedPresetId || 'new'}`;
  const routeBufferData = useMemo(
    () => ({
      draftTitle,
      draftRegion,
      editSummary,
      geometry,
      markers,
      checkpointLinks,
    }),
    [draftTitle, draftRegion, editSummary, geometry, markers, checkpointLinks],
  );
  const routeBufferDraft = useFormDraft<typeof routeBufferData>({
    uid: profile.uid,
    scope: 'route-studio',
    entityKey: routeBufferKey,
    data: routeBufferData,
    isDirty: canEditRoute && dirty,
    label: draftTitle.trim() || targetRace?.name || 'Course draft',
    baseServerUpdatedAt: activeDraft?.updatedAt ?? null,
    enabled: canEditRoute,
    onRestore: (restored) => {
      setDraftTitle(restored.draftTitle ?? '');
      setDraftRegion(restored.draftRegion ?? '');
      setEditSummary(restored.editSummary ?? '');
      if (restored.geometry) setGeometry(restored.geometry);
      if (Array.isArray(restored.markers)) setMarkers(syncCourseEndpoints(restored.geometry || geometry, restored.markers));
      if (restored.checkpointLinks) setCheckpointLinks(restored.checkpointLinks);
      setDirty(true);
    },
  });

  const handleUndo = () => {
    if (undoStack.length === 0) return;
    const last = undoStack[undoStack.length - 1];
    setRedoStack((prev) => [...prev, { geometry: structuredClone(geometry), markers: structuredClone(markers) }]);
    setUndoStack((prev) => prev.slice(0, -1));
    setGeometry(last.geometry);
    setMarkers(last.markers);
    setDirty(true);
  };

  const handleRedo = () => {
    if (redoStack.length === 0) return;
    const next = redoStack[redoStack.length - 1];
    setUndoStack((prev) => [...prev, { geometry: structuredClone(geometry), markers: structuredClone(markers) }]);
    setRedoStack((prev) => prev.slice(0, -1));
    setGeometry(next.geometry);
    setMarkers(next.markers);
    setDirty(true);
  };

  const handleImportGpxText = (text: string, fileLabel: string, trackSelection?: number[]) => {
    setErrorNotice('');
    setStatusNotice('');
    try {
      const parsed = parseGpxRoute(text, trackSelection ? { selectedTrackIndices: trackSelection } : undefined);
      setRawGpxText(text);
      setSourceFileName(fileLabel);
      setSelectedTracks(parsed.validationReport.selectedTrackIndices);
      const stamp = Date.now().toString(36);
      const hasCustomExisting = markers.some((m) => m.kind !== 'start' && m.kind !== 'finish');
      let reanchored: RouteMarker[];
      if (parsed.waypoints.length > 0) {
        const importedMarkers = buildRouteMarkersFromGpxWaypoints(parsed, {
          defaultVisibility: 'public',
          idPrefix: `m_imp_${stamp}`,
        });
        if (!hasCustomExisting) {
          reanchored = importedMarkers;
        } else {
          const anchoredExisting = reanchorMarkersForRoute(parsed, markers);
          const merged = [...anchoredExisting];
          for (const imp of importedMarkers) {
            if (imp.kind === 'start' && merged.some((m) => m.kind === 'start')) continue;
            if (imp.kind === 'finish' && merged.some((m) => m.kind === 'finish')) continue;
            const duplicate = merged.some(
              (m) =>
                m.name.trim().toLowerCase() === imp.name.trim().toLowerCase() &&
                geodesicDistanceM(
                  { latitude: m.latitude, longitude: m.longitude },
                  { latitude: imp.latitude, longitude: imp.longitude },
                ) <= 25,
            );
            if (!duplicate) merged.push(imp);
          }
          reanchored = merged.sort((a, b) => a.chainageM - b.chainageM || (a.passNumber || 1) - (b.passNumber || 1));
        }
      } else {
        reanchored =
          markers.length > 0
            ? reanchorMarkersForRoute(parsed, markers)
            : [
                {
                  id: `m_start_${stamp}`,
                  kind: 'start' as const,
                  name: 'Start',
                  description: 'Imported start point',
                  latitude: parsed.points[0].latitude,
                  longitude: parsed.points[0].longitude,
                  chainageM: 0,
                  segmentIndex: 0,
                  pointIndex: 0,
                  passNumber: 1,
                  offsetMeters: 0,
                  needsReview: false,
                  offCourseBlocked: false,
                  offCourseConfirmed: false,
                  services: [],
                  photos: [],
                  visibility: 'public' as const,
                },
                {
                  id: `m_finish_${stamp}`,
                  kind: 'finish' as const,
                  name: 'Finish',
                  description: 'Imported finish point',
                  latitude: parsed.points[parsed.points.length - 1].latitude,
                  longitude: parsed.points[parsed.points.length - 1].longitude,
                  chainageM: parsed.distanceM,
                  segmentIndex: parsed.canonicalSegments.length - 1,
                  pointIndex: parsed.canonicalSegments[parsed.canonicalSegments.length - 1].length - 1,
                  passNumber: 1,
                  offsetMeters: 0,
                  needsReview: false,
                  offCourseBlocked: false,
                  offCourseConfirmed: false,
                  services: [],
                  photos: [],
                  visibility: 'public' as const,
                },
              ];
      }
      if (parsed.metadata?.title && (!draftTitle.trim() || /^(untitled|new\s+course|new\s+route)/i.test(draftTitle.trim()))) {
        setDraftTitle(parsed.metadata.title);
      }
      if (parsed.metadata?.region && !draftRegion.trim()) {
        setDraftRegion(parsed.metadata.region);
      }
      if (parsed.metadata?.description && !editSummary.trim()) {
        setEditSummary(parsed.metadata.description);
      }
      pushHistory(parsed.canonicalGeometry, reanchored);
      setImportFitNonce((n) => n + 1);
      setStatusNotice(
        `Imported ${fileLabel}: ${parsed.distanceKm.toFixed(2)} km across ${parsed.canonicalSegments.length} segment(s), ${parsed.points.length} points, ${reanchored.length} checkpoint(s).`,
      );
    } catch (err) {
      setErrorNotice(err instanceof Error ? err.message : 'GPX import failed.');
    }
  };

  const handleGpxFileChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (file.size > 50 * 1024 * 1024) {
      setErrorNotice('The GPX route file exceeds the 50 MB limit.');
      return;
    }
    const text = await file.text();
    handleImportGpxText(text, file.name);
  };

  const handleLoadFixture = async (path: string, fileLabel: string) => {
    setErrorNotice('');
    try {
      const text = await fetchGpxText(path);
      handleImportGpxText(text, fileLabel);
    } catch (err) {
      setErrorNotice(err instanceof Error ? err.message : 'Could not load GPX fixture.');
    }
  };

  const handleReverseCourse = () => {
    if (!hasRoutePath) {
      setErrorNotice('Draw, paint, record GPS, or import a GPX route before reversing.');
      return;
    }
    const reversed = reverseCanonicalGeometry(geometry);
    const reprocessed = processCanonicalGeometry(reversed);
    const reanchored = reanchorMarkersForRoute(reprocessed, markers);
    pushHistory(reversed, reanchored);
    setStatusNotice('Course direction reversed and marker chainages recomputed.');
  };

  const clearGpsWatch = () => {
    if (gpsCleanupWatchRef.current) {
      gpsCleanupWatchRef.current();
      gpsCleanupWatchRef.current = null;
    }
  };

  const handleSetGpsLocation = (lat: number, lon: number, accuracyM = 0, isManual = true) => {
    const manualFix: GpsBreadcrumbFix = {
      latitude: Number(lat.toFixed(6)),
      longitude: Number(lon.toFixed(6)),
      accuracyM,
      timestamp: Date.now(),
    };
    gpsFixReceivedRef.current = true;
    setGpsError('');
    setGpsState((prev) =>
      processGpsBreadcrumbFix(
        prev,
        manualFix,
        activeSurfaceTypeRef.current,
        activeTerrainScenarioRef.current,
      ),
    );
    setFlyToTrigger({
      lat: manualFix.latitude,
      lon: manualFix.longitude,
      zoom: 16,
      nonce: Date.now(),
    });
    if (isManual) {
      setStatusNotice(
        `Manual map anchor set to ${manualFix.latitude.toFixed(5)}, ${manualFix.longitude.toFixed(5)} (Manual pin).`,
      );
    } else {
      setStatusNotice(
        `GPS pinpoint set to ${manualFix.latitude.toFixed(5)}, ${manualFix.longitude.toFixed(5)} (±${accuracyM}m).`,
      );
    }
  };

  const handlePinpointMapCenter = () => {
    const center = currentMapCenterRef.current || { lat: 16.4121, lon: 120.595 };
    handleSetGpsLocation(center.lat, center.lon, 0, true);
  };

  const startGpsWatch = (highAccuracy: boolean) => {
    clearGpsWatch();
    initialGpsCenteredRef.current = false;
    gpsFixReceivedRef.current = false;

    void requestDeviceLocationPermission().then((permState) => {
      if (permState === 'prompt') {
        setStatusNotice('Awaiting location approval: please click "Allow" when prompted.');
      } else if (permState === 'denied') {
        setGpsError(
          'Location permission is blocked. Enable location access in your browser or device settings for RacePulsePH.',
        );
        setGpsState((prev) => ({ ...prev, status: 'paused' }));
      }
    });

    const recordFixAndCenter = (fix: {
      latitude: number;
      longitude: number;
      altitude?: number;
      accuracyM: number;
      timestamp: number;
      headingDeg?: number;
    }) => {
      gpsFixReceivedRef.current = true;
      setGpsError('');
      setGpsState((prev) =>
        processGpsBreadcrumbFix(
          prev,
          fix,
          activeSurfaceTypeRef.current,
          activeTerrainScenarioRef.current,
        ),
      );
      if (!initialGpsCenteredRef.current) {
        initialGpsCenteredRef.current = true;
        setFlyToTrigger({
          lat: fix.latitude,
          lon: fix.longitude,
          zoom: 16,
          nonce: Date.now(),
        });
        if (fix.accuracyM <= gpsState.maxAccuracyM) {
          setStatusNotice(`Live GNSS locked (±${Math.round(fix.accuracyM)}m). Recording trail breadcrumbs.`);
        } else if (fix.accuracyM > 100) {
          setStatusNotice(
            `Coarse location locked (±${Math.round(fix.accuracyM)}m, likely Wi-Fi/IP). For sub-3m GNSS precision, run outdoors or on mobile.`,
          );
        } else {
          setStatusNotice(
            `Initial location locked (±${Math.round(fix.accuracyM)}m). Acquiring high-accuracy GNSS satellites...`,
          );
        }
      }
    };

    gpsCleanupWatchRef.current = watchDeviceLocation({
      enableHighAccuracy: highAccuracy,
      onFix: (raw) => {
        recordFixAndCenter({
          latitude: raw.latitude,
          longitude: raw.longitude,
          altitude: raw.altitudeM,
          accuracyM: raw.accuracyM,
          timestamp: raw.timestamp,
          headingDeg: raw.headingDeg,
        });
      },
      onError: (err) => {
        if (err.code === 1) {
          clearGpsWatch();
          setGpsError(err.message || 'Location permission denied. Please allow location access.');
          setGpsState((prev) => ({ ...prev, status: 'paused' }));
          return;
        }
        if (gpsFixReceivedRef.current) {
          setGpsError('GNSS signal momentarily weak; waiting for next satellite fix...');
          return;
        }
        clearGpsWatch();
        setGpsError(
          err.message ||
            'Device GPS fix unavailable. Click "Pinpoint Map Center" or click on the map to set your location.',
        );
        setGpsState((prev) => ({ ...prev, status: 'paused' }));
      },
      onStatusNotice: (msg) => {
        setStatusNotice(msg);
      },
    });
  };

  const handleStartGpsTracking = () => {
    setGpsError('');
    setErrorNotice('');
    if (!isGeolocationAvailable()) {
      setGpsError('Geolocation is unavailable on this device. Use Simulate GPS walk to test field capture.');
      return;
    }
    if (typeof window !== 'undefined' && window.isSecureContext === false) {
      const isLocalhost = window.location?.hostname === 'localhost' || window.location?.hostname === '127.0.0.1';
      const isNative = window.location?.protocol === 'capacitor:' || window.location?.protocol === 'file:';
      if (!isLocalhost && !isNative) {
        setGpsError('Live GPS requires HTTPS, localhost, or the RacePulsePH Android app. Use Simulate GPS walk on local HTTP.');
        return;
      }
    }
    gpsFixReceivedRef.current = false;
    initialGpsCenteredRef.current = false;
    setTrailOption('gps');
    setGpsState((prev) => ({ ...prev, status: 'tracking' }));
    setStatusNotice(`Live GNSS tracking started (accuracy gate <= ${gpsState.maxAccuracyM} m). Locating your spot...`);
    startGpsWatch(true);
  };

  const handleStopGpsTracking = () => {
    clearGpsWatch();
    setGpsState((prev) => ({ ...prev, status: 'paused' }));
    setStatusNotice('GPS field recording paused. Review captured fixes or commit to the route.');
  };

  const handleCenterOnGps = () => {
    if (latestGpsFix) {
      setFlyToTrigger({
        lat: latestGpsFix.latitude,
        lon: latestGpsFix.longitude,
        zoom: 16,
        nonce: Date.now(),
      });
      setStatusNotice(
        `Centered on GPS fix (${latestGpsFix.latitude.toFixed(5)}, ${latestGpsFix.longitude.toFixed(5)} · ±${Math.round(latestGpsFix.accuracyM)}m).`,
      );
    } else {
      if (gpsState.status !== 'tracking') {
        handleStartGpsTracking();
        setStatusNotice('Acquiring live GNSS satellite lock... Please allow location access if prompted.');
      } else {
        setStatusNotice('Acquiring live GNSS fix... Ensure clear line of sight to the sky or enable device location.');
      }
    }
  };

  const handleSimulateGpsWalk = () => {
    setGpsError('');
    setErrorNotice('');
    setTrailOption('gps');
    const anchorPt =
      selection && processedRoute.points.length > 0
        ? selection
        : processedRoute.points[0]
          ? {
              latitude: processedRoute.points[0].latitude,
              longitude: processedRoute.points[0].longitude,
              elevation: processedRoute.points[0].elevation ?? 0,
            }
          : currentMapCenterRef.current
            ? {
                latitude: currentMapCenterRef.current.lat,
                longitude: currentMapCenterRef.current.lon,
                elevation: 1450,
              }
            : {
                latitude: 16.4121,
                longitude: 120.595,
                elevation: 1450,
              };
    const fixes = generateSimulatedGpsWalk(
      anchorPt.latitude,
      anchorPt.longitude,
      anchorPt.elevation ?? 0,
      12,
    );
    let nextState = {
      ...createGpsTrailState({ maxAccuracyM: gpsState.maxAccuracyM }),
      status: 'paused' as GpsTrailState['status'],
    };
    for (const fix of fixes) {
      nextState = processGpsBreadcrumbFix(nextState, fix, activeSurfaceType, activeTerrainScenario);
    }
    setGpsState(nextState);
    if (fixes.length > 0) {
      setFlyToTrigger({
        lat: fixes[0].latitude,
        lon: fixes[0].longitude,
        zoom: 16,
        nonce: Date.now(),
      });
    }
    setStatusNotice(
      `Simulated GPS survey captured ${nextState.acceptedPoints.length} accurate fixes (${nextState.rejectedCount} noisy outlier rejected).`,
    );
  };

  const handleCommitGpsTrack = (replaceExisting = false) => {
    setErrorNotice('');
    try {
      const nextGeom = commitGpsTrackToGeometry(geometry, gpsState, replaceExisting);
      const reprocessed = processCanonicalGeometry(nextGeom);
      pushHistory(nextGeom, reanchorMarkersForRoute(reprocessed, markers));
      setStatusNotice(
        `${replaceExisting ? 'Replaced route with' : 'Appended'} ${gpsState.acceptedPoints.length}-point GPS survey track.`,
      );
    } catch (err) {
      setErrorNotice(err instanceof Error ? err.message : 'Could not commit GPS track.');
    }
  };

  const handleDropMarkerAtGps = () => {
    const latest = gpsState.acceptedPoints[gpsState.acceptedPoints.length - 1];
    if (!latest) {
      setErrorNotice('Capture at least 1 accepted GPS fix before dropping a marker at your position.');
      return;
    }
    handleAddMarkerAtSelection(latest.lat, latest.lon, 'aid');
  };

  const handlePaintStrokeCommit = (rawPoints: Array<{ lat: number; lon: number }>) => {
    setErrorNotice('');
    const nextGeom = appendPaintedStrokeToGeometry(geometry, rawPoints, {
      spacingM: paintSpacingM,
      surfaceType: activeSurfaceType,
      terrainScenario: activeTerrainScenario,
      replaceStarter: isDefaultStarterGeometry(geometry),
    });
    const reprocessed = processCanonicalGeometry(nextGeom);
    pushHistory(nextGeom, reanchorMarkersForRoute(reprocessed, markers));
    setStatusNotice(
      `Painted ${SURFACE_LABELS[activeSurfaceType]} section (${TERRAIN_SCENARIO_LABELS[activeTerrainScenario]}).`,
    );
  };

  const handleEraseAtCoordinate = (lat: number, lon: number) => {
    setErrorNotice('');
    try {
      const distToCursorM = selection
        ? geodesicDistanceM({ latitude: lat, longitude: lon }, selection)
        : Infinity;
      if (geometry.isCanvasCleared) {
        if (!geometry.isStartPointRemoved && distToCursorM <= Math.max(eraseRadiusM, 75)) {
          pushHistory(removeStartPointFromGeometry(geometry), markers);
          setStatusNotice(
            'Starting point removed. Select Start Point (S) or click the map to place a new starting point.',
          );
        }
        return;
      }
      const nextGeom = erasePointsInRadius(geometry, lat, lon, eraseRadiusM);
      const cursorErased =
        !geometry.isStartPointRemoved && distToCursorM <= Math.max(eraseRadiusM, 35);
      const finalGeom = cursorErased ? removeStartPointFromGeometry(nextGeom) : nextGeom;
      const reprocessed = processCanonicalGeometry(finalGeom);
      pushHistory(finalGeom, reanchorMarkersForRoute(reprocessed, markers));
      setStatusNotice(
        finalGeom.isCanvasCleared
          ? 'Course canvas cleared (0.00 km). Place a starting point, Paint Trail, Draw Points, or Import GPX to continue.'
          : cursorErased
            ? `Erased trail vertices and removed starting point dot within ${eraseRadiusM} m.`
            : `Erased trail vertices within ${eraseRadiusM} m.`,
      );
    } catch (err) {
      setErrorNotice(err instanceof Error ? err.message : 'Could not erase vertices.');
    }
  };

  const handleClearCanvas = () => {
    setErrorNotice('');
    setRouteLineMenu(null);
    setMarkerContextMenu(null);
    setMovingMarkerId(null);
    const cleared = clearRouteCanvas(geometry);
    pushHistory(cleared, []);
    setSelectedMarkerId('');
    setStatusNotice(
      'Course canvas cleared. Use Start Point (S), Paint Trail (B), Draw Points (P), GPS Survey, or Import GPX.',
    );
  };

  const syncStartMarkers = (nextRoute: ReturnType<typeof processCanonicalGeometry>, lat: number, lon: number) => {
    const fixedLat = Number(lat.toFixed(6));
    const fixedLon = Number(lon.toFixed(6));
    const updated = markers.map((m) =>
      m.kind === 'start' ? { ...m, latitude: fixedLat, longitude: fixedLon } : m,
    );
    return reanchorMarkersForRoute(nextRoute, updated);
  };

  const handleRemoveStartPoint = () => {
    setErrorNotice('');
    if (geometry.isStartPointRemoved) return;
    const nextGeom = removeStartPointFromGeometry(geometry);
    pushHistory(nextGeom, markers);
    setStatusNotice(
      geometry.isCanvasCleared
        ? 'Starting point removed. Select Start Point (S) or click the map to place a new starting point.'
        : 'Starting point dot removed. Select Start Point (S) or click along the course to show it again.',
    );
  };

  const handlePlaceStartPoint = async (lat: number, lon: number): Promise<boolean> => {
    setErrorNotice('');
    const result = relocateStartPointInGeometry(geometry, lat, lon, processedRoute);
    if (result.mode === 'needs-reset-confirm') {
      const ok = await confirm({
        title: 'Move starting point to new location?',
        message: `This point is ${result.distanceFromCourseKm} km from the current course. Clear the current path and place a new starting point here? You can Undo anytime.`,
        confirmLabel: 'Clear & place start here',
        destructive: true,
      });
      if (!ok) return false;
      const reprocessed = processCanonicalGeometry(result.fallbackAnchor);
      const nextMarkers = syncStartMarkers(reprocessed, lat, lon);
      pushHistory(result.fallbackAnchor, nextMarkers);
      setSelection(locateAtChainage(reprocessed, 0, 1));
      setStatusNotice(`Moved starting point to ${lat.toFixed(5)}, ${lon.toFixed(5)}.`);
      return true;
    }

    const reprocessed = processCanonicalGeometry(result.geometry);
    const nextMarkers = syncStartMarkers(reprocessed, lat, lon);
    pushHistory(result.geometry, nextMarkers);
    setSelection(locateAtChainage(reprocessed, 0, 1));
    setStatusNotice(
      result.mode === 'rotated-loop'
        ? 'Moved loop starting point along the course.'
        : `Placed starting point at ${lat.toFixed(5)}, ${lon.toFixed(5)}.`,
    );
    return true;
  };

  const handleSelectChainageWithCursor = (chainageM: number, passNum?: number) => {
    if (geometry.isStartPointRemoved && !geometry.isCanvasCleared) {
      setGeometry((curr) => {
        if (!curr.isStartPointRemoved) return curr;
        const { isStartPointRemoved: _removed, ...rest } = curr;
        return rest;
      });
    }
    setSelection(locateAtChainage(processedRoute, chainageM, passNum));
  };

  const handleApplyTerrainRange = () => {
    setErrorNotice('');
    if (!hasRoutePath) {
      setErrorNotice('Draw, paint, record GPS, or import a route before tagging terrain.');
      return;
    }
    const fromKm = Number(rangeFromKm);
    const toKm = Number(rangeToKm);
    if (!Number.isFinite(fromKm) || !Number.isFinite(toKm) || fromKm < 0 || toKm <= fromKm) {
      setErrorNotice('Enter a valid start and end distance range in km (for example 0.5 to 3.0).');
      return;
    }
    const nextGeom = applyTerrainScenarioToRange(
      geometry,
      fromKm,
      toKm,
      activeSurfaceType,
      activeTerrainScenario,
    );
    const reprocessed = processCanonicalGeometry(nextGeom);
    pushHistory(nextGeom, reanchorMarkersForRoute(reprocessed, markers));
    setStatusNotice(
      `Tagged ${fromKm.toFixed(1)}-${toKm.toFixed(1)} km as ${SURFACE_LABELS[activeSurfaceType]} (${TERRAIN_SCENARIO_LABELS[activeTerrainScenario]}).`,
    );
  };

  const handleSampleElevation = async () => {
    setErrorNotice('');
    if (!hasRoutePath) {
      setErrorNotice('Draw, paint, record GPS, or import a route before sampling terrain elevation.');
      return;
    }
    const res = await sampleTerrainElevationForGeometry(geometry);
    const reprocessed = processCanonicalGeometry(res.geometry);
    pushHistory(res.geometry, reanchorMarkersForRoute(reprocessed, markers));
    setStatusNotice(
      res.filledCount > 0
        ? `Sampled topographic elevation for ${res.filledCount} drawn points.`
        : 'All vertices already have elevation values.',
    );
  };

  const handleSmoothTrail = () => {
    if (!hasRoutePath) {
      setErrorNotice('Draw, paint, record GPS, or import a route before smoothing.');
      return;
    }
    const nextGeom = smoothEntireGeometry(geometry, paintSpacingM);
    const reprocessed = processCanonicalGeometry(nextGeom);
    pushHistory(nextGeom, reanchorMarkersForRoute(reprocessed, markers));
    setStatusNotice(`Smoothed trail corners with ${paintSpacingM} m resampling.`);
  };

  const handleMirrorOutAndBack = () => {
    if (!hasRoutePath) {
      setErrorNotice('Draw, paint, record GPS, or import a route before mirroring out-and-back.');
      return;
    }
    const nextGeom = mirrorOutAndBackRoute(geometry);
    const reprocessed = processCanonicalGeometry(nextGeom);
    pushHistory(nextGeom, reanchorMarkersForRoute(reprocessed, markers));
    setStatusNotice('Mirrored outgoing route as an out-and-back return leg.');
  };

  const handleCloseLoop = () => {
    if (!hasRoutePath) {
      setErrorNotice('Draw, paint, record GPS, or import a route before closing a loop.');
      return;
    }
    const start = geometry.segments[0]?.points[0];
    if (start) void handleDrawRoadPoint(start.lat, start.lon, true);
  };

  const handleDrawRoadPoint = async (lat: number, lon: number, closeLoop = false, roadLines = roadLinesRef.current, snapToleranceM = 25) => {
    if (!canEditRoute || roadBusyRef.current) return;
    const clicked = { lat, lon };
    const mappedDestination = nearestMappedRoad(clicked, roadLines, snapToleranceM);
    const destination = closeLoop ? clicked : mappedDestination || clicked;
    const base = geometry;
    const anchor = base.segments.at(-1)?.points.at(-1);
    if (!anchor) {
      pushHistory(appendCourseLeg(base, [destination]), markers);
      setStatusNotice('Start placed. Click the next point to follow the road.');
      return;
    }
    if (distanceBetween(anchor, destination) < 1) return;
    roadBusyRef.current = true;
    setRoadBusy(true);
    setErrorNotice('');
    try {
      const result = await resolveRoadLeg(anchor, clicked, roadLines, closeLoop, snapToleranceM);
      if (editContextRef.current.geometry !== base || (!closeLoop && editContextRef.current.drawMode !== 'draw')) return;
      let leg: CourseCoordinate[] | undefined = 'points' in result ? result.points : undefined;
      if (result.kind === 'divergence') {
        const ok = await confirm({ title: 'Diverge from the road?', message: 'The selected point is more than 40 m from the pedestrian routing network. Add a direct off-road section instead?', confirmLabel: 'Add off-road section' });
        if (!ok) return;
        leg = [anchor, destination];
      }
      if (!leg) {
        setErrorNotice('Road routing is unavailable for this section. Your route is unchanged. Retry, zoom in on the road, or use Paint Trail for manual drawing.');
        return;
      }
      if (editContextRef.current.geometry !== base || (!closeLoop && editContextRef.current.drawMode !== 'draw')) return;
      const start = base.segments[0]?.points[0];
      if (start && distanceBetween(start, clicked) < 1 && distanceBetween(leg[leg.length - 1], start) > 0.5) leg.push(start);
      const next = appendCourseLeg(base, leg);
      pushHistory(next, reanchorMarkersForRoute(processCanonicalGeometry(next), editContextRef.current.markers));
      setStatusNotice(closeLoop ? 'Course closed at the starting line.' : result.kind === 'mapped' ? 'Mapped road section added. Click another point to continue.' : result.kind === 'divergence' ? 'Off-road section added.' : 'Road section added. Click another point to continue.');
    } finally {
      roadBusyRef.current = false;
      setRoadBusy(false);
    }
  };

  const handleRepeatLoop = () => {
    const first = geometry.segments[0]?.points[0];
    const last = geometry.segments.at(-1)?.points.at(-1);
    if (!first || !last || distanceBetween(first, last) > 5 || !hasRoutePath) return;
    const next = repeatFirstCourseLap(geometry);
    pushHistory(next, reanchorMarkersForRoute(processCanonicalGeometry(next), markers));
    setStatusNotice('Added another lap of the closed course. Finish moved to the last pass.');
  };

  const handleGenerateSplitMarkers = () => {
    if (!hasRoutePath) {
      setErrorNotice('Draw, paint, record GPS, or import a route before generating 1 km markers.');
      return;
    }
    const nextMarkers = generateSplitKmMarkers(processedRoute, 1, markers);
    pushHistory(geometry, nextMarkers);
    setStatusNotice(`Generated 1 km distance and water split markers (${nextMarkers.length} total markers).`);
  };

  const handleAppendManualPoint = () => {
    setErrorNotice('');
    const lat = Number(coordLat);
    const lon = Number(coordLon);
    const ele = coordEle.trim() ? Number(coordEle) : undefined;
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
      setErrorNotice('Enter valid WGS84 latitude (-90..90) and longitude (-180..180).');
      return;
    }
    if (ele !== undefined && (!Number.isFinite(ele) || ele < -450 || ele > 9000)) {
      setErrorNotice('Elevation must be between -450 m and 9000 m.');
      return;
    }

    const pointEle = ele !== undefined ? ele : estimatePhilippineTopographicElevationM(lat, lon);
    const nextGeom = structuredClone(geometry);
    if (nextGeom.isCanvasCleared) {
      if (nextGeom.isStartPointRemoved) {
        const res = relocateStartPointInGeometry(nextGeom, lat, lon, processedRoute);
        if (res.mode !== 'needs-reset-confirm') {
          const reprocessed = processCanonicalGeometry(res.geometry);
          pushHistory(res.geometry, syncStartMarkers(reprocessed, lat, lon));
          setSelection(locateAtChainage(reprocessed, 0, 1));
          setStatusNotice(`Placed starting point at ${lat.toFixed(5)}, ${lon.toFixed(5)}. Append another coordinate to extend the course.`);
        }
        return;
      }
      const placedStart = nextGeom.segments[0]?.points[0] || { lat, lon };
      const startEle =
        placedStart.ele ??
        placedStart.rawEle ??
        estimatePhilippineTopographicElevationM(placedStart.lat, placedStart.lon);
      const freshGeom: CanonicalRouteGeometry = {
        version: 1,
        sourceKind: 'drawn',
        segments: densifyAndElevateDrawnSegments([
          {
            id: 'drawn_1',
            name: 'Drawn course section',
            sourceKind: 'drawn',
            points: [
              { lat: placedStart.lat, lon: placedStart.lon, ele: startEle, rawEle: startEle },
              { lat, lon, ele: pointEle, rawEle: pointEle },
            ],
          },
        ]),
      };
      const reprocessed = processCanonicalGeometry(freshGeom);
      pushHistory(freshGeom, reanchorMarkersForRoute(reprocessed, markers));
      setStatusNotice('Created drawn segment from starting point.');
      return;
    }

    const lastSeg = nextGeom.segments[nextGeom.segments.length - 1];
    if (lastSeg && lastSeg.sourceKind === 'drawn') {
      lastSeg.points.push({ lat, lon, ele: pointEle, rawEle: pointEle });
    } else {
      const anchor = lastSeg?.points[lastSeg.points.length - 1] || { lat, lon };
      const anchorEle =
        anchor.ele ?? anchor.rawEle ?? estimatePhilippineTopographicElevationM(anchor.lat, anchor.lon);
      nextGeom.segments.push({
        id: `drawn_${nextGeom.segments.length + 1}`,
        name: 'Drawn extension',
        sourceKind: 'drawn',
        points: [
          { lat: anchor.lat, lon: anchor.lon, ele: anchorEle, rawEle: anchorEle },
          { lat, lon, ele: pointEle, rawEle: pointEle },
        ],
      });
    }
    delete nextGeom.isStartPointRemoved;
    nextGeom.segments = densifyAndElevateDrawnSegments(nextGeom.segments);
    nextGeom.sourceKind = nextGeom.segments.some((s) => s.sourceKind === 'gpx') ? 'mixed' : 'drawn';
    const reprocessed = processCanonicalGeometry(nextGeom);
    pushHistory(nextGeom, reanchorMarkersForRoute(reprocessed, markers));
    setStatusNotice('Appended manually drawn point to course.');
  };

  const createDraftFromCurrentCanvas = (
    nextGeometry = geometry,
    nextMarkers = markers,
  ) => {
    if (!targetRace) {
      throw new Error('Create an existing race in Race Setup first.');
    }
    const distLabel = selectedDistanceObj?.label || targetDistanceId || 'Course';
    const resolvedTitle = draftTitle.trim() || `${targetRace.name} (${distLabel})`;
    const resolvedRegion = draftRegion.trim() || 'Philippines';
    const created = createPresetDraftCommand({
      actorUid: profile.uid,
      actorName: profile.displayName || profile.email,
      title: resolvedTitle,
      region: resolvedRegion,
      activity: (selectedDistanceObj?.km ?? 0) >= 21 ? 'trail' : 'road',
      raceId: targetRace.id,
      distanceId: selectedDistanceObj?.id || targetDistanceId || undefined,
      geometry: nextGeometry,
      markers: nextMarkers,
      sourceFileName,
    });
    justCreatedPresetIdRef.current = created.preset.id;
    setSelectedPresetId(created.preset.id);
    setDraftTitle(created.draft.title);
    setDraftRegion(created.draft.region);
    setExpectedRevision(created.draft.revision);
    setDirty(false);
    return created;
  };

  const handleNewPreset = () => {
    if (!canCreateRoute) {
      setErrorNotice('Creating course presets is disabled for your account.');
      return;
    }
    if (!targetRace) {
      setErrorNotice('Create an existing race in Race Setup before creating a course preset.');
      return;
    }
    resetWorkspaceToEmpty(true);
    setErrorNotice('');
    setStatusNotice(`Ready for a new empty course draft in ${targetRace.name}.`);
  };

  const handleDuplicatePreset = () => {
    if (!canCreateRoute) {
      setErrorNotice('Duplicating course presets is disabled for your account.');
      return;
    }
    if (!activePreset) {
      setErrorNotice('Save a course draft first before duplicating.');
      return;
    }
    setErrorNotice('');
    try {
      const dup = duplicatePresetCommand({
        actorUid: profile.uid,
        actorName: profile.displayName || profile.email,
        sourcePresetId: activePreset.id,
      });
      setSelectedPresetId(dup.preset.id);
      setStatusNotice(`Duplicated preset as "${dup.preset.title}".`);
    } catch (err) {
      setErrorNotice(err instanceof Error ? err.message : 'Could not duplicate preset.');
    }
  };

  const handleSaveDraft = () => {
    if (!canEditRoute) {
      setErrorNotice('Editing course drafts is disabled for your account.');
      return;
    }
    if (isCanvasEmpty && markers.length === 0) {
      setErrorNotice('Draw, paint, record GPS, or import a GPX route before saving.');
      return;
    }
    setErrorNotice('');
    try {
      if (!activePreset) {
        const { draft } = createDraftFromCurrentCanvas();
        setStatusNotice(`Saved new course draft "${draft.title}" (revision ${draft.revision}).`);
        return;
      }
      const saved = savePresetDraftCommand({
        actorUid: profile.uid,
        actorName: profile.displayName || profile.email,
        presetId: activePreset.id,
        draftId: activePreset.latestDraftId,
        expectedRevision,
        title: draftTitle,
        region: draftRegion,
        geometry,
        markers,
        sourceFileName,
        editSummary: editSummary || 'Updated course draft in Route Studio',
      });
      setExpectedRevision(saved.revision);
      setDirty(false);
      routeBufferDraft.clearCurrentDraft();
      setStatusNotice(`Saved draft revision ${saved.revision}.`);
    } catch (err) {
      setErrorNotice(err instanceof Error ? err.message : 'Save failed.');
    }
  };

  const handleReloadLatestDraft = () => {
    if (!activeDraft) return;
    setDraftTitle(activeDraft.title);
    setDraftRegion(activeDraft.region);
    const hydratedGeom = structuredClone(activeDraft.canonicalGeometry);
    if (!hydratedGeom.isCanvasCleared && hydratedGeom.segments.some((s) => s.sourceKind === 'drawn')) {
      hydratedGeom.segments = densifyAndElevateDrawnSegments(hydratedGeom.segments);
    }
    setGeometry(hydratedGeom);
    setMarkers(syncCourseEndpoints(hydratedGeom, structuredClone(activeDraft.markers)));
    setExpectedRevision(activeDraft.revision);
    setDirty(false);
    setErrorNotice('');
    setStatusNotice(`Reloaded latest draft revision ${activeDraft.revision}.`);
  };

  const handleCreateVersion = () => {
    if (!canPublishRoute) {
      setErrorNotice('Creating reviewed versions is disabled for your account.');
      return;
    }
    if (!hasRoutePath) {
      setErrorNotice('Draw, paint, record GPS, or import a GPX route before creating a version.');
      return;
    }
    setErrorNotice('');
    try {
      let presetRef = activePreset;
      let currentRev = expectedRevision;
      if (!presetRef) {
        const created = createDraftFromCurrentCanvas();
        presetRef = created.preset;
        currentRev = created.draft.revision;
      } else if (dirty) {
        const saved = savePresetDraftCommand({
          actorUid: profile.uid,
          actorName: profile.displayName || profile.email,
          presetId: presetRef.id,
          draftId: presetRef.latestDraftId,
          expectedRevision: currentRev,
          title: draftTitle,
          region: draftRegion,
          geometry,
          markers,
          sourceFileName,
          editSummary: 'Saved prior to creating immutable version',
        });
        currentRev = saved.revision;
        setExpectedRevision(currentRev);
        setDirty(false);
      }
      const ver = createPresetVersionCommand({
        actorUid: profile.uid,
        actorName: profile.displayName || profile.email,
        presetId: presetRef.id,
        draftId: presetRef.latestDraftId,
        expectedRevision: currentRev,
        reviewNotes,
      });
      setSelectedVersionId(ver.id);
      setReviewNotes('');
      setStatusNotice(`Created immutable preset version v${ver.versionNumber}. Existing published races are untouched.`);
    } catch (err) {
      setErrorNotice(err instanceof Error ? err.message : 'Could not create version.');
    }
  };

  const handleAddMarkerAtSelection = (
    lat = selection?.latitude ?? processedRoute.points[0]?.latitude,
    lon = selection?.longitude ?? processedRoute.points[0]?.longitude,
    kind: RouteMarkerKind = 'timing',
    preferredPass?: number,
  ) => {
    if (!hasRoutePath || lat === undefined || lon === undefined) {
      setErrorNotice('Draw, paint, record GPS, or import a route before adding checkpoints.');
      return;
    }
    const projected = projectCoordinateToRoute(processedRoute, lat, lon, preferredPass);
    const id = `m_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`;
    const newMarker: RouteMarker = {
      id,
      kind,
      name: kind === 'timing' ? `Checkpoint ${markers.filter((marker) => marker.kind === 'timing').length + 1}` : `${kind.charAt(0).toUpperCase() + kind.slice(1)} Station ${markers.length + 1}`,
      description: '',
      latitude: Number((kind === 'timing' ? projected.best.latitude : lat).toFixed(6)),
      longitude: Number((kind === 'timing' ? projected.best.longitude : lon).toFixed(6)),
      chainageM: projected.best.chainageM,
      segmentIndex: projected.best.segmentIndex,
      pointIndex: projected.best.pointIndex,
      passNumber: projected.best.passNumber,
      offsetMeters: kind === 'timing' ? 0 : projected.best.offsetMeters,
      needsReview: kind !== 'timing' && projected.best.offsetMeters > 30,
      offCourseBlocked: kind !== 'timing' && projected.best.offsetMeters > 100,
      offCourseConfirmed: false,
      services: kind === 'aid' ? ['Water'] : [],
      photos: [],
      visibility: 'public',
    };
    const nextMarkers = [...markers, newMarker];
    pushHistory(geometry, nextMarkers);
    setSelectedMarkerId(id);
    if (kind !== 'timing') setDrawMode('view');
    setStatusNotice(`Added ${newMarker.name} at ${(newMarker.chainageM / 1000).toFixed(2)} km.${kind === 'timing' ? ' Publish the route to sync this checkpoint to Race Setup.' : ''}`);
  };

  const handleRenameMarker = (markerId: string, nextName: string) => {
    const trimmed = nextName.trim();
    if (!trimmed) {
      setErrorNotice('Checkpoint name cannot be empty.');
      return;
    }
    setErrorNotice('');
    const updated = renameRouteMarker(markers, markerId, trimmed);
    pushHistory(geometry, updated);
    setMarkerContextMenu(null);
    setStatusNotice(`Renamed checkpoint to "${trimmed}".`);
  };

  const handleDeleteMarker = (markerId: string) => {
    setErrorNotice('');
    const target = markers.find((m) => m.id === markerId);
    if (!target) {
      setMarkerContextMenu(null);
      return;
    }
    if (target.kind === 'start' || target.kind === 'finish') {
      handleClearCanvas();
      setStatusNotice('Cleared course route and start/finish gates. Press Ctrl+Z to undo.');
      return;
    }
    const res = deleteRouteMarker(markers, markerId);
    if (!res.deleted) return;
    pushHistory(geometry, res.markers);
    if (selectedMarkerId === markerId) {
      setSelectedMarkerId(res.markers[0]?.id || '');
    }
    if (movingMarkerId === markerId) {
      setMovingMarkerId(null);
    }
    setMarkerContextMenu(null);
    setStatusNotice(`Deleted ${res.deleted.name}. Press Ctrl+Z to undo.`);
  };

  const handleMoveMarkerToCoordinate = (
    markerId: string,
    lat: number,
    lon: number,
    preferredPass?: number,
  ) => {
    setErrorNotice('');
    const target = markers.find((m) => m.id === markerId);
    if (!target) {
      setMovingMarkerId(null);
      return;
    }
    if (target.kind === 'start' || target.kind === 'finish') {
      const nextGeom = relocateEndpointVertex(geometry, target.kind, lat, lon);
      const reprocessed = processCanonicalGeometry(nextGeom);
      const reanchored = reanchorMarkersForRoute(reprocessed, markers);
      pushHistory(nextGeom, reanchored);
      setMovingMarkerId(null);
      setStatusNotice(`Moved ${target.name} endpoint to new location.`);
      return;
    }
    const movedMarkers = moveRouteMarker(
      processedRoute,
      markers,
      markerId,
      lat,
      lon,
      preferredPass,
    );
    const moved = movedMarkers.find((m) => m.id === markerId);
    pushHistory(geometry, movedMarkers);
    setSelectedMarkerId(markerId);
    if (moved) {
      handleSelectChainageWithCursor(moved.chainageM, moved.passNumber);
      setStatusNotice(`Moved ${moved.name} to ${(moved.chainageM / 1000).toFixed(2)} km.`);
    }
    setMovingMarkerId(null);
  };

  const selectedMarker = markers.find((m) => m.id === selectedMarkerId) || markers[0];
  const selectedMarkerIsEndpoint = selectedMarker?.kind === 'start' || selectedMarker?.kind === 'finish';

  const updateSelectedMarker = (patch: Partial<RouteMarker>) => {
    if (!selectedMarker) return;
    const updated = markers.map((m) => {
      if (m.id !== selectedMarker.id) return m;
      const merged = { ...m, ...patch };
      if (patch.latitude !== undefined || patch.longitude !== undefined || patch.passNumber !== undefined) {
        const proj = projectCoordinateToRoute(
          processedRoute,
          merged.latitude,
          merged.longitude,
          merged.passNumber,
        );
        merged.chainageM = proj.best.chainageM;
        merged.segmentIndex = proj.best.segmentIndex;
        merged.pointIndex = proj.best.pointIndex;
        merged.offsetMeters = proj.best.offsetMeters;
      }
      merged.needsReview = merged.offsetMeters > 30;
      merged.offCourseBlocked = merged.offsetMeters > 100 && !merged.offCourseConfirmed;
      return merged;
    });
    pushHistory(geometry, updated);
  };

  const handleUploadPhoto = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!canUploadRouteMedia) {
      setErrorNotice('Uploading landmark photos is disabled for your account.');
      return;
    }
    if (!file || !selectedMarker) return;
    setPhotoBusy(true);
    setErrorNotice('');
    try {
      const processedPhoto = await processLandmarkPhotoFile(file, {
        caption: photoCaption,
        altText: photoAlt,
        credit: photoCredit,
        rightsConfirmed: photoRights,
      });
      updateSelectedMarker({
        photos: [...selectedMarker.photos, processedPhoto].slice(0, 3),
      });
      setPhotoCaption('');
      setPhotoAlt('');
      setPhotoCredit('');
      setPhotoRights(false);
      setStatusNotice(`Processed landmark photo (stripped EXIF metadata, ${processedPhoto.width}x${processedPhoto.height}).`);
    } catch (err) {
      setErrorNotice(err instanceof Error ? err.message : 'Photo processing failed.');
    } finally {
      setPhotoBusy(false);
    }
  };

  const handleAttachVerifiedSamplePhoto = async () => {
    if (!canUploadRouteMedia) {
      setErrorNotice('Uploading landmark photos is disabled for your account.');
      return;
    }
    if (!selectedMarker) return;
    setErrorNotice('');
    try {
      if (!photoCaption.trim() || !photoAlt.trim() || !photoCredit.trim() || !photoRights) {
        throw new Error('Enter caption, alt text, credit, and confirm publication rights first.');
      }
      const asset = await createSyntheticLandmarkPhoto({
        title: selectedMarker.name,
        caption: photoCaption.trim(),
        altText: photoAlt.trim(),
        credit: photoCredit.trim(),
      });
      updateSelectedMarker({
        photos: [...selectedMarker.photos, asset].slice(0, 3),
      });
      setPhotoCaption('');
      setPhotoAlt('');
      setPhotoCredit('');
      setPhotoRights(false);
      setStatusNotice(`Attached verified landmark photo to ${selectedMarker.name}.`);
    } catch (err) {
      setErrorNotice(err instanceof Error ? err.message : 'Could not attach landmark photo.');
    }
  };

  const handlePublishBinding = () => {
    if (!canPublishRoute || !canAssignRoute) {
      setErrorNotice('Publishing and binding race courses requires routes.publish and routes.assign permissions.');
      return;
    }
    if (!targetRace || !activePreset || !selectedVersion) {
      setErrorNotice('Select an existing race and create an immutable preset version before publishing.');
      return;
    }
    setErrorNotice('');
    try {
      const res = bindAndPublishRaceRouteCommand({
        actorUid: profile.uid,
        actorName: profile.displayName || profile.email,
        race: targetRace,
        distanceId: targetDistanceId,
        presetId: activePreset.id,
        versionId: selectedVersion.id,
        checkpointLinks,
        overrideFreeze,
        reason: publishReason,
      });
      setPublishReason('');
      setOverrideFreeze(false);
      routeBufferDraft.clearCurrentDraft();
      setStatusNotice(
        `Published ${res.publication.raceName} ${res.publication.distanceLabel} (v${res.publication.versionNumber}) locally. Syncing route and Race Setup checkpoints...`,
      );
    } catch (err) {
      setErrorNotice(err instanceof Error ? err.message : 'Could not publish course binding.');
    }
  };

  const handleQuickAttachAndPublish = () => {
    if (!canPublishRoute || !canAssignRoute) {
      setErrorNotice('Attaching and publishing courses requires routes.publish and routes.assign permissions.');
      return;
    }
    if (!targetRace || !targetDistanceId) {
      setErrorNotice('Select an event and distance category first.');
      return;
    }
    if (!hasRoutePath) {
      setErrorNotice('Draw, paint, or import a route with at least 2 points before attaching it to the event.');
      return;
    }
    setErrorNotice('');
    try {
      let workingMarkers = [...markers];
      const hasStart = workingMarkers.some((m) => m.kind === 'start');
      const hasFinish = workingMarkers.some((m) => m.kind === 'finish');
      if (!hasStart) {
        const startPt = processedRoute.points[0];
        workingMarkers = [
          {
            id: `m_start_${Date.now().toString(36)}`,
            kind: 'start',
            name: 'Start',
            description: 'Course start arch',
            latitude: startPt.latitude,
            longitude: startPt.longitude,
            chainageM: 0,
            segmentIndex: 0,
            pointIndex: 0,
            passNumber: 1,
            offsetMeters: 0,
            needsReview: false,
            offCourseBlocked: false,
            offCourseConfirmed: false,
            services: ['Timing mat'],
            photos: [],
            visibility: 'public',
          },
          ...workingMarkers,
        ];
      }
      if (!hasFinish) {
        const lastIdx = processedRoute.points.length - 1;
        const endPt = processedRoute.points[lastIdx];
        const lastSegIdx = Math.max(0, processedRoute.canonicalSegments.length - 1);
        const lastSegLen = Math.max(1, processedRoute.canonicalSegments[lastSegIdx]?.length || 1);
        workingMarkers = [
          ...workingMarkers,
          {
            id: `m_finish_${Date.now().toString(36)}`,
            kind: 'finish',
            name: 'Finish',
            description: 'Course finish arch',
            latitude: endPt.latitude,
            longitude: endPt.longitude,
            chainageM: processedRoute.distanceM,
            segmentIndex: lastSegIdx,
            pointIndex: lastSegLen - 1,
            passNumber: 1,
            offsetMeters: 0,
            needsReview: false,
            offCourseBlocked: false,
            offCourseConfirmed: false,
            services: ['Timing mat', 'Water'],
            photos: [],
            visibility: 'public',
          },
        ];
      }

      if (!hasStart || !hasFinish) {
        setMarkers(workingMarkers);
      }

      let presetRef = activePreset;
      let draftRev = expectedRevision;
      if (!presetRef) {
        const created = createDraftFromCurrentCanvas(geometry, workingMarkers);
        presetRef = created.preset;
        draftRev = created.draft.revision;
      } else {
        const saved = savePresetDraftCommand({
          actorUid: profile.uid,
          actorName: profile.displayName || profile.email,
          presetId: presetRef.id,
          draftId: presetRef.latestDraftId,
          expectedRevision: draftRev,
          title: draftTitle,
          region: draftRegion,
          geometry,
          markers: workingMarkers,
          sourceFileName,
          editSummary: editSummary || `Attached to ${targetRace.name}`,
        });
        draftRev = saved.revision;
        setExpectedRevision(draftRev);
        setDirty(false);
      }

      const ver = createPresetVersionCommand({
        actorUid: profile.uid,
        actorName: profile.displayName || profile.email,
        presetId: presetRef.id,
        draftId: presetRef.latestDraftId,
        expectedRevision: draftRev,
        reviewNotes: reviewNotes || `Attached to ${targetRace.name}`,
      });
      setSelectedVersionId(ver.id);

      const res = bindAndPublishRaceRouteCommand({
        actorUid: profile.uid,
        actorName: profile.displayName || profile.email,
        race: targetRace,
        distanceId: targetDistanceId,
        presetId: presetRef.id,
        versionId: ver.id,
        checkpointLinks,
        overrideFreeze,
        reason: publishReason,
      });
      setPublishReason('');
      setOverrideFreeze(false);
      routeBufferDraft.clearCurrentDraft();
      setStatusNotice(
        `Attached and published to ${res.publication.raceName} (${res.publication.distanceLabel} v${res.publication.versionNumber}) locally. Syncing route and Race Setup checkpoints...`,
      );
    } catch (err) {
      setErrorNotice(err instanceof Error ? err.message : 'Could not attach and publish route.');
    }
  };

  const handleResyncPublishedCourses = async () => {
    if (!canPublishRoute || resyncBusy) return;
    setResyncBusy(true);
    setResyncSummary('');
    setErrorNotice('');
    try {
      const results = await resyncRacePublicationsToCloud(targetRace?.id);
      if (results.length === 0) {
        setResyncSummary('No published courses found locally to re-sync.');
        return;
      }
      const syncedCount = results.filter((r) => r.state === 'synced').length;
      const failedCount = results.filter((r) => r.state === 'failed').length;
      const skippedCount = results.filter((r) => r.state === 'skipped').length;
      const parts = [`${syncedCount} synced`, `${failedCount} failed`];
      if (skippedCount > 0) parts.push(`${skippedCount} skipped`);
      setResyncSummary(parts.join(', '));
    } finally {
      setResyncBusy(false);
    }
  };

  const handleWithdrawPublication = () => {
    if (!canPublishRoute) {
      setErrorNotice('Withdrawing published courses is disabled for your account.');
      return;
    }
    if (!targetRace || !currentPublication) return;
    setErrorNotice('');
    try {
      withdrawPublicationCommand({
        actorUid: profile.uid,
        actorName: profile.displayName || profile.email,
        raceId: targetRace.id,
        distanceId: targetDistanceId,
        publicationId: currentPublication.id,
        reason: withdrawReason,
      });
      setWithdrawReason('');
      setStatusNotice('Course publication withdrawn from public Explorer.');
    } catch (err) {
      setErrorNotice(err instanceof Error ? err.message : 'Withdrawal failed.');
    }
  };

  const handleRollback = (targetPubId: string) => {
    if (!canAssignRoute) {
      setErrorNotice('Rolling back race course bindings is disabled for your account.');
      return;
    }
    if (!targetRace) return;
    setErrorNotice('');
    try {
      const restored = rollbackPublicationCommand({
        actorUid: profile.uid,
        actorName: profile.displayName || profile.email,
        raceId: targetRace.id,
        distanceId: targetDistanceId,
        targetPublicationId: targetPubId,
      });
      setStatusNotice(`Rolled back public course to v${restored.versionNumber}.`);
    } catch (err) {
      setErrorNotice(err instanceof Error ? err.message : 'Rollback failed.');
    }
  };

  const handleMigrateLegacy = async (race: Race, dryRun: boolean) => {
    const res = await migrateLegacyRaceGpxCommand({
      actorUid: profile.uid,
      actorName: profile.displayName || profile.email,
      race,
      targetDistanceId: migrationDistanceByRace[race.id],
      dryRun,
    });
    setMigrationResults((prev) => ({ ...prev, [race.id]: res }));
    if (res.presetId && !dryRun) {
      setSelectedPresetId(res.presetId);
    }
  };

  const handleWeeklyImageryCheck = () => {
    setErrorNotice('');
    const res = runWeeklyClearImageryCheckCommand({
      actorUid: profile.uid,
      actorName: profile.displayName || profile.email,
    });
    setStatusNotice(
      `Weekly imagery check finished: ${res.updatedCount} course(s) validated and updated (${res.skippedCount} skipped).`,
    );
  };

  const handleQuarterlyMosaicRefresh = () => {
    setErrorNotice('');
    const res = runQuarterlyNationalMosaicRefreshCommand({
      actorUid: profile.uid,
      actorName: profile.displayName || profile.email,
    });
    setStatusNotice(
      `Quarterly national mosaic (${res.quarter}) refreshed and validated across ${res.updatedCount} published course(s).`,
    );
  };

  const draftTileManifest = useMemo(
    () =>
      prepareCourseMapLayerManifest(processedRoute.canonicalGeometry, {
        courseId: targetRace && targetDistanceId ? `${targetRace.id}_${targetDistanceId}` : selectedPresetId || 'draft',
      }),
    [processedRoute.canonicalGeometry, targetRace, targetDistanceId, selectedPresetId],
  );

  const legacyRaces = allRaces.filter((r) => Boolean(r.routeGpxUrl || r.routeMapUrl));
  const raceStarted = Boolean(
    targetRace?.gunStartTime ||
      targetRace?.completedAt ||
      (targetRace?.waveStartTimes && Object.keys(targetRace.waveStartTimes).length > 0),
  );
  const selectedDistanceObj = targetRace?.distances.find((d) => d.id === targetDistanceId);
  const activeBoundPreset = currentBinding ? store.presets[currentBinding.presetId] : undefined;
  const distLabel = selectedDistanceObj?.label || targetDistanceId || 'Distance';
  const isEditingActiveConfig = Boolean(
    currentPublication?.status === 'published' &&
      currentBinding &&
      activePreset &&
      activePreset.id === currentBinding.presetId,
  );

  const buildDistanceOptions = (useAdvertisedLabel = false) => {
    if (!targetRace) return [];
    return targetRace.distances.map((d) => {
      const binding = store.bindings[`${targetRace.id}_${d.id}`];
      const pub = binding?.currentPublicationId
        ? store.publications[binding.currentPublicationId]
        : undefined;
      const presetTitle = binding?.presetId ? store.presets[binding.presetId]?.title : undefined;
      const label = useAdvertisedLabel
        ? `${d.label} (Advertised ${d.km} km)`
        : `${d.label} (${d.km} km)`;
      if (pub?.status === 'published') {
        return {
          value: d.id,
          label,
          sublabel: `Active: ${presetTitle || 'Published course'} · v${pub.versionNumber}`,
          badge: 'Active',
          badgeTone: 'success' as const,
          accentDot: '#10b981',
        };
      }
      if (pub?.status === 'withdrawn') {
        return {
          value: d.id,
          label,
          sublabel: `Withdrawn · v${pub.versionNumber}`,
          badge: 'Withdrawn',
          badgeTone: 'warning' as const,
          accentDot: '#f59e0b',
        };
      }
      return {
        value: d.id,
        label,
        sublabel: 'No active configuration',
      };
    });
  };

  const latestGpsFix = gpsState.lastFix ?? (
    gpsState.acceptedPoints.length > 0
      ? {
          latitude: gpsState.acceptedPoints[gpsState.acceptedPoints.length - 1].lat,
          longitude: gpsState.acceptedPoints[gpsState.acceptedPoints.length - 1].lon,
          accuracyM: gpsState.acceptedPoints[gpsState.acceptedPoints.length - 1].accuracyM,
          headingDeg: undefined as number | undefined,
        }
      : null
  );

  if (allRaces.length === 0 || !targetRace) {
    return (
      <section className="m-auto max-w-lg rounded-2xl border border-[var(--border-default)] bg-[var(--surface-card)] p-6 space-y-3">
        <h1 className="text-xl sm:text-2xl font-semibold text-[var(--text-primary)]">
          Route Studio
        </h1>
        <p className="text-sm text-[var(--text-secondary)]">
          Create an existing race first in Race Setup before drawing courses, recording GPS surveys, or publishing maps. Every course preset stays linked directly to a real race and distance category.
        </p>
        <div className="pt-1">
          <a
            href="/?tab=race"
            onClick={(e) => {
              if (onNavigateUrl) {
                e.preventDefault();
                onNavigateUrl('/?tab=race');
              }
            }}
            className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-red-700 px-4 text-xs font-semibold text-white hover:bg-red-600"
          >
            Open Race Setup
          </a>
        </div>
      </section>
    );
  }

  const maxGradePct = processedRoute.canonicalGeometry.isCanvasCleared
    ? 0
    : processedRoute.points.reduce((m, pt) => Math.max(m, Math.abs(pt.gradePct ?? 0)), 0);
  const startDotVisible =
    !geometry.isStartPointRemoved &&
    !(geometry.isCanvasCleared && geometry.segments.length === 0);
  const isPanCurrentlyLocked = mapPanLocked || (drawMode !== 'view' && drawMode !== 'set-start');
  const effectiveElevationOpen = studioFullscreen ? fullscreenElevationOpen : desktopElevationOpen;
  const effectiveInspectorOpen = studioFullscreen ? fullscreenInspectorOpen : desktopInspectorOpen;
  const handleToggleElevationPanel = () => {
    if (studioFullscreen) setFullscreenElevationOpen((v) => !v);
    else setDesktopElevationOpen((v) => !v);
  };
  const handleToggleInspectorPanel = () => {
    if (studioFullscreen) setFullscreenInspectorOpen((v) => !v);
    else setDesktopInspectorOpen((v) => !v);
  };

  const studioContextualBar = (
    <div
      role="toolbar"
      aria-label="Route Studio controls"
      {...({ focusgroup: 'toolbar wrap' } as Record<string, string>)}
      onKeyDown={(ev) => handleToolbarKeyDown(ev, 'horizontal')}
      className="shrink-0 rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] px-2 py-1.5 flex flex-col gap-1.5 text-xs sm:flex-row sm:flex-nowrap sm:items-center sm:justify-between"
    >
      <div className="flex items-center justify-between gap-1.5 min-w-0">
        <div
          className="inline-flex items-center gap-x-1.5 rounded-lg border border-[var(--border-default)] bg-[var(--surface-inset)] px-2 py-1 font-mono tabular-nums min-w-0"
          aria-label="Course telemetry summary"
        >
          <span className="font-semibold text-orange-600 dark:text-orange-400 whitespace-nowrap">
            {isCanvasEmpty
              ? '0.00 km'
              : processedRoute.canonicalGeometry.isCanvasCleared
                ? '0.00 km'
                : `${processedRoute.distanceKm.toFixed(2)} km`}
          </span>
          <span className="text-[var(--text-secondary)] whitespace-nowrap">
            +{Math.round(processedRoute.elevationGainM)}m/-{Math.round(processedRoute.elevationLossM)}m
          </span>
          <span className={`${studioFullscreen ? 'hidden xl:inline' : 'hidden 2xl:inline'} text-[var(--text-secondary)] whitespace-nowrap`}>
            · Max {maxGradePct.toFixed(1)}% · {processedRoute.validationReport.pointCount} pts · {markers.length} CPs
          </span>
        </div>

        {studioFullscreen && (
          <div className="flex sm:hidden items-center gap-1 shrink-0">
            <button
              type="button"
              aria-label="Open studio tools panel"
              aria-pressed={fullscreenInspectorOpen}
              aria-expanded={fullscreenInspectorOpen}
              onClick={() => setFullscreenInspectorOpen((v) => !v)}
              className={`inline-flex min-h-11 items-center gap-1 rounded-lg border px-2 font-semibold transition shrink-0 ${
                fullscreenInspectorOpen
                  ? 'border-orange-500 bg-orange-600 text-white'
                  : 'border-[var(--border-default)] bg-[var(--surface-inset)] text-[var(--text-primary)]'
              }`}
            >
              <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Inspector</span>
            </button>
            <button
              type="button"
              disabled={!canEditRoute}
              onClick={handleSaveDraft}
              aria-label="Save draft"
              className="inline-flex min-h-11 items-center gap-1 rounded-lg border border-[var(--border-default)] bg-[var(--surface-inset)] px-2 font-semibold text-[var(--text-primary)] disabled:opacity-45 shrink-0"
            >
              <Save className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Save{dirty ? '*' : ''}</span>
            </button>
            <button
              type="button"
              onClick={() => handleToggleFullscreen(false)}
              aria-label="Close fullscreen"
              className="inline-flex min-h-11 items-center gap-1 rounded-lg border border-red-600 bg-red-700 px-2 font-semibold text-white shrink-0"
            >
              <Minimize2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Exit</span>
            </button>
          </div>
        )}
      </div>

      <div className="flex items-center gap-1 overflow-x-auto max-w-full min-w-0 racepulse-horizontal-scroll xl:overflow-visible">
        <div className="inline-flex items-center gap-1 shrink-0" role="group" aria-label="GPX file actions">
          <button
            type="button"
            disabled={!canEditRoute}
            onClick={() => gpxInputRef.current?.click()}
            title="Import a GPX 1.1 route file"
            className="inline-flex min-h-10 lg:min-h-8 items-center gap-1 rounded-lg border border-[var(--border-default)] bg-[var(--surface-inset)] px-2 font-semibold text-[var(--text-primary)] hover:border-orange-500/60 disabled:opacity-45 shrink-0 whitespace-nowrap"
          >
            <Upload className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Open GPX</span>
          </button>
          <button
            type="button"
            disabled={!hasRoutePath}
            onClick={handleExportCourseGpx}
            title="Download sanitized GPX 1.1 file with checkpoints"
            className="inline-flex min-h-10 lg:min-h-8 items-center gap-1 rounded-lg border border-orange-500 bg-orange-600 px-2 font-semibold text-white hover:bg-orange-500 disabled:opacity-45 disabled:cursor-not-allowed shrink-0 whitespace-nowrap"
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Export GPX</span>
          </button>
        </div>

        <span role="separator" aria-orientation="vertical" className="hidden sm:block h-5 w-px border-l border-[var(--border-default)] shrink-0" />

        <div className="inline-flex items-center gap-1 shrink-0" role="group" aria-label="Edit history">
          <button
            type="button"
            onClick={handleUndo}
            disabled={undoStack.length === 0}
            aria-label="Undo course edit"
            title="Undo (Ctrl+Z)"
            className="inline-flex min-h-10 min-w-10 lg:min-h-8 lg:min-w-8 justify-center items-center gap-1 rounded-lg border border-[var(--border-default)] bg-[var(--surface-inset)] px-1.5 font-semibold text-[var(--text-primary)] hover:border-orange-500/60 disabled:opacity-40 shrink-0"
          >
            <Undo2 className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={handleRedo}
            disabled={redoStack.length === 0}
            aria-label="Redo course edit"
            title="Redo (Ctrl+Y)"
            className="inline-flex min-h-10 min-w-10 lg:min-h-8 lg:min-w-8 justify-center items-center gap-1 rounded-lg border border-[var(--border-default)] bg-[var(--surface-inset)] px-1.5 font-semibold text-[var(--text-primary)] hover:border-orange-500/60 disabled:opacity-40 shrink-0"
          >
            <Redo2 className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>

        <span role="separator" aria-orientation="vertical" className="hidden sm:block h-5 w-px border-l border-[var(--border-default)] shrink-0" />

        <div className="inline-flex items-center gap-1 shrink-0" role="group" aria-label="Map style and layer controls">
          <label htmlFor="route-studio-basemap-select" className="sr-only">
            Map basemap style
          </label>
          <Select
            id="route-studio-basemap-select"
            aria-label="Map basemap style"
            value={activeBasemapStyle}
            onChange={(val) => setCustomBasemap(val as MapBasemapStyle)}
            surface="inset"
            size="sm"
            className="w-auto min-w-[106px]"
            triggerClassName="min-h-10 lg:min-h-8 rounded-lg text-xs"
            options={MAP_BASEMAP_OPTIONS.map((opt) => ({
              value: opt.id,
              label: opt.label,
            }))}
          />
          <label htmlFor="route-studio-color-mode" className="sr-only">
            Map color layer
          </label>
          <Select
            id="route-studio-color-mode"
            aria-label="Map color layer"
            value={colorMode}
            onChange={(val) => setColorMode(val as MapColorMode)}
            surface="inset"
            size="sm"
            className="w-auto min-w-[114px]"
            triggerClassName="min-h-10 lg:min-h-8 rounded-lg text-xs"
            options={[
              { value: 'default', label: 'Standard Route' },
              { value: 'gradient', label: 'Slope Heatmap' },
              { value: 'surface', label: 'Surface & Terrain' },
            ]}
          />
          <button
            type="button"
            aria-label={isPanCurrentlyLocked ? 'Unlock map pan' : 'Lock map pan'}
            aria-pressed={isPanCurrentlyLocked}
            onClick={() => setMapPanLocked((v) => !v)}
            title={isPanCurrentlyLocked ? 'Pan locked (hold Space to pan)' : 'Pan free'}
            className={`hidden md:inline-flex min-h-8 min-w-8 justify-center items-center gap-1 rounded-lg border px-1.5 font-semibold transition shrink-0 ${
              isPanCurrentlyLocked
                ? 'border-amber-500/60 bg-amber-500/15 text-amber-800 dark:text-amber-300'
                : 'border-[var(--border-default)] bg-[var(--surface-inset)] text-[var(--text-primary)] hover:border-orange-500/60'
            }`}
          >
            {isPanCurrentlyLocked ? (
              <Lock className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <Unlock className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            <span className="hidden 2xl:inline">{isPanCurrentlyLocked ? 'Pan lock' : 'Pan free'}</span>
          </button>
          <button
            type="button"
            onClick={handleCenterOnGps}
            aria-label={latestGpsFix ? 'Center map on live GPS position' : 'Acquire and center on live GPS position'}
            title={
              latestGpsFix
                ? `Center on GPS (${latestGpsFix.latitude.toFixed(5)}, ${latestGpsFix.longitude.toFixed(5)} · ±${Math.round(latestGpsFix.accuracyM)}m)`
                : 'Acquire live GPS lock and center map'
            }
            className={`inline-flex min-h-10 min-w-10 lg:min-h-8 lg:min-w-8 justify-center items-center gap-1 rounded-lg border px-1.5 font-semibold shrink-0 ${
              latestGpsFix
                ? 'border-cyan-600/60 bg-cyan-600/15 text-cyan-800 dark:text-cyan-300'
                : 'border-[var(--border-default)] bg-[var(--surface-inset)] text-[var(--text-primary)] hover:border-orange-500/60'
            }`}
          >
            <LocateFixed className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>

        {(drawMode === 'set-start' || geometry.isCanvasCleared) && startDotVisible && (
          <button
            type="button"
            onClick={handleRemoveStartPoint}
            className="inline-flex min-h-10 lg:min-h-8 items-center gap-1 rounded-lg border border-red-500/40 bg-red-500/10 px-2 font-semibold text-red-700 hover:bg-red-500/20 dark:text-red-300 shrink-0"
          >
            <Trash2 className="h-3 w-3" aria-hidden="true" />
            Remove start dot
          </button>
        )}

        <span role="separator" aria-orientation="vertical" className="hidden sm:block h-5 w-px border-l border-[var(--border-default)] shrink-0" />

        <div className="inline-flex items-center gap-1 shrink-0" role="group" aria-label="Workspace panels">
          <button
            type="button"
            aria-label="Toggle elevation profile"
            aria-pressed={effectiveElevationOpen}
            aria-expanded={effectiveElevationOpen}
            title={effectiveElevationOpen ? 'Hide elevation profile' : 'Show elevation profile'}
            onClick={handleToggleElevationPanel}
            className={`inline-flex min-h-10 lg:min-h-8 items-center gap-1 rounded-lg border px-2 font-semibold transition shrink-0 whitespace-nowrap ${
              effectiveElevationOpen
                ? 'border-orange-500 bg-orange-600 text-white'
                : 'border-[var(--border-default)] bg-[var(--surface-inset)] text-[var(--text-primary)] hover:border-orange-500/60'
            }`}
          >
            <Mountain className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Elevation</span>
          </button>
          <button
            type="button"
            aria-label="Toggle studio tools panel"
            aria-pressed={effectiveInspectorOpen}
            aria-expanded={effectiveInspectorOpen}
            title={effectiveInspectorOpen ? 'Hide right inspector panel' : 'Show right inspector panel'}
            onClick={handleToggleInspectorPanel}
            className={`hidden lg:inline-flex min-h-8 items-center gap-1 rounded-lg border px-2 font-semibold transition shrink-0 whitespace-nowrap ${
              effectiveInspectorOpen
                ? 'border-orange-500 bg-orange-600 text-white'
                : 'border-[var(--border-default)] bg-[var(--surface-inset)] text-[var(--text-primary)] hover:border-orange-500/60'
            }`}
          >
            <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Inspector</span>
          </button>
          {studioFullscreen && (
            <button
              type="button"
              disabled={!canEditRoute}
              onClick={handleSaveDraft}
              aria-label="Save route draft"
              title="Save route draft"
              className="hidden sm:inline-flex min-h-10 lg:min-h-8 items-center gap-1 rounded-lg border border-[var(--border-default)] bg-[var(--surface-inset)] px-2.5 font-semibold text-[var(--text-primary)] hover:border-orange-500/60 disabled:opacity-45 disabled:cursor-not-allowed shrink-0"
            >
              <Save className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Save{dirty ? ' *' : ''}</span>
            </button>
          )}
          {studioFullscreen ? (
            <button
              type="button"
              onClick={() => handleToggleFullscreen(false)}
              aria-label="Exit fullscreen editor"
              title="Exit fullscreen (Esc / F)"
              className="hidden sm:inline-flex min-h-10 lg:min-h-8 items-center gap-1 rounded-lg border border-red-600 bg-red-700 px-2.5 font-semibold text-white hover:bg-red-600 shrink-0"
            >
              <Minimize2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Exit</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => handleToggleFullscreen(true)}
              aria-label="Enter fullscreen editor"
              title="Fullscreen studio (F)"
              className="hidden sm:inline-flex min-h-10 min-w-10 lg:min-h-8 lg:min-w-8 justify-center items-center gap-1 rounded-lg border border-[var(--border-default)] bg-[var(--surface-inset)] px-2 font-semibold text-[var(--text-primary)] hover:border-orange-500/60 shrink-0"
            >
              <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="hidden 2xl:inline">Fullscreen</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );

  const activeConfigStatusControl =
    currentPublication?.status === 'published' && currentBinding ? (
      isEditingActiveConfig ? (
        <div
          role="status"
          aria-live="polite"
          className="inline-flex min-h-8 max-w-full items-center gap-1.5 rounded-lg border border-emerald-600/35 bg-emerald-50 px-2.5 text-xs font-semibold text-emerald-800 dark:border-emerald-400/40 dark:bg-emerald-950/60 dark:text-emerald-300"
        >
          <span className="h-2 w-2 rounded-full bg-emerald-500 shrink-0" aria-hidden="true" />
          <span className="truncate">
            Active ({distLabel}): {activeBoundPreset?.title || activePreset?.title || 'Published course'} · v
            {currentPublication.versionNumber}
            {dirty ? ' · Unsaved edits' : ''}
          </span>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => setSelectedPresetId(currentBinding.presetId)}
          title="Switch editor to the active published configuration"
          className="inline-flex min-h-11 lg:min-h-9 max-w-full items-center gap-1.5 rounded-lg border border-emerald-600/40 bg-emerald-50 px-2.5 text-xs font-semibold text-emerald-800 hover:bg-emerald-100 dark:border-emerald-400/40 dark:bg-emerald-950/60 dark:text-emerald-300 dark:hover:bg-emerald-950/80"
        >
          <span className="h-2 w-2 rounded-full bg-emerald-500 shrink-0" aria-hidden="true" />
          <span className="truncate">
            Active ({distLabel}): {activeBoundPreset?.title || 'Published course'} · v
            {currentPublication.versionNumber}
          </span>
          <span className="shrink-0 underline underline-offset-2">View active</span>
        </button>
      )
    ) : currentPublication?.status === 'withdrawn' ? (
      <button
        type="button"
        onClick={() => setActiveTab('publish')}
        className="inline-flex min-h-11 lg:min-h-9 max-w-full items-center gap-1.5 rounded-lg border border-amber-600/35 bg-amber-50 px-2.5 text-xs font-semibold text-amber-900 hover:bg-amber-100 dark:border-amber-400/40 dark:bg-amber-950/60 dark:text-amber-300 dark:hover:bg-amber-950/80"
      >
        <span className="h-2 w-2 rounded-full bg-amber-500 shrink-0" aria-hidden="true" />
        <span className="truncate">
          {distLabel} withdrawn · v{currentPublication.versionNumber}
        </span>
      </button>
    ) : (
      <button
        type="button"
        onClick={() => setActiveTab('publish')}
        className="inline-flex min-h-11 lg:min-h-9 max-w-full items-center gap-1.5 rounded-lg border border-[var(--border-default)] bg-[var(--surface-inset)] px-2.5 text-xs font-semibold text-[var(--text-secondary)] hover:border-red-600/50 hover:text-[var(--text-primary)]"
      >
        <span className="h-2 w-2 rounded-full bg-zinc-400 dark:bg-zinc-500 shrink-0" aria-hidden="true" />
        <span className="truncate">
          No active configuration for {distLabel}
        </span>
      </button>
    );

  const activeContextMarker = markerContextMenu
    ? markers.find((m) => m.id === markerContextMenu.markerId) || null
    : null;
  const activeMovingMarker = movingMarkerId
    ? markers.find((m) => m.id === movingMarkerId) || null
    : null;

  const activeMapAnchoredOverlay = (() => {
    if (!canEditRoute) return null;
    if (pendingPassChoice && hasRoutePath && pendingPassChoice.candidates.length > 1) {
      const targetMarker =
        pendingPassChoice.mode === 'move' && pendingPassChoice.markerId
          ? markers.find((m) => m.id === pendingPassChoice.markerId)
          : null;
      return {
        lat: pendingPassChoice.latitude,
        lon: pendingPassChoice.longitude,
        width: 276,
        height: 112 + pendingPassChoice.candidates.length * 46,
        content: (
          <div
            role="menu"
            aria-label="Choose overlapping route pass"
            className="rounded-xl border border-sky-500/50 bg-[var(--surface-card)] p-2.5 shadow-xl space-y-2 text-xs text-[var(--text-primary)]"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="font-semibold text-[var(--text-primary)]">
                  {pendingPassChoice.mode === 'move'
                    ? `Move ${targetMarker?.name || 'checkpoint'} to pass`
                    : 'Choose route pass'}
                </p>
                <p className="text-[11px] text-[var(--text-secondary)]">
                  Routes overlap here. Pick outbound or return:
                </p>
              </div>
              <button
                type="button"
                aria-label="Close pass picker"
                onClick={() => setPendingPassChoice(null)}
                className="flex min-h-9 min-w-9 shrink-0 items-center justify-center rounded-lg border border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
            <div className="flex flex-col gap-1.5">
              {pendingPassChoice.candidates.map((cand) => (
                <button
                  key={`${cand.passNumber}_${cand.chainageM}`}
                  type="button"
                  role="menuitem"
                  onMouseEnter={() =>
                    handleSelectChainageWithCursor(cand.chainageM, cand.passNumber)
                  }
                  onClick={() => {
                    if (pendingPassChoice.mode === 'move' && pendingPassChoice.markerId) {
                      handleMoveMarkerToCoordinate(
                        pendingPassChoice.markerId,
                        cand.latitude,
                        cand.longitude,
                        cand.passNumber,
                      );
                    } else {
                      handleAddMarkerAtSelection(
                        cand.latitude,
                        cand.longitude,
                        pendingPassChoice.kind || 'timing',
                        cand.passNumber,
                      );
                    }
                    setPendingPassChoice(null);
                  }}
                  className="inline-flex min-h-10 w-full items-center justify-between gap-2 rounded-lg border border-[var(--border-default)] bg-[var(--surface-inset)] px-2.5 text-left font-semibold text-[var(--text-primary)] hover:border-sky-500 hover:bg-sky-500/10"
                >
                  <span className="truncate">{cand.passLabel || `Pass ${cand.passNumber}`}</span>
                  <span className="shrink-0 font-mono text-[11px] text-[var(--text-secondary)]">
                    {(cand.chainageM / 1000).toFixed(2)} km
                  </span>
                </button>
              ))}
            </div>
          </div>
        ),
      };
    }

    if (markerContextMenu && activeContextMarker) {
      const isEndpoint =
        activeContextMarker.kind === 'start' || activeContextMarker.kind === 'finish';
      const contextPassCandidates = !isEndpoint
        ? projectCoordinateToRoute(
            processedRoute,
            activeContextMarker.latitude,
            activeContextMarker.longitude,
          ).candidates
        : [];
      const hasMultiPass = contextPassCandidates.length > 1;
      return {
        lat: activeContextMarker.latitude,
        lon: activeContextMarker.longitude,
        width: 268,
        height:
          markerContextMenu.mode === 'rename'
            ? 196
            : hasMultiPass
              ? 282 + contextPassCandidates.length * 40
              : 252,
        content: (
          <div
            role="menu"
            aria-label="Checkpoint actions"
            className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] p-2.5 shadow-xl space-y-2 text-xs text-[var(--text-primary)]"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="truncate font-semibold text-[var(--text-primary)]">
                  {activeContextMarker.name}
                </p>
                <p className="truncate font-mono text-[11px] text-[var(--text-secondary)]">
                  {(activeContextMarker.chainageM / 1000).toFixed(2)} km · {activeContextMarker.kind}
                  {activeContextMarker.passNumber > 1 ? ` · P${activeContextMarker.passNumber}` : ''}
                </p>
              </div>
              <button
                type="button"
                aria-label="Close checkpoint menu"
                onClick={() => setMarkerContextMenu(null)}
                className="flex min-h-9 min-w-9 shrink-0 items-center justify-center rounded-lg border border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>

            {markerContextMenu.mode !== 'rename' && hasMultiPass && (
              <div className="space-y-1 border-b border-[var(--border-default)] pb-2">
                <p className="text-[11px] font-semibold text-sky-700 dark:text-sky-300">
                  Overlapping route pass
                </p>
                <div className="flex flex-col gap-1">
                  {contextPassCandidates.map((cand) => {
                    const isCurrent = (activeContextMarker.passNumber || 1) === cand.passNumber;
                    return (
                      <button
                        key={`${cand.passNumber}_${cand.chainageM}`}
                        type="button"
                        role="menuitemradio"
                        aria-checked={isCurrent}
                        onClick={() => {
                          handleMoveMarkerToCoordinate(
                            activeContextMarker.id,
                            cand.latitude,
                            cand.longitude,
                            cand.passNumber,
                          );
                          setMarkerContextMenu(null);
                        }}
                        className={`inline-flex min-h-9 w-full items-center justify-between gap-2 rounded-lg border px-2.5 text-left font-semibold ${
                          isCurrent
                            ? 'border-sky-600 bg-sky-600 text-white'
                            : 'border-[var(--border-default)] bg-[var(--surface-inset)] text-[var(--text-primary)] hover:border-sky-500'
                        }`}
                      >
                        <span className="truncate">
                          {cand.passLabel || `Pass ${cand.passNumber}`}
                        </span>
                        <span
                          className={`shrink-0 font-mono text-[11px] ${
                            isCurrent ? 'text-sky-100' : 'text-[var(--text-secondary)]'
                          }`}
                        >
                          {(cand.chainageM / 1000).toFixed(2)} km
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {markerContextMenu.mode === 'rename' ? (
              <form
                className="space-y-2"
                onSubmit={(ev) => {
                  ev.preventDefault();
                  handleRenameMarker(activeContextMarker.id, markerContextMenu.draftName);
                }}
              >
                <label className="block text-[11px] font-semibold text-[var(--text-secondary)]">
                  Checkpoint name
                  <input
                    type="text"
                    autoFocus
                    aria-label="Edit checkpoint name input"
                    value={markerContextMenu.draftName}
                    onChange={(ev) =>
                      setMarkerContextMenu((prev) =>
                        prev ? { ...prev, draftName: ev.target.value } : null,
                      )
                    }
                    onKeyDown={(ev) => {
                      if (ev.key === 'Escape') {
                        ev.preventDefault();
                        ev.stopPropagation();
                        setMarkerContextMenu((prev) =>
                          prev ? { ...prev, mode: 'actions' } : null,
                        );
                      }
                    }}
                    className="mt-1 min-h-10 w-full rounded-lg border border-[var(--border-default)] bg-[var(--surface-inset)] px-2.5 text-xs text-[var(--text-primary)]"
                  />
                </label>
                <div className="flex items-center gap-1.5">
                  <button
                    type="submit"
                    className="min-h-10 flex-1 rounded-lg bg-red-700 px-2.5 font-semibold text-white hover:bg-red-600"
                  >
                    Save name
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setMarkerContextMenu((prev) =>
                        prev ? { ...prev, mode: 'actions' } : null,
                      )
                    }
                    className="min-h-10 rounded-lg border border-[var(--border-default)] bg-[var(--surface-inset)] px-2.5 font-semibold text-[var(--text-primary)]"
                  >
                    Cancel
                  </button>
                </div>
              </form>
            ) : (
              <div className="flex flex-col gap-1.5">
                <button
                  type="button"
                  role="menuitem"
                  onClick={() =>
                    setMarkerContextMenu({
                      markerId: activeContextMarker.id,
                      mode: 'rename',
                      draftName: activeContextMarker.name,
                    })
                  }
                  className="inline-flex min-h-10 w-full items-center gap-2 rounded-lg border border-[var(--border-default)] bg-[var(--surface-inset)] px-2.5 text-left font-semibold text-[var(--text-primary)] hover:border-red-600/50"
                >
                  <Pencil className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>Edit checkpoint name</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMarkerContextMenu(null);
                    setRouteLineMenu(null);
                    setDrawMode('view');
                    setMovingMarkerId(activeContextMarker.id);
                    setStatusNotice(
                      `Click anywhere on the route or map to move ${activeContextMarker.name}. Press Esc to cancel.`,
                    );
                  }}
                  className="inline-flex min-h-10 w-full items-center gap-2 rounded-lg border border-[var(--border-default)] bg-[var(--surface-inset)] px-2.5 text-left font-semibold text-[var(--text-primary)] hover:border-red-600/50"
                >
                  <Move className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>Move checkpoint</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => handleDeleteMarker(activeContextMarker.id)}
                  className="inline-flex min-h-10 w-full items-center gap-2 rounded-lg border border-red-500/40 bg-red-500/10 px-2.5 text-left font-semibold text-red-700 hover:bg-red-500/20 dark:text-red-300"
                >
                  <Trash2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>{isEndpoint ? 'Clear route & gates' : 'Delete checkpoint'}</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setSelectedMarkerId(activeContextMarker.id);
                    setActiveTab('markers');
                    setMarkerContextMenu(null);
                    if (studioFullscreen) setFullscreenInspectorOpen(true);
                    else setMobileInspectorOpen(true);
                  }}
                  className="inline-flex min-h-9 w-full items-center gap-2 rounded-lg border border-[var(--border-default)] bg-[var(--surface-card)] px-2.5 text-left font-semibold text-[var(--text-secondary)] hover:border-red-600/50 hover:text-[var(--text-primary)]"
                >
                  <SlidersHorizontal className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>Open checkpoint details</span>
                </button>
              </div>
            )}
          </div>
        ),
      };
    }

    if (routeLineMenu && hasRoutePath) {
      const hasMultiPass = routeLineMenu.candidates.length > 1;
      const activeCand =
        routeLineMenu.candidates.find((c) => c.passNumber === routeLineMenu.passNumber) ||
        routeLineMenu.candidates[0];
      return {
        lat: routeLineMenu.latitude,
        lon: routeLineMenu.longitude,
        width: 276,
        height: hasMultiPass ? 304 + routeLineMenu.candidates.length * 40 : 274,
        content: (
          <div
            role="menu"
            aria-label="Route line actions"
            className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] p-2.5 shadow-xl space-y-2 text-xs text-[var(--text-primary)]"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="font-semibold text-[var(--text-primary)]">
                  Route at {(routeLineMenu.chainageM / 1000).toFixed(2)} km
                </p>
                <p className="truncate font-mono text-[11px] text-[var(--text-secondary)]">
                  {activeCand?.passLabel && hasMultiPass
                    ? activeCand.passLabel
                    : `${routeLineMenu.latitude.toFixed(5)}, ${routeLineMenu.longitude.toFixed(5)}${
                        routeLineMenu.passNumber > 1 ? ` · Pass ${routeLineMenu.passNumber}` : ''
                      }`}
                </p>
              </div>
              <button
                type="button"
                aria-label="Close route actions menu"
                onClick={() => setRouteLineMenu(null)}
                className="flex min-h-9 min-w-9 shrink-0 items-center justify-center rounded-lg border border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>

            {hasMultiPass && (
              <div className="space-y-1 rounded-lg border border-sky-500/35 bg-sky-500/5 p-1.5">
                <p className="px-1 text-[11px] font-semibold text-sky-700 dark:text-sky-300">
                  Overlapping route: choose pass
                </p>
                <div className="flex flex-col gap-1">
                  {routeLineMenu.candidates.map((cand) => {
                    const isActive = cand.passNumber === routeLineMenu.passNumber;
                    return (
                      <button
                        key={`${cand.passNumber}_${cand.chainageM}`}
                        type="button"
                        role="menuitemradio"
                        aria-checked={isActive}
                        onClick={() => {
                          setRouteLineMenu((prev) =>
                            prev
                              ? {
                                  ...prev,
                                  latitude: cand.latitude,
                                  longitude: cand.longitude,
                                  chainageM: cand.chainageM,
                                  passNumber: cand.passNumber,
                                }
                              : null,
                          );
                          handleSelectChainageWithCursor(cand.chainageM, cand.passNumber);
                        }}
                        className={`inline-flex min-h-9 w-full items-center justify-between gap-2 rounded-lg border px-2 text-left font-semibold ${
                          isActive
                            ? 'border-sky-600 bg-sky-600 text-white'
                            : 'border-[var(--border-default)] bg-[var(--surface-card)] text-[var(--text-primary)] hover:border-sky-500'
                        }`}
                      >
                        <span className="truncate">
                          {cand.passLabel || `Pass ${cand.passNumber}`}
                        </span>
                        <span
                          className={`shrink-0 font-mono text-[11px] ${
                            isActive ? 'text-sky-100' : 'text-[var(--text-secondary)]'
                          }`}
                        >
                          {(cand.chainageM / 1000).toFixed(2)} km
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            <button
              type="button"
              role="menuitem"
              onClick={() => {
                handleAddMarkerAtSelection(
                  routeLineMenu.latitude,
                  routeLineMenu.longitude,
                  'timing',
                  routeLineMenu.passNumber,
                );
                setRouteLineMenu(null);
              }}
              className="inline-flex min-h-10 w-full items-center justify-center gap-1.5 rounded-lg bg-red-700 px-3 font-semibold text-white hover:bg-red-600"
            >
              <MapPin className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Add checkpoint here</span>
            </button>

            <div className="grid grid-cols-3 gap-1">
              {(
                [
                  ['aid', 'Aid'],
                  ['water', 'Water'],
                  ['medical', 'Medical'],
                  ['hazard', 'Hazard'],
                  ['landmark', 'Landmark'],
                ] as const
              ).map(([kind, label]) => (
                <button
                  key={kind}
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    handleAddMarkerAtSelection(
                      routeLineMenu.latitude,
                      routeLineMenu.longitude,
                      kind,
                      routeLineMenu.passNumber,
                    );
                    setRouteLineMenu(null);
                  }}
                  className={`min-h-9 rounded-lg border border-[var(--border-default)] bg-[var(--surface-inset)] px-2 font-semibold whitespace-nowrap text-[var(--text-primary)] hover:border-red-600/50 ${
                    kind === 'landmark' ? 'col-span-2' : ''
                  }`}
                >
                  + {label}
                </button>
              ))}
            </div>

            <div className="border-t border-[var(--border-default)] pt-1.5 flex flex-col gap-1">
              <div className="grid grid-cols-2 gap-1">
                <button
                  type="button"
                  role="menuitem"
                  disabled={roadBusy}
                  onClick={() => {
                    setRouteLineMenu(null);
                    setDrawMode('draw');
                  }}
                  className="inline-flex min-h-9 items-center justify-center gap-1 rounded-lg border border-[var(--border-default)] bg-[var(--surface-inset)] px-2 font-semibold text-[var(--text-primary)] hover:border-red-600/50 disabled:opacity-45"
                >
                  <PenTool className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Extend</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  disabled={roadBusy}
                  onClick={() => {
                    setRouteLineMenu(null);
                    setDrawMode('edit');
                  }}
                  className="inline-flex min-h-9 items-center justify-center gap-1 rounded-lg border border-[var(--border-default)] bg-[var(--surface-inset)] px-2 font-semibold text-[var(--text-primary)] hover:border-red-600/50 disabled:opacity-45"
                >
                  <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Edit vertices</span>
                </button>
              </div>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  const target = routeLineMenu;
                  setRouteLineMenu(null);
                  handleEraseAtCoordinate(target.latitude, target.longitude);
                }}
                className="inline-flex min-h-9 w-full items-center justify-center gap-1.5 rounded-lg border border-red-500/40 bg-red-500/10 px-2.5 font-semibold text-red-700 hover:bg-red-500/20 dark:text-red-300"
              >
                <Eraser className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Erase route here ({eraseRadiusM}m)</span>
              </button>
            </div>
          </div>
        ),
      };
    }

    return null;
  })();

  const movingMarkerTopLeftOverlay = activeMovingMarker ? (
    <div
      role="status"
      aria-live="polite"
      className="flex flex-wrap items-center gap-2 rounded-xl border border-amber-500/50 bg-[var(--surface-card)]/95 px-3 py-2 text-xs font-semibold text-[var(--text-primary)] shadow-md"
    >
      <Move className="h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden="true" />
      <span>Move "{activeMovingMarker.name}": click on the route or map to place it.</span>
      <button
        type="button"
        onClick={() => setMovingMarkerId(null)}
        className="min-h-8 rounded-lg border border-[var(--border-default)] bg-[var(--surface-inset)] px-2 font-semibold text-[var(--text-primary)] hover:border-red-600/50"
      >
        Cancel
      </button>
    </div>
  ) : undefined;

  const studioFeedbackBanners = (
    <>
      {canEditRoute && (routeBufferDraft.pendingRecovery || (!routeBufferDraft.isOnline && dirty)) && (
        <div className={studioFullscreen ? 'shrink-0' : 'shrink-0 mx-2 mt-1.5'}>
          <DraftStatusBanner
            isOnline={routeBufferDraft.isOnline}
            isDirty={dirty}
            lastSavedAt={routeBufferDraft.lastSavedAt}
            hadOmittedLocalBinary={routeBufferDraft.hadOmittedLocalBinary}
            pendingRecovery={routeBufferDraft.pendingRecovery}
            serverNewerConflict={routeBufferDraft.serverNewerConflict}
            otherSavedDrafts={routeBufferDraft.otherSavedDrafts}
            onRestore={(key) => {
              routeBufferDraft.restoreDraft(key);
            }}
            onDiscard={(key) => {
              routeBufferDraft.discardDraft(key);
            }}
            entityNoun="route"
          />
        </div>
      )}

      {statusNotice && (
        <div
          role="status"
          className={`${studioFullscreen ? 'shrink-0' : 'shrink-0 mx-2 mt-1.5'} flex items-center gap-2 rounded-xl border border-emerald-500/35 bg-emerald-500/10 px-3 py-1.5 text-xs font-semibold text-emerald-800 dark:text-emerald-300`}
        >
          <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span className="truncate">{statusNotice}</span>
        </div>
      )}

      {errorNotice && (
        <div
          role="alert"
          className={`${studioFullscreen ? 'shrink-0' : 'shrink-0 mx-2 mt-1.5'} flex flex-wrap items-center justify-between gap-2 rounded-xl border border-red-500/40 bg-red-500/10 px-3 py-1.5 text-xs font-semibold text-red-700 dark:text-red-300`}
        >
          <span className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
            {errorNotice}
          </span>
          <button
            type="button"
            onClick={handleReloadLatestDraft}
            className="min-h-11 rounded-lg border border-red-500/40 px-2.5 font-semibold hover:bg-red-500/10"
          >
            Reload latest draft
          </button>
        </div>
      )}
    </>
  );

  return (
    <div className="flex flex-1 min-h-0 flex-col overflow-hidden bg-[var(--surface-page)]">
      {/* Always-mounted GPX upload input so Upload GPX works from fullscreen and any studio tab */}
      <input
        ref={gpxInputRef}
        type="file"
        accept=".gpx,application/gpx+xml,application/xml,text/xml"
        onChange={(e) => void handleGpxFileChange(e)}
        className="hidden"
      />
      {/* Portal concise Route Studio context into App.tsx header when rendered standalone */}
      {onBackHome &&
        headerCtx?.leftSlotEl &&
        createPortal(
          <div className="flex min-w-0 items-center gap-2">
            <img
              src="/assets/racepulse-gpx-mark-192.png"
              alt=""
              aria-hidden="true"
              width={28}
              height={28}
              className="w-7 h-7 rounded-lg object-contain shrink-0"
            />
            <h1 className="truncate text-sm sm:text-base font-semibold tracking-tight text-white">
              Route Studio
            </h1>
            <span className="hidden md:inline truncate text-xs text-zinc-300">
              {targetRace.name}
            </span>
          </div>,
          headerCtx.leftSlotEl,
        )}

      {onBackHome &&
        headerCtx?.rightSlotEl &&
        onNavigateUrl &&
        createPortal(
          <a
            href="/routes"
            onClick={(e) => {
              e.preventDefault();
              onNavigateUrl('/routes');
            }}
            className="inline-flex min-h-11 items-center rounded-lg border border-white/15 bg-white/10 px-2.5 text-xs font-semibold text-white hover:border-red-400/60"
          >
            Public Explorer
          </a>,
          headerCtx.rightSlotEl,
        )}

      {/* Compact Top Studio Command Bar & Slim Section Tabs */}
      <div className={`shrink-0 border-b border-[var(--border-default)] ${!onBackHome ? 'border-t lg:border-t-0' : ''} bg-[var(--surface-card)] px-2.5 py-1.5`}>
        {/* Desktop Top Bar & Section Tabs */}
        <div className="hidden lg:block space-y-1.5">
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <div className="flex flex-wrap items-center gap-1.5 min-w-0">
              {!onBackHome && (
                <div className="inline-flex items-center gap-2 mr-1">
                  <img
                    src="/assets/racepulse-gpx-mark-192.png"
                    alt=""
                    aria-hidden="true"
                    width={32}
                    height={32}
                    className="w-8 h-8 rounded-lg object-contain shrink-0"
                  />
                  <h1 className="text-sm sm:text-base font-semibold font-display text-[var(--text-primary)] tracking-tight">
                    Route Studio
                  </h1>
                </div>
              )}
              <div className="inline-flex items-center">
                <label htmlFor="route-studio-race-select" className="sr-only">
                  Select existing race
                </label>
                <Select
                  id="route-studio-race-select"
                  aria-label="Select existing race"
                  value={targetRace.id}
                  onChange={setTargetRaceId}
                  searchable={allRaces.length >= 6}
                  searchPlaceholder="Filter existing races..."
                  surface="inset"
                  size="sm"
                  className="w-auto min-w-[150px] sm:min-w-[180px]"
                  triggerClassName="min-h-11 lg:min-h-9 text-xs"
                  options={allRaces.map((r) => ({
                    value: r.id,
                    label: `${r.name} (${r.date})`,
                  }))}
                />
              </div>
              <div className="inline-flex items-center">
                <label htmlFor="route-studio-distance-select" className="sr-only">
                  Select race distance
                </label>
                <Select
                  id="route-studio-distance-select"
                  aria-label="Select race distance"
                  value={targetDistanceId}
                  onChange={setTargetDistanceId}
                  surface="inset"
                  size="sm"
                  className="w-auto min-w-[115px]"
                  minMenuWidth={240}
                  triggerClassName="min-h-11 lg:min-h-9 text-xs"
                  options={buildDistanceOptions(false)}
                />
              </div>
              <div className="inline-flex items-center max-w-full">
                <label htmlFor="route-studio-preset-select" className="sr-only">
                  Select route preset
                </label>
                <Select
                  id="route-studio-preset-select"
                  aria-label="Select route preset"
                  value={selectedPresetId}
                  onChange={(val) => {
                    if (!val) {
                      resetWorkspaceToEmpty();
                    } else {
                      setSelectedPresetId(val);
                    }
                  }}
                  searchable={presetList.length >= 6}
                  searchPlaceholder="Filter route presets..."
                  surface="inset"
                  size="sm"
                  className="w-auto min-w-[190px] max-w-[300px]"
                  minMenuWidth={320}
                  triggerClassName="min-h-11 lg:min-h-9 text-xs"
                  options={[
                    ...(!selectedPresetId || presetList.length === 0
                      ? [
                          {
                            value: '',
                            label: 'Unconfigured (Empty)',
                            sublabel: 'No route configuration selected',
                            badge: 'Not active',
                            badgeTone: 'neutral' as const,
                          },
                        ]
                      : []),
                    ...presetList.map((p) => {
                      const cfg = describePresetConfigStatus(p, store, targetRace.id, targetDistanceId);
                      return {
                        value: p.id,
                        label: p.title,
                        sublabel: cfg.sublabel,
                        badge: cfg.badge,
                        badgeTone: cfg.badgeTone,
                        accentDot: cfg.accentDot,
                      };
                    }),
                  ]}
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                hidden={!canCreateRoute}
                onClick={handleNewPreset}
                title="New variant"
                className="hidden md:inline-flex min-h-11 lg:min-h-9 items-center gap-1 rounded-lg border border-[var(--border-default)] bg-[var(--surface-inset)] px-2.5 text-xs font-semibold text-[var(--text-primary)] hover:border-red-600/50"
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                New
              </button>
              <button
                type="button"
                hidden={!canCreateRoute}
                disabled={!activePreset}
                onClick={handleDuplicatePreset}
                title="Duplicate"
                className="hidden md:inline-flex min-h-11 lg:min-h-9 items-center gap-1 rounded-lg border border-[var(--border-default)] bg-[var(--surface-inset)] px-2.5 text-xs font-semibold text-[var(--text-primary)] hover:border-red-600/50 disabled:opacity-45 disabled:cursor-not-allowed"
              >
                <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                Dup
              </button>
              {activePreset && (
                <button
                  type="button"
                  hidden={!canArchiveRoute}
                  onClick={() =>
                    archivePresetCommand({
                      actorUid: profile.uid,
                      actorName: profile.displayName || profile.email,
                      presetId: activePreset.id,
                      archived: !activePreset.archived,
                    })
                  }
                  title={activePreset.archived ? 'Restore' : 'Archive'}
                  className="hidden xl:inline-flex min-h-11 lg:min-h-9 items-center gap-1 rounded-lg border border-[var(--border-default)] bg-[var(--surface-inset)] px-2.5 text-xs font-semibold text-[var(--text-primary)] hover:border-red-600/50"
                >
                  <Archive className="h-3.5 w-3.5" aria-hidden="true" />
                  {activePreset.archived ? 'Restore' : 'Archive'}
                </button>
              )}
              <button
                type="button"
                disabled={!canEditRoute}
                onClick={handleSaveDraft}
                className="hidden sm:inline-flex min-h-11 lg:min-h-9 items-center gap-1 rounded-lg border border-[var(--border-default)] bg-[var(--surface-inset)] px-3 text-xs font-semibold text-[var(--text-primary)] hover:border-red-600/50 disabled:opacity-45 disabled:cursor-not-allowed"
              >
                <Save className="h-3.5 w-3.5" aria-hidden="true" />
                Save {dirty ? '*' : ''}
              </button>
              <button
                type="button"
                disabled={!canPublishRoute || !canAssignRoute}
                onClick={handleQuickAttachAndPublish}
                className="inline-flex min-h-11 items-center gap-1 rounded-lg bg-red-700 px-3 text-xs font-semibold text-white hover:bg-red-600 disabled:opacity-45 disabled:cursor-not-allowed"
              >
                <Flag className="h-3.5 w-3.5" aria-hidden="true" />
                Attach &amp; Publish
              </button>
            </div>
          </div>

          <div className="flex items-center justify-between gap-2 border-t border-[var(--border-default)] pt-1.5">
            <div
              role="tablist"
              aria-label="Route Studio sections"
              className="flex flex-nowrap items-center gap-1 overflow-x-auto racepulse-horizontal-scroll"
            >
              {(
                [
                  ['course', 'Course, GPS & Paint', Layers],
                  ['markers', `Checkpoints (${markers.length})`, MapPin],
                  ['photos', 'Photo Landmarks', Camera],
                  ['analytics', 'Intel', Activity],
                  ['versions', 'Versions', History],
                  ['publish', 'Publish & Bind', Flag],
                ] as const
              ).map(([id, label, Icon]) => (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={activeTab === id}
                  onClick={() => setActiveTab(id)}
                  className="relative inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-t-lg border border-transparent px-2.5 text-xs font-semibold text-[var(--text-secondary)] transition hover:text-[var(--text-primary)] aria-selected:bg-orange-600/15 aria-selected:text-orange-700 dark:aria-selected:text-orange-400 aria-selected:after:content-[''] aria-selected:after:absolute aria-selected:after:inset-x-0 aria-selected:after:bottom-0 aria-selected:after:border-b-2 aria-selected:after:border-orange-500"
                >
                  <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{label}</span>
                </button>
              ))}
            </div>
            <div className="shrink-0 min-w-0 max-w-[340px]">
              {activeConfigStatusControl}
            </div>
          </div>
        </div>

        {/* Mobile Compact Collapsible Command Bar */}
        <div className="lg:hidden">
          {!onBackHome && <h1 className="sr-only lg:hidden">Route Studio</h1>}
          <div className="flex items-center gap-2">
            <button
              type="button"
              aria-expanded={mobileControlsOpen}
              aria-controls="route-studio-mobile-controls"
              onClick={() => setMobileControlsOpen((open) => !open)}
              className="flex-1 min-w-0 min-h-11 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] px-2.5 py-1.5 text-left flex items-center justify-between gap-2 hover:border-red-600/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600"
            >
              <span className="min-w-0 flex-1">
                <span className="block truncate text-xs font-semibold text-[var(--text-primary)]">
                  {targetRace.name} &middot; {distLabel}
                </span>
                <span className="mt-0.5 flex items-center gap-1.5 text-[11px] text-[var(--text-secondary)]">
                  <span
                    className={`h-1.5 w-1.5 rounded-full shrink-0 ${
                      currentPublication?.status === 'published' && currentBinding
                        ? 'bg-emerald-500'
                        : currentPublication?.status === 'withdrawn'
                          ? 'bg-amber-500'
                          : 'bg-zinc-400 dark:bg-zinc-500'
                    }`}
                    aria-hidden="true"
                  />
                  <span className="truncate">
                    {activePreset ? activePreset.title : 'Unconfigured (Empty)'}
                  </span>
                </span>
              </span>
              <ChevronDown
                className={`h-4 w-4 shrink-0 text-[var(--text-secondary)] transition-transform duration-150 ${
                  mobileControlsOpen ? 'rotate-180' : ''
                }`}
                aria-hidden="true"
              />
            </button>
            <button
              type="button"
              disabled={!canPublishRoute || !canAssignRoute}
              onClick={handleQuickAttachAndPublish}
              className="inline-flex min-h-11 shrink-0 items-center gap-1 rounded-xl bg-red-700 px-3 text-xs font-semibold text-white hover:bg-red-600 disabled:opacity-45 disabled:cursor-not-allowed"
            >
              <Flag className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="sm:hidden">Publish</span>
              <span className="hidden sm:inline">Attach &amp; Publish</span>
            </button>
          </div>

          {mobileControlsOpen && (
            <div
              id="route-studio-mobile-controls"
              className="mt-2 pt-2 border-t border-[var(--border-default)] space-y-2"
            >
              <div>
                <label htmlFor="route-studio-race-select-mobile" className="sr-only">
                  Select existing race
                </label>
                <Select
                  id="route-studio-race-select-mobile"
                  aria-label="Select existing race"
                  value={targetRace.id}
                  onChange={setTargetRaceId}
                  searchable={allRaces.length >= 6}
                  searchPlaceholder="Filter existing races..."
                  surface="inset"
                  size="sm"
                  className="w-full"
                  triggerClassName="min-h-11 text-xs"
                  options={allRaces.map((r) => ({
                    value: r.id,
                    label: `${r.name} (${r.date})`,
                  }))}
                />
              </div>

              <div className="grid grid-cols-1 min-[380px]:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)] gap-2">
                <div>
                  <label htmlFor="route-studio-distance-select-mobile" className="sr-only">
                    Select race distance
                  </label>
                  <Select
                    id="route-studio-distance-select-mobile"
                    aria-label="Select race distance"
                    value={targetDistanceId}
                    onChange={setTargetDistanceId}
                    surface="inset"
                    size="sm"
                    className="w-full"
                    minMenuWidth={240}
                    triggerClassName="min-h-11 text-xs"
                    options={buildDistanceOptions(false)}
                  />
                </div>
                <div>
                  <label htmlFor="route-studio-preset-select-mobile" className="sr-only">
                    Select route preset
                  </label>
                  <Select
                    id="route-studio-preset-select-mobile"
                    aria-label="Select route preset"
                    value={selectedPresetId}
                    onChange={(val) => {
                      if (!val) {
                        resetWorkspaceToEmpty();
                      } else {
                        setSelectedPresetId(val);
                      }
                    }}
                    searchable={presetList.length >= 6}
                    searchPlaceholder="Filter route presets..."
                    surface="inset"
                    size="sm"
                    className="w-full"
                    minMenuWidth={280}
                    triggerClassName="min-h-11 text-xs"
                    options={[
                      ...(!selectedPresetId || presetList.length === 0
                        ? [
                            {
                              value: '',
                              label: 'Unconfigured (Empty)',
                              sublabel: 'No route configuration selected',
                              badge: 'Not active',
                              badgeTone: 'neutral' as const,
                            },
                          ]
                        : []),
                      ...presetList.map((p) => {
                        const cfg = describePresetConfigStatus(p, store, targetRace.id, targetDistanceId);
                        return {
                          value: p.id,
                          label: p.title,
                          sublabel: cfg.sublabel,
                          badge: cfg.badge,
                          badgeTone: cfg.badgeTone,
                          accentDot: cfg.accentDot,
                        };
                      }),
                    ]}
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0 flex-1">{activeConfigStatusControl}</div>
                {canCreateRoute && (
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={handleNewPreset}
                      title="New variant"
                      className="inline-flex min-h-11 items-center gap-1 rounded-lg border border-[var(--border-default)] bg-[var(--surface-inset)] px-2.5 text-xs font-semibold text-[var(--text-primary)] hover:border-red-600/50"
                    >
                      <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                      New
                    </button>
                    <button
                      type="button"
                      disabled={!activePreset}
                      onClick={handleDuplicatePreset}
                      title="Duplicate"
                      className="inline-flex min-h-11 items-center gap-1 rounded-lg border border-[var(--border-default)] bg-[var(--surface-inset)] px-2.5 text-xs font-semibold text-[var(--text-primary)] hover:border-red-600/50 disabled:opacity-45 disabled:cursor-not-allowed"
                    >
                      <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                      Dup
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      {!studioFullscreen && studioFeedbackBanners}

      {/* Synchronized Workspace visible in Course, Checkpoints, Photos, Intelligence tabs */}
      {activeTab !== 'versions' && activeTab !== 'publish' && selection && (
        <div
          data-studio-fullscreen={studioFullscreen ? 'true' : 'false'}
          className={
            studioFullscreen
              ? `fixed inset-0 z-50 h-screen h-dvh w-full overflow-hidden overscroll-contain bg-[var(--surface-page)] flex flex-col pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)] ${
                  fullscreenInspectorOpen
                    ? 'lg:grid lg:grid-cols-[minmax(0,1fr)_364px] lg:grid-rows-[minmax(0,1fr)]'
                    : ''
                }`
              : `flex flex-1 min-h-0 flex-col overflow-y-auto overflow-x-hidden overscroll-y-contain ${
                  desktopInspectorOpen
                    ? 'lg:grid lg:grid-cols-[minmax(0,1fr)_356px] lg:grid-rows-[minmax(0,1fr)]'
                    : 'lg:grid lg:grid-cols-[minmax(0,1fr)] lg:grid-rows-[minmax(0,1fr)]'
                }`
          }
        >
          <div
            className={
              studioFullscreen
                ? 'flex flex-1 min-h-0 min-w-0 flex-col gap-2 p-2 sm:p-2.5 overflow-hidden'
                : 'flex flex-1 min-h-fit lg:min-h-0 flex-col gap-2 p-2 lg:overflow-hidden'
            }
          >
            {studioContextualBar}
            {studioFullscreen && studioFeedbackBanners}
            {(drawMode === 'draw' ||
              (hasRoutePath &&
                geometry.segments[0]?.points[0] &&
                geometry.segments.at(-1)?.points.at(-1) &&
                distanceBetween(
                  geometry.segments[0].points[0],
                  geometry.segments.at(-1)!.points.at(-1)!,
                ) <= 5)) && (
              <div className="shrink-0 flex flex-wrap items-center gap-2 rounded-lg border border-[var(--border-default)] bg-[var(--surface-card)] px-2.5 py-1.5 text-xs">
                {drawMode === 'draw' && (
                  <>
                    <button
                      type="button"
                      onClick={() => setDrawMode('view')}
                      className="min-h-8 rounded-lg bg-orange-600 px-2.5 font-semibold text-white hover:bg-orange-500 shrink-0"
                    >
                      Done drawing
                    </button>
                    <span role="status" className="text-[var(--text-secondary)]">
                      {roadBusy
                        ? 'Finding pedestrian route...'
                        : 'Click map points to extend along roads/trails. Press Esc when finished.'}
                    </span>
                  </>
                )}
                {hasRoutePath &&
                  geometry.segments[0]?.points[0] &&
                  geometry.segments.at(-1)?.points.at(-1) &&
                  distanceBetween(
                    geometry.segments[0].points[0],
                    geometry.segments.at(-1)!.points.at(-1)!,
                  ) <= 5 && (
                    <button
                      type="button"
                      disabled={!canEditRoute || roadBusy}
                      onClick={handleRepeatLoop}
                      className="min-h-8 rounded-lg border border-[var(--border-default)] bg-[var(--surface-inset)] px-2.5 font-semibold text-[var(--text-primary)] hover:border-orange-500/60 disabled:opacity-50 shrink-0"
                    >
                      Repeat closed course
                    </button>
                  )}
              </div>
            )}

            <div
              className={
                studioFullscreen
                  ? 'flex flex-1 min-h-0 min-w-0 flex-col gap-2 lg:flex-row'
                  : 'flex flex-1 min-h-[360px] lg:min-h-0 min-w-0 flex-col gap-2 lg:flex-row'
              }
            >
              {/* Labeled Vertical Tool & Course Ops Dock (desktop) / Compact Scrollable Dock (mobile) */}
              <aside
                ref={toolRailRef}
                role="toolbar"
                aria-orientation="vertical"
                aria-label="Quick trail tool dock"
                {...({ focusgroup: 'toolbar wrap block' } as Record<string, string>)}
                onKeyDown={(ev) => handleToolbarKeyDown(ev, 'vertical')}
                className="rp-route-tool-rail flex min-h-0 min-w-0 shrink-0 flex-row items-center gap-1 overflow-x-auto racepulse-horizontal-scroll rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] p-1.5 lg:w-[152px] lg:flex-col lg:items-stretch lg:overflow-x-hidden lg:overflow-y-auto"
              >
                <span className="hidden lg:block px-1 pt-0.5 pb-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                  Tools
                </span>
                {(
                  [
                    ['view', Hand, 'V', 'Select / Pan', 'Inspect (V)'],
                    ['draw', PenTool, 'P', 'Draw Route', 'Follow Road (P)'],
                    ['paint', Paintbrush, 'B', 'Paint Trail', 'Paint Trail (B)'],
                    ['edit', SlidersHorizontal, 'A', 'Edit Vertices', 'Edit Vertices (A)'],
                    ['erase', Eraser, 'E', 'Erase Route', 'Erase (E)'],
                    ['place-marker', MapPin, 'M', 'Checkpoint', 'Add Checkpoint (M)'],
                    ['set-start', Crosshair, 'S', 'Start Point', 'Start Point (S)'],
                  ] as const
                ).map(([mode, Icon, keyHint, shortLabel, fullTitle]) => {
                  const isActive = drawMode === mode;
                  const isErase = mode === 'erase';
                  return (
                    <button
                      key={mode}
                      type="button"
                      aria-label={`Tool shortcut: ${fullTitle}`}
                      title={fullTitle}
                      aria-pressed={isActive}
                      disabled={mode !== 'view' && !canEditRoute}
                      onClick={() => {
                        setDrawMode(mode === 'place-marker' && drawMode === mode ? 'view' : mode);
                        if (mode === 'paint' || mode === 'draw' || mode === 'erase') {
                          setTrailOption('draw');
                        }
                      }}
                      className={`inline-flex min-h-10 lg:min-h-8 shrink-0 items-center justify-center lg:justify-start gap-1.5 rounded-lg border px-2.5 lg:px-2 text-xs font-semibold whitespace-nowrap transition disabled:opacity-45 ${
                        isActive
                          ? isErase
                            ? 'border-red-600 bg-red-700 text-white'
                            : 'border-orange-500 bg-orange-600 text-white'
                          : 'border-[var(--border-default)] bg-[var(--surface-inset)] text-[var(--text-primary)] hover:border-orange-500/60'
                      }`}
                    >
                      <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      <span className="hidden lg:inline font-mono text-[10px] opacity-80">[{keyHint}]</span>
                      <span className="truncate">{shortLabel}</span>
                    </button>
                  );
                })}

                {drawMode === 'erase' && (
                  <div
                    role="group"
                    aria-label="Eraser radius presets"
                    className="flex shrink-0 items-center gap-1 lg:grid lg:grid-cols-2 lg:pt-1"
                  >
                    {[15, 25, 50, 100].map((r) => (
                      <button
                        key={r}
                        type="button"
                        aria-pressed={eraseRadiusM === r}
                        onClick={() => setEraseRadiusM(r)}
                        className={`min-h-9 lg:min-h-7 rounded-md border px-1.5 font-mono text-[11px] font-semibold shrink-0 ${
                          eraseRadiusM === r
                            ? 'border-red-600 bg-red-700 text-white'
                            : 'border-[var(--border-default)] bg-[var(--surface-inset)] text-[var(--text-primary)] hover:border-red-500/60'
                        }`}
                      >
                        {r}m
                      </button>
                    ))}
                  </div>
                )}

                {(drawMode === 'paint' || drawMode === 'draw') && (
                  <div
                    role="group"
                    aria-label="Paint step presets"
                    className="flex shrink-0 items-center gap-1 lg:grid lg:grid-cols-3 lg:pt-1"
                  >
                    {[5, 12, 25].map((s) => (
                      <button
                        key={s}
                        type="button"
                        aria-pressed={paintSpacingM === s}
                        onClick={() => setPaintSpacingM(s)}
                        className={`min-h-9 lg:min-h-7 rounded-md border px-1 font-mono text-[11px] font-semibold shrink-0 ${
                          paintSpacingM === s
                            ? 'border-orange-500 bg-orange-600 text-white'
                            : 'border-[var(--border-default)] bg-[var(--surface-inset)] text-[var(--text-primary)] hover:border-orange-500/60'
                        }`}
                      >
                        {s}m
                      </button>
                    ))}
                  </div>
                )}

                <div
                  role="separator"
                  aria-orientation="horizontal"
                  className="hidden lg:block my-1 h-px w-full border-t border-[var(--border-default)]"
                />
                <span className="hidden lg:block px-1 pb-0.5 text-[10px] font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                  Course Ops
                </span>

                <button
                  type="button"
                  disabled={!canEditRoute || !hasRoutePath}
                  onClick={() => void handleSampleElevation()}
                  title="Sample terrain elevation for route points"
                  className="inline-flex min-h-10 lg:min-h-8 shrink-0 items-center justify-center lg:justify-start gap-1.5 rounded-lg border border-[var(--border-default)] bg-[var(--surface-inset)] px-2.5 lg:px-2 text-xs font-semibold text-[var(--text-primary)] hover:border-orange-500/60 disabled:opacity-40 whitespace-nowrap"
                >
                  <Mountain className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>Fill DEM</span>
                </button>
                <button
                  type="button"
                  disabled={!canEditRoute || !hasRoutePath}
                  onClick={handleSmoothTrail}
                  title="Smooth route corners (Chaikin)"
                  className="inline-flex min-h-10 lg:min-h-8 shrink-0 items-center justify-center lg:justify-start gap-1.5 rounded-lg border border-[var(--border-default)] bg-[var(--surface-inset)] px-2.5 lg:px-2 text-xs font-semibold text-[var(--text-primary)] hover:border-orange-500/60 disabled:opacity-40 whitespace-nowrap"
                >
                  <span>Smooth</span>
                </button>
                <button
                  type="button"
                  disabled={!hasRoutePath}
                  onClick={handleReverseCourse}
                  title="Reverse route direction"
                  className="inline-flex min-h-10 lg:min-h-8 shrink-0 items-center justify-center lg:justify-start gap-1.5 rounded-lg border border-[var(--border-default)] bg-[var(--surface-inset)] px-2.5 lg:px-2 text-xs font-semibold text-[var(--text-primary)] hover:border-orange-500/60 disabled:opacity-40 whitespace-nowrap"
                >
                  <ArrowLeftRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>Reverse</span>
                </button>
                <button
                  type="button"
                  disabled={!canEditRoute || !hasRoutePath}
                  onClick={handleMirrorOutAndBack}
                  title="Mirror course into Out & Back"
                  className="inline-flex min-h-10 lg:min-h-8 shrink-0 items-center justify-center lg:justify-start gap-1.5 rounded-lg border border-[var(--border-default)] bg-[var(--surface-inset)] px-2.5 lg:px-2 text-xs font-semibold text-[var(--text-primary)] hover:border-orange-500/60 disabled:opacity-40 whitespace-nowrap"
                >
                  <span>Out &amp; Back</span>
                </button>
                <button
                  type="button"
                  disabled={!canEditRoute || roadBusy || !hasRoutePath}
                  onClick={handleCloseLoop}
                  title="Close route loop back to Start"
                  className="inline-flex min-h-10 lg:min-h-8 shrink-0 items-center justify-center lg:justify-start gap-1.5 rounded-lg border border-[var(--border-default)] bg-[var(--surface-inset)] px-2.5 lg:px-2 text-xs font-semibold text-[var(--text-primary)] hover:border-orange-500/60 disabled:opacity-40 whitespace-nowrap"
                >
                  <span>Close Loop</span>
                </button>
                <button
                  type="button"
                  disabled={!canEditRoute || !hasRoutePath}
                  onClick={handleGenerateSplitMarkers}
                  title="Generate automatic 1 km split checkpoints"
                  className="inline-flex min-h-10 lg:min-h-8 shrink-0 items-center justify-center lg:justify-start gap-1.5 rounded-lg border border-[var(--border-default)] bg-[var(--surface-inset)] px-2.5 lg:px-2 text-xs font-semibold text-[var(--text-primary)] hover:border-orange-500/60 disabled:opacity-40 whitespace-nowrap"
                >
                  <span>Auto 1K</span>
                </button>
                {gpsState.status !== 'tracking' ? (
                  <button
                    type="button"
                    onClick={() => {
                      setTrailOption('gps');
                      handleStartGpsTracking();
                    }}
                    title="Start live GPS trail recording"
                    className="inline-flex min-h-10 lg:min-h-8 shrink-0 items-center justify-center lg:justify-start gap-1.5 rounded-lg border border-[var(--border-default)] bg-[var(--surface-inset)] px-2.5 lg:px-2 text-xs font-semibold text-[var(--text-primary)] hover:border-orange-500/60 whitespace-nowrap"
                  >
                    <Play className="h-3.5 w-3.5 shrink-0 text-orange-500" aria-hidden="true" />
                    <span>Track GPS</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={handleStopGpsTracking}
                    title="Pause live GPS recording"
                    className="inline-flex min-h-10 lg:min-h-8 shrink-0 items-center justify-center lg:justify-start gap-1.5 rounded-lg border border-amber-500/60 bg-amber-500/15 px-2.5 lg:px-2 text-xs font-semibold text-amber-800 dark:text-amber-300 whitespace-nowrap"
                  >
                    <Square className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span>Pause GPS</span>
                  </button>
                )}
                <button
                  type="button"
                  aria-label="Tool shortcut: Clear canvas"
                  title="Clear course canvas"
                  disabled={!canEditRoute || (isCanvasEmpty && markers.length === 0 && Boolean(geometry.isStartPointRemoved))}
                  onClick={handleClearCanvas}
                  className="inline-flex min-h-10 lg:min-h-8 shrink-0 items-center justify-center lg:justify-start gap-1.5 rounded-lg border border-[var(--border-default)] bg-[var(--surface-inset)] px-2.5 lg:px-2 text-xs font-semibold text-red-700 hover:border-red-500/60 dark:text-red-400 disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap"
                >
                  <Trash2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>Clear</span>
                </button>
              </aside>

              <div
                className={
                  studioFullscreen
                    ? 'relative min-w-0 flex-1 min-h-0 overflow-hidden rounded-xl border border-[var(--border-default)]'
                    : 'relative min-w-0 flex-1 min-h-[300px] lg:min-h-0 overflow-hidden rounded-xl border border-[var(--border-default)]'
                }
              >
                <div className="absolute inset-0">
                  <RouteMapCanvas
                  route={processedRoute}
                  routeIdentityKey={`${targetRace.id}:${targetDistanceId}:${selectedPresetId || 'empty'}:${importFitNonce}`}
                  markers={markers}
                  selection={selection}
                  selectedMarkerId={selectedMarkerId}
                  theme={detectedTheme}
                  basemapStyle={activeBasemapStyle}
                  onBasemapStyleChange={(nextStyle) => setCustomBasemap(nextStyle)}
                  showMarkerLabels={showMarkerLabels}
                  colorMode={colorMode}
                  editable={canEditRoute}
                  drawMode={drawMode}
                  eraseRadiusM={eraseRadiusM}
                  paintSpacingM={paintSpacingM}
                  mapPanLocked={mapPanLocked}
                  cursorVisible={startDotVisible}
                  isFullscreen={studioFullscreen}
                  fullscreenContainerManaged
                  onToggleFullscreen={() => handleToggleFullscreen()}
                  hideHud
                  flyToTrigger={flyToTrigger}
                  locateStatus={gpsState.status === 'tracking' ? 'active' : 'idle'}
                  onLocateMe={handleStartGpsTracking}
                  onCenterOnUser={handleCenterOnGps}
                  onCameraMove={(lat, lon) => {
                    currentMapCenterRef.current = { lat, lon };
                  }}
                  gpsLivePosition={
                    latestGpsFix
                      ? {
                          lat: latestGpsFix.latitude,
                          lon: latestGpsFix.longitude,
                          accuracyM: latestGpsFix.accuracyM,
                          headingDeg: latestGpsFix.headingDeg ?? null,
                        }
                      : null
                  }
                  gpsBreadcrumbPoints={gpsState.acceptedPoints.map((pt) => ({
                    lat: pt.lat,
                    lon: pt.lon,
                  }))}
                  heightClassName="h-full"
                  topLeftOverlay={movingMarkerTopLeftOverlay}
                  anchoredOverlay={activeMapAnchoredOverlay}
                  moveMarkerTargetName={activeMovingMarker?.name ?? null}
                  onSelectChainage={handleSelectChainageWithCursor}
                  onSelectMarker={(m) => {
                    setRouteLineMenu(null);
                    setPendingPassChoice(null);
                    setSelectedMarkerId(m.id);
                    handleSelectChainageWithCursor(m.chainageM, m.passNumber);
                  }}
                  onMarkerContextMenu={(m) => {
                    if (!canEditRoute) return;
                    setMovingMarkerId(null);
                    setRouteLineMenu(null);
                    setPendingPassChoice(null);
                    setSelectedMarkerId(m.id);
                    setMarkerContextMenu({
                      markerId: m.id,
                      mode: 'actions',
                      draftName: m.name,
                    });
                  }}
                  onRouteLineClick={(hit) => {
                    if (!canEditRoute) return;
                    setMarkerContextMenu(null);
                    setPendingPassChoice(null);
                    setRouteLineMenu({
                      latitude: hit.latitude,
                      longitude: hit.longitude,
                      chainageM: hit.chainageM,
                      passNumber: hit.passNumber,
                      candidates: hit.candidates,
                    });
                  }}
                  onEmptyMapClick={() => {
                    setRouteLineMenu(null);
                    setMarkerContextMenu(null);
                    setPendingPassChoice(null);
                  }}
                  onMapClickCoordinate={(lat, lon, proj) => {
                    if (movingMarkerId && canEditRoute) {
                      const targetMarker = markers.find((m) => m.id === movingMarkerId);
                      const isEndpoint =
                        targetMarker?.kind === 'start' || targetMarker?.kind === 'finish';
                      if (!isEndpoint && proj.candidates.length > 1) {
                        setRouteLineMenu(null);
                        setMarkerContextMenu(null);
                        setPendingPassChoice({
                          mode: 'move',
                          latitude: lat,
                          longitude: lon,
                          markerId: movingMarkerId,
                          candidates: proj.candidates,
                        });
                        return;
                      }
                      handleMoveMarkerToCoordinate(movingMarkerId, lat, lon, proj.passNumber);
                      return;
                    }
                    if (drawMode === 'draw') {
                      roadLinesRef.current = proj.roadLines || [];
                      void handleDrawRoadPoint(lat, lon, false, roadLinesRef.current, proj.roadSnapToleranceM);
                    } else if (drawMode === 'place-marker') {
                      const nextKind: RouteMarkerKind = activeTab === 'photos' ? 'landmark' : 'timing';
                      if (proj.candidates.length > 1) {
                        setRouteLineMenu(null);
                        setMarkerContextMenu(null);
                        setPendingPassChoice({
                          mode: 'add',
                          latitude: lat,
                          longitude: lon,
                          kind: nextKind,
                          candidates: proj.candidates,
                        });
                        return;
                      }
                      handleAddMarkerAtSelection(lat, lon, nextKind, proj.passNumber);
                    } else if (trailOption === 'gps' && gpsState.status === 'tracking') {
                      handleSetGpsLocation(lat, lon);
                    } else if (hasRoutePath) {
                      handleSelectChainageWithCursor(proj.chainageM, proj.passNumber);
                    }
                  }}
                  onPlaceStartPoint={handlePlaceStartPoint}
                  onRemoveStartPoint={handleRemoveStartPoint}
                  onRequestStartPointMode={() => setDrawMode('set-start')}
                  onPaintStrokeCommit={handlePaintStrokeCommit}
                  onEraseAtCoordinate={handleEraseAtCoordinate}
                  onDrawnSegmentsChange={(drawnSegs) => {
                    const keepSegs = geometry.segments.filter(
                      (s) => s.sourceKind === 'gpx' || s.sourceKind === 'gps-tracked',
                    );
                    const elevatedDrawnSegs = densifyAndElevateDrawnSegments(drawnSegs);
                    const nextSegments = [...keepSegs, ...elevatedDrawnSegs];
                    if (nextSegments.length === 0) return;
                    const hasMultiple = new Set(nextSegments.map((s) => s.sourceKind)).size > 1;
                    const nextGeom: CanonicalRouteGeometry = {
                      version: 1,
                      sourceKind: hasMultiple ? 'mixed' : 'drawn',
                      segments: nextSegments,
                    };
                    const reprocessed = processCanonicalGeometry(nextGeom);
                    pushHistory(nextGeom, reanchorMarkersForRoute(reprocessed, markers));
                  }}
                />
                </div>
              </div>
            </div>

            {effectiveElevationOpen && (
              <div className={studioFullscreen ? 'shrink-0' : 'hidden sm:block shrink-0'}>
                <RouteElevationProfile
                  route={processedRoute}
                  selectedChainageM={selection.chainageM}
                  onSelectChainage={handleSelectChainageWithCursor}
                  markers={markers}
                  selectedMarkerId={selectedMarkerId}
                  onSelectMarker={(m) => setSelectedMarkerId(m.id)}
                  compact
                />
              </div>
            )}
          </div>

          {/* Right Inspector Rail (Desktop collapsible docked pane; Mobile/Fullscreen toggleable tools panel) */}
          <aside
            aria-label="Route Studio inspector"
            className={
              studioFullscreen
                ? fullscreenInspectorOpen
                  ? 'fixed inset-0 z-[60] flex flex-col bg-[var(--surface-card)] p-3 pt-[max(0.75rem,env(safe-area-inset-top))] pb-[max(0.75rem,env(safe-area-inset-bottom))] overscroll-contain lg:static lg:inset-auto lg:z-auto lg:min-h-0 lg:border-l lg:border-[var(--border-default)] lg:p-0'
                  : 'hidden'
                : mobileInspectorOpen
                  ? 'fixed inset-0 z-50 flex flex-col bg-[var(--surface-card)] p-3 lg:static lg:inset-auto lg:z-auto lg:min-h-0 lg:border-l lg:border-[var(--border-default)] lg:p-0'
                  : desktopInspectorOpen
                    ? 'hidden lg:flex lg:min-h-0 lg:flex-col lg:border-l lg:border-[var(--border-default)] lg:bg-[var(--surface-card)]'
                    : 'hidden'
            }
          >
            <div
              className={`${
                studioFullscreen ? 'shrink-0 border-b border-[var(--border-default)] pb-2 space-y-2 lg:px-3 lg:pt-3' : 'lg:hidden shrink-0 mb-2 space-y-2 border-b border-[var(--border-default)] pb-2'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-base font-semibold text-[var(--text-primary)]">
                  {studioFullscreen ? 'Studio Tools' : 'Studio Inspector'}
                </h2>
                <div className="flex items-center gap-1.5">
                  {studioFullscreen && (
                    <button
                      type="button"
                      disabled={!canPublishRoute || !canAssignRoute}
                      onClick={handleQuickAttachAndPublish}
                      className="inline-flex min-h-11 lg:min-h-9 items-center gap-1 rounded-xl bg-red-700 px-2.5 text-xs font-semibold text-white hover:bg-red-600 disabled:opacity-45 disabled:cursor-not-allowed"
                    >
                      <Flag className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Attach &amp; Publish</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      if (studioFullscreen) setFullscreenInspectorOpen(false);
                      else setMobileInspectorOpen(false);
                    }}
                    aria-label={studioFullscreen ? 'Close studio tools panel' : 'Close studio inspector'}
                    className="flex min-h-11 min-w-11 lg:min-h-9 lg:min-w-9 items-center justify-center rounded-xl border border-[var(--border-default)] text-[var(--text-primary)] hover:border-red-600/50"
                  >
                    <X className="h-4 w-4" aria-hidden="true" />
                  </button>
                </div>
              </div>
              <div
                className="flex flex-nowrap gap-1 overflow-x-auto racepulse-horizontal-scroll"
                role="tablist"
                aria-label={studioFullscreen ? 'Fullscreen studio tool tabs' : 'Mobile studio tabs'}
              >
                {(
                  [
                    ['course', 'Course & GPS'],
                    ['markers', `Checkpoints (${markers.length})`],
                    ['photos', 'Photos'],
                    ['analytics', 'Intel'],
                    ['versions', 'Versions'],
                    ['publish', 'Publish'],
                  ] as const
                ).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    role="tab"
                    aria-selected={activeTab === id}
                    onClick={() => handleSelectInspectorTab(id)}
                    className="relative min-h-10 lg:min-h-8 shrink-0 rounded-t-lg border border-transparent px-2.5 text-xs font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)] aria-selected:bg-orange-600/15 aria-selected:text-orange-700 dark:aria-selected:text-orange-400 aria-selected:after:content-[''] aria-selected:after:absolute aria-selected:after:inset-x-0 aria-selected:after:bottom-0 aria-selected:after:border-b-2 aria-selected:after:border-orange-500"
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <div
              className="flex-1 min-h-0 overflow-y-auto p-3 space-y-3"
              style={{ contentVisibility: 'auto', containIntrinsicSize: 'auto 420px' }}
            >
            {activeTab === 'course' && (
              <section className="rounded-2xl border border-[var(--border-default)] bg-[var(--surface-card)] p-3.5 space-y-3">
                <h2 className="text-sm sm:text-base font-semibold text-[var(--text-primary)]">
                  Course Import, Drawing & Validation
                </h2>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <label className="text-xs font-semibold text-[var(--text-secondary)]">
                    Course title
                    <input
                      type="text"
                      value={draftTitle}
                      onChange={(e) => {
                        setDraftTitle(e.target.value);
                        setDirty(true);
                      }}
                      placeholder={`${targetRace.name} (${selectedDistanceObj?.label || targetDistanceId || 'Course'})`}
                      className="mt-1 min-h-11 w-full rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] px-3 text-sm text-[var(--text-primary)]"
                    />
                  </label>
                  <label className="text-xs font-semibold text-[var(--text-secondary)]">
                    Region
                    <input
                      type="text"
                      value={draftRegion}
                      onChange={(e) => {
                        setDraftRegion(e.target.value);
                        setDirty(true);
                      }}
                      placeholder="e.g., Luzon, Visayas, or Mindanao"
                      className="mt-1 min-h-11 w-full rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] px-3 text-sm text-[var(--text-primary)]"
                    />
                  </label>
                </div>

                {/* Quick Map Display & Philippine Venue Jump */}
                <div className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] p-3 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-xs font-semibold text-[var(--text-primary)]">
                      Map Display &amp; Quick Jump
                    </p>
                    <label className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--text-secondary)] cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={showMarkerLabels}
                        onChange={(e) => setShowMarkerLabels(e.target.checked)}
                        className="rounded border-[var(--border-default)] accent-orange-600"
                      />
                      Always show checkpoint labels
                    </label>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {(
                      [
                        ['Baguio Burnham', 16.412, 120.593, 14.5],
                        ['Cebu IT Park', 10.3304, 123.9064, 14.0],
                        ['Bukidnon Malaybalay', 8.1575, 125.1277, 13.5],
                        ['BGC Taguig', 14.5507, 121.0504, 14.5],
                        ['Clark Parade Grounds', 15.1846, 120.5256, 14.0],
                        ['Davao Coastal', 7.051, 125.596, 13.5],
                      ] as const
                    ).map(([label, lat, lon, zoom]) => (
                      <button
                        key={label}
                        type="button"
                        onClick={() => handleJumpToPhilippineVenue(label, lat, lon, zoom)}
                        className="min-h-8 rounded-lg border border-[var(--border-default)] bg-[var(--surface-card)] px-2 text-[11px] font-semibold text-[var(--text-primary)] hover:border-orange-500/60"
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* GPX Import */}
                <div className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] p-3 space-y-2">
                  <p className="text-xs font-semibold text-[var(--text-primary)]">
                    Import GPX Track or Route (max 50 MB, 100,000 points)
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => gpxInputRef.current?.click()}
                      className="inline-flex min-h-11 items-center gap-1.5 rounded-xl bg-red-700 px-3 text-xs font-semibold text-white hover:bg-red-600"
                    >
                      <Upload className="h-4 w-4" aria-hidden="true" />
                      Upload GPX file
                    </button>
                    {demoMode && (
                      <>
                        <button
                          type="button"
                          onClick={() =>
                            void handleLoadFixture(
                              '/fixtures/baguio-cordillera-21k.gpx',
                              'baguio-cordillera-21k.gpx',
                            )
                          }
                          className="min-h-11 rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] px-3 text-xs font-semibold text-[var(--text-primary)] hover:border-red-600/50"
                        >
                          Load Baguio 21K GPX
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            void handleLoadFixture(
                              '/fixtures/baguio-cordillera-10k.gpx',
                              'baguio-cordillera-10k.gpx',
                            )
                          }
                          className="min-h-11 rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] px-3 text-xs font-semibold text-[var(--text-primary)] hover:border-red-600/50"
                        >
                          Load Baguio 10K GPX
                        </button>
                      </>
                    )}
                  </div>
                  {rawGpxText && processedRoute.validationReport.tracks.length > 1 && (
                    <div className="pt-2 space-y-1">
                      <p className="text-xs font-semibold text-[var(--text-secondary)]">
                        Select included tracks:
                      </p>
                      {processedRoute.validationReport.tracks.map((trk) => {
                        const checked = selectedTracks.includes(trk.index);
                        return (
                          <label key={trk.index} className="flex items-center gap-2 text-xs text-[var(--text-primary)]">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={(e) => {
                                const next = e.target.checked
                                  ? [...selectedTracks, trk.index]
                                  : selectedTracks.filter((i) => i !== trk.index);
                                if (next.length > 0) handleImportGpxText(rawGpxText, sourceFileName, next);
                              }}
                            />
                            {trk.name} ({(trk.distanceM / 1000).toFixed(2)} km, {trk.pointCount} pts)
                          </label>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* Dual Trail Editing Mode Selector: Option 1 (GPS Tracking) vs Option 2 (Paintbrush & Terrain) */}
                <div className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] p-3 space-y-3">
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2" role="group" aria-label="Trail editing options">
                    <button
                      type="button"
                      aria-pressed={trailOption === 'gps'}
                      onClick={() => setTrailOption('gps')}
                      className={`inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border px-3 text-xs font-semibold transition ${
                        trailOption === 'gps'
                          ? 'border-red-600 bg-red-700 text-white'
                          : 'border-[var(--border-default)] bg-[var(--surface-card)] text-[var(--text-primary)] hover:border-red-600/50'
                      }`}
                    >
                      <Navigation className="h-4 w-4 shrink-0" aria-hidden="true" />
                      Option 1: GPS Trail Tracking
                    </button>
                    <button
                      type="button"
                      aria-pressed={trailOption === 'draw'}
                      onClick={() => setTrailOption('draw')}
                      className={`inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border px-3 text-xs font-semibold transition ${
                        trailOption === 'draw'
                          ? 'border-red-600 bg-red-700 text-white'
                          : 'border-[var(--border-default)] bg-[var(--surface-card)] text-[var(--text-primary)] hover:border-red-600/50'
                      }`}
                    >
                      <Paintbrush className="h-4 w-4 shrink-0" aria-hidden="true" />
                      Option 2: Paintbrush & Terrain
                    </button>
                  </div>

                  {trailOption === 'gps' && (
                    <div className="space-y-3 border-t border-[var(--border-default)] pt-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="text-xs font-semibold text-[var(--text-primary)]">
                          Accuracy-Gated Field GPS Tracking
                        </p>
                        <span className="rounded-lg border border-[var(--border-default)] bg-[var(--surface-card)] px-2 py-0.5 text-xs font-mono text-[var(--text-secondary)]">
                          {gpsState.status.toUpperCase()}
                        </span>
                      </div>

                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                        <div className="space-y-1">
                          <label htmlFor="route-studio-gps-accuracy" className="block text-xs text-[var(--text-secondary)]">
                            Accuracy gate
                          </label>
                          <Select
                            id="route-studio-gps-accuracy"
                            aria-label="GPS accuracy gate"
                            value={String(gpsState.maxAccuracyM)}
                            onChange={(val) => {
                              const gate = Number(val);
                              setGpsState((prev) => ({ ...prev, maxAccuracyM: gate }));
                            }}
                            surface="card"
                            size="sm"
                            triggerClassName="min-h-10 font-normal"
                            options={[
                              { value: '10', label: '10 m (Open Sky)' },
                              { value: '25', label: '25 m (Trail Standard)' },
                              { value: '50', label: '50 m (Heavy Canopy)' },
                            ]}
                          />
                        </div>
                        <div className="space-y-1">
                          <label htmlFor="route-studio-gps-surface" className="block text-xs text-[var(--text-secondary)]">
                            Recorded surface
                          </label>
                          <Select
                            id="route-studio-gps-surface"
                            aria-label="GPS recorded surface"
                            value={activeSurfaceType}
                            onChange={(val) => setActiveSurfaceType(val as RouteSurfaceType)}
                            surface="card"
                            size="sm"
                            triggerClassName="min-h-10 font-normal"
                            options={Object.entries(SURFACE_LABELS).map(([k, label]) => ({
                              value: k,
                              label,
                            }))}
                          />
                        </div>
                        <div className="space-y-1">
                          <label htmlFor="route-studio-gps-scenario" className="block text-xs text-[var(--text-secondary)]">
                            Field scenario
                          </label>
                          <Select
                            id="route-studio-gps-scenario"
                            aria-label="GPS field scenario"
                            value={activeTerrainScenario}
                            onChange={(val) => setActiveTerrainScenario(val as TerrainScenarioTag)}
                            surface="card"
                            size="sm"
                            triggerClassName="min-h-10 font-normal"
                            options={Object.entries(TERRAIN_SCENARIO_LABELS).map(([k, label]) => ({
                              value: k,
                              label,
                            }))}
                          />
                        </div>
                      </div>

                      <div className="flex flex-wrap gap-2">
                        {gpsState.status !== 'tracking' ? (
                          <button
                            type="button"
                            onClick={handleStartGpsTracking}
                            className="inline-flex min-h-11 lg:min-h-10 items-center gap-1.5 rounded-xl bg-red-700 px-3 text-xs font-semibold text-white hover:bg-red-600"
                          >
                            <Play className="h-3.5 w-3.5" aria-hidden="true" />
                            Start GPS tracking
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={handleStopGpsTracking}
                            className="inline-flex min-h-11 lg:min-h-10 items-center gap-1.5 rounded-xl border border-amber-500/60 bg-amber-500/15 px-3 text-xs font-semibold text-amber-800 dark:text-amber-300"
                          >
                            <Square className="h-3.5 w-3.5" aria-hidden="true" />
                            Pause GPS
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={handleCenterOnGps}
                          className="inline-flex min-h-11 lg:min-h-10 items-center gap-1.5 rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] px-3 text-xs font-semibold text-[var(--text-primary)] hover:border-red-600/50"
                          title={latestGpsFix ? `Center map on your GPS coordinates (${latestGpsFix.latitude.toFixed(5)}, ${latestGpsFix.longitude.toFixed(5)})` : 'Center map on GPS location'}
                        >
                          <LocateFixed className="h-3.5 w-3.5 text-red-600 dark:text-red-400" aria-hidden="true" />
                          Center on GPS
                        </button>
                        <button
                          type="button"
                          onClick={handlePinpointMapCenter}
                          className="inline-flex min-h-11 lg:min-h-10 items-center gap-1.5 rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] px-3 text-xs font-semibold text-[var(--text-primary)] hover:border-red-600/50"
                          title="Anchor manual pin at the current center of the map"
                        >
                          <MapPin className="h-3.5 w-3.5 text-red-600 dark:text-red-400" aria-hidden="true" />
                          Pinpoint Map Center
                        </button>
                        <button
                          type="button"
                          onClick={handleSimulateGpsWalk}
                          className="inline-flex min-h-11 lg:min-h-10 items-center gap-1.5 rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] px-3 text-xs font-semibold text-[var(--text-primary)] hover:border-red-600/50"
                        >
                          <Compass className="h-3.5 w-3.5" aria-hidden="true" />
                          Simulate GPS walk
                        </button>
                        <button
                          type="button"
                          onClick={handleDropMarkerAtGps}
                          disabled={gpsState.acceptedPoints.length === 0}
                          className="min-h-11 lg:min-h-10 rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] px-3 text-xs font-semibold text-[var(--text-primary)] disabled:opacity-45"
                        >
                          Drop marker at GPS
                        </button>
                        <button
                          type="button"
                          onClick={() => handleCommitGpsTrack(false)}
                          disabled={gpsState.acceptedPoints.length < 2}
                          className="min-h-11 lg:min-h-10 rounded-xl border border-emerald-600/50 bg-emerald-600/10 px-3 text-xs font-semibold text-emerald-800 dark:text-emerald-300 disabled:opacity-45"
                        >
                          Commit GPS track
                        </button>
                      </div>

                      {gpsError && (
                        <p role="alert" className="text-xs font-semibold text-red-700 dark:text-red-300">{gpsError}</p>
                      )}

                      <div className="grid grid-cols-2 gap-2 rounded-lg border border-[var(--border-default)] bg-[var(--surface-card)] p-2.5 text-xs tabular-nums">
                        <div>
                          <span className="text-[var(--text-secondary)]">Accepted fixes</span>
                          <p className="font-semibold text-[var(--text-primary)]">
                            {gpsState.acceptedPoints.length} ({(gpsState.totalDistanceM / 1000).toFixed(2)} km)
                          </p>
                        </div>
                        <div>
                          <span className="text-[var(--text-secondary)]">Rejected outliers / gain</span>
                          <p className="font-semibold text-[var(--text-primary)]">
                            {gpsState.rejectedCount} rejected (+{gpsState.estimatedGainM.toFixed(0)} m)
                          </p>
                        </div>
                        {gpsState.lastFix && (
                          <p className="col-span-2 text-[var(--text-secondary)] font-mono">
                            Latest GNSS: {gpsState.lastFix.latitude.toFixed(5)}, {gpsState.lastFix.longitude.toFixed(5)} (±{Math.round(gpsState.lastFix.accuracyM)} m)
                          </p>
                        )}
                        {gpsState.lastRejectReason && (
                          <p className="col-span-2 text-amber-700 dark:text-amber-300">
                            Last filter event: {gpsState.lastRejectReason}
                          </p>
                        )}
                      </div>
                    </div>
                  )}

                  {trailOption === 'draw' && (
                    <div className="space-y-3 border-t border-[var(--border-default)] pt-3">
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        <div className="space-y-1">
                          <label htmlFor="route-studio-brush-spacing" className="block text-xs text-[var(--text-secondary)]">
                            Brush smoothing step
                          </label>
                          <Select
                            id="route-studio-brush-spacing"
                            aria-label="Paintbrush spacing"
                            value={String(paintSpacingM)}
                            onChange={(val) => setPaintSpacingM(Number(val))}
                            surface="card"
                            size="sm"
                            triggerClassName="min-h-10 font-normal"
                            options={[
                              { value: '5', label: '5 m (Technical Detail)' },
                              { value: '12', label: '12 m (Balanced Trail)' },
                              { value: '25', label: '25 m (Fast Sweep)' },
                            ]}
                          />
                        </div>
                        <div className="space-y-1">
                          <label htmlFor="route-studio-eraser-radius" className="block text-xs text-[var(--text-secondary)]">
                            Eraser radius
                          </label>
                          <Select
                            id="route-studio-eraser-radius"
                            aria-label="Eraser brush radius"
                            value={String(eraseRadiusM)}
                            onChange={(val) => setEraseRadiusM(Number(val))}
                            surface="card"
                            size="sm"
                            triggerClassName="min-h-10 font-normal"
                            options={[
                              { value: '15', label: '15 m fine eraser' },
                              { value: '25', label: '25 m radius' },
                              { value: '50', label: '50 m radius' },
                              { value: '100', label: '100 m radius' },
                            ]}
                          />
                        </div>
                        <div className="space-y-1">
                          <label htmlFor="route-studio-brush-surface" className="block text-xs text-[var(--text-secondary)]">
                            Active surface type
                          </label>
                          <Select
                            id="route-studio-brush-surface"
                            aria-label="Brush surface type"
                            value={activeSurfaceType}
                            onChange={(val) => setActiveSurfaceType(val as RouteSurfaceType)}
                            surface="card"
                            size="sm"
                            triggerClassName="min-h-10 font-normal"
                            options={Object.entries(SURFACE_LABELS).map(([k, label]) => ({
                              value: k,
                              label,
                            }))}
                          />
                        </div>
                        <div className="space-y-1">
                          <label htmlFor="route-studio-brush-scenario" className="block text-xs text-[var(--text-secondary)]">
                            Terrain scenario tag
                          </label>
                          <Select
                            id="route-studio-brush-scenario"
                            aria-label="Brush terrain scenario"
                            value={activeTerrainScenario}
                            onChange={(val) => setActiveTerrainScenario(val as TerrainScenarioTag)}
                            surface="card"
                            size="sm"
                            triggerClassName="min-h-10 font-normal"
                            options={Object.entries(TERRAIN_SCENARIO_LABELS).map(([k, label]) => ({
                              value: k,
                              label,
                            }))}
                          />
                        </div>
                      </div>

                      {/* Tag existing km range with surface & scenario */}
                      <div className="grid grid-cols-3 gap-2 items-end rounded-lg border border-[var(--border-default)] bg-[var(--surface-card)] p-2.5">
                        <label className="text-xs text-[var(--text-secondary)]">
                          From km
                          <input
                            type="text"
                            value={rangeFromKm}
                            onChange={(e) => setRangeFromKm(e.target.value)}
                            placeholder="0.0"
                            className="mt-1 min-h-9 w-full rounded-lg border border-[var(--border-default)] bg-[var(--surface-inset)] px-2 text-xs text-[var(--text-primary)]"
                          />
                        </label>
                        <label className="text-xs text-[var(--text-secondary)]">
                          To km
                          <input
                            type="text"
                            value={rangeToKm}
                            onChange={(e) => setRangeToKm(e.target.value)}
                            placeholder="2.0"
                            className="mt-1 min-h-9 w-full rounded-lg border border-[var(--border-default)] bg-[var(--surface-inset)] px-2 text-xs text-[var(--text-primary)]"
                          />
                        </label>
                        <button
                          type="button"
                          onClick={handleApplyTerrainRange}
                          className="min-h-11 lg:min-h-9 rounded-lg bg-red-700 px-2.5 text-xs font-semibold text-white hover:bg-red-600"
                        >
                          Tag range
                        </button>
                      </div>

                      {/* Course Shape & Scenario Utilities */}
                      <div className="flex flex-wrap gap-1.5">
                        <button
                          type="button"
                          onClick={() => void handleSampleElevation()}
                          className="inline-flex min-h-11 lg:min-h-9 items-center gap-1 rounded-lg border border-[var(--border-default)] bg-[var(--surface-card)] px-2.5 text-xs font-semibold text-[var(--text-primary)] hover:border-red-600/50"
                        >
                          <Mountain className="h-3.5 w-3.5" aria-hidden="true" />
                          Fill Elevation (DEM)
                        </button>
                        <button
                          type="button"
                          onClick={handleSmoothTrail}
                          className="min-h-11 lg:min-h-9 rounded-lg border border-[var(--border-default)] bg-[var(--surface-card)] px-2.5 text-xs font-semibold text-[var(--text-primary)] hover:border-red-600/50"
                        >
                          Smooth Trail
                        </button>
                        <button
                          type="button"
                          onClick={handleMirrorOutAndBack}
                          className="min-h-11 lg:min-h-9 rounded-lg border border-[var(--border-default)] bg-[var(--surface-card)] px-2.5 text-xs font-semibold text-[var(--text-primary)] hover:border-red-600/50"
                        >
                          Out-and-Back Return
                        </button>
                        <button
                          type="button"
                          onClick={handleCloseLoop}
                          disabled={roadBusy || !hasRoutePath}
                          className="min-h-11 lg:min-h-9 rounded-lg border border-[var(--border-default)] bg-[var(--surface-card)] px-2.5 text-xs font-semibold text-[var(--text-primary)] hover:border-red-600/50"
                        >
                          Close Loop
                        </button>
                        <button
                          type="button"
                          onClick={handleGenerateSplitMarkers}
                          className="min-h-11 lg:min-h-9 rounded-lg border border-[var(--border-default)] bg-[var(--surface-card)] px-2.5 text-xs font-semibold text-[var(--text-primary)] hover:border-red-600/50"
                        >
                          Auto 1K Markers
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                {/* Keyboard / Coordinate Manual Drawing Entry */}
                <div className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] p-3 space-y-2">
                  <p className="text-xs font-semibold text-[var(--text-primary)]">
                    Keyboard Coordinate Entry (manually drawn section)
                  </p>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <label className="text-xs text-[var(--text-secondary)]">
                      Latitude
                      <input
                        type="text"
                        value={coordLat}
                        onChange={(e) => setCoordLat(e.target.value)}
                        placeholder="e.g., 14.5995"
                        className="mt-1 min-h-11 lg:min-h-10 w-full rounded-lg border border-[var(--border-default)] bg-[var(--surface-card)] px-2 text-xs text-[var(--text-primary)]"
                      />
                    </label>
                    <label className="text-xs text-[var(--text-secondary)]">
                      Longitude
                      <input
                        type="text"
                        value={coordLon}
                        onChange={(e) => setCoordLon(e.target.value)}
                        placeholder="e.g., 120.9842"
                        className="mt-1 min-h-11 lg:min-h-10 w-full rounded-lg border border-[var(--border-default)] bg-[var(--surface-card)] px-2 text-xs text-[var(--text-primary)]"
                      />
                    </label>
                    <label className="text-xs text-[var(--text-secondary)]">
                      Elevation (m)
                      <input
                        type="text"
                        value={coordEle}
                        onChange={(e) => setCoordEle(e.target.value)}
                        placeholder="Optional"
                        className="mt-1 min-h-11 lg:min-h-10 w-full rounded-lg border border-[var(--border-default)] bg-[var(--surface-card)] px-2 text-xs text-[var(--text-primary)]"
                      />
                    </label>
                  </div>
                  <button
                    type="button"
                    onClick={handleAppendManualPoint}
                    className="min-h-11 lg:min-h-10 rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] px-3 text-xs font-semibold text-[var(--text-primary)] hover:border-red-600/50"
                  >
                    Append drawn coordinate
                  </button>
                </div>

                {/* Validation & Provenance Summary */}
                <div className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] p-3 space-y-2 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-[var(--text-primary)]">
                      Validation Report
                    </span>
                    <span className="font-mono text-[var(--text-secondary)]">
                      Draft rev {expectedRevision}
                    </span>
                  </div>
                  <p className="text-[var(--text-secondary)]">
                    Distance: <strong className="text-[var(--text-primary)]">{processedRoute.distanceKm.toFixed(2)} km</strong> ·{' '}
                    Segments: <strong className="text-[var(--text-primary)]">{processedRoute.canonicalSegments.length}</strong> ·{' '}
                    Points: <strong className="text-[var(--text-primary)]">{processedRoute.validationReport.pointCount}</strong>
                  </p>
                  <p className="text-[var(--text-secondary)]">
                    {isCanvasEmpty || processedRoute.canonicalGeometry.isCanvasCleared
                      ? 'Elevation: Not calculated yet (draw or import a route)'
                      : `Elevation: ${processedRoute.elevationProvenance.coveragePct}% verified (${
                          processedRoute.elevationProvenance.source === 'gpx'
                            ? 'track elevation'
                            : 'terrain relief'
                        })`}
                  </p>
                  {processedRoute.validationReport.warnings.map((warn, idx) => (
                    <p key={idx} className="text-amber-700 dark:text-amber-300">
                      Notice: {warn}
                    </p>
                  ))}
                  <div className="pt-1 flex flex-wrap items-center gap-2">
                    <label className="flex-1 text-xs text-[var(--text-secondary)]">
                      Edit summary
                      <input
                        type="text"
                        value={editSummary}
                        onChange={(e) => setEditSummary(e.target.value)}
                        placeholder="Adjusted turnaround coordinates"
                        className="mt-1 min-h-10 w-full rounded-lg border border-[var(--border-default)] bg-[var(--surface-card)] px-2.5 text-xs text-[var(--text-primary)]"
                      />
                    </label>
                  </div>
                </div>
              </section>
            )}

            {activeTab === 'markers' && (
              <section className="rounded-2xl border border-[var(--border-default)] bg-[var(--surface-card)] p-4 space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-sm sm:text-base font-semibold text-[var(--text-primary)]">
                    Checkpoints & Course Annotations
                  </h2>
                  <button
                    type="button"
                    onClick={() => handleAddMarkerAtSelection()}
                    className="inline-flex min-h-10 items-center gap-1 rounded-xl bg-red-700 px-3 text-xs font-semibold text-white hover:bg-red-600"
                  >
                    <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                    Add at cursor
                  </button>
                </div>

                <div className="max-h-44 space-y-1.5 overflow-y-auto pr-1">
                  {markers.map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => {
                        setSelectedMarkerId(m.id);
                        handleSelectChainageWithCursor(m.chainageM, m.passNumber);
                      }}
                      className={`flex w-full items-center justify-between rounded-xl border px-3 py-2 text-left text-xs ${
                        selectedMarker?.id === m.id
                          ? 'border-red-600 bg-red-700/10'
                          : 'border-[var(--border-default)] bg-[var(--surface-inset)]'
                      }`}
                    >
                      <span className="font-semibold text-[var(--text-primary)]">
                        {m.name} ({m.kind})
                      </span>
                      <span className="font-mono text-[var(--text-secondary)]">
                        {(m.chainageM / 1000).toFixed(2)} km · P{m.passNumber}
                      </span>
                    </button>
                  ))}
                </div>

                {selectedMarker && (
                  <div className="space-y-3 border-t border-[var(--border-default)] pt-3 text-xs">
                    <div className="grid grid-cols-2 gap-2">
                      <label className="font-semibold text-[var(--text-secondary)]">
                        Marker name
                        <input
                          type="text"
                          value={selectedMarker.name}
                          onChange={(e) => updateSelectedMarker({ name: e.target.value })}
                          className="mt-1 min-h-10 w-full rounded-lg border border-[var(--border-default)] bg-[var(--surface-inset)] px-2.5 text-xs text-[var(--text-primary)]"
                        />
                      </label>
                      <div className="font-semibold text-[var(--text-secondary)] space-y-1">
                        <label htmlFor="route-marker-kind" className="block">Kind</label>
                        <Select
                          id="route-marker-kind"
                          disabled={selectedMarkerIsEndpoint}
                          value={selectedMarker.kind}
                          onChange={(value) => updateSelectedMarker({ kind: value as RouteMarkerKind })}
                          surface="inset"
                          size="sm"
                          triggerClassName="font-normal"
                          options={MARKER_KINDS.filter(k => selectedMarkerIsEndpoint || (k !== 'start' && k !== 'finish')).map((k) => ({ value: k, label: k }))}
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-3 gap-2">
                      <label className="font-semibold text-[var(--text-secondary)]">
                        Latitude
                        <input
                          type="number"
                          step="0.0001"
                          value={selectedMarker.latitude}
                          readOnly={selectedMarkerIsEndpoint}
                          onChange={(e) =>
                            updateSelectedMarker({ latitude: Number(e.target.value) || 0 })
                          }
                          className="mt-1 min-h-10 w-full rounded-lg border border-[var(--border-default)] bg-[var(--surface-inset)] px-2 text-xs text-[var(--text-primary)]"
                        />
                      </label>
                      <label className="font-semibold text-[var(--text-secondary)]">
                        Longitude
                        <input
                          type="number"
                          step="0.0001"
                          value={selectedMarker.longitude}
                          readOnly={selectedMarkerIsEndpoint}
                          onChange={(e) =>
                            updateSelectedMarker({ longitude: Number(e.target.value) || 0 })
                          }
                          className="mt-1 min-h-10 w-full rounded-lg border border-[var(--border-default)] bg-[var(--surface-inset)] px-2 text-xs text-[var(--text-primary)]"
                        />
                      </label>
                      <label className="font-semibold text-[var(--text-secondary)]">
                        Pass number
                        <input
                          type="number"
                          min={1}
                          max={10}
                          value={selectedMarker.passNumber}
                          readOnly={selectedMarkerIsEndpoint}
                          onChange={(e) =>
                            updateSelectedMarker({
                              passNumber: Math.max(1, Number(e.target.value) || 1),
                            })
                          }
                          className="mt-1 min-h-10 w-full rounded-lg border border-[var(--border-default)] bg-[var(--surface-inset)] px-2 text-xs text-[var(--text-primary)]"
                        />
                      </label>
                    </div>

                    {!selectedMarkerIsEndpoint && (() => {
                      const inspectorCandidates = projectCoordinateToRoute(
                        processedRoute,
                        selectedMarker.latitude,
                        selectedMarker.longitude,
                      ).candidates;
                      if (inspectorCandidates.length <= 1) return null;
                      return (
                        <div className="rounded-xl border border-sky-500/35 bg-sky-500/5 p-2 space-y-1.5">
                          <p className="text-[11px] font-semibold text-sky-700 dark:text-sky-300">
                            Overlapping route passes at this point
                          </p>
                          <div className="flex flex-wrap gap-1.5">
                            {inspectorCandidates.map((cand) => {
                              const isCurrent = (selectedMarker.passNumber || 1) === cand.passNumber;
                              return (
                                <button
                                  key={`${cand.passNumber}_${cand.chainageM}`}
                                  type="button"
                                  aria-pressed={isCurrent}
                                  onClick={() =>
                                    updateSelectedMarker({
                                      passNumber: cand.passNumber,
                                      latitude: cand.latitude,
                                      longitude: cand.longitude,
                                    })
                                  }
                                  className={`min-h-9 rounded-lg border px-2.5 text-xs font-semibold ${
                                    isCurrent
                                      ? 'border-sky-600 bg-sky-600 text-white'
                                      : 'border-[var(--border-default)] bg-[var(--surface-card)] text-[var(--text-primary)] hover:border-sky-500'
                                  }`}
                                >
                                  {cand.passLabel || `Pass ${cand.passNumber}`} ·{' '}
                                  {(cand.chainageM / 1000).toFixed(2)} km
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })()}

                    <p className="text-[var(--text-secondary)]">
                      Anchored at <strong>{(selectedMarker.chainageM / 1000).toFixed(2)} km</strong> ·
                      Course offset: <strong>{selectedMarker.offsetMeters.toFixed(1)} m</strong>
                      {selectedMarker.needsReview && ' (Exceeds 30 m review threshold)'}
                    </p>

                    {selectedMarker.offsetMeters > 100 && (
                      <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-2.5 space-y-2">
                        <label className="flex items-center gap-2 font-semibold text-[var(--text-primary)]">
                          <input
                            type="checkbox"
                            checked={selectedMarker.offCourseConfirmed}
                            onChange={(e) =>
                              updateSelectedMarker({ offCourseConfirmed: e.target.checked })
                            }
                          />
                          Confirm off-course facility ({Math.round(selectedMarker.offsetMeters)} m off line)
                        </label>
                        <input
                          type="text"
                          value={selectedMarker.offCourseInstruction || ''}
                          onChange={(e) =>
                            updateSelectedMarker({ offCourseInstruction: e.target.value })
                          }
                          placeholder="Required access instruction for runners"
                          className="min-h-10 w-full rounded-lg border border-[var(--border-default)] bg-[var(--surface-card)] px-2.5 text-xs text-[var(--text-primary)]"
                        />
                      </div>
                    )}

                    <div className="grid grid-cols-2 gap-2">
                      <div className="font-semibold text-[var(--text-secondary)] space-y-1">
                        <label htmlFor="route-marker-checkpoint" className="block">Link timing checkpoint</label>
                        <Select
                          id="route-marker-checkpoint"
                          value={selectedMarker.timingCheckpointId || ''}
                          onChange={(value) => updateSelectedMarker({ timingCheckpointId: value || undefined })}
                          surface="inset"
                          size="sm"
                          triggerClassName="font-normal"
                          options={[
                            { value: '', label: selectedMarker.kind === 'timing' ? 'Auto-create in Race Setup' : 'Informational only' },
                            ...targetRace.checkpoints.filter((cp) => !cp.routeCheckpoint || (cp.routeCheckpoint.distanceId === targetDistanceId && cp.routeCheckpoint.markerId === selectedMarker.id)).map((cp) => ({
                              value: cp.id,
                              label: `#${cp.order + 1} ${cp.label}`,
                            })),
                          ]}
                        />
                      </div>
                      <label className="font-semibold text-[var(--text-secondary)]">
                        Cutoff (min from wave)
                        <input
                          type="number"
                          min={0}
                          disabled={targetRace.checkpoints.some((cp) => cp.id === (selectedMarker.timingCheckpointId || routeCheckpointId(targetDistanceId, selectedMarker.id)))}
                          value={targetRace.checkpoints.find((cp) => cp.id === (selectedMarker.timingCheckpointId || routeCheckpointId(targetDistanceId, selectedMarker.id)))?.cutoffMinutes ?? (targetRace.checkpoints.some((cp) => cp.id === (selectedMarker.timingCheckpointId || routeCheckpointId(targetDistanceId, selectedMarker.id))) ? '' : selectedMarker.cutoffMinutes ?? '')}
                          onChange={(e) =>
                            updateSelectedMarker({
                              cutoffMinutes: e.target.value ? Number(e.target.value) : undefined,
                            })
                          }
                          placeholder="Optional"
                          className="mt-1 min-h-10 w-full rounded-lg border border-[var(--border-default)] bg-[var(--surface-inset)] px-2 text-xs text-[var(--text-primary)]"
                        />
                      </label>
                    </div>

                    <div>
                      <p className="mb-1.5 font-semibold text-[var(--text-secondary)]">
                        Verified station services
                      </p>
                      <div className="flex flex-wrap gap-1.5">
                        {SERVICE_OPTIONS.map((svc) => {
                          const active = selectedMarker.services.includes(svc);
                          return (
                            <button
                              key={svc}
                              type="button"
                              aria-pressed={active}
                              onClick={() => {
                                const next = active
                                  ? selectedMarker.services.filter((s) => s !== svc)
                                  : [...selectedMarker.services, svc];
                                updateSelectedMarker({ services: next });
                              }}
                              className={`min-h-9 rounded-lg border px-2.5 text-xs font-semibold ${
                                active
                                  ? 'border-red-600 bg-red-700 text-white'
                                  : 'border-[var(--border-default)] bg-[var(--surface-inset)] text-[var(--text-primary)]'
                              }`}
                            >
                              {svc}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={!canEditRoute}
                        onClick={() => {
                          setMarkerContextMenu(null);
                          setRouteLineMenu(null);
                          setDrawMode('view');
                          setMovingMarkerId(selectedMarker.id);
                          if (studioFullscreen) setFullscreenInspectorOpen(false);
                          setMobileInspectorOpen(false);
                          setStatusNotice(
                            `Click anywhere on the route or map to move ${selectedMarker.name}. Press Esc to cancel.`,
                          );
                        }}
                        className="inline-flex min-h-10 items-center gap-1.5 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] px-3 text-xs font-semibold text-[var(--text-primary)] hover:border-red-600/50 disabled:opacity-45"
                      >
                        <Move className="h-3.5 w-3.5" aria-hidden="true" />
                        Move on map
                      </button>
                      {selectedMarkerIsEndpoint ? (
                        <button
                          type="button"
                          disabled={!canEditRoute}
                          onClick={() => handleDeleteMarker(selectedMarker.id)}
                          className="inline-flex min-h-10 items-center gap-1.5 rounded-xl border border-red-500/40 px-3 text-xs font-semibold text-red-700 hover:bg-red-500/10 dark:text-red-300 disabled:opacity-45"
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          Clear route &amp; gates
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={!canEditRoute}
                          onClick={() => handleDeleteMarker(selectedMarker.id)}
                          className="inline-flex min-h-10 items-center gap-1.5 rounded-xl border border-red-500/40 px-3 text-xs font-semibold text-red-700 hover:bg-red-500/10 dark:text-red-300 disabled:opacity-45"
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          Remove marker
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </section>
            )}

            {activeTab === 'photos' && (
              <section className="rounded-2xl border border-[var(--border-default)] bg-[var(--surface-card)] p-4 space-y-4">
                <h2 className="text-sm sm:text-base font-semibold text-[var(--text-primary)]">
                  Photo Landmarks
                </h2>
                {!selectedMarker ? (
                  <p className="text-xs text-[var(--text-secondary)]">
                    Add or select a course marker first to attach landmark photos.
                  </p>
                ) : (
                  <div className="space-y-3 text-xs">
                    <div className="space-y-1 font-semibold text-[var(--text-secondary)]">
                      <label htmlFor="route-photo-marker" className="block">Attach to marker</label>
                      <Select
                        id="route-photo-marker"
                        value={selectedMarker.id}
                        onChange={setSelectedMarkerId}
                        searchable={markers.length >= 6}
                        searchPlaceholder="Filter markers..."
                        surface="inset"
                        size="sm"
                        triggerClassName="font-normal"
                        options={markers.map((m) => ({
                          value: m.id,
                          label: `${m.name} (${(m.chainageM / 1000).toFixed(2)} km)`,
                        }))}
                      />
                    </div>

                    <label className="block font-semibold text-[var(--text-secondary)]">
                      Caption (course guidance)
                      <input
                        type="text"
                        value={photoCaption}
                        onChange={(e) => setPhotoCaption(e.target.value)}
                        placeholder="Turn left past the pine ridge gate"
                        className="mt-1 min-h-10 w-full rounded-lg border border-[var(--border-default)] bg-[var(--surface-inset)] px-2.5 text-xs text-[var(--text-primary)]"
                      />
                    </label>
                    <label className="block font-semibold text-[var(--text-secondary)]">
                      Alternative text (required for accessibility)
                      <input
                        type="text"
                        value={photoAlt}
                        onChange={(e) => setPhotoAlt(e.target.value)}
                        placeholder="Pine-lined road junction with kilometer marker"
                        className="mt-1 min-h-10 w-full rounded-lg border border-[var(--border-default)] bg-[var(--surface-inset)] px-2.5 text-xs text-[var(--text-primary)]"
                      />
                    </label>
                    <label className="block font-semibold text-[var(--text-secondary)]">
                      Photographer or organization credit
                      <input
                        type="text"
                        value={photoCredit}
                        onChange={(e) => setPhotoCredit(e.target.value)}
                        placeholder="RacePulsePH Survey Team"
                        className="mt-1 min-h-10 w-full rounded-lg border border-[var(--border-default)] bg-[var(--surface-inset)] px-2.5 text-xs text-[var(--text-primary)]"
                      />
                    </label>
                    <label className="flex items-center gap-2 font-semibold text-[var(--text-primary)]">
                      <input
                        type="checkbox"
                        checked={photoRights}
                        onChange={(e) => setPhotoRights(e.target.checked)}
                      />
                      I confirm we hold publication rights for this landmark photo.
                    </label>

                    <input
                      ref={photoInputRef}
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      onChange={(e) => void handleUploadPhoto(e)}
                      className="hidden"
                    />
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        disabled={!canUploadRouteMedia || photoBusy || selectedMarker.photos.length >= 3}
                        onClick={() => photoInputRef.current?.click()}
                        className="inline-flex min-h-11 items-center gap-1.5 rounded-xl bg-red-700 px-3 text-xs font-semibold text-white hover:bg-red-600 disabled:opacity-50"
                      >
                        <Upload className="h-4 w-4" aria-hidden="true" />
                        {photoBusy ? 'Processing...' : 'Upload & strip EXIF'}
                      </button>
                      <button
                        type="button"
                        disabled={!canUploadRouteMedia || selectedMarker.photos.length >= 3}
                        onClick={() => void handleAttachVerifiedSamplePhoto()}
                        className="min-h-11 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] px-3 text-xs font-semibold text-[var(--text-primary)] disabled:opacity-50"
                      >
                        Create survey marker card
                      </button>
                    </div>

                    {selectedMarker.photos.length > 0 && (
                      <div className="space-y-2 border-t border-[var(--border-default)] pt-3">
                        <p className="font-semibold text-[var(--text-primary)]">
                          Attached photos ({selectedMarker.photos.length}/3)
                        </p>
                        {selectedMarker.photos.map((photo) => (
                          <div
                            key={photo.id}
                            className="flex items-center gap-3 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] p-2"
                          >
                            <img
                              src={photo.thumbnailUrl}
                              alt={photo.altText}
                              width={88}
                              height={50}
                              className="h-12 w-20 rounded-lg object-cover"
                            />
                            <div className="min-w-0 flex-1">
                              <p className="truncate font-semibold text-[var(--text-primary)]">
                                {photo.caption}
                              </p>
                              <p className="truncate text-[var(--text-secondary)]">
                                Credit: {photo.credit} · {photo.width}x{photo.height}
                              </p>
                            </div>
                            <button
                              type="button"
                              aria-label="Remove landmark photo"
                              onClick={() =>
                                updateSelectedMarker({
                                  photos: selectedMarker.photos.filter((p) => p.id !== photo.id),
                                })
                              }
                              className="flex min-h-10 min-w-10 items-center justify-center rounded-lg border border-red-500/30 text-red-700 dark:text-red-300"
                            >
                              <Trash2 className="h-4 w-4" aria-hidden="true" />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </section>
            )}

            {activeTab === 'analytics' && (
              <section className="rounded-2xl border border-[var(--border-default)] bg-[var(--surface-card)] p-4 space-y-4">
                <div>
                  <h2 className="text-sm sm:text-base font-semibold text-[var(--text-primary)]">
                    Course Metrics & Race-Day Intelligence
                  </h2>
                  <p className="text-xs text-[var(--text-secondary)]">
                    Deterministic climb grading, pack congestion screening, cutoff margin checks, and gear advisories computed from your active course geometry.
                  </p>
                </div>

                {!hasRoutePath ? (
                  <div className="rounded-xl border border-dashed border-[var(--border-default)] bg-[var(--surface-inset)] p-4 text-xs text-[var(--text-secondary)]">
                    No route configured yet. Paint a trail, draw points, record GPS, or import a GPX file to compute climbs, grade splits, and gear recommendations.
                  </div>
                ) : (
                  <>
                <div className="grid grid-cols-3 gap-2 text-xs">
                  <div className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] p-2.5">
                    <span className="text-[var(--text-secondary)]">Difficulty Index</span>
                    <p className="mt-0.5 text-base font-semibold text-[var(--text-primary)]">
                      {analyticsBundle.difficultyIndex}/100
                    </p>
                  </div>
                  <div className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] p-2.5">
                    <span className="text-[var(--text-secondary)]">Avg GAP Pace (6:00 base)</span>
                    <p className="mt-0.5 text-base font-semibold text-[var(--text-primary)]">
                      {analyticsBundle.averageGapPaceMinPerKm.toFixed(2)} min/km
                    </p>
                  </div>
                  <div className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] p-2.5">
                    <span className="text-[var(--text-secondary)]">Categorized Climbs</span>
                    <p className="mt-0.5 text-base font-semibold text-[var(--text-primary)]">
                      {analyticsBundle.climbs.length}
                    </p>
                  </div>
                </div>

                {/* Categorized Climbs */}
                <div className="space-y-2">
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-[var(--text-secondary)]">
                    Categorized Climbs
                  </h3>
                  {analyticsBundle.climbs.length === 0 ? (
                    <p className="text-xs text-[var(--text-secondary)]">
                      No sustained steep climb meets Category 4 or Punchy thresholds on the current geometry.
                    </p>
                  ) : (
                    <div className="space-y-1.5">
                      {analyticsBundle.climbs.map((climb) => (
                        <div
                          key={climb.id}
                          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] px-3 py-2 text-xs"
                        >
                          <div>
                            <span className="font-semibold text-red-700 dark:text-red-300">
                              {climb.category}
                            </span>{' '}
                            <span className="font-semibold text-[var(--text-primary)]">
                              {climb.title}
                            </span>
                            <p className="text-[var(--text-secondary)]">
                              {(climb.lengthM / 1000).toFixed(2)} km · +{Math.round(climb.gainM)} m · {climb.avgGradePct.toFixed(1)}% avg ({climb.maxGradePct.toFixed(1)}% max)
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() => handleSelectChainageWithCursor(climb.startKm * 1000, 1)}
                            className="min-h-9 rounded-lg border border-[var(--border-default)] bg-[var(--surface-card)] px-2.5 font-semibold text-[var(--text-primary)] hover:border-red-600/50"
                          >
                            Jump to {climb.startKm.toFixed(1)} km
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Surface & Slope Distribution */}
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 text-xs">
                  <div className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] p-3 space-y-1.5">
                    <p className="font-semibold text-[var(--text-primary)]">Surface Breakdown</p>
                    {analyticsBundle.surfaceBreakdown.map((item) => (
                      <div key={item.surface} className="space-y-0.5">
                        <div className="flex justify-between text-[var(--text-secondary)]">
                          <span>{item.label}</span>
                          <span className="font-mono">{item.pct}%</span>
                        </div>
                        <div className="h-1.5 overflow-hidden rounded-full bg-[var(--surface-card)]">
                          <div className="h-full bg-red-600" style={{ width: `${item.pct}%` }} />
                        </div>
                      </div>
                    ))}
                  </div>
                  <div className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] p-3 space-y-1.5">
                    <p className="font-semibold text-[var(--text-primary)]">Slope Grade Zones</p>
                    {analyticsBundle.gradientBreakdown.map((item) => (
                      <div key={item.bucket} className="space-y-0.5">
                        <div className="flex justify-between text-[var(--text-secondary)]">
                          <span>{item.label}</span>
                          <span className="font-mono">{item.pct}%</span>
                        </div>
                        <div className="h-1.5 overflow-hidden rounded-full bg-[var(--surface-card)]">
                          <div className="h-full bg-amber-600" style={{ width: `${item.pct}%` }} />
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Pack Bottleneck Screening */}
                <div className="space-y-2 text-xs">
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-[var(--text-secondary)]">
                    Pack Bottleneck Hotspots
                  </h3>
                  {analyticsBundle.bottlenecks.length === 0 ? (
                    <p className="text-xs text-emerald-700 dark:text-emerald-400">
                      No early single-file compression zones or sharp pinch hazards flagged.
                    </p>
                  ) : (
                    analyticsBundle.bottlenecks.map((bn) => (
                      <div
                        key={bn.id}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/35 bg-amber-500/10 px-3 py-2"
                      >
                        <div className="min-w-0 flex-1">
                          <p className="font-semibold text-amber-800 dark:text-amber-300">
                            {bn.chainageKm.toFixed(1)} km ({bn.severity.toUpperCase()}) : {bn.reason}
                          </p>
                          <p className="text-[var(--text-secondary)]">{bn.advice}</p>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleSelectChainageWithCursor(bn.chainageKm * 1000, 1)}
                          className="min-h-9 rounded-lg border border-amber-600/40 bg-[var(--surface-card)] px-2.5 font-semibold text-[var(--text-primary)]"
                        >
                          Inspect
                        </button>
                      </div>
                    ))
                  )}
                </div>

                {/* Gear & Kit Advisor */}
                <div className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] p-3 space-y-1.5 text-xs">
                  <p className="font-semibold text-[var(--text-primary)]">
                    Objective Kit & Footwear Brief
                  </p>
                  <p className="text-[var(--text-primary)]">
                    <strong>{analyticsBundle.gear.shoeCategory}</strong> · {analyticsBundle.gear.lugDepthMm} lugs · {analyticsBundle.gear.polesRecommended ? 'Trekking poles recommended' : 'Poles optional'} · Carry at least {analyticsBundle.gear.minimumWaterCarryMl} mL between aid stations
                  </p>
                  {analyticsBundle.gear.reasons.map((reason, idx) => (
                    <p key={idx} className="text-[var(--text-secondary)]">
                      {reason}
                    </p>
                  ))}
                </div>
                  </>
                )}
              </section>
            )}
            </div>
          </aside>
        </div>
      )}

      {(activeTab === 'versions' || activeTab === 'publish') && (
        <div className="flex-1 min-h-0 overflow-y-auto p-3 space-y-4">
          <div className="flex lg:hidden items-center gap-2">
            <button
              type="button"
              onClick={() => setActiveTab('course')}
              className="min-h-11 rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] px-3 text-xs font-semibold text-[var(--text-primary)]"
            >
              Back to Map &amp; Tools
            </button>
          </div>
      {/* Versions Tab */}
      {activeTab === 'versions' && (
        <section className="rounded-2xl border border-[var(--border-default)] bg-[var(--surface-card)] p-5 space-y-4">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <h2 className="text-xl font-semibold text-[var(--text-primary)]">
                Immutable Preset Versions
              </h2>
              <p className="text-xs text-[var(--text-secondary)]">
                Freeze a reviewed draft into an immutable version. Future edits to the draft never alter courses already published to races.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={reviewNotes}
                onChange={(e) => setReviewNotes(e.target.value)}
                placeholder="Version review summary"
                className="min-h-11 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] px-3 text-xs text-[var(--text-primary)]"
              />
              <button
                type="button"
                disabled={!canPublishRoute}
                onClick={handleCreateVersion}
                className="min-h-11 rounded-xl bg-red-700 px-4 text-xs font-semibold text-white hover:bg-red-600 disabled:opacity-45 disabled:cursor-not-allowed"
              >
                Create immutable version
              </button>
            </div>
          </div>

          <div className="space-y-3">
            {presetVersions.length === 0 ? (
              <p className="text-sm text-[var(--text-secondary)]">
                No frozen versions yet for this preset. Review the draft and create v1 above.
              </p>
            ) : (
              presetVersions.map((ver) => {
                const usedIn = Object.values(store.bindings).filter((b) => b.versionId === ver.id);
                const liveUsedIn = usedIn.filter(
                  (b) =>
                    Boolean(b.currentPublicationId) &&
                    store.publications[b.currentPublicationId!]?.status === 'published',
                );
                const isActiveForSelectedDist =
                  currentBinding?.versionId === ver.id && currentPublication?.status === 'published';
                return (
                  <div
                    key={ver.id}
                    className="flex flex-col justify-between gap-3 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] p-4 sm:flex-row sm:items-center"
                  >
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="text-sm font-semibold text-[var(--text-primary)]">
                          Version {ver.versionNumber}: {ver.title}
                        </p>
                        {isActiveForSelectedDist && (
                          <span className="inline-flex items-center gap-1 rounded-md border border-emerald-600/35 bg-emerald-50 px-2 py-0.5 text-xs font-semibold text-emerald-800 dark:border-emerald-400/40 dark:bg-emerald-950/70 dark:text-emerald-300">
                            <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" aria-hidden="true" />
                            Active on {distLabel}
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-[var(--text-secondary)]">
                        {(ver.distanceM / 1000).toFixed(2)} km · +{Math.round(ver.elevationGainM)} m · Hash {ver.geometryHash}
                      </p>
                      <p className="text-xs text-[var(--text-secondary)]">
                        Notes: {ver.reviewNotes} ·{' '}
                        {liveUsedIn.length > 0
                          ? `Active on ${liveUsedIn.map((b) => b.distanceLabel).join(', ')}`
                          : usedIn.length > 0
                            ? `Bound (not live): ${usedIn.map((b) => b.distanceLabel).join(', ')}`
                            : 'Not currently bound'}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedVersionId(ver.id);
                        setActiveTab('publish');
                      }}
                      className="min-h-11 rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] px-3 text-xs font-semibold text-[var(--text-primary)] hover:border-red-600/50"
                    >
                      Bind to race distance
                    </button>
                  </div>
                );
              })
            )}
          </div>
        </section>
      )}

      {/* Publish, Race Binding, Freeze & Legacy Migration Tab */}
      {activeTab === 'publish' && (
        <div className="space-y-4">
          <section className="rounded-2xl border border-[var(--border-default)] bg-[var(--surface-card)] p-5 space-y-4">
            <h2 className="text-xl font-semibold text-[var(--text-primary)]">
              Race Distance Binding & Publication Review
            </h2>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="text-xs font-semibold text-[var(--text-secondary)] space-y-1">
                <label htmlFor="route-publish-race" className="block">Target race</label>
                <Select
                  id="route-publish-race"
                  value={targetRace.id}
                  onChange={setTargetRaceId}
                  searchable={allRaces.length >= 6}
                  searchPlaceholder="Filter target races..."
                  surface="inset"
                  size="md"
                  triggerClassName="font-normal"
                  options={allRaces.map((r) => ({
                    value: r.id,
                    label: `${r.name} (${r.date})`,
                  }))}
                />
              </div>
              <div className="text-xs font-semibold text-[var(--text-secondary)] space-y-1">
                <label htmlFor="route-publish-distance" className="block">Distance category</label>
                <Select
                  id="route-publish-distance"
                  value={targetDistanceId}
                  onChange={setTargetDistanceId}
                  surface="inset"
                  size="md"
                  triggerClassName="font-normal"
                  options={buildDistanceOptions(true)}
                />
              </div>
              <div className="text-xs font-semibold text-[var(--text-secondary)] space-y-1">
                <label htmlFor="route-publish-version" className="block">Immutable preset version</label>
                <Select
                  id="route-publish-version"
                  value={selectedVersion?.id || ''}
                  onChange={setSelectedVersionId}
                  surface="inset"
                  size="md"
                  triggerClassName="font-normal"
                  options={
                    presetVersions.length === 0
                      ? [{ value: '', label: 'Create a version first' }]
                      : presetVersions.map((v) => {
                          const isLiveVersion =
                            currentBinding?.versionId === v.id &&
                            currentPublication?.status === 'published';
                          return {
                            value: v.id,
                            label: `v${v.versionNumber} (${(v.distanceM / 1000).toFixed(2)} km measured)`,
                            ...(isLiveVersion
                              ? {
                                  accentDot: '#10b981',
                                  badge: 'Active',
                                  badgeTone: 'success' as const,
                                }
                              : {}),
                          };
                        })
                  }
                />
              </div>
            </div>

            {selectedDistanceObj && (
              <div className="grid grid-cols-1 gap-3 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] p-4 sm:grid-cols-3 text-xs">
                <div>
                  <p className="text-[var(--text-secondary)]">Advertised category distance</p>
                  <p className="mt-0.5 text-base font-semibold text-[var(--text-primary)]">
                    {selectedDistanceObj.km} km ({selectedDistanceObj.label})
                  </p>
                </div>
                <div>
                  <p className="text-[var(--text-secondary)]">
                    {selectedVersion ? 'Measured GPX course distance' : 'Current draft distance'}
                  </p>
                  <p className="mt-0.5 text-base font-semibold text-[var(--text-primary)]">
                    {selectedVersion
                      ? `${(selectedVersion.distanceM / 1000).toFixed(2)} km`
                      : hasRoutePath
                        ? `${(processedRoute.distanceM / 1000).toFixed(2)} km draft`
                        : 'No route yet'}
                  </p>
                </div>
                <div>
                  <p className="text-[var(--text-secondary)]">Active configuration</p>
                  <p
                    className={`mt-0.5 text-base font-semibold ${
                      currentPublication?.status === 'published'
                        ? 'text-emerald-700 dark:text-emerald-300'
                        : currentPublication?.status === 'withdrawn'
                          ? 'text-amber-700 dark:text-amber-300'
                          : 'text-[var(--text-secondary)]'
                    }`}
                  >
                    {currentPublication?.status === 'published'
                      ? `${activeBoundPreset?.title || currentPublication.raceName} · v${currentPublication.versionNumber} (Active)`
                      : currentPublication?.status === 'withdrawn'
                        ? `v${currentPublication.versionNumber} (Withdrawn)`
                        : 'No active configuration'}
                  </p>
                </div>
              </div>
            )}

            {/* Pre-publish validation issues */}
            <div className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] p-4 space-y-2 text-xs">
              <p className="font-semibold text-[var(--text-primary)]">
                Pre-Publish Readiness Checklist
              </p>
              {readiness.issues.length === 0 ? (
                <p className="text-emerald-700 dark:text-emerald-400">
                  All geometry, marker anchor, checkpoint order, and landmark photo checks passed.
                </p>
              ) : (
                readiness.issues.map((issue) => (
                  <p
                    key={issue.code}
                    className={
                      issue.severity === 'error'
                        ? 'font-semibold text-red-700 dark:text-red-300'
                        : 'text-amber-700 dark:text-amber-300'
                    }
                  >
                    {issue.severity === 'error' ? 'Blocking: ' : 'Review: '}
                    {issue.message}
                  </p>
                ))
              )}
            </div>

            {/* Automatic Philippines Terrain & Imagery Tile Preparation & Refresh */}
            <div className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] p-4 space-y-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="font-semibold text-[var(--text-primary)]">
                    Philippines Terrain & Imagery Pipeline (Auto-Prepared from GPX)
                  </p>
                  <p className="text-[var(--text-secondary)]">
                    {!hasRoutePath
                      ? 'Unconfigured course draft'
                      : `${draftTileManifest.islandGroup} · ${draftTileManifest.province} · ${draftTileManifest.imageryPeriod} · ${RACEPULSE_TERRAIN_LABEL}`}
                  </p>
                </div>
                {hasRoutePath && (
                  <span
                    className={`rounded-lg px-2.5 py-1 font-semibold ${
                      draftTileManifest.validation.passed
                        ? 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-300'
                        : 'bg-red-700/15 text-red-700 dark:text-red-300'
                    }`}
                  >
                    {draftTileManifest.validation.passed ? 'Tiles validated' : 'Tile validation failed'}
                  </span>
                )}
              </div>
              {!hasRoutePath ? (
                <p className="text-[var(--text-secondary)]">
                  No route geometry configured yet. Draw, paint, record GPS, or import a GPX course before preparing imagery and elevation tiles.
                </p>
              ) : (
                <>
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    <div>
                      <span className="text-[var(--text-secondary)]">Imagery date</span>
                      <p className="font-mono font-semibold text-[var(--text-primary)]">
                        {draftTileManifest.imageryDate}
                      </p>
                    </div>
                    <div>
                      <span className="text-[var(--text-secondary)]">Cloud mask fill</span>
                      <p className="font-mono font-semibold text-[var(--text-primary)]">
                        {draftTileManifest.cloudMaskCheck.routeCorridorCloudPct}% via {draftTileManifest.cloudMaskCheck.patchedFromMosaicQuarter}
                      </p>
                    </div>
                    <div>
                      <span className="text-[var(--text-secondary)]">Course detail tiles</span>
                      <p className="font-mono font-semibold text-[var(--text-primary)]">
                        {draftTileManifest.validation.courseDetailTileCount} tiles (z12-16)
                      </p>
                    </div>
                    <div>
                      <span className="text-[var(--text-secondary)]">CDN storage est.</span>
                      <p className="font-mono font-semibold text-[var(--text-primary)]">
                        {((draftTileManifest.validation.estimatedImageryBytes + draftTileManifest.validation.estimatedDemBytes) / 1024).toFixed(0)} KB
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={handleWeeklyImageryCheck}
                      className="min-h-11 lg:min-h-10 rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] px-3 font-semibold text-[var(--text-primary)] hover:border-red-600/50"
                    >
                      Run weekly clear-imagery check
                    </button>
                    <button
                      type="button"
                      onClick={handleQuarterlyMosaicRefresh}
                      className="min-h-11 lg:min-h-10 rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] px-3 font-semibold text-[var(--text-primary)] hover:border-red-600/50"
                    >
                      Refresh quarterly national mosaic
                    </button>
                  </div>
                </>
              )}
            </div>

            {/* Race-Day Freeze Guard */}
            <div className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] p-4 space-y-2 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="flex items-center gap-2 font-semibold text-[var(--text-primary)]">
                  <ShieldAlert className="h-4 w-4 text-amber-600 dark:text-amber-400" aria-hidden="true" />
                  Race-Day Freeze Status: {raceStarted ? 'Active (timing started)' : 'Unlocked (pre-race)'}
                </span>
                {demoMode && targetRace.id === DEMO_BAGUIO_RACE.id && (
                  <button
                    type="button"
                    onClick={() => setSimulatedRaceFreeze((v) => !v)}
                    className="min-h-11 lg:min-h-9 rounded-lg border border-[var(--border-default)] bg-[var(--surface-card)] px-2.5 font-semibold"
                  >
                    {simulatedRaceFreeze ? 'Clear test freeze' : 'Simulate active gun start'}
                  </button>
                )}
              </div>
              {raceStarted && (
                <div className="space-y-2 pt-1">
                  <label className="flex items-center gap-2 font-semibold text-amber-800 dark:text-amber-300">
                    <input
                      type="checkbox"
                      checked={overrideFreeze}
                      onChange={(e) => setOverrideFreeze(e.target.checked)}
                    />
                    Override race-day freeze for emergency course correction (timing records remain unchanged)
                  </label>
                  <input
                    type="text"
                    value={publishReason}
                    onChange={(e) => setPublishReason(e.target.value)}
                    placeholder="Written correction reason (required when overriding freeze)"
                    className="min-h-10 w-full rounded-lg border border-[var(--border-default)] bg-[var(--surface-card)] px-3 text-xs text-[var(--text-primary)]"
                  />
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={!canPublishRoute || !canAssignRoute || !selectedVersion || !readiness.ready}
                onClick={handlePublishBinding}
                className="min-h-11 rounded-xl bg-red-700 px-4 text-xs font-semibold text-white hover:bg-red-600 disabled:opacity-50"
              >
                Publish course to {targetDistanceId}
              </button>
              <button
                type="button"
                disabled={!canPublishRoute || !canAssignRoute}
                onClick={handleQuickAttachAndPublish}
                className="min-h-11 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] px-4 text-xs font-semibold text-[var(--text-primary)] hover:border-red-600/50 disabled:opacity-50"
              >
                Save, version &amp; attach draft to {targetDistanceId || 'event'}
              </button>
              {currentPublication && onNavigateUrl && (
                <a
                  href={buildRaceCoursePath(targetRace.id, targetDistanceId)}
                  onClick={(e) => {
                    e.preventDefault();
                    onNavigateUrl(buildRaceCoursePath(targetRace.id, targetDistanceId));
                  }}
                  className="inline-flex min-h-11 items-center rounded-xl border border-[var(--border-default)] px-4 text-xs font-semibold text-[var(--text-primary)] hover:border-red-600/50"
                >
                  Open public course view
                </a>
              )}
              {canPublishRoute && (
                <button
                  type="button"
                  disabled={resyncBusy}
                  onClick={() => void handleResyncPublishedCourses()}
                  className="min-h-11 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] px-4 text-xs font-semibold text-[var(--text-primary)] hover:border-red-600/50 disabled:opacity-50"
                >
                  {resyncBusy ? 'Re-syncing courses...' : 'Re-sync published courses'}
                </button>
              )}
            </div>

            {(currentPublication && cloudSyncByPubId[currentPublication.id]) || resyncSummary ? (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] px-3 py-2 text-xs">
                {currentPublication && cloudSyncByPubId[currentPublication.id] ? (
                  (() => {
                    const syncEntry = cloudSyncByPubId[currentPublication.id];
                    if (syncEntry.state === 'pending') {
                      return (
                        <span role="status" className="font-semibold text-[var(--text-secondary)]">
                          Syncing course and timing checkpoints...
                        </span>
                      );
                    }
                    if (syncEntry.state === 'synced') {
                      return (
                        <span role="status" className="font-semibold text-emerald-700 dark:text-emerald-400">
                          Live for runners · Race Setup synced
                        </span>
                      );
                    }
                    return (
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          role={syncEntry.state === 'failed' ? 'alert' : 'status'}
                          className={
                            syncEntry.state === 'failed'
                              ? 'font-semibold text-red-700 dark:text-red-400'
                              : 'font-semibold text-[var(--text-secondary)]'
                          }
                        >
                          {syncEntry.message || 'Cloud sync needs attention.'}
                        </span>
                        <button
                          type="button"
                          onClick={() => void retryPublicationCloudSync(currentPublication.id)}
                          className="min-h-9 rounded-lg border border-[var(--border-default)] bg-[var(--surface-card)] px-2.5 font-semibold text-[var(--text-primary)] hover:border-red-600/50"
                        >
                          Retry
                        </button>
                      </div>
                    );
                  })()
                ) : (
                  <span />
                )}
                {resyncSummary && (
                  <span role="status" className="font-mono text-[var(--text-secondary)]">
                    {resyncSummary}
                  </span>
                )}
              </div>
            ) : null}

            {/* Withdraw & Rollback Controls */}
            {currentPublication && (
              <div className="grid grid-cols-1 gap-4 border-t border-[var(--border-default)] pt-4 lg:grid-cols-2">
                <div className="space-y-2 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] p-3 text-xs">
                  <p className="font-semibold text-[var(--text-primary)]">Withdraw current publication</p>
                  <input
                    type="text"
                    value={withdrawReason}
                    onChange={(e) => setWithdrawReason(e.target.value)}
                    placeholder="Reason for withdrawal (e.g., road closure diversion)"
                    className="min-h-10 w-full rounded-lg border border-[var(--border-default)] bg-[var(--surface-card)] px-2.5 text-xs text-[var(--text-primary)]"
                  />
                  <button
                    type="button"
                    disabled={!canPublishRoute}
                    onClick={handleWithdrawPublication}
                    className="min-h-11 lg:min-h-10 rounded-xl border border-red-500/40 px-3 font-semibold text-red-700 hover:bg-red-500/10 dark:text-red-300 disabled:opacity-45 disabled:cursor-not-allowed"
                  >
                    Withdraw published course
                  </button>
                </div>

                <div className="space-y-2 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] p-3 text-xs">
                  <p className="font-semibold text-[var(--text-primary)]">Roll back to prior version</p>
                  {priorPublications.length === 0 ? (
                    <p className="text-[var(--text-secondary)]">
                      No earlier publication exists for this distance yet.
                    </p>
                  ) : (
                    priorPublications.slice(0, 3).map((prev) => (
                      <div key={prev.id} className="flex items-center justify-between gap-2">
                        <span>
                          v{prev.versionNumber} ({new Date(prev.publishedAt).toLocaleDateString()})
                        </span>
                        <button
                          type="button"
                          disabled={!canAssignRoute}
                          onClick={() => handleRollback(prev.id)}
                          className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-[var(--border-default)] bg-[var(--surface-card)] px-2.5 font-semibold disabled:opacity-45 disabled:cursor-not-allowed"
                        >
                          <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                          Restore v{prev.versionNumber}
                        </button>
                      </div>
                    ))
                  )}
                </div>
              </div>
            )}
          </section>

          {/* Legacy GPX Migration */}
          <section className="rounded-2xl border border-[var(--border-default)] bg-[var(--surface-card)] p-5 space-y-3">
            <h2 className="text-xl font-semibold text-[var(--text-primary)]">
              Legacy GPX Migration
            </h2>
            <p className="text-xs text-[var(--text-secondary)]">
              Import existing race GPX uploads into Route Studio drafts without breaking legacy course links or duplicating prior imports.
            </p>
            {legacyRaces.length === 0 ? (
              <p className="text-xs text-[var(--text-secondary)]">
                No legacy GPX uploads detected across your races.
              </p>
            ) : (
              <div className="space-y-2">
                {legacyRaces.map((r) => {
                  const res = migrationResults[r.id];
                  return (
                    <div
                      key={r.id}
                      className="flex flex-col justify-between gap-3 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] p-3 sm:flex-row sm:items-center text-xs"
                    >
                      <div className="space-y-1">
                        <p className="font-semibold text-[var(--text-primary)]">{r.name}</p>
                        <p className="text-[var(--text-secondary)]">
                          {r.routeGpxFileName || r.routeMapUrl || 'Legacy route'} · {r.distances.length} distance(s)
                        </p>
                        {res && (
                          <p className="font-semibold text-red-700 dark:text-red-400">
                            {res.status}: {res.message}
                          </p>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        {r.distances.length > 1 && (
                          <Select
                            aria-label={`Select distance for migrating ${r.name}`}
                            value={migrationDistanceByRace[r.id] || ''}
                            onChange={(value) =>
                              setMigrationDistanceByRace((prev) => ({
                                ...prev,
                                [r.id]: value,
                              }))
                            }
                            surface="card"
                            size="sm"
                            className="w-auto min-w-[150px]"
                            triggerClassName="font-normal"
                            options={[
                              { value: '', label: 'Choose category' },
                              ...r.distances.map((d) => ({ value: d.id, label: d.label })),
                            ]}
                          />
                        )}
                        <button
                          type="button"
                          onClick={() => void handleMigrateLegacy(r, true)}
                          className="min-h-10 rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] px-3 font-semibold"
                        >
                          Dry run
                        </button>
                        <button
                          type="button"
                          disabled={!canEditRoute}
                          onClick={() => void handleMigrateLegacy(r, false)}
                          className="inline-flex min-h-10 items-center gap-1 rounded-xl bg-red-700 px-3 font-semibold text-white hover:bg-red-600 disabled:opacity-45 disabled:cursor-not-allowed"
                        >
                          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                          Import draft
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Audit History */}
          <section className="rounded-2xl border border-[var(--border-default)] bg-[var(--surface-card)] p-5 space-y-3">
            <h2 className="text-xl font-semibold text-[var(--text-primary)]">
              Course Audit History
            </h2>
            <div className="max-h-56 space-y-1.5 overflow-y-auto text-xs">
              {store.audit.slice(0, 20).map((ev) => (
                <div
                  key={ev.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] px-3 py-2"
                >
                  <div>
                    <span className="font-semibold text-[var(--text-primary)]">
                      {ev.action}
                    </span>{' '}
                    <span className="text-[var(--text-secondary)]">
                      by {ev.actorName}
                      {ev.reason ? ` (${ev.reason})` : ''}
                    </span>
                  </div>
                  <span className="font-mono text-[var(--text-secondary)]">
                    {new Date(ev.at).toLocaleString('en-PH')}
                  </span>
                </div>
              ))}
            </div>
          </section>
        </div>
      )}
        </div>
      )}

      {/* Mobile Sticky Bottom Thumb-Zone Dock */}
      <div
        className={`lg:hidden relative z-10 shrink-0 border-t border-[var(--border-default)] bg-[var(--surface-card)] px-2.5 pt-2 ${
          onBackHome
            ? 'pb-[max(0.5rem,env(safe-area-inset-bottom))]'
            : 'pb-2 min-[600px]:pb-[max(0.5rem,env(safe-area-inset-bottom))]'
        } grid grid-cols-3 gap-2`}
      >
        {gpsState.status !== 'tracking' ? (
          <button
            type="button"
            onClick={handleStartGpsTracking}
            className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] px-2 text-xs font-semibold text-[var(--text-primary)]"
          >
            <Play className="h-4 w-4 text-red-600 dark:text-red-400" aria-hidden="true" />
            <span>Track GPS</span>
          </button>
        ) : (
          <button
            type="button"
            onClick={handleStopGpsTracking}
            className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-xl border border-amber-500/60 bg-amber-500/15 px-2 text-xs font-semibold text-amber-800 dark:text-amber-300"
          >
            <Square className="h-4 w-4" aria-hidden="true" />
            <span>Pause GPS</span>
          </button>
        )}
        <button
          type="button"
          onClick={() => setMobileInspectorOpen(true)}
          className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-xl bg-red-700 px-2 text-xs font-semibold text-white hover:bg-red-600"
        >
          <SlidersHorizontal className="h-4 w-4" aria-hidden="true" />
          <span>Inspector</span>
        </button>
        <button
          type="button"
          disabled={!canEditRoute}
          onClick={handleSaveDraft}
          className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] px-2 text-xs font-semibold text-[var(--text-primary)] disabled:opacity-45"
        >
          <Save className="h-4 w-4" aria-hidden="true" />
          <span>Save {dirty ? '*' : ''}</span>
        </button>
      </div>
    </div>
  );
}
