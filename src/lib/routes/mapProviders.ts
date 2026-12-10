import type * as maplibregl from 'maplibre-gl';
import type { LayerSpecification, StyleSpecification } from 'maplibre-gl';
import {
  encodeOfflineVectorTileUrl,
  readCachedOfflineStyle,
  writeCachedOfflineStyle,
} from './offlineMapCache';
import {
  buildCopernicusTileTemplate,
  buildPhilippinesArchipelagoGeoJson,
  buildPhilippinesWorldMaskGeoJson,
  isTileInPhilippines,
  PHILIPPINES_SOURCE_BOUNDS,
  PHILIPPINES_TILE_BBOX,
  RACEPULSE_MAP_ATTRIBUTION,
  RACEPULSE_TERRAIN_LABEL,
} from './philippinesMapTiles';

export type MapThemeMode = 'light' | 'dark';
export type MapProviderId = 'openfreemap' | 'local-fallback';
export type MapBasemapStyle =
  | 'dark-osm'
  | 'osm'
  | 'esri-streets'
  | 'satellite'
  | 'topo'
  | 'vector';

export interface MapBasemapOption {
  id: MapBasemapStyle;
  label: string;
  attribution: string;
  isDark: boolean;
  maxZoom: number;
}

export const MAP_BASEMAP_OPTIONS: readonly MapBasemapOption[] = [
  {
    id: 'dark-osm',
    label: 'Dark Streets',
    attribution: '© OpenStreetMap contributors',
    isDark: true,
    maxZoom: 19,
  },
  {
    id: 'osm',
    label: 'OSM Streets',
    attribution: '© OpenStreetMap contributors',
    isDark: false,
    maxZoom: 19,
  },
  {
    id: 'esri-streets',
    label: 'Esri Streets',
    attribution: 'Tiles © Esri Street Map',
    isDark: false,
    maxZoom: 18,
  },
  {
    id: 'satellite',
    label: 'Satellite',
    attribution: 'Tiles © Esri World Imagery',
    isDark: true,
    maxZoom: 18,
  },
  {
    id: 'topo',
    label: 'Topo Trail',
    attribution: '© OpenStreetMap · © OpenTopoMap (CC-BY-SA)',
    isDark: false,
    maxZoom: 17,
  },
  {
    id: 'vector',
    label: 'Vector Terrain',
    attribution: RACEPULSE_MAP_ATTRIBUTION,
    isDark: true,
    maxZoom: 19,
  },
] as const;

export function defaultBasemapForTheme(theme: MapThemeMode): MapBasemapStyle {
  return theme === 'dark' ? 'dark-osm' : 'osm';
}

export function getBasemapOption(id: MapBasemapStyle): MapBasemapOption {
  return MAP_BASEMAP_OPTIONS.find((opt) => opt.id === id) ?? MAP_BASEMAP_OPTIONS[0];
}

export function applyDarkCartographyRgba(data: Uint8ClampedArray): void {
  for (let i = 0; i < data.length; i += 4) {
    const r = 1 - data[i] / 255;
    const g = 1 - data[i + 1] / 255;
    const b = 1 - data[i + 2] / 255;
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    const hr = Math.max(0, Math.min(1, 2 * lum - r));
    const hg = Math.max(0, Math.min(1, 2 * lum - g));
    const hb = Math.max(0, Math.min(1, 2 * lum - b));
    const mix = 0.65;
    const nr = (lum * (1 - mix) + hr * mix) * 0.9 + 0.03;
    const ng = (lum * (1 - mix) + hg * mix) * 0.94 + 0.04;
    const nb = (lum * (1 - mix) + hb * mix) * 1.05 + 0.06;
    data[i] = Math.round(Math.max(0, Math.min(1, nr)) * 255);
    data[i + 1] = Math.round(Math.max(0, Math.min(1, ng)) * 255);
    data[i + 2] = Math.round(Math.max(0, Math.min(1, nb)) * 255);
  }
}

export function resolveRasterBasemapTileUrl(
  basemap: Exclude<MapBasemapStyle, 'vector'>,
  z: number,
  x: number,
  y: number,
): string {
  const sub = ['a', 'b', 'c'][Math.abs(x + y) % 3];
  switch (basemap) {
    case 'dark-osm':
    case 'osm':
      return `https://tile.openstreetmap.org/${z}/${x}/${y}.png`;
    case 'esri-streets':
      return `https://services.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/${z}/${y}/${x}`;
    case 'satellite':
      return `https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}`;
    case 'topo':
      return `https://${sub}.tile.opentopomap.org/${z}/${x}/${y}.png`;
  }
}

export function buildRasterBasemapStyle(
  basemap: Exclude<MapBasemapStyle, 'vector'>,
  theme: MapThemeMode,
): StyleSpecification {
  const option = getBasemapOption(basemap);
  const darkSurface = basemap === 'dark-osm' || basemap === 'satellite' || theme === 'dark';
  const bg = darkSurface ? '#0d1117' : '#ecf0f5';
  const maskColor = darkSurface ? '#0c2640' : '#a5cdf0';

  return {
    version: 8,
    name: `RacePulsePH ${option.label}`,
    sources: {
      'rp-basemap-raster': {
        type: 'raster',
        tiles: [`rp-basemap://${basemap}/{z}/{x}/{y}`],
        tileSize: 256,
        bounds: [...PHILIPPINES_SOURCE_BOUNDS],
        minzoom: 4,
        maxzoom: option.maxZoom,
        attribution: option.attribution,
      },
      'rp-ph-world-mask': {
        type: 'geojson',
        data: buildPhilippinesWorldMaskGeoJson(),
      },
    },
    layers: [
      {
        id: 'background',
        type: 'background',
        paint: { 'background-color': bg },
      },
      {
        id: 'rp-basemap-raster-layer',
        type: 'raster',
        source: 'rp-basemap-raster',
        paint: {
          'raster-opacity': 1,
          'raster-fade-duration': 140,
        },
      },
      {
        id: 'rp-ph-world-mask-layer',
        type: 'fill',
        source: 'rp-ph-world-mask',
        paint: {
          'fill-color': maskColor,
          'fill-opacity': 1,
        },
      },
    ],
  };
}

const TRANSPARENT_1X1_PNG_BYTES = Uint8Array.from([
  137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0,
  0, 31, 21, 196, 137, 0, 0, 0, 13, 73, 68, 65, 84, 120, 156, 99, 96, 0, 0, 0, 2, 0, 1, 226, 33,
  188, 51, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130,
]);

const RASTER_TILE_MEM_CACHE = new Map<string, ArrayBuffer>();
const RASTER_TILE_INFLIGHT = new Map<string, Promise<ArrayBuffer>>();
const MAX_RASTER_TILE_CACHE = 360;

async function transformTileBlobToDarkPng(blob: Blob): Promise<ArrayBuffer> {
  if (typeof createImageBitmap !== 'function') {
    return blob.arrayBuffer();
  }
  const bitmap = await createImageBitmap(blob);
  try {
    const w = bitmap.width || 256;
    const h = bitmap.height || 256;
    if (typeof OffscreenCanvas !== 'undefined') {
      const canvas = new OffscreenCanvas(w, h);
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return blob.arrayBuffer();
      ctx.drawImage(bitmap, 0, 0, w, h);
      const imgData = ctx.getImageData(0, 0, w, h);
      applyDarkCartographyRgba(imgData.data);
      ctx.putImageData(imgData, 0, 0);
      const outBlob = await canvas.convertToBlob({ type: 'image/png' });
      return outBlob.arrayBuffer();
    }
    if (typeof document !== 'undefined') {
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return blob.arrayBuffer();
      ctx.drawImage(bitmap, 0, 0, w, h);
      const imgData = ctx.getImageData(0, 0, w, h);
      applyDarkCartographyRgba(imgData.data);
      ctx.putImageData(imgData, 0, 0);
      const outBlob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob((res) => resolve(res), 'image/png'),
      );
      if (outBlob) return outBlob.arrayBuffer();
    }
    return blob.arrayBuffer();
  } finally {
    bitmap.close();
  }
}

let registeredBasemapLib: {
  addProtocol: (scheme: string, handler: maplibregl.AddProtocolAction) => void;
} | null = null;

export function ensureRasterBasemapProtocolRegistered(maplibreMod: {
  addProtocol: (scheme: string, handler: maplibregl.AddProtocolAction) => void;
}): void {
  if (registeredBasemapLib === maplibreMod) return;
  registeredBasemapLib = maplibreMod;

  maplibreMod.addProtocol('rp-basemap', async (params, abortController) => {
    if (abortController.signal.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
    const match = /^rp-basemap:\/\/(dark-osm|osm|esri-streets|satellite|topo)\/(\d+)\/(\d+)\/(\d+)/.exec(
      params.url,
    );
    if (!match) {
      throw new Error(`Invalid basemap tile URL: ${params.url}`);
    }
    const basemap = match[1] as Exclude<MapBasemapStyle, 'vector'>;
    const z = Number(match[2]);
    const x = Number(match[3]);
    const y = Number(match[4]);

    if (!isTileInPhilippines(z, x, y)) {
      return { data: TRANSPARENT_1X1_PNG_BYTES.slice().buffer };
    }

    const cacheKey = `${basemap}:${z}:${x}:${y}`;
    const cached = RASTER_TILE_MEM_CACHE.get(cacheKey);
    if (cached) {
      return { data: cached.slice(0) };
    }

    let pending = RASTER_TILE_INFLIGHT.get(cacheKey);
    if (!pending) {
      const upstreamUrl = resolveRasterBasemapTileUrl(basemap, z, x, y);
      pending = (async () => {
        const res = await fetch(upstreamUrl, {
          mode: 'cors',
          credentials: 'omit',
          referrerPolicy: 'strict-origin-when-cross-origin',
        });
        if (!res.ok) {
          throw new Error(`Basemap tile HTTP ${res.status}`);
        }
        const blob = await res.blob();
        const bytes =
          basemap === 'dark-osm' ? await transformTileBlobToDarkPng(blob) : await blob.arrayBuffer();
        if (RASTER_TILE_MEM_CACHE.size >= MAX_RASTER_TILE_CACHE) {
          const oldest = RASTER_TILE_MEM_CACHE.keys().next().value;
          if (oldest) RASTER_TILE_MEM_CACHE.delete(oldest);
        }
        RASTER_TILE_MEM_CACHE.set(cacheKey, bytes);
        return bytes;
      })().finally(() => {
        RASTER_TILE_INFLIGHT.delete(cacheKey);
      });
      RASTER_TILE_INFLIGHT.set(cacheKey, pending);
    }

    const bytes = await pending;
    if (abortController.signal.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
    return { data: bytes.slice(0) };
  });
}

export const COPERNICUS_ATTRIBUTION = RACEPULSE_MAP_ATTRIBUTION;

export interface MapProviderConfig {
  id: MapProviderId;
  label: string;
  attribution: string;
  styleUrl?: string;
  fallbackStyle: StyleSpecification;
  terrainDemTiles?: string[];
  terrainAttribution?: string;
  imageryTiles?: string[];
  imageryAttribution?: string;
}

export const OPENFREEMAP_HOSTS = [
  'https://tiles.openfreemap.org',
  'https://tile.openstreetmap.org',
  'https://a.tile.opentopomap.org',
  'https://services.arcgisonline.com',
  'https://server.arcgisonline.com',
  'https://tiles.maps.eox.at',
  'https://elevation-tiles-prod.s3.amazonaws.com',
] as const;

export function buildLocalFallbackStyle(
  theme: MapThemeMode,
  bounds?: {
    north: number;
    south: number;
    east: number;
    west: number;
  },
): StyleSpecification {
  const isDark = theme === 'dark';
  const bg = isDark ? '#0c2640' : '#cbe1f2';
  const landFill = isDark ? '#1c2429' : '#e7e4db';
  const landOutline = isDark ? '#3a464e' : '#b2aea2';
  const gridColor = isDark ? '#193b5c' : '#b6cee2';
  const minorGridColor = isDark ? '#13314e' : '#c3d9eb';

  // Generate lightweight geographic graticule GeoJSON bounded inside the Philippines
  const south = bounds
    ? Math.max(PHILIPPINES_TILE_BBOX.south, Math.floor(bounds.south * 20) / 20 - 0.15)
    : PHILIPPINES_TILE_BBOX.south;
  const north = bounds
    ? Math.min(PHILIPPINES_TILE_BBOX.north, Math.ceil(bounds.north * 20) / 20 + 0.15)
    : PHILIPPINES_TILE_BBOX.north;
  const west = bounds
    ? Math.max(PHILIPPINES_TILE_BBOX.west, Math.floor(bounds.west * 20) / 20 - 0.15)
    : PHILIPPINES_TILE_BBOX.west;
  const east = bounds
    ? Math.min(PHILIPPINES_TILE_BBOX.east, Math.ceil(bounds.east * 20) / 20 + 0.15)
    : PHILIPPINES_TILE_BBOX.east;

  const features: Array<{
    type: 'Feature';
    properties: { kind: 'major' | 'minor' };
    geometry: { type: 'LineString'; coordinates: [number, number][] };
  }> = [];

  const step = Math.max(0.01, Number(((north - south) / 14).toFixed(3)));
  for (let lat = south, idx = 0; lat <= north && idx < 40; lat += step, idx += 1) {
    features.push({
      type: 'Feature',
      properties: { kind: idx % 2 === 0 ? 'major' : 'minor' },
      geometry: {
        type: 'LineString',
        coordinates: [
          [west, lat],
          [east, lat],
        ],
      },
    });
  }
  const lonStep = Math.max(0.01, Number(((east - west) / 14).toFixed(3)));
  for (let lon = west, idx = 0; lon <= east && idx < 40; lon += lonStep, idx += 1) {
    features.push({
      type: 'Feature',
      properties: { kind: idx % 2 === 0 ? 'major' : 'minor' },
      geometry: {
        type: 'LineString',
        coordinates: [
          [lon, south],
          [lon, north],
        ],
      },
    });
  }

  return {
    version: 8,
    name: `RacePulsePH Philippines Reference (${theme})`,
    sources: {
      graticule: {
        type: 'geojson',
        data: {
          type: 'FeatureCollection',
          features,
        },
      },
      'rp-ph-archipelago': {
        type: 'geojson',
        data: buildPhilippinesArchipelagoGeoJson(),
      },
    },
    layers: [
      {
        id: 'background',
        type: 'background',
        paint: { 'background-color': bg },
      },
      {
        id: 'graticule-minor',
        type: 'line',
        source: 'graticule',
        filter: ['==', ['get', 'kind'], 'minor'],
        paint: { 'line-color': minorGridColor, 'line-width': 1 },
      },
      {
        id: 'graticule-major',
        type: 'line',
        source: 'graticule',
        filter: ['==', ['get', 'kind'], 'major'],
        paint: { 'line-color': gridColor, 'line-width': 1.25 },
      },
      {
        id: 'rp-ph-archipelago-fill',
        type: 'fill',
        source: 'rp-ph-archipelago',
        paint: {
          'fill-color': landFill,
          'fill-opacity': 0.92,
        },
      },
      {
        id: 'rp-ph-archipelago-outline',
        type: 'line',
        source: 'rp-ph-archipelago',
        paint: {
          'line-color': landOutline,
          'line-width': 1.35,
        },
      },
    ],
  };
}

export function getMapProviderConfig(
  theme: MapThemeMode,
  providerId: MapProviderId = 'openfreemap',
  bounds?: { north: number; south: number; east: number; west: number },
  courseScopeId = 'national',
): MapProviderConfig {
  const fallbackStyle = buildLocalFallbackStyle(theme, bounds);
  const demTiles = [buildCopernicusTileTemplate('glo30', courseScopeId)];
  const imageryTiles = [buildCopernicusTileTemplate('sentinel2', courseScopeId)];

  if (providerId === 'local-fallback') {
    return {
      id: 'local-fallback',
      label: 'Philippines Archipelago Grid',
      attribution: 'RacePulsePH Philippines Reference',
      fallbackStyle,
      terrainDemTiles: demTiles,
      terrainAttribution: RACEPULSE_TERRAIN_LABEL,
      imageryTiles,
      imageryAttribution: RACEPULSE_MAP_ATTRIBUTION,
    };
  }

  return {
    id: 'openfreemap',
    label: 'RacePulsePH Terrain',
    attribution: RACEPULSE_MAP_ATTRIBUTION,
    styleUrl:
      theme === 'dark'
        ? 'https://tiles.openfreemap.org/styles/dark'
        : 'https://tiles.openfreemap.org/styles/liberty',
    fallbackStyle,
    terrainDemTiles: demTiles,
    terrainAttribution: RACEPULSE_TERRAIN_LABEL,
    imageryTiles,
    imageryAttribution: RACEPULSE_MAP_ATTRIBUTION,
  };
}

const TRANSPARENT_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVQI12NgAAIAAAUAAeImBZsAAAAASUVORK5CYII=';

export function createPhilippinesTransformRequest(): maplibregl.RequestTransformFunction {
  return (url, resourceType) => {
    if (
      resourceType === 'Tile' &&
      !url.startsWith('rp-geo://') &&
      !url.startsWith('rp-basemap://') &&
      !url.startsWith('data:')
    ) {
      const zxy = /\/(\d+)\/(\d+)\/(\d+)(?:\.[a-zA-Z0-9]+)?(?:\?.*)?$/.exec(url);
      if (zxy) {
        const z = Number(zxy[1]);
        const x = Number(zxy[2]);
        const y = Number(zxy[3]);
        if (!isTileInPhilippines(z, x, y)) {
          return { url: TRANSPARENT_PNG_DATA_URL };
        }
      }
    }
    return { url };
  };
}

const RESOLVED_PH_STYLE_CACHE = new Map<string, StyleSpecification>();
const RESOLVED_PH_STYLE_INFLIGHT = new Map<string, Promise<StyleSpecification>>();

export async function resolveAndClipPhilippinesVectorStyle(
  styleUrl: string,
  theme: MapThemeMode,
  signal?: AbortSignal,
): Promise<StyleSpecification> {
  const cacheKey = `${theme}::${styleUrl}`;
  const cached = RESOLVED_PH_STYLE_CACHE.get(cacheKey);
  if (cached) {
    return JSON.parse(JSON.stringify(cached)) as StyleSpecification;
  }

  let pending = RESOLVED_PH_STYLE_INFLIGHT.get(cacheKey);
  if (!pending) {
    pending = (async () => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        const offlineFirst = (await readCachedOfflineStyle(theme)) as StyleSpecification | null;
        if (offlineFirst && Array.isArray(offlineFirst.layers) && offlineFirst.sources) {
          RESOLVED_PH_STYLE_CACHE.set(cacheKey, offlineFirst);
          return offlineFirst;
        }
      }

      try {
        const response = await fetch(styleUrl, { signal: signal ?? AbortSignal.timeout(8000) });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const style = (await response.json()) as StyleSpecification;
        if (!style || !Array.isArray(style.layers) || !style.sources) {
          throw new Error('Invalid map style specification');
        }

        // Resolve TileJSON sources inline so we can enforce Philippines-only source bounds cleanly
        const sourceEntries = Object.entries(style.sources as Record<string, Record<string, unknown>>);
        await Promise.all(
          sourceEntries.map(async ([_srcId, srcDef]) => {
            if (!srcDef || (srcDef.type !== 'vector' && srcDef.type !== 'raster')) return;
            if (typeof srcDef.url === 'string' && srcDef.url.startsWith('http')) {
              try {
                const tjRes = await fetch(srcDef.url, { signal: AbortSignal.timeout(6000) });
                if (tjRes.ok) {
                  const tj = (await tjRes.json()) as {
                    tiles?: string[];
                    minzoom?: number;
                    maxzoom?: number;
                  };
                  if (Array.isArray(tj.tiles) && tj.tiles.length > 0) {
                    delete srcDef.url;
                    srcDef.tiles = tj.tiles;
                    if (typeof tj.minzoom === 'number') srcDef.minzoom = tj.minzoom;
                    if (typeof tj.maxzoom === 'number') srcDef.maxzoom = tj.maxzoom;
                  }
                }
              } catch {
                // Keep original source if TileJSON lookup fails transiently
              }
            }
            if (srcDef.type === 'vector' && Array.isArray(srcDef.tiles)) {
              srcDef.tiles = srcDef.tiles.map((tpl) =>
                typeof tpl === 'string' ? encodeOfflineVectorTileUrl(tpl) : tpl,
              );
            }
            srcDef.bounds = [...PHILIPPINES_SOURCE_BOUNDS];
            srcDef.attribution = '';
          }),
        );

        enhanceBasemapStyleForOceanAndHybrid(style, theme);

        // Inject inverted world-minus-Philippines mask so zero foreign landmasses or labels appear
        (style.sources as Record<string, unknown>)['rp-ph-world-mask'] = {
          type: 'geojson',
          data: buildPhilippinesWorldMaskGeoJson(),
        };

        const maskColor = theme === 'dark' ? '#0c2640' : '#a5cdf0';
        style.layers.push({
          id: 'rp-ph-world-mask-layer',
          type: 'fill',
          source: 'rp-ph-world-mask',
          paint: {
            'fill-color': maskColor,
            'fill-opacity': 1,
          },
        } as LayerSpecification);

        RESOLVED_PH_STYLE_CACHE.set(cacheKey, style);
        await writeCachedOfflineStyle(theme, style);
        return style;
      } catch (networkErr) {
        const offlineStyle = (await readCachedOfflineStyle(theme)) as StyleSpecification | null;
        if (offlineStyle && Array.isArray(offlineStyle.layers) && offlineStyle.sources) {
          RESOLVED_PH_STYLE_CACHE.set(cacheKey, offlineStyle);
          return offlineStyle;
        }
        throw networkErr;
      }
    })().finally(() => {
      RESOLVED_PH_STYLE_INFLIGHT.delete(cacheKey);
    });
    RESOLVED_PH_STYLE_INFLIGHT.set(cacheKey, pending);
  }

  const resolved = await pending;
  return JSON.parse(JSON.stringify(resolved)) as StyleSpecification;
}

export function supportsWebGL(): boolean {
  if (typeof document === 'undefined') return false;
  try {
    const canvas = document.createElement('canvas');
    return Boolean(
      window.WebGLRenderingContext &&
        (canvas.getContext('webgl2') ||
          canvas.getContext('webgl') ||
          canvas.getContext('experimental-webgl')),
    );
  } catch {
    return false;
  }
}

const HYBRID_OVERLAY_SOURCE_LAYERS = new Set([
  'aeroway',
  'transportation',
  'boundary',
  'water_name',
  'transportation_name',
  'poi',
  'place',
  'aerodrome_label',
]);

const MAJOR_ROAD_IDS = new Set([
  'highway_motorway_inner',
  'highway_major_inner',
  'road_motorway',
  'road_trunk_primary',
  'road_secondary_tertiary',
  'bridge_motorway',
  'bridge_trunk_primary',
  'bridge_secondary_tertiary',
  'tunnel_motorway',
  'tunnel_trunk_primary',
  'tunnel_secondary_tertiary',
]);

const MINOR_ROAD_IDS = new Set([
  'highway_minor',
  'road_minor',
  'road_link',
  'road_service_track',
  'bridge_street',
  'bridge_link',
  'bridge_service_track',
  'bridge_motorway_link',
  'road_motorway_link',
  'tunnel_minor',
  'tunnel_link',
  'tunnel_service_track',
  'tunnel_motorway_link',
]);

const PATH_ROAD_IDS = new Set([
  'highway_path',
  'road_path_pedestrian',
  'bridge_path_pedestrian',
  'tunnel_path_pedestrian',
]);

const HYBRID_LABEL_RE = /^(highway[_-]name|place_|label_|water_name)/;
const NUMERIC_COMPARISON_OPS = new Set(['<', '<=', '>', '>=']);
const US_ONLY_SHIELD_IDS = new Set(['highway-shield-us-interstate', 'road_shield_us']);

function extractGetPropertyName(node: unknown): string | null {
  if (Array.isArray(node) && node.length === 2 && node[0] === 'get' && typeof node[1] === 'string') {
    return node[1];
  }
  return null;
}

function isTypeofNumberGuard(node: unknown, prop: string): boolean {
  if (!Array.isArray(node) || node.length !== 3 || node[0] !== '==' || node[2] !== 'number') {
    return false;
  }
  const typeExpr = node[1];
  return (
    Array.isArray(typeExpr) &&
    typeExpr.length === 2 &&
    typeExpr[0] === 'typeof' &&
    extractGetPropertyName(typeExpr[1]) === prop
  );
}

function makeTypeofNumberGuard(prop: string): unknown[] {
  return ['==', ['typeof', ['get', prop]], 'number'];
}

export function guardNumericComparisonFilter(filter: unknown): unknown {
  if (!Array.isArray(filter) || filter.length === 0) return filter;
  const op = filter[0];

  if (typeof op === 'string' && NUMERIC_COMPARISON_OPS.has(op) && filter.length === 3) {
    const leftProp = extractGetPropertyName(filter[1]);
    const rightProp = extractGetPropertyName(filter[2]);
    if (leftProp && typeof filter[2] === 'number') {
      return ['all', makeTypeofNumberGuard(leftProp), filter];
    }
    if (rightProp && typeof filter[1] === 'number') {
      return ['all', makeTypeofNumberGuard(rightProp), filter];
    }
    return filter;
  }

  if (op === 'all') {
    const existingGuards = new Set<string>();
    for (let i = 1; i < filter.length; i += 1) {
      const child = filter[i];
      if (
        Array.isArray(child) &&
        child.length === 3 &&
        child[0] === '==' &&
        child[2] === 'number' &&
        Array.isArray(child[1]) &&
        child[1][0] === 'typeof'
      ) {
        const guardedProp = extractGetPropertyName(child[1][1]);
        if (guardedProp) existingGuards.add(guardedProp);
      }
    }

    const nextItems: unknown[] = ['all'];
    for (let i = 1; i < filter.length; i += 1) {
      const child = filter[i];
      if (
        Array.isArray(child) &&
        child.length === 3 &&
        typeof child[0] === 'string' &&
        NUMERIC_COMPARISON_OPS.has(child[0])
      ) {
        const leftProp = extractGetPropertyName(child[1]);
        const rightProp = extractGetPropertyName(child[2]);
        const targetProp =
          leftProp && typeof child[2] === 'number'
            ? leftProp
            : rightProp && typeof child[1] === 'number'
              ? rightProp
              : null;
        if (targetProp) {
          if (!existingGuards.has(targetProp) && !isTypeofNumberGuard(nextItems[nextItems.length - 1], targetProp)) {
            nextItems.push(makeTypeofNumberGuard(targetProp));
            existingGuards.add(targetProp);
          }
          nextItems.push(child);
          continue;
        }
      }
      nextItems.push(guardNumericComparisonFilter(child));
    }
    return nextItems;
  }

  return [op, ...filter.slice(1).map((item) => guardNumericComparisonFilter(item))];
}

function expressionReferencesImage(expr: unknown, imageId: string): boolean {
  if (expr === imageId) return true;
  if (!Array.isArray(expr)) return false;
  return expr.some((item) => expressionReferencesImage(item, imageId));
}

export function enhanceBasemapStyleForOceanAndHybrid(
  style: StyleSpecification,
  theme: MapThemeMode,
): StyleSpecification {
  if (!style || !Array.isArray(style.layers)) return style;
  const isDark = theme === 'dark';

  for (const layer of style.layers as LayerSpecification[]) {
    if ('filter' in layer && Array.isArray(layer.filter)) {
      (layer as { filter?: unknown }).filter = guardNumericComparisonFilter(layer.filter);
    }

    if (layer.type === 'fill-extrusion') {
      const extrusionLayout = ((layer as { layout?: Record<string, unknown> }).layout ??= {});
      extrusionLayout.visibility = 'none';
      const typedLayer = layer as { minzoom?: number };
      typedLayer.minzoom = Math.max(typeof typedLayer.minzoom === 'number' ? typedLayer.minzoom : 0, 15.5);
      continue;
    }

    const layout = (layer as { layout?: Record<string, unknown> }).layout;
    if (US_ONLY_SHIELD_IDS.has(layer.id)) {
      const shieldLayout = ((layer as { layout?: Record<string, unknown> }).layout ??= {});
      shieldLayout.visibility = 'none';
    }
    if (layout && expressionReferencesImage(layout['icon-image'], 'circle-11')) {
      delete layout['icon-image'];
    }
    const textFont = layout?.['text-font'];
    if (Array.isArray(textFont) && textFont.length > 1 && textFont.every((f) => typeof f === 'string')) {
      layout!['text-font'] = [textFont[0]];
    }

    const paint = ((layer as { paint?: Record<string, unknown> }).paint ??= {});
    if (paint['fill-pattern'] === 'wood-pattern') {
      delete paint['fill-pattern'];
      if (isDark && !paint['fill-color']) {
        paint['fill-color'] = '#1b2a22';
      }
    }
    if (layer.id === 'background' && layer.type === 'background') {
      if (isDark) paint['background-color'] = '#161b22';
      continue;
    }

    if (layer.id === 'water' && layer.type === 'fill') {
      paint['fill-color'] = isDark ? '#0c2640' : '#a5cdf0';
      continue;
    }

    if (layer.type === 'line' && (layer.id === 'waterway' || layer.id.startsWith('waterway_'))) {
      paint['line-color'] = isDark ? '#164670' : '#7ab6e8';
      continue;
    }

    if (isDark && layer.type === 'line') {
      if (MAJOR_ROAD_IDS.has(layer.id)) {
        paint['line-color'] = '#334155';
      } else if (MINOR_ROAD_IDS.has(layer.id)) {
        paint['line-color'] = '#293241';
      } else if (PATH_ROAD_IDS.has(layer.id)) {
        paint['line-color'] = '#475569';
      }
    }

    if (isDark && layer.type === 'symbol' && HYBRID_LABEL_RE.test(layer.id)) {
      if (layer.id.startsWith('water_name')) {
        paint['text-color'] = '#7dd3fc';
        paint['text-halo-color'] = 'rgba(12, 38, 64, 0.85)';
        paint['text-halo-width'] = 1.2;
      } else {
        paint['text-color'] = '#cbd5e1';
        paint['text-halo-color'] = 'rgba(15, 23, 42, 0.88)';
        paint['text-halo-width'] = 1.4;
      }
    }
  }

  return style;
}

export function applyMap2D3DBuildingVisibility(
  map: maplibregl.Map,
  enable3D: boolean,
): void {
  const layers = map.getStyle()?.layers;
  if (!Array.isArray(layers)) return;
  const visibility = enable3D ? 'visible' : 'none';
  for (const layer of layers) {
    if (layer.type !== 'fill-extrusion') continue;
    try {
      map.setLayoutProperty(layer.id, 'visibility', visibility);
    } catch {
      // Ignore while style is swapping.
    }
  }
}

export function findFirstVectorOverlayLayerId(
  map: maplibregl.Map,
  fallbackLayerId?: string,
): string | undefined {
  const layers = map.getStyle()?.layers;
  if (Array.isArray(layers)) {
    for (const layer of layers) {
      const sourceLayer = (layer as { 'source-layer'?: string })['source-layer'];
      if (sourceLayer && HYBRID_OVERLAY_SOURCE_LAYERS.has(sourceLayer)) {
        return layer.id;
      }
      if (layer.id === 'rp-ph-archipelago-outline') {
        return layer.id;
      }
    }
  }
  if (fallbackLayerId && map.getLayer(fallbackLayerId)) {
    return fallbackLayerId;
  }
  return undefined;
}

type PaintPropName = Parameters<maplibregl.Map['setPaintProperty']>[1];
type PaintPropValue = Parameters<maplibregl.Map['setPaintProperty']>[2];

interface SavedHybridLayerState {
  visibility?: 'visible' | 'none';
  paint: Record<string, PaintPropValue>;
}

const hybridStyleCache = new WeakMap<
  maplibregl.Map,
  { styleNonce: number; modified: boolean; originals: Map<string, SavedHybridLayerState> }
>();

export function applySatelliteHybridRoadStyling(
  map: maplibregl.Map,
  imageryActive: boolean,
  theme: MapThemeMode,
  styleNonce = 0,
): void {
  const style = map.getStyle();
  if (!style || !Array.isArray(style.layers)) return;

  let cache = hybridStyleCache.get(map);
  if (!cache || cache.styleNonce !== styleNonce) {
    cache = { styleNonce, modified: false, originals: new Map() };
    hybridStyleCache.set(map, cache);
  }

  if (map.getLayer('rp-ph-world-mask-layer')) {
    try {
      map.setPaintProperty(
        'rp-ph-world-mask-layer',
        'fill-color',
        imageryActive ? '#0a2239' : theme === 'dark' ? '#0c2640' : '#a5cdf0',
      );
    } catch {
      // Ignore transient style swap
    }
  }

  if (!imageryActive) {
    if (!cache.modified) return;
    for (const [layerId, saved] of cache.originals.entries()) {
      if (!map.getLayer(layerId)) continue;
      try {
        if (saved.visibility !== undefined) {
          map.setLayoutProperty(layerId, 'visibility', saved.visibility);
        }
        for (const [prop, val] of Object.entries(saved.paint)) {
          map.setPaintProperty(layerId, prop as PaintPropName, val);
        }
      } catch {
        // Ignore layers removed during rapid style swap
      }
    }
    cache.modified = false;
    return;
  }

  const recordAndSetPaint = (layerId: string, prop: PaintPropName, value: PaintPropValue) => {
    let saved = cache!.originals.get(layerId);
    if (!saved) {
      saved = { paint: {} };
      cache!.originals.set(layerId, saved);
    }
    if (!(prop in saved.paint)) {
      saved.paint[prop] = map.getPaintProperty(layerId, prop) as PaintPropValue;
    }
    map.setPaintProperty(layerId, prop, value);
  };

  const recordAndSetVisibility = (layerId: string, vis: 'visible' | 'none') => {
    let saved = cache!.originals.get(layerId);
    if (!saved) {
      saved = { paint: {} };
      cache!.originals.set(layerId, saved);
    }
    if (saved.visibility === undefined) {
      const curr = map.getLayoutProperty(layerId, 'visibility');
      saved.visibility = curr === 'none' ? 'none' : 'visible';
    }
    map.setLayoutProperty(layerId, 'visibility', vis);
  };

  for (const layer of style.layers) {
    const id = layer.id;
    try {
      if (id === 'building' || id === 'building-3d') {
        recordAndSetVisibility(id, 'none');
        continue;
      }

      if (id === 'rp-ph-archipelago-fill' && layer.type === 'fill') {
        recordAndSetPaint(id, 'fill-opacity', 0.05);
        continue;
      }

      if (layer.type === 'line') {
        if (id.includes('casing') && (id.includes('road') || id.includes('highway') || id.includes('bridge') || id.includes('tunnel'))) {
          recordAndSetPaint(id, 'line-color', 'rgba(9, 9, 11, 0.82)');
          continue;
        }
        if (MAJOR_ROAD_IDS.has(id)) {
          recordAndSetPaint(id, 'line-color', 'rgba(254, 240, 138, 0.88)');
          continue;
        }
        if (MINOR_ROAD_IDS.has(id)) {
          recordAndSetPaint(id, 'line-color', 'rgba(255, 255, 255, 0.78)');
          continue;
        }
        if (PATH_ROAD_IDS.has(id)) {
          recordAndSetPaint(id, 'line-color', 'rgba(253, 186, 116, 0.92)');
          continue;
        }
        if (id === 'waterway' || id.startsWith('waterway_')) {
          recordAndSetPaint(id, 'line-color', 'rgba(56, 189, 248, 0.65)');
          continue;
        }
      }

      if (layer.type === 'symbol' && HYBRID_LABEL_RE.test(id)) {
        recordAndSetPaint(id, 'text-color', '#f8fafc');
        recordAndSetPaint(id, 'text-halo-color', 'rgba(9, 9, 11, 0.92)');
        recordAndSetPaint(id, 'text-halo-width', 1.8);
      }
    } catch {
      // Ignore individual layer mismatches safely
    }
  }

  cache.modified = true;
}
