import { registerSessionCleanup } from '../sessionCleanup';
import type { SocialCommentRecord, SocialPostRecord } from './types';

export type SocialFeedMode = 'discover' | 'following';

export interface SocialFeedPayload {
  posts: SocialPostRecord[];
  nextCursor: string | null;
  signedUrls?: Record<string, string>;
  signedUrlsExpiresAt?: string;
}

export interface SocialFeedCacheEntry {
  posts: SocialPostRecord[];
  nextCursor: string | null;
  signedUrls: Record<string, string>;
  fetchedAt: number;
}

export interface SocialFeedCacheOptions {
  freshTtlMs?: number;
  commentsTtlMs?: number;
}

const DEFAULT_FRESH_TTL_MS = 30_000;
const DEFAULT_COMMENTS_TTL_MS = 60_000;

export function createSocialFeedCache(options: SocialFeedCacheOptions = {}) {
  const freshTtlMs = options.freshTtlMs ?? DEFAULT_FRESH_TTL_MS;
  const commentsTtlMs = options.commentsTtlMs ?? DEFAULT_COMMENTS_TTL_MS;

  let activeUid: string | null = null;
  const entries = new Map<SocialFeedMode, SocialFeedCacheEntry>();
  const inFlight = new Map<string, Promise<SocialFeedPayload>>();
  const commentsByPost = new Map<string, { comments: SocialCommentRecord[]; fetchedAt: number }>();

  const resetForUid = (uid: string) => {
    const cleanUid = uid.trim();
    if (activeUid !== cleanUid) {
      entries.clear();
      inFlight.clear();
      commentsByPost.clear();
      activeUid = cleanUid || null;
    }
  };

  return {
    getEntry(uid: string, mode: SocialFeedMode): SocialFeedCacheEntry | null {
      const cleanUid = uid.trim();
      if (!cleanUid || activeUid !== cleanUid) return null;
      return entries.get(mode) ?? null;
    },

    isFresh(uid: string, mode: SocialFeedMode, nowMs = Date.now()): boolean {
      const entry = this.getEntry(uid, mode);
      if (!entry) return false;
      return nowMs - entry.fetchedAt < freshTtlMs;
    },

    setFeed(uid: string, mode: SocialFeedMode, payload: SocialFeedPayload, nowMs = Date.now()): SocialFeedCacheEntry {
      resetForUid(uid);
      const prevSigned = entries.get(mode)?.signedUrls ?? {};
      const entry: SocialFeedCacheEntry = {
        posts: Array.isArray(payload.posts) ? payload.posts : [],
        nextCursor: payload.nextCursor ?? null,
        signedUrls: payload.signedUrls ? { ...prevSigned, ...payload.signedUrls } : prevSigned,
        fetchedAt: nowMs,
      };
      if (activeUid) {
        entries.set(mode, entry);
      }
      return entry;
    },

    async loadFeed(
      uid: string,
      mode: SocialFeedMode,
      fetcher: () => Promise<SocialFeedPayload>,
    ): Promise<SocialFeedPayload> {
      resetForUid(uid);
      const key = `${activeUid}:${mode}`;
      const existingPromise = inFlight.get(key);
      if (existingPromise) {
        return existingPromise;
      }

      const promise = fetcher()
        .then((res) => {
          if (activeUid === uid.trim()) {
            this.setFeed(uid, mode, res);
          }
          return res;
        })
        .finally(() => {
          if (inFlight.get(key) === promise) {
            inFlight.delete(key);
          }
        });

      inFlight.set(key, promise);
      return promise;
    },

    appendPage(uid: string, mode: SocialFeedMode, payload: SocialFeedPayload): SocialFeedCacheEntry | null {
      const entry = this.getEntry(uid, mode);
      if (!entry) {
        return this.setFeed(uid, mode, payload);
      }
      const seen = new Set(entry.posts.map((p) => p.postId));
      const mergedPosts = [
        ...entry.posts,
        ...(payload.posts || []).filter((p) => !seen.has(p.postId)),
      ];
      const next: SocialFeedCacheEntry = {
        posts: mergedPosts,
        nextCursor: payload.nextCursor ?? null,
        signedUrls: payload.signedUrls
          ? { ...entry.signedUrls, ...payload.signedUrls }
          : entry.signedUrls,
        fetchedAt: Date.now(),
      };
      entries.set(mode, next);
      return next;
    },

    prependPost(uid: string, post: SocialPostRecord): void {
      if (!post?.postId || activeUid !== uid.trim()) return;
      for (const mode of ['discover', 'following'] as const) {
        if (mode === 'discover' && post.visibility !== 'public') continue;
        const entry = entries.get(mode);
        if (!entry) continue;
        entries.set(mode, {
          ...entry,
          posts: [post, ...entry.posts.filter((p) => p.postId !== post.postId)],
        });
      }
    },

    updatePost(
      uid: string,
      postId: string,
      updater: (post: SocialPostRecord) => SocialPostRecord,
    ): void {
      if (!postId || activeUid !== uid.trim()) return;
      for (const [mode, entry] of entries.entries()) {
        let changed = false;
        const nextPosts = entry.posts.map((p) => {
          if (p.postId !== postId) return p;
          changed = true;
          return updater(p);
        });
        if (changed) {
          entries.set(mode, { ...entry, posts: nextPosts });
        }
      }
    },

    removePost(uid: string, postId: string): void {
      if (!postId || activeUid !== uid.trim()) return;
      for (const [mode, entry] of entries.entries()) {
        const nextPosts = entry.posts.filter((p) => p.postId !== postId);
        if (nextPosts.length !== entry.posts.length) {
          entries.set(mode, { ...entry, posts: nextPosts });
        }
      }
      commentsByPost.delete(postId);
    },

    removeBlockedAuthor(uid: string, blockedUid: string): void {
      const target = blockedUid.trim();
      if (!target || activeUid !== uid.trim()) return;
      for (const [mode, entry] of entries.entries()) {
        const nextPosts = entry.posts.filter((p) => p.uid !== target);
        if (nextPosts.length !== entry.posts.length) {
          entries.set(mode, { ...entry, posts: nextPosts });
        }
      }
    },

    mergeSignedUrls(uid: string, mode: SocialFeedMode, urls: Record<string, string>): void {
      if (activeUid !== uid.trim()) return;
      const entry = entries.get(mode);
      if (!entry) return;
      entries.set(mode, {
        ...entry,
        signedUrls: { ...entry.signedUrls, ...urls },
      });
    },

    getComments(uid: string, postId: string, nowMs = Date.now()): SocialCommentRecord[] | null {
      if (activeUid !== uid.trim()) return null;
      const cached = commentsByPost.get(postId);
      if (!cached) return null;
      if (nowMs - cached.fetchedAt >= commentsTtlMs) return null;
      return cached.comments;
    },

    setComments(uid: string, postId: string, comments: SocialCommentRecord[], nowMs = Date.now()): void {
      resetForUid(uid);
      if (!activeUid) return;
      commentsByPost.set(postId, { comments, fetchedAt: nowMs });
    },

    appendComment(uid: string, postId: string, comment: SocialCommentRecord): void {
      if (activeUid !== uid.trim()) return;
      const cached = commentsByPost.get(postId);
      const prev = cached?.comments ?? [];
      commentsByPost.set(postId, {
        comments: [...prev, comment],
        fetchedAt: Date.now(),
      });
    },

    clear(): void {
      activeUid = null;
      entries.clear();
      inFlight.clear();
      commentsByPost.clear();
    },
  };
}

const defaultSocialFeedCache = createSocialFeedCache();

export function getSocialFeedCache() {
  return defaultSocialFeedCache;
}

export function clearSocialFeedCache(): void {
  defaultSocialFeedCache.clear();
}

registerSessionCleanup(clearSocialFeedCache);
