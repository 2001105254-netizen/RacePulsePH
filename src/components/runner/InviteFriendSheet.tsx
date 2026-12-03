import { useEffect, useId, useState } from 'react';
import { collection, doc, getDoc, onSnapshot, query, setDoc, where } from 'firebase/firestore';
import { Check, Copy, Share2, UserPlus, X } from 'lucide-react';
import { db } from '../../firebase';
import { buildRaceInviteUrl } from '../../lib/runnerShell';
import type { FriendProfile, Race } from '../../types';
import DialogSurface from '../ui/DialogSurface';

interface FriendshipRecord {
  fromUid: string;
  toUid: string;
}

export interface InviteFriendSheetProps {
  open: boolean;
  race: Race | null;
  uid?: string;
  senderName?: string;
  hasUsername?: boolean;
  canInvite?: boolean;
  sharedFriends?: FriendProfile[];
  onClose: () => void;
}

export default function InviteFriendSheet({
  open,
  race,
  uid = '',
  senderName = 'A runner friend',
  hasUsername = false,
  canInvite = false,
  sharedFriends,
  onClose,
}: InviteFriendSheetProps) {
  const titleId = useId();
  const [localFriends, setLocalFriends] = useState<FriendProfile[]>([]);
  const [sendingTo, setSendingTo] = useState<string | null>(null);
  const [invitedUids, setInvitedUids] = useState<Record<string, boolean>>({});
  const [statusMessage, setStatusMessage] = useState('');
  const [statusTone, setStatusTone] = useState<'ok' | 'err'>('ok');
  const [copiedLink, setCopiedLink] = useState(false);

  const hasSharedFriends = sharedFriends !== undefined;
  const friends = hasSharedFriends ? sharedFriends : localFriends;
  const canSendInApp = Boolean(open && race && uid && canInvite && hasUsername);

  useEffect(() => {
    setSendingTo(null);
    setInvitedUids({});
    setStatusMessage('');
    setCopiedLink(false);
  }, [open, race?.id]);

  useEffect(() => {
    if (!canSendInApp || hasSharedFriends) return;
    return onSnapshot(
      query(collection(db, 'friendships'), where('members', 'array-contains', uid)),
      (snapshot) => {
        const connections: FriendshipRecord[] = [];
        snapshot.forEach((item) => connections.push(item.data() as FriendshipRecord));
        void (async () => {
          try {
            const loaded = await Promise.all(
              connections.map(async (connection) => {
                const friendUid = connection.fromUid === uid ? connection.toUid : connection.fromUid;
                const friend = await getDoc(doc(db, 'friendProfiles', friendUid));
                return friend.exists() ? (friend.data() as FriendProfile) : null;
              }),
            );
            setLocalFriends(loaded.filter((item): item is FriendProfile => item !== null));
          } catch (err) {
            console.warn('Failed to load friends for race invite:', err);
          }
        })();
      },
      (err) => console.warn('Race invite friends listener failed:', err),
    );
  }, [canSendInApp, hasSharedFriends, uid]);

  if (!open || !race) return null;

  const inviteUrl = buildRaceInviteUrl(
    race.id,
    typeof window !== 'undefined' ? window.location.origin : undefined,
  );
  const canNativeShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function';

  const handleInviteFriend = async (friend: FriendProfile) => {
    if (!uid) return;
    setSendingTo(friend.uid);
    setStatusMessage('');
    try {
      await setDoc(doc(db, 'raceInvites', `${uid}_${friend.uid}_${race.id}`), {
        fromUid: uid,
        toUid: friend.uid,
        raceId: race.id,
        raceName: race.name,
        raceDate: race.date,
        fromDisplayName: senderName,
        createdAt: new Date().toISOString(),
        status: 'pending',
      });
      setInvitedUids((prev) => ({ ...prev, [friend.uid]: true }));
      setStatusTone('ok');
      setStatusMessage(`Invite sent to ${friend.nickname || friend.displayName}.`);
    } catch (err) {
      setStatusTone('err');
      setStatusMessage(
        err instanceof Error && err.message ? err.message : 'Could not send the invite right now.',
      );
    } finally {
      setSendingTo(null);
    }
  };

  const handleCopyLink = async () => {
    setStatusMessage('');
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(inviteUrl);
        setCopiedLink(true);
        setStatusTone('ok');
        setStatusMessage('Link copied. Send it to a friend.');
        return;
      }
      setStatusTone('err');
      setStatusMessage('Copy this link: ' + inviteUrl);
    } catch {
      setStatusTone('err');
      setStatusMessage('Could not copy the link automatically.');
    }
  };

  const handleShareLink = async () => {
    if (!canNativeShare) {
      await handleCopyLink();
      return;
    }
    try {
      await navigator.share({
        title: race.name,
        text: `Join me at ${race.name} on ${race.date}`,
        url: inviteUrl,
      });
      setStatusTone('ok');
      setStatusMessage('Share sheet opened.');
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      await handleCopyLink();
    }
  };

  return (
    <DialogSurface
      variant="sheet"
      dismissOnBackdropClick
      maxWidthCss="32rem"
      titleId={titleId}
      onRequestClose={onClose}
      bodyClassName="p-4 sm:p-5 space-y-4"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs font-semibold text-red-700 dark:text-red-400">Invite a friend</p>
          <h2
            id={titleId}
            className="mt-0.5 font-display font-semibold text-base sm:text-lg text-[var(--text-primary)] truncate"
          >
            {race.name}
          </h2>
          <p className="text-xs font-mono tabular-nums text-[var(--text-secondary)]">{race.date}</p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close invite friend sheet"
          className="min-h-11 min-w-11 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] hover:bg-[var(--surface-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center justify-center shrink-0 cursor-pointer transition-colors"
        >
          <X className="w-4 h-4" aria-hidden="true" />
        </button>
      </div>

      {canSendInApp && (
        <section className="space-y-2.5" aria-label="Invite RacePulse friends">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
            Your RacePulse friends
          </h3>
          {friends.length === 0 ? (
            <p className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-inset)] p-3 text-xs text-[var(--text-secondary)]">
              Add friends in Your Profile to invite them in-app, or share the link below.
            </p>
          ) : (
            <div className="max-h-56 overflow-y-auto space-y-2 pr-0.5">
              {friends.map((friend) => {
                const alreadyInvited = Boolean(invitedUids[friend.uid]);
                const isSending = sendingTo === friend.uid;
                return (
                  <div
                    key={friend.uid}
                    className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] px-3 py-2"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-xs font-semibold text-[var(--text-primary)]">
                        {friend.nickname || friend.displayName}
                      </p>
                      <p className="truncate font-mono text-xs text-[var(--text-secondary)]">
                        @{friend.username}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleInviteFriend(friend)}
                      disabled={isSending || alreadyInvited}
                      className={`min-h-11 px-3.5 rounded-xl text-xs font-semibold inline-flex items-center justify-center gap-1.5 shrink-0 cursor-pointer transition-colors disabled:cursor-default ${
                        alreadyInvited
                          ? 'border border-emerald-600/35 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300'
                          : 'bg-red-700 hover:bg-red-600 text-white disabled:opacity-60'
                      }`}
                    >
                      {alreadyInvited ? (
                        <>
                          <Check className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>Invited</span>
                        </>
                      ) : (
                        <>
                          <UserPlus className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>{isSending ? 'Sending...' : 'Invite'}</span>
                        </>
                      )}
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      <section
        className="rounded-2xl border border-[var(--border-default)] bg-[var(--surface-inset)] p-3.5 space-y-2.5"
        aria-label="Share event link"
      >
        <p className="text-xs text-[var(--text-secondary)]">
          Send this event link so your friend can open it directly and sign up.
        </p>
        <div className="flex flex-wrap items-center gap-2">
          {canNativeShare && (
            <button
              type="button"
              onClick={() => void handleShareLink()}
              className="min-h-11 flex-1 px-4 rounded-xl bg-red-700 hover:bg-red-600 text-white text-xs font-semibold inline-flex items-center justify-center gap-2 cursor-pointer transition-colors"
            >
              <Share2 className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>Share invite link</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => void handleCopyLink()}
            className={`min-h-11 flex-1 px-4 rounded-xl text-xs font-semibold inline-flex items-center justify-center gap-2 cursor-pointer transition-colors ${
              canNativeShare
                ? 'border border-[var(--border-button)] bg-[var(--surface-card)] hover:bg-[var(--surface-hover)] text-[var(--text-primary)]'
                : 'bg-red-700 hover:bg-red-600 text-white'
            }`}
          >
            {copiedLink ? (
              <Check className="w-4 h-4 shrink-0" aria-hidden="true" />
            ) : (
              <Copy className="w-4 h-4 shrink-0" aria-hidden="true" />
            )}
            <span>{copiedLink ? 'Link copied' : 'Copy invite link'}</span>
          </button>
        </div>
      </section>

      {statusMessage && (
        <p
          role="status"
          aria-live="polite"
          className={`text-xs font-semibold ${
            statusTone === 'ok'
              ? 'text-emerald-700 dark:text-emerald-400'
              : 'text-red-700 dark:text-red-400'
          }`}
        >
          {statusMessage}
        </p>
      )}
    </DialogSurface>
  );
}
