import { collection, onSnapshot, query, where } from 'firebase/firestore';
import { db } from '../firebase';
import { finishLoadingTask, startLoadingTask } from './loadingProgress';
import type { ChipRead, RunnerProfile } from '../types';

export interface RaceDataSnapshot<T> {
  items: T[];
  loaded: boolean;
  error: string | null;
}

export type RaceDataListener<T> = (snapshot: RaceDataSnapshot<T>) => void;

export type RaceDataSourceSubscriber<T> = (
  raceId: string,
  onNext: (items: T[]) => void,
  onError: (err: Error) => void,
) => () => void;

export interface RaceDataStoreOptions {
  idleTeardownMs?: number;
  maxCachedRaces?: number;
  storeName?: string;
}

export interface RaceDataStore<T> {
  getSnapshot: (raceId: string) => RaceDataSnapshot<T>;
  subscribe: (raceId: string, listener: RaceDataListener<T>) => () => void;
  warm: (raceId: string) => void;
  clear: () => void;
}

interface CacheEntry<T> {
  items: T[];
  loaded: boolean;
  error: string | null;
  lastTouched: number;
  unsubscribeSource: (() => void) | null;
  teardownTimer: ReturnType<typeof setTimeout> | null;
  listeners: Set<RaceDataListener<T>>;
}

const DEFAULT_IDLE_TEARDOWN_MS = 15_000;
const DEFAULT_MAX_CACHED_RACES = 8;

const EMPTY_SNAPSHOT: RaceDataSnapshot<never> = {
  items: [],
  loaded: false,
  error: null,
};

/**
 * Shared per-race listener cache that preserves warm Firestore snapshots across
 * workspace tab switches (e.g. My Race Events <-> Timing) and tears down idle
 * listeners automatically once no view holds an active subscription.
 */
export function createRaceDataStore<T>(
  subscribeSource: RaceDataSourceSubscriber<T>,
  options: RaceDataStoreOptions = {},
): RaceDataStore<T> {
  const idleTeardownMs = Math.max(0, options.idleTeardownMs ?? DEFAULT_IDLE_TEARDOWN_MS);
  const maxCachedRaces = Math.max(1, options.maxCachedRaces ?? DEFAULT_MAX_CACHED_RACES);
  const storeName = options.storeName || 'raceData';
  const entries = new Map<string, CacheEntry<T>>();
  let touchSeq = 0;

  const loadingTaskId = (raceId: string) => `store:raceData:${raceId}:${storeName}`;

  const touch = (entry: CacheEntry<T>) => {
    touchSeq += 1;
    entry.lastTouched = touchSeq;
  };

  const clearTimer = (entry: CacheEntry<T>) => {
    if (entry.teardownTimer !== null) {
      clearTimeout(entry.teardownTimer);
      entry.teardownTimer = null;
    }
  };

  const destroyEntry = (raceId: string, entry: CacheEntry<T>) => {
    clearTimer(entry);
    if (entry.unsubscribeSource) {
      try {
        entry.unsubscribeSource();
      } catch {
        // Ignore teardown errors during cleanup.
      }
      entry.unsubscribeSource = null;
    }
    entry.listeners.clear();
    entries.delete(raceId);
    finishLoadingTask(loadingTaskId(raceId));
  };

  const evictIdleOverflow = (protectedRaceId?: string) => {
    if (entries.size <= maxCachedRaces) return;
    const idleCandidates: Array<[string, CacheEntry<T>]> = [];
    for (const [id, entry] of entries.entries()) {
      if (id === protectedRaceId) continue;
      if (entry.listeners.size === 0) {
        idleCandidates.push([id, entry]);
      }
    }
    idleCandidates.sort((a, b) => a[1].lastTouched - b[1].lastTouched);
    for (const [id, entry] of idleCandidates) {
      if (entries.size <= maxCachedRaces) break;
      destroyEntry(id, entry);
    }
  };

  const getOrCreateEntry = (raceId: string): CacheEntry<T> => {
    let entry = entries.get(raceId);
    if (!entry) {
      entry = {
        items: [],
        loaded: false,
        error: null,
        lastTouched: 0,
        unsubscribeSource: null,
        teardownTimer: null,
        listeners: new Set(),
      };
      entries.set(raceId, entry);
      evictIdleOverflow(raceId);
    }
    touch(entry);
    return entry;
  };

  const notifyEntry = (entry: CacheEntry<T>) => {
    const snap: RaceDataSnapshot<T> = {
      items: entry.items,
      loaded: entry.loaded,
      error: entry.error,
    };
    for (const listener of entry.listeners) {
      listener(snap);
    }
  };

  const scheduleIdleTeardown = (raceId: string, entry: CacheEntry<T>) => {
    if (entry.listeners.size > 0 || !entry.unsubscribeSource || entry.teardownTimer !== null) return;
    entry.teardownTimer = setTimeout(() => {
      entry.teardownTimer = null;
      if (entry.listeners.size === 0 && entry.unsubscribeSource) {
        try {
          entry.unsubscribeSource();
        } catch {
          // Ignore teardown errors during idle cleanup.
        }
        entry.unsubscribeSource = null;
        finishLoadingTask(loadingTaskId(raceId));
        evictIdleOverflow();
      }
    }, idleTeardownMs);
  };

  const ensureStarted = (raceId: string, entry: CacheEntry<T>) => {
    clearTimer(entry);
    if (!entry.loaded && !entry.error && entry.listeners.size > 0) {
      startLoadingTask(loadingTaskId(raceId), {
        label: storeName === 'runners' ? 'Loading race runners' : 'Loading timing reads',
      });
    }
    if (entry.unsubscribeSource) return;
    entry.unsubscribeSource = subscribeSource(
      raceId,
      (items) => {
        entry.items = items;
        entry.loaded = true;
        entry.error = null;
        finishLoadingTask(loadingTaskId(raceId));
        touch(entry);
        notifyEntry(entry);
      },
      (err) => {
        entry.error = err.message || 'Could not load race data.';
        finishLoadingTask(loadingTaskId(raceId));
        touch(entry);
        notifyEntry(entry);
      },
    );
  };

  return {
    getSnapshot(raceId) {
      if (!raceId) return EMPTY_SNAPSHOT;
      const entry = entries.get(raceId);
      if (!entry) return EMPTY_SNAPSHOT;
      return {
        items: entry.items,
        loaded: entry.loaded,
        error: entry.error,
      };
    },

    subscribe(raceId, listener) {
      if (!raceId) {
        listener(EMPTY_SNAPSHOT);
        return () => {};
      }
      const entry = getOrCreateEntry(raceId);
      entry.listeners.add(listener);
      if (entry.loaded || entry.error !== null) {
        listener({
          items: entry.items,
          loaded: entry.loaded,
          error: entry.error,
        });
      }
      ensureStarted(raceId, entry);
      return () => {
        entry.listeners.delete(listener);
        if (entry.listeners.size === 0) finishLoadingTask(loadingTaskId(raceId));
        touch(entry);
        scheduleIdleTeardown(raceId, entry);
      };
    },

    warm(raceId) {
      if (!raceId) return;
      const entry = getOrCreateEntry(raceId);
      ensureStarted(raceId, entry);
      scheduleIdleTeardown(raceId, entry);
    },

    clear() {
      for (const [raceId, entry] of Array.from(entries.entries())) {
        destroyEntry(raceId, entry);
      }
    },
  };
}

function subscribeFirestoreCollectionByRaceId<T>(
  collectionName: 'runners' | 'chipReads',
): RaceDataSourceSubscriber<T> {
  return (raceId, onNext, onError) => {
    const q = query(collection(db, collectionName), where('raceId', '==', raceId));
    return onSnapshot(
      q,
      (snapshot) => {
        const list: T[] = [];
        snapshot.forEach((docSnap) => {
          list.push(docSnap.data() as T);
        });
        onNext(list);
      },
      (err) => {
        onError(err);
      },
    );
  };
}

export const raceRunnersStore = createRaceDataStore<RunnerProfile>(
  subscribeFirestoreCollectionByRaceId<RunnerProfile>('runners'),
  { idleTeardownMs: 15_000, maxCachedRaces: 12, storeName: 'runners' },
);

export const raceChipReadsStore = createRaceDataStore<ChipRead>(
  subscribeFirestoreCollectionByRaceId<ChipRead>('chipReads'),
  { idleTeardownMs: 15_000, maxCachedRaces: 4, storeName: 'chipReads' },
);

export function getSharedRaceRunnersSnapshot(raceId: string): RaceDataSnapshot<RunnerProfile> {
  return raceRunnersStore.getSnapshot(raceId);
}

export function subscribeSharedRaceRunners(
  raceId: string,
  listener: RaceDataListener<RunnerProfile>,
): () => void {
  return raceRunnersStore.subscribe(raceId, listener);
}

export function warmSharedRaceRunners(raceId: string): void {
  raceRunnersStore.warm(raceId);
}

export function getSharedRaceChipReadsSnapshot(raceId: string): RaceDataSnapshot<ChipRead> {
  return raceChipReadsStore.getSnapshot(raceId);
}

export function subscribeSharedRaceChipReads(
  raceId: string,
  listener: RaceDataListener<ChipRead>,
): () => void {
  return raceChipReadsStore.subscribe(raceId, listener);
}

export function warmSharedRaceChipReads(raceId: string): void {
  raceChipReadsStore.warm(raceId);
}

export function clearSharedRaceDataCache(): void {
  raceRunnersStore.clear();
  raceChipReadsStore.clear();
}
