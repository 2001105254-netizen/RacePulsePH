import { Suspense, useEffect, useId, useRef, useState } from 'react';
import { Award, Flag, MapPin, MessageSquare, ShieldBan, Trophy, Users2, X } from 'lucide-react';
import { BADGE_TIER_META } from '../../lib/badges/progression';
import type { BadgeDefinition, PinnedBadgeSnapshot } from '../../lib/badges/types';
import type { LeaderboardEntry } from '../../lib/community/leaderboardClient';
import { lazyWithRetry } from '../../lib/lazyWithRetry';
import BadgeArtwork from '../badges/BadgeArtwork';
import ClubVerifiedBadge from '../clubs/ClubVerifiedBadge';
import {
  fetchSocialFeed,
  loadPublicRunnerProfile,
  toggleUserBlock,
} from '../../lib/social/client';
import type { PublicRunnerProfile, SocialPostRecord } from '../../lib/social/types';
import DialogSurface from '../ui/DialogSurface';
import { useFeedback } from '../ui/FeedbackProvider';
import { RunnerQueueSkeleton } from './RunnerMobilePrimitives';

const reportDialogLazy = lazyWithRetry(() => import('./ReportContentDialog'));
const ReportContentDialog = reportDialogLazy.Component;

export interface PublicRunnerProfileDialogProps {
  targetUid: string | null;
  viewerUid: string;
  leaderboardEntry?: LeaderboardEntry | null;
  onClose: () => void;
  onStartDm?: (targetUid: string) => void;
  onBlockedUser?: (blockedUid: string) => void;
}

function formatSecPerKm(paceSec: number): string {
  if (!Number.isFinite(paceSec) || paceSec <= 0) return '--:-- /km';
  const rounded = Math.round(paceSec);
  const mins = Math.floor(rounded / 60);
  const secs = rounded % 60;
  return `${mins}:${String(secs).padStart(2, '0')} /km`;
}

export default function PublicRunnerProfileDialog({
  targetUid,
  viewerUid,
  leaderboardEntry = null,
  onClose,
  onStartDm,
  onBlockedUser,
}: PublicRunnerProfileDialogProps) {
  const { confirm, notify } = useFeedback();
  const baseId = useId();
  const mountedRef = useRef(true);

  const [profile, setProfile] = useState<PublicRunnerProfile | null>(null);
  const [recentPosts, setRecentPosts] = useState<SocialPostRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [blocking, setBlocking] = useState(false);
  const [reportOpen, setReportOpen] = useState(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!targetUid) return;
    const isUnclaimedOfficial = targetUid.startsWith('official_');
    const isE2e = import.meta.env.DEV && viewerUid.startsWith('e2e-');
    let cancelled = false;

    if (isUnclaimedOfficial) {
      setProfile({
        uid: targetUid,
        displayName: leaderboardEntry?.displayName || 'Official Race Athlete',
        primaryClubId: leaderboardEntry?.primaryClubId ?? null,
        primaryClubName: leaderboardEntry?.primaryClubName || '',
        primaryClubVerified: Boolean(leaderboardEntry?.primaryClubVerified),
        location: leaderboardEntry?.islandGroups?.join(', ') || 'Philippines',
        updatedAt: '',
      });
      setRecentPosts([]);
      setLoading(false);
      setLoadError('');
      return;
    }

    if (isE2e) {
      void import('../../lib/clubs/e2eFixtures').then((fx) => {
        if (cancelled) return;
        setProfile(fx.buildDevPublicRunnerProfileFixture(targetUid));
        const storedPosts =
          fx.readDevSessionJson<SocialPostRecord>(fx.E2E_SOCIAL_POSTS_KEY) ??
          fx.buildDevStarterSocialPosts();
        setRecentPosts(
          storedPosts
            .filter(
              (p) =>
                p.uid === targetUid &&
                p.visibility === 'public' &&
                !p.deletedAt &&
                !p.hiddenByModeration,
            )
            .slice(0, 6),
        );
        setLoading(false);
        setLoadError('');
      });
      return () => {
        cancelled = true;
      };
    }

    setLoading(true);
    setLoadError('');
    setProfile(null);
    setRecentPosts([]);

    void Promise.all([
      loadPublicRunnerProfile(targetUid),
      fetchSocialFeed({ mode: 'discover', authorUid: targetUid, limit: 6 }).catch(() => ({
        posts: [],
        nextCursor: null,
      })),
    ])
      .then(([prof, feed]) => {
        if (cancelled) return;
        setProfile(
          prof ?? {
            uid: targetUid,
            displayName: 'Runner',
            primaryClubId: null,
            primaryClubName: '',
            updatedAt: '',
          },
        );
        setRecentPosts(feed.posts || []);
      })
      .catch((err) => {
        if (cancelled) return;
        setLoadError(err instanceof Error && err.message ? err.message : 'Unable to load runner profile.');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [targetUid, viewerUid]);

  if (!targetUid) return null;

  const isSelf = targetUid === viewerUid;
  const isUnclaimedOfficial = targetUid.startsWith('official_');
  const isE2e = import.meta.env.DEV && viewerUid.startsWith('e2e-');
  const displayName = profile?.displayName || leaderboardEntry?.displayName || 'Runner';

  const handleBlockRunner = async () => {
    if (isSelf || blocking) return;
    const ok = await confirm({
      title: `Block ${displayName}?`,
      message:
        'Blocking removes their posts, snaps, and direct messages from your views in both directions.',
      confirmLabel: 'Block Runner',
      destructive: true,
    });
    if (!ok) return;
    setBlocking(true);
    try {
      if (isE2e) {
        const fx = await import('../../lib/clubs/e2eFixtures');
        const current = fx.readDevSessionJson<string>(fx.E2E_USER_BLOCKS_KEY) ?? [];
        fx.toggleDevUserBlockFixture(current, targetUid, true);
      } else {
        await toggleUserBlock(targetUid, true);
      }
      if (!mountedRef.current) return;
      notify({
        tone: 'info',
        title: `Blocked ${displayName}`,
        message: 'You can manage blocked accounts under You -> Friends.',
      });
      onBlockedUser?.(targetUid);
      onClose();
    } catch (err) {
      if (!mountedRef.current) return;
      notify({
        tone: 'error',
        title: 'Block failed',
        message: err instanceof Error ? err.message : 'Unable to block runner.',
      });
    } finally {
      if (mountedRef.current) setBlocking(false);
    }
  };

  return (
    <>
      <DialogSurface
        variant="sheet"
        dismissOnBackdropClick={!blocking}
        maxWidthCss="34rem"
        titleId={`${baseId}-title`}
        onRequestClose={onClose}
        bodyClassName="p-4 sm:p-6 space-y-4"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <span className="w-12 h-12 rounded-full overflow-hidden bg-red-700/10 text-red-700 dark:bg-red-500/15 dark:text-red-300 border border-red-600/30 flex items-center justify-center text-base font-semibold shrink-0">
              {profile?.photoURL ? (
                <img src={profile.photoURL} alt="" className="w-full h-full object-cover" />
              ) : (
                displayName.charAt(0).toUpperCase()
              )}
            </span>
            <div className="min-w-0 space-y-0.5">
              <h2 id={`${baseId}-title`} className="font-display font-semibold text-lg text-[var(--text-primary)] truncate">
                {displayName}
              </h2>
              {profile?.username && (
                <p className="text-xs font-mono text-[var(--text-secondary)] truncate">
                  @{profile.username}
                </p>
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close runner profile"
            className="min-h-11 min-w-11 flex items-center justify-center rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] shrink-0 cursor-pointer"
          >
            <X className="w-5 h-5" aria-hidden="true" />
          </button>
        </div>

        {loading ? (
          <RunnerQueueSkeleton rows={3} label="Loading runner public profile" />
        ) : loadError ? (
          <p role="alert" className="text-xs font-semibold text-red-700 dark:text-red-400">
            {loadError}
          </p>
        ) : (
          <div className="space-y-4">
            <div className="flex flex-wrap gap-2 text-xs">
              {profile?.primaryClubName && (
                <span className="px-2.5 py-1 rounded-lg border border-[var(--border-default)] bg-[var(--surface-inset)] font-semibold text-[var(--text-primary)] inline-flex items-center gap-1.5">
                  <Users2 className="w-3.5 h-3.5 text-red-700 dark:text-red-400" aria-hidden="true" />
                  <span>{profile.primaryClubName}</span>
                  {profile.primaryClubVerified === true && <ClubVerifiedBadge variant="icon" />}
                </span>
              )}
              {profile?.location && (
                <span className="px-2.5 py-1 rounded-lg border border-[var(--border-default)] bg-[var(--surface-inset)] text-[var(--text-secondary)] inline-flex items-center gap-1.5">
                  <MapPin className="w-3.5 h-3.5 text-red-700 dark:text-red-400" aria-hidden="true" />
                  <span>{profile.location}</span>
                </span>
              )}
              {profile?.favoriteDistance && (
                <span className="px-2.5 py-1 rounded-lg border border-[var(--border-default)] bg-[var(--surface-inset)] font-mono text-[var(--text-primary)] inline-flex items-center gap-1.5">
                  <Trophy className="w-3.5 h-3.5 text-red-700 dark:text-red-400" aria-hidden="true" />
                  <span>{profile.favoriteDistance}</span>
                </span>
              )}
            </div>

            {profile?.bio && (
              <p className="text-sm font-normal text-[var(--text-secondary)] leading-relaxed">
                {profile.bio}
              </p>
            )}

            {(typeof profile?.level === 'number' || (profile?.pinnedBadges && profile.pinnedBadges.length > 0)) && (
              <section
                aria-label="Prestige and pinned trophies"
                className="rounded-2xl border border-[var(--border-default)] bg-[var(--surface-inset)] p-3.5 space-y-3"
              >
                {typeof profile?.level === 'number' && (
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]">
                      <Award className="w-4 h-4 text-red-600 dark:text-red-400 shrink-0" aria-hidden="true" />
                      <span>
                        Level {profile.level} · {profile.rankTitle || 'Pacer'}
                      </span>
                    </span>
                    <span className="text-xs font-mono tabular-nums text-[var(--text-secondary)]">
                      {(profile.totalXp ?? 0).toLocaleString('en-US')} XP · {profile.badgesCount ?? 0} trophies
                    </span>
                  </div>
                )}

                {profile?.pinnedBadges && profile.pinnedBadges.length > 0 && (
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    {profile.pinnedBadges.slice(0, 3).map((pin: PinnedBadgeSnapshot) => {
                      const tierMeta = BADGE_TIER_META[pin.tier] ?? BADGE_TIER_META.common;
                      const artBadge: BadgeDefinition = {
                        badgeId: pin.badgeId,
                        name: pin.name,
                        description: '',
                        tier: pin.tier,
                        category: 'special',
                        artworkType: pin.artworkUrl ? 'upload' : 'emblem',
                        emblemId: pin.emblemId || 'trophy-crest',
                        artworkUrl: pin.artworkUrl || '',
                        borderStyle: pin.borderStyle || 'double-crest',
                        primaryColor: pin.primaryColor || tierMeta.defaultPrimary,
                        secondaryColor: pin.secondaryColor || tierMeta.defaultSecondary,
                        animationEffect: 'none',
                        xpReward: 0,
                        rule: { type: 'welcome' },
                        hiddenUntilEarned: false,
                        status: 'active',
                        sortOrder: 0,
                        createdAt: '',
                        createdBy: 'system',
                        updatedAt: '',
                        updatedBy: 'system',
                      };
                      return (
                        <div
                          key={pin.badgeId}
                          className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-card)] px-2.5 py-2 flex items-center gap-2 min-w-0"
                        >
                          <div className="shrink-0">
                            <BadgeArtwork badge={artBadge} size="sm" />
                          </div>
                          <div className="min-w-0">
                            <p className="text-xs font-semibold text-[var(--text-primary)] truncate">
                              {pin.name}
                            </p>
                            <p className="text-[11px] text-[var(--text-secondary)] truncate">
                              {tierMeta.label}
                            </p>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            )}

            {!isSelf && !isUnclaimedOfficial && (
              <div className="flex flex-wrap items-center gap-2">
                {onStartDm && (
                  <button
                    type="button"
                    onClick={() => {
                      onStartDm(targetUid);
                      onClose();
                    }}
                    className="min-h-11 px-4 rounded-xl bg-red-700 hover:bg-red-600 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <MessageSquare className="w-4 h-4 shrink-0" aria-hidden="true" />
                    <span>Message</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setReportOpen(true)}
                  className="min-h-11 px-3.5 rounded-xl border border-[var(--border-button)] bg-[var(--surface-inset)] hover:bg-[var(--surface-hover)] text-xs font-semibold text-[var(--text-primary)] inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Flag className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>Report</span>
                </button>
                <button
                  type="button"
                  disabled={blocking}
                  onClick={() => void handleBlockRunner()}
                  className="min-h-11 px-3.5 rounded-xl border border-red-600/35 bg-red-500/10 text-xs font-semibold text-red-700 dark:text-red-300 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                >
                  <ShieldBan className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>{blocking ? 'Blocking...' : 'Block'}</span>
                </button>
              </div>
            )}

            {leaderboardEntry?.officialRaceHighlights &&
              leaderboardEntry.officialRaceHighlights.length > 0 && (
                <div className="pt-3 border-t border-[var(--border-subtle)] space-y-2.5">
                  <h3 className="text-xs font-semibold text-[var(--text-primary)]">
                    Official Verified Race Finishes ({leaderboardEntry.verifiedRaceFinishes ?? leaderboardEntry.officialRaceHighlights.length})
                  </h3>
                  <div className="space-y-2">
                    {leaderboardEntry.officialRaceHighlights.map((item) => (
                      <div
                        key={`${item.raceId}-${item.distance}-${item.finishTime}`}
                        className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-inset)] p-3 flex items-center justify-between gap-3"
                      >
                        <div className="min-w-0">
                          <p className="text-xs font-semibold text-[var(--text-primary)] truncate">
                            {item.raceName}
                          </p>
                          <p className="text-[11px] font-mono text-[var(--text-secondary)]">
                            {item.raceDate || 'Finalized'} · {item.distance}
                            {item.rank > 0 ? ` · #${item.rank} Overall` : ''}
                          </p>
                        </div>
                        <div className="text-right shrink-0">
                          <p className="text-xs font-mono font-semibold text-[var(--text-primary)]">
                            {item.finishTime || '--:--:--'}
                          </p>
                          <p className="text-[11px] font-mono text-[var(--text-secondary)]">
                            {formatSecPerKm(item.paceSecPerKm)}
                          </p>
                        </div>
                      </div>
                    ))}
                  </div>
                  {isUnclaimedOfficial && (
                    <p className="text-xs text-[var(--text-secondary)]">
                      Is this your result? Open My Passes and choose Claim Printed Bib to link official finishes to your personal RacePulsePH account.
                    </p>
                  )}
                </div>
              )}

            {!isUnclaimedOfficial && (
              <div className="pt-3 border-t border-[var(--border-subtle)] space-y-2.5">
                <h3 className="text-xs font-semibold text-[var(--text-primary)]">
                  Recent Public Updates ({recentPosts.length})
                </h3>
                {recentPosts.length === 0 ? (
                  <p className="text-xs font-normal text-[var(--text-secondary)]">
                    No public updates shared yet.
                  </p>
                ) : (
                  <div className="space-y-2">
                    {recentPosts.map((post) => (
                      <article key={post.postId} className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-inset)] p-3 space-y-1">
                        <p className="text-xs font-normal text-[var(--text-primary)] whitespace-pre-wrap">
                          {post.text || '[Media update]'}
                        </p>
                        <p className="text-xs font-mono text-[var(--text-secondary)]">
                          {String(post.createdAt || '').slice(0, 10) || 'Recently'} · {post.kudosCount || 0} kudos
                        </p>
                      </article>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </DialogSurface>

      {reportOpen && (
        <Suspense fallback={null}>
          <ReportContentDialog
            open
            actorUid={viewerUid}
            targetType="user"
            targetId={targetUid}
            targetUid={targetUid}
            targetLabel={displayName}
            onClose={() => setReportOpen(false)}
          />
        </Suspense>
      )}
    </>
  );
}
