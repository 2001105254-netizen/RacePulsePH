import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  clearDraft,
  isServerNewerThanDraft,
  listDraftsForScope,
  loadDraft,
  saveDraft,
  type DraftScope,
  type StoredDraftRecord,
} from '../lib/draftStore';

export interface UseFormDraftOptions<T> {
  uid: string;
  scope: DraftScope;
  entityKey: string;
  data: T;
  isDirty: boolean;
  label: string;
  baseServerUpdatedAt?: string | null;
  enabled?: boolean;
  onRestore: (data: T) => void;
}

export interface UseFormDraftResult<T> {
  isOnline: boolean;
  lastSavedAt: string | null;
  hadOmittedLocalBinary: boolean;
  pendingRecovery: StoredDraftRecord<T> | null;
  serverNewerConflict: boolean;
  otherSavedDrafts: StoredDraftRecord<T>[];
  restoreDraft: (targetKey?: string) => boolean;
  discardDraft: (targetKey?: string) => void;
  clearCurrentDraft: () => void;
  flushDraftNow: () => void;
}

function safeSerialize(value: unknown): string {
  try {
    return JSON.stringify(value);
  } catch {
    return '';
  }
}

export function useFormDraft<T>({
  uid,
  scope,
  entityKey,
  data,
  isDirty,
  label,
  baseServerUpdatedAt = null,
  enabled = true,
  onRestore,
}: UseFormDraftOptions<T>): UseFormDraftResult<T> {
  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' && typeof navigator.onLine === 'boolean' ? navigator.onLine : true,
  );
  const [lastSavedAt, setLastSavedAt] = useState<string | null>(null);
  const [hadOmittedLocalBinary, setHadOmittedLocalBinary] = useState(false);
  const [revisionTick, setRevisionTick] = useState(0);
  const [dismissedKeys, setDismissedKeys] = useState<Record<string, string>>({});

  const latestRef = useRef({
    uid,
    scope,
    entityKey,
    data,
    isDirty,
    label,
    baseServerUpdatedAt,
    enabled,
  });
  latestRef.current = {
    uid,
    scope,
    entityKey,
    data,
    isDirty,
    label,
    baseServerUpdatedAt,
    enabled,
  };

  const lastSavedSerializedRef = useRef<string>('');
  const onRestoreRef = useRef(onRestore);
  onRestoreRef.current = onRestore;

  const serializedData = useMemo(() => safeSerialize(data), [data]);

  const flushDraftNow = useCallback(() => {
    const cur = latestRef.current;
    if (!cur.enabled || !cur.uid || !cur.isDirty) return;
    const currentSerialized = safeSerialize(cur.data);
    if (!currentSerialized || currentSerialized === lastSavedSerializedRef.current) return;
    const res = saveDraft({
      uid: cur.uid,
      scope: cur.scope,
      entityKey: cur.entityKey,
      label: cur.label,
      data: cur.data,
      baseServerUpdatedAt: cur.baseServerUpdatedAt ?? null,
    });
    if (res.saved) {
      lastSavedSerializedRef.current = currentSerialized;
      setLastSavedAt(res.record.updatedAt);
      setHadOmittedLocalBinary(Boolean(res.record.hadOmittedLocalBinary));
      setRevisionTick((t) => t + 1);
    }
  }, []);

  // Reset tracked save markers when switching entity keys so new target checks recovery cleanly.
  useEffect(() => {
    lastSavedSerializedRef.current = '';
    setLastSavedAt(null);
    setHadOmittedLocalBinary(false);
    setRevisionTick((t) => t + 1);
  }, [uid, scope, entityKey]);

  // Debounced auto-save when dirty.
  useEffect(() => {
    if (!enabled || !uid || !isDirty || !serializedData) return;
    if (serializedData === lastSavedSerializedRef.current) return;
    const timer = window.setTimeout(() => {
      flushDraftNow();
    }, 400);
    return () => window.clearTimeout(timer);
  }, [enabled, uid, isDirty, serializedData, flushDraftNow]);

  // Flush synchronously on pagehide / beforeunload / visibilitychange / network change.
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;

    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => {
      setIsOnline(false);
      flushDraftNow();
    };
    const handleFlush = () => flushDraftNow();
    const handleVisibility = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        flushDraftNow();
      }
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    window.addEventListener('pagehide', handleFlush);
    window.addEventListener('beforeunload', handleFlush);
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('pagehide', handleFlush);
      window.removeEventListener('beforeunload', handleFlush);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [flushDraftNow]);

  const scopeDrafts = useMemo(() => {
    if (!enabled || !uid) return [] as StoredDraftRecord<T>[];
    void revisionTick;
    return listDraftsForScope<T>(uid, scope);
  }, [enabled, uid, scope, revisionTick]);

  const activeSavedRecord = useMemo(() => {
    if (!enabled || !uid) return null;
    void revisionTick;
    return loadDraft<T>(uid, scope, entityKey);
  }, [enabled, uid, scope, entityKey, revisionTick]);

  const pendingRecovery = useMemo(() => {
    if (!activeSavedRecord || isDirty) return null;
    if (dismissedKeys[entityKey] === activeSavedRecord.updatedAt) return null;
    const savedStr = safeSerialize(activeSavedRecord.data);
    if (!savedStr || savedStr === serializedData) return null;
    return activeSavedRecord;
  }, [activeSavedRecord, isDirty, dismissedKeys, entityKey, serializedData]);

  const serverNewerConflict = useMemo(
    () =>
      pendingRecovery
        ? isServerNewerThanDraft(pendingRecovery, baseServerUpdatedAt ?? null)
        : false,
    [pendingRecovery, baseServerUpdatedAt],
  );

  const otherSavedDrafts = useMemo(
    () =>
      scopeDrafts.filter(
        (rec) => rec.entityKey !== entityKey && dismissedKeys[rec.entityKey] !== rec.updatedAt,
      ),
    [scopeDrafts, entityKey, dismissedKeys],
  );

  const restoreDraft = useCallback(
    (targetKey?: string): boolean => {
      const keyToLoad = targetKey ?? entityKey;
      const rec = loadDraft<T>(uid, scope, keyToLoad);
      if (!rec) return false;
      onRestoreRef.current(rec.data);
      lastSavedSerializedRef.current = safeSerialize(rec.data);
      setLastSavedAt(rec.updatedAt);
      setHadOmittedLocalBinary(Boolean(rec.hadOmittedLocalBinary));
      setDismissedKeys((prev) => ({ ...prev, [keyToLoad]: rec.updatedAt }));
      return true;
    },
    [uid, scope, entityKey],
  );

  const discardDraft = useCallback(
    (targetKey?: string) => {
      const keyToClear = targetKey ?? entityKey;
      clearDraft(uid, scope, keyToClear);
      if (keyToClear === entityKey) {
        lastSavedSerializedRef.current = '';
        setLastSavedAt(null);
        setHadOmittedLocalBinary(false);
      }
      setRevisionTick((t) => t + 1);
    },
    [uid, scope, entityKey],
  );

  const clearCurrentDraft = useCallback(() => {
    clearDraft(uid, scope, entityKey);
    lastSavedSerializedRef.current = '';
    setLastSavedAt(null);
    setHadOmittedLocalBinary(false);
    setRevisionTick((t) => t + 1);
  }, [uid, scope, entityKey]);

  return {
    isOnline,
    lastSavedAt,
    hadOmittedLocalBinary,
    pendingRecovery,
    serverNewerConflict,
    otherSavedDrafts,
    restoreDraft,
    discardDraft,
    clearCurrentDraft,
    flushDraftNow,
  };
}
