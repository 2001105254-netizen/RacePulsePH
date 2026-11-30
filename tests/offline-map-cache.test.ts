import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clearOfflineMapCache,
  computeOfflineTilePlan,
  decodeOfflineVectorTileUrl,
  encodeOfflineVectorTileUrl,
  findMatchingOfflinePack,
  isOfflineTileInPhilippines,
  latLonToTileXY,
  listOfflineMapPacks,
  OFFLINE_MAP_CACHE_NAME,
  predownloadOfflineMapArea,
  readCachedOfflineResponse,
  readCachedOfflineTileBlob,
  writeCachedOfflineResponse,
  writeCachedOfflineTileBlob,
} from '../src/lib/routes/offlineMapCache';

function createMemoryCacheStorage() {
  const stores = new Map<string, Map<string, Response>>();
  const ensureStore = (name: string) => {
    let store = stores.get(name);
    if (!store) {
      store = new Map<string, Response>();
      stores.set(name, store);
    }
    return store;
  };
  return {
    stores,
    open: async (name: string) => {
      const store = ensureStore(name);
      return {
        match: async (req: RequestInfo | URL) => {
          const key = typeof req === 'string' ? req : req instanceof URL ? req.href : req.url;
          const hit = store.get(key);
          return hit ? hit.clone() : undefined;
        },
        put: async (req: RequestInfo | URL, res: Response) => {
          const key = typeof req === 'string' ? req : req instanceof URL ? req.href : req.url;
          store.set(key, res.clone());
        },
      };
    },
    delete: async (name: string) => stores.delete(name),
  };
}

function createMemoryStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    clear() {
      data.clear();
    },
    getItem(key: string) {
      return data.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(data.keys())[index] ?? null;
    },
    removeItem(key: string) {
      data.delete(key);
    },
    setItem(key: string, value: string) {
      data.set(key, value);
    },
  };
}

test('latLonToTileXY and isOfflineTileInPhilippines compute accurate Philippines-clipped coordinates', () => {
  // Manila Rizal Park at zoom 12
  const mnl = latLonToTileXY(14.5831, 120.9794, 12);
  assert.equal(mnl.x, 3424);
  assert.equal(mnl.y, 1880);
  assert.equal(isOfflineTileInPhilippines(12, mnl.x, mnl.y), true);

  // Far outside Philippines (London at zoom 12)
  const lon = latLonToTileXY(51.5074, -0.1278, 12);
  assert.equal(isOfflineTileInPhilippines(12, lon.x, lon.y), false);
});

test('computeOfflineTilePlan generates bounded vector and 3D DEM tiles inside the Philippines', () => {
  const plan = computeOfflineTilePlan(
    { center: { lat: 8.4542, lon: 124.6319 }, radiusKm: 2.5 },
    { vectorZooms: [12, 13], demZooms: [11, 12], maxVectorTiles: 30, maxDemTiles: 10 },
  );

  assert.ok(plan.vectorTiles.length > 0 && plan.vectorTiles.length <= 30);
  assert.ok(plan.demTiles.length > 0 && plan.demTiles.length <= 10);
  for (const tile of [...plan.vectorTiles, ...plan.demTiles]) {
    assert.equal(isOfflineTileInPhilippines(tile.z, tile.x, tile.y), true);
  }

  // Far foreign coordinates produce zero planned tiles
  const emptyForeign = computeOfflineTilePlan({ center: { lat: 35.6762, lon: 139.6503 }, radiusKm: 3 });
  assert.equal(emptyForeign.vectorTiles.length, 0);
  assert.equal(emptyForeign.demTiles.length, 0);
});

test('encodeOfflineVectorTileUrl and decodeOfflineVectorTileUrl round-trip HTTPS tile templates', () => {
  const raw = 'https://tiles.openfreemap.org/planet/2026/{z}/{x}/{y}.pbf';
  const encoded = encodeOfflineVectorTileUrl(raw);
  assert.equal(encoded, `rp-vec://${raw}`);
  assert.equal(encodeOfflineVectorTileUrl(encoded), encoded);
  assert.equal(decodeOfflineVectorTileUrl(encoded), raw);
  assert.equal(decodeOfflineVectorTileUrl('rp-vec://javascript:alert(1)'), null);
  assert.equal(decodeOfflineVectorTileUrl('https://example.com/1/2/3.pbf'), null);
});

test('predownloadOfflineMapArea caches vector + 3D DEM tiles persistently, reports progress, and supports abort', async () => {
  const prevCaches = globalThis.caches;
  const prevStorage = globalThis.localStorage;
  const prevFetch = globalThis.fetch;

  const memCaches = createMemoryCacheStorage();
  const memStorage = createMemoryStorage();

  Object.defineProperty(globalThis, 'caches', { value: memCaches, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'localStorage', { value: memStorage, configurable: true, writable: true });

  let fetchCount = 0;
  Object.defineProperty(globalThis, 'fetch', {
    configurable: true,
    writable: true,
    value: async (url: string | URL) => {
      fetchCount += 1;
      const href = String(url);
      if (href.endsWith('.pbf')) {
        return new Response(new Uint8Array([1, 2, 3, 4]), {
          status: 200,
          headers: { 'Content-Type': 'application/x-protobuf' },
        });
      }
      return new Response(new Uint8Array([9, 8, 7, 6, 5]), {
        status: 200,
        headers: { 'Content-Type': 'image/png' },
      });
    },
  });

  try {
    const progressEvents: number[] = [];
    const summary = await predownloadOfflineMapArea({
      scopeId: 'cdo_test_pack',
      label: 'Cagayan de Oro 2.5 km',
      area: { center: { lat: 8.4542, lon: 124.6319 }, radiusKm: 1.5 },
      vectorZooms: [13],
      demZooms: [12],
      maxVectorTiles: 12,
      maxDemTiles: 8,
      vectorTileTemplates: ['rp-vec://https://tiles.openfreemap.org/planet/{z}/{x}/{y}.pbf'],
      onProgress: (p) => progressEvents.push(p.completed),
    });

    assert.equal(summary.id, 'cdo_test_pack');
    assert.equal(summary.include3DTerrain, true);
    assert.ok(summary.vectorTileCount > 0);
    assert.ok(summary.demTileCount > 0);
    assert.ok(summary.cachedBytes > 0);
    assert.ok(progressEvents.length >= 2);
    assert.ok(memCaches.stores.has(OFFLINE_MAP_CACHE_NAME));
    assert.equal(listOfflineMapPacks().length, 1);
    assert.equal(
      findMatchingOfflinePack({ center: { lat: 8.4542, lon: 124.6319 } })?.id,
      'cdo_test_pack',
    );

    // Re-running hits persistent Cache Storage rather than network
    const beforeSecondCount = fetchCount;
    const summaryCached = await predownloadOfflineMapArea({
      scopeId: 'cdo_test_pack',
      label: 'Cagayan de Oro 2.5 km',
      area: { center: { lat: 8.4542, lon: 124.6319 }, radiusKm: 1.5 },
      vectorZooms: [13],
      demZooms: [12],
      maxVectorTiles: 12,
      maxDemTiles: 8,
      vectorTileTemplates: ['rp-vec://https://tiles.openfreemap.org/planet/{z}/{x}/{y}.pbf'],
    });
    assert.equal(fetchCount, beforeSecondCount);
    assert.equal(summaryCached.vectorTileCount, summary.vectorTileCount);

    // Low-level blob/response helpers read & write cleanly
    const testUrl = 'https://tiles.openfreemap.org/planet/13/6932/3891.pbf';
    await writeCachedOfflineResponse(testUrl, new Response(new Uint8Array([7, 7]), { status: 200 }));
    assert.ok(await readCachedOfflineResponse(testUrl));

    const demBlob = new Blob([new Uint8Array([128, 0, 0, 255])], { type: 'image/png' });
    await writeCachedOfflineTileBlob('glo30', 12, 3424, 1882, demBlob);
    const readDemBlob = await readCachedOfflineTileBlob('glo30', 12, 3424, 1882);
    assert.equal(readDemBlob?.size, demBlob.size);

    // Abort rejects with AbortError cleanly
    const ctrl = new AbortController();
    ctrl.abort();
    await assert.rejects(
      () =>
        predownloadOfflineMapArea({
          scopeId: 'aborted_pack',
          label: 'Aborted',
          area: { center: { lat: 8.4542, lon: 124.6319 }, radiusKm: 1 },
          vectorTileTemplates: ['https://tiles.openfreemap.org/planet/{z}/{x}/{y}.pbf'],
          signal: ctrl.signal,
        }),
      /AbortError|cancelled/i,
    );

    await clearOfflineMapCache();
    assert.equal(listOfflineMapPacks().length, 0);
  } finally {
    Object.defineProperty(globalThis, 'caches', { value: prevCaches, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'localStorage', { value: prevStorage, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'fetch', { value: prevFetch, configurable: true, writable: true });
  }
});
