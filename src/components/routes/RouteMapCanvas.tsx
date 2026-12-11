import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as maplibregl from 'maplibre-gl';
import maplibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import 'maplibre-gl/dist/maplibre-gl.css';
import {
  Compass,
  Crosshair,
  Focus,
  Globe,
  Layers,
  LocateFixed,
  LocateOff,
  Lock,
  Maximize2,
  Minimize2,
  Minus,
  Moon,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Sun,
  Trash2,
  X,
} from 'lucide-react';
import type { ProcessedRoute } from '../../lib/routes/geometry';
import { projectCoordinateToRoute } from '../../lib/routes/anchoring';
import type { CourseCoordinate } from '../../lib/routes/courseEditing';
import { distanceBetween } from '../../lib/routes/courseEditing';
import { clampMapPopoverPosition, computeMarkerScreenOffset } from '../../lib/routes/markerActions';
import {
  applyMap2D3DBuildingVisibility,
  applySatelliteHybridRoadStyling,
  buildRasterBasemapStyle,
  createPhilippinesTransformRequest,
  defaultBasemapForTheme,
  ensureRasterBasemapProtocolRegistered,
  findFirstVectorOverlayLayerId,
  getBasemapOption,
  getMapProviderConfig,
  resolveAndClipPhilippinesVectorStyle,
  supportsWebGL,
  type MapBasemapStyle,
  type MapProviderId,
  type MapThemeMode,
} from '../../lib/routes/mapProviders';
import {
  buildGpsAccuracyCircleGeoJson,
} from '../../lib/routes/gpsFilter';
import {
  normalizeAngleDeg,
  shortestAngleDeltaDeg,
  type FusedHeadingSource,
} from '../../lib/routes/compassFusion';
import {
  stepAngularSpring,
  type AngularSpringState,
  type MapLocationButtonState,
} from '../../lib/routes/compassSmoothing';
import type { HeadingStream } from '../../lib/routes/headingStream';
import CompassHud from './CompassHud';
import { buildLiveTrailGeoJson, type LiveTrailSegment } from '../../lib/runs/liveTrailTrack';
import {
  ensureOfflineVectorProtocolRegistered,
} from '../../lib/routes/offlineMapCache';
import {
  ensurePhilippinesMapProtocolRegistered,
  PHILIPPINES_MAX_BOUNDS,
  PHILIPPINES_NATIONAL_BOUNDS,
  PHILIPPINES_SOURCE_BOUNDS,
  recordCourseFirstLoadMs,
  registerCourseCorridorForTiles,
  setSimulateTileFailure,
} from '../../lib/routes/philippinesMapTiles';
import type {
  CanonicalSegmentInput,
  CourseMapLayerProvenance,
  RouteAnchorCandidate,
  RouteMarker,
  RouteSelectionState,
  RouteSurfaceType,
  TerrainScenarioTag,
} from '../../lib/routes/types';
import type { RouteSnapPin } from '../../lib/social/types';

if (typeof window !== 'undefined') {
  maplibregl.setWorkerUrl(maplibreWorkerUrl);
  ensurePhilippinesMapProtocolRegistered(maplibregl);
  ensureOfflineVectorProtocolRegistered(maplibregl);
  ensureRasterBasemapProtocolRegistered(maplibregl);
}

const ROUTE_CHEVRON_IMAGE_ID = 'rp-route-chevron';

function buildRouteChevronImageData(): { width: number; height: number; data: Uint8Array } {
  const size = 16;
  const data = new Uint8Array(size * size * 4);
  const putPixel = (x: number, y: number, alpha: number) => {
    if (x < 0 || y < 0 || x >= size || y >= size) return;
    const idx = (y * size + x) * 4;
    const nextA = Math.min(255, Math.max(data[idx + 3], Math.round(alpha * 255)));
    data[idx] = 255;
    data[idx + 1] = 255;
    data[idx + 2] = 255;
    data[idx + 3] = nextA;
  };
  for (let t = 0; t <= 5; t += 0.35) {
    const x = 5 + t;
    const yTop = 3 + t;
    const yBot = 13 - t;
    for (let dx = -1; dx <= 1; dx += 1) {
      putPixel(Math.round(x + dx * 0.5), Math.round(yTop), dx === 0 ? 1 : 0.65);
      putPixel(Math.round(x + dx * 0.5), Math.round(yBot), dx === 0 ? 1 : 0.65);
    }
  }
  return { width: size, height: size, data };
}

function pickNiceScaleMeters(targetM: number): number {
  const steps = [10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000, 50000, 100000, 200000];
  for (const s of steps) {
    if (s >= targetM) return s;
  }
  return 200000;
}

export type MapDrawMode = 'view' | 'set-start' | 'paint' | 'draw' | 'erase' | 'edit' | 'place-marker';
export type MapColorMode = 'default' | 'gradient' | 'surface';

function visibleRoadLines(map: maplibregl.Map): CourseCoordinate[][] {
  try {
    const layers = (map.getStyle()?.layers || []).filter(layer => layer.type === 'line' && 'source-layer' in layer && layer['source-layer'] === 'transportation').map(layer => layer.id);
    if (!layers.length) return [];
    const lines: CourseCoordinate[][] = [];
    for (const feature of map.queryRenderedFeatures(undefined, { layers })) {
      if (['rail', 'transit', 'motorway', 'aerialway', 'ferry'].includes(String(feature.properties?.class))) continue;
      const shape = feature.geometry;
      const parts = shape.type === 'LineString' ? [shape.coordinates] : shape.type === 'MultiLineString' ? shape.coordinates : [];
      for (const part of parts) {
        if (part.length >= 2 && part.length <= 5000) lines.push(part.map(([lon, lat]) => ({ lat, lon })));
        if (lines.length >= 1000) return lines;
      }
    }
    return lines;
  } catch { return []; }
}

const PAINT_CURSOR =
  `url("data:image/svg+xml,${encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="28" height="28" viewBox="0 0 28 28"><circle cx="6" cy="22" r="4" fill="#ea580c" stroke="#ffffff" stroke-width="1.5"/><path d="M8 16L22 2l4 4L12 20z" fill="#ffffff" stroke="#18181b" stroke-width="1.5"/></svg>',
  )}") 6 22, crosshair`;

const ERASE_CURSOR =
  `url("data:image/svg+xml,${encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="28" height="28" viewBox="0 0 28 28"><path d="M16 4l8 8-10 10H6l-2-2 12-16z" fill="#fca5a5" stroke="#991b1b" stroke-width="1.8"/><circle cx="14" cy="14" r="2" fill="#dc2626"/></svg>',
  )}") 10 20, cell`;

export interface LiveParticipantPin {
  id: string;
  lat: number;
  lon: number;
  status: 'live' | 'last-known' | 'off-course' | 'rfid-checkpoint' | 'finished';
  selected?: boolean;
}

function participantPinColor(status: LiveParticipantPin['status']) {
  return status === 'live'
    ? '#059669'
    : status === 'rfid-checkpoint'
      ? '#2563eb'
      : status === 'last-known'
        ? '#a16207'
        : status === 'off-course'
          ? '#ea580c'
          : '#64748b';
}

interface RouteMapCanvasProps {
  passedCheckpointIds?: string[];
  route: ProcessedRoute;
  routeIdentityKey?: string;
  comparisonRoute?: ProcessedRoute | null;
  comparisonLabel?: string;
  markers: RouteMarker[];
  selection: RouteSelectionState;
  selectedMarkerId?: string;
  activePass?: number;
  theme: MapThemeMode;
  onToggleMapTheme?: (next: MapThemeMode) => void;
  basemapStyle?: MapBasemapStyle;
  onBasemapStyleChange?: (next: MapBasemapStyle) => void;
  showMarkerLabels?: boolean;
  colorMode?: MapColorMode;
  heightClassName?: string;
  editable?: boolean;
  drawMode?: MapDrawMode;
  eraseRadiusM?: number;
  paintSpacingM?: number;
  mapPanLocked?: boolean;
  isFullscreen?: boolean;
  fullscreenContainerManaged?: boolean;
  onToggleFullscreen?: () => void;
  studioOverlaySlot?: React.ReactNode;
  topLeftOverlay?: React.ReactNode;
  gpsLivePosition?: {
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
  compassHud?: {
    headingDeg: number | null;
    source?: FusedHeadingSource;
    needsCalibration?: boolean;
    permissionState?: 'granted' | 'prompt' | 'denied' | 'unsupported';
    onRequestPermission?: () => void;
  } | null;
  gpsBreadcrumbPoints?: Array<{ lat: number; lon: number }>;
  gpsBreadcrumbSegments?: LiveTrailSegment[];
  gpsMatchedCourseSegments?: LiveTrailSegment[];
  liveParticipantPins?: LiveParticipantPin[];
  onSelectParticipant?: (id: string) => void;
  fitParticipantPinsNonce?: number;
  locateStatus?: 'idle' | 'locating' | 'active' | 'denied' | 'unavailable' | 'error';
  locationState?: MapLocationButtonState;
  onLocateMe?: () => void;
  onCenterOnUser?: () => void;
  onUserPanMap?: () => void;
  onMapCanvasTap?: () => void;
  selectedMarkerOverlay?: React.ReactNode;
  routeSnaps?: RouteSnapPin[];
  selectedSnapId?: string;
  onSelectSnap?: (snap: RouteSnapPin) => void;
  snapOverlay?: React.ReactNode;
  imageryEnabled?: boolean;
  onToggleImagery?: (enabled: boolean) => void;
  is3DEnabled?: boolean;
  onToggle3D?: (enabled: boolean) => void;
  hideBuiltInLayerToggles?: boolean;
  compactControls?: boolean;
  hideHud?: boolean;
  provenance?: CourseMapLayerProvenance;
  courseScopeId?: string;
  simulateTileError?: boolean;
  onSelectChainage?: (chainageM: number, passNumber?: number) => void;
  onSelectMarker?: (marker: RouteMarker) => void;
  onMarkerContextMenu?: (marker: RouteMarker) => void;
  onRouteLineClick?: (hit: {
    latitude: number;
    longitude: number;
    chainageM: number;
    passNumber: number;
    candidates: RouteAnchorCandidate[];
  }) => void;
  onEmptyMapClick?: () => void;
  anchoredOverlay?: {
    lat: number;
    lon: number;
    width?: number;
    height?: number;
    content: React.ReactNode;
  } | null;
  moveMarkerTargetName?: string | null;
  onMapClickCoordinate?: (
    lat: number,
    lon: number,
    projection: {
      chainageM: number;
      passNumber: number;
      candidates: RouteAnchorCandidate[];
      roadLines?: CourseCoordinate[][];
      roadSnapToleranceM?: number;
    },
  ) => void;
  onDrawnSegmentsChange?: (segments: CanonicalSegmentInput[]) => void;
  onPaintStrokeCommit?: (points: Array<{ lat: number; lon: number }>) => void;
  onEraseAtCoordinate?: (lat: number, lon: number) => void;
  cursorVisible?: boolean;
  onPlaceStartPoint?: (lat: number, lon: number) => Promise<boolean> | boolean | void;
  onRemoveStartPoint?: () => void;
  onRequestStartPointMode?: () => void;
  flyToTrigger?: { lat: number; lon: number; zoom?: number; nonce: number } | null;
  onCameraMove?: (lat: number, lon: number, zoom?: number) => void;
  onSimulatedGpsMapTap?: (lat: number, lon: number) => void;
}

function markerColorForKind(kind: RouteMarker['kind']): { bg: string; label: string } {
  switch (kind) {
    case 'start':
      return { bg: '#16a34a', label: 'S' };
    case 'finish':
      return { bg: '#dc2626', label: 'F' };
    case 'timing':
      return { bg: '#7c3aed', label: 'T' };
    case 'aid':
      return { bg: '#d97706', label: 'A' };
    case 'water':
      return { bg: '#0891b2', label: 'W' };
    case 'medical':
      return { bg: '#ef4444', label: '+' };
    case 'hazard':
      return { bg: '#ea580c', label: '!' };
    case 'landmark':
      return { bg: '#059669', label: 'L' };
  }
}

function snapPinColorForVisibility(visibility: RouteSnapPin['visibility']): string {
  switch (visibility) {
    case 'friends':
      return '#059669';
    case 'close_friends':
      return '#d97706';
    case 'public':
    default:
      return '#0284c7';
  }
}

function buildCameraSvgNode(): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', '14');
  svg.setAttribute('height', '14');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', '#ffffff');
  svg.setAttribute('stroke-width', '2.2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');

  const body = document.createElementNS(ns, 'path');
  body.setAttribute(
    'd',
    'M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z',
  );
  const lens = document.createElementNS(ns, 'circle');
  lens.setAttribute('cx', '12');
  lens.setAttribute('cy', '13');
  lens.setAttribute('r', '3');
  svg.appendChild(body);
  svg.appendChild(lens);
  return svg;
}

function buildRouteGeoJson(route: ProcessedRoute, drawnOnly: boolean) {
  return {
    type: 'FeatureCollection' as const,
    features: route.displaySegments
      .filter((seg) => seg.length >= 2 && (drawnOnly ? seg[0].sourceKind === 'drawn' : seg[0].sourceKind !== 'drawn'))
      .map((seg, idx) => ({
        type: 'Feature' as const,
        properties: { segmentIndex: idx, sourceKind: seg[0].sourceKind },
        geometry: {
          type: 'LineString' as const,
          coordinates: seg.map((pt) => [pt.longitude, pt.latitude]),
        },
      })),
  };
}

function colorForGradientPct(gradePct: number | undefined): string {
  const g = gradePct ?? 0;
  if (g < -3) return '#0284c7';
  if (g <= 3) return '#16a34a';
  if (g <= 6) return '#eab308';
  if (g <= 10) return '#ea580c';
  return '#b91c1c';
}

function colorForSurface(
  surface: RouteSurfaceType | undefined,
  scenario: TerrainScenarioTag | undefined,
  theme: MapThemeMode,
): string {
  if (scenario === 'mud-hazard' || scenario === 'river-crossing' || surface === 'technical') {
    return '#dc2626';
  }
  if (scenario === 'stairs' || surface === 'boardwalk') return '#0284c7';
  if (surface === 'gravel') return '#d97706';
  if (surface === 'dirt') return '#b45309';
  if (surface === 'grass') return '#16a34a';
  if (surface === 'singletrack') return '#15803d';
  return theme === 'dark' ? '#d4d4d8' : '#3f3f46';
}

function buildColorStyledGeoJson(
  route: ProcessedRoute,
  colorMode: MapColorMode,
  theme: MapThemeMode,
) {
  if (colorMode === 'default') {
    return { type: 'FeatureCollection' as const, features: [] };
  }
  const features: Array<{
    type: 'Feature';
    properties: { color: string };
    geometry: { type: 'LineString'; coordinates: [[number, number], [number, number]] };
  }> = [];

  for (const seg of route.displaySegments) {
    for (let i = 1; i < seg.length; i += 1) {
      const a = seg[i - 1];
      const b = seg[i];
      const color =
        colorMode === 'gradient'
          ? colorForGradientPct(b.gradePct ?? a.gradePct)
          : colorForSurface(b.surfaceType ?? a.surfaceType, b.terrainScenario ?? a.terrainScenario, theme);
      features.push({
        type: 'Feature',
        properties: { color },
        geometry: {
          type: 'LineString',
          coordinates: [
            [a.longitude, a.latitude],
            [b.longitude, b.latitude],
          ],
        },
      });
    }
  }
  return { type: 'FeatureCollection' as const, features };
}

function SchematicMapFallback({
  route,
  markers,
  selection,
  selectedMarkerId,
  routeSnaps = [],
  selectedSnapId,
  cursorVisible = true,
  editable = false,
  drawMode = 'view',
  gpsLivePosition,
  liveParticipantPins = [],
  onSelectParticipant,
  locateStatus = 'idle',
  onLocateMe,
  onCenterOnUser,
  onSelectMarker,
  onSelectSnap,
  onSelectChainage,
  onPlaceStartPoint,
}: {
  route: ProcessedRoute;
  markers: RouteMarker[];
  selection: RouteSelectionState;
  selectedMarkerId?: string;
  routeSnaps?: RouteSnapPin[];
  selectedSnapId?: string;
  cursorVisible?: boolean;
  editable?: boolean;
  drawMode?: MapDrawMode;
  gpsLivePosition?: { lat: number; lon: number; accuracyM: number } | null;
  liveParticipantPins?: LiveParticipantPin[];
  onSelectParticipant?: (id: string) => void;
  locateStatus?: 'idle' | 'locating' | 'active' | 'denied' | 'unavailable' | 'error';
  onLocateMe?: () => void;
  onCenterOnUser?: () => void;
  onSelectMarker?: (marker: RouteMarker) => void;
  onSelectSnap?: (snap: RouteSnapPin) => void;
  onSelectChainage?: (chainageM: number, passNumber?: number) => void;
  onPlaceStartPoint?: (lat: number, lon: number) => Promise<boolean> | boolean | void;
}) {
  const width = 800;
  const height = 420;
  const pad = 36;
  const west = liveParticipantPins.reduce((bound, pin) => Math.min(bound, pin.lon), route.bounds.west);
  const south = liveParticipantPins.reduce((bound, pin) => Math.min(bound, pin.lat), route.bounds.south);
  const east = liveParticipantPins.reduce((bound, pin) => Math.max(bound, pin.lon), route.bounds.east);
  const north = liveParticipantPins.reduce((bound, pin) => Math.max(bound, pin.lat), route.bounds.north);
  const lonSpan = Math.max(0.0001, east - west);
  const latSpan = Math.max(0.0001, north - south);
  const scale = Math.min((width - pad * 2) / lonSpan, (height - pad * 2) / latSpan);

  const project = (lat: number, lon: number) => ({
    x: pad + (lon - west) * scale,
    y: height - pad - (lat - south) * scale,
  });

  const selPt = project(selection.latitude, selection.longitude);
  const gpsPtRaw = gpsLivePosition ? project(gpsLivePosition.lat, gpsLivePosition.lon) : null;
  const gpsPt = gpsPtRaw
    ? {
        x: Math.max(18, Math.min(width - 18, gpsPtRaw.x)),
        y: Math.max(18, Math.min(height - 18, gpsPtRaw.y)),
      }
    : null;
  const canClickPlaceStart =
    editable &&
    Boolean(onPlaceStartPoint) &&
    drawMode === 'set-start';

  return (
    <div className="relative flex h-full w-full flex-col justify-between overflow-hidden rounded-2xl border border-[var(--border-default)] bg-[var(--surface-inset)]">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-default)] bg-[var(--surface-card)] px-3 py-2 text-xs text-[var(--text-secondary)]">
        <span>Course geometry overview (WebGL basemap unavailable in this environment)</span>
        <div className="flex items-center gap-2">
          {onLocateMe && (
            <button
              type="button"
              onClick={locateStatus === 'active' && onCenterOnUser ? onCenterOnUser : onLocateMe}
              aria-pressed={locateStatus === 'active'}
              className={`inline-flex min-h-8 items-center gap-1 rounded-lg border px-2 font-semibold ${
                locateStatus === 'active'
                  ? 'border-sky-600 bg-sky-600 text-white'
                  : 'border-[var(--border-default)] bg-[var(--surface-inset)] text-[var(--text-primary)] hover:border-red-600/50'
              }`}
            >
              <LocateFixed className="h-3.5 w-3.5" aria-hidden="true" />
              {locateStatus === 'locating' ? 'Locating...' : locateStatus === 'active' ? 'My spot active' : 'My location'}
            </button>
          )}
          <span className="font-mono font-semibold text-[var(--text-primary)]">{route.distanceKm.toFixed(2)} km</span>
        </div>
      </div>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className={`h-full w-full flex-1 ${canClickPlaceStart ? 'cursor-crosshair' : ''}`}
        role="img"
        aria-label="Course geometry schematic fallback"
        onClick={(ev) => {
          if (!canClickPlaceStart || !onPlaceStartPoint) return;
          const rect = ev.currentTarget.getBoundingClientRect();
          if (rect.width <= 0 || rect.height <= 0) return;
          const svgX = ((ev.clientX - rect.left) / rect.width) * width;
          const svgY = ((ev.clientY - rect.top) / rect.height) * height;
          const lon = route.bounds.west + (svgX - pad) / scale;
          const lat = route.bounds.south + (height - pad - svgY) / scale;
          void onPlaceStartPoint(lat, lon);
        }}
      >
        {route.displaySegments.map((seg, idx) => {
          const d = seg
            .map((pt, i) => {
              const p = project(pt.latitude, pt.longitude);
              return `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`;
            })
            .join(' ');
          return (
            <path
              key={idx}
              d={d}
              fill="none"
              stroke={seg[0]?.sourceKind === 'drawn' ? '#ea580c' : '#dc2626'}
              strokeWidth={4}
              strokeDasharray={seg[0]?.sourceKind === 'drawn' ? '8 6' : undefined}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          );
        })}
        {liveParticipantPins.map((pin) => { const p = project(pin.lat, pin.lon); return <circle key={pin.id} cx={p.x} cy={p.y} r={pin.selected ? 10 : 7} fill={participantPinColor(pin.status)} stroke="#fff" strokeWidth={2} onClick={(event) => { event.stopPropagation(); onSelectParticipant?.(pin.id); }} />; })}
        {markers.map((marker) => {
          const p = project(marker.latitude, marker.longitude);
          const color = markerColorForKind(marker.kind);
          const isSelected = marker.id === selectedMarkerId;
          const photoCount = marker.photos?.length || 0;
          return (
            <g
              key={marker.id}
              transform={`translate(${p.x}, ${p.y})`}
              className="cursor-pointer"
              onClick={(ev) => {
                ev.stopPropagation();
                onSelectMarker?.(marker);
                onSelectChainage?.(marker.chainageM, marker.passNumber);
              }}
            >
              <circle r={isSelected ? 12 : 9} fill={color.bg} stroke="#ffffff" strokeWidth={2} />
              <text textAnchor="middle" dy="0.35em" fill="#ffffff" fontSize="10" fontWeight="600">
                {color.label}
              </text>
              {photoCount > 0 && (
                <circle cx={8} cy={-8} r={4} fill="#f59e0b" stroke="#ffffff" strokeWidth={1.5} />
              )}
            </g>
          );
        })}
        {routeSnaps.map((snap) => {
          const p = project(snap.lat, snap.lon);
          const isSelected = snap.snapId === selectedSnapId;
          return (
            <g
              key={snap.snapId}
              transform={`translate(${p.x}, ${p.y})`}
              className="cursor-pointer"
              onClick={(ev) => {
                ev.stopPropagation();
                onSelectSnap?.(snap);
              }}
            >
              <circle
                r={isSelected ? 12 : 9.5}
                fill={snapPinColorForVisibility(snap.visibility)}
                stroke="#ffffff"
                strokeWidth={2}
              />
              <text textAnchor="middle" dy="0.35em" fill="#ffffff" fontSize="9" fontWeight="700">
                R
              </text>
            </g>
          );
        })}
        {gpsPt && (
          <g transform={`translate(${gpsPt.x}, ${gpsPt.y})`}>
            <circle r={13} fill="#dc2626" fillOpacity={0.25} stroke="#ef4444" strokeWidth={1.5} />
            <circle r={6.5} fill="#dc2626" stroke="#ffffff" strokeWidth={2} />
            <circle r={2.5} fill="#ffffff" />
          </g>
        )}
        {cursorVisible && (
          <circle cx={selPt.x} cy={selPt.y} r={8} fill="#ffffff" stroke="#dc2626" strokeWidth={3} />
        )}
      </svg>
    </div>
  );
}

export default function RouteMapCanvas({
  passedCheckpointIds,
  route,
  routeIdentityKey,
  comparisonRoute,
  comparisonLabel,
  markers,
  selection,
  selectedMarkerId,
  activePass = 1,
  theme,
  onToggleMapTheme,
  basemapStyle,
  onBasemapStyleChange,
  showMarkerLabels,
  colorMode = 'default',
  heightClassName = 'h-[360px] lg:h-[460px]',
  editable = false,
  drawMode = 'view',
  eraseRadiusM = 50,
  paintSpacingM = 12,
  mapPanLocked = false,
  isFullscreen,
  fullscreenContainerManaged = false,
  onToggleFullscreen,
  studioOverlaySlot,
  topLeftOverlay,
  gpsLivePosition,
  headingUpMode = false,
  onToggleHeadingUp,
  headingStream = null,
  compassHud = null,
  gpsBreadcrumbPoints,
  gpsBreadcrumbSegments,
  gpsMatchedCourseSegments,
  liveParticipantPins,
  onSelectParticipant,
  fitParticipantPinsNonce,
  locateStatus = 'idle',
  locationState,
  onLocateMe,
  onCenterOnUser,
  onUserPanMap,
  onMapCanvasTap,
  selectedMarkerOverlay,
  routeSnaps = [],
  selectedSnapId,
  onSelectSnap,
  snapOverlay,
  imageryEnabled,
  onToggleImagery,
  is3DEnabled,
  onToggle3D,
  provenance,
  hideBuiltInLayerToggles = false,
  compactControls = false,
  hideHud = false,
  courseScopeId,
  simulateTileError = false,
  onSelectChainage,
  onSelectMarker,
  onMarkerContextMenu,
  onRouteLineClick,
  onEmptyMapClick,
  anchoredOverlay = null,
  moveMarkerTargetName = null,
  onMapClickCoordinate,
  onDrawnSegmentsChange,
  onPaintStrokeCommit,
  onEraseAtCoordinate,
  cursorVisible = true,
  onPlaceStartPoint,
  onRemoveStartPoint,
  onRequestStartPointMode,
  flyToTrigger,
  onCameraMove,
  onSimulatedGpsMapTap,
}: RouteMapCanvasProps) {
  const [toolsExpanded, setToolsExpanded] = useState(false);
  const mapBearingRef = useRef(0);
  const bearingListenersRef = useRef<Set<(bearingDeg: number) => void>>(new Set());
  const subscribeMapBearing = useCallback((listener: (bearingDeg: number) => void) => {
    bearingListenersRef.current.add(listener);
    return () => {
      bearingListenersRef.current.delete(listener);
    };
  }, []);
  const getMapBearingDeg = useCallback(() => mapBearingRef.current, []);
  const springRef = useRef<AngularSpringState>({ angleDeg: 0, velocityDegPerSec: 0 });
  const springRafRef = useRef<number | null>(null);
  const springLastFrameMsRef = useRef<number>(0);
  const targetHeadingRef = useRef<number | null>(null);
  const pausedByUserGestureRef = useRef(false);
  const prevHeadingUpModeRef = useRef(headingUpMode);
  const headingUpModeRef = useRef(headingUpMode);
  headingUpModeRef.current = headingUpMode;
  const onToggleHeadingUpRef = useRef(onToggleHeadingUp);
  onToggleHeadingUpRef.current = onToggleHeadingUp;
  const gpsMarkerDomRef = useRef<{
    puckEl: SVGElement | null;
    haloEl: SVGElement | null;
    chevronEl: SVGElement | null;
    arrowEl: SVGElement | null;
  } | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const mountStartMsRef = useRef<number>(typeof performance !== 'undefined' ? performance.now() : 0);
  const markerInstancesRef = useRef<maplibregl.Marker[]>([]);
  const snapMarkerInstancesRef = useRef<maplibregl.Marker[]>([]);
  const cursorMarkerRef = useRef<maplibregl.Marker | null>(null);
  const cursorButtonRef = useRef<HTMLButtonElement | null>(null);
  const cursorModeRef = useRef<'readonly' | 'editable' | null>(null);
  const cursorDraggedRef = useRef(false);
  const gpsLiveMarkerRef = useRef<maplibregl.Marker | null>(null);
  const terraDrawRef = useRef<{
    setMode: (mode: string) => void;
    getSnapshot: () => Array<{
      geometry: { type: string; coordinates: number[][] };
      properties?: Record<string, unknown>;
    }>;
    clear: () => void;
    stop: () => void;
    addFeatures: (features: unknown[]) => unknown;
    undo?: () => boolean;
    redo?: () => boolean;
  } | null>(null);
  const terraDrawStyleNonceRef = useRef<number>(0);

  const [webglReady] = useState(() => supportsWebGL());
  const [providerId, setProviderId] = useState<MapProviderId>('openfreemap');
  const [basemapNotice, setBasemapNotice] = useState<string>('');
  const [tileErrorNotice, setTileErrorNotice] = useState<string>('');
  const [styleLoadedNonce, setStyleLoadedNonce] = useState(0);
  const [internalImagery, setInternalImagery] = useState(false);
  const [internal3D, setInternal3D] = useState(false);
  const [mapScaleBar, setMapScaleBar] = useState<{ label: string; widthPx: number }>({
    label: '500 m',
    widthPx: 96,
  });
  const [liveMapZoom, setLiveMapZoom] = useState<number>(13);
  const [lastNonSatBasemap, setLastNonSatBasemap] = useState<MapBasemapStyle>(() =>
    basemapStyle && basemapStyle !== 'satellite' ? basemapStyle : defaultBasemapForTheme(theme),
  );
  const [terrainNotice, setTerrainNotice] = useState('');
  const [isPlayingPreview, setIsPlayingPreview] = useState(false);
  const [mapFatalError, setMapFatalError] = useState(false);
  const [internalFullscreen, setInternalFullscreen] = useState(false);
  const [spacePanActive, setSpacePanActive] = useState(false);
  const [isPointerDown, setIsPointerDown] = useState(false);
  const [startMenuOpen, setStartMenuOpen] = useState(false);
  const [startMenuCoords, setStartMenuCoords] = useState<{ x: number; y: number } | null>(null);
  const [anchoredCoords, setAnchoredCoords] = useState<{ x: number; y: number } | null>(null);
  const [srAnnouncement, setSrAnnouncement] = useState('');
  const [hoverReticle, setHoverReticle] = useState<{
    x: number;
    y: number;
    pixelDiameter: number;
  } | null>(null);

  const requestedBasemap: MapBasemapStyle = basemapStyle ?? defaultBasemapForTheme(theme);
  const activeImagery = imageryEnabled ?? (requestedBasemap === 'satellite' || internalImagery);
  const effectiveBasemap: MapBasemapStyle =
    requestedBasemap === 'vector'
      ? 'vector'
      : activeImagery
        ? 'satellite'
        : requestedBasemap;
  const activeBasemapMeta = useMemo(() => getBasemapOption(effectiveBasemap), [effectiveBasemap]);
  const showCheckpointPills = showMarkerLabels ?? editable;
  const active3D = is3DEnabled ?? internal3D;
  const effectiveScopeId = courseScopeId || routeIdentityKey || 'course';

  useEffect(() => {
    if (basemapStyle && basemapStyle !== 'satellite') {
      setLastNonSatBasemap(basemapStyle);
    }
  }, [basemapStyle]);

  const toggleImagery = useCallback(() => {
    const next = !activeImagery;
    if (onBasemapStyleChange && requestedBasemap !== 'vector') {
      if (next) {
        if (requestedBasemap !== 'satellite') setLastNonSatBasemap(requestedBasemap);
        onBasemapStyleChange('satellite');
      } else {
        onBasemapStyleChange(lastNonSatBasemap === 'satellite' ? defaultBasemapForTheme(theme) : lastNonSatBasemap);
      }
      return;
    }
    if (onToggleImagery) onToggleImagery(next);
    else setInternalImagery(next);
  }, [activeImagery, lastNonSatBasemap, onBasemapStyleChange, onToggleImagery, requestedBasemap, theme]);

  const toggle3D = useCallback(() => {
    const next = !active3D;
    if (onToggle3D) onToggle3D(next);
    else setInternal3D(next);
  }, [active3D, onToggle3D]);

  useEffect(() => {
    registerCourseCorridorForTiles(effectiveScopeId, route.canonicalGeometry);
  }, [effectiveScopeId, route.canonicalGeometry]);

  useEffect(() => {
    setSimulateTileFailure(simulateTileError);
    if (!simulateTileError) {
      setTileErrorNotice('');
    }
    return () => {
      setSimulateTileFailure(false);
    };
  }, [simulateTileError]);

  const fullscreenActive = isFullscreen ?? internalFullscreen;
  const selfManagedFullscreen = fullscreenActive && !fullscreenContainerManaged;
  const toggleFullscreen = useCallback(() => {
    if (onToggleFullscreen) {
      onToggleFullscreen();
    } else {
      setInternalFullscreen((v) => !v);
    }
  }, [onToggleFullscreen]);

  const maxGradePct = useMemo(() => {
    if (route.canonicalGeometry.isCanvasCleared) return 0;
    return route.points.reduce((maxG, pt) => Math.max(maxG, Math.abs(pt.gradePct ?? 0)), 0);
  }, [route.points, route.canonicalGeometry.isCanvasCleared]);

  const reducedMotion = useMemo(
    () =>
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches,
    [],
  );

  const latestCallbacksRef = useRef({
    route,
    selection,
    activePass,
    drawMode,
    editable,
    cursorVisible,
    startMenuOpen,
    onSelectChainage,
    onSelectMarker,
    onMarkerContextMenu,
    onRouteLineClick,
    onEmptyMapClick,
    moveMarkerTargetName,
    onSelectSnap,
    onMapClickCoordinate,
    onDrawnSegmentsChange,
    onPaintStrokeCommit,
    onEraseAtCoordinate,
    onPlaceStartPoint,
    onRemoveStartPoint,
    onRequestStartPointMode,
    onUserPanMap,
    onMapCanvasTap,
    onSimulatedGpsMapTap,
  });
  latestCallbacksRef.current = {
    route,
    selection,
    activePass,
    drawMode,
    editable,
    cursorVisible,
    startMenuOpen,
    onSelectChainage,
    onSelectMarker,
    onMarkerContextMenu,
    onRouteLineClick,
    onEmptyMapClick,
    moveMarkerTargetName,
    onSelectSnap,
    onMapClickCoordinate,
    onDrawnSegmentsChange,
    onPaintStrokeCommit,
    onEraseAtCoordinate,
    onPlaceStartPoint,
    onRemoveStartPoint,
    onRequestStartPointMode,
    onUserPanMap,
    onMapCanvasTap,
    onSimulatedGpsMapTap,
  };

  const providerConfig = useMemo(
    () => getMapProviderConfig(theme, providerId, route.bounds, effectiveScopeId),
    [theme, providerId, route.bounds, effectiveScopeId],
  );

  const isEmptyCanvas = Boolean(
    route.canonicalGeometry.isCanvasCleared && route.points.length === 0,
  );
  const latestCameraTargetRef = useRef({ flyToTrigger, gpsLivePosition });
  latestCameraTargetRef.current = { flyToTrigger, gpsLivePosition };

  const fitRouteBounds = useCallback((immediate = false) => {
    const map = mapRef.current;
    if (!map) return;
    if (isEmptyCanvas) {
      const targetFly = latestCameraTargetRef.current.flyToTrigger;
      const targetGps = latestCameraTargetRef.current.gpsLivePosition;
      if (targetFly) {
        map.easeTo({
          center: [targetFly.lon, targetFly.lat],
          zoom: targetFly.zoom ?? 16,
          duration: immediate || reducedMotion ? 0 : 240,
        });
        return;
      }
      if (targetGps) {
        map.easeTo({
          center: [targetGps.lon, targetGps.lat],
          zoom: 16,
          duration: immediate || reducedMotion ? 0 : 240,
        });
        return;
      }
      map.fitBounds(
        [
          [PHILIPPINES_NATIONAL_BOUNDS.west, PHILIPPINES_NATIONAL_BOUNDS.south],
          [PHILIPPINES_NATIONAL_BOUNDS.east, PHILIPPINES_NATIONAL_BOUNDS.north],
        ],
        { padding: 24, duration: immediate || reducedMotion ? 0 : 240, maxZoom: 6.5 },
      );
      return;
    }
    map.fitBounds(
      [
        [route.bounds.west, route.bounds.south],
        [route.bounds.east, route.bounds.north],
      ],
      { padding: 48, duration: immediate || reducedMotion ? 0 : 240, maxZoom: 16 },
    );
  }, [isEmptyCanvas, route.bounds, reducedMotion]);

  const syncRouteLayers = useCallback((map: maplibregl.Map) => {
    if (!map.getStyle()) return;

    const gpxData = buildRouteGeoJson(route, false);
    const drawnData = buildRouteGeoJson(route, true);
    const compData = comparisonRoute ? buildRouteGeoJson(comparisonRoute, false) : { type: 'FeatureCollection' as const, features: [] };
    const coloredData = buildColorStyledGeoJson(route, colorMode, theme);

    const ensureGeoJsonSource = (id: string, data: GeoJSON.FeatureCollection) => {
      const existing = map.getSource(id) as maplibregl.GeoJSONSource | undefined;
      if (existing) {
        existing.setData(data);
      } else {
        map.addSource(id, { type: 'geojson', data });
      }
    };

    ensureGeoJsonSource('rp-route-comp', compData as GeoJSON.FeatureCollection);
    ensureGeoJsonSource('rp-route-gpx', gpxData as GeoJSON.FeatureCollection);
    ensureGeoJsonSource('rp-route-drawn', drawnData as GeoJSON.FeatureCollection);
    ensureGeoJsonSource('rp-route-colored', coloredData as GeoJSON.FeatureCollection);
    if (!map.getSource('rp-paint-preview')) {
      map.addSource('rp-paint-preview', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      });
    }
    if (!map.getSource('rp-gps-accuracy')) {
      map.addSource('rp-gps-accuracy', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      });
    }
    if (!map.getSource('rp-gps-survey')) {
      map.addSource('rp-gps-survey', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      });
    }
    if (!map.getSource('rp-gps-survey-start')) {
      map.addSource('rp-gps-survey-start', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      });
    }
    if (!map.getSource('rp-gps-course-match')) {
      map.addSource('rp-gps-course-match', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
    }

    if (!map.getLayer('rp-gps-accuracy-fill')) {
      map.addLayer({
        id: 'rp-gps-accuracy-fill',
        type: 'fill',
        source: 'rp-gps-accuracy',
        paint: {
          'fill-color': '#dc2626',
          'fill-opacity': 0.12,
        },
      });
    }
    if (!map.getLayer('rp-gps-accuracy-ring')) {
      map.addLayer({
        id: 'rp-gps-accuracy-ring',
        type: 'line',
        source: 'rp-gps-accuracy',
        paint: {
          'line-color': '#ef4444',
          'line-width': 1.5,
          'line-opacity': 0.6,
        },
      });
    }
    if (!map.getLayer('rp-route-comp-line')) {
      map.addLayer({
        id: 'rp-route-comp-line',
        type: 'line',
        source: 'rp-route-comp',
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: {
          'line-color': theme === 'dark' ? '#38bdf8' : '#0284c7',
          'line-width': 3.5,
          'line-dasharray': [2, 2],
          'line-opacity': 0.85,
        },
      });
    }

    if (!map.getLayer('rp-route-outer-halo')) {
      map.addLayer({
        id: 'rp-route-outer-halo',
        type: 'line',
        source: 'rp-route-gpx',
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: {
          'line-color': '#09090b',
          'line-width': activeImagery ? 10 : 8,
          'line-opacity': activeImagery ? 0.94 : 0,
        },
      });
    } else {
      map.setPaintProperty('rp-route-outer-halo', 'line-width', activeImagery ? 10 : 8);
      map.setPaintProperty('rp-route-outer-halo', 'line-opacity', activeImagery ? 0.94 : 0);
    }

    const isDarkSurface = activeBasemapMeta.isDark || theme === 'dark';
    const routeCasingColor = activeImagery
      ? '#090d14'
      : isDarkSurface
        ? '#090d14'
        : '#ffffff';
    const routeCoreColor = activeImagery ? '#facc15' : '#f97316';

    if (!map.hasImage(ROUTE_CHEVRON_IMAGE_ID)) {
      try {
        map.addImage(ROUTE_CHEVRON_IMAGE_ID, buildRouteChevronImageData(), { pixelRatio: 2 });
      } catch {
        // Ignore if style is transitioning
      }
    }

    if (!map.getLayer('rp-route-casing')) {
      map.addLayer({
        id: 'rp-route-casing',
        type: 'line',
        source: 'rp-route-gpx',
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: {
          'line-color': routeCasingColor,
          'line-width': 7.5,
          'line-opacity': 0.94,
        },
      });
    } else {
      map.setPaintProperty('rp-route-casing', 'line-color', routeCasingColor);
      map.setPaintProperty('rp-route-casing', 'line-width', 7.5);
    }

    if (!map.getLayer('rp-route-line')) {
      map.addLayer({
        id: 'rp-route-line',
        type: 'line',
        source: 'rp-route-gpx',
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: {
          'line-color': routeCoreColor,
          'line-width': 4.4,
        },
      });
    } else {
      map.setPaintProperty('rp-route-line', 'line-color', routeCoreColor);
    }

    if (!map.getLayer('rp-route-drawn-casing')) {
      map.addLayer({
        id: 'rp-route-drawn-casing',
        type: 'line',
        source: 'rp-route-drawn',
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: {
          'line-color': routeCasingColor,
          'line-width': 7.5,
          'line-opacity': 0.94,
        },
      });
    } else {
      map.setPaintProperty('rp-route-drawn-casing', 'line-color', routeCasingColor);
    }

    if (!map.getLayer('rp-route-drawn-line')) {
      map.addLayer({
        id: 'rp-route-drawn-line',
        type: 'line',
        source: 'rp-route-drawn',
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: {
          'line-color': routeCoreColor,
          'line-width': 4.4,
        },
      });
    } else {
      map.setPaintProperty('rp-route-drawn-line', 'line-color', routeCoreColor);
    }

    if (!map.getLayer('rp-route-colored-line')) {
      map.addLayer({
        id: 'rp-route-colored-line',
        type: 'line',
        source: 'rp-route-colored',
        layout: { 'line-join': 'round', 'line-cap': 'round', visibility: colorMode === 'default' ? 'none' : 'visible' },
        paint: {
          'line-color': ['get', 'color'],
          'line-width': 4.8,
        },
      });
    } else {
      map.setLayoutProperty('rp-route-colored-line', 'visibility', colorMode === 'default' ? 'none' : 'visible');
    }

    if (!map.getLayer('rp-route-arrows')) {
      map.addLayer({
        id: 'rp-route-arrows',
        type: 'symbol',
        source: 'rp-route-gpx',
        layout: {
          'symbol-placement': 'line',
          'symbol-spacing': 92,
          'icon-image': ROUTE_CHEVRON_IMAGE_ID,
          'icon-size': 0.95,
          'icon-allow-overlap': true,
          'icon-ignore-placement': true,
          'icon-rotation-alignment': 'map',
        },
        paint: {
          'icon-opacity': 0.94,
        },
      });
    }

    if (!map.getLayer('rp-route-drawn-arrows')) {
      map.addLayer({
        id: 'rp-route-drawn-arrows',
        type: 'symbol',
        source: 'rp-route-drawn',
        layout: {
          'symbol-placement': 'line',
          'symbol-spacing': 92,
          'icon-image': ROUTE_CHEVRON_IMAGE_ID,
          'icon-size': 0.95,
          'icon-allow-overlap': true,
          'icon-ignore-placement': true,
          'icon-rotation-alignment': 'map',
        },
        paint: {
          'icon-opacity': 0.94,
        },
      });
    }

    const stdVis = colorMode === 'default' ? 'visible' : 'none';
    if (map.getLayer('rp-route-line')) map.setLayoutProperty('rp-route-line', 'visibility', stdVis);
    if (map.getLayer('rp-route-drawn-line')) map.setLayoutProperty('rp-route-drawn-line', 'visibility', stdVis);

    if (!map.getLayer('rp-paint-preview-line')) {
      map.addLayer({
        id: 'rp-paint-preview-line',
        type: 'line',
        source: 'rp-paint-preview',
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: {
          'line-color': '#f97316',
          'line-width': 6,
          'line-opacity': 0.9,
        },
      });
    }

    if (!map.getLayer('rp-gps-survey-casing')) {
      map.addLayer({
        id: 'rp-gps-survey-casing',
        type: 'line',
        source: 'rp-gps-survey',
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: {
          'line-color': theme === 'dark' ? '#09090b' : '#ffffff',
          'line-width': 7.5,
          'line-opacity': 0.94,
        },
      });
    } else {
      map.setPaintProperty('rp-gps-survey-casing', 'line-color', theme === 'dark' ? '#09090b' : '#ffffff');
    }

    if (!map.getLayer('rp-gps-survey-line')) {
      map.addLayer({
        id: 'rp-gps-survey-line',
        type: 'line',
        source: 'rp-gps-survey',
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: {
          'line-color': theme === 'dark' ? '#38bdf8' : '#0284c7',
          'line-width': 4.2,
          'line-opacity': 1,
        },
      });
    } else {
      map.setPaintProperty('rp-gps-survey-line', 'line-color', theme === 'dark' ? '#38bdf8' : '#0284c7');
    }

    if (!map.getLayer('rp-gps-course-match')) {
      map.addLayer({
        id: 'rp-gps-course-match', type: 'line', source: 'rp-gps-course-match',
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: { 'line-color': '#10b981', 'line-width': 5, 'line-opacity': 1 },
      });
    }
    if (!map.getLayer('rp-gps-survey-start-dot')) {
      map.addLayer({
        id: 'rp-gps-survey-start-dot',
        type: 'circle',
        source: 'rp-gps-survey-start',
        paint: {
          'circle-radius': 6,
          'circle-color': '#16a34a',
          'circle-stroke-width': 2.5,
          'circle-stroke-color': '#ffffff',
        },
      });
    }
  }, [route, comparisonRoute, theme, colorMode, activeImagery, activeBasemapMeta.isDark]);

  const syncRouteLayersRef = useRef(syncRouteLayers);
  syncRouteLayersRef.current = syncRouteLayers;
  const fitRouteBoundsRef = useRef(fitRouteBounds);
  fitRouteBoundsRef.current = fitRouteBounds;
  const appliedStyleKeyRef = useRef<string>('');

  // Initialize map once immediately with the local Philippine reference grid,
  // then progressively load national vector tiles clipped strictly to PH bounds.
  useEffect(() => {
    const el = containerRef.current;
    if (!el || !webglReady) return;

    let cancelled = false;
    let map: maplibregl.Map | null = null;

    const isCompactMobile =
      typeof window !== 'undefined' &&
      (window.innerWidth < 768 || (navigator.maxTouchPoints ?? 0) > 0);
    const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
    const mapPixelRatio = isCompactMobile ? Math.min(dpr, 1.75) : Math.min(dpr, 2);

    const initialStyle =
      effectiveBasemap !== 'vector'
        ? buildRasterBasemapStyle(effectiveBasemap, theme)
        : providerConfig.fallbackStyle;
    const initialStyleKey =
      effectiveBasemap !== 'vector'
        ? `raster:${effectiveBasemap}:${theme}`
        : `local-fallback:${theme}`;

    try {
      map = new maplibregl.Map({
        container: el,
        style: initialStyle,
        center: isEmptyCanvas
          ? [121.8, 12.6]
          : [
              (route.bounds.west + route.bounds.east) / 2,
              (route.bounds.south + route.bounds.north) / 2,
            ],
        zoom: isEmptyCanvas ? 5.2 : 13,
        pitch: active3D ? 45 : 0,
        maxPitch: 60,
        bearing: 0,
        minZoom: 4.4,
        maxZoom: 19,
        maxBounds: PHILIPPINES_MAX_BOUNDS,
        renderWorldCopies: false,
        pixelRatio: mapPixelRatio,
        fadeDuration: 150,
        maxTileCacheSize: isCompactMobile ? 48 : null,
        touchPitch: true,
        transformRequest: createPhilippinesTransformRequest(),
        attributionControl: false,
        cooperativeGestures: false,
      });
    } catch {
      setMapFatalError(true);
      return;
    }

    mapRef.current = map;
    appliedStyleKeyRef.current = initialStyleKey;

    map.on('rotate', () => {
      if (cancelled || !map) return;
      const nextBearing = normalizeAngleDeg(map.getBearing());
      mapBearingRef.current = nextBearing;
      for (const listener of bearingListenersRef.current) {
        listener(nextBearing);
      }
    });

    const handleManualOrientationGesture = (ev: { originalEvent?: unknown }) => {
      if (cancelled || !ev?.originalEvent) return;
      if (headingUpModeRef.current) {
        if (springRafRef.current !== null) {
          window.cancelAnimationFrame(springRafRef.current);
          springRafRef.current = null;
        }
        pausedByUserGestureRef.current = true;
        onToggleHeadingUpRef.current?.(false);
      }
    };
    map.on('rotatestart', handleManualOrientationGesture);
    map.on('pitchstart', handleManualOrientationGesture);

    map.on('error', (ev) => {
      if (cancelled || !map) return;
      const sourceId = (ev as { sourceId?: string })?.sourceId;
      if (
        sourceId === 'rp-sat-imagery' ||
        sourceId === 'rp-relief-dem'
      ) {
        setTileErrorNotice('Satellite or terrain tiles failed to load. GPX course and elevation profile remain usable.');
        return;
      }
      if (!map.isStyleLoaded()) {
        setProviderId((curr) => (curr === 'openfreemap' ? 'local-fallback' : curr));
        setBasemapNotice('Live map tiles unavailable. Showing Philippine archipelago reference.');
      }
    });

    if (typeof map.setMissingStyleImageResolver === 'function') {
      map.setMissingStyleImageResolver((id) => {
        if (cancelled || !map || !id || map.hasImage(id)) return;
        try {
          map.addImage(id, { width: 1, height: 1, data: new Uint8Array([0, 0, 0, 0]) });
        } catch {
          // Ignore if style is swapping.
        }
      });
    }

    map.on('style.load', () => {
      if (!map || cancelled) return;
      syncRouteLayersRef.current(map);
      setStyleLoadedNonce((n) => n + 1);
    });

    const notifyCamera = () => {
      if (!map || cancelled) return;
      const c = map.getCenter();
      const z = map.getZoom();
      setLiveMapZoom(z);
      const mpp = (156543.03392 * Math.max(0.05, Math.cos((c.lat * Math.PI) / 180))) / Math.pow(2, z);
      const mapWidth = containerRef.current?.clientWidth ?? 600;
      const targetBarPx = mapWidth < 460 ? 64 : 100;
      const niceM = pickNiceScaleMeters(mpp * targetBarPx);
      const maxBarPx = mapWidth < 460 ? 84 : 132;
      const widthPx = Math.max(40, Math.min(maxBarPx, Math.round(niceM / mpp)));
      setMapScaleBar({
        label: niceM >= 1000 ? `${Math.round(niceM / 1000)} km` : `${Math.round(niceM)} m`,
        widthPx,
      });
      onCameraMove?.(c.lat, c.lng, z);
    };
    map.on('moveend', notifyCamera);
    map.on('zoomend', notifyCamera);
    map.on('dragstart', (ev) => {
      if (cancelled) return;
      if ((ev as { originalEvent?: unknown })?.originalEvent) {
        latestCallbacksRef.current.onUserPanMap?.();
        handleManualOrientationGesture(ev as { originalEvent?: unknown });
      }
    });

    map.on('load', () => {
      if (!map || cancelled) return;
      syncRouteLayersRef.current(map);
      fitRouteBoundsRef.current(true);
      if (typeof performance !== 'undefined' && mountStartMsRef.current > 0) {
        recordCourseFirstLoadMs(effectiveScopeId, performance.now() - mountStartMsRef.current);
      }
      setStyleLoadedNonce((n) => n + 1);
      notifyCamera();
    });

    map.on('click', (ev) => {
      const {
        route: currentRoute,
        activePass: currentPass,
        drawMode: currentDrawMode,
        editable: isEditable,
        startMenuOpen: isStartMenuOpen,
        moveMarkerTargetName: activeMoveTarget,
        onSelectChainage: selectChainageCb,
        onMapClickCoordinate: clickCb,
        onSimulatedGpsMapTap: simulatedGpsTapCb,
        onPlaceStartPoint: placeStartCb,
        onRouteLineClick: routeLineClickCb,
        onEmptyMapClick: emptyMapClickCb,
      } = latestCallbacksRef.current;

      if (isStartMenuOpen) {
        setStartMenuOpen(false);
        return;
      }

      if (simulatedGpsTapCb) {
        simulatedGpsTapCb(ev.lngLat.lat, ev.lngLat.lng);
        return;
      }

      if (activeMoveTarget && isEditable && clickCb) {
        const projected = projectCoordinateToRoute(
          currentRoute,
          ev.lngLat.lat,
          ev.lngLat.lng,
          currentPass,
        );
        clickCb(ev.lngLat.lat, ev.lngLat.lng, {
          chainageM: projected.best.chainageM,
          passNumber: projected.best.passNumber,
          candidates: projected.candidates,
        });
        return;
      }

      if (currentDrawMode === 'set-start' && isEditable && placeStartCb) {
        void placeStartCb(ev.lngLat.lat, ev.lngLat.lng);
        setSrAnnouncement('Starting point placed on map.');
        return;
      }

      if (currentDrawMode === 'draw' && isEditable && clickCb) {
        const nearby = map.unproject([ev.point.x + 6, ev.point.y]);
        const pixelToleranceM = distanceBetween({ lat: ev.lngLat.lat, lon: ev.lngLat.lng }, { lat: nearby.lat, lon: nearby.lng });
        const roadSnapToleranceM = Number.isFinite(pixelToleranceM) ? Math.max(25, Math.min(100, pixelToleranceM)) : 25;
        clickCb(ev.lngLat.lat, ev.lngLat.lng, { chainageM: currentRoute.distanceM, passNumber: 1, candidates: [], roadLines: visibleRoadLines(map), roadSnapToleranceM });
        return;
      }

      if (
        currentDrawMode === 'draw' ||
        currentDrawMode === 'edit' ||
        currentDrawMode === 'paint' ||
        currentDrawMode === 'erase'
      ) {
        return;
      }

      const projected = projectCoordinateToRoute(
        currentRoute,
        ev.lngLat.lat,
        ev.lngLat.lng,
        currentPass,
      );

      if (
        isEditable &&
        currentDrawMode === 'view' &&
        routeLineClickCb &&
        !currentRoute.canonicalGeometry.isCanvasCleared &&
        currentRoute.points.length >= 2
      ) {
        const routeLayers = [
          'rp-route-line',
          'rp-route-drawn-line',
          'rp-route-colored-line',
          'rp-route-casing',
          'rp-route-drawn-casing',
        ].filter((id) => Boolean(map.getLayer(id)));
        let hitRouteFeature = false;
        if (routeLayers.length > 0) {
          try {
            const hits = map.queryRenderedFeatures(
              [
                [ev.point.x - 10, ev.point.y - 10],
                [ev.point.x + 10, ev.point.y + 10],
              ],
              { layers: routeLayers },
            );
            hitRouteFeature = hits.length > 0;
          } catch {
            hitRouteFeature = false;
          }
        }
        const projectedScreen = map.project([projected.best.longitude, projected.best.latitude]);
        const pixelDist = Math.hypot(
          projectedScreen.x - ev.point.x,
          projectedScreen.y - ev.point.y,
        );
        if (hitRouteFeature || pixelDist <= 18) {
          selectChainageCb?.(projected.best.chainageM, projected.best.passNumber);
          routeLineClickCb({
            latitude: projected.best.latitude,
            longitude: projected.best.longitude,
            chainageM: projected.best.chainageM,
            passNumber: projected.best.passNumber,
            candidates: projected.candidates,
          });
          return;
        }
        emptyMapClickCb?.();
      }

      if (clickCb) {
        clickCb(ev.lngLat.lat, ev.lngLat.lng, {
          chainageM: projected.best.chainageM,
          passNumber: projected.best.passNumber,
          candidates: projected.candidates,
        });
      }
      if (currentDrawMode === 'view' && projected.best.offsetMeters <= 450 && selectChainageCb) {
        selectChainageCb(projected.best.chainageM, projected.best.passNumber);
      }
      if (!isEditable && currentDrawMode === 'view') {
        latestCallbacksRef.current.onMapCanvasTap?.();
      }
    });

    const resizeObserver = new ResizeObserver(() => {
      map?.resize();
    });
    resizeObserver.observe(el);

    return () => {
      cancelled = true;
      resizeObserver.disconnect();
      if (terraDrawRef.current) {
        try {
          terraDrawRef.current.stop();
        } catch {
          // safe cleanup
        }
        terraDrawRef.current = null;
      }
      markerInstancesRef.current.forEach((m) => m.remove());
      markerInstancesRef.current = [];
      snapMarkerInstancesRef.current.forEach((m) => m.remove());
      snapMarkerInstancesRef.current = [];
      cursorMarkerRef.current?.remove();
      cursorMarkerRef.current = null;
      cursorButtonRef.current = null;
      cursorModeRef.current = null;
      if (springRafRef.current !== null) {
        window.cancelAnimationFrame(springRafRef.current);
        springRafRef.current = null;
      }
      gpsLiveMarkerRef.current?.remove();
      gpsLiveMarkerRef.current = null;
      gpsMarkerDomRef.current = null;
      try {
        map?.setTerrain(null);
      } catch {
        // Ignore teardown terrain errors
      }
      map?.remove();
      mapRef.current = null;
      appliedStyleKeyRef.current = '';
    };
  }, [webglReady]);

  // Switch map style on theme, basemap, or provider change without recreating map instance
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    let cancelled = false;
    const clearTerrainBeforeStyleSwap = () => {
      try {
        map.setTerrain(null);
      } catch {
        // Ignore if style is still initializing
      }
    };
    const applyStyle = async () => {
      if (effectiveBasemap !== 'vector') {
        const nextKey = `raster:${effectiveBasemap}:${theme}`;
        if (appliedStyleKeyRef.current === nextKey || cancelled || mapRef.current !== map) return;
        setBasemapNotice('');
        appliedStyleKeyRef.current = nextKey;
        clearTerrainBeforeStyleSwap();
        map.setStyle(buildRasterBasemapStyle(effectiveBasemap, theme), { diff: false });
        return;
      }
      if (providerId === 'local-fallback' || !providerConfig.styleUrl) {
        const nextKey = `local-fallback:${theme}`;
        if (appliedStyleKeyRef.current === nextKey || cancelled || mapRef.current !== map) return;
        appliedStyleKeyRef.current = nextKey;
        clearTerrainBeforeStyleSwap();
        map.setStyle(providerConfig.fallbackStyle, { diff: false });
        return;
      }
      const nextVectorKey = `${providerId}:${theme}`;
      if (appliedStyleKeyRef.current === nextVectorKey) return;
      try {
        const json = await resolveAndClipPhilippinesVectorStyle(
          providerConfig.styleUrl,
          theme,
          AbortSignal.timeout(6000),
        );
        if (!cancelled && mapRef.current === map) {
          setBasemapNotice('');
          appliedStyleKeyRef.current = nextVectorKey;
          clearTerrainBeforeStyleSwap();
          map.setStyle(json, { diff: false });
        }
      } catch {
        if (!cancelled && mapRef.current === map) {
          setProviderId('local-fallback');
          setBasemapNotice('Live map tiles unavailable. Showing Philippine archipelago grid.');
          appliedStyleKeyRef.current = `local-fallback:${theme}`;
          clearTerrainBeforeStyleSwap();
          map.setStyle(providerConfig.fallbackStyle, { diff: false });
        }
      }
    };
    void applyStyle();
    return () => {
      cancelled = true;
    };
  }, [theme, providerId, effectiveBasemap]);

  // Sync route GeoJSON layers whenever route or comparison changes
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !map.getStyle()) return;
    try {
      syncRouteLayers(map);
    } catch {
      // Wait for next style.load if style swap is mid-flight
    }
  }, [syncRouteLayers, styleLoadedNonce]);

  // Auto-fit when route identity changes (in editable mode, avoid jumping camera during paint/erase strokes)
  const boundsKey = `${route.bounds.west.toFixed(4)}:${route.bounds.east.toFixed(4)}:${route.bounds.south.toFixed(4)}:${route.bounds.north.toFixed(4)}`;
  const autoFitKey = editable
    ? `editable:${routeIdentityKey || 'default'}`
    : `view:${routeIdentityKey || ''}:${boundsKey}`;
  useEffect(() => {
    fitRouteBounds(true);
  }, [autoFitKey]);

  // Trigger map resize cleanly after toggling fullscreen layout or when parent container/dialog resizes
  useEffect(() => {
    const map = mapRef.current;
    const containerEl = containerRef.current;
    if (!map) return;
    const safeResize = () => {
      try {
        map.resize();
      } catch {
        // Map torn down
      }
    };
    const raf = window.requestAnimationFrame(safeResize);
    const timer = window.setTimeout(safeResize, 80);
    const observer =
      typeof ResizeObserver !== 'undefined' && containerEl
        ? new ResizeObserver(() => safeResize())
        : null;
    if (observer && containerEl) observer.observe(containerEl);
    return () => {
      window.cancelAnimationFrame(raf);
      window.clearTimeout(timer);
      observer?.disconnect();
    };
  }, [fullscreenActive, styleLoadedNonce]);

  // Escape closes starting point menu or exits fullscreen; holding Spacebar temporarily enables hand pan
  useEffect(() => {
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        if (ev.defaultPrevented) return;
        if (startMenuOpen) {
          ev.preventDefault();
          setStartMenuOpen(false);
          return;
        }
        if (fullscreenContainerManaged) return;
        let hasTopOverlay = false;
        try {
          hasTopOverlay = Boolean(
            document.querySelector('dialog[open], [popover]:popover-open'),
          );
        } catch {
          hasTopOverlay = Boolean(document.querySelector('dialog[open]'));
        }
        if (hasTopOverlay) return;
        if (fullscreenActive) {
          if (onToggleFullscreen) onToggleFullscreen();
          else setInternalFullscreen(false);
        }
      }
      if (!editable || ev.code !== 'Space') return;
      const tag = (document.activeElement?.tagName || '').toUpperCase();
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      ev.preventDefault();
      setSpacePanActive(true);
    };
    const onKeyUp = (ev: KeyboardEvent) => {
      if (ev.code === 'Space') setSpacePanActive(false);
    };
    const onBlur = () => setSpacePanActive(false);

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  }, [editable, fullscreenActive, fullscreenContainerManaged, onToggleFullscreen, startMenuOpen]);

  // Fly/jump to triggered chapter or marker
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !flyToTrigger) return;
    map.easeTo({
      center: [flyToTrigger.lon, flyToTrigger.lat],
      zoom: flyToTrigger.zoom ?? Math.max(map.getZoom(), 14.5),
      duration: reducedMotion ? 0 : 250,
    });
  }, [flyToTrigger, reducedMotion]);

  // On-demand High-Res Satellite imagery overlay + hybrid roads/labels (vector basemap mode)
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !map.getStyle()) return;

    if (effectiveBasemap !== 'vector' || !activeImagery || !providerConfig.imageryTiles) {
      try {
        if (map.getLayer('rp-sat-layer')) map.removeLayer('rp-sat-layer');
        if (map.getSource('rp-sat-imagery')) map.removeSource('rp-sat-imagery');
        if (effectiveBasemap === 'vector') {
          applySatelliteHybridRoadStyling(map, false, theme, styleLoadedNonce);
        }
      } catch {
        // Safe cleanup if style swapping
      }
      return;
    }

    try {
      setTileErrorNotice('');
      if (!map.getSource('rp-sat-imagery')) {
        map.addSource('rp-sat-imagery', {
          type: 'raster',
          tiles: providerConfig.imageryTiles,
          tileSize: 256,
          bounds: PHILIPPINES_SOURCE_BOUNDS,
          minzoom: 4,
          maxzoom: 19,
        });
      }
      if (!map.getLayer('rp-sat-layer')) {
        const beforeLayer = map.getLayer('rp-relief-hillshade')
          ? 'rp-relief-hillshade'
          : findFirstVectorOverlayLayerId(map, 'rp-route-comp-line');
        map.addLayer(
          {
            id: 'rp-sat-layer',
            type: 'raster',
            source: 'rp-sat-imagery',
            paint: { 'raster-opacity': 1, 'raster-fade-duration': 150 },
          },
          beforeLayer,
        );
      }
      applySatelliteHybridRoadStyling(map, true, theme, styleLoadedNonce);
    } catch {
      setTileErrorNotice('Satellite tiles could not initialize. GPX course and elevation profile remain usable.');
    }
  }, [activeImagery, effectiveBasemap, providerConfig.imageryTiles, styleLoadedNonce, theme]);

  // 2D / 3D Terrain Relief toggle (0 DEM requests until enabled)
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !map.getStyle()) return;
    applyMap2D3DBuildingVisibility(map, active3D);
    if (!active3D) {
      try {
        if (map.getTerrain()) map.setTerrain(null);
        if (map.getLayer('rp-relief-hillshade')) map.removeLayer('rp-relief-hillshade');
        if (map.getSource('rp-relief-dem')) map.removeSource('rp-relief-dem');
      } catch {
        // ignore
      }
      map.easeTo({ pitch: 0, duration: reducedMotion ? 0 : 200 });
      setTerrainNotice('');
      return;
    }

    if (!providerConfig.terrainDemTiles) {
      map.easeTo({ pitch: 45, duration: reducedMotion ? 0 : 200 });
      setTerrainNotice('3D terrain tiles are unavailable; showing tilted 2D view.');
      return;
    }

    const demSpec: maplibregl.RasterDEMSourceSpecification = {
      type: 'raster-dem',
      tiles: providerConfig.terrainDemTiles,
      tileSize: 256,
      encoding: 'terrarium',
      bounds: PHILIPPINES_SOURCE_BOUNDS,
      minzoom: 4,
      maxzoom: 12,
    };

    try {
      if (!map.getSource('rp-relief-dem')) {
        map.addSource('rp-relief-dem', demSpec);
      }
      if (!map.getLayer('rp-relief-hillshade')) {
        const beforeLayer = findFirstVectorOverlayLayerId(map, 'rp-route-comp-line');
        map.addLayer(
          {
            id: 'rp-relief-hillshade',
            type: 'hillshade',
            source: 'rp-relief-dem',
            paint: {
              'hillshade-exaggeration': activeImagery ? 0.22 : 0.42,
              'hillshade-shadow-color': theme === 'dark' ? '#09090b' : '#27272a',
            },
          },
          beforeLayer,
        );
      }
      map.setTerrain({ source: 'rp-relief-dem', exaggeration: 1.0 });
      map.easeTo({ pitch: 45, duration: reducedMotion ? 0 : 220 });
      setTerrainNotice(hideHud || !editable ? '' : '3D terrain active.');
    } catch {
      map.easeTo({ pitch: 45, duration: reducedMotion ? 0 : 200 });
      setTerrainNotice(hideHud ? '' : '3D view unavailable on this device. Showing 2D map.');
    }
  }, [
    active3D,
    activeImagery,
    editable,
    hideHud,
    theme,
    providerConfig.terrainDemTiles,
    styleLoadedNonce,
    reducedMotion,
  ]);

  // Render Checkpoint, Start, Finish & Landmark DOM Markers cleanly (no innerHTML)
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    markerInstancesRef.current.forEach((m) => m.remove());
    markerInstancesRef.current = [];

    markers.forEach((marker) => {
      const style = markerColorForKind(marker.kind);
      const passed = Boolean(passedCheckpointIds?.includes(marker.timingCheckpointId || marker.id));
      const isSelected = marker.id === selectedMarkerId;
      const photoCount = marker.photos?.length || 0;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'rp-map-marker';
      btn.dataset.markerId = marker.id;
      btn.dataset.markerKind = marker.kind;
      const passthroughPointers =
        editable &&
        (drawMode === 'erase' ||
          drawMode === 'paint' ||
          drawMode === 'place-marker' ||
          Boolean(moveMarkerTargetName));
      btn.style.cssText = [
        `position: relative`,
        `display: inline-flex`,
        `align-items: center`,
        `justify-content: center`,
        `min-width: 28px`,
        `height: 28px`,
        `padding: 0 7px`,
        `border-radius: 9999px`,
        `border: ${isSelected ? '3px solid #ffffff' : '2px solid #ffffff'}`,
        `background: ${passed ? '#15803d' : style.bg}`,
        `color: #ffffff`,
        `font: 600 11px/1 system-ui, sans-serif`,
        `box-shadow: ${passed ? '0 0 0 4px rgba(34,197,94,0.45)' : '0 2px 8px rgba(0,0,0,0.35)'}`,
        `cursor: ${passthroughPointers ? 'inherit' : 'pointer'}`,
        `pointer-events: ${passthroughPointers ? 'none' : 'auto'}`,
        `transform: ${isSelected ? 'scale(1.18)' : 'scale(1)'}`,
      ].join(';');
      btn.textContent =
        passed ? '✓' : marker.passNumber > 1 ? `${style.label}${marker.passNumber}` : style.label;
      if (photoCount > 0) {
        const badge = document.createElement('span');
        badge.setAttribute('aria-hidden', 'true');
        badge.textContent = photoCount > 9 ? '+' : String(photoCount);
        badge.style.cssText = [
          'position: absolute',
          'top: -5px',
          'right: -5px',
          'min-width: 14px',
          'height: 14px',
          'padding: 0 3px',
          'border-radius: 9999px',
          'background: #f59e0b',
          'border: 1.5px solid #ffffff',
          'color: #18181b',
          'font: 700 9px/11px system-ui, sans-serif',
          'text-align: center',
        ].join(';');
        btn.appendChild(badge);
      }
      const photoLabel = photoCount > 0 ? `, ${photoCount} snapshot${photoCount > 1 ? 's' : ''}` : '';
      btn.title = editable
        ? `${marker.name} (${(marker.chainageM / 1000).toFixed(2)} km${photoLabel}) · Right-click for options`
        : `${marker.name} (${(marker.chainageM / 1000).toFixed(2)} km${photoLabel})`;
      btn.setAttribute(
        'aria-label',
        `${marker.name} (${marker.kind}, ${(marker.chainageM / 1000).toFixed(2)} km, Pass ${marker.passNumber}${photoLabel})`,
      );
      btn.addEventListener('click', (event) => {
        event.stopPropagation();
        if (latestCallbacksRef.current.drawMode === 'draw' && marker.kind === 'start') {
          latestCallbacksRef.current.onMapClickCoordinate?.(marker.latitude, marker.longitude, { chainageM: 0, passNumber: 1, candidates: [], roadLines: visibleRoadLines(map) });
          return;
        }
        latestCallbacksRef.current.onSelectMarker?.(marker);
        latestCallbacksRef.current.onSelectChainage?.(marker.chainageM, marker.passNumber);
      });
      btn.addEventListener('contextmenu', (event) => {
        if (!latestCallbacksRef.current.editable) return;
        event.preventDefault();
        event.stopPropagation();
        latestCallbacksRef.current.onSelectMarker?.(marker);
        latestCallbacksRef.current.onMarkerContextMenu?.(marker);
      });
      btn.addEventListener('keydown', (event) => {
        if (!latestCallbacksRef.current.editable) return;
        if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
          event.preventDefault();
          event.stopPropagation();
          latestCallbacksRef.current.onSelectMarker?.(marker);
          latestCallbacksRef.current.onMarkerContextMenu?.(marker);
        }
      });

      const isCompactViewport = (containerRef.current?.clientWidth ?? 800) < 520;
      const isAutoSplit =
        marker.id.startsWith('split_') || /^KM\s+\d+(?:\.\d+)?$/i.test(marker.name.trim());
      const showPill =
        marker.kind !== 'start' &&
        marker.kind !== 'finish' &&
        (isSelected || (showCheckpointPills && !isAutoSplit && !isCompactViewport));

      const markerHost = document.createElement('div');
      markerHost.style.pointerEvents = passthroughPointers ? 'none' : 'auto';

      const markerInner = document.createElement('div');
      markerInner.style.cssText = [
        'position: relative',
        'display: inline-flex',
        'align-items: center',
        'justify-content: center',
      ].join(';');

      if (showPill) {
        const pill = document.createElement('span');
        pill.setAttribute('aria-hidden', 'true');
        const passSuffix = marker.passNumber > 1 ? ` · P${marker.passNumber}` : '';
        pill.textContent = `${marker.name} · ${(marker.chainageM / 1000).toFixed(2)} km${passSuffix}`;
        const darkPill = activeBasemapMeta.isDark || theme === 'dark';
        pill.style.cssText = [
          'position: absolute',
          'bottom: calc(100% + 5px)',
          'left: 50%',
          'transform: translateX(-50%)',
          'white-space: nowrap',
          'max-width: 210px',
          'overflow: hidden',
          'text-overflow: ellipsis',
          'padding: 2px 7px',
          'border-radius: 6px',
          `background: ${darkPill ? 'rgba(15, 23, 42, 0.92)' : 'rgba(255, 255, 255, 0.95)'}`,
          `color: ${darkPill ? '#f1f5f9' : '#0f172a'}`,
          `border: 1px solid ${isSelected ? '#f97316' : darkPill ? 'rgba(148, 163, 184, 0.35)' : 'rgba(15, 23, 42, 0.16)'}`,
          'font: 600 10.5px/1.3 system-ui, sans-serif',
          'box-shadow: 0 2px 8px rgba(0, 0, 0, 0.32)',
          'pointer-events: none',
        ].join(';');
        markerInner.appendChild(pill);
      }

      markerInner.appendChild(btn);
      markerHost.appendChild(markerInner);

      const markerOffset = computeMarkerScreenOffset(markers, marker);
      const instance = new maplibregl.Marker({
        element: markerHost,
        anchor: 'center',
        offset: markerOffset,
      })
        .setLngLat([marker.longitude, marker.latitude])
        .addTo(map);
      markerInstancesRef.current.push(instance);
    });
  }, [markers, selectedMarkerId, styleLoadedNonce, passedCheckpointIds, drawMode, editable, moveMarkerTargetName, showCheckpointPills, activeBasemapMeta.isDark, theme]);

  // Render Route Snap DOM pins with high-chroma figure-ground halo and vector camera icon
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    snapMarkerInstancesRef.current.forEach((m) => m.remove());
    snapMarkerInstancesRef.current = [];

    routeSnaps.forEach((snap) => {
      const isSelected = snap.snapId === selectedSnapId;
      const pinColor = snapPinColorForVisibility(snap.visibility);
      const snapHost = document.createElement('div');
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'rp-route-snap-marker';
      btn.style.cssText = [
        'width: 30px',
        'height: 30px',
        'padding: 0',
        'border-radius: 9999px',
        `border: ${isSelected ? '3px solid #ffffff' : '2.5px solid #ffffff'}`,
        `background: ${pinColor}`,
        'box-shadow: 0 3px 10px rgba(0, 0, 0, 0.45)',
        'display: grid',
        'place-items: center',
        'cursor: pointer',
        `transform: ${isSelected ? 'scale(1.16)' : 'scale(1)'}`,
      ].join(';');
      btn.appendChild(buildCameraSvgNode());
      btn.title = `${snap.label || 'Route Snap'} (${snap.visibility})`;
      btn.setAttribute(
        'aria-label',
        `Route snap (${snap.visibility}): ${snap.label || snap.captionPreview || 'View snapshot'}`,
      );
      btn.addEventListener('click', (event) => {
        event.stopPropagation();
        latestCallbacksRef.current.onSelectSnap?.(snap);
      });
      snapHost.appendChild(btn);

      const instance = new maplibregl.Marker({ element: snapHost, anchor: 'center' })
        .setLngLat([snap.lon, snap.lat])
        .addTo(map);
      snapMarkerInstancesRef.current.push(instance);
    });
  }, [routeSnaps, selectedSnapId, styleLoadedNonce]);

  // Render synchronized Starting Point / Preview Position cursor marker
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    if (!cursorVisible) {
      cursorMarkerRef.current?.remove();
      cursorMarkerRef.current = null;
      cursorButtonRef.current = null;
      cursorModeRef.current = null;
      setStartMenuOpen(false);
      return;
    }

    const desiredMode = editable ? 'editable' : 'readonly';
    if (cursorMarkerRef.current && cursorModeRef.current !== desiredMode) {
      cursorMarkerRef.current.remove();
      cursorMarkerRef.current = null;
      cursorButtonRef.current = null;
      cursorModeRef.current = null;
    }

    const isDotInteractive =
      editable && (drawMode === 'view' || drawMode === 'edit' || drawMode === 'set-start');
    const kmText = (selection.chainageM / 1000).toFixed(2);
    const accessibleLabel = `Starting point at ${kmText} km. Drag to move, press Enter for actions, Delete to remove, or arrow keys to nudge.`;

    if (!cursorMarkerRef.current) {
      if (editable) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'rp-start-dot-btn';
        btn.setAttribute('aria-label', accessibleLabel);
        btn.title = 'Starting point (drag to move, click for options)';
        btn.style.cssText = [
          'width: 32px',
          'height: 32px',
          'padding: 0',
          'border: 0',
          'border-radius: 9999px',
          'background: transparent',
          'display: grid',
          'place-items: center',
          'touch-action: none',
          '-webkit-user-select: none',
          'user-select: none',
          `cursor: ${isDotInteractive ? 'grab' : 'default'}`,
          `pointer-events: ${isDotInteractive ? 'auto' : 'none'}`,
        ].join(';');

        const ring = document.createElement('span');
        ring.setAttribute('aria-hidden', 'true');
        ring.style.cssText = [
          'width: 18px',
          'height: 18px',
          'border-radius: 9999px',
          'background: #ffffff',
          'border: 4px solid #dc2626',
          'box-shadow: 0 2px 10px rgba(0,0,0,0.4)',
          'display: block',
        ].join(';');
        btn.appendChild(ring);

        const marker = new maplibregl.Marker({
          element: btn,
          draggable: isDotInteractive,
        })
          .setLngLat([selection.longitude, selection.latitude])
          .addTo(map);

        let downPoint: { x: number; y: number } | null = null;
        btn.addEventListener('pointerdown', (ev) => {
          downPoint = { x: ev.clientX, y: ev.clientY };
          cursorDraggedRef.current = false;
        });
        btn.addEventListener('pointermove', (ev) => {
          if (!downPoint) return;
          if (Math.hypot(ev.clientX - downPoint.x, ev.clientY - downPoint.y) >= 4) {
            cursorDraggedRef.current = true;
          }
        });

        marker.on('dragstart', () => {
          cursorDraggedRef.current = true;
          btn.style.cursor = 'grabbing';
          setStartMenuOpen(false);
        });

        marker.on('dragend', () => {
          btn.style.cursor = 'grab';
          downPoint = null;
          const origin = latestCallbacksRef.current.selection;
          const dropped = marker.getLngLat();
          void Promise.resolve(
            latestCallbacksRef.current.onPlaceStartPoint?.(dropped.lat, dropped.lng),
          ).then((accepted) => {
            if (accepted === false) {
              marker.setLngLat([origin.longitude, origin.latitude]);
            } else {
              setSrAnnouncement('Starting point moved to new map location.');
            }
          });
          window.requestAnimationFrame(() => {
            cursorDraggedRef.current = false;
          });
        });

        btn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          if (cursorDraggedRef.current) {
            cursorDraggedRef.current = false;
            return;
          }
          setStartMenuOpen((open) => !open);
        });

        btn.addEventListener('contextmenu', (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          setStartMenuOpen(true);
        });

        btn.addEventListener('keydown', (ev) => {
          if (ev.key === 'Delete' || ev.key === 'Backspace') {
            ev.preventDefault();
            ev.stopPropagation();
            setStartMenuOpen(false);
            latestCallbacksRef.current.onRemoveStartPoint?.();
            setSrAnnouncement('Starting point removed.');
            return;
          }
          if (ev.key === 'Escape') {
            setStartMenuOpen(false);
            return;
          }
          if (
            ev.key === 'ArrowUp' ||
            ev.key === 'ArrowDown' ||
            ev.key === 'ArrowLeft' ||
            ev.key === 'ArrowRight'
          ) {
            ev.preventDefault();
            ev.stopPropagation();
            const origin = latestCallbacksRef.current.selection;
            const stepM = ev.shiftKey ? 50 : 12;
            const dLat =
              ev.key === 'ArrowUp' ? stepM / 111_132 : ev.key === 'ArrowDown' ? -stepM / 111_132 : 0;
            const cosLat = Math.max(0.2, Math.cos((origin.latitude * Math.PI) / 180));
            const dLon =
              ev.key === 'ArrowRight'
                ? stepM / (111_320 * cosLat)
                : ev.key === 'ArrowLeft'
                  ? -stepM / (111_320 * cosLat)
                  : 0;
            void latestCallbacksRef.current.onPlaceStartPoint?.(
              origin.latitude + dLat,
              origin.longitude + dLon,
            );
            setSrAnnouncement('Starting point nudged.');
          }
        });

        cursorButtonRef.current = btn;
        cursorMarkerRef.current = marker;
        cursorModeRef.current = 'editable';
      } else {
        const dot = document.createElement('div');
        dot.setAttribute('role', 'status');
        dot.setAttribute('aria-label', 'Preview position on course');
        dot.style.cssText = [
          'width: 18px',
          'height: 18px',
          'border-radius: 9999px',
          'background: #ffffff',
          'border: 4px solid #dc2626',
          'box-shadow: 0 2px 10px rgba(0,0,0,0.4)',
          'pointer-events: none',
        ].join(';');
        cursorMarkerRef.current = new maplibregl.Marker({ element: dot })
          .setLngLat([selection.longitude, selection.latitude])
          .addTo(map);
        cursorModeRef.current = 'readonly';
      }
    } else {
      cursorMarkerRef.current.setLngLat([selection.longitude, selection.latitude]);
      if (editable && cursorButtonRef.current) {
        cursorMarkerRef.current.setDraggable(isDotInteractive);
        cursorButtonRef.current.style.pointerEvents = isDotInteractive ? 'auto' : 'none';
        cursorButtonRef.current.style.cursor = isDotInteractive ? 'grab' : 'default';
        cursorButtonRef.current.setAttribute('aria-label', accessibleLabel);
      }
    }
  }, [
    selection.latitude,
    selection.longitude,
    selection.chainageM,
    cursorVisible,
    editable,
    drawMode,
    styleLoadedNonce,
  ]);

  // Keep the starting point action menu anchored to the projected screen coordinates
  useEffect(() => {
    const map = mapRef.current;
    const container = containerRef.current;
    if (!map || !container || !startMenuOpen || !editable || !cursorVisible) {
      setStartMenuCoords(null);
      return;
    }
    const updateMenuPos = () => {
      const pt = map.project([selection.longitude, selection.latitude]);
      const width = container.clientWidth || 320;
      const height = container.clientHeight || 360;
      const menuWidth = 236;
      const menuHeight = 160;
      const rightReserve = width < 520 ? 64 : 12;
      const clampedX = Math.max(
        12,
        Math.min(Math.max(12, width - menuWidth - rightReserve), pt.x - menuWidth / 2),
      );
      const clampedY =
        pt.y > menuHeight + 16
          ? pt.y - menuHeight - 16
          : Math.min(Math.max(12, height - menuHeight - 12), pt.y + 22);
      setStartMenuCoords({ x: clampedX, y: clampedY });
    };
    updateMenuPos();
    map.on('move', updateMenuPos);
    map.on('zoom', updateMenuPos);
    return () => {
      map.off('move', updateMenuPos);
      map.off('zoom', updateMenuPos);
    };
  }, [startMenuOpen, editable, cursorVisible, selection.latitude, selection.longitude, styleLoadedNonce]);

  // Keep studio anchored route-line or checkpoint context menus clamped inside the map viewport
  useEffect(() => {
    const map = mapRef.current;
    const container = containerRef.current;
    if (!map || !container || !anchoredOverlay) {
      setAnchoredCoords(null);
      return;
    }
    const updateAnchoredPos = () => {
      const pt = map.project([anchoredOverlay.lon, anchoredOverlay.lat]);
      const clamped = clampMapPopoverPosition(
        { x: pt.x, y: pt.y },
        { width: container.clientWidth || 320, height: container.clientHeight || 360 },
        { width: anchoredOverlay.width ?? 252, height: anchoredOverlay.height ?? 240 },
      );
      setAnchoredCoords(clamped);
    };
    updateAnchoredPos();
    map.on('move', updateAnchoredPos);
    map.on('zoom', updateAnchoredPos);
    return () => {
      map.off('move', updateAnchoredPos);
      map.off('zoom', updateAnchoredPos);
    };
  }, [anchoredOverlay?.lat, anchoredOverlay?.lon, anchoredOverlay?.width, anchoredOverlay?.height, Boolean(anchoredOverlay), styleLoadedNonce]);

  // Render live GPS indicator, meter-scaled accuracy ring, heading indicator, and survey trail
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !styleLoadedNonce || !map.getStyle()) return;
    const sourceId = 'rp-live-participant-pins';
    const data: GeoJSON.FeatureCollection<GeoJSON.Point> = {
      type: 'FeatureCollection',
      features: (liveParticipantPins ?? []).map((pin) => ({ type: 'Feature', properties: { id: pin.id, color: participantPinColor(pin.status), selected: pin.selected === true }, geometry: { type: 'Point', coordinates: [pin.lon, pin.lat] } })),
    };
    const source = map.getSource(sourceId) as maplibregl.GeoJSONSource | undefined;
    if (source) source.setData(data);
    else if (liveParticipantPins) {
      map.addSource(sourceId, { type: 'geojson', data });
      map.addLayer({ id: sourceId, type: 'circle', source: sourceId, paint: { 'circle-radius': ['case', ['get', 'selected'], 10, 7], 'circle-color': ['get', 'color'], 'circle-stroke-width': 2, 'circle-stroke-color': '#ffffff', 'circle-opacity': 0.95 } });
    }
  }, [liveParticipantPins, styleLoadedNonce]);

  const lastParticipantFitRef = useRef('');
  useEffect(() => {
    const map = mapRef.current;
    const fitKey = `${fitParticipantPinsNonce}:${styleLoadedNonce}:${routeIdentityKey || ''}`;
    if (!map || !styleLoadedNonce || !fitParticipantPinsNonce || fitKey === lastParticipantFitRef.current || !liveParticipantPins?.length) return;
    lastParticipantFitRef.current = fitKey;
    const bounds = new maplibregl.LngLatBounds();
    for (const pin of liveParticipantPins) bounds.extend([pin.lon, pin.lat]);
    map.fitBounds(bounds, { padding: 48, maxZoom: 16, duration: reducedMotion ? 0 : 240 });
  }, [fitParticipantPinsNonce, liveParticipantPins, styleLoadedNonce, routeIdentityKey, reducedMotion]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !onSelectParticipant || !map.getLayer('rp-live-participant-pins')) return;
    const onClick = (event: maplibregl.MapLayerMouseEvent) => {
      const id = event.features?.[0]?.properties?.id;
      if (typeof id === 'string') onSelectParticipant(id);
    };
    map.on('click', 'rp-live-participant-pins', onClick);
    return () => { map.off('click', 'rp-live-participant-pins', onClick); };
  }, [onSelectParticipant, styleLoadedNonce, Boolean(liveParticipantPins)]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const accSource = map.getSource('rp-gps-accuracy') as maplibregl.GeoJSONSource | undefined;
    if (accSource) {
      if (gpsLivePosition) {
        accSource.setData(
          buildGpsAccuracyCircleGeoJson(
            gpsLivePosition.lat,
            gpsLivePosition.lon,
            Math.max(4, gpsLivePosition.accuracyM),
          ),
        );
      } else {
        accSource.setData({ type: 'FeatureCollection', features: [] });
      }
    }

    const resolvedSegments: LiveTrailSegment[] =
      gpsBreadcrumbSegments && gpsBreadcrumbSegments.length > 0
        ? gpsBreadcrumbSegments
        : gpsBreadcrumbPoints && gpsBreadcrumbPoints.length > 0
          ? [gpsBreadcrumbPoints.map((pt) => [pt.lon, pt.lat] as [number, number])]
          : [];

    const trailSource = map.getSource('rp-gps-survey') as maplibregl.GeoJSONSource | undefined;
    if (trailSource) {
      trailSource.setData(buildLiveTrailGeoJson(resolvedSegments));
    }
    const matchedSource = map.getSource('rp-gps-course-match') as maplibregl.GeoJSONSource | undefined;
    matchedSource?.setData(buildLiveTrailGeoJson(gpsMatchedCourseSegments ?? []));

    const startDotSource = map.getSource('rp-gps-survey-start') as maplibregl.GeoJSONSource | undefined;
    if (startDotSource) {
      const firstCoord = resolvedSegments[0]?.[0];
      if (firstCoord) {
        startDotSource.setData({
          type: 'FeatureCollection',
          features: [
            {
              type: 'Feature',
              properties: {},
              geometry: {
                type: 'Point',
                coordinates: firstCoord,
              },
            },
          ],
        });
      } else {
        startDotSource.setData({ type: 'FeatureCollection', features: [] });
      }
    }

    if (!gpsLivePosition) {
      gpsLiveMarkerRef.current?.remove();
      gpsLiveMarkerRef.current = null;
      gpsMarkerDomRef.current = null;
      return;
    }

    if (!gpsLiveMarkerRef.current) {
      const gpsNode = document.createElement('div');
      gpsNode.className = 'rp-gps-live-marker';
      gpsNode.style.cssText = [
        'width: 64px',
        'height: 64px',
        'display: grid',
        'place-items: center',
        'pointer-events: none',
      ].join(';');

      const ns = 'http://www.w3.org/2000/svg';
      const svg = document.createElementNS(ns, 'svg');
      svg.setAttribute('viewBox', '0 0 64 64');
      svg.setAttribute('width', '64');
      svg.setAttribute('height', '64');
      svg.setAttribute('aria-hidden', 'true');
      svg.style.overflow = 'visible';

      const defs = document.createElementNS(ns, 'defs');
      const grad = document.createElementNS(ns, 'linearGradient');
      grad.setAttribute('id', 'rp-gps-cone-grad');
      grad.setAttribute('x1', '0');
      grad.setAttribute('y1', '1');
      grad.setAttribute('x2', '0');
      grad.setAttribute('y2', '0');
      const stop1 = document.createElementNS(ns, 'stop');
      stop1.setAttribute('offset', '0%');
      stop1.setAttribute('stop-color', 'currentColor');
      stop1.setAttribute('stop-opacity', '0.45');
      const stop2 = document.createElementNS(ns, 'stop');
      stop2.setAttribute('offset', '100%');
      stop2.setAttribute('stop-color', 'currentColor');
      stop2.setAttribute('stop-opacity', '0');
      grad.appendChild(stop1);
      grad.appendChild(stop2);
      defs.appendChild(grad);
      svg.appendChild(defs);

      const coneGroup = document.createElementNS(ns, 'g');
      coneGroup.setAttribute('data-gps-arrow', '1');
      coneGroup.style.display = 'none';

      // Directional radar beam pointing North (0 deg) in marker map space
      const beam = document.createElementNS(ns, 'path');
      beam.setAttribute('d', 'M32,32 L14,4 A28,28 0 0,1 50,4 Z');
      beam.setAttribute('fill', 'url(#rp-gps-cone-grad)');
      coneGroup.appendChild(beam);

      // Sharp directional chevron head just ahead of the runner puck
      const chevron = document.createElementNS(ns, 'polygon');
      chevron.setAttribute('data-gps-chevron', '1');
      chevron.setAttribute('points', '32,7 39,21 32,18 25,21');
      chevron.setAttribute('fill', '#dc2626');
      chevron.setAttribute('stroke', '#ffffff');
      chevron.setAttribute('stroke-width', '2');
      chevron.setAttribute('stroke-linejoin', 'round');
      coneGroup.appendChild(chevron);

      svg.appendChild(coneGroup);

      // Halo ring (emerald when route-snapped, amber when off-course, crimson default)
      const halo = document.createElementNS(ns, 'circle');
      halo.setAttribute('data-gps-halo', '1');
      halo.setAttribute('cx', '32');
      halo.setAttribute('cy', '32');
      halo.setAttribute('r', '14');
      halo.setAttribute('fill', 'rgba(220, 38, 38, 0.22)');
      svg.appendChild(halo);

      // Primary puck
      const puck = document.createElementNS(ns, 'circle');
      puck.setAttribute('data-gps-puck', '1');
      puck.setAttribute('cx', '32');
      puck.setAttribute('cy', '32');
      puck.setAttribute('r', '9.5');
      puck.setAttribute('fill', '#dc2626');
      puck.setAttribute('stroke', '#ffffff');
      puck.setAttribute('stroke-width', '2.8');
      svg.appendChild(puck);

      const centerDot = document.createElementNS(ns, 'circle');
      centerDot.setAttribute('cx', '32');
      centerDot.setAttribute('cy', '32');
      centerDot.setAttribute('r', '3.2');
      centerDot.setAttribute('fill', '#ffffff');
      svg.appendChild(centerDot);

      gpsNode.appendChild(svg);
      gpsMarkerDomRef.current = {
        puckEl: puck,
        haloEl: halo,
        chevronEl: chevron,
        arrowEl: coneGroup,
      };
      gpsLiveMarkerRef.current = new maplibregl.Marker({
        element: gpsNode,
        anchor: 'center',
        rotationAlignment: 'map',
        pitchAlignment: 'map',
      })
        .setLngLat([gpsLivePosition.lon, gpsLivePosition.lat])
        .addTo(map);
    } else {
      gpsLiveMarkerRef.current.setLngLat([gpsLivePosition.lon, gpsLivePosition.lat]);
    }

    const el = gpsLiveMarkerRef.current.getElement();
    const stateDesc = gpsLivePosition.routeSnapped
      ? 'aligned on GPX route'
      : gpsLivePosition.offRoute
        ? 'off route'
        : 'live GPS';
    el.setAttribute(
      'aria-label',
      `Runner position (${stateDesc}, ±${Math.round(gpsLivePosition.accuracyM)}m)`,
    );
    el.style.opacity = gpsLivePosition.isStale ? '0.6' : '1';
    const accentColor = gpsLivePosition.offRoute
      ? '#d97706'
      : gpsLivePosition.routeSnapped
        ? '#059669'
        : '#dc2626';
    el.style.color = accentColor;
    const haloColor = gpsLivePosition.offRoute
      ? 'rgba(217, 119, 6, 0.28)'
      : gpsLivePosition.routeSnapped
        ? 'rgba(5, 150, 105, 0.28)'
        : 'rgba(220, 38, 38, 0.24)';

    const domCache = gpsMarkerDomRef.current;
    const puckEl = domCache?.puckEl ?? (el.querySelector('[data-gps-puck="1"]') as SVGElement | null);
    const haloEl = domCache?.haloEl ?? (el.querySelector('[data-gps-halo="1"]') as SVGElement | null);
    const chevronEl = domCache?.chevronEl ?? (el.querySelector('[data-gps-chevron="1"]') as SVGElement | null);
    const arrowEl = domCache?.arrowEl ?? (el.querySelector('[data-gps-arrow="1"]') as SVGElement | null);
    if (puckEl) puckEl.setAttribute('fill', accentColor);
    if (haloEl) haloEl.setAttribute('fill', haloColor);
    if (chevronEl) chevronEl.setAttribute('fill', accentColor);

    const liveStreamHeading = headingStream?.getSnapshot().headingDeg ?? gpsLivePosition.headingDeg;
    if (arrowEl) {
      if (typeof liveStreamHeading === 'number' && Number.isFinite(liveStreamHeading)) {
        const normalizedHeading = normalizeAngleDeg(liveStreamHeading);
        arrowEl.style.display = 'inline';
        gpsLiveMarkerRef.current.setRotation(normalizedHeading);
      } else {
        arrowEl.style.display = 'none';
        gpsLiveMarkerRef.current.setRotation(0);
      }
    }
  }, [gpsLivePosition, gpsBreadcrumbPoints, gpsBreadcrumbSegments, gpsMatchedCourseSegments, styleLoadedNonce, headingStream]);

  const scheduleBearingSpring = useCallback(
    (targetDeg: number) => {
      const map = mapRef.current;
      if (!map || !headingUpModeRef.current) return;
      const normalized = normalizeAngleDeg(targetDeg);
      targetHeadingRef.current = normalized;

      if (reducedMotion) {
        try {
          map.setBearing(normalized);
        } catch {
          // Ignore if map torn down
        }
        return;
      }

      if (springRafRef.current !== null) return;
      springLastFrameMsRef.current =
        typeof performance !== 'undefined' ? performance.now() : Date.now();
      springRef.current = {
        angleDeg: mapBearingRef.current,
        velocityDegPerSec: springRef.current.velocityDegPerSec,
      };

      const tick = (nowMs: number) => {
        if (!headingUpModeRef.current || targetHeadingRef.current === null) {
          springRafRef.current = null;
          return;
        }
        const activeMap = mapRef.current;
        if (!activeMap) {
          springRafRef.current = null;
          return;
        }
        const dtSec = Math.max(0.001, (nowMs - springLastFrameMsRef.current) / 1000);
        springLastFrameMsRef.current = nowMs;
        const next = stepAngularSpring(springRef.current, targetHeadingRef.current, dtSec, 12);
        springRef.current = { angleDeg: next.angleDeg, velocityDegPerSec: next.velocityDegPerSec };
        try {
          activeMap.setBearing(next.angleDeg);
        } catch {
          springRafRef.current = null;
          return;
        }
        if (next.settled) {
          springRafRef.current = null;
          return;
        }
        springRafRef.current = window.requestAnimationFrame(tick);
      };

      springRafRef.current = window.requestAnimationFrame(tick);
    },
    [reducedMotion],
  );

  // Imperative 60fps Heading-Up camera + marker orientation via HeadingStream
  useEffect(() => {
    if (!headingStream) return undefined;

    const applyHeadingSample = (heading: number | null) => {
      const marker = gpsLiveMarkerRef.current;
      const arrowEl = gpsMarkerDomRef.current?.arrowEl;
      if (marker) {
        if (typeof heading === 'number' && Number.isFinite(heading)) {
          if (arrowEl && arrowEl.style.display !== 'inline') {
            arrowEl.style.display = 'inline';
          }
          marker.setRotation(normalizeAngleDeg(heading));
        } else {
          if (arrowEl && arrowEl.style.display !== 'none') {
            arrowEl.style.display = 'none';
          }
          marker.setRotation(0);
        }
      }
      if (headingUpModeRef.current && typeof heading === 'number' && Number.isFinite(heading)) {
        scheduleBearingSpring(heading);
      }
    };

    applyHeadingSample(headingStream.getSnapshot().headingDeg);
    return headingStream.subscribe((snapshot) => {
      applyHeadingSample(snapshot.headingDeg);
    });
  }, [headingStream, scheduleBearingSpring]);

  // Handle Track-Up <-> North-Up transitions & fallback headingDeg prop when headingStream is omitted
  useEffect(() => {
    const map = mapRef.current;
    const wasHeadingUp = prevHeadingUpModeRef.current;
    prevHeadingUpModeRef.current = headingUpMode;
    if (!map) return;

    if (!headingUpMode) {
      if (springRafRef.current !== null) {
        window.cancelAnimationFrame(springRafRef.current);
        springRafRef.current = null;
      }
      targetHeadingRef.current = null;
      springRef.current.velocityDegPerSec = 0;

      if (wasHeadingUp && !pausedByUserGestureRef.current) {
        const offNorth = Math.abs(shortestAngleDeltaDeg(0, mapBearingRef.current)) > 0.5;
        if (offNorth) {
          try {
            map.easeTo({ bearing: 0, duration: reducedMotion ? 0 : 220 });
          } catch {
            // Ignore if map torn down
          }
        }
      }
      pausedByUserGestureRef.current = false;
      return;
    }

    pausedByUserGestureRef.current = false;
    if (!wasHeadingUp) {
      springRef.current = {
        angleDeg: mapBearingRef.current,
        velocityDegPerSec: 0,
      };
    }

    const heading = headingStream
      ? headingStream.getSnapshot().headingDeg
      : gpsLivePosition?.headingDeg;
    if (typeof heading === 'number' && Number.isFinite(heading)) {
      scheduleBearingSpring(heading);
    }
  }, [headingUpMode, headingStream, gpsLivePosition?.headingDeg, reducedMotion, scheduleBearingSpring]);

  // Lock map pan/rotate & enforce tool-appropriate cursor + live brush/eraser pointer capture
  const lockCamera =
    editable &&
    !spacePanActive &&
    (mapPanLocked || (drawMode !== 'view' && drawMode !== 'set-start'));
  const activeCursor = !editable
    ? 'grab'
    : moveMarkerTargetName
      ? 'crosshair'
      : spacePanActive || (drawMode === 'view' && !mapPanLocked)
        ? (isPointerDown ? 'grabbing' : 'grab')
        : drawMode === 'paint'
          ? PAINT_CURSOR
          : drawMode === 'erase'
            ? ERASE_CURSOR
            : drawMode === 'draw' || drawMode === 'place-marker' || drawMode === 'set-start'
              ? 'crosshair'
              : drawMode === 'edit'
                ? 'pointer'
                : 'not-allowed';

  useEffect(() => {
    const map = mapRef.current;
    const el = containerRef.current;
    if (!map || !el) return;

    const applyCursor = (cursorValue: string) => {
      el.style.cursor = cursorValue;
      try {
        map.getCanvas().style.cursor = cursorValue;
        map.getCanvasContainer().style.cursor = cursorValue;
      } catch {
        // Map torn down
      }
    };

    applyCursor(activeCursor);

    if (editable) {
      try {
        if (lockCamera) {
          map.dragPan.disable();
          map.dragRotate.disable();
          map.doubleClickZoom.disable();
          map.boxZoom.disable();
          map.touchZoomRotate.disableRotation();
        } else {
          map.dragPan.enable();
          map.dragRotate.enable();
          map.doubleClickZoom.enable();
          map.boxZoom.enable();
          map.touchZoomRotate.enableRotation();
        }
      } catch {
        // Ignore if map torn down
      }
    }

    const computeReticle = (clientX: number, clientY: number) => {
      const rect = el.getBoundingClientRect();
      const x = clientX - rect.left;
      const y = clientY - rect.top;
      if (x < 0 || y < 0 || x > rect.width || y > rect.height) return null;
      const centerLat = map.getCenter().lat;
      const metersPerPx =
        (156543.03392 * Math.cos((centerLat * Math.PI) / 180)) /
        Math.pow(2, map.getZoom());
      const pixelDiameter =
        drawMode === 'erase'
          ? Math.max(22, Math.min(180, (eraseRadiusM * 2) / Math.max(0.05, metersPerPx)))
          : 26;
      return { x, y, pixelDiameter };
    };

    const isBrushActive = editable && !spacePanActive && (drawMode === 'paint' || drawMode === 'erase');

    let drawing = false;
    let stroke: Array<{ lat: number; lon: number }> = [];
    let lastEraseAt = 0;

    const updatePreview = (coords: Array<{ lat: number; lon: number }>) => {
      const src = map.getSource('rp-paint-preview') as maplibregl.GeoJSONSource | undefined;
      if (!src) return;
      src.setData(
        coords.length >= 2
          ? {
              type: 'FeatureCollection',
              features: [
                {
                  type: 'Feature',
                  properties: {},
                  geometry: {
                    type: 'LineString',
                    coordinates: coords.map((p) => [p.lon, p.lat]),
                  },
                },
              ],
            }
          : { type: 'FeatureCollection', features: [] },
      );
    };

    const unprojectPointer = (clientX: number, clientY: number) => {
      const rect = el.getBoundingClientRect();
      const lngLat = map.unproject([clientX - rect.left, clientY - rect.top]);
      return { lat: Number(lngLat.lat.toFixed(6)), lon: Number(lngLat.lng.toFixed(6)) };
    };

    const handleDown = (ev: PointerEvent) => {
      setIsPointerDown(true);
      if (!isBrushActive || ev.button !== 0) return;
      ev.preventDefault();
      ev.stopPropagation();
      drawing = true;
      const pt = unprojectPointer(ev.clientX, ev.clientY);
      if (drawMode === 'paint') {
        stroke = [pt];
        updatePreview(stroke);
      } else if (drawMode === 'erase') {
        lastEraseAt = Date.now();
        latestCallbacksRef.current.onEraseAtCoordinate?.(pt.lat, pt.lon);
      }
    };

    const handleMove = (ev: PointerEvent) => {
      if (isBrushActive) {
        setHoverReticle(computeReticle(ev.clientX, ev.clientY));
      } else {
        setHoverReticle((curr) => (curr !== null ? null : curr));
      }

      if (!drawing || !isBrushActive) return;
      ev.preventDefault();
      ev.stopPropagation();
      const pt = unprojectPointer(ev.clientX, ev.clientY);
      if (drawMode === 'paint') {
        stroke.push(pt);
        updatePreview(stroke);
      } else if (drawMode === 'erase') {
        const now = Date.now();
        if (now - lastEraseAt >= 85) {
          lastEraseAt = now;
          latestCallbacksRef.current.onEraseAtCoordinate?.(pt.lat, pt.lon);
        }
      }
    };

    const handleLeave = () => {
      setHoverReticle(null);
    };

    const finishStroke = () => {
      setIsPointerDown(false);
      if (!drawing) return;
      drawing = false;
      if (drawMode === 'paint' && stroke.length >= 2) {
        latestCallbacksRef.current.onPaintStrokeCommit?.(stroke);
      }
      stroke = [];
      updatePreview([]);
    };

    el.addEventListener('pointerdown', handleDown, { capture: true });
    el.addEventListener('pointermove', handleMove);
    el.addEventListener('pointerleave', handleLeave);
    window.addEventListener('pointermove', handleMove, { capture: true });
    window.addEventListener('pointerup', finishStroke);
    window.addEventListener('pointercancel', finishStroke);

    return () => {
      el.removeEventListener('pointerdown', handleDown, { capture: true });
      el.removeEventListener('pointermove', handleMove);
      el.removeEventListener('pointerleave', handleLeave);
      window.removeEventListener('pointermove', handleMove, { capture: true });
      window.removeEventListener('pointerup', finishStroke);
      window.removeEventListener('pointercancel', finishStroke);
      setHoverReticle(null);
      setIsPointerDown(false);
      applyCursor('');
    };
  }, [editable, drawMode, mapPanLocked, spacePanActive, eraseRadiusM, activeCursor, isPointerDown, lockCamera, styleLoadedNonce]);

  // Lazy-load Terra Draw for vertex editing, and re-bind after MapLibre style swaps.
  useEffect(() => {
    const map = mapRef.current;
    if (!editable || !map || !styleLoadedNonce) return;

    let cancelled = false;
    const setupTerraDraw = async () => {
      if (terraDrawRef.current && terraDrawStyleNonceRef.current !== styleLoadedNonce) {
        try {
          terraDrawRef.current.stop();
        } catch {
          // Previous style swap already removed Terra Draw layers/sources
        }
        terraDrawRef.current = null;
      }

      if (!terraDrawRef.current && drawMode !== 'edit') {
        return;
      }

      if (!terraDrawRef.current) {
        const [
          { TerraDraw, TerraDrawLineStringMode, TerraDrawSelectMode, TerraDrawRenderMode },
          { TerraDrawMapLibreGLAdapter },
        ] = await Promise.all([
          import('terra-draw'),
          import('terra-draw-maplibre-gl-adapter'),
        ]);
        if (cancelled || !map.getStyle()) return;

        const adapter = new TerraDrawMapLibreGLAdapter({ map });
        const td = new TerraDraw({
          adapter,
          modes: [
            new TerraDrawLineStringMode({
              styles: {
                lineStringColor: '#ea580c',
                lineStringWidth: 4,
              },
            }),
            new TerraDrawSelectMode({
              flags: {
                linestring: {
                  feature: {
                    draggable: false,
                    coordinates: {
                      midpoints: true,
                      draggable: true,
                      deletable: true,
                    },
                  },
                },
              },
            }),
            new TerraDrawRenderMode({
              modeName: 'render',
              styles: {},
            }),
          ],
        });
        td.start();

        td.on('finish', () => {
          const snapshot = td.getSnapshot();
          const lineSegs: CanonicalSegmentInput[] = snapshot
            .filter((f) => f.geometry.type === 'LineString' && Array.isArray(f.geometry.coordinates) && f.geometry.coordinates.length >= 2)
            .map((f, idx) => ({
              id: `drawn_${idx + 1}`,
              name: `Drawn section ${idx + 1}`,
              sourceKind: 'drawn',
              points: (f.geometry.coordinates as number[][]).map((coord) => ({
                lat: coord[1],
                lon: coord[0],
              })),
            }));
          latestCallbacksRef.current.onDrawnSegmentsChange?.(lineSegs);
        });

        terraDrawRef.current = td as unknown as typeof terraDrawRef.current;
        terraDrawStyleNonceRef.current = styleLoadedNonce;
      }

      const td = terraDrawRef.current;
      if (!td) return;
      try {
        if (drawMode === 'edit') {
          td.clear();
          const drawnFeatures = route.canonicalGeometry.isCanvasCleared
            ? []
            : route.canonicalGeometry.segments
                .filter((s) => s.sourceKind === 'drawn' && s.points.length >= 2)
                .map((s) => ({
                  type: 'Feature' as const,
                  geometry: {
                    type: 'LineString' as const,
                    coordinates: s.points.map((p) => [p.lon, p.lat]),
                  },
                  properties: { mode: 'linestring' },
                }));
          if (drawnFeatures.length > 0) {
            td.addFeatures(drawnFeatures as unknown as Parameters<typeof td.addFeatures>[0]);
          }
          td.setMode('select');
        } else {
          td.clear();
          td.setMode('render');
        }
      } catch {
        // Style swap in progress; next styleLoadedNonce will re-bind Terra Draw cleanly
      }
    };

    void setupTerraDraw();

    return () => {
      cancelled = true;
    };
  }, [editable, drawMode, styleLoadedNonce]);

  // Course preview playback (pauses off-screen via IntersectionObserver / contentvisibilityautostatechange and respects reduced motion)
  useEffect(() => {
    if (!isPlayingPreview || !onSelectChainage) return;
    if (reducedMotion) {
      setIsPlayingPreview(false);
      return;
    }
    const el = containerRef.current;
    const handleVisibilitySkip = (ev: Event) => {
      if ((ev as { skipped?: boolean }).skipped) {
        setIsPlayingPreview(false);
      }
    };
    el?.addEventListener('contentvisibilityautostatechange', handleVisibilitySkip);

    const observer =
      typeof IntersectionObserver !== 'undefined' && el
        ? new IntersectionObserver(
            (entries) => {
              if (entries[0] && !entries[0].isIntersecting) {
                setIsPlayingPreview(false);
              }
            },
            { threshold: 0.05 },
          )
        : null;
    if (observer && el) observer.observe(el);

    const stepM = Math.max(40, route.distanceM / 120);
    const interval = window.setInterval(() => {
      const next = selection.chainageM + stepM;
      if (next >= route.distanceM) {
        onSelectChainage(route.distanceM, 1);
        setIsPlayingPreview(false);
      } else {
        onSelectChainage(next, selection.passNumber);
      }
    }, 120);
    return () => {
      window.clearInterval(interval);
      observer?.disconnect();
      el?.removeEventListener('contentvisibilityautostatechange', handleVisibilitySkip);
    };
  }, [isPlayingPreview, selection.chainageM, selection.passNumber, route.distanceM, onSelectChainage, reducedMotion]);

  if (!webglReady || mapFatalError) {
    return (
      <div className={`relative w-full ${heightClassName}`}>
        <SchematicMapFallback
          route={route}
          markers={markers}
          selection={selection}
          selectedMarkerId={selectedMarkerId}
          routeSnaps={routeSnaps}
          selectedSnapId={selectedSnapId}
          cursorVisible={cursorVisible}
          editable={editable}
          drawMode={drawMode}
          gpsLivePosition={gpsLivePosition}
          liveParticipantPins={liveParticipantPins}
          onSelectParticipant={onSelectParticipant}
          locateStatus={locateStatus}
          onLocateMe={onLocateMe}
          onCenterOnUser={onCenterOnUser}
          onSelectMarker={onSelectMarker}
          onSelectSnap={onSelectSnap}
          onSelectChainage={onSelectChainage}
          onPlaceStartPoint={onPlaceStartPoint}
        />
        {snapOverlay}
      </div>
    );
  }

  return (
    <div
      data-fullscreen={fullscreenActive ? 'true' : 'false'}
      data-draw-mode={drawMode}
      data-pan-locked={lockCamera ? 'true' : 'false'}
      className={
        selfManagedFullscreen
          ? 'fixed inset-0 z-50 flex flex-col gap-2 bg-[var(--surface-page)] p-3 sm:p-4'
          : heightClassName.includes('h-full')
            ? 'h-full w-full'
            : 'space-y-2'
      }
    >
      {selfManagedFullscreen && studioOverlaySlot}

      <div
        className={`relative w-full overflow-hidden rounded-2xl border border-[var(--border-default)] bg-[var(--surface-inset)] ${
          selfManagedFullscreen ? 'min-h-0 flex-1' : heightClassName
        }`}
      >
        <div
          ref={containerRef}
          style={{
            backgroundColor: theme === 'dark' ? '#0c2640' : '#cbe1f2',
            touchAction: lockCamera ? 'none' : 'auto',
          }}
          className="h-full w-full"
          aria-label="Interactive geographic race course map"
        />

        <div className="sr-only" aria-live="polite">
          {srAnnouncement}
        </div>

        {/* Anchored Route Line / Checkpoint Context Menu Popover */}
        {anchoredOverlay && anchoredCoords && (
          <div
            style={{
              left: `${anchoredCoords.x}px`,
              top: `${anchoredCoords.y}px`,
              width: `${anchoredOverlay.width ?? 252}px`,
            }}
            onClick={(ev) => ev.stopPropagation()}
            onContextMenu={(ev) => ev.stopPropagation()}
            className="pointer-events-auto absolute z-30"
          >
            {anchoredOverlay.content}
          </div>
        )}

        {/* Starting Point Quick Action Popover */}
        {startMenuOpen && editable && cursorVisible && startMenuCoords && (
          <div
            role="group"
            aria-label="Starting point actions"
            style={{
              left: `${startMenuCoords.x}px`,
              top: `${startMenuCoords.y}px`,
            }}
            className="pointer-events-auto absolute z-30 w-[236px] rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] p-2.5 shadow-lg space-y-2"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="text-xs font-semibold text-[var(--text-primary)]">
                  Starting point
                </p>
                <p className="truncate font-mono text-xs text-[var(--text-secondary)]">
                  {selection.latitude.toFixed(5)}, {selection.longitude.toFixed(5)}
                </p>
              </div>
              <button
                type="button"
                aria-label="Close starting point menu"
                onClick={() => setStartMenuOpen(false)}
                className="flex min-h-11 min-w-11 items-center justify-center rounded-lg border border-[var(--border-control)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
            <div className="flex flex-col gap-1.5">
              <button
                type="button"
                onClick={() => {
                  setStartMenuOpen(false);
                  onRequestStartPointMode?.();
                }}
                className="inline-flex min-h-10 w-full items-center justify-center gap-1.5 rounded-lg border border-[var(--border-default)] bg-[var(--surface-inset)] px-2.5 text-xs font-semibold text-[var(--text-primary)] hover:border-red-600/60"
              >
                <Crosshair className="h-3.5 w-3.5" aria-hidden="true" />
                Place elsewhere
              </button>
              <button
                type="button"
                onClick={() => {
                  setStartMenuOpen(false);
                  onRemoveStartPoint?.();
                  setSrAnnouncement('Starting point removed.');
                }}
                className="inline-flex min-h-10 w-full items-center justify-center gap-1.5 rounded-lg border border-red-500/40 bg-red-500/10 px-2.5 text-xs font-semibold text-red-700 hover:bg-red-500/20 dark:text-red-300"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                Remove dot
              </button>
            </div>
          </div>
        )}

        {/* Real-time Paintbrush / Eraser Cursor Reticle */}
        {hoverReticle && editable && !spacePanActive && (drawMode === 'paint' || drawMode === 'erase') && (
          <div
            aria-hidden="true"
            style={{
              left: `${hoverReticle.x}px`,
              top: `${hoverReticle.y}px`,
              width: `${hoverReticle.pixelDiameter}px`,
              height: `${hoverReticle.pixelDiameter}px`,
              transform: 'translate(-50%, -50%)',
            }}
            className={`pointer-events-none absolute z-20 flex items-center justify-center rounded-full ${
              drawMode === 'erase'
                ? 'border-2 border-dashed border-red-500 bg-red-500/15'
                : 'border-2 border-orange-500 bg-orange-500/15'
            }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                drawMode === 'erase' ? 'bg-red-500' : 'bg-orange-500'
              }`}
            />
            <span className="absolute -bottom-5 whitespace-nowrap rounded bg-zinc-900/85 px-1.5 py-0.5 text-xs font-mono font-semibold text-white shadow">
              {drawMode === 'erase' ? `${eraseRadiusM}m eraser` : `Paint · ${paintSpacingM}m`}
            </span>
          </div>
        )}

        {/* Top-left custom overlay, live compass, and basemap recovery banner */}
        {(topLeftOverlay || compassHud || tileErrorNotice || basemapNotice || terrainNotice) && (
          <div className="pointer-events-none absolute left-3 top-3 z-10 flex max-w-[calc(100%-5.25rem)] flex-col items-start gap-2">
            {topLeftOverlay && (
              <div className="pointer-events-auto max-w-full">
                {topLeftOverlay}
              </div>
            )}
            {compassHud && (
              <CompassHud
                headingDeg={compassHud.headingDeg}
                mapBearingDeg={mapBearingRef.current}
                source={compassHud.source}
                needsCalibration={compassHud.needsCalibration}
                headingUpMode={headingUpMode}
                compact={compactControls}
                headingStream={headingStream}
                subscribeMapBearing={subscribeMapBearing}
                getMapBearingDeg={getMapBearingDeg}
                onToggleHeadingUp={
                  onToggleHeadingUp ? () => onToggleHeadingUp(!headingUpMode) : undefined
                }
                onResetNorth={() => {
                  pausedByUserGestureRef.current = false;
                  onToggleHeadingUp?.(false);
                  mapRef.current?.easeTo({ bearing: 0, duration: reducedMotion ? 0 : 220 });
                }}
                permissionState={compassHud.permissionState}
                onRequestPermission={compassHud.onRequestPermission}
              />
            )}
            {(tileErrorNotice || basemapNotice || terrainNotice) && (
              <div
                role="status"
                className="pointer-events-auto flex flex-wrap items-center gap-2 rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)]/95 px-3 py-2 text-xs text-[var(--text-primary)] shadow-sm"
              >
                <span>{tileErrorNotice || terrainNotice || (compactControls ? 'Offline map view.' : basemapNotice)}</span>
                {providerId === 'local-fallback' && !tileErrorNotice && (
                  <button
                    type="button"
                    onClick={() => setProviderId('openfreemap')}
                    className="inline-flex min-h-8 items-center gap-1 rounded-lg border border-[var(--border-default)] px-2 font-semibold text-red-700 hover:bg-[var(--surface-hover)] dark:text-red-400"
                  >
                    <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                    Retry basemap
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {/* Top-right compact map controls (slim vertical rail in runner views, 2-col grid in studio) */}
        <div
          className={`pointer-events-auto absolute right-3 top-3 z-10 ${
            compactControls ? 'flex flex-col items-end gap-1.5' : 'grid grid-cols-2 gap-1'
          } ${
            compactControls && !toolsExpanded && !fullscreenActive ? '[&>button:not([data-quick-control])]:hidden' : ''
          }`}
        >
          {compactControls && !fullscreenActive && (
            <button
              type="button"
              data-quick-control
              aria-expanded={toolsExpanded}
              aria-label={toolsExpanded ? 'Hide map tools' : 'More map tools'}
              title={toolsExpanded ? 'Hide map tools' : 'Map tools'}
              onClick={() => setToolsExpanded((open) => !open)}
              className={`grid min-h-11 min-w-11 lg:min-h-9 lg:min-w-9 place-items-center rounded-xl border shadow-sm transition-colors ${
                toolsExpanded
                  ? 'border-red-600 bg-red-700 text-white'
                  : 'border-[var(--border-default)] bg-[var(--surface-card)]/95 text-[var(--text-primary)] hover:border-red-600/60'
              }`}
            >
              <Layers className="size-4" aria-hidden="true" />
            </button>
          )}
          <button
            type="button"
            onClick={() => mapRef.current?.zoomIn({ duration: reducedMotion ? 0 : 180 })}
            aria-label="Zoom in map"
            title="Zoom in"
            className="flex min-h-11 min-w-11 lg:min-h-9 lg:min-w-9 items-center justify-center rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)]/95 text-[var(--text-primary)] shadow-sm hover:border-red-600/60 hover:text-red-700 dark:hover:text-red-400"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => mapRef.current?.zoomOut({ duration: reducedMotion ? 0 : 180 })}
            aria-label="Zoom out map"
            title="Zoom out"
            className="flex min-h-11 min-w-11 lg:min-h-9 lg:min-w-9 items-center justify-center rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)]/95 text-[var(--text-primary)] shadow-sm hover:border-red-600/60 hover:text-red-700 dark:hover:text-red-400"
          >
            <Minus className="h-4 w-4" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => fitRouteBounds(false)}
            aria-label="Fit entire course on map"
            title="Fit course"
            className="flex min-h-11 min-w-11 lg:min-h-9 lg:min-w-9 items-center justify-center rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)]/95 text-[var(--text-primary)] shadow-sm hover:border-red-600/60 hover:text-red-700 dark:hover:text-red-400"
          >
            <Focus className="h-4 w-4" aria-hidden="true" />
          </button>
          {onLocateMe && (
            <button
              type="button"
              data-quick-control
              onClick={() => {
                if (locationState === 'off') {
                  onLocateMe();
                } else if (gpsLivePosition && onCenterOnUser) {
                  onCenterOnUser();
                } else {
                  onLocateMe();
                }
              }}
              aria-pressed={locationState ? locationState === 'active' : locateStatus === 'active'}
              aria-label={
                locationState === 'off'
                  ? 'Location is off. Tap to turn on location'
                  : locationState === 'locating' || locateStatus === 'locating'
                    ? 'Finding your location on the map'
                    : locationState === 'active' || gpsLivePosition
                      ? 'Location active. Tap to center map on your live location'
                      : 'Show my location on the map'
              }
              title={
                locationState === 'off'
                  ? 'Location off (tap to turn on)'
                  : locationState === 'locating' || locateStatus === 'locating'
                    ? 'Finding your location...'
                    : locationState === 'active' || gpsLivePosition
                      ? 'Location on (tap to center on me)'
                      : 'My location'
              }
              className={`flex min-h-11 min-w-11 lg:min-h-9 lg:min-w-9 items-center justify-center rounded-xl border text-xs font-semibold shadow-sm transition-colors cursor-pointer ${
                locationState === 'off'
                  ? 'border-orange-500 bg-orange-600 text-white hover:bg-orange-500'
                  : locationState === 'locating'
                    ? 'border-amber-500 bg-amber-500 text-zinc-950 motion-safe:animate-pulse'
                    : locationState === 'active'
                      ? 'border-emerald-500 bg-emerald-600 text-white hover:bg-emerald-500'
                      : locateStatus === 'active'
                        ? 'border-red-600 bg-red-700 text-white hover:bg-red-600'
                        : 'border-[var(--border-default)] bg-[var(--surface-card)]/95 text-[var(--text-primary)] hover:border-red-600/60 hover:text-red-700 dark:hover:text-red-400'
              }`}
            >
              {locationState === 'off' ? (
                <LocateOff className="h-4 w-4" aria-hidden="true" />
              ) : (
                <LocateFixed className="h-4 w-4" aria-hidden="true" />
              )}
            </button>
          )}
          <button
            type="button"
            onClick={toggleFullscreen}
            aria-pressed={fullscreenActive}
            aria-label={fullscreenActive ? 'Exit fullscreen map' : 'Toggle fullscreen map'}
            title={fullscreenActive ? 'Exit fullscreen (Esc)' : 'Fullscreen map'}
            className={`flex min-h-11 min-w-11 lg:min-h-9 lg:min-w-9 items-center justify-center rounded-xl border text-xs font-semibold shadow-sm ${
              fullscreenActive
                ? 'border-red-600 bg-red-700 text-white'
                : 'border-[var(--border-default)] bg-[var(--surface-card)]/95 text-[var(--text-primary)] hover:border-red-600/60'
            }`}
          >
            {fullscreenActive ? (
              <Minimize2 className="h-4 w-4" aria-hidden="true" />
            ) : (
              <Maximize2 className="h-4 w-4" aria-hidden="true" />
            )}
          </button>
          {!hideBuiltInLayerToggles && (
            <>
              <button
                type="button"
                onClick={toggleImagery}
                aria-pressed={activeImagery}
                aria-label={activeImagery ? 'Hide satellite imagery' : 'Show satellite imagery'}
                title={activeImagery ? 'Hide Satellite' : 'Satellite view'}
                className={`flex min-h-11 min-w-11 lg:min-h-9 lg:min-w-9 items-center justify-center rounded-xl border text-xs font-semibold shadow-sm ${
                  activeImagery
                    ? 'border-red-600 bg-red-700 text-white'
                    : 'border-[var(--border-default)] bg-[var(--surface-card)]/95 text-[var(--text-primary)] hover:border-red-600/60'
                }`}
              >
                <Globe className="h-4 w-4" aria-hidden="true" />
              </button>
              <button
                type="button"
                data-quick-control
                onClick={toggle3D}
                aria-pressed={active3D}
                aria-label={active3D ? 'Switch to 2D map view' : 'Switch to 3D map view'}
                title={active3D ? 'Switch to 2D' : 'Switch to 3D'}
                className={`flex min-h-11 min-w-11 lg:min-h-9 lg:min-w-9 items-center justify-center rounded-xl border text-xs font-semibold shadow-sm ${
                  active3D
                    ? 'border-red-600 bg-red-700 text-white'
                    : 'border-[var(--border-default)] bg-[var(--surface-card)]/95 text-[var(--text-primary)] hover:border-red-600/60'
                }`}
              >
                <span className="font-mono text-[11px] font-semibold" aria-hidden="true">
                  {active3D ? '3D' : '2D'}
                </span>
              </button>
            </>
          )}
          {onToggleMapTheme && (
            <button
              type="button"
              onClick={() => onToggleMapTheme(theme === 'light' ? 'dark' : 'light')}
              aria-pressed={theme === 'dark'}
              aria-label={theme === 'light' ? 'Switch map colors to dark' : 'Switch map colors to light'}
              title={theme === 'light' ? 'Dark map' : 'Light map'}
              className={`flex min-h-11 min-w-11 lg:min-h-9 lg:min-w-9 items-center justify-center rounded-xl border text-xs font-semibold shadow-sm ${
                theme === 'dark'
                  ? 'border-red-600 bg-red-700 text-white'
                  : 'border-[var(--border-default)] bg-[var(--surface-card)]/95 text-[var(--text-primary)] hover:border-red-600/60'
              }`}
            >
              {theme === 'light' ? (
                <Moon className="h-4 w-4" aria-hidden="true" />
              ) : (
                <Sun className="h-4 w-4" aria-hidden="true" />
              )}
            </button>
          )}
          {onSelectChainage && !editable && !reducedMotion && (
            <button
              type="button"
              onClick={() => setIsPlayingPreview((p) => !p)}
              aria-pressed={isPlayingPreview}
              aria-label={isPlayingPreview ? 'Pause course preview' : 'Play course preview'}
              title={isPlayingPreview ? 'Pause preview' : 'Preview course'}
              className={`flex min-h-11 min-w-11 lg:min-h-9 lg:min-w-9 items-center justify-center rounded-xl border text-xs font-semibold shadow-sm ${
                isPlayingPreview
                  ? 'border-red-600 bg-red-700 text-white'
                  : 'border-[var(--border-default)] bg-[var(--surface-card)]/95 text-[var(--text-primary)] hover:border-red-600/60'
              }`}
            >
              {isPlayingPreview ? (
                <Pause className="h-4 w-4" aria-hidden="true" />
              ) : (
                <Play className="h-4 w-4" aria-hidden="true" />
              )}
            </button>
          )}
        </div>

        {/* Bottom-left Course Telemetry HUD + Preview Position + Pan Lock status */}
        {!hideHud && (
          <div className="pointer-events-none absolute bottom-2.5 left-2.5 z-10 flex max-w-[calc(100%-6.75rem)] flex-wrap items-center gap-2 rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)]/95 px-2.5 py-1.5 text-xs text-[var(--text-primary)] shadow-sm">
            <Compass className="h-3.5 w-3.5 shrink-0 text-red-700 dark:text-red-400" aria-hidden="true" />
            <span className="font-mono font-semibold">
              {isEmptyCanvas
                ? '0.00 km (Empty)'
                : route.canonicalGeometry.isCanvasCleared
                  ? '0.00 km (Cleared)'
                  : `${route.distanceKm.toFixed(2)} km`}
            </span>
            <span className="font-mono text-[var(--text-secondary)]">
              +{Math.round(route.elevationGainM)}m / -{Math.round(route.elevationLossM)}m
            </span>
            <span className="font-mono text-[var(--text-secondary)]">
              Max {maxGradePct.toFixed(1)}%
            </span>
            <span className="font-mono text-[var(--text-secondary)]">
              {cursorVisible ? (
                <>
                  Cursor {(selection.chainageM / 1000).toFixed(2)} km
                  {selection.elevation !== undefined ? ` (${Math.round(selection.elevation)} m)` : ''}
                </>
              ) : isEmptyCanvas ? (
                'No route configured'
              ) : route.canonicalGeometry.isCanvasCleared ? (
                'Start point not placed'
              ) : (
                'Start dot removed'
              )}
            </span>
            {selection.passNumber > 1 && (
              <span className="rounded-md bg-red-700/15 px-1.5 py-0.5 font-semibold text-red-700 dark:text-red-300">
                Pass {selection.passNumber}
              </span>
            )}
            {comparisonRoute && comparisonLabel && (
              <span className="inline-flex items-center gap-1.5 text-sky-700 dark:text-sky-300">
                <span className="inline-block h-0.5 w-3 border-t-2 border-dashed border-current" aria-hidden="true" />
                {comparisonLabel}
              </span>
            )}
            {editable && lockCamera && (
              <span className="inline-flex items-center gap-1 rounded-md bg-amber-500/15 px-1.5 py-0.5 font-semibold text-amber-800 dark:text-amber-300">
                <Lock className="h-3 w-3" aria-hidden="true" />
                Canvas locked (hold Space to pan)
              </span>
            )}
            {colorMode === 'gradient' && (
              <span className="rounded-md bg-emerald-600/15 px-1.5 py-0.5 font-semibold text-emerald-700 dark:text-emerald-300">
                Slope: Green &lt;3% · Amber 3-10% · Red &gt;10%
              </span>
            )}
            {colorMode === 'surface' && (
              <span className="rounded-md bg-sky-600/15 px-1.5 py-0.5 font-semibold text-sky-700 dark:text-sky-300">
                Surface: Gray Paved · Amber Gravel · Green Trail · Red Tech
              </span>
            )}
          </div>
        )}
        {/* Studio-style metric scale bar (bottom-left) & basemap attribution (bottom-right) */}
        {hideHud && (
          <>
            <div
              aria-hidden="true"
              className="pointer-events-none absolute bottom-2.5 left-2.5 z-10 rounded-md border border-slate-500/30 bg-slate-950/80 px-2 py-1 text-[10.5px] font-mono font-semibold text-white shadow-sm"
            >
              <div className="text-center leading-none mb-1">{mapScaleBar.label}</div>
              <div
                className="h-1.5 border-b-2 border-l-2 border-r-2 border-white"
                style={{ width: `${mapScaleBar.widthPx}px` }}
              />
            </div>
            <div
              aria-hidden="true"
              className="pointer-events-none absolute bottom-2.5 right-2.5 z-10 rounded-md border border-slate-500/30 bg-slate-950/80 px-2 py-0.5 text-[10px] font-medium text-slate-200 shadow-sm"
            >
              {activeBasemapMeta.attribution}
              <span className="hidden sm:inline"> · Z{liveMapZoom.toFixed(1)}</span>
            </div>
          </>
        )}
        {selectedMarkerOverlay}
        {snapOverlay}
      </div>
    </div>
  );
}
