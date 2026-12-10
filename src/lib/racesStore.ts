import { collection, onSnapshot } from 'firebase/firestore';
import { db } from '../firebase';
import { finishLoadingTask, startLoadingTask } from './loadingProgress';
import { Race } from '../types';

type RacesSubscriber = (races: Race[], loaded: boolean, error: string | null) => void;

const IDLE_TEARDOWN_MS = 10_000;

let cachedRaces: Race[] = [];
let hasSnapshot = false;
let lastError: string | null = null;
let unsubscribeFirestore: (() => void) | null = null;
let teardownTimer: ReturnType<typeof setTimeout> | null = null;
const subscribers = new Set<RacesSubscriber>();

function clearTeardownTimer() {
  if (teardownTimer !== null) {
    clearTimeout(teardownTimer);
    teardownTimer = null;
  }
}

function scheduleIdleTeardown() {
  if (subscribers.size > 0 || !unsubscribeFirestore || teardownTimer !== null) return;
  teardownTimer = setTimeout(() => {
    teardownTimer = null;
    if (subscribers.size === 0 && unsubscribeFirestore) {
      unsubscribeFirestore();
      unsubscribeFirestore = null;
      finishLoadingTask('store:races');
    }
  }, IDLE_TEARDOWN_MS);
}

function notifyAll() {
  for (const listener of subscribers) {
    listener(cachedRaces, hasSnapshot, lastError);
  }
}

function ensureStarted() {
  clearTeardownTimer();
  if (!hasSnapshot && !lastError && subscribers.size > 0) {
    startLoadingTask('store:races', { label: 'Loading races' });
  }
  if (unsubscribeFirestore) return;
  unsubscribeFirestore = onSnapshot(
    collection(db, 'races'),
    (snapshot) => {
      const list: Race[] = [];
      snapshot.forEach((docSnap) => {
        list.push({ ...(docSnap.data() as Race), id: docSnap.id });
      });
      cachedRaces = list;
      hasSnapshot = true;
      lastError = null;
      finishLoadingTask('store:races');
      notifyAll();
    },
    (err) => {
      lastError = err.message || 'Could not load races.';
      finishLoadingTask('store:races');
      notifyAll();
    },
  );
}

/**
 * Returns the current in-memory snapshot synchronously so tab switches avoid
 * an empty loading frame when the shared races collection is already warm.
 */
export function getSharedRacesSnapshot(): { races: Race[]; loaded: boolean; error: string | null } {
  return {
    races: cachedRaces,
    loaded: hasSnapshot,
    error: lastError,
  };
}

/**
 * Starts the shared `races` snapshot listener ahead of view mount and schedules
 * automatic teardown if no UI subscriber claims it within the idle window.
 */
export function warmSharedRaces(): void {
  ensureStarted();
  scheduleIdleTeardown();
}

/**
 * Shares a single Firestore collection listener across all active views and exposes
 * the latest cached snapshot immediately so tab switches never re-download race media.
 */
export function subscribeSharedRaces(listener: RacesSubscriber): () => void {
  subscribers.add(listener);
  if (hasSnapshot || lastError !== null) {
    listener(cachedRaces, hasSnapshot, lastError);
  }
  ensureStarted();
  return () => {
    subscribers.delete(listener);
    if (subscribers.size === 0) finishLoadingTask('store:races');
    scheduleIdleTeardown();
  };
}
