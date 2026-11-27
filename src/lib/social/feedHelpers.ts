import type {
  RouteSnapPin,
  SocialPostRecord,
  SocialVisibility,
} from './types';

export type RouteSnapFilterScope = 'off' | SocialVisibility;

export function canRepostSocialPost(
  post: Pick<SocialPostRecord, 'visibility' | 'deletedAt' | 'hiddenByModeration'> | null | undefined,
): boolean {
  if (!post) return false;
  if (post.deletedAt || post.hiddenByModeration === true) return false;
  return post.visibility === 'public';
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
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
    ...(sameYear ? {} : { year: 'numeric' }),
  }).format(d);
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
