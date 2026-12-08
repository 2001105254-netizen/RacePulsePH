import { memo, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  Activity,
  Award,
  ChevronDown,
  Flag,
  Flame,
  Heart,
  MapPin,
  MessageCircle,
  MoreHorizontal,
  Mountain,
  Repeat2,
  Send,
  ShieldBan,
  Trash2,
  Zap,
} from 'lucide-react';
import type { BadgeDefinition } from '../../lib/badges/types';
import { formatDuration, formatPace } from '../../lib/runs/runLiveHelpers';
import {
  canRepostSocialPost,
  formatSocialPostDisplayDate,
  formatSocialPostTimestamp,
  getSafePostMediaItems,
  getSocialVisibilityLabel,
  isVideoMediaItem,
} from '../../lib/social/feedHelpers';
import { MAX_COMMENT_TEXT_CHARS } from '../../lib/social/mediaValidation';
import type {
  CheerReactionType,
  SocialCommentRecord,
  SocialPostRecord,
} from '../../lib/social/types';
import type { Race } from '../../types';

const CHEER_OPTIONS: readonly {
  type: CheerReactionType;
  label: string;
  badgeText: string;
}[] = [
  { type: 'kudos', label: 'Kudos', badgeText: 'Kudos' },
  { type: 'lakas', label: 'Lakas!', badgeText: 'Lakas!' },
  { type: 'speed', label: 'Speed', badgeText: 'Speed' },
  { type: 'climb', label: 'Climb', badgeText: 'Climb' },
];

export interface SocialPostReportTarget {
  targetType: 'post' | 'comment';
  targetId: string;
  targetUid?: string;
  label: string;
}

export interface SocialPostCardProps {
  post: SocialPostRecord;
  viewerUid: string;
  viewerInitial: string;
  canSocial: boolean;
  liked: boolean;
  expanded: boolean;
  menuOpen: boolean;
  cheerPickerOpen: boolean;
  commentsLoading: boolean;
  commentBusy: boolean;
  comments: readonly SocialCommentRecord[];
  linkedRace?: Race;
  linkedBadge?: BadgeDefinition;
  signedUrls: Record<string, string>;
  onOpenAuthorProfile: (uid: string) => void;
  onOpenExploreRace?: (raceId: string) => void;
  onToggleMenu: (postId: string) => void;
  onCloseMenu: () => void;
  onToggleCheerPicker: (postId: string) => void;
  onToggleKudos: (post: SocialPostRecord, reactionType?: CheerReactionType) => void;
  onToggleComments: (postId: string, focusReply?: boolean) => void;
  onSubmitComment: (post: SocialPostRecord, text: string) => Promise<boolean>;
  onStartRepost: (post: SocialPostRecord) => void;
  onDeletePost: (post: SocialPostRecord) => void;
  onBlockAuthor: (authorUid: string, authorName: string) => void;
  onReport: (target: SocialPostReportTarget) => void;
  focusCommentNonce: number;
}

const SocialPostCard = memo(function SocialPostCard({
  post,
  viewerUid,
  viewerInitial,
  canSocial,
  liked,
  expanded,
  menuOpen,
  cheerPickerOpen,
  commentsLoading,
  commentBusy,
  comments,
  linkedRace,
  linkedBadge,
  signedUrls,
  onOpenAuthorProfile,
  onOpenExploreRace,
  onToggleMenu,
  onCloseMenu,
  onToggleCheerPicker,
  onToggleKudos,
  onToggleComments,
  onSubmitComment,
  onStartRepost,
  onDeletePost,
  onBlockAuthor,
  onReport,
  focusCommentNonce,
}: SocialPostCardProps) {
  const [commentDraft, setCommentDraft] = useState('');
  const menuContainerRef = useRef<HTMLDivElement | null>(null);
  const commentInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const handlePointerDown = (event: PointerEvent) => {
      if (!menuContainerRef.current?.contains(event.target as Node)) {
        onCloseMenu();
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        const trigger = menuContainerRef.current?.querySelector('button');
        onCloseMenu();
        trigger?.focus();
      }
    };
    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [menuOpen, onCloseMenu]);

  useEffect(() => {
    if (!expanded || focusCommentNonce <= 0) return;
    const raf = window.requestAnimationFrame(() => {
      commentInputRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [expanded, focusCommentNonce]);

  const authorName = post.authorDisplayName || 'Runner';
  const isSelf = post.uid === viewerUid;
  const allowRepost = canRepostSocialPost(post);
  const timeLabel = formatSocialPostDisplayDate(post.createdAt);
  const visibilityLabel = getSocialVisibilityLabel(post.visibility);
  const safeMediaItems = getSafePostMediaItems(post);
  const runSummary = post.attachedRunSummary;

  const handleLocalSubmitComment = async (event: FormEvent) => {
    event.preventDefault();
    const raw = commentDraft.trim();
    if (!raw || commentBusy) return;
    const ok = await onSubmitComment(post, raw);
    if (ok) {
      setCommentDraft('');
    }
  };

  return (
    <article
      style={{ contentVisibility: 'auto', containIntrinsicSize: 'auto 220px' }}
      className="rounded-2xl border border-[var(--border-default)] bg-[var(--surface-card)] p-3 sm:p-4 space-y-3"
    >
      {/* Post Author Header */}
      <div className="flex items-start justify-between gap-2">
        <button
          type="button"
          onClick={() => onOpenAuthorProfile(post.uid)}
          className="min-h-11 flex items-center gap-2.5 text-left min-w-0 rounded-xl pr-2 hover:bg-[var(--surface-hover)] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400"
        >
          <span className="w-10 h-10 rounded-full overflow-hidden bg-red-700/10 text-red-700 dark:bg-red-500/15 dark:text-red-300 border border-red-600/25 flex items-center justify-center text-sm font-semibold shrink-0">
            {post.authorPhotoURL ? (
              <img
                src={post.authorPhotoURL}
                alt=""
                width={40}
                height={40}
                loading="lazy"
                decoding="async"
                className="w-full h-full object-cover"
              />
            ) : (
              authorName.charAt(0).toUpperCase()
            )}
          </span>
          <span className="min-w-0">
            <span className="flex flex-wrap items-center gap-1.5 min-w-0">
              <span className="font-display font-semibold text-sm text-[var(--text-primary)] truncate">
                {authorName}
              </span>
              {typeof post.authorLevel === 'number' && post.authorLevel >= 1 && (
                <span className="px-1.5 py-0.5 rounded-full border border-red-600/25 bg-red-500/10 text-[10px] font-semibold text-red-700 dark:text-red-300 shrink-0">
                  Lv {post.authorLevel} · {post.authorRankTitle || 'Pacer'}
                </span>
              )}
            </span>
            <span className="block text-xs font-normal text-[var(--text-secondary)] truncate">
              {timeLabel} &bull; {visibilityLabel}
              {post.authorUsername ? ` · @${post.authorUsername}` : ''}
            </span>
          </span>
        </button>

        <div className="flex items-center gap-1.5 shrink-0">
          {post.repostOfPostId && (
            <span className="px-2 py-1 rounded-md border border-[var(--border-default)] bg-[var(--surface-inset)] text-xs font-semibold text-[var(--text-secondary)] inline-flex items-center gap-1">
              <Repeat2 className="w-3 h-3" aria-hidden="true" />
              <span>Repost</span>
            </span>
          )}
          <div ref={menuContainerRef} className="relative">
            <button
              type="button"
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              aria-label={`More options for post by ${authorName}`}
              onClick={() => onToggleMenu(post.postId)}
              className="min-h-11 min-w-11 flex items-center justify-center rounded-xl text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--surface-hover)] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400"
            >
              <MoreHorizontal className="w-5 h-5" aria-hidden="true" />
            </button>

            {menuOpen && (
              <div
                role="menu"
                aria-label={`Post actions for ${authorName}`}
                className="absolute right-0 top-full mt-1 z-30 min-w-[180px] rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] shadow-lg p-1.5 space-y-0.5"
              >
                {isSelf ? (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      onCloseMenu();
                      onDeletePost(post);
                    }}
                    className="w-full min-h-11 px-3 rounded-lg text-left text-xs font-semibold text-red-700 dark:text-red-300 hover:bg-red-500/10 flex items-center gap-2 cursor-pointer"
                  >
                    <Trash2 className="w-4 h-4 shrink-0" aria-hidden="true" />
                    <span>Delete Post</span>
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        onCloseMenu();
                        onReport({
                          targetType: 'post',
                          targetId: post.postId,
                          targetUid: post.uid,
                          label: `Post by ${authorName}`,
                        });
                      }}
                      className="w-full min-h-11 px-3 rounded-lg text-left text-xs font-semibold text-[var(--text-primary)] hover:bg-[var(--surface-hover)] flex items-center gap-2 cursor-pointer"
                    >
                      <Flag className="w-4 h-4 shrink-0" aria-hidden="true" />
                      <span>Report Post</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        onCloseMenu();
                        onBlockAuthor(post.uid, authorName);
                      }}
                      className="w-full min-h-11 px-3 rounded-lg text-left text-xs font-semibold text-red-700 dark:text-red-300 hover:bg-red-500/10 flex items-center gap-2 cursor-pointer"
                    >
                      <ShieldBan className="w-4 h-4 shrink-0" aria-hidden="true" />
                      <span>Block Runner</span>
                    </button>
                  </>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {post.text && (
        <p className="text-sm font-normal text-[var(--text-primary)] leading-relaxed whitespace-pre-wrap">
          {post.text}
        </p>
      )}

      {/* Metadata Tags */}
      {(post.location || post.linkedCourse || linkedRace || linkedBadge) && (
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          {post.location && (
            <span className="px-2.5 py-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-inset)] text-[var(--text-primary)] inline-flex items-center gap-1.5">
              <MapPin className="w-3.5 h-3.5 text-red-700 dark:text-red-400 shrink-0" aria-hidden="true" />
              <span>{post.location.label}</span>
            </span>
          )}
          {post.linkedCourse && (
            <span className="px-2.5 py-1 rounded-lg border border-sky-600/30 bg-sky-500/10 text-sky-900 dark:text-sky-200 font-semibold">
              Course Snap: {post.linkedCourse.raceName} ({post.linkedCourse.distanceLabel})
            </span>
          )}
          {linkedBadge && (
            <span className="px-2.5 py-1 rounded-lg border border-amber-600/35 bg-amber-500/10 text-amber-900 dark:text-amber-200 font-semibold inline-flex items-center gap-1">
              <Award className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>{linkedBadge.name}</span>
            </span>
          )}
          {linkedRace && (
            <button
              type="button"
              disabled={!onOpenExploreRace}
              onClick={() => onOpenExploreRace?.(linkedRace.id)}
              className="min-h-9 px-2.5 rounded-lg border border-[var(--border-button)] bg-[var(--surface-inset)] text-[var(--text-primary)] font-semibold cursor-pointer"
            >
              Race: {linkedRace.name}
            </button>
          )}
        </div>
      )}

      {/* Embedded GPS Run Summary Card */}
      {runSummary && (
        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-inset)] p-3 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0 flex items-center gap-2">
              <Activity className="w-4 h-4 text-red-700 dark:text-red-400 shrink-0" aria-hidden="true" />
              <span className="font-display font-semibold text-xs sm:text-sm text-[var(--text-primary)] truncate">
                {runSummary.title || 'Recorded Run'}
              </span>
            </div>
            {runSummary.activityKind && (
              <span className="text-[11px] font-semibold uppercase tracking-wide text-[var(--text-secondary)] shrink-0">
                {runSummary.activityKind.replace(/_/g, ' ')}
              </span>
            )}
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1.5 border-t border-[var(--border-subtle)]">
            <div>
              <span className="block text-[11px] text-[var(--text-secondary)]">Distance</span>
              <span className="font-mono text-sm font-semibold tabular-nums text-[var(--text-primary)]">
                {(runSummary.distanceM / 1000).toFixed(2)} km
              </span>
            </div>
            <div>
              <span className="block text-[11px] text-[var(--text-secondary)]">Moving Time</span>
              <span className="font-mono text-sm font-semibold tabular-nums text-[var(--text-primary)]">
                {formatDuration(runSummary.movingTimeMs)}
              </span>
            </div>
            <div>
              <span className="block text-[11px] text-[var(--text-secondary)]">Avg Pace</span>
              <span className="font-mono text-sm font-semibold tabular-nums text-[var(--text-primary)]">
                {formatPace(runSummary.avgPaceSecPerKm)}
              </span>
            </div>
            {runSummary.elevationGainM > 0 && (
              <div>
                <span className="block text-[11px] text-[var(--text-secondary)]">Elevation</span>
                <span className="font-mono text-sm font-semibold tabular-nums text-[var(--text-primary)]">
                  +{Math.round(runSummary.elevationGainM)} m
                </span>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Media Gallery */}
      {safeMediaItems.length > 0 && (
        <div
          className={`grid gap-1.5 ${
            post.mediaType === 'video' || safeMediaItems.length === 1
              ? 'grid-cols-1'
              : 'grid-cols-2'
          }`}
        >
          {safeMediaItems.map((item, idx) => {
            const resolvedUrl =
              item.url || (item.storagePath ? signedUrls[item.storagePath] : '') || '';
            if (!resolvedUrl) {
              return (
                <div
                  key={`${post.postId}_${idx}`}
                  className="h-44 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-inset)] flex items-center justify-center text-xs font-mono text-[var(--text-secondary)]"
                >
                  Signed media unavailable
                </div>
              );
            }
            if (isVideoMediaItem(post.mediaType, item.mimeType)) {
              return (
                <video
                  key={`${post.postId}_${idx}`}
                  src={resolvedUrl}
                  controls
                  playsInline
                  preload="metadata"
                  className="w-full max-h-[420px] rounded-xl border border-[var(--border-default)] bg-black"
                />
              );
            }
            const photoAspectClass =
              safeMediaItems.length === 1
                ? 'aspect-[16/10] max-h-[460px]'
                : safeMediaItems.length === 3 && idx === 0
                  ? 'col-span-2 aspect-[16/9]'
                  : safeMediaItems.length >= 4
                    ? 'aspect-[4/3]'
                    : 'aspect-square';
            return (
              <img
                key={`${post.postId}_${idx}`}
                src={resolvedUrl}
                alt={`Post photo ${idx + 1} by ${authorName}`}
                loading="lazy"
                decoding="async"
                className={`w-full ${photoAspectClass} object-cover rounded-xl border border-[var(--border-default)]`}
              />
            );
          })}
        </div>
      )}

      {/* Nested Quoted Repost Card */}
      {post.repostOfPostId && (
        post.repostPreview && !post.repostPreview.unavailable ? (
          (() => {
            const preview = post.repostPreview;
            const previewAuthor = preview.authorDisplayName || 'Runner';
            const previewTime = preview.createdAt ? formatSocialPostTimestamp(preview.createdAt) : '';
            const previewThumb =
              preview.firstMediaThumbnailUrl ||
              (preview.firstMediaThumbnailPath ? signedUrls[preview.firstMediaThumbnailPath] : '') ||
              '';
            const previewRun = preview.attachedRunSummary;

            return (
              <div className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] p-3 space-y-2">
                <div className="flex items-center justify-between gap-2 text-xs">
                  {preview.uid ? (
                    <button
                      type="button"
                      onClick={() => onOpenAuthorProfile(preview.uid as string)}
                      className="font-display font-semibold text-[var(--text-primary)] hover:underline text-left truncate cursor-pointer"
                    >
                      {previewAuthor}
                    </button>
                  ) : (
                    <span className="font-display font-semibold text-[var(--text-primary)] truncate">
                      {previewAuthor}
                    </span>
                  )}
                  {previewTime && (
                    <span className="text-[var(--text-secondary)] shrink-0">{previewTime}</span>
                  )}
                </div>
                {preview.text && (
                  <p className="text-xs font-normal text-[var(--text-primary)] leading-relaxed line-clamp-4 whitespace-pre-wrap">
                    {preview.text}
                  </p>
                )}
                {previewRun && (
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs font-mono tabular-nums text-[var(--text-secondary)]">
                    <span className="font-sans font-semibold text-[var(--text-primary)]">{previewRun.title}</span>
                    <span>{(previewRun.distanceM / 1000).toFixed(2)} km</span>
                    <span>{formatDuration(previewRun.movingTimeMs)}</span>
                    <span>{formatPace(previewRun.avgPaceSecPerKm)}</span>
                  </div>
                )}
                {previewThumb && (
                  <img
                    src={previewThumb}
                    alt={`Shared post media by ${previewAuthor}`}
                    loading="lazy"
                    decoding="async"
                    className="w-full max-h-48 aspect-[16/9] object-cover rounded-lg border border-[var(--border-subtle)]"
                  />
                )}
              </div>
            );
          })()
        ) : (
          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-inset)] px-3 py-2.5 text-xs text-[var(--text-secondary)]">
            Original post is no longer available.
          </div>
        )
      )}

      {/* Engagement Summary Row */}
      <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs text-[var(--text-secondary)]">
        <div className="flex flex-wrap items-center gap-1.5 font-mono tabular-nums">
          <span>{post.kudosCount || 0} Cheers</span>
          {post.reactionCounts &&
            CHEER_OPTIONS.filter((opt) => (post.reactionCounts?.[opt.type] ?? 0) > 0).map(
              (opt) => (
                <span
                  key={opt.type}
                  className="px-1.5 py-0.5 rounded-full border border-[var(--border-subtle)] bg-[var(--surface-inset)] text-[10px] font-sans font-semibold text-[var(--text-primary)]"
                >
                  {opt.badgeText} {post.reactionCounts?.[opt.type]}
                </span>
              ),
            )}
        </div>
        <div className="flex items-center gap-3 font-mono tabular-nums">
          <button
            type="button"
            onClick={() => onToggleComments(post.postId)}
            className="hover:underline cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400 rounded px-1"
          >
            {post.commentsCount || 0} {(post.commentsCount || 0) === 1 ? 'Comment' : 'Comments'}
          </button>
          <span>{post.repostsCount || 0} {(post.repostsCount || 0) === 1 ? 'Repost' : 'Reposts'}</span>
        </div>
      </div>

      {/* Action Bar with 1-tap Kudos & Running Cheers Picker */}
      <div className={`pt-1.5 border-t border-[var(--border-subtle)] grid ${allowRepost ? 'grid-cols-3' : 'grid-cols-2'} gap-1.5 relative`}>
        <div className="relative flex items-stretch gap-1">
          <button
            type="button"
            aria-pressed={liked}
            onClick={() => onToggleKudos(post)}
            className={`min-h-11 flex-1 px-2 rounded-xl text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400 ${
              liked
                ? 'bg-red-700 text-white'
                : 'text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]'
            }`}
          >
            {post.viewerReaction === 'lakas' ? (
              <Flame className="w-4 h-4 shrink-0" aria-hidden="true" />
            ) : post.viewerReaction === 'speed' ? (
              <Zap className="w-4 h-4 shrink-0" aria-hidden="true" />
            ) : post.viewerReaction === 'climb' ? (
              <Mountain className="w-4 h-4 shrink-0" aria-hidden="true" />
            ) : (
              <Heart className="w-4 h-4 shrink-0" aria-hidden="true" />
            )}
            <span>
              {liked && post.viewerReaction
                ? CHEER_OPTIONS.find((o) => o.type === post.viewerReaction)?.badgeText || 'Kudos'
                : 'Kudos'}
            </span>
          </button>
          <button
            type="button"
            aria-expanded={cheerPickerOpen}
            aria-label="Choose running cheer"
            onClick={() => onToggleCheerPicker(post.postId)}
            className="min-h-11 px-2 rounded-xl border border-[var(--border-subtle)] text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] inline-flex items-center justify-center cursor-pointer"
          >
            <ChevronDown className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          </button>

          {cheerPickerOpen && (
            <div
              role="menu"
              aria-label="Running cheer reactions"
              className="absolute bottom-full left-0 mb-1.5 z-20 flex items-center gap-1 p-1.5 rounded-2xl border border-[var(--border-default)] bg-[var(--surface-card)] shadow-lg"
            >
              {CHEER_OPTIONS.map((opt) => (
                <button
                  key={opt.type}
                  type="button"
                  role="menuitem"
                  onClick={() => onToggleKudos(post, opt.type)}
                  className={`min-h-11 px-2.5 rounded-xl text-xs font-semibold inline-flex items-center gap-1 cursor-pointer transition-colors ${
                    post.viewerReaction === opt.type
                      ? 'bg-red-700 text-white'
                      : 'hover:bg-[var(--surface-hover)] text-[var(--text-primary)]'
                  }`}
                >
                  {opt.type === 'lakas' && <Flame className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />}
                  {opt.type === 'speed' && <Zap className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />}
                  {opt.type === 'climb' && <Mountain className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />}
                  {opt.type === 'kudos' && <Heart className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />}
                  <span>{opt.label}</span>
                </button>
              ))}
            </div>
          )}
        </div>

        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => onToggleComments(post.postId, true)}
          className={`min-h-11 px-2 rounded-xl text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400 ${
            expanded
              ? 'bg-[var(--surface-inset)] text-[var(--text-primary)]'
              : 'text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]'
          }`}
        >
          <MessageCircle className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>Comment</span>
        </button>

        {allowRepost && (
          <button
            type="button"
            onClick={() => onStartRepost(post)}
            className="min-h-11 px-2 rounded-xl text-xs font-semibold text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400"
          >
            <Repeat2 className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>Repost</span>
          </button>
        )}
      </div>

      {/* Comments Drawer */}
      {expanded && (
        <div className="pt-2.5 border-t border-[var(--border-subtle)] space-y-2.5">
          {commentsLoading ? (
            <p role="status" className="text-xs text-[var(--text-secondary)]">
              Loading comments...
            </p>
          ) : comments.length === 0 ? (
            <p className="text-xs text-[var(--text-secondary)]">
              No comments yet. Be the first to reply.
            </p>
          ) : (
            <ul className="space-y-2">
              {comments.map((cmt) => {
                const cmtAuthor = cmt.authorDisplayName || 'Runner';
                const cmtTime = formatSocialPostTimestamp(cmt.createdAt);
                return (
                  <li key={cmt.commentId} className="flex items-start gap-2 text-xs">
                    <span className="w-8 h-8 rounded-full bg-red-700/10 text-red-700 dark:bg-red-500/15 dark:text-red-300 border border-red-600/20 flex items-center justify-center text-xs font-semibold shrink-0 mt-0.5">
                      {cmtAuthor.charAt(0).toUpperCase()}
                    </span>
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="rounded-2xl bg-[var(--surface-inset)] border border-[var(--border-subtle)] px-3 py-2 inline-block max-w-full">
                        <span className="block font-semibold text-[var(--text-primary)]">
                          {cmtAuthor}
                        </span>
                        <p className="text-[var(--text-primary)] whitespace-pre-wrap break-words">
                          {cmt.text}
                        </p>
                      </div>
                      <div className="flex items-center gap-3 px-2 text-[11px] text-[var(--text-secondary)]">
                        {cmtTime && <span>{cmtTime}</span>}
                        {cmt.uid !== viewerUid && (
                          <button
                            type="button"
                            onClick={() =>
                              onReport({
                                targetType: 'comment',
                                targetId: cmt.commentId,
                                targetUid: cmt.uid,
                                label: `Comment by ${cmt.authorDisplayName || cmt.uid}`,
                              })
                            }
                            aria-label="Report comment"
                            className="font-semibold text-[var(--text-secondary)] hover:text-red-700 dark:hover:text-red-300 cursor-pointer"
                          >
                            Report
                          </button>
                        )}
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}

          {canSocial && (
            <form onSubmit={(e) => void handleLocalSubmitComment(e)} className="flex items-center gap-2 pt-0.5">
              <span className="w-8 h-8 rounded-full bg-red-700/10 text-red-700 dark:bg-red-500/15 dark:text-red-300 border border-red-600/20 flex items-center justify-center text-xs font-semibold shrink-0">
                {viewerInitial}
              </span>
              <input
                ref={commentInputRef}
                aria-label="Write a comment"
                maxLength={MAX_COMMENT_TEXT_CHARS}
                value={commentDraft}
                onChange={(e) => setCommentDraft(e.target.value)}
                placeholder="Write a comment..."
                className="flex-1 min-h-11 rounded-full border border-[var(--border-control)] bg-[var(--surface-inset)] px-4 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400"
              />
              <button
                type="submit"
                disabled={commentBusy || !commentDraft.trim()}
                className="min-h-11 px-4 rounded-full bg-red-700 hover:bg-red-600 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <Send className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>Reply</span>
              </button>
            </form>
          )}
        </div>
      )}
    </article>
  );
});

export default SocialPostCard;
