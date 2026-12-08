import { Suspense, useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react';
import { X } from 'lucide-react';
import type { BadgeDefinition } from '../../lib/badges/types';
import { lazyWithRetry } from '../../lib/lazyWithRetry';
import { createCommunityRequestId } from '../../lib/runs/communityRunsClient';
import {
  createPostComment,
  deleteSocialPost,
  fetchPostComments,
  fetchSocialFeed,
  repostSocialPost,
  signMediaPaths,
  togglePostKudos,
  toggleUserBlock,
} from '../../lib/social/client';
import { getSocialFeedCache } from '../../lib/social/feedCache';
import {
  applyBlockedUserToPosts,
  canRepostSocialPost,
  collectUnsignedMediaPaths,
  extractLikedPostIdsFromPosts,
} from '../../lib/social/feedHelpers';
import type {
  CheerReactionType,
  SocialCommentRecord,
  SocialPostRecord,
} from '../../lib/social/types';
import type { Race, UserProfile } from '../../types';
import DialogSurface from '../ui/DialogSurface';
import { useFeedback } from '../ui/FeedbackProvider';
import { RunnerQueueSkeleton } from './RunnerMobilePrimitives';
import SocialPostCard, { type SocialPostReportTarget } from './SocialPostCard';

const reportDialogLazy = lazyWithRetry(() => import('./ReportContentDialog'));
const ReportContentDialog = reportDialogLazy.Component;

const EMPTY_COMMENTS: readonly SocialCommentRecord[] = [];

async function loadDevSocialFixtures() {
  return import('../../lib/clubs/e2eFixtures');
}

export interface RunnerSocialFeedPanelProps {
  mode: 'discover' | 'following';
  profile: UserProfile;
  canSocial: boolean;
  races: Race[];
  badgeCatalog: BadgeDefinition[];
  refreshNonce?: number;
  incomingNewPost?: SocialPostRecord | null;
  blockedAuthorUids?: ReadonlySet<string>;
  onOpenAuthorProfile: (uid: string) => void;
  onOpenExploreRace?: (raceId: string) => void;
  onBlockedUser?: (blockedUid: string) => void;
}

export default function RunnerSocialFeedPanel({
  mode,
  profile,
  canSocial,
  races,
  badgeCatalog,
  refreshNonce = 0,
  incomingNewPost,
  blockedAuthorUids,
  onOpenAuthorProfile,
  onOpenExploreRace,
  onBlockedUser,
}: RunnerSocialFeedPanelProps) {
  const { confirm, notify } = useFeedback();
  const baseId = useId();
  const mountedRef = useRef(true);
  const lastRefreshNonceRef = useRef(refreshNonce);
  const isE2e = import.meta.env.DEV && profile.uid.startsWith('e2e-');

  const initialCacheEntry = !isE2e ? getSocialFeedCache().getEntry(profile.uid, mode) : null;

  const [posts, setPosts] = useState<SocialPostRecord[]>(() => initialCacheEntry?.posts ?? []);
  const [nextCursor, setNextCursor] = useState<string | null>(() => initialCacheEntry?.nextCursor ?? null);
  const [loading, setLoading] = useState<boolean>(() => !initialCacheEntry);
  const [loadingMore, setLoadingMore] = useState(false);
  const [feedError, setFeedError] = useState('');

  const [likedPostIds, setLikedPostIds] = useState<Set<string>>(() =>
    initialCacheEntry ? extractLikedPostIdsFromPosts(initialCacheEntry.posts) : new Set(),
  );
  const [openCheerPostId, setOpenCheerPostId] = useState<string | null>(null);
  const [signedUrls, setSignedUrls] = useState<Record<string, string>>(
    () => initialCacheEntry?.signedUrls ?? {},
  );
  const signedUrlsRef = useRef<Record<string, string>>(signedUrls);
  signedUrlsRef.current = signedUrls;

  const [openMenuPostId, setOpenMenuPostId] = useState<string | null>(null);
  const [expandedPostIds, setExpandedPostIds] = useState<Set<string>>(() => new Set());
  const [commentsByPost, setCommentsByPost] = useState<Record<string, SocialCommentRecord[]>>({});
  const [commentsLoading, setCommentsLoading] = useState<Record<string, boolean>>({});
  const [commentBusyPostId, setCommentBusyPostId] = useState<string | null>(null);
  const [focusCommentByPost, setFocusCommentByPost] = useState<Record<string, number>>({});

  const [repostSource, setRepostSource] = useState<SocialPostRecord | null>(null);
  const [repostNote, setRepostNote] = useState('');
  const [reposting, setReposting] = useState(false);
  const [reportTarget, setReportTarget] = useState<SocialPostReportTarget | null>(null);

  const postsRef = useRef(posts);
  postsRef.current = posts;
  const likedPostIdsRef = useRef(likedPostIds);
  likedPostIdsRef.current = likedPostIds;
  const expandedPostIdsRef = useRef(expandedPostIds);
  expandedPostIdsRef.current = expandedPostIds;
  const commentBusyPostIdRef = useRef(commentBusyPostId);
  commentBusyPostIdRef.current = commentBusyPostId;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const raceById = useMemo(() => new Map(races.map((r) => [r.id, r])), [races]);
  const badgeById = useMemo(
    () => new Map(badgeCatalog.map((b) => [b.badgeId, b])),
    [badgeCatalog],
  );

  const resolvePrivateMedia = useCallback(
    async (
      items: readonly SocialPostRecord[],
      alreadySigned?: Record<string, string>,
    ) => {
      if (isE2e) return;
      const known = alreadySigned
        ? { ...signedUrlsRef.current, ...alreadySigned }
        : signedUrlsRef.current;
      const unsignedPaths = collectUnsignedMediaPaths(items, []).filter((p) => !known[p]);
      if (unsignedPaths.length === 0) return;
      try {
        const res = await signMediaPaths(unsignedPaths);
        if (!mountedRef.current) return;
        setSignedUrls((prev) => ({ ...prev, ...res.signedUrls }));
        getSocialFeedCache().mergeSignedUrls(profile.uid, mode, res.signedUrls);
      } catch (err) {
        console.warn('[RunnerSocialFeedPanel] signMediaPaths failed:', err);
      }
    },
    [isE2e, mode, profile.uid],
  );

  useEffect(() => {
    const manualRefresh = refreshNonce !== lastRefreshNonceRef.current;
    lastRefreshNonceRef.current = refreshNonce;

    if (isE2e) {
      let cancelled = false;
      void loadDevSocialFixtures().then((fx) => {
        if (cancelled) return;
        const storedPosts = fx.readDevSessionJson<SocialPostRecord>(fx.E2E_SOCIAL_POSTS_KEY);
        const initial = storedPosts ?? fx.buildDevStarterSocialPosts();
        if (!storedPosts) fx.writeDevSessionJson(fx.E2E_SOCIAL_POSTS_KEY, initial);
        const blocked = new Set(fx.readDevSessionJson<string>(fx.E2E_USER_BLOCKS_KEY) ?? []);
        const filtered = initial.filter((p) => {
          if (p.deletedAt || p.hiddenByModeration) return false;
          if (blocked.has(p.uid)) return false;
          return mode === 'discover' ? p.visibility === 'public' : true;
        });
        setPosts(filtered);
        setNextCursor(null);
        setLoading(false);
        setFeedError('');
        setLikedPostIds(new Set(fx.readDevSessionJson<string>(fx.E2E_SOCIAL_KUDOS_KEY) ?? []));
      });
      return () => {
        cancelled = true;
      };
    }

    if (!canSocial) {
      setPosts([]);
      setLoading(false);
      return;
    }

    const cache = getSocialFeedCache();
    const cached = cache.getEntry(profile.uid, mode);
    if (cached) {
      setPosts(cached.posts);
      setNextCursor(cached.nextCursor);
      setLikedPostIds(extractLikedPostIdsFromPosts(cached.posts));
      if (Object.keys(cached.signedUrls).length > 0) {
        setSignedUrls((prev) => ({ ...prev, ...cached.signedUrls }));
      }
      setLoading(false);
      setFeedError('');
      if (!manualRefresh && cache.isFresh(profile.uid, mode)) {
        void resolvePrivateMedia(cached.posts, cached.signedUrls);
        return;
      }
    } else {
      setLoading(true);
      setFeedError('');
    }

    let cancelled = false;
    void cache
      .loadFeed(profile.uid, mode, () => fetchSocialFeed({ mode, limit: 15 }))
      .then((res) => {
        if (cancelled) return;
        const nextPosts = res.posts || [];
        setPosts(nextPosts);
        setNextCursor(res.nextCursor ?? null);
        setLikedPostIds(extractLikedPostIdsFromPosts(nextPosts));
        setFeedError('');
        if (res.signedUrls && Object.keys(res.signedUrls).length > 0) {
          setSignedUrls((prev) => ({ ...prev, ...res.signedUrls }));
        }
        void resolvePrivateMedia(nextPosts, res.signedUrls);
      })
      .catch((err) => {
        if (cancelled) return;
        if (!cached) {
          setFeedError(
            err instanceof Error && err.message ? err.message : 'Unable to load community feed.',
          );
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [mode, profile.uid, canSocial, isE2e, resolvePrivateMedia, refreshNonce]);

  useEffect(() => {
    if (!incomingNewPost) return;
    if (!isE2e) {
      getSocialFeedCache().prependPost(profile.uid, incomingNewPost);
    }
    if (mode === 'discover' && incomingNewPost.visibility !== 'public') return;
    setPosts((prev) => [
      incomingNewPost,
      ...prev.filter((p) => p.postId !== incomingNewPost.postId),
    ]);
    void resolvePrivateMedia([incomingNewPost]);
  }, [incomingNewPost, isE2e, mode, profile.uid, resolvePrivateMedia]);

  useEffect(() => {
    if (!blockedAuthorUids || blockedAuthorUids.size === 0) return;
    if (!isE2e) {
      const cache = getSocialFeedCache();
      for (const uid of blockedAuthorUids) {
        cache.removeBlockedAuthor(profile.uid, uid);
      }
    }
    setPosts((prev) => {
      let next = prev;
      for (const uid of blockedAuthorUids) {
        next = applyBlockedUserToPosts(next, uid);
      }
      return next;
    });
  }, [blockedAuthorUids, isE2e, profile.uid]);

  const handleLoadMore = async () => {
    if (!nextCursor || loadingMore || isE2e) return;
    setLoadingMore(true);
    try {
      const res = await fetchSocialFeed({ mode, limit: 15, cursor: nextCursor });
      if (!mountedRef.current) return;
      const incoming = res.posts || [];
      getSocialFeedCache().appendPage(profile.uid, mode, res);
      setPosts((prev) => {
        const seen = new Set(prev.map((p) => p.postId));
        return [...prev, ...incoming.filter((p) => !seen.has(p.postId))];
      });
      const incomingLiked = extractLikedPostIdsFromPosts(incoming);
      if (incomingLiked.size > 0) {
        setLikedPostIds((prev) => new Set([...prev, ...incomingLiked]));
      }
      setNextCursor(res.nextCursor ?? null);
      if (res.signedUrls && Object.keys(res.signedUrls).length > 0) {
        setSignedUrls((prev) => ({ ...prev, ...res.signedUrls }));
      }
      void resolvePrivateMedia(incoming, res.signedUrls);
    } catch (err) {
      if (!mountedRef.current) return;
      notify({
        tone: 'error',
        title: 'Failed to load more posts',
        message: err instanceof Error ? err.message : 'Try again shortly.',
      });
    } finally {
      if (mountedRef.current) setLoadingMore(false);
    }
  };

  const handleToggleKudos = useCallback(
    async (post: SocialPostRecord, reactionType?: CheerReactionType) => {
      if (!canSocial) return;
      setOpenCheerPostId(null);
      const currentLiked = likedPostIdsRef.current;
      const wasLiked = currentLiked.has(post.postId);
      const prevReaction = post.viewerReaction || (wasLiked ? 'kudos' : null);
      const isSwitch = Boolean(wasLiked && reactionType && prevReaction && prevReaction !== reactionType);
      const optimisticDelta = isSwitch ? 0 : wasLiked ? -1 : 1;
      const nextReaction = isSwitch
        ? reactionType!
        : wasLiked
          ? null
          : reactionType || 'kudos';

      setLikedPostIds((prev) => {
        const next = new Set(prev);
        if (isSwitch || !wasLiked) next.add(post.postId);
        else next.delete(post.postId);
        return next;
      });
      setPosts((prev) =>
        prev.map((p) =>
          p.postId === post.postId
            ? {
                ...p,
                kudosCount: Math.max(0, (p.kudosCount || 0) + optimisticDelta),
                viewerReaction: nextReaction,
              }
            : p,
        ),
      );

      try {
        if (isE2e) {
          const fx = await loadDevSocialFixtures();
          const stored = fx.readDevSessionJson<SocialPostRecord>(fx.E2E_SOCIAL_POSTS_KEY) ?? postsRef.current;
          const out = fx.toggleDevKudosFixture(
            stored,
            currentLiked,
            post.postId,
            reactionType || 'kudos',
            Boolean(reactionType),
          );
          setLikedPostIds(out.likedPostIds);
          setPosts(out.posts);
          return;
        }
        const res = await togglePostKudos(
          post.postId,
          reactionType ? { reactionType } : undefined,
        );
        if (!mountedRef.current) return;
        const resolvedReaction = res.reactionType ?? (res.liked ? 'kudos' : null);
        const applyResult = (p: SocialPostRecord): SocialPostRecord => ({
          ...p,
          kudosCount: res.kudosCount,
          viewerReaction: resolvedReaction,
          ...(res.reactionCounts ? { reactionCounts: res.reactionCounts } : {}),
        });
        setPosts((prev) => prev.map((p) => (p.postId === post.postId ? applyResult(p) : p)));
        getSocialFeedCache().updatePost(profile.uid, post.postId, applyResult);
        setLikedPostIds((prev) => {
          const next = new Set(prev);
          if (res.liked) next.add(post.postId);
          else next.delete(post.postId);
          return next;
        });
      } catch (err) {
        if (!mountedRef.current) return;
        setLikedPostIds((prev) => {
          const next = new Set(prev);
          if (wasLiked) next.add(post.postId);
          else next.delete(post.postId);
          return next;
        });
        setPosts((prev) => prev.map((p) => (p.postId === post.postId ? post : p)));
        notify({
          tone: 'error',
          title: 'Cheer failed',
          message: err instanceof Error ? err.message : 'Unable to update reaction.',
        });
      }
    },
    [canSocial, isE2e, notify, profile.uid],
  );

  const handleToggleComments = useCallback(
    async (postId: string, focusReply = false) => {
      const isExpanded = expandedPostIdsRef.current.has(postId);
      setExpandedPostIds((prev) => {
        const next = new Set(prev);
        if (isExpanded) next.delete(postId);
        else next.add(postId);
        return next;
      });
      if (isExpanded) return;

      if (focusReply) {
        setFocusCommentByPost((prev) => ({ ...prev, [postId]: (prev[postId] || 0) + 1 }));
      }

      if (isE2e) {
        const fx = await loadDevSocialFixtures();
        const stored = fx.readDevSessionJson<SocialCommentRecord>(fx.E2E_SOCIAL_COMMENTS_KEY) ?? [];
        setCommentsByPost((prev) => ({
          ...prev,
          [postId]: stored.filter((c) => c.postId === postId && !c.deletedAt && !c.hiddenByModeration),
        }));
        return;
      }

      const cachedComments = getSocialFeedCache().getComments(profile.uid, postId);
      if (cachedComments) {
        setCommentsByPost((prev) => ({ ...prev, [postId]: cachedComments }));
        return;
      }

      setCommentsLoading((prev) => ({ ...prev, [postId]: true }));
      try {
        const res = await fetchPostComments(postId, 50);
        if (!mountedRef.current) return;
        const comments = res.comments || [];
        getSocialFeedCache().setComments(profile.uid, postId, comments);
        setCommentsByPost((prev) => ({ ...prev, [postId]: comments }));
      } catch (err) {
        if (!mountedRef.current) return;
        notify({
          tone: 'error',
          title: 'Comments unavailable',
          message: err instanceof Error ? err.message : 'Unable to load comments.',
        });
      } finally {
        if (mountedRef.current) setCommentsLoading((prev) => ({ ...prev, [postId]: false }));
      }
    },
    [isE2e, notify, profile.uid],
  );

  const handleSubmitComment = useCallback(
    async (post: SocialPostRecord, rawText: string): Promise<boolean> => {
      const raw = rawText.trim();
      if (!raw || commentBusyPostIdRef.current) return false;
      setCommentBusyPostId(post.postId);
      try {
        const commentId = `cmt_${createCommunityRequestId().replace(/-/g, '').slice(0, 20)}`;
        if (isE2e) {
          const fx = await loadDevSocialFixtures();
          const allCmts = fx.readDevSessionJson<SocialCommentRecord>(fx.E2E_SOCIAL_COMMENTS_KEY) ?? [];
          const allPosts = fx.readDevSessionJson<SocialPostRecord>(fx.E2E_SOCIAL_POSTS_KEY) ?? postsRef.current;
          const out = fx.createDevCommentFixture(allCmts, allPosts, {
            commentId,
            postId: post.postId,
            uid: profile.uid,
            displayName: profile.nickname || profile.displayName || 'Runner',
            username: profile.username,
            text: raw,
          });
          setCommentsByPost((prev) => ({
            ...prev,
            [post.postId]: out.comments.filter((c) => c.postId === post.postId),
          }));
          setPosts((prev) =>
            prev.map((p) => (p.postId === post.postId ? { ...p, commentsCount: p.commentsCount + 1 } : p)),
          );
        } else {
          const res = await createPostComment({ commentId, postId: post.postId, text: raw });
          if (!mountedRef.current) return false;
          getSocialFeedCache().appendComment(profile.uid, post.postId, res.comment);
          getSocialFeedCache().updatePost(profile.uid, post.postId, (p) => ({
            ...p,
            commentsCount: res.commentsCount,
          }));
          setCommentsByPost((prev) => ({
            ...prev,
            [post.postId]: [...(prev[post.postId] || []), res.comment],
          }));
          setPosts((prev) =>
            prev.map((p) => (p.postId === post.postId ? { ...p, commentsCount: res.commentsCount } : p)),
          );
        }
        return true;
      } catch (err) {
        if (!mountedRef.current) return false;
        notify({
          tone: 'error',
          title: 'Comment failed',
          message: err instanceof Error ? err.message : 'Unable to post comment.',
        });
        return false;
      } finally {
        if (mountedRef.current) setCommentBusyPostId(null);
      }
    },
    [isE2e, notify, profile.displayName, profile.nickname, profile.uid, profile.username],
  );

  const handleSubmitRepost = async (event: FormEvent) => {
    event.preventDefault();
    if (!repostSource || !canRepostSocialPost(repostSource) || reposting) return;
    setReposting(true);
    try {
      const newPostId = `rep_${createCommunityRequestId().replace(/-/g, '').slice(0, 20)}`;
      let created: SocialPostRecord;
      if (isE2e) {
        const fx = await loadDevSocialFixtures();
        const stored = fx.readDevSessionJson<SocialPostRecord>(fx.E2E_SOCIAL_POSTS_KEY);
        const existing =
          stored && stored.some((p) => p.postId === repostSource.postId)
            ? stored
            : [repostSource, ...(stored ?? posts).filter((p) => p.postId !== repostSource.postId)];
        const updated = fx.createDevSocialPostFixture(existing, {
          postId: newPostId,
          uid: profile.uid,
          displayName: profile.nickname || profile.displayName || 'Runner',
          username: profile.username,
          visibility: 'public',
          text: repostNote.trim(),
          repostOfPostId: repostSource.postId,
        });
        created = updated[0];
      } else {
        const res = await repostSocialPost({
          postId: newPostId,
          sourcePostId: repostSource.postId,
          text: repostNote.trim() || undefined,
          visibility: 'public',
        });
        created = res.post;
        getSocialFeedCache().updatePost(profile.uid, repostSource.postId, (p) => ({
          ...p,
          repostsCount: (p.repostsCount || 0) + 1,
        }));
        getSocialFeedCache().prependPost(profile.uid, created);
      }
      if (!mountedRef.current) return;
      setPosts((prev) => [
        created,
        ...prev.map((p) =>
          p.postId === repostSource.postId ? { ...p, repostsCount: (p.repostsCount || 0) + 1 } : p,
        ),
      ]);
      setRepostSource(null);
      setRepostNote('');
      notify({ tone: 'success', title: 'Reposted to Discover feed' });
    } catch (err) {
      if (!mountedRef.current) return;
      notify({
        tone: 'error',
        title: 'Repost failed',
        message: err instanceof Error ? err.message : 'Unable to repost update.',
      });
    } finally {
      if (mountedRef.current) setReposting(false);
    }
  };

  const handleDeletePost = useCallback(
    async (post: SocialPostRecord) => {
      const ok = await confirm({
        title: 'Delete your post?',
        message: 'This post and any linked Route Snap will be permanently removed.',
        confirmLabel: 'Delete Post',
        destructive: true,
      });
      if (!ok) return;
      try {
        if (isE2e) {
          const fx = await loadDevSocialFixtures();
          const existing = fx.readDevSessionJson<SocialPostRecord>(fx.E2E_SOCIAL_POSTS_KEY) ?? postsRef.current;
          const next = existing.filter((p) => p.postId !== post.postId);
          fx.writeDevSessionJson(fx.E2E_SOCIAL_POSTS_KEY, next);
        } else {
          await deleteSocialPost(post.postId);
          getSocialFeedCache().removePost(profile.uid, post.postId);
        }
        if (!mountedRef.current) return;
        setPosts((prev) => prev.filter((p) => p.postId !== post.postId));
        notify({ tone: 'info', title: 'Post deleted' });
      } catch (err) {
        if (!mountedRef.current) return;
        notify({
          tone: 'error',
          title: 'Delete failed',
          message: err instanceof Error ? err.message : 'Unable to delete post.',
        });
      }
    },
    [confirm, isE2e, notify, profile.uid],
  );

  const handleBlockAuthor = useCallback(
    async (authorUid: string, authorName: string) => {
      if (authorUid === profile.uid) return;
      const ok = await confirm({
        title: `Block ${authorName}?`,
        message: 'Their posts, route snaps, comments, and messages will be hidden immediately.',
        confirmLabel: 'Block Runner',
        destructive: true,
      });
      if (!ok) return;
      try {
        if (isE2e) {
          const fx = await loadDevSocialFixtures();
          const current = fx.readDevSessionJson<string>(fx.E2E_USER_BLOCKS_KEY) ?? [];
          fx.toggleDevUserBlockFixture(current, authorUid, true);
        } else {
          await toggleUserBlock(authorUid, true);
          getSocialFeedCache().removeBlockedAuthor(profile.uid, authorUid);
        }
        if (!mountedRef.current) return;
        setPosts((prev) => applyBlockedUserToPosts(prev, authorUid));
        onBlockedUser?.(authorUid);
        notify({ tone: 'info', title: `Blocked ${authorName}` });
      } catch (err) {
        if (!mountedRef.current) return;
        notify({
          tone: 'error',
          title: 'Block failed',
          message: err instanceof Error ? err.message : 'Unable to block runner.',
        });
      }
    },
    [confirm, isE2e, notify, onBlockedUser, profile.uid],
  );

  const handleToggleMenu = useCallback((postId: string) => {
    setOpenMenuPostId((prev) => (prev === postId ? null : postId));
  }, []);

  const handleCloseMenu = useCallback(() => {
    setOpenMenuPostId(null);
  }, []);

  const handleToggleCheerPicker = useCallback((postId: string) => {
    setOpenCheerPostId((prev) => (prev === postId ? null : postId));
  }, []);

  const handleStartRepost = useCallback((post: SocialPostRecord) => {
    setRepostSource(post);
    setRepostNote('');
  }, []);

  if (loading) {
    return <RunnerQueueSkeleton rows={3} label="Loading community runner feed" />;
  }

  if (feedError) {
    return (
      <div role="alert" className="rounded-2xl border border-red-600/35 bg-red-500/10 p-4 text-xs font-semibold text-red-700 dark:text-red-300">
        {feedError}
      </div>
    );
  }

  if (posts.length === 0) {
    return (
      <div className="rounded-2xl border border-[var(--border-default)] bg-[var(--surface-card)] p-5 text-center space-y-1.5">
        <p className="font-display font-semibold text-sm text-[var(--text-primary)]">
          {mode === 'discover' ? 'No community posts in Discover yet' : 'No friend circle posts yet'}
        </p>
        <p className="text-xs font-normal text-[var(--text-secondary)]">
          {mode === 'discover'
            ? 'Share your morning run, race recap, or route snap with New Post above.'
            : 'Posts from you, your accepted friends, and your close friends circle appear here.'}
        </p>
      </div>
    );
  }

  const viewerInitial = (profile.nickname || profile.displayName || 'R').trim().charAt(0).toUpperCase() || 'R';

  return (
    <div className="space-y-3">
      {posts.map((post) => (
        <SocialPostCard
          key={post.postId}
          post={post}
          viewerUid={profile.uid}
          viewerInitial={viewerInitial}
          canSocial={canSocial}
          liked={likedPostIds.has(post.postId)}
          expanded={expandedPostIds.has(post.postId)}
          menuOpen={openMenuPostId === post.postId}
          cheerPickerOpen={openCheerPostId === post.postId}
          commentsLoading={Boolean(commentsLoading[post.postId])}
          commentBusy={commentBusyPostId === post.postId}
          comments={commentsByPost[post.postId] ?? EMPTY_COMMENTS}
          linkedRace={post.attachedRaceId ? raceById.get(post.attachedRaceId) : undefined}
          linkedBadge={post.attachedBadgeId ? badgeById.get(post.attachedBadgeId) : undefined}
          signedUrls={signedUrls}
          onOpenAuthorProfile={onOpenAuthorProfile}
          onOpenExploreRace={onOpenExploreRace}
          onToggleMenu={handleToggleMenu}
          onCloseMenu={handleCloseMenu}
          onToggleCheerPicker={handleToggleCheerPicker}
          onToggleKudos={handleToggleKudos}
          onToggleComments={handleToggleComments}
          onSubmitComment={handleSubmitComment}
          onStartRepost={handleStartRepost}
          onDeletePost={handleDeletePost}
          onBlockAuthor={handleBlockAuthor}
          onReport={setReportTarget}
          focusCommentNonce={focusCommentByPost[post.postId] ?? 0}
        />
      ))}

      {nextCursor && (
        <div className="flex justify-center pt-1">
          <button
            type="button"
            disabled={loadingMore}
            onClick={() => void handleLoadMore()}
            className="min-h-11 px-4 rounded-xl border border-[var(--border-button)] bg-[var(--surface-card)] hover:bg-[var(--surface-hover)] text-xs font-semibold text-[var(--text-primary)] cursor-pointer disabled:opacity-60"
          >
            {loadingMore ? 'Loading more...' : 'Load More Posts'}
          </button>
        </div>
      )}

      {/* Repost Sheet */}
      {repostSource && (
        <DialogSurface
          variant="sheet"
          dismissOnBackdropClick={!reposting}
          maxWidthCss="30rem"
          titleId={`${baseId}-repost-title`}
          onRequestClose={() => {
            if (!reposting) setRepostSource(null);
          }}
          bodyClassName="p-4 sm:p-6 space-y-4"
        >
          <div className="flex items-start justify-between gap-3">
            <h2 id={`${baseId}-repost-title`} className="font-display font-semibold text-lg text-[var(--text-primary)]">
              Repost Public Update
            </h2>
            <button
              type="button"
              onClick={() => setRepostSource(null)}
              aria-label="Close repost modal"
              className="min-h-11 min-w-11 flex items-center justify-center rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] text-[var(--text-secondary)] cursor-pointer"
            >
              <X className="w-5 h-5" aria-hidden="true" />
            </button>
          </div>
          <p className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-inset)] p-3 text-xs text-[var(--text-secondary)] line-clamp-3">
            {repostSource.text || '[Media post]'}
          </p>
          <form onSubmit={handleSubmitRepost} className="space-y-3">
            <textarea
              aria-label="Optional repost quote"
              rows={2}
              maxLength={300}
              value={repostNote}
              onChange={(e) => setRepostNote(e.target.value)}
              placeholder="Add an optional quote or leave blank for a direct repost"
              className="w-full rounded-xl border border-[var(--border-control)] bg-[var(--surface-inset)] p-3 text-sm text-[var(--text-primary)]"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setRepostSource(null)}
                className="min-h-11 px-4 rounded-xl border border-[var(--border-button)] bg-[var(--surface-inset)] text-xs font-semibold text-[var(--text-primary)] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={reposting}
                className="min-h-11 px-4 rounded-xl bg-red-700 hover:bg-red-600 text-white text-xs font-semibold cursor-pointer disabled:opacity-60"
              >
                {reposting ? 'Posting...' : 'Confirm Repost'}
              </button>
            </div>
          </form>
        </DialogSurface>
      )}

      {reportTarget && (
        <Suspense fallback={null}>
          <ReportContentDialog
            open
            actorUid={profile.uid}
            targetType={reportTarget.targetType}
            targetId={reportTarget.targetId}
            targetUid={reportTarget.targetUid}
            targetLabel={reportTarget.label}
            onClose={() => setReportTarget(null)}
          />
        </Suspense>
      )}
    </div>
  );
}
