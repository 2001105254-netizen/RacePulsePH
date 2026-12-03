export type DraftScope =
  | 'club-studio'
  | 'badge-studio'
  | 'race-setup'
  | 'highlights-studio'
  | 'bib-studio'
  | 'route-studio'
  | 'club-request';

export interface StoredDraftRecord<T> {
  version: 1;
  scope: DraftScope;
  entityKey: string;
  label: string;
  updatedAt: string;
  baseServerUpdatedAt?: string | null;
  hadOmittedLocalBinary?: boolean;
  data: T;
}

export interface StorageLike {
  readonly length: number;
  key(index: number): string | null;
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface SaveDraftInput<T> {
  uid: string;
  scope: DraftScope;
  entityKey: string;
  label: string;
  data: T;
  baseServerUpdatedAt?: string | null;
}

export type SaveDraftResult<T> =
  | { saved: true; key: string; record: StoredDraftRecord<T> }
  | { saved: false; reason: 'unavailable' | 'too_large' | 'quota_exceeded' };

export const DRAFT_STORAGE_PREFIX = 'racepulse_draft:v1:';
export const MAX_DRAFT_BYTES = 250_000;
export const MAX_DRAFTS_PER_USER = 25;
export const DRAFT_TTL_MS = 14 * 24 * 60 * 60 * 1000;
export const MAX_INLINE_BINARY_CHARS = 32_000;

const SAFE_SEGMENT_RE = /[^a-zA-Z0-9_.-]+/g;

function sanitizeSegment(raw: string, fallback: string): string {
  const cleaned = (raw || '').trim().replace(SAFE_SEGMENT_RE, '_').slice(0, 96);
  return cleaned || fallback;
}

function getDefaultStorage(): StorageLike | null {
  try {
    return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function buildDraftStorageKey(uid: string, scope: DraftScope, entityKey: string): string {
  const safeUid = sanitizeSegment(uid, 'anonymous');
  const safeEntity = sanitizeSegment(entityKey, 'new');
  return `${DRAFT_STORAGE_PREFIX}${safeUid}:${scope}:${safeEntity}`;
}

function isRecordObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Strips oversized inline data: URLs (> 32 KB) so un-uploaded binary blobs do not blow storage quota,
 * while preserving Cloud Storage HTTPS URLs and normal form values cleanly.
 */
export function sanitizeDraftPayload<T>(
  value: T,
  maxBinaryChars = MAX_INLINE_BINARY_CHARS,
): { data: T; hadOmittedLocalBinary: boolean } {
  let hadOmittedLocalBinary = false;

  const walk = (node: unknown): unknown => {
    if (typeof node === 'string') {
      if (node.startsWith('data:') && node.length > maxBinaryChars) {
        hadOmittedLocalBinary = true;
        return '';
      }
      return node;
    }
    if (Array.isArray(node)) {
      return node.map((item) => walk(item));
    }
    if (isRecordObject(node)) {
      const next: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(node)) {
        if (v !== undefined) {
          next[k] = walk(v);
        }
      }
      return next;
    }
    return node;
  };

  return {
    data: walk(value) as T,
    hadOmittedLocalBinary,
  };
}

function tryParseDraftRecord<T>(raw: string | null): StoredDraftRecord<T> | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<StoredDraftRecord<T>>;
    if (
      !parsed ||
      parsed.version !== 1 ||
      typeof parsed.scope !== 'string' ||
      typeof parsed.entityKey !== 'string' ||
      typeof parsed.updatedAt !== 'string' ||
      parsed.data === undefined
    ) {
      return null;
    }
    return parsed as StoredDraftRecord<T>;
  } catch {
    return null;
  }
}

function isExpired(updatedAtIso: string, nowMs: number): boolean {
  const ts = Date.parse(updatedAtIso);
  if (!Number.isFinite(ts)) return true;
  return nowMs - ts > DRAFT_TTL_MS;
}

function collectUserDraftKeys(storage: StorageLike, uid: string): Array<{ key: string; updatedAtMs: number; scope: string }> {
  const safeUid = sanitizeSegment(uid, 'anonymous');
  const prefix = `${DRAFT_STORAGE_PREFIX}${safeUid}:`;
  const found: Array<{ key: string; updatedAtMs: number; scope: string }> = [];
  for (let i = 0; i < storage.length; i += 1) {
    const key = storage.key(i);
    if (!key || !key.startsWith(prefix)) continue;
    const rec = tryParseDraftRecord<unknown>(storage.getItem(key));
    const ts = rec ? Date.parse(rec.updatedAt) : Number.NaN;
    found.push({
      key,
      updatedAtMs: Number.isFinite(ts) ? ts : 0,
      scope: rec?.scope || '',
    });
  }
  return found.sort((a, b) => a.updatedAtMs - b.updatedAtMs);
}

export function pruneExpiredDrafts(
  uid: string,
  options?: { storage?: StorageLike | null; nowMs?: number },
): number {
  const storage = options?.storage === undefined ? getDefaultStorage() : options.storage;
  if (!storage) return 0;
  const nowMs = options?.nowMs ?? Date.now();
  const entries = collectUserDraftKeys(storage, uid);
  let removed = 0;
  for (const entry of entries) {
    const rec = tryParseDraftRecord<unknown>(storage.getItem(entry.key));
    if (!rec || isExpired(rec.updatedAt, nowMs)) {
      storage.removeItem(entry.key);
      removed += 1;
    }
  }
  return removed;
}

export function saveDraft<T>(
  input: SaveDraftInput<T>,
  options?: { storage?: StorageLike | null; nowMs?: number },
): SaveDraftResult<T> {
  const storage = options?.storage === undefined ? getDefaultStorage() : options.storage;
  if (!storage) return { saved: false, reason: 'unavailable' };

  const nowMs = options?.nowMs ?? Date.now();
  pruneExpiredDrafts(input.uid, { storage, nowMs });

  const key = buildDraftStorageKey(input.uid, input.scope, input.entityKey);
  const { data, hadOmittedLocalBinary } = sanitizeDraftPayload(input.data);
  const record: StoredDraftRecord<T> = {
    version: 1,
    scope: input.scope,
    entityKey: input.entityKey,
    label: (input.label || '').trim().slice(0, 120) || 'Untitled draft',
    updatedAt: new Date(nowMs).toISOString(),
    baseServerUpdatedAt: input.baseServerUpdatedAt ?? null,
    ...(hadOmittedLocalBinary ? { hadOmittedLocalBinary: true } : {}),
    data,
  };

  const serialized = JSON.stringify(record);
  if (serialized.length > MAX_DRAFT_BYTES) {
    return { saved: false, reason: 'too_large' };
  }

  // Enforce per-user draft count limit oldest-first (excluding current key).
  const userEntries = collectUserDraftKeys(storage, input.uid).filter((e) => e.key !== key);
  while (userEntries.length >= MAX_DRAFTS_PER_USER) {
    const oldest = userEntries.shift();
    if (oldest) storage.removeItem(oldest.key);
  }

  try {
    storage.setItem(key, serialized);
    return { saved: true, key, record };
  } catch {
    // Evict oldest drafts for this user (and fall back to pruning other keys if needed) and retry once.
    const remaining = collectUserDraftKeys(storage, input.uid).filter((e) => e.key !== key);
    for (const entry of remaining.slice(0, 3)) {
      storage.removeItem(entry.key);
    }
    try {
      storage.setItem(key, serialized);
      return { saved: true, key, record };
    } catch {
      return { saved: false, reason: 'quota_exceeded' };
    }
  }
}

export function loadDraft<T>(
  uid: string,
  scope: DraftScope,
  entityKey: string,
  options?: { storage?: StorageLike | null; nowMs?: number },
): StoredDraftRecord<T> | null {
  const storage = options?.storage === undefined ? getDefaultStorage() : options.storage;
  if (!storage) return null;
  const nowMs = options?.nowMs ?? Date.now();
  const key = buildDraftStorageKey(uid, scope, entityKey);
  const rec = tryParseDraftRecord<T>(storage.getItem(key));
  if (!rec) return null;
  if (isExpired(rec.updatedAt, nowMs)) {
    storage.removeItem(key);
    return null;
  }
  return rec;
}

export function clearDraft(
  uid: string,
  scope: DraftScope,
  entityKey: string,
  options?: { storage?: StorageLike | null },
): void {
  const storage = options?.storage === undefined ? getDefaultStorage() : options.storage;
  if (!storage) return;
  storage.removeItem(buildDraftStorageKey(uid, scope, entityKey));
}

export function listDraftsForScope<T = unknown>(
  uid: string,
  scope: DraftScope,
  options?: { storage?: StorageLike | null; nowMs?: number },
): StoredDraftRecord<T>[] {
  const storage = options?.storage === undefined ? getDefaultStorage() : options.storage;
  if (!storage) return [];
  const nowMs = options?.nowMs ?? Date.now();
  const safeUid = sanitizeSegment(uid, 'anonymous');
  const scopePrefix = `${DRAFT_STORAGE_PREFIX}${safeUid}:${scope}:`;
  const results: StoredDraftRecord<T>[] = [];

  for (let i = 0; i < storage.length; i += 1) {
    const key = storage.key(i);
    if (!key || !key.startsWith(scopePrefix)) continue;
    const rec = tryParseDraftRecord<T>(storage.getItem(key));
    if (!rec || isExpired(rec.updatedAt, nowMs)) {
      storage.removeItem(key);
      continue;
    }
    results.push(rec);
  }

  return results.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
}

export function isServerNewerThanDraft<T>(
  draft: Pick<StoredDraftRecord<T>, 'baseServerUpdatedAt'>,
  serverUpdatedAt?: string | null,
): boolean {
  if (!serverUpdatedAt || !draft.baseServerUpdatedAt) return false;
  const serverMs = Date.parse(serverUpdatedAt);
  const baseMs = Date.parse(draft.baseServerUpdatedAt);
  if (!Number.isFinite(serverMs) || !Number.isFinite(baseMs)) return false;
  return serverMs > baseMs;
}
