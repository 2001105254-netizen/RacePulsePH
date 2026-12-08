import { SOCIAL_VISIBILITY_META } from './mediaValidation';
import type {
  RouteSnapPin,
  SocialMediaItem,
  SocialPostRecord,
  SocialVisibility,
} from './types';

export type RouteSnapFilterScope = 'off' | SocialVisibility;

const SAME_YEAR_DATE_FORMATTER = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
});

const FULL_DATE_FORMATTER = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  timeZone: 'UTC',
});

export function canRepostSocialPost(
  post: Pick<SocialPostRecord, 'visibility' | 'deletedAt' | 'hiddenByModeration'> | null | undefined,
): boolean {
  if (!post) return false;
  if (post.deletedAt || post.hiddenByModeration === true) return false;
  return post.visibility === 'public';
}

export function getSocialVisibilityLabel(visibility: unknown): string {
  if (typeof visibility === 'string' && visibility in SOCIAL_VISIBILITY_META) {
    return SOCIAL_VISIBILITY_META[visibility as SocialVisibility].label;
  }
  return SOCIAL_VISIBILITY_META.public.label;
}

export function formatSocialPostTimestamp(
  iso: string,
  nowMs = Date.now(),
): string {
  if (typeof iso !== 'string' || !iso.trim()) return '';
  const parsedMs = Date.parse(iso);
  if (!Number.isFinite(parsedMs)) return '';

  const diffMs = Math.max(0, nowMs - parsedMs);
  if (diffMs < 60_000) return 'Just now';
  if (diffMs < 3_600_000) return `${Math.floor(diffMs / 60_000)}m`;
  if (diffMs < 86_400_000) return `${Math.floor(diffMs / 3_600_000)}h`;
  if (diffMs < 7 * 86_400_000) return `${Math.floor(diffMs / 86_400_000)}d`;

  const d = new Date(parsedMs);
  const nowDate = new Date(nowMs);
  const sameYear = d.getUTCFullYear() === nowDate.getUTCFullYear();
  return sameYear ? SAME_YEAR_DATE_FORMATTER.format(d) : FULL_DATE_FORMATTER.format(d);
}

export function formatSocialPostDisplayDate(
  createdAt: unknown,
  nowMs = Date.now(),
): string {
  if (typeof createdAt !== 'string') return 'Recently';
  const trimmed = createdAt.trim();
  if (!trimmed) return 'Recently';
  return formatSocialPostTimestamp(trimmed, nowMs) || trimmed.slice(0, 10);
}

export function getSafePostMediaItems(
  post: Pick<Partial<SocialPostRecord>, 'mediaItems'> | null | undefined,
): SocialMediaItem[] {
  if (!post || !Array.isArray(post.mediaItems)) return [];
  return post.mediaItems.filter((item): item is SocialMediaItem => Boolean(item && typeof item === 'object'));
}

export function isVideoMediaItem(postMediaType: unknown, itemMimeType: unknown): boolean {
  if (postMediaType === 'video') return true;
  return typeof itemMimeType === 'string' && itemMimeType.startsWith('video/');
}

export function extractLikedPostIdsFromPosts(
  posts: readonly SocialPostRecord[],
): Set<string> {
  const liked = new Set<string>();
  for (const post of posts) {
    if (post?.postId && post.viewerReaction) {
      liked.add(post.postId);
    }
  }
  return liked;
}

export function collectUnsignedMediaPaths(
  posts: readonly SocialPostRecord[],
  snaps: readonly RouteSnapPin[],
): string[] {
  const paths = new Set<string>();

  for (const post of posts) {
    if (Array.isArray(post.mediaItems)) {
      for (const item of post.mediaItems) {
        if (item?.storagePath && !item.url) {
          paths.add(item.storagePath.trim());
        }
      }
    }
    const preview = post.repostPreview;
    if (
      preview &&
      !preview.unavailable &&
      preview.firstMediaThumbnailPath &&
      !preview.firstMediaThumbnailUrl
    ) {
      paths.add(preview.firstMediaThumbnailPath.trim());
    }
  }

  for (const snap of snaps) {
    if (snap?.thumbnailPath && !snap.thumbnailUrl) {
      paths.add(snap.thumbnailPath.trim());
    }
  }

  return Array.from(paths).filter(Boolean);
}

export function filterSnapsByScope(
  snaps: readonly RouteSnapPin[],
  scope: RouteSnapFilterScope,
  publicationId?: string | null,
): RouteSnapPin[] {
  if (scope === 'off') return [];
  const cleanPubId = typeof publicationId === 'string' ? publicationId.trim() : '';

  return snaps.filter((snap) => {
    if (!snap) return false;
    if (snap.visibility !== scope) return false;
    if (cleanPubId && snap.publicationId && snap.publicationId !== cleanPubId) {
      return false;
    }
    return true;
  });
}

export function applyBlockedUserToPosts(
  posts: readonly SocialPostRecord[],
  blockedUid: string,
): SocialPostRecord[] {
  const target = blockedUid.trim();
  if (!target) return [...posts];
  return posts.filter((post) => post.uid !== target);
}
