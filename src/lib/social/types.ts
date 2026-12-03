import type { AthleteRankTitle, PinnedBadgeSnapshot } from '../badges/types';

export type SocialVisibility = 'public' | 'friends' | 'close_friends';
export type SocialMediaType = 'none' | 'images' | 'video';
export type CheerReactionType = 'kudos' | 'lakas' | 'speed' | 'climb' | 'milestone';

export interface SocialMediaItem {
  storagePath: string;
  mimeType: string;
  sizeBytes: number;
  url: string;
  durationSec?: number;
  width?: number;
  height?: number;
}

export interface SocialLocationPin {
  lat: number;
  lon: number;
  label: string;
}

export interface LinkedCourseSnapRef {
  publicationId: string;
  raceId: string;
  raceName: string;
  distanceLabel: string;
  distanceM: number;
}

export interface AttachedRunSummary {
  runId: string;
  title: string;
  distanceM: number;
  movingTimeMs: number;
  avgPaceSecPerKm: number | null;
  elevationGainM: number;
  activityKind?: string;
  startedAt?: string;
}

export interface RepostPreview {
  postId: string;
  uid?: string;
  authorDisplayName?: string;
  authorUsername?: string;
  authorPhotoURL?: string;
  text?: string;
  createdAt?: string;
  mediaType?: SocialMediaType;
  firstMediaThumbnailPath?: string;
  firstMediaThumbnailUrl?: string;
  attachedRunSummary?: AttachedRunSummary | null;
  unavailable?: boolean;
}

export interface SocialPostRecord {
  postId: string;
  uid: string;
  visibility: SocialVisibility;
  text: string;
  mediaType: SocialMediaType;
  mediaItems: SocialMediaItem[];
  attachedBadgeId: string | null;
  attachedClubId: string | null;
  attachedRaceId: string | null;
  attachedRunId: string | null;
  attachedRunSummary?: AttachedRunSummary | null;
  location: SocialLocationPin | null;
  linkedCourse?: LinkedCourseSnapRef | null;
  repostOfPostId: string | null;
  repostPreview?: RepostPreview | null;
  authorDisplayName?: string;
  authorUsername?: string;
  authorPhotoURL?: string;
  authorLevel?: number;
  authorRankTitle?: AthleteRankTitle;
  kudosCount: number;
  reactionCounts?: Partial<Record<CheerReactionType, number>>;
  viewerReaction?: CheerReactionType | null;
  commentsCount: number;
  repostsCount: number;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
  hiddenByModeration?: boolean;
}

export interface SocialCommentRecord {
  commentId: string;
  postId: string;
  uid: string;
  text: string;
  replyToCommentId: string | null;
  authorDisplayName?: string;
  authorUsername?: string;
  createdAt: string;
  deletedAt: string | null;
  hiddenByModeration?: boolean;
}

export type ContentReportTargetType = 'post' | 'comment' | 'message' | 'user' | 'club';

export type ContentReportReason =
  | 'spam'
  | 'harassment'
  | 'hate_speech'
  | 'inappropriate_media'
  | 'impersonation'
  | 'other';

export type ContentReportStatus = 'open' | 'dismissed' | 'action_taken';

export interface ContentReportRecord {
  reportId: string;
  reporterUid: string;
  targetType: ContentReportTargetType;
  targetId: string;
  targetParentId?: string;
  targetUid?: string;
  reason: ContentReportReason;
  details: string;
  status: ContentReportStatus;
  reviewedBy?: string;
  reviewedAt?: string;
  resolutionNote?: string;
  createdAt: string;
  updatedAt: string;
}

export interface PublicRunnerProfile {
  uid: string;
  displayName: string;
  username?: string;
  photoURL?: string;
  bio?: string;
  location?: string;
  favoriteDistance?: string;
  primaryClubId: string | null;
  primaryClubName: string;
  primaryClubVerified?: boolean;
  level?: number;
  totalXp?: number;
  rankTitle?: AthleteRankTitle;
  badgesCount?: number;
  pinnedBadges?: PinnedBadgeSnapshot[];
  division?: 'open' | 'male' | 'female';
  leaderboardOptIn?: boolean;
  updatedAt: string;
}

export interface CloseFriendEdgeRecord {
  id: string;
  ownerUid: string;
  targetUid: string;
  createdAt: string;
}

export interface UserBlockRecord {
  id: string;
  blockerUid: string;
  blockedUid: string;
  createdAt: string;
}

export interface RouteSnapPin {
  snapId: string;
  postId: string;
  uid: string;
  visibility: SocialVisibility;
  lat: number;
  lon: number;
  label: string;
  publicationId: string | null;
  raceId: string | null;
  captionPreview: string;
  thumbnailPath: string;
  thumbnailUrl: string;
  createdAt: string;
}
