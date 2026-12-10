import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  onSnapshot,
  query,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import { db } from '../../firebase';
import { loadFirebaseStorage } from '../lazyStorage';
import type { FrameWindowRect } from './frameCompose';
import { mergeFrameTemplates } from './frameTemplatesMerge';

export interface FrameTemplate {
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

export const FRAME_MAX_BYTES = 8 * 1024 * 1024;
export const FRAME_MIN_SHORT_SIDE_PX = 600;
export const FRAME_MAX_SIDE_PX = 8192;
export const FRAME_NAME_MAX_LENGTH = 80;
const FRAME_UPLOAD_TIMEOUT_MS = 30_000;

export const BUILT_IN_FRAMES: readonly FrameTemplate[] = [
  {
    id: 'builtin_asturias_trail_quest',
    name: 'Asturias Trail Quest',
    imageUrl: '/frames/asturias-trail-quest.jpg',
    storagePath: null,
    width: 1024,
    height: 1024,
    window: null,
    raceId: null,
    visibility: 'runners',
    archived: false,
    knockout: { threshold: 40, feather: 24 },
    builtIn: true,
    createdBy: 'system',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
];

export function validateFrameUploadFile(file: File): { ok: true } | { ok: false; error: string } {
  const validMime = ['image/png', 'image/jpeg', 'image/webp'].includes(file.type.toLowerCase());
  const validExt = /\.(png|jpe?g|webp)$/i.test(file.name);
  if (!validMime && !validExt) {
    return { ok: false, error: 'Use a PNG, JPEG, or WebP image for frames.' };
  }
  if (file.size <= 0) {
    return { ok: false, error: 'Selected frame file is empty.' };
  }
  if (file.size > FRAME_MAX_BYTES) {
    return { ok: false, error: 'Frame image must be 8 MB or smaller.' };
  }
  return { ok: true };
}

export function validateFrameDimensions(width: number, height: number): { ok: true } | { ok: false; error: string } {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return { ok: false, error: 'Frame dimensions could not be read.' };
  }
  if (Math.min(width, height) < FRAME_MIN_SHORT_SIDE_PX) {
    return {
      ok: false,
      error: `Frame shortest side must be at least ${FRAME_MIN_SHORT_SIDE_PX}px.`,
    };
  }
  if (Math.max(width, height) > FRAME_MAX_SIDE_PX) {
    return {
      ok: false,
      error: `Frame sides must be ${FRAME_MAX_SIDE_PX}px or smaller.`,
    };
  }
  return { ok: true };
}

export function validateFrameName(name: string): { ok: true; value: string } | { ok: false; error: string } {
  const trimmed = name.trim();
  if (trimmed.length < 1 || trimmed.length > FRAME_NAME_MAX_LENGTH) {
    return {
      ok: false,
      error: `Frame name must be between 1 and ${FRAME_NAME_MAX_LENGTH} characters.`,
    };
  }
  return { ok: true, value: trimmed };
}

export function subscribeFrameTemplates(
  options: { audience: 'staff' | 'runner' },
  onUpdate: (frames: FrameTemplate[]) => void,
  onError?: (err: Error) => void,
): () => void {
  let queryRemote: FrameTemplate[] = [];
  const builtInOverrides = new Map<string, FrameTemplate>();

  const emit = () => {
    const combined = [...queryRemote, ...builtInOverrides.values()];
    onUpdate(mergeFrameTemplates(BUILT_IN_FRAMES, combined, options.audience));
  };

  emit();

  const targetQuery =
    options.audience === 'staff'
      ? collection(db, 'frameTemplates')
      : query(
          collection(db, 'frameTemplates'),
          where('visibility', '==', 'runners'),
          where('archived', '==', false),
        );

  const unsubscribers: Array<() => void> = [];

  unsubscribers.push(
    onSnapshot(
      targetQuery,
      (snap) => {
        queryRemote = snap.docs.map((docSnap) => ({
          ...(docSnap.data() as FrameTemplate),
          id: docSnap.id,
          builtIn: false,
        }));
        emit();
      },
      (err) => {
        queryRemote = [];
        emit();
        onError?.(err instanceof Error ? err : new Error('Failed to load custom frames.'));
      },
    ),
  );

  // For runner audience, also observe built-in override docs directly so staff-only or archived
  // built-in frames stay hidden even when omitted by the visibility=='runners' query.
  if (options.audience === 'runner') {
    for (const builtIn of BUILT_IN_FRAMES) {
      unsubscribers.push(
        onSnapshot(
          doc(db, 'frameTemplates', builtIn.id),
          (snap) => {
            if (snap.exists()) {
              builtInOverrides.set(builtIn.id, {
                ...(snap.data() as FrameTemplate),
                id: snap.id,
                builtIn: true,
              });
            } else {
              builtInOverrides.delete(builtIn.id);
            }
            emit();
          },
          () => {
            // Keep default built-in state if direct doc listen is unavailable offline.
          },
        ),
      );
    }
  }

  return () => {
    for (const unsub of unsubscribers) {
      unsub();
    }
  };
}

export async function uploadFrameTemplate(input: {
  uid: string;
  blob: Blob;
  name: string;
  raceId: string | null;
  visibility: 'staff' | 'runners';
  width: number;
  height: number;
  window: FrameWindowRect | null;
}): Promise<FrameTemplate> {
  const nameCheck = validateFrameName(input.name);
  if (!nameCheck.ok) {
    throw new Error(nameCheck.error);
  }
  const dimCheck = validateFrameDimensions(input.width, input.height);
  if (!dimCheck.ok) {
    throw new Error(dimCheck.error);
  }
  if (input.blob.size >= FRAME_MAX_BYTES) {
    throw new Error('Processed PNG frame exceeds 8 MB limit.');
  }

  const id = `frame_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const contentType = input.blob.type === 'image/webp' ? 'image/webp' : 'image/png';
  const ext = contentType === 'image/webp' ? 'webp' : 'png';
  const storagePath = `frame-assets/${input.uid}/${id}.${ext}`;
  const { getDownloadURL, ref, storage, uploadBytes } = await loadFirebaseStorage();
  const storageRef = ref(storage, storagePath);

  let timer: ReturnType<typeof globalThis.setTimeout> | undefined;
  try {
    const uploadPromise = uploadBytes(storageRef, input.blob, {
      contentType,
    });
    uploadPromise.catch(() => undefined);
    const timeoutPromise = new Promise<never>((_, reject) => {
      timer = globalThis.setTimeout(() => {
        reject(new Error('Frame upload timed out. Please try again.'));
      }, FRAME_UPLOAD_TIMEOUT_MS);
    });
    await Promise.race([uploadPromise, timeoutPromise]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }

  const imageUrl = await getDownloadURL(storageRef);
  const now = new Date().toISOString();
  const template: FrameTemplate = {
    id,
    name: nameCheck.value,
    imageUrl,
    storagePath,
    width: Math.round(input.width),
    height: Math.round(input.height),
    window: input.window
      ? {
          x: Number(input.window.x.toFixed(4)),
          y: Number(input.window.y.toFixed(4)),
          w: Number(input.window.w.toFixed(4)),
          h: Number(input.window.h.toFixed(4)),
        }
      : null,
    raceId: input.raceId && input.raceId.trim() ? input.raceId.trim() : null,
    visibility: input.visibility,
    archived: false,
    knockout: null,
    createdBy: input.uid,
    createdAt: now,
    updatedAt: now,
  };

  await setDoc(doc(db, 'frameTemplates', id), template);
  return template;
}

export async function updateFrameTemplate(
  id: string,
  patch: Partial<Pick<FrameTemplate, 'name' | 'visibility' | 'raceId' | 'archived'>>,
  options?: { builtInFrame?: FrameTemplate; uid?: string },
): Promise<void> {
  const now = new Date().toISOString();
  const updates: Partial<Pick<FrameTemplate, 'name' | 'visibility' | 'raceId' | 'archived' | 'updatedAt'>> = {
    updatedAt: now,
  };
  if (patch.name !== undefined) {
    const nameCheck = validateFrameName(patch.name);
    if (!nameCheck.ok) {
      throw new Error(nameCheck.error);
    }
    updates.name = nameCheck.value;
  }
  if (patch.visibility !== undefined) {
    updates.visibility = patch.visibility;
  }
  if (patch.raceId !== undefined) {
    updates.raceId = patch.raceId && patch.raceId.trim() ? patch.raceId.trim() : null;
  }
  if (patch.archived !== undefined) {
    updates.archived = Boolean(patch.archived);
  }

  const ref = doc(db, 'frameTemplates', id);
  if (options?.builtInFrame) {
    const existing = await getDoc(ref);
    if (existing.exists()) {
      await updateDoc(ref, updates);
      return;
    }
    const base = options.builtInFrame;
    const actorUid = (options.uid || '').trim();
    if (!actorUid) {
      throw new Error('Sign in with staff permissions to update built-in frames.');
    }
    await setDoc(ref, {
      id: base.id,
      name: updates.name ?? base.name,
      imageUrl: base.imageUrl,
      storagePath: null,
      width: Math.round(base.width),
      height: Math.round(base.height),
      window: base.window ?? null,
      raceId: updates.raceId !== undefined ? updates.raceId : (base.raceId ?? null),
      visibility: updates.visibility ?? base.visibility,
      archived: updates.archived !== undefined ? updates.archived : Boolean(base.archived),
      knockout: base.knockout
        ? { threshold: Math.round(base.knockout.threshold), feather: Math.round(base.knockout.feather) }
        : null,
      createdBy: actorUid,
      createdAt: base.createdAt || now,
      updatedAt: now,
    });
    return;
  }

  await updateDoc(ref, updates);
}

export async function deleteFrameTemplate(
  frame: Pick<FrameTemplate, 'id' | 'storagePath' | 'builtIn'>,
): Promise<void> {
  if (frame.builtIn) {
    throw new Error('Built-in frames cannot be deleted.');
  }
  await deleteDoc(doc(db, 'frameTemplates', frame.id));
  if (frame.storagePath) {
    try {
      const { deleteObject, ref, storage } = await loadFirebaseStorage();
      await deleteObject(ref(storage, frame.storagePath));
    } catch {
      // Storage asset may already be cleaned up or lack delete permission; Firestore doc is removed.
    }
  }
}
