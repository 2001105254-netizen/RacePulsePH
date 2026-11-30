import type { AddProtocolAction } from 'maplibre-gl';

export const OFFLINE_MAP_CACHE_NAME = 'racepulse-offline-maps-v1';
export const OFFLINE_MAP_PACKS_STORAGE_KEY = 'racepulse_offline_map_packs_v1';
const OFFLINE_VECTOR_PROTOCOL = 'rp-vec://';
const OFFLINE_STYLE_KEY_PREFIX = 'https://racepulse-offline.local/style/';
const TERRARIUM_TILE_PREFIX = 'https://elevation-tiles-prod.s3.amazonaws.com/terrarium';

const PH_TILE_BBOX = {
  west: 115.6,
  south: 4.1,
  east: 127.8,
  north: 21.6,
} as const;

export interface OfflineMapBounds {
  north: number;
  south: number;
  east: number;
  west: number;
}

export interface OfflineMapAreaSpec {
  center?: { lat: number; lon: number };
  bounds?: OfflineMapBounds;
  radiusKm?: number;
}

export interface OfflineTileCoord {
  z: number;
  x: number;
  y: number;
}

export interface OfflineTilePlan {
  vectorTiles: OfflineTileCoord[];
  demTiles: OfflineTileCoord[];
  bounds: OfflineMapBounds;
}

export interface OfflineMapPackSummary {
  id: string;
  label: string;
  bounds: OfflineMapBounds;
  vectorTileCount: number;
  demTileCount: number;
  cachedBytes: number;
  include3DTerrain: boolean;
  updatedAtMs: number;
}

export interface OfflineDownloadProgress {
  completed: number;
  total: number;
  cachedTiles: number;
  failedTiles: number;
  cachedBytes: number;
}

export interface PredownloadOfflineMapOptions {
  area: OfflineMapAreaSpec;
  scopeId: string;
  label: string;
  include3DTerrain?: boolean;
  vectorZooms?: number[];
  demZooms?: number[];
  maxVectorTiles?: number;
  maxDemTiles?: number;
  vectorTileTemplates?: string[];
  signal?: AbortSignal;
  onProgress?: (progress: OfflineDownloadProgress) => void;
}

function clampLat(lat: number): number {
  return Math.max(-85.05112878, Math.min(85.05112878, lat));
}

/** Converts WGS84 coordinates into Slippy Map Web Mercator tile indices. */
export function latLonToTileXY(lat: number, lon: number, zoom: number): { x: number; y: number } {
  const z = Math.max(0, Math.min(22, Math.floor(zoom)));
  const maxIndex = 2 ** z;
  const clampedLon = Math.max(-180, Math.min(179.999999, lon));
  const clampedLat = clampLat(lat);
  const x = Math.max(0, Math.min(maxIndex - 1, Math.floor(((clampedLon + 180) / 360) * maxIndex)));
  const latRad = (clampedLat * Math.PI) / 180;
  const mercY = (1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2;
  const y = Math.max(0, Math.min(maxIndex - 1, Math.floor(mercY * maxIndex)));
  return { x, y };
}

function tileBounds(z: number, x: number, y: number): OfflineMapBounds {
  const n = 2 ** z;
  const west = (x / n) * 360 - 180;
  const east = ((x + 1) / n) * 360 - 180;
  const north = (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) * 180) / Math.PI;
  const south = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + 1)) / n))) * 180) / Math.PI;
  return { west, south, east, north };
}

export function isOfflineTileInPhilippines(z: number, x: number, y: number): boolean {
  const maxIndex = 2 ** z;
  if (!Number.isInteger(z) || z < 0 || x < 0 || y < 0 || x >= maxIndex || y >= maxIndex) {
    return false;
  }
  const tb = tileBounds(z, x, y);
  return !(
    tb.east < PH_TILE_BBOX.west ||
    tb.west > PH_TILE_BBOX.east ||
    tb.north < PH_TILE_BBOX.south ||
    tb.south > PH_TILE_BBOX.north
  );
}

function normalizeAreaBounds(area: OfflineMapAreaSpec): OfflineMapBounds {
  if (area.bounds) {
    const padLat = 0.008;
    const padLon = 0.008;
    const rawSouth = Math.min(area.bounds.south, area.bounds.north) - padLat;
    const rawNorth = Math.max(area.bounds.south, area.bounds.north) + padLat;
    const rawWest = Math.min(area.bounds.west, area.bounds.east) - padLon;
    const rawEast = Math.max(area.bounds.west, area.bounds.east) + padLon;
    return {
      south: Math.max(PH_TILE_BBOX.south, rawSouth),
      north: Math.min(PH_TILE_BBOX.north, rawNorth),
      west: Math.max(PH_TILE_BBOX.west, rawWest),
      east: Math.min(PH_TILE_BBOX.east, rawEast),
    };
  }
  const center = area.center ?? { lat: 14.5995, lon: 120.9842 };
  const radiusKm = Math.max(0.5, Math.min(25, area.radiusKm ?? 2.5));
  const latDelta = radiusKm / 111.32;
  const cosLat = Math.max(0.2, Math.cos((clampLat(center.lat) * Math.PI) / 180));
  const lonDelta = radiusKm / (111.32 * cosLat);
  return {
    south: Math.max(PH_TILE_BBOX.south, center.lat - latDelta),
    north: Math.min(PH_TILE_BBOX.north, center.lat + latDelta),
    west: Math.max(PH_TILE_BBOX.west, center.lon - lonDelta),
    east: Math.min(PH_TILE_BBOX.east, center.lon + lonDelta),
  };
}

function enumerateTilesForZooms(
  bounds: OfflineMapBounds,
  zooms: readonly number[],
  maxTiles: number,
): OfflineTileCoord[] {
  if (bounds.south > bounds.north || bounds.west > bounds.east) {
    return [];
  }
  const result: OfflineTileCoord[] = [];
  const sortedZooms = [...zooms].filter((z) => Number.isInteger(z) && z >= 0 && z <= 18).sort((a, b) => a - b);

  for (const z of sortedZooms) {
    const nw = latLonToTileXY(bounds.north, bounds.west, z);
    const se = latLonToTileXY(bounds.south, bounds.east, z);
    const minX = Math.min(nw.x, se.x);
    const maxX = Math.max(nw.x, se.x);
    const minY = Math.min(nw.y, se.y);
    const maxY = Math.max(nw.y, se.y);

    for (let x = minX; x <= maxX; x += 1) {
      for (let y = minY; y <= maxY; y += 1) {
        if (!isOfflineTileInPhilippines(z, x, y)) continue;
        result.push({ z, x, y });
        if (result.length >= maxTiles) {
          return result;
        }
      }
    }
  }
  return result;
}

/**
 * Computes a bounded Philippines-clipped offline tile manifest for vector basemap and 3D DEM relief.
 */
export function computeOfflineTilePlan(
  area: OfflineMapAreaSpec,
  options?: {
    vectorZooms?: number[];
    demZooms?: number[];
    maxVectorTiles?: number;
    maxDemTiles?: number;
  },
): OfflineTilePlan {
  const bounds = normalizeAreaBounds(area);
  const vectorZooms = options?.vectorZooms ?? [11, 12, 13, 14];
  const demZooms = options?.demZooms ?? [10, 11, 12];
  const maxVectorTiles = Math.max(1, options?.maxVectorTiles ?? 140);
  const maxDemTiles = Math.max(0, options?.maxDemTiles ?? 60);

  return {
    vectorTiles: enumerateTilesForZooms(bounds, vectorZooms, maxVectorTiles),
    demTiles: maxDemTiles > 0 ? enumerateTilesForZooms(bounds, demZooms, maxDemTiles) : [],
    bounds,
  };
}

export function encodeOfflineVectorTileUrl(httpsUrl: string): string {
  if (!httpsUrl) return httpsUrl;
  if (httpsUrl.startsWith(OFFLINE_VECTOR_PROTOCOL)) return httpsUrl;
  return `${OFFLINE_VECTOR_PROTOCOL}${httpsUrl}`;
}

export function decodeOfflineVectorTileUrl(rpVecUrl: string): string | null {
  if (!rpVecUrl || !rpVecUrl.startsWith(OFFLINE_VECTOR_PROTOCOL)) return null;
  const decoded = rpVecUrl.slice(OFFLINE_VECTOR_PROTOCOL.length);
  return /^https?:\/\//i.test(decoded) ? decoded : null;
}

function getPersistentCacheStorage(): CacheStorage | null {
  try {
    if (typeof caches !== 'undefined' && typeof caches.open === 'function') {
      return caches;
    }
  } catch {
    // Ignore storage access errors in restricted contexts.
  }
  return null;
}

export async function readCachedOfflineResponse(url: string): Promise<Response | null> {
  const storage = getPersistentCacheStorage();
  if (!storage) return null;
  try {
    const cache = await storage.open(OFFLINE_MAP_CACHE_NAME);
    const match = await cache.match(url);
    return match ?? null;
  } catch {
    return null;
  }
}

export async function writeCachedOfflineResponse(url: string, response: Response): Promise<void> {
  if (!response.ok) return;
  const storage = getPersistentCacheStorage();
  if (!storage) return;
  try {
    const cache = await storage.open(OFFLINE_MAP_CACHE_NAME);
    await cache.put(url, response);
  } catch {
    // Ignore quota or transient Cache Storage write errors cleanly.
  }
}

function buildDemOrSatCacheKeyUrl(layer: 'sentinel2' | 'glo30', z: number, x: number, y: number): string {
  if (layer === 'glo30') {
    return `${TERRARIUM_TILE_PREFIX}/${z}/${x}/${y}.png`;
  }
  return `https://racepulse-offline.local/sentinel2/${z}/${x}/${y}.png`;
}

export async function readCachedOfflineTileBlob(
  layer: 'sentinel2' | 'glo30',
  z: number,
  x: number,
  y: number,
): Promise<Blob | null> {
  const keyUrl = buildDemOrSatCacheKeyUrl(layer, z, x, y);
  const res = await readCachedOfflineResponse(keyUrl);
  if (!res) return null;
  try {
    const blob = await res.blob();
    return blob.size > 0 ? blob : null;
  } catch {
    return null;
  }
}

export async function writeCachedOfflineTileBlob(
  layer: 'sentinel2' | 'glo30',
  z: number,
  x: number,
  y: number,
  blob: Blob,
): Promise<void> {
  if (!blob || blob.size === 0) return;
  const keyUrl = buildDemOrSatCacheKeyUrl(layer, z, x, y);
  const response = new Response(blob, {
    status: 200,
    headers: { 'Content-Type': blob.type || 'image/png' },
  });
  await writeCachedOfflineResponse(keyUrl, response);
}

export function buildOfflineStyleCacheUrl(theme: 'light' | 'dark'): string {
  return `${OFFLINE_STYLE_KEY_PREFIX}${theme}`;
}

export async function readCachedOfflineStyle(theme: 'light' | 'dark'): Promise<unknown | null> {
  const res = await readCachedOfflineResponse(buildOfflineStyleCacheUrl(theme));
  if (!res) return null;
  try {
    return await res.json();
  } catch {
    return null;
  }
}

export async function writeCachedOfflineStyle(theme: 'light' | 'dark', style: unknown): Promise<void> {
  const res = new Response(JSON.stringify(style), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
  await writeCachedOfflineResponse(buildOfflineStyleCacheUrl(theme), res);
}

export async function clearOfflineMapCache(): Promise<void> {
  const storage = getPersistentCacheStorage();
  if (storage) {
    try {
      await storage.delete(OFFLINE_MAP_CACHE_NAME);
    } catch {
      // Ignore storage errors cleanly.
    }
  }
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(OFFLINE_MAP_PACKS_STORAGE_KEY);
    }
  } catch {
    // Ignore localStorage restrictions cleanly.
  }
}

export function listOfflineMapPacks(): OfflineMapPackSummary[] {
  try {
    if (typeof localStorage === 'undefined') return [];
    const raw = localStorage.getItem(OFFLINE_MAP_PACKS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is OfflineMapPackSummary =>
        Boolean(
          item &&
            typeof item === 'object' &&
            typeof (item as OfflineMapPackSummary).id === 'string' &&
            typeof (item as OfflineMapPackSummary).label === 'string' &&
            (item as OfflineMapPackSummary).bounds &&
            typeof (item as OfflineMapPackSummary).updatedAtMs === 'number',
        ),
    );
  } catch {
    return [];
  }
}

function saveOfflineMapPackSummary(summary: OfflineMapPackSummary): void {
  try {
    if (typeof localStorage === 'undefined') return;
    const existing = listOfflineMapPacks().filter((pack) => pack.id !== summary.id);
    const updated = [summary, ...existing].slice(0, 12);
    localStorage.setItem(OFFLINE_MAP_PACKS_STORAGE_KEY, JSON.stringify(updated));
  } catch {
    // Ignore storage quota errors cleanly.
  }
}

function boundsContainsPoint(bounds: OfflineMapBounds, lat: number, lon: number): boolean {
  return lat >= bounds.south && lat <= bounds.north && lon >= bounds.west && lon <= bounds.east;
}

function boundsOverlap(a: OfflineMapBounds, b: OfflineMapBounds): boolean {
  return !(a.east < b.west || a.west > b.east || a.north < b.south || a.south > b.north);
}

/** Finds an existing downloaded offline pack matching a scope id or covering an area. */
export function findMatchingOfflinePack(
  area: OfflineMapAreaSpec,
  scopeId?: string,
): OfflineMapPackSummary | null {
  const packs = listOfflineMapPacks();
  if (packs.length === 0) return null;
  if (scopeId) {
    const byId = packs.find((pack) => pack.id === scopeId);
    if (byId) return byId;
  }
  if (area.bounds) {
    return packs.find((pack) => boundsOverlap(pack.bounds, area.bounds!)) ?? null;
  }
  if (area.center) {
    return packs.find((pack) => boundsContainsPoint(pack.bounds, area.center!.lat, area.center!.lon)) ?? null;
  }
  return null;
}

let registeredVectorProtocolLib: {
  addProtocol: (scheme: string, handler: AddProtocolAction) => void;
} | null = null;

/**
 * Registers the `rp-vec://` MapLibre protocol so OpenFreeMap vector tiles persist in
 * Cache Storage across reloads and continue rendering seamlessly when offline.
 */
export function ensureOfflineVectorProtocolRegistered(maplibreMod: {
  addProtocol: (scheme: string, handler: AddProtocolAction) => void;
}): void {
  if (registeredVectorProtocolLib === maplibreMod) return;
  registeredVectorProtocolLib = maplibreMod;

  const handler: AddProtocolAction = async (params, abortController) => {
    if (abortController.signal.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }

    const remoteUrl = decodeOfflineVectorTileUrl(params.url);
    if (!remoteUrl) {
      throw new Error(`Invalid offline vector tile URL: ${params.url}`);
    }

    const zxy = /\/(\d+)\/(\d+)\/(\d+)(?:\.[a-zA-Z0-9]+)?(?:\?.*)?$/.exec(remoteUrl);
    if (zxy) {
      const z = Number(zxy[1]);
      const x = Number(zxy[2]);
      const y = Number(zxy[3]);
      if (!isOfflineTileInPhilippines(z, x, y)) {
        return { data: new ArrayBuffer(0) };
      }
    }

    const cached = await readCachedOfflineResponse(remoteUrl);
    if (cached) {
      const data = await cached.arrayBuffer();
      return { data };
    }

    const response = await fetch(remoteUrl, { signal: abortController.signal });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status} loading vector tile`);
    }

    await writeCachedOfflineResponse(remoteUrl, response.clone());
    const data = await response.arrayBuffer();
    return { data };
  };

  maplibreMod.addProtocol('rp-vec', handler);
}

async function resolveStyleTemplates(): Promise<string[]> {
  try {
    const { resolveAndClipPhilippinesVectorStyle } = await import('./mapProviders');
    const templates = new Set<string>();
    for (const theme of ['dark', 'light'] as const) {
      const styleUrl =
        theme === 'dark'
          ? 'https://tiles.openfreemap.org/styles/dark'
          : 'https://tiles.openfreemap.org/styles/liberty';
      try {
        const style = await resolveAndClipPhilippinesVectorStyle(styleUrl, theme);
        const sources = (style.sources ?? {}) as Record<string, { type?: string; tiles?: unknown }>;
        for (const srcDef of Object.values(sources)) {
          if (srcDef?.type === 'vector' && Array.isArray(srcDef.tiles)) {
            for (const rawTpl of srcDef.tiles) {
              if (typeof rawTpl !== 'string') continue;
              const httpsUrl = decodeOfflineVectorTileUrl(rawTpl) ?? (rawTpl.startsWith('http') ? rawTpl : null);
              if (httpsUrl) templates.add(httpsUrl);
            }
          }
        }
      } catch {
        // Continue resolving alternate theme template.
      }
    }
    return [...templates];
  } catch {
    return [];
  }
}

/**
 * Pre-downloads clipped vector basemap tiles, styles, and 3D Terrarium DEM elevation tiles
 * into persistent Cache Storage so the runner has a full 3D map even without mobile signal.
 */
export async function predownloadOfflineMapArea(
  options: PredownloadOfflineMapOptions,
): Promise<OfflineMapPackSummary> {
  const include3DTerrain = options.include3DTerrain !== false;
  const plan = computeOfflineTilePlan(options.area, {
    vectorZooms: options.vectorZooms,
    demZooms: options.demZooms,
    maxVectorTiles: options.maxVectorTiles,
    maxDemTiles: include3DTerrain ? options.maxDemTiles : 0,
  });

  const resolvedTemplates =
    options.vectorTileTemplates && options.vectorTileTemplates.length > 0
      ? options.vectorTileTemplates
          .map((t) => decodeOfflineVectorTileUrl(t) ?? t)
          .filter((t) => /^https?:\/\//i.test(t))
      : await resolveStyleTemplates();

  const tasks: Array<{ url: string; isDem: boolean }> = [];
  if (resolvedTemplates.length > 0) {
    const primaryTemplate = resolvedTemplates[0];
    for (const tile of plan.vectorTiles) {
      const url = primaryTemplate
        .replace('{z}', String(tile.z))
        .replace('{x}', String(tile.x))
        .replace('{y}', String(tile.y));
      tasks.push({ url, isDem: false });
    }
  }
  if (include3DTerrain) {
    for (const tile of plan.demTiles) {
      tasks.push({
        url: `${TERRARIUM_TILE_PREFIX}/${tile.z}/${tile.x}/${tile.y}.png`,
        isDem: true,
      });
    }
  }

  let completed = 0;
  let cachedTiles = 0;
  let failedTiles = 0;
  let cachedBytes = 0;
  let nextIndex = 0;
  let vectorCount = 0;
  let demCount = 0;
  const total = tasks.length;

  const reportProgress = () => {
    options.onProgress?.({
      completed,
      total,
      cachedTiles,
      failedTiles,
      cachedBytes,
    });
  };
  reportProgress();

  const workerCount = Math.min(4, Math.max(1, total));
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (!options.signal?.aborted) {
        const idx = nextIndex;
        nextIndex += 1;
        if (idx >= tasks.length) break;

        const task = tasks[idx];
        try {
          const existing = await readCachedOfflineResponse(task.url);
          if (existing) {
            const buf = await existing.arrayBuffer();
            cachedBytes += buf.byteLength;
            cachedTiles += 1;
            if (task.isDem) demCount += 1;
            else vectorCount += 1;
          } else {
            const response = await fetch(task.url, { signal: options.signal });
            if (response.ok) {
              const buf = await response.clone().arrayBuffer();
              await writeCachedOfflineResponse(task.url, response);
              cachedBytes += buf.byteLength;
              cachedTiles += 1;
              if (task.isDem) demCount += 1;
              else vectorCount += 1;
            } else {
              failedTiles += 1;
            }
          }
        } catch (err) {
          if (options.signal?.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
            return;
          }
          failedTiles += 1;
        } finally {
          completed += 1;
          reportProgress();
        }
      }
    }),
  );

  if (options.signal?.aborted) {
    throw new DOMException('Offline map download cancelled.', 'AbortError');
  }

  const summary: OfflineMapPackSummary = {
    id: options.scopeId,
    label: options.label,
    bounds: plan.bounds,
    vectorTileCount: vectorCount,
    demTileCount: demCount,
    cachedBytes,
    include3DTerrain,
    updatedAtMs: Date.now(),
  };
  saveOfflineMapPackSummary(summary);
  return summary;
}
