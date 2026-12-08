import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { doc, setDoc, writeBatch } from 'firebase/firestore';
import { auth, db } from '../firebase';
import { ChipRead } from '../types';
import { authenticatedFetch, useAccess } from './access';
import { resolveCloudFunctionBaseUrl } from './devFunctionsProxy';
import { computeBackoffMs, parseRetryAfterSeconds } from './resilientFetch';

const MAX_AUTO_RETRIES_PER_SCAN = 8;
export const FIRESTORE_BATCH_LIMIT = 250;
export const LAN_BATCH_LIMIT = 250;
const DB_NAME = 'racepulse_offline_scans_v3';

export interface DecoupledWorkersOutcome<TLan, TCloud> {
  lanOk: boolean;
  cloudOk: boolean;
  lanValue?: TLan;
  cloudValue?: TCloud;
  lanError?: unknown;
  cloudError?: unknown;
}

/**
 * Runs LAN persistence and Cloud Firestore sync as two independent concurrent workers
 * so slow cellular/WAN stalls never block fast local LAN batch persistence.
 */
export async function runDecoupledLanAndCloudWorkers<TLan, TCloud>(params: {
  runLan: () => Promise<TLan>;
  runCloud: () => Promise<TCloud>;
}): Promise<DecoupledWorkersOutcome<TLan, TCloud>> {
  const [lanResult, cloudResult] = await Promise.allSettled([params.runLan(), params.runCloud()]);
  return {
    lanOk: lanResult.status === 'fulfilled',
    cloudOk: cloudResult.status === 'fulfilled',
    ...(lanResult.status === 'fulfilled' ? { lanValue: lanResult.value } : { lanError: lanResult.reason }),
    ...(cloudResult.status === 'fulfilled' ? { cloudValue: cloudResult.value } : { cloudError: cloudResult.reason }),
  };
}
const DB_VERSION = 1;
const STORE_NAME = 'scans';

const legacyV1Key = () => 'racepulse_pending_chip_reads_v1';
const legacyV2Key = (uid: string, raceId: string) => `racepulse_pending_chip_reads_v2:${uid}:${raceId}`;
const legacyRetryKey = (uid: string, raceId: string) => `racepulse_pending_chip_retry_v1:${uid}:${raceId}`;
const lsFallbackKey = (uid: string, raceId: string) => `racepulse_pending_chip_reads_v3_ls:${uid}:${raceId}`;

interface RetryMeta {
  attempts: number;
  nextRetryAt: number;
}

export interface QueuedScanEntry {
  storageKey: string;
  uid: string;
  raceId: string;
  record: ChipRead;
  lanSynced: boolean;
  cloudSynced: boolean;
  attempts: number;
  nextRetryAt: number;
}

let cachedDbPromise: Promise<IDBDatabase> | null = null;
let cachedIdbFactory: IDBFactory | null = null;

function invalidateScanDb(dbToClose?: IDBDatabase | null): void {
  cachedDbPromise = null;
  cachedIdbFactory = null;
  if (dbToClose) {
    try {
      dbToClose.close();
    } catch {
      // Ignore close failures on invalidated handles.
    }
  }
}

function getScanDb(): Promise<IDBDatabase> {
  if (typeof indexedDB === 'undefined') {
    return Promise.reject(new Error('IndexedDB is unavailable.'));
  }
  if (cachedDbPromise && cachedIdbFactory === indexedDB) {
    return cachedDbPromise;
  }
  cachedIdbFactory = indexedDB;
  cachedDbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const database = req.result;
      if (!database.objectStoreNames.contains(STORE_NAME)) {
        database.createObjectStore(STORE_NAME, { keyPath: 'storageKey' });
      }
    };
    req.onsuccess = () => {
      const database = req.result;
      database.onclose = () => invalidateScanDb(null);
      database.onversionchange = () => invalidateScanDb(database);
      resolve(database);
    };
    req.onerror = () => {
      invalidateScanDb(null);
      reject(req.error || new Error('Failed to open offline scan IndexedDB store.'));
    };
    req.onblocked = () => {
      invalidateScanDb(null);
      reject(new Error('IndexedDB open blocked by another tab.'));
    };
  });
  return cachedDbPromise;
}

function makeStorageKey(uid: string, raceId: string, id: string): string {
  return `${uid}:${raceId}:${id}`;
}

export function mergeQueuedBatchEntries(
  existing: QueuedScanEntry[],
  incoming: ChipRead[],
  uid: string,
  raceId: string,
): { next: QueuedScanEntry[]; added: QueuedScanEntry[] } {
  if (!uid || !raceId || incoming.length === 0) {
    return { next: existing, added: [] };
  }
  const seenKeys = new Set<string>();
  const seenIds = new Set<string>();
  for (const entry of existing) {
    seenKeys.add(entry.storageKey);
    seenIds.add(entry.record.id);
  }

  const added: QueuedScanEntry[] = [];
  for (const record of incoming) {
    if (!record?.id || record.recordedBy !== uid || record.raceId !== raceId) continue;
    const storageKey = makeStorageKey(uid, raceId, record.id);
    if (seenKeys.has(storageKey) || seenIds.has(record.id)) continue;
    seenKeys.add(storageKey);
    seenIds.add(record.id);
    added.push({
      storageKey,
      uid,
      raceId,
      record,
      lanSynced: false,
      cloudSynced: false,
      attempts: 0,
      nextRetryAt: 0,
    });
  }

  if (added.length === 0) {
    return { next: existing, added };
  }
  return {
    next: [...existing, ...added],
    added,
  };
}

function readLegacyArray(storageKey: string): ChipRead[] {
  try {
    const value = JSON.parse(localStorage.getItem(storageKey) || '[]');
    return Array.isArray(value) ? (value as ChipRead[]) : [];
  } catch {
    return [];
  }
}

function readLegacyRetryMap(storageKey: string): Record<string, RetryMeta> {
  try {
    const value = JSON.parse(localStorage.getItem(storageKey) || '{}');
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, RetryMeta>)
      : {};
  } catch {
    return {};
  }
}

function readLsFallback(uid: string, raceId: string): QueuedScanEntry[] {
  if (!uid || !raceId) return [];
  try {
    const value = JSON.parse(localStorage.getItem(lsFallbackKey(uid, raceId)) || '[]');
    return Array.isArray(value) ? (value as QueuedScanEntry[]) : [];
  } catch {
    return [];
  }
}

function writeLsFallback(uid: string, raceId: string, entries: QueuedScanEntry[]): boolean {
  if (!uid || !raceId) return false;
  try {
    if (entries.length === 0) {
      localStorage.removeItem(lsFallbackKey(uid, raceId));
    } else {
      localStorage.setItem(lsFallbackKey(uid, raceId), JSON.stringify(entries));
    }
    return true;
  } catch {
    return false;
  }
}

async function idbLoadEntries(uid: string, raceId: string): Promise<QueuedScanEntry[]> {
  const database = await getScanDb();
  return new Promise<QueuedScanEntry[]>((resolve, reject) => {
    let settled = false;
    const fail = (err: unknown) => {
      if (settled) return;
      settled = true;
      invalidateScanDb(database);
      reject(err instanceof Error ? err : new Error('Failed reading offline scans.'));
    };
    const tx = database.transaction(STORE_NAME, 'readonly');
    const req = tx.objectStore(STORE_NAME).getAll();
    req.onsuccess = () => {
      if (settled) return;
      settled = true;
      const all = Array.isArray(req.result) ? (req.result as QueuedScanEntry[]) : [];
      resolve(all.filter((entry) => entry.uid === uid && entry.raceId === raceId));
    };
    req.onerror = () => fail(req.error);
    tx.onerror = () => fail(tx.error);
    tx.onabort = () => fail(tx.error);
  });
}

async function idbPutEntries(entries: QueuedScanEntry[]): Promise<void> {
  if (entries.length === 0) return;
  const database = await getScanDb();
  return new Promise<void>((resolve, reject) => {
    let settled = false;
    const fail = (err: unknown) => {
      if (settled) return;
      settled = true;
      invalidateScanDb(database);
      reject(err instanceof Error ? err : new Error('Failed writing offline scans.'));
    };
    const tx = database.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    for (const entry of entries) {
      store.put(entry);
    }
    tx.oncomplete = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    tx.onerror = () => fail(tx.error);
    tx.onabort = () => fail(tx.error);
  });
}

async function idbDeleteKeys(storageKeys: string[]): Promise<void> {
  if (storageKeys.length === 0) return;
  const database = await getScanDb();
  return new Promise<void>((resolve, reject) => {
    let settled = false;
    const fail = (err: unknown) => {
      if (settled) return;
      settled = true;
      invalidateScanDb(database);
      reject(err instanceof Error ? err : new Error('Failed deleting synced offline scans.'));
    };
    const tx = database.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    for (const k of storageKeys) {
      store.delete(k);
    }
    tx.oncomplete = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    tx.onerror = () => fail(tx.error);
    tx.onabort = () => fail(tx.error);
  });
}

export function useOfflineScanQueue(raceId: string) {
  const { can, version } = useAccess();
  const uid = auth.currentUser?.uid || '';
  const [entries, setEntries] = useState<QueuedScanEntry[]>([]);
  const [queueError, setQueueError] = useState('');
  const entriesRef = useRef<QueuedScanEntry[]>([]);
  const flushing = useRef(false);
  const pendingFlushRef = useRef(false);
  const flushRef = useRef<(manualTrigger?: boolean) => Promise<void>>(async () => undefined);
  const inFlightLanIdsRef = useRef<Set<string>>(new Set());
  const verifiedSessionCacheRef = useRef<{ key: string; expiresAt: number } | null>(null);
  const batchCooldownUntilRef = useRef(0);
  const flushDebounceRef = useRef<number | null>(null);

  const commitState = useCallback((nextEntries: QueuedScanEntry[]) => {
    entriesRef.current = nextEntries;
    setEntries(nextEntries);
  }, []);

  const persistUpsert = useCallback(
    async (upserts: QueuedScanEntry[]) => {
      if (!uid || !raceId || upserts.length === 0) return;
      const byKey = new Map(entriesRef.current.map((e) => [e.storageKey, e]));
      for (const entry of upserts) {
        byKey.set(entry.storageKey, entry);
      }
      const next = [...byKey.values()];
      commitState(next);
      try {
        await idbPutEntries(upserts);
        writeLsFallback(uid, raceId, []);
      } catch {
        const mergedLs = new Map(readLsFallback(uid, raceId).map((e) => [e.storageKey, e]));
        for (const entry of upserts) mergedLs.set(entry.storageKey, entry);
        if (!writeLsFallback(uid, raceId, [...mergedLs.values()])) {
          setQueueError('Device storage is full. Sync pending scans or free browser space.');
          throw new Error('Could not persist offline scan because local storage is full.');
        }
      }
    },
    [uid, raceId, commitState],
  );

  const persistRemoveByIds = useCallback(
    async (ids: string[]) => {
      if (!uid || !raceId || ids.length === 0) return;
      const idSet = new Set(ids);
      const next = entriesRef.current.filter((e) => !idSet.has(e.record.id));
      commitState(next);
      const keysToDelete = ids.map((id) => makeStorageKey(uid, raceId, id));
      try {
        await idbDeleteKeys(keysToDelete);
      } catch {
        // Fallback cleanup handled below.
      }
      const existingLs = readLsFallback(uid, raceId);
      if (existingLs.length > 0) {
        writeLsFallback(uid, raceId, existingLs.filter((e) => !idSet.has(e.record.id)));
      }
    },
    [uid, raceId, commitState],
  );

  const reloadFromStorage = useCallback(async () => {
    if (!uid || !raceId) {
      commitState([]);
      return;
    }
    const merged = new Map<string, QueuedScanEntry>();
    try {
      const idbEntries = await idbLoadEntries(uid, raceId);
      for (const entry of idbEntries) {
        merged.set(entry.storageKey, entry);
      }
    } catch {
      // IndexedDB unavailable; read localStorage fallback only.
    }
    for (const entry of readLsFallback(uid, raceId)) {
      if (!merged.has(entry.storageKey)) {
        merged.set(entry.storageKey, entry);
      }
    }

    // Migrate any legacy v1/v2 localStorage queue items for this actor and race.
    const v1Key = legacyV1Key();
    const v2Key = legacyV2Key(uid, raceId);
    const rKey = legacyRetryKey(uid, raceId);
    const v1All = readLegacyArray(v1Key);
    const v1Mine = v1All.filter((r) => r.recordedBy === uid && r.raceId === raceId);
    const v2Mine = readLegacyArray(v2Key);
    const retryMap = readLegacyRetryMap(rKey);
    const migrated: QueuedScanEntry[] = [];

    for (const record of [...v1Mine, ...v2Mine]) {
      if (record.recordedBy !== uid || record.raceId !== raceId || !record.id) continue;
      const storageKey = makeStorageKey(uid, raceId, record.id);
      if (!merged.has(storageKey)) {
        const meta = retryMap[record.id];
        const entry: QueuedScanEntry = {
          storageKey,
          uid,
          raceId,
          record,
          lanSynced: false,
          cloudSynced: false,
          attempts: meta?.attempts || 0,
          nextRetryAt: meta?.nextRetryAt || 0,
        };
        merged.set(storageKey, entry);
        migrated.push(entry);
      }
    }

    const combined = [...merged.values()];
    commitState(combined);
    if (migrated.length > 0) {
      try {
        await idbPutEntries(migrated);
      } catch {
        writeLsFallback(uid, raceId, combined);
      }
    }
    if (v1Mine.length > 0) {
      try {
        const remaining = v1All.filter((r) => !(r.recordedBy === uid && r.raceId === raceId));
        if (remaining.length === 0) localStorage.removeItem(v1Key);
        else localStorage.setItem(v1Key, JSON.stringify(remaining));
      } catch {
        // Ignore storage cleanup error.
      }
    }
    if (v2Mine.length > 0 || Object.keys(retryMap).length > 0) {
      try {
        localStorage.removeItem(v2Key);
        localStorage.removeItem(rKey);
      } catch {
        // Ignore storage cleanup error.
      }
    }
  }, [uid, raceId, commitState]);

  const discard = useCallback(
    (id: string) => {
      void persistRemoveByIds([id]);
    },
    [persistRemoveByIds],
  );

  const syncLanSubset = useCallback(
    async (targets: QueuedScanEntry[]): Promise<Set<string>> => {
      const eligible = targets.filter((t) => !inFlightLanIdsRef.current.has(t.record.id));
      const syncedIds = new Set<string>();
      if (eligible.length === 0) return syncedIds;

      for (const item of eligible) inFlightLanIdsRef.current.add(item.record.id);
      try {
        for (let i = 0; i < eligible.length; i += LAN_BATCH_LIMIT) {
          const chunk = eligible.slice(i, i + LAN_BATCH_LIMIT);
          try {
            const res = await authenticatedFetch('/api/chip-reads/batch', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ chipReads: chunk.map((c) => c.record) }),
            });
            if (res.ok) {
              for (const c of chunk) syncedIds.add(c.record.id);
              continue;
            }
            if (res.status === 404) {
              for (const c of chunk) {
                try {
                  const single = await authenticatedFetch('/api/chip-reads', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(c.record),
                  });
                  if (single.ok) syncedIds.add(c.record.id);
                } catch {
                  // LAN endpoint unreachable; keep entry for cloud sync / next LAN poll.
                }
              }
            }
          } catch {
            // Local timing station unreachable (expected for cloud-only sessions).
            break;
          }
        }
      } finally {
        for (const item of eligible) inFlightLanIdsRef.current.delete(item.record.id);
      }
      return syncedIds;
    },
    [],
  );

  const flush = useCallback(
    async (manualTrigger = false) => {
      if (!uid || auth.currentUser?.uid !== uid || !can('timing.scan')) {
        return;
      }
      if (flushing.current) {
        pendingFlushRef.current = true;
        return;
      }
      const snapshot = entriesRef.current.filter((e) => e.uid === uid && e.raceId === raceId);
      if (snapshot.length === 0) return;

      const nowMs = Date.now();
      if (!manualTrigger && nowMs < batchCooldownUntilRef.current) {
        return;
      }

      if (manualTrigger) {
        batchCooldownUntilRef.current = 0;
        const resetEntries = snapshot.map((entry) => ({ ...entry, attempts: 0, nextRetryAt: 0 }));
        try {
          await persistUpsert(resetEntries);
        } catch {
          // Continue with in-memory copy if write failed.
        }
      }

      const activeList = manualTrigger
        ? entriesRef.current.filter((e) => e.uid === uid && e.raceId === raceId)
        : snapshot;

      const dueRecords = activeList.filter((entry) => {
        if (entry.record.recordedBy !== uid || entry.raceId !== raceId) return false;
        if (!manualTrigger && entry.attempts >= MAX_AUTO_RETRIES_PER_SCAN) return false;
        return manualTrigger || nowMs >= entry.nextRetryAt;
      });

      if (dueRecords.length === 0) {
        const hasPaused = activeList.some((e) => e.attempts >= MAX_AUTO_RETRIES_PER_SCAN);
        if (hasPaused) {
          setQueueError('Queued scans paused after repeated failures. Review authorization or tap Retry.');
        }
        return;
      }

      flushing.current = true;
      try {
        const lanTargets = dueRecords.filter((e) => !e.lanSynced);
        const runLanWorker = async () => {
          if (lanTargets.length === 0) return 0;
          const lanSyncedIds = await syncLanSubset(lanTargets);
          if (lanSyncedIds.size > 0) {
            const updated = lanTargets
              .filter((e) => lanSyncedIds.has(e.record.id))
              .map((e) => ({ ...e, lanSynced: true }));
            await persistUpsert(updated).catch(() => undefined);
          }
          return lanSyncedIds.size;
        };

        const runCloudWorker = async () => {
          if (!navigator.onLine) return 0;

          const cloudTargets = activeList.filter(
            (e) =>
              e.uid === uid &&
              e.raceId === raceId &&
              !e.cloudSynced &&
              (manualTrigger || (e.attempts < MAX_AUTO_RETRIES_PER_SCAN && Date.now() >= e.nextRetryAt)),
          );
          if (cloudTargets.length === 0) return 0;

          const sessionKey = `${uid}:${raceId}:${version}`;
          const cachedSession = verifiedSessionCacheRef.current;
          const sessionValidFromCache =
            !manualTrigger &&
            cachedSession !== null &&
            cachedSession.key === sessionKey &&
            Date.now() < cachedSession.expiresAt;

          if (!sessionValidFromCache) {
            const accessBaseUrl = resolveCloudFunctionBaseUrl({
              configuredUrl: import.meta.env.VITE_ACCESS_API_URL as string | undefined,
              defaultUrl: 'https://asia-southeast1-racepulseph.cloudfunctions.net/accessApi',
              functionName: 'accessApi',
            });
            const session = await authenticatedFetch(`${accessBaseUrl}/session`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: '{}',
            });

            if (!session.ok) {
              verifiedSessionCacheRef.current = null;
              const retryAfter = parseRetryAfterSeconds(session);
              const backoffMs = computeBackoffMs(1, {
                baseMs: 15_000,
                maxMs: 300_000,
                retryAfterSec: retryAfter,
              });
              batchCooldownUntilRef.current = Date.now() + backoffMs;
              if (session.status === 401 || session.status === 403) {
                setQueueError('Session expired or permissions changed. Re-authenticate before replaying queued scans.');
              } else {
                setQueueError('Authorization is unavailable. Scans remain queued.');
              }
              return 0;
            }

            const value = await session.json();
            if (!value.permissions?.['timing.scan'] || (value.scope !== 'all' && !value.allowedRaceIds?.includes(raceId))) {
              verifiedSessionCacheRef.current = null;
              batchCooldownUntilRef.current = Date.now() + 60_000;
              setQueueError('Race access changed. Queued scans require review.');
              return 0;
            }
            verifiedSessionCacheRef.current = { key: sessionKey, expiresAt: Date.now() + 30_000 };
          }

          let committed = 0;
          for (let i = 0; i < cloudTargets.length; i += FIRESTORE_BATCH_LIMIT) {
            if (auth.currentUser?.uid !== uid) break;
            const chunk = cloudTargets.slice(i, i + FIRESTORE_BATCH_LIMIT);
            try {
              const batch = writeBatch(db);
              for (const entry of chunk) {
                batch.set(doc(db, 'chipReads', entry.record.id), entry.record);
              }
              await batch.commit();
              await persistRemoveByIds(chunk.map((entry) => entry.record.id));
              committed += chunk.length;
              setQueueError('');
            } catch {
              // Fall back to individual writes so one bad record does not block valid scans in the chunk.
              const succeededIds: string[] = [];
              const failedUpdates: QueuedScanEntry[] = [];
              let lastErrMessage = 'Scan remains queued for review.';
              for (const entry of chunk) {
                try {
                  await setDoc(doc(db, 'chipReads', entry.record.id), entry.record);
                  succeededIds.push(entry.record.id);
                } catch (err: unknown) {
                  const attempts = entry.attempts + 1;
                  const delayMs = computeBackoffMs(attempts, { baseMs: 12_000, maxMs: 300_000 });
                  failedUpdates.push({
                    ...entry,
                    attempts,
                    nextRetryAt: Date.now() + delayMs,
                  });
                  lastErrMessage = err instanceof Error && err.message ? err.message : lastErrMessage;
                }
              }
              if (succeededIds.length > 0) {
                await persistRemoveByIds(succeededIds);
                committed += succeededIds.length;
              }
              if (failedUpdates.length > 0) {
                await persistUpsert(failedUpdates).catch(() => undefined);
                const maxAttempts = Math.max(...failedUpdates.map((u) => u.attempts));
                setQueueError(
                  maxAttempts >= MAX_AUTO_RETRIES_PER_SCAN
                    ? `Scan paused after ${MAX_AUTO_RETRIES_PER_SCAN} failed retries: ${lastErrMessage}`
                    : lastErrMessage,
                );
              } else {
                setQueueError('');
              }
            }
          }
          return committed;
        };

        const outcome = await runDecoupledLanAndCloudWorkers({
          runLan: runLanWorker,
          runCloud: runCloudWorker,
        });
        if (!outcome.cloudOk) {
          throw outcome.cloudError;
        }
      } catch (error: unknown) {
        const message =
          error instanceof Error && error.message ? error.message : 'Authorization is unavailable. Scans remain queued.';
        batchCooldownUntilRef.current = Date.now() + 20_000;
        setQueueError(message);
      } finally {
        flushing.current = false;
        if (pendingFlushRef.current) {
          pendingFlushRef.current = false;
          if (typeof window !== 'undefined') {
            window.setTimeout(() => {
              void flushRef.current(false);
            }, 0);
          } else {
            queueMicrotask(() => {
              void flushRef.current(false);
            });
          }
        }
      }
    },
    [uid, raceId, version, can, persistUpsert, persistRemoveByIds, syncLanSubset],
  );
  flushRef.current = flush;

  const scheduleDebouncedFlush = useCallback(() => {
    if (typeof window === 'undefined') {
      void flush(false);
      return;
    }
    if (flushDebounceRef.current !== null) {
      window.clearTimeout(flushDebounceRef.current);
    }
    flushDebounceRef.current = window.setTimeout(() => {
      flushDebounceRef.current = null;
      void flush(false);
    }, 150);
  }, [flush]);

  const enqueueBatch = useCallback(
    (records: ChipRead[]): number => {
      if (!can('timing.scan') || auth.currentUser?.uid !== uid) {
        throw new Error('Timing access is unavailable.');
      }
      for (const record of records) {
        if (record.recordedBy !== uid) {
          throw new Error('Timing access is unavailable.');
        }
      }
      const { next, added } = mergeQueuedBatchEntries(entriesRef.current, records, uid, raceId);
      if (added.length === 0) return 0;

      // Synchronously reflect in state & ref before async IndexedDB flush so concurrent scans dedupe immediately.
      commitState(next);
      void persistUpsert(added).catch(() => undefined);

      // Deliver immediately in batched LAN chunks even when WAN internet is down.
      void syncLanSubset(added).then((lanSyncedIds) => {
        if (lanSyncedIds.size === 0) return;
        const updated = entriesRef.current
          .filter((e) => lanSyncedIds.has(e.record.id) && !e.lanSynced)
          .map((e) => ({ ...e, lanSynced: true }));
        if (updated.length > 0) {
          void persistUpsert(updated).catch(() => undefined);
        }
      });

      if (added.length > 1) {
        scheduleDebouncedFlush();
      } else {
        void flush(false);
      }
      return added.length;
    },
    [uid, raceId, can, commitState, persistUpsert, syncLanSubset, scheduleDebouncedFlush, flush],
  );

  const enqueue = useCallback(
    (record: ChipRead) => {
      enqueueBatch([record]);
    },
    [enqueueBatch],
  );

  useEffect(() => {
    void reloadFromStorage().then(() => flush(false));

    const onOnline = () => {
      batchCooldownUntilRef.current = 0;
      void flush(false);
    };
    const onFocus = () => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') {
        void flush(false);
      }
    };
    const onTimer = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      void flush(false);
    };

    window.addEventListener('online', onOnline);
    window.addEventListener('focus', onFocus);
    const timer = window.setInterval(onTimer, 12_000);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('focus', onFocus);
      window.clearInterval(timer);
      if (flushDebounceRef.current !== null) {
        window.clearTimeout(flushDebounceRef.current);
        flushDebounceRef.current = null;
      }
    };
  }, [uid, raceId, reloadFromStorage, flush]);

  const manualFlush = useCallback(() => flush(true), [flush]);
  const pendingReads = useMemo(() => entries.map((e) => e.record), [entries]);

  return {
    pendingCount: entries.length,
    pendingReads,
    enqueue,
    enqueueBatch,
    flush: manualFlush,
    discard,
    queueError,
  };
}
