import { authenticatedFetch, useAccess } from './access';
import { startLanJsonPoller } from './lanBridge';
import { useEffect, useRef, useState } from 'react';
import { onSnapshot, Query } from 'firebase/firestore';

interface DualSyncOptions<T> {
  firestoreQuery?: Query;
  subscribeFirestore?: (onData: (items: T[]) => void, onError: (error: Error) => void) => () => void;
  initialItems?: T[];
  initiallyLoaded?: boolean;
  lanEndpoint: string; // e.g. '/api/orders'
  lanResponseKey: string; // e.g. 'orders' - the array field in the LAN server's JSON response
  getId: (item: T) => string;
  getUpdatedAt: (item: T) => string; // timestamp field used for merge conflict resolution
  queryKey?: string; // optional explicit key to reset & resubscribe when query parameters change
  pollIntervalMs?: number;
  enabled?: boolean;
}

interface DualSyncResult<T> {
  items: T[];
  loading: boolean;
  lanConnected: boolean | null;
}

// Blends a live Firestore collection with the on-site LAN Express server (server.ts),
// resolving conflicts by whichever copy of a record was updated most recently. This is
// the same dual-sync pattern OperatorDashboard/CustomerForm use for engraving orders,
// factored out so timing (Organizer/Admin live reads, Runner's own splits) can reuse it.
export function useDualSync<T>({
  firestoreQuery,
  subscribeFirestore,
  initialItems = [],
  initiallyLoaded = false,
  lanEndpoint,
  lanResponseKey,
  getId,
  getUpdatedAt,
  queryKey = '',
  pollIntervalMs = 2000,
  enabled = true,
}: DualSyncOptions<T>): DualSyncResult<T> {
  const { version } = useAccess();
  const [items, setItems] = useState<T[]>(() => (enabled && initiallyLoaded ? initialItems : []));
  const [loading, setLoading] = useState(() => (enabled ? !initiallyLoaded : false));
  const [lanConnected, setLanConnected] = useState<boolean | null>(null);

  const firestoreItemsRef = useRef<T[]>(enabled && initiallyLoaded ? initialItems : []);
  const lanItemsRef = useRef<T[]>([]);
  const prevItemsRef = useRef<T[]>(enabled && initiallyLoaded ? initialItems : []);
  const subscribeFirestoreRef = useRef(subscribeFirestore);
  const initialItemsRef = useRef(initialItems);
  const initiallyLoadedRef = useRef(initiallyLoaded);
  const getIdRef = useRef(getId);
  const getUpdatedAtRef = useRef(getUpdatedAt);
  subscribeFirestoreRef.current = subscribeFirestore;
  initialItemsRef.current = initialItems;
  initiallyLoadedRef.current = initiallyLoaded;
  getIdRef.current = getId;
  getUpdatedAtRef.current = getUpdatedAt;

  const mergeAndPublish = () => {
    const combinedMap = new Map<string, T>();

    const insertOrResolve = (item: T) => {
      const id = getIdRef.current(item);
      const existing = combinedMap.get(id);
      if (!existing) {
        combinedMap.set(id, item);
      } else {
        const timeExisting = new Date(getUpdatedAtRef.current(existing)).getTime() || 0;
        const timeNew = new Date(getUpdatedAtRef.current(item)).getTime() || 0;
        if (timeNew >= timeExisting) {
          combinedMap.set(id, item);
        }
      }
    };

    firestoreItemsRef.current.forEach(insertOrResolve);
    lanItemsRef.current.forEach(insertOrResolve);

    const next = Array.from(combinedMap.values());
    const prev = prevItemsRef.current;
    const isUnchanged =
      prev.length === next.length &&
      next.every((item, idx) => {
        const prevItem = prev[idx];
        return (
          prevItem !== undefined &&
          getIdRef.current(prevItem) === getIdRef.current(item) &&
          getUpdatedAtRef.current(prevItem) === getUpdatedAtRef.current(item)
        );
      });
    if (!isUnchanged) {
      prevItemsRef.current = next;
      setItems(next);
    }
    setLoading(false);
  };

  // 1. Firestore Cloud Database Listener
  useEffect(() => {
    if (!enabled) { prevItemsRef.current = []; setItems([]); setLoading(false); return; }
    const seed = initiallyLoadedRef.current ? initialItemsRef.current : [];
    firestoreItemsRef.current = seed;
    lanItemsRef.current = [];
    prevItemsRef.current = seed;
    setItems(seed);
    setLoading(!initiallyLoadedRef.current);

    const handleNext = (list: T[]) => {
      firestoreItemsRef.current = list;
      mergeAndPublish();
    };
    const handleError = (error: Error) => {
      console.warn(`Cloud Firestore stream offline or restricted (${lanEndpoint}):`, error.message);
      setLoading(false);
    };

    if (subscribeFirestoreRef.current) {
      return subscribeFirestoreRef.current(handleNext, handleError);
    }
    if (!firestoreQuery) {
      setLoading(false);
      return;
    }
    const unsubscribe = onSnapshot(firestoreQuery, (snapshot) => {
      const list: T[] = [];
      snapshot.forEach((docSnap) => list.push(docSnap.data() as T));
      handleNext(list);
    }, handleError);
    return () => unsubscribe();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [version, lanEndpoint, queryKey, enabled]);

  // 2. Onsite LAN Local Express Server Poller
  useEffect(() => {
    if (!enabled) return;
    return startLanJsonPoller({
      endpoint: lanEndpoint,
      fetcher: authenticatedFetch,
      activeIntervalMs: pollIntervalMs,
      onData: (payload) => {
        setLanConnected(true);
        const record = (payload && typeof payload === 'object') ? (payload as Record<string, unknown>) : {};
        lanItemsRef.current = Array.isArray(record[lanResponseKey]) ? (record[lanResponseKey] as T[]) : [];
        mergeAndPublish();
      },
      onNotModified: () => setLanConnected(true),
      onDisconnected: () => setLanConnected(false),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [version, lanEndpoint, queryKey, pollIntervalMs, enabled]);

  return { items, loading, lanConnected };
}
