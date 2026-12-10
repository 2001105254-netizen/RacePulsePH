import type { FrameWindowRect } from './frameCompose';

export interface MergeableFrameTemplate {
  id: string;
  name: string;
  imageUrl: string;
  storagePath: string | null;
  width: number;
  height: number;
  window: FrameWindowRect | null;
  raceId: string | null;
  visibility: 'staff' | 'runners';
  archived: boolean;
  knockout: { threshold: number; feather: number } | null;
  builtIn?: boolean;
  hasRemoteOverride?: boolean;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

/**
 * Merges static built-in frames with Firestore remote frame documents.
 * If a Firestore override exists for a built-in frame ID (e.g. assigning a
 * specific raceId, changing visibility, renaming, or archiving), its editable
 * metadata overrides the static default while keeping builtIn=true.
 */
export function mergeFrameTemplates<T extends MergeableFrameTemplate>(
  builtIns: readonly T[],
  remote: readonly T[],
  audience: 'staff' | 'runner',
): T[] {
  const remoteById = new Map<string, T>();
  for (const item of remote) {
    remoteById.set(item.id, item);
  }
  const builtInIds = new Set<string>(builtIns.map((item) => item.id));

  const mergedBuiltIns: T[] = [];
  for (const base of builtIns) {
    const override = remoteById.get(base.id);
    const merged: T = override
      ? {
          ...base,
          name: override.name || base.name,
          raceId: override.raceId ?? null,
          visibility: override.visibility,
          archived: Boolean(override.archived),
          updatedAt: override.updatedAt || base.updatedAt,
          builtIn: true,
          hasRemoteOverride: true,
        }
      : {
          ...base,
          builtIn: true,
          hasRemoteOverride: false,
        };
    if (audience === 'staff' || (merged.visibility === 'runners' && !merged.archived)) {
      mergedBuiltIns.push(merged);
    }
  }

  const customRemote = remote
    .filter((item) => !builtInIds.has(item.id))
    .filter((item) => audience === 'staff' || (item.visibility === 'runners' && !item.archived))
    .map((item) => ({
      ...item,
      builtIn: false,
    }))
    .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));

  return [...mergedBuiltIns, ...customRemote];
}
