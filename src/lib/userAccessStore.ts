import { doc, onSnapshot } from 'firebase/firestore';
import { db } from '../firebase';

export interface UserAccessDocSnapshot {
  hasSnapshot: boolean;
  exists: boolean;
  data: Record<string, unknown> | null;
  error: string | null;
}

export type UserAccessSubscriber = (snapshot: UserAccessDocSnapshot) => void;

export type SubscribeUserAccessDocFn = (
  uid: string,
  onNext: (snap: { exists: boolean; data: Record<string, unknown> | null }) => void,
  onError: (err: Error) => void,
) => () => void;

const IDLE_TEARDOWN_MS = 10_000;

function emptySnapshot(): UserAccessDocSnapshot {
  return { hasSnapshot: false, exists: false, data: null, error: null };
}

/**
 * Creates a uid-isolated cache and shared listener for `userAccess/{uid}` so
 * pre-warming during auth bootstrap eliminates the sequential access waterfall.
 */
export function createUserAccessStore(
  subscribeDoc: SubscribeUserAccessDocFn,
  options: { idleTeardownMs?: number } = {},
) {
  const idleTeardownMs = options.idleTeardownMs ?? IDLE_TEARDOWN_MS;
  let activeUid: string | null = null;
  let state: UserAccessDocSnapshot = emptySnapshot();
  let unsubscribeDoc: (() => void) | null = null;
  let teardownTimer: ReturnType<typeof setTimeout> | null = null;
  const subscribers = new Set<UserAccessSubscriber>();

  const clearTeardownTimer = () => {
    if (teardownTimer !== null) {
      clearTimeout(teardownTimer);
      teardownTimer = null;
    }
  };

  const stopListener = () => {
    clearTeardownTimer();
    if (unsubscribeDoc) {
      unsubscribeDoc();
      unsubscribeDoc = null;
    }
    activeUid = null;
    state = emptySnapshot();
  };

  const notifyAll = () => {
    for (const listener of subscribers) {
      listener(state);
    }
  };

  const scheduleIdleTeardown = () => {
    if (subscribers.size > 0 || !unsubscribeDoc || teardownTimer !== null) return;
    teardownTimer = setTimeout(() => {
      teardownTimer = null;
      if (subscribers.size === 0) {
        stopListener();
      }
    }, idleTeardownMs);
  };

  const ensureStarted = (uid: string) => {
    const cleanUid = uid.trim();
    if (!cleanUid) return;
    if (activeUid !== cleanUid) {
      stopListener();
      activeUid = cleanUid;
    }
    clearTeardownTimer();
    if (unsubscribeDoc) return;

    unsubscribeDoc = subscribeDoc(
      cleanUid,
      (snap) => {
        if (activeUid !== cleanUid) return;
        state = {
          hasSnapshot: true,
          exists: snap.exists,
          data: snap.exists ? snap.data : null,
          error: null,
        };
        notifyAll();
      },
      (err) => {
        if (activeUid !== cleanUid) return;
        state = {
          hasSnapshot: false,
          exists: false,
          data: null,
          error: err.message || 'Could not load your account access settings.',
        };
        notifyAll();
      },
    );
  };

  return {
    warm(uid: string) {
      if (!uid || !uid.trim()) return;
      ensureStarted(uid);
      scheduleIdleTeardown();
    },
    subscribe(uid: string, listener: UserAccessSubscriber): () => void {
      const cleanUid = uid.trim();
      if (activeUid && activeUid !== cleanUid) {
        subscribers.clear();
        stopListener();
      }
      subscribers.add(listener);
      ensureStarted(cleanUid);
      if (state.hasSnapshot || state.error !== null) {
        listener(state);
      }
      return () => {
        subscribers.delete(listener);
        scheduleIdleTeardown();
      };
    },
    getState(): UserAccessDocSnapshot {
      return state;
    },
    clear() {
      subscribers.clear();
      stopListener();
    },
  };
}

let defaultStore: ReturnType<typeof createUserAccessStore> | null = null;

function getDefaultStore() {
  if (!defaultStore) {
    defaultStore = createUserAccessStore((uid, onNext, onError) =>
      onSnapshot(
        doc(db, 'userAccess', uid),
        (snap) => {
          onNext({
            exists: snap.exists(),
            data: snap.exists() ? (snap.data() as Record<string, unknown>) : null,
          });
        },
        (err) => onError(err),
      ),
    );
  }
  return defaultStore;
}

export function warmUserAccess(uid: string): void {
  getDefaultStore().warm(uid);
}

export function subscribeUserAccess(uid: string, listener: UserAccessSubscriber): () => void {
  return getDefaultStore().subscribe(uid, listener);
}

export function clearUserAccessCache(): void {
  defaultStore?.clear();
}
