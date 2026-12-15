import React, { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { collection, doc, getDoc, onSnapshot, query, runTransaction, setDoc, updateDoc, where } from 'firebase/firestore';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Award,
  Calendar,
  Check,
  CheckCircle2,
  CheckSquare,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  Coins,
  ExternalLink,
  Flag,
  Hash,
  HeartPulse,
  HelpCircle,
  LayoutGrid,
  MapPin,
  Maximize2,
  PackageCheck,
  Phone,
  QrCode,
  RefreshCw,
  Search,
  ShieldCheck,
  Tag,
  Trophy,
  User,
  UserPlus,
  Users2,
  X,
} from 'lucide-react';
import { db } from '../../firebase';
import { useAccess } from '../../lib/access';
import { isClientNavigationClick } from '../../lib/appRouting';
import { buildRaceFrameDefaultCaption } from '../../lib/frames/frameCompose';
import type { LegalDocKey } from '../../lib/legalConfig';
import {
  createManualCouponRegistration,
  createPayMongoCheckout,
  getPaymentStatus,
  PaymentRequestError,
  PaymentStatusResponse,
  previewDistanceCoupon,
  type CouponPreviewResponse,
} from '../../lib/payments';
import { parsePaymentReturnParams, stripPaymentReturnParamsFromUrl } from '../../lib/paymentReturn';
import { normalizeCouponCode } from '../../lib/coupons';
import { buildHumanFormSignals } from '../../lib/botProtection';
import { computeBackoffMs } from '../../lib/resilientFetch';
import TurnstileChallenge from '../TurnstileChallenge';
import { entryCategoryLabels, entryMemberCount, raceEntryCategories, runnerEntryCategory } from '../../lib/raceEntry';
import {
  buildRunnerProfileUpdatePatch,
  getRaceRegistrationRedirectUrl,
  isRaceRegistrationOpen,
  openExternalRegistrationUrl,
} from '../../lib/raceRegistration';
import { isMysteryRace, isTestRace } from '../../lib/raceModes';
import {
  formatFullName,
  isValidMiddleInitialInput,
  normalizeMiddleInitial,
  splitLegacyFullName,
  validatePersonNameParts,
  type PersonNameParts,
} from '../../lib/personName';
import { FriendProfile, Gender, Race, RaceEntryCategory, RunnerProfile } from '../../types';
import { useAndroidBackHandler } from '../../lib/capacitorAndroid';
import RaceFramesCard from '../frames/RaceFramesCard';
import EventCourseRunnerPanel from '../routes/LazyEventCourseRunnerPanel';
import DialogSurface from '../ui/DialogSurface';
import { Select } from '../ui/Select';
import InviteFriendSheet from './InviteFriendSheet';
import {
  RunnerFilterRail,
  RunnerFloatingStatusPill,
  RunnerQueueSkeleton,
  RunnerTelemetryStrip,
  RunnerThumbActionBar,
  type QueueStatusTone,
} from './RunnerMobilePrimitives';
import {
  computeRegistrationCountdown,
  evaluateRegistrationReadiness,
  summarizeRacePaymentMode,
  validateRegistrationField,
  type RegistrationGuideInput,
  type RegistrationValidatedField,
} from '../../lib/runnerRegistrationGuide';
import { formatFeeRangePH, mostRecent, philippineTodayStr, sortedRaceDistances, standardShirtSizes } from './runnerUtils';

export type OpenEventsFilter = 'all' | 'unjoined' | 'registered';
type SortKey = 'date' | 'name' | 'distances' | 'fee';
type SortDir = 'asc' | 'desc';

interface FriendshipRecord {
  fromUid: string;
  toUid: string;
  members: string[];
  createdAt: string;
}

interface RaceInviteRecord {
  fromUid: string;
  toUid: string;
  raceId: string;
  raceName: string;
  raceDate: string;
  fromDisplayName: string;
  createdAt: string;
  status: 'pending' | 'opened';
}

const NAME_COLLATOR = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

export interface RunnerEventsPanelProps {
  uid: string;
  accountName?: {
    firstName?: string;
    middleInitial?: string;
    lastName?: string;
    displayName?: string;
  };
  friendIdentity?: { username?: string; displayName: string };
  /** Shared accepted friends list from RunnerDashboard to avoid duplicate listeners on invite drawer open. */
  sharedFriends?: FriendProfile[];
  runnerProfiles: RunnerProfile[];
  registeredRaceIds: Set<string>;
  initialShirtSize?: string;
  requestedRaceId?: string | null;
  requestedRaceAction?: 'inspect' | 'register';
  onRequestedRaceHandled?: () => void;
  onBrowseAllRaces: () => void;
  onScanQr?: () => void;
  onOpenGuide?: () => void;
  onOpenEngraving?: () => void;
  onSaved: () => void;
  races: Race[];
  racesLoaded: boolean;
  racesError: string | null;
  isDesktop: boolean;
  isSplitPane?: boolean;
  isCompact?: boolean;
  imeOpen?: boolean;
  onCanvasModeChange?: (active: boolean) => void;
  searchQuery: string;
  onSearchQueryChange: (value: string) => void;
  statusFilter: OpenEventsFilter;
  onStatusFilterChange: (value: OpenEventsFilter) => void;
  onMetricsChange?: (metrics: { total: number; unjoined: number; registered: number; showing: number }) => void;
  onFormViewChange?: (inFormFlow: boolean) => void;
  desktopSearchRef?: React.RefObject<HTMLInputElement | null>;
  hideStatusFilterRail?: boolean;
  hideGuideButton?: boolean;
  onFocusMobileSearch?: () => void;
}

function ShirtSizePicker({
  id,
  value,
  onChange,
  emptyLabel,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  emptyLabel: string;
}) {
  const [customMode, setCustomMode] = useState(() => Boolean(value && !(standardShirtSizes as readonly string[]).includes(value)));
  const usesCustomSize = customMode || Boolean(value && !(standardShirtSizes as readonly string[]).includes(value));
  return (
    <div className="space-y-2">
      <Select
        id={id}
        value={usesCustomSize ? '__other__' : value}
        onChange={(nextValue) => {
          if (nextValue === '__other__') {
            setCustomMode(true);
            onChange('');
          } else {
            setCustomMode(false);
            onChange(nextValue);
          }
        }}
        surface="inset"
        size="md"
        options={[
          { value: '', label: emptyLabel },
          ...standardShirtSizes.map((size) => ({ value: size, label: size })),
          { value: '__other__', label: 'Other size (type below)' },
        ]}
      />
      {usesCustomSize && (
        <div>
          <label htmlFor={`${id}-custom`} className="sr-only">
            Custom shirt size
          </label>
          <input
            id={`${id}-custom`}
            type="text"
            value={value}
            onChange={(e) => onChange(e.target.value.toUpperCase())}
            maxLength={20}
            placeholder="EX: 7XL, 3XS, CUSTOM"
            className="w-full min-h-11 glass-inset px-4 py-3 text-sm font-semibold uppercase text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-red-600 dark:focus:ring-red-400"
          />
        </div>
      )}
    </div>
  );
}

function formatGeneratedBib(
  km: number | null,
  entryCategory: RaceEntryCategory,
  sequence: number,
): string {
  const basePrefix = km !== null ? String(km) : 'CUSTOM';
  const suffix = entryCategory === 'duo' ? 'D' : entryCategory === 'trio' ? 'T' : entryCategory === 'group' ? 'G' : '';
  const prefix = suffix ? `${basePrefix}-${suffix}` : basePrefix;
  return `${prefix}-${String(sequence).padStart(3, '0')}`;
}

function bibCounterDocId(
  raceId: string,
  distanceLabel: string,
  entryCategory: RaceEntryCategory,
): string {
  return `${raceId}_${distanceLabel}_${entryCategory}`.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
}

function RegistrationProgress({ currentStep, raceName }: { currentStep: 1 | 2 | 3; raceName?: string }) {
  const steps = ['Choose race', 'Runner details', 'Confirmed'];
  return (
    <nav
      aria-label="Registration progress"
      className="border border-[var(--border-default)] rounded-2xl bg-[var(--surface-card)] px-4 py-3 flex flex-wrap items-center justify-between gap-3"
    >
      <div className="flex flex-wrap items-center gap-2 min-w-0">
        <span className="text-xs font-semibold font-display uppercase tracking-wider text-red-700 dark:text-red-400 whitespace-nowrap">
          Event Registration
        </span>
        {raceName && (
          <>
            <span className="text-xs text-[var(--text-secondary)]" aria-hidden="true">
              /
            </span>
            <span className="text-xs font-semibold text-[var(--text-primary)] truncate max-w-[16rem] sm:max-w-[24rem]">
              {raceName}
            </span>
          </>
        )}
      </div>

      <ol className="flex flex-wrap items-center gap-2">
        {steps.map((label, idx) => {
          const step = (idx + 1) as 1 | 2 | 3;
          const complete = currentStep > step;
          const active = currentStep === step;
          return (
            <li
              key={label}
              aria-current={active ? 'step' : undefined}
              className={`rounded-lg px-2.5 py-1.5 border transition-colors ${
                active
                  ? 'border-red-600/45 bg-red-600/10 text-red-700 dark:text-red-400'
                  : complete
                    ? 'border-emerald-600/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
                    : 'border-[var(--border-subtle)] bg-[var(--surface-inset)] text-[var(--text-secondary)]'
              }`}
            >
              <span className="flex items-center justify-center gap-1.5 text-xs font-semibold whitespace-nowrap">
                {complete ? (
                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                ) : (
                  <span className="font-mono text-xs shrink-0">{step}.</span>
                )}
                <span className="hidden sm:inline truncate">{label}</span>
                <span className="sm:hidden">{step === 1 ? 'Race' : step === 2 ? 'Form' : 'Done'}</span>
              </span>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

function RegistrationConfirmation({
  race,
  registration,
  updated,
  onViewMyRace,
  onRegisterAnother,
  onOpenEngraving,
}: {
  race?: Race;
  registration: RunnerProfile;
  updated: boolean;
  onViewMyRace: () => void;
  onRegisterAnother: () => void;
  onOpenEngraving?: () => void;
}) {
  return (
    <div className="max-w-xl mx-auto px-3 sm:px-4 py-3 space-y-4">
      <RegistrationProgress currentStep={3} raceName={race?.name} />
      <div className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] p-4 sm:p-6 text-center space-y-4 overflow-x-clip">
        <div className="w-12 h-12 rounded-full mx-auto bg-emerald-500/10 border border-emerald-500/25 flex items-center justify-center text-emerald-700 dark:text-emerald-400">
          <CheckCircle2 className="w-7 h-7" aria-hidden="true" />
        </div>
        <div>
          <h2 className="text-lg font-semibold font-display uppercase tracking-tight text-[var(--text-primary)]">
            {registration.paymentStatus === 'pending' ? 'Registration reserved' : 'Registration complete'}
          </h2>
          <p
            className={`text-xs font-semibold uppercase tracking-[0.16em] mt-1 ${
              registration.paymentStatus === 'pending'
                ? 'text-amber-800 dark:text-amber-300'
                : 'text-emerald-700 dark:text-emerald-400'
            }`}
          >
            {registration.paymentStatus === 'pending'
              ? 'Payment verification needed'
              : updated
                ? 'Registration updated'
                : 'Registration confirmed'}
          </p>
          <p className="text-xs text-[var(--text-secondary)] mt-1.5">
            {registration.paymentStatus === 'pending'
              ? 'Your bib is reserved. Follow the payment instructions below so the organizer can verify payment before race day.'
              : 'Your race registration is saved under your account.'}
          </p>
        </div>
        {registration.paymentStatus === 'pending' && (
          <div className="rounded-xl border border-amber-500/25 bg-amber-500/5 p-3 text-left">
            <p className="text-xs font-semibold uppercase tracking-widest text-amber-800 dark:text-amber-300">
              Manual payment instructions
            </p>
            <p className="text-xs text-[var(--text-primary)] whitespace-pre-line mt-1">
              {race?.manualPaymentInstructions || 'Please contact the race organizer to complete payment.'}
            </p>
            {race?.manualPaymentQrImage && (
              <img
                src={race.manualPaymentQrImage}
                alt="GCash or QRPh payment code"
                className="mt-3 mx-auto w-44 max-w-full rounded-xl bg-white p-2"
              />
            )}
          </div>
        )}
        <div className="border-y border-[var(--border-subtle)] py-3 text-left grid grid-cols-2 gap-y-2.5 gap-x-4">
          <span>
            <span className="block text-xs font-semibold uppercase tracking-widest text-[var(--text-secondary)]">Race</span>
            <span className="block text-sm font-semibold text-[var(--text-primary)] mt-0.5 truncate">
              {race?.name || 'Race event'}
            </span>
          </span>
          <span>
            <span className="block text-xs font-semibold uppercase tracking-widest text-[var(--text-secondary)]">Race date</span>
            <span className="block text-sm font-semibold tabular-nums text-[var(--text-primary)] mt-0.5">
              {race?.date || 'To be announced'}
            </span>
          </span>
          <span>
            <span className="block text-xs font-semibold uppercase tracking-widest text-[var(--text-secondary)]">Distance</span>
            <span className="block text-sm font-semibold text-red-700 dark:text-red-400 mt-0.5">{registration.distance}</span>
          </span>
          <span>
            <span className="block text-xs font-semibold uppercase tracking-widest text-[var(--text-secondary)]">Bib number</span>
            <span className="block text-lg font-mono font-semibold tabular-nums text-red-700 dark:text-red-400 mt-0.5">
              #{registration.bibNumber}
            </span>
          </span>
          {registration.couponCode && (
            <span className="col-span-2">
              <span className="block text-xs font-semibold uppercase tracking-widest text-[var(--text-secondary)]">
                Discount coupon
              </span>
              <span className="block text-sm font-mono font-semibold text-emerald-700 dark:text-emerald-400 mt-0.5">
                {registration.couponCode}
                {Number(registration.discountAmount || 0) > 0
                  ? ` (-PHP ${Number(registration.discountAmount).toFixed(2)} · Total PHP ${Math.max(0, Number(registration.paymentAmount || 0)).toFixed(2)})`
                  : ''}
              </span>
            </span>
          )}
          {registration.paymentStatus === 'pending' && registration.paymentReference && (
            <span className="col-span-2">
              <span className="block text-xs font-semibold uppercase tracking-widest text-[var(--text-secondary)]">
                Payment reference
              </span>
              <span className="block text-sm font-mono font-semibold text-amber-800 dark:text-amber-300 mt-0.5 break-all">
                {registration.paymentReference}
              </span>
            </span>
          )}
          {registration.shirtSize && (
            <span>
              <span className="block text-xs font-semibold uppercase tracking-widest text-[var(--text-secondary)]">
                Shirt size
              </span>
              <span className="block text-sm font-semibold text-[var(--text-primary)] mt-0.5">{registration.shirtSize}</span>
            </span>
          )}
        </div>

        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-inset)] p-3 text-left space-y-2">
          <p className="text-xs font-semibold uppercase tracking-wider text-[var(--text-primary)]">
            Race-Day Next Steps
          </p>
          <ol className="space-y-1.5 text-xs text-[var(--text-secondary)]">
            <li>1. Open <strong className="text-[var(--text-primary)]">My Races</strong> for your digital Bib #{registration.bibNumber} and check-in QR code.</li>
            <li>2. Present your QR pass at the venue kit desk to claim your race bib and shirt.</li>
            <li>3. After crossing the finish line, view splits or request custom <strong className="text-[var(--text-primary)]">Medal Engraving</strong>.</li>
          </ol>
        </div>

        <div className={`grid grid-cols-1 ${onOpenEngraving && registration.paymentStatus !== 'pending' ? 'sm:grid-cols-3' : 'sm:grid-cols-2'} gap-2`}>
          <button
            type="button"
            onClick={onViewMyRace}
            className="min-h-11 py-2.5 px-4 rounded-xl font-display font-semibold uppercase text-xs tracking-widest text-white bg-red-700 hover:bg-red-600 transition cursor-pointer"
          >
            Open My Races
          </button>
          <button
            type="button"
            onClick={onRegisterAnother}
            className="min-h-11 py-3 px-4 rounded-xl font-display font-semibold uppercase text-xs tracking-widest border border-[var(--border-default)] bg-[var(--surface-inset)] hover:bg-[var(--surface-hover)] text-[var(--text-primary)] transition cursor-pointer"
          >
            Browse Open Events
          </button>
          {onOpenEngraving && registration.paymentStatus !== 'pending' && (
            <button
              type="button"
              onClick={onOpenEngraving}
              className="min-h-11 py-2.5 px-4 rounded-xl font-display font-semibold uppercase text-xs tracking-widest border border-red-600/35 bg-red-600/10 hover:bg-red-700 hover:text-white text-red-700 dark:text-red-400 inline-flex items-center justify-center gap-1.5 transition cursor-pointer"
            >
              <Award className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>Engraving</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function InviteFriendsToRace({
  uid,
  senderName,
  race,
  sharedFriends,
}: {
  uid: string;
  senderName: string;
  race: Race;
  sharedFriends?: FriendProfile[];
}) {
  const [open, setOpen] = useState(false);
  const [localFriends, setLocalFriends] = useState<FriendProfile[]>([]);
  const [sendingTo, setSendingTo] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const hasSharedFriends = sharedFriends !== undefined;
  const friends = hasSharedFriends ? sharedFriends : localFriends;

  useEffect(() => {
    if (!open || hasSharedFriends) return;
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
  }, [open, uid, hasSharedFriends]);

  const invite = async (friend: FriendProfile) => {
    setSendingTo(friend.uid);
    setMessage('');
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
      } satisfies RaceInviteRecord);
      setMessage(`Invite sent to ${friend.nickname || friend.displayName}.`);
    } catch (err: any) {
      setMessage(err.message || 'Could not send the race invite.');
    } finally {
      setSendingTo(null);
    }
  };

  return (
    <div className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] p-3.5 space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="text-xs font-semibold text-[var(--text-primary)]">Running with friends?</p>
          <p className="mt-0.5 text-xs text-[var(--text-secondary)]">Send this event to an accepted RacePulse friend.</p>
        </div>
        <button
          type="button"
          onClick={() => {
            setOpen((value) => !value);
            setMessage('');
          }}
          aria-expanded={open}
          className="min-h-11 lg:min-h-9 inline-flex items-center rounded-xl border border-red-700/35 bg-red-600/10 px-3 py-2 text-xs font-semibold text-red-700 dark:text-red-400 transition hover:bg-red-700 hover:text-white shrink-0"
        >
          <UserPlus className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
          Invite friends
        </button>
      </div>
      {open && (
        <div className="border-t border-[var(--border-subtle)] pt-3 space-y-2">
          <p className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">Choose friend</p>
          {friends.length === 0 ? (
            <p className="text-xs text-[var(--text-secondary)]">
              No accepted friends yet. Add friends first from the Friends tab.
            </p>
          ) : (
            <div className="space-y-2">
              {friends.map((friend) => (
                <div
                  key={friend.uid}
                  className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-card)] px-3 py-2"
                >
                  <span className="min-w-0">
                    <strong className="block truncate text-xs text-[var(--text-primary)]">
                      {friend.nickname || friend.displayName}
                    </strong>
                    <small className="text-xs font-mono text-[var(--text-secondary)]">@{friend.username}</small>
                  </span>
                  <button
                    type="button"
                    onClick={() => void invite(friend)}
                    disabled={sendingTo === friend.uid}
                    className="min-h-11 lg:min-h-8 inline-flex items-center rounded-lg bg-red-700 hover:bg-red-600 px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-60"
                  >
                    {sendingTo === friend.uid ? 'Sending...' : 'Invite'}
                  </button>
                </div>
              ))}
            </div>
          )}
          {message && (
            <p
              role="status"
              className={`text-xs font-semibold ${
                message.startsWith('Invite sent') ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-700 dark:text-red-400'
              }`}
            >
              {message}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

function OpenEventDetailsSections({
  uid,
  race,
  raceDistances,
  existingForRace,
  preferredDistance,
  friendIdentity,
  sharedFriends,
  canInvite,
  onOpenLightbox,
  compactCourse = true,
}: {
  uid: string;
  race: Race;
  raceDistances: ReturnType<typeof sortedRaceDistances>;
  existingForRace: RunnerProfile | undefined;
  preferredDistance?: string;
  friendIdentity?: { username?: string; displayName: string };
  sharedFriends?: FriendProfile[];
  canInvite: boolean;
  onOpenLightbox: (media: { title: string; subtitle: string; src: string; alt: string }) => void;
  compactCourse?: boolean;
}) {
  return (
    <div className="divide-y divide-[var(--border-subtle)]">
      {existingForRace && (
        <div className="py-2.5 text-xs font-semibold text-amber-900 dark:text-amber-300 bg-amber-500/10 px-3 rounded-xl border border-amber-500/30 mb-3">
          Registered under Bib <span className="font-mono tabular-nums">#{existingForRace.bibNumber}</span> ({existingForRace.distance}). Continue to update your entry.
        </div>
      )}

      <div className="py-3 space-y-1.5">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)] flex items-center gap-1.5">
          <Coins className="w-3.5 h-3.5 text-red-700 dark:text-red-400" aria-hidden="true" />
          Distances &amp; Pricing
        </h3>
        {raceDistances.length === 0 ? (
          <p className="text-xs text-[var(--text-secondary)]">Custom distance open.</p>
        ) : (
          <div className="flex flex-wrap gap-1.5">
            {raceDistances.map((d) => (
              <span
                key={d.id}
                className="text-xs font-semibold px-2.5 py-1 rounded-md bg-red-700/10 dark:bg-red-500/10 border border-red-500/20 text-red-700 dark:text-red-400 font-mono tabular-nums"
              >
                {d.label}
                {d.price > 0 ? `: ₱${d.price.toFixed(0)}` : ' (Free)'}
              </span>
            ))}
          </div>
        )}
      </div>

      {!compactCourse && (
        <div className="py-3 space-y-3">
          <EventCourseRunnerPanel race={race} preferredDistance={preferredDistance} compact />
          <RaceFramesCard
            race={race}
            uid={uid}
            defaultCaption={buildRaceFrameDefaultCaption({
              raceName: race.name,
              distance: preferredDistance,
            })}
            compact
          />
        </div>
      )}

      {(race.inclusions || []).length > 0 && (
        <div className="py-3 space-y-1.5">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)] flex items-center gap-1.5">
            <PackageCheck className="w-3.5 h-3.5 text-red-700 dark:text-red-400" aria-hidden="true" />
            Inclusions
          </h3>
          <div className="flex flex-wrap gap-1.5">
            {race.inclusions.map((incl, idx) => (
              <span
                key={idx}
                className="text-xs font-semibold px-2.5 py-1 rounded-md border border-[var(--border-default)] bg-[var(--surface-inset)] text-[var(--text-primary)]"
              >
                {incl}
              </span>
            ))}
          </div>
        </div>
      )}

      {race.inclusionImage && (
        <div className="py-3 space-y-2">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)] flex items-center gap-1.5">
            <PackageCheck className="w-3.5 h-3.5 text-red-700 dark:text-red-400" aria-hidden="true" />
            Shirt / Kit Design
          </h3>
          <button
            type="button"
            onClick={() =>
              onOpenLightbox({
                title: `${race.name} Shirt / Kit Design`,
                subtitle: race.date,
                src: race.inclusionImage!,
                alt: `${race.name} shirt or kit design`,
              })
            }
            className="group relative w-full rounded-xl overflow-hidden border border-[var(--border-default)] bg-[var(--surface-inset)] text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600"
          >
            <img
              src={race.inclusionImage}
              alt={`${race.name} shirt or kit design`}
              className="w-full max-h-48 object-contain"
            />
            <span className="absolute right-2 bottom-2 inline-flex items-center gap-1.5 rounded-lg bg-black/80 px-2.5 py-1 text-xs font-semibold text-white">
              <Maximize2 className="w-3.5 h-3.5" aria-hidden="true" /> Full screen
            </span>
          </button>
        </div>
      )}

      <div className="py-3 space-y-1">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
          Course Checkpoints
        </h3>
        <p className="text-xs text-[var(--text-primary)] leading-relaxed">
          {[...(race.checkpoints || [])]
            .sort((a, b) => a.order - b.order)
            .map((c) => c.label)
            .join(' → ') || 'Checkpoints will be posted by the organizer.'}
        </p>
      </div>

      {friendIdentity?.username && canInvite && (
        <div className="py-3">
          <InviteFriendsToRace uid={uid} senderName={friendIdentity.displayName} race={race} sharedFriends={sharedFriends} />
        </div>
      )}
    </div>
  );
}

function OpenEventCanvasView({
  uid,
  race,
  raceDistances,
  existingForRace,
  preferredDistance,
  canRegister,
  canInvite,
  friendIdentity,
  sharedFriends,
  onStartForm,
  onBrowseAllRaces,
  onOpenLightbox,
  onBack,
}: {
  uid: string;
  race: Race;
  raceDistances: ReturnType<typeof sortedRaceDistances>;
  existingForRace: RunnerProfile | undefined;
  preferredDistance?: string;
  canRegister: boolean;
  canInvite: boolean;
  friendIdentity?: { username?: string; displayName: string };
  sharedFriends?: FriendProfile[];
  onStartForm: () => void;
  onBrowseAllRaces: () => void;
  onOpenLightbox: (media: { title: string; subtitle: string; src: string; alt: string }) => void;
  onBack: () => void;
}) {
  const baseStatusLabel = existingForRace ? `Bib #${existingForRace.bibNumber}` : 'Reg Open';
  const statusLabel = isTestRace(race) ? `Test Run · ${baseStatusLabel}` : baseStatusLabel;
  const statusTone: QueueStatusTone = existingForRace ? 'joined' : 'open';
  const canvasRedirectUrl = getRaceRegistrationRedirectUrl(race);

  return (
    <div
      data-testid="open-event-canvas"
      className="fixed inset-0 z-[45] h-dvh overflow-hidden flex flex-col bg-[var(--surface-page)]"
    >
      <RunnerFloatingStatusPill
        idBadge={raceDistances[0]?.label}
        title={race.name}
        statusLabel={statusLabel}
        statusTone={statusTone}
        onBack={onBack}
        backLabel="Back to Open Events"
        rightSlot={
          race.posterImage ? (
            <button
              type="button"
              onClick={() =>
                onOpenLightbox({
                  title: race.name,
                  subtitle: race.date,
                  src: race.posterImage!,
                  alt: `${race.name} full event poster`,
                })
              }
              aria-label={`Inspect full poster for ${race.name}`}
              className="min-h-11 min-w-11 flex items-center justify-center rounded-lg border border-[var(--border-default)] bg-[var(--surface-inset)] text-[var(--text-primary)] shrink-0"
            >
              <Maximize2 className="w-4 h-4" aria-hidden="true" />
            </button>
          ) : undefined
        }
      />

      {/* Unified In-View Scrollable Event Overview, Course, Frames & Full Specifications */}
      <div className="flex-1 min-h-0 overflow-y-auto overscroll-y-contain scroll-pt-24 pt-[calc(76px+var(--rp-safe-top))] pb-[calc(1.5rem+var(--rp-safe-bottom))] px-3 space-y-3">
        <RunnerTelemetryStrip
          ariaLabel="Event summary metrics"
          className="rounded-xl border border-[var(--border-default)]"
          items={[
            { key: 'cats', label: 'Categories', value: String(raceDistances.length || 1) },
            { key: 'splits', label: 'Checkpoints', value: String((race.checkpoints || []).length) },
            { key: 'fee', label: 'Entry Fee', value: formatFeeRangePH(raceDistances), accent: 'red', wide: true },
          ]}
        />

        <section
          aria-label="Event registration and actions"
          className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] p-3 space-y-2.5"
        >
          <div className="min-w-0">
            <p className="text-xs font-semibold text-[var(--text-primary)] truncate">
              {race.name}{isTestRace(race) ? ' · Test Run' : ''}
            </p>
            <p className="text-xs text-[var(--text-secondary)] truncate tabular-nums">
              {race.date} · {formatFeeRangePH(raceDistances)} · {raceDistances.length || 1} dist
            </p>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onStartForm}
              disabled={!canRegister}
              className="min-h-11 flex-1 px-4 rounded-xl bg-red-700 hover:bg-red-600 text-white text-xs font-semibold inline-flex items-center justify-center gap-2 transition-colors disabled:opacity-50 cursor-pointer"
            >
              <span>{canvasRedirectUrl ? 'Register' : existingForRace ? 'Update Entry' : 'Register Now'}</span>
              {canvasRedirectUrl ? (
                <ExternalLink className="w-4 h-4" aria-hidden="true" />
              ) : (
                <ArrowRight className="w-4 h-4" aria-hidden="true" />
              )}
              {canvasRedirectUrl && (
                <span className="sr-only"> (opens external registration in a new tab)</span>
              )}
            </button>
            <button
              type="button"
              onClick={onBrowseAllRaces}
              aria-label="View official standings"
              className="min-h-11 min-w-11 px-3 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] text-xs font-semibold text-[var(--text-primary)] inline-flex items-center justify-center gap-1.5 shrink-0 cursor-pointer"
            >
              <Trophy className="w-4 h-4 text-red-700 dark:text-red-400" aria-hidden="true" />
              <span className="hidden min-[360px]:inline">Standings</span>
            </button>
          </div>
        </section>

        {race.posterImage && (
          <button
            type="button"
            onClick={() =>
              onOpenLightbox({
                title: race.name,
                subtitle: race.date,
                src: race.posterImage!,
                alt: `${race.name} full event poster`,
              })
            }
            aria-label={`View full poster for ${race.name}`}
            className="aspect-video w-full rounded-xl border border-[var(--border-default)] bg-[#141416] overflow-hidden block cursor-pointer"
          >
            <img
              src={race.posterImage}
              alt={`${race.name} uncropped event poster`}
              width={800}
              height={450}
              className="w-full h-full object-contain block"
            />
          </button>
        )}

        <EventCourseRunnerPanel race={race} preferredDistance={preferredDistance} compact />
        <RaceFramesCard
          race={race}
          uid={uid}
          defaultCaption={buildRaceFrameDefaultCaption({
            raceName: race.name,
            distance: preferredDistance,
          })}
          compact
        />

        <section
          aria-label="Event specifications"
          className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] px-3"
        >
          <OpenEventDetailsSections
            uid={uid}
            race={race}
            raceDistances={raceDistances}
            existingForRace={existingForRace}
            preferredDistance={preferredDistance}
            friendIdentity={friendIdentity}
            sharedFriends={sharedFriends}
            canInvite={canInvite}
            onOpenLightbox={onOpenLightbox}
          />
        </section>
      </div>
    </div>
  );
}

function toUpperParts(parts: PersonNameParts): PersonNameParts {
  return {
    firstName: parts.firstName.toLocaleUpperCase(),
    middleInitial: parts.middleInitial.toLocaleUpperCase(),
    lastName: parts.lastName.toLocaleUpperCase(),
  };
}

function resolveInitialNameParts(
  existingForRace: RunnerProfile | undefined,
  latest: RunnerProfile | undefined,
  accountName?: RunnerEventsPanelProps['accountName'],
): PersonNameParts {
  if (existingForRace) {
    if (existingForRace.firstName || existingForRace.lastName) {
      return toUpperParts(splitLegacyFullName(existingForRace.fullName, existingForRace));
    }
    const category = runnerEntryCategory(existingForRace);
    const sourceName =
      category === 'solo'
        ? existingForRace.fullName
        : existingForRace.teamMembers?.[0] || accountName?.displayName || '';
    return toUpperParts(splitLegacyFullName(sourceName));
  }
  if (latest && (latest.firstName || latest.lastName)) {
    return toUpperParts(splitLegacyFullName(latest.fullName, latest));
  }
  if (accountName && (accountName.firstName || accountName.lastName)) {
    return toUpperParts(splitLegacyFullName(accountName.displayName, accountName));
  }
  const fallbackSource =
    (latest && runnerEntryCategory(latest) === 'solo' ? latest.fullName : latest?.teamMembers?.[0]) ||
    accountName?.displayName ||
    '';
  return toUpperParts(splitLegacyFullName(fallbackSource));
}

export default function RunnerEventsPanel({
  uid,
  accountName,
  friendIdentity,
  sharedFriends,
  runnerProfiles,
  registeredRaceIds,
  initialShirtSize,
  requestedRaceId,
  requestedRaceAction = 'inspect',
  onRequestedRaceHandled,
  onBrowseAllRaces,
  onScanQr,
  onOpenGuide,
  onOpenEngraving,
  onSaved,
  races,
  racesLoaded,
  racesError,
  isDesktop,
  isSplitPane = isDesktop,
  isCompact = !isSplitPane,
  imeOpen = false,
  onCanvasModeChange,
  searchQuery,
  onSearchQueryChange,
  statusFilter,
  onStatusFilterChange,
  onMetricsChange,
  onFormViewChange,
  desktopSearchRef,
  hideStatusFilterRail = false,
  hideGuideButton = false,
  onFocusMobileSearch,
}: RunnerEventsPanelProps) {
  const { can } = useAccess();
  const latest = mostRecent(runnerProfiles);
  const todayStr = philippineTodayStr();

  const [selectedRaceId, setSelectedRaceId] = useState('');
  const [mobileInspecting, setMobileInspecting] = useState(false);
  const [showForm, setShowForm] = useState(false);
  const [distanceFilter, setDistanceFilter] = useState('all');
  const [sortKey, setSortKey] = useState<SortKey>('date');
  const [sortDir, setSortDir] = useState<SortDir>('asc');
  const [deepLinkNotice, setDeepLinkNotice] = useState('');

  const initialNameParts = resolveInitialNameParts(undefined, latest, accountName);
  const [firstName, setFirstName] = useState(initialNameParts.firstName);
  const [middleInitial, setMiddleInitial] = useState(initialNameParts.middleInitial);
  const [lastName, setLastName] = useState(initialNameParts.lastName);
  const composedFullName = formatFullName({ firstName, middleInitial, lastName }, { uppercase: true });
  const [distance, setDistance] = useState('Custom');
  const [customDistance, setCustomDistance] = useState('');
  const [entryCategory, setEntryCategory] = useState<RaceEntryCategory>('solo');
  const [teamName, setTeamName] = useState('');
  const [teamMembers, setTeamMembers] = useState<string[]>(['', '']);
  const [gender, setGender] = useState<Gender>(latest?.gender || 'male');
  const [age, setAge] = useState(latest?.age ? String(latest.age) : '');
  const [emergencyContactName, setEmergencyContactName] = useState(latest?.emergencyContactName || '');
  const [emergencyContactPhone, setEmergencyContactPhone] = useState(latest?.emergencyContactPhone || '');
  const [shirtSize, setShirtSize] = useState(initialShirtSize || latest?.shirtSize || '');
  const [paymentReference, setPaymentReference] = useState('');
  const [couponInput, setCouponInput] = useState('');
  const [appliedCoupon, setAppliedCoupon] = useState<CouponPreviewResponse | null>(null);
  const [couponChecking, setCouponChecking] = useState(false);
  const [couponError, setCouponError] = useState('');
  const [parentalConsentConfirmed, setParentalConsentConfirmed] = useState(Boolean(latest?.parentalConsentConfirmed));
  const [parentGuardianName, setParentGuardianName] = useState(latest?.parentalGuardianName || '');
  const [parentGuardianRelationship, setParentGuardianRelationship] = useState(latest?.parentalGuardianRelationship || '');
  const [acceptedRegistrationTerms, setAcceptedRegistrationTerms] = useState(false);
  const [marketingOptIn, setMarketingOptIn] = useState(false);

  const [lightboxMedia, setLightboxMedia] = useState<{ title: string; subtitle: string; src: string; alt: string } | null>(null);
  const [inviteModalRace, setInviteModalRace] = useState<Race | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [confirmation, setConfirmation] = useState<{ registration: RunnerProfile; wasUpdate: boolean } | null>(null);
  const [paymentReturn, setPaymentReturn] = useState<PaymentStatusResponse | null>(null);
  const [checkingPayment, setCheckingPayment] = useState(false);
  const [paymentPollTimedOut, setPaymentPollTimedOut] = useState(false);
  const [paymentReturnCancelled, setPaymentReturnCancelled] = useState(false);
  const [paymentReturnError, setPaymentReturnError] = useState('');
  const [paymentCheckNonce, setPaymentCheckNonce] = useState(0);
  const [honeypot, setHoneypot] = useState('');
  const [turnstileToken, setTurnstileToken] = useState('');
  const [turnstileNonce, setTurnstileNonce] = useState(0);
  const [touchedFields, setTouchedFields] = useState<Partial<Record<RegistrationValidatedField, boolean>>>({});
  const [touchedTeamMembers, setTouchedTeamMembers] = useState<Record<number, boolean>>({});
  const [submitAttempted, setSubmitAttempted] = useState(false);
  const [liveAnnouncement, setLiveAnnouncement] = useState('');

  const mobileSearchRef = useRef<HTMLInputElement>(null);
  const formHeadingRef = useRef<HTMLHeadingElement>(null);
  const firstNameInputRef = useRef<HTMLInputElement>(null);
  const middleInitialInputRef = useRef<HTMLInputElement>(null);
  const lastNameInputRef = useRef<HTMLInputElement>(null);
  const ageInputRef = useRef<HTMLInputElement>(null);
  const emergencyNameInputRef = useRef<HTMLInputElement>(null);
  const emergencyPhoneInputRef = useRef<HTMLInputElement>(null);
  const errorAlertRef = useRef<HTMLDivElement>(null);
  const announceTimerRef = useRef<number | undefined>(undefined);
  const submitLockRef = useRef(false);
  const formOpenedAtRef = useRef(Date.now());

  useEffect(() => {
    if (showForm) {
      formOpenedAtRef.current = Date.now();
      const rafId = window.requestAnimationFrame(() => {
        formHeadingRef.current?.focus();
      });
      return () => window.cancelAnimationFrame(rafId);
    } else {
      setTouchedFields({});
      setSubmitAttempted(false);
      setLiveAnnouncement('');
      setCouponInput('');
      setAppliedCoupon(null);
      setCouponError('');
      if (announceTimerRef.current) {
        window.clearTimeout(announceTimerRef.current);
      }
    }
    return undefined;
  }, [showForm]);

  useEffect(() => {
    return () => {
      if (announceTimerRef.current) {
        window.clearTimeout(announceTimerRef.current);
      }
    };
  }, []);

  useAndroidBackHandler(Boolean(lightboxMedia), () => setLightboxMedia(null));
  useAndroidBackHandler(showForm && !saving, () => {
    setConfirmation(null);
    setShowForm(false);
  });
  useAndroidBackHandler(isCompact && mobileInspecting && !showForm && !lightboxMedia, () => {
    setMobileInspecting(false);
  });

  const inFormFlow = Boolean(showForm || confirmation || paymentReturn?.status === 'paid');
  useEffect(() => {
    onFormViewChange?.(inFormFlow);
  }, [inFormFlow, onFormViewChange]);

  useEffect(() => {
    onCanvasModeChange?.(Boolean(isCompact && mobileInspecting && !inFormFlow));
    return () => onCanvasModeChange?.(false);
  }, [isCompact, mobileInspecting, inFormFlow, onCanvasModeChange]);

  const clearPaymentReturnQuery = () => {
    if (typeof window === 'undefined') return;
    window.history.replaceState({}, '', stripPaymentReturnParamsFromUrl(window.location.href));
  };

  const dismissPaymentReturnNotice = () => {
    setPaymentReturn(null);
    setPaymentReturnCancelled(false);
    setPaymentReturnError('');
    setPaymentPollTimedOut(false);
    clearPaymentReturnQuery();
  };

  // Payment-provider return verification (webhook remains the authoritative writer).
  // Bounded to MAX_PAYMENT_POLLS attempts with exponential backoff and hidden-tab pause.
  useEffect(() => {
    const { paymentId, cancelled: returnedCancelled } = parsePaymentReturnParams(window.location.search);
    if (!paymentId) return;
    const MAX_PAYMENT_POLLS = 24;
    let cancelled = false;
    let timeout: number | undefined;
    let attempts = 0;

    setPaymentPollTimedOut(false);
    setPaymentReturnError('');
    setPaymentReturnCancelled(returnedCancelled);

    const scheduleCheck = (delayMs: number) => {
      if (cancelled) return;
      timeout = window.setTimeout(() => {
        void check();
      }, delayMs);
    };

    const check = async () => {
      if (cancelled) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        scheduleCheck(4000);
        return;
      }
      if (attempts >= MAX_PAYMENT_POLLS) {
        setCheckingPayment(false);
        setPaymentPollTimedOut(true);
        return;
      }
      attempts += 1;
      setCheckingPayment(true);
      try {
        const payment = await getPaymentStatus(paymentId);
        if (cancelled) return;
        setPaymentReturn(payment);
        setSelectedRaceId(payment.raceId);
        if (payment.status === 'paid') {
          setPaymentReturnCancelled(false);
          clearPaymentReturnQuery();
          return;
        }
        if (returnedCancelled) {
          setPaymentReturnCancelled(true);
          return;
        }
        if (payment.status === 'pending' || payment.status === 'creating') {
          if (attempts >= MAX_PAYMENT_POLLS) {
            setPaymentPollTimedOut(true);
            return;
          }
          const delayMs = computeBackoffMs(Math.floor(attempts / 4), {
            baseMs: 2500,
            maxMs: 12_000,
            jitterRatio: 0.15,
          });
          scheduleCheck(delayMs);
        }
      } catch (err: any) {
        if (!cancelled && !returnedCancelled) {
          if (err instanceof PaymentRequestError && err.status === 429) {
            setPaymentPollTimedOut(true);
          }
          const msg = err.message || 'We could not verify your payment yet. Please refresh in a moment.';
          setPaymentReturnError(msg);
          setError(msg);
        }
      } finally {
        if (!cancelled) setCheckingPayment(false);
      }
    };

    void check();
    return () => {
      cancelled = true;
      if (timeout) window.clearTimeout(timeout);
    };
  }, [paymentCheckNonce]);

  const openRaces = useMemo(
    () => races.filter((race) => isRaceRegistrationOpen(race)).sort((a, b) => a.date.localeCompare(b.date)),
    [races],
  );

  const availableDistances = useMemo(() => {
    const labels = new Set<string>();
    openRaces.forEach((race) => sortedRaceDistances(race).forEach((d) => labels.add(d.label)));
    return Array.from(labels).sort((a, b) => {
      const na = parseFloat(a);
      const nb = parseFloat(b);
      if (!Number.isNaN(na) && !Number.isNaN(nb)) return na - nb;
      return NAME_COLLATOR.compare(a, b);
    });
  }, [openRaces]);

  const counts = useMemo(() => {
    const registered = openRaces.filter((race) => registeredRaceIds.has(race.id)).length;
    return {
      total: openRaces.length,
      registered,
      unjoined: openRaces.length - registered,
    };
  }, [openRaces, registeredRaceIds]);

  const deferredSearchQuery = useDeferredValue(searchQuery);
  const filteredRaces = useMemo(() => {
    const needle = deferredSearchQuery.trim().toLowerCase();
    const list = openRaces.filter((race) => {
      const isJoined = registeredRaceIds.has(race.id);
      if (statusFilter === 'registered' && !isJoined) return false;
      if (statusFilter === 'unjoined' && isJoined) return false;
      if (distanceFilter !== 'all' && !(race.distances || []).some((d) => d.label === distanceFilter)) return false;
      if (needle) {
        const haystack = `${race.name} ${race.date} ${(race.distances || []).map((d) => d.label).join(' ')}`.toLowerCase();
        if (!haystack.includes(needle)) return false;
      }
      return true;
    });

    const dir = sortDir === 'asc' ? 1 : -1;
    return [...list].sort((a, b) => {
      if (sortKey === 'name') {
        const cmp = NAME_COLLATOR.compare(a.name, b.name);
        return cmp !== 0 ? cmp * dir : a.date.localeCompare(b.date);
      }
      if (sortKey === 'distances') {
        const cmp = (a.distances?.length || 0) - (b.distances?.length || 0);
        return cmp !== 0 ? cmp * dir : a.date.localeCompare(b.date);
      }
      if (sortKey === 'fee') {
        const minA = Math.min(0, ...(a.distances || []).map((d) => d.price || 0));
        const minB = Math.min(0, ...(b.distances || []).map((d) => d.price || 0));
        const maxA = Math.max(0, ...(a.distances || []).map((d) => d.price || 0));
        const maxB = Math.max(0, ...(b.distances || []).map((d) => d.price || 0));
        const cmp = (maxA || minA) - (maxB || minB);
        return cmp !== 0 ? cmp * dir : a.date.localeCompare(b.date);
      }
      const dateCmp = a.date.localeCompare(b.date);
      return dateCmp !== 0 ? dateCmp * dir : NAME_COLLATOR.compare(a.name, b.name);
    });
  }, [openRaces, registeredRaceIds, statusFilter, distanceFilter, deferredSearchQuery, sortKey, sortDir]);

  useEffect(() => {
    onMetricsChange?.({
      total: counts.total,
      unjoined: counts.unjoined,
      registered: counts.registered,
      showing: filteredRaces.length,
    });
  }, [counts.total, counts.unjoined, counts.registered, filteredRaces.length, onMetricsChange]);

  // Keep a valid active selection on desktop and sync deep links
  useEffect(() => {
    if (!requestedRaceId || !racesLoaded) return;
    const openMatch = openRaces.find((r) => r.id === requestedRaceId);
    if (openMatch) {
      setSelectedRaceId(requestedRaceId);
      const redirectUrl = requestedRaceAction === 'register' ? getRaceRegistrationRedirectUrl(openMatch) : undefined;
      if (redirectUrl) {
        setShowForm(false);
        setMobileInspecting(true);
        openExternalRegistrationUrl(redirectUrl);
      } else if (requestedRaceAction === 'register') {
        setShowForm(true);
        setMobileInspecting(false);
      } else {
        setShowForm(false);
        setMobileInspecting(true);
      }
      setDeepLinkNotice('');
    } else {
      const closedMatch = races.find((r) => r.id === requestedRaceId);
      setShowForm(false);
      setDeepLinkNotice(
        closedMatch && isMysteryRace(closedMatch)
          ? `"${closedMatch.name}" is currently a Mystery Race teaser. Details and registration unlock once the organizer reveals it.`
          : closedMatch
            ? `Registration for "${closedMatch.name}" is closed. Check its results in All Races or choose an open event below.`
            : 'That race link is not available or registration has closed. Choose an open event below.',
      );
    }
    setError('');
    onRequestedRaceHandled?.();
  }, [onRequestedRaceHandled, openRaces, races, racesLoaded, requestedRaceAction, requestedRaceId]);

  useEffect(() => {
    if (filteredRaces.length === 0) return;
    if (!filteredRaces.some((r) => r.id === selectedRaceId)) {
      setSelectedRaceId(filteredRaces[0].id);
    }
  }, [filteredRaces, selectedRaceId]);

  const selectedIndex = filteredRaces.findIndex((r) => r.id === selectedRaceId);
  const selectedRace = (selectedIndex >= 0 ? filteredRaces[selectedIndex] : openRaces.find((r) => r.id === selectedRaceId)) || undefined;
  const raceDistances = useMemo(() => (selectedRace ? sortedRaceDistances(selectedRace) : []), [selectedRace]);
  const availableEntryCategories: RaceEntryCategory[] = useMemo(
    () => (selectedRace ? raceEntryCategories(selectedRace) : ['solo']),
    [selectedRace],
  );
  const existingForRace = runnerProfiles.find((rp) => rp.raceId === selectedRace?.id);

  // Sync form fields whenever selectedRace changes
  useEffect(() => {
    const resolvedName = resolveInitialNameParts(existingForRace, latest, accountName);
    if (existingForRace) {
      setFirstName(resolvedName.firstName);
      setMiddleInitial(resolvedName.middleInitial);
      setLastName(resolvedName.lastName);
      setGender(existingForRace.gender);
      setAge(String(existingForRace.age));
      setEmergencyContactName(existingForRace.emergencyContactName || '');
      setEmergencyContactPhone(existingForRace.emergencyContactPhone || '');
      setShirtSize(existingForRace.shirtSize || initialShirtSize || '');
      setEntryCategory(runnerEntryCategory(existingForRace));
      setTeamName(existingForRace.teamName || '');
      setTeamMembers(existingForRace.teamMembers || [existingForRace.fullName, '']);
      setParentalConsentConfirmed(Boolean(existingForRace.parentalConsentConfirmed));
      setParentGuardianName(existingForRace.parentalGuardianName || '');
      setParentGuardianRelationship(existingForRace.parentalGuardianRelationship || '');
    } else {
      setFirstName((curr) => curr || resolvedName.firstName);
      setMiddleInitial((curr) => curr || resolvedName.middleInitial);
      setLastName((curr) => curr || resolvedName.lastName);
      setGender(latest?.gender || 'male');
      setAge(latest?.age ? String(latest.age) : '');
      setEmergencyContactName(latest?.emergencyContactName || '');
      setEmergencyContactPhone(latest?.emergencyContactPhone || '');
      setShirtSize(initialShirtSize || latest?.shirtSize || '');
      setEntryCategory('solo');
      setTeamName('');
      setTeamMembers(['', '']);
      setParentalConsentConfirmed(Boolean(latest?.parentalConsentConfirmed));
      setParentGuardianName(latest?.parentalGuardianName || '');
      setParentGuardianRelationship(latest?.parentalGuardianRelationship || '');
    }
    setCustomDistance('');
    setAcceptedRegistrationTerms(false);
    setMarketingOptIn(false);
    setTouchedFields({});
    setTouchedTeamMembers({});
    setSubmitAttempted(false);
    setLiveAnnouncement('');
    setPaymentReference('');
    setError('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedRace?.id]);

  useEffect(() => {
    if (existingForRace) {
      setDistance(existingForRace.distance);
    } else if (raceDistances.length > 0 && !raceDistances.some((d) => d.label === distance)) {
      setDistance(raceDistances[0].label);
    } else if (raceDistances.length === 0 && distance !== 'Custom') {
      setDistance('Custom');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedRace?.id, raceDistances.length]);

  useEffect(() => {
    setAppliedCoupon(null);
    setCouponError('');
  }, [selectedRace?.id, distance]);

  useEffect(() => {
    setCouponInput('');
  }, [selectedRace?.id]);

  useEffect(() => {
    if (!availableEntryCategories.includes(entryCategory)) {
      setEntryCategory(availableEntryCategories[0] || 'solo');
    }
  }, [availableEntryCategories, entryCategory]);

  // Keyboard shortcuts matching MyRaceEventsPanel: `/` focuses search, ArrowUp/ArrowDown step events
  useEffect(() => {
    if (inFormFlow || lightboxMedia) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const isFormField =
        target?.tagName === 'INPUT' ||
        target?.tagName === 'TEXTAREA' ||
        target?.tagName === 'SELECT' ||
        target?.isContentEditable;
      if (event.key === '/' && !isFormField && !event.ctrlKey && !event.metaKey && !event.altKey) {
        event.preventDefault();
        if (!isDesktop && hideStatusFilterRail && onFocusMobileSearch) {
          onFocusMobileSearch();
        } else {
          (isDesktop ? desktopSearchRef?.current : mobileSearchRef.current)?.focus();
        }
        return;
      }
      if (!isFormField && filteredRaces.length > 1) {
        if (event.key === 'ArrowDown') {
          event.preventDefault();
          const nextIdx = selectedIndex === -1 ? 0 : (selectedIndex + 1) % filteredRaces.length;
          setSelectedRaceId(filteredRaces[nextIdx].id);
        } else if (event.key === 'ArrowUp') {
          event.preventDefault();
          const prevIdx = selectedIndex === -1 ? 0 : (selectedIndex - 1 + filteredRaces.length) % filteredRaces.length;
          setSelectedRaceId(filteredRaces[prevIdx].id);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    inFormFlow,
    lightboxMedia,
    isDesktop,
    desktopSearchRef,
    hideStatusFilterRail,
    onFocusMobileSearch,
    filteredRaces,
    selectedIndex,
  ]);

  const stepSelectedRace = (delta: -1 | 1) => {
    if (filteredRaces.length === 0) return;
    if (selectedIndex === -1) {
      setSelectedRaceId(filteredRaces[0].id);
      return;
    }
    const nextIdx = (selectedIndex + delta + filteredRaces.length) % filteredRaces.length;
    setSelectedRaceId(filteredRaces[nextIdx].id);
  };

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) {
      setSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'));
      return;
    }
    setSortKey(key);
    setSortDir(key === 'name' || key === 'date' ? 'asc' : 'desc');
  };

  const renderSortMarker = (column: SortKey) => {
    if (sortKey !== column) return null;
    return (
      <span className="ml-1 font-mono text-red-700 dark:text-red-400" aria-hidden="true">
        {sortDir === 'asc' ? '↑' : '↓'}
      </span>
    );
  };

  const openLegalDoc = (legalDoc: LegalDocKey) => {
    window.dispatchEvent(new CustomEvent('racepulse:open-legal', { detail: legalDoc }));
  };

  const failValidation = (
    message: string,
    targetRef?: React.RefObject<HTMLInputElement | null>,
    targetFieldId?: string,
  ) => {
    setError(message);
    window.requestAnimationFrame(() => {
      if (targetRef?.current) {
        targetRef.current.focus();
      } else if (targetFieldId && typeof document !== 'undefined') {
        const el = document.getElementById(targetFieldId);
        if (el instanceof HTMLElement) {
          el.scrollIntoView({ block: 'center', behavior: 'smooth' });
          const radioTarget =
            targetFieldId === 'reg-distance'
              ? el.querySelector<HTMLInputElement>('input[type="radio"]:checked') ??
                el.querySelector<HTMLInputElement>('input[type="radio"]')
              : null;
          (radioTarget ?? el).focus({ preventScroll: true });
        } else {
          errorAlertRef.current?.focus();
        }
      } else {
        errorAlertRef.current?.focus();
      }
    });
  };

  const selectedDistancePreview = raceDistances.find((item) => item.label === distance);
  const selectedEntryFeePreview = selectedDistancePreview?.price || 0;
  const activeCouponForDistance =
    appliedCoupon && appliedCoupon.distance === distance ? appliedCoupon : null;
  const effectiveEntryFeePreview = activeCouponForDistance
    ? activeCouponForDistance.finalAmount
    : selectedEntryFeePreview;
  const requiresManualPaymentRef =
    !existingForRace &&
    !selectedRace?.onlinePaymentEnabled &&
    Boolean(selectedRace?.manualPaymentEnabled) &&
    effectiveEntryFeePreview > 0;

  const handleApplyCoupon = async () => {
    if (!selectedRace || !selectedDistancePreview || couponChecking) return;
    const normalized = normalizeCouponCode(couponInput);
    if (!normalized) {
      setAppliedCoupon(null);
      setCouponError('Enter a valid coupon code (3 to 32 letters, numbers, hyphens, or underscores).');
      return;
    }
    setCouponChecking(true);
    setCouponError('');
    try {
      const preview = await previewDistanceCoupon({
        raceId: selectedRace.id,
        distance: selectedDistancePreview.label,
        couponCode: normalized,
      });
      setAppliedCoupon(preview);
      setCouponInput(preview.code);
      setLiveAnnouncement(
        preview.isFreeComp
          ? `Coupon ${preview.code} applied. Total due is PHP 0.00.`
          : `Coupon ${preview.code} applied. Final fee is PHP ${preview.finalAmount.toFixed(2)}.`,
      );
    } catch (err: any) {
      setAppliedCoupon(null);
      setCouponError(err?.message || 'This coupon code is invalid or unavailable for this distance.');
    } finally {
      setCouponChecking(false);
    }
  };

  const handleRemoveCoupon = () => {
    setAppliedCoupon(null);
    setCouponInput('');
    setCouponError('');
    setLiveAnnouncement('Discount coupon removed.');
  };

  const guideInput: RegistrationGuideInput = {
    firstName,
    middleInitial,
    lastName,
    distance,
    customDistance,
    entryCategory,
    teamName,
    teamMembers,
    age,
    parentGuardianName,
    parentGuardianRelationship,
    parentalConsentConfirmed,
    emergencyContactName,
    emergencyContactPhone,
    requiresManualPaymentRef,
    paymentReference,
    acceptedRegistrationTerms,
  };

  const getFieldError = (field: RegistrationValidatedField): string | null => {
    if (!touchedFields[field] && !submitAttempted) return null;
    return validateRegistrationField(field, guideInput);
  };

  const handleFieldBlur = (field: RegistrationValidatedField, label: string, overrideInput?: Partial<RegistrationGuideInput>) => {
    setTouchedFields((prev) => ({ ...prev, [field]: true }));
    const nextErr = validateRegistrationField(field, { ...guideInput, ...overrideInput });
    if (announceTimerRef.current) {
      window.clearTimeout(announceTimerRef.current);
    }
    if (nextErr) {
      setLiveAnnouncement('');
      announceTimerRef.current = window.setTimeout(() => {
        setLiveAnnouncement(`${label}: ${nextErr}`);
      }, 450);
    } else {
      setLiveAnnouncement('');
    }
  };

  const jumpToField = (fieldId: string) => {
    if (typeof document === 'undefined') return;
    const el = document.getElementById(fieldId);
    if (!el) return;
    el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    if (el instanceof HTMLElement) {
      const radioTarget =
        fieldId === 'reg-distance'
          ? el.querySelector<HTMLInputElement>('input[type="radio"]:checked') ??
            el.querySelector<HTMLInputElement>('input[type="radio"]')
          : null;
      (radioTarget ?? el).focus({ preventScroll: true });
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitLockRef.current) return;
    setSubmitAttempted(true);
    if (!can('personal.register')) return failValidation('Registration is disabled for your account.');
    setError('');
    const validatedName = validatePersonNameParts({ firstName, middleInitial, lastName }, { uppercase: true });
    if (!validatedName.ok) {
      const targetRef =
        validatedName.field === 'firstName'
          ? firstNameInputRef
          : validatedName.field === 'middleInitial'
            ? middleInitialInputRef
            : lastNameInputRef;
      return failValidation(validatedName.error, targetRef);
    }
    if (!selectedRace) return failValidation('Please select which race you are registering for.');
    if (!existingForRace && distance === 'Custom' && !customDistance.trim()) {
      return failValidation(
        'Enter your custom distance label (for example, 15K Trail Run).',
        undefined,
        'reg-custom-distance',
      );
    }
    const parsedAge = parseInt(age, 10);
    if (!age || Number.isNaN(parsedAge) || parsedAge < 1 || parsedAge > 120) {
      return failValidation('Please enter a valid age between 1 and 120.', ageInputRef);
    }
    if (parsedAge < 13) {
      if (!parentGuardianName.trim()) {
        return failValidation(
          'Enter the parent or legal guardian full name for participants under 13.',
          undefined,
          'reg-guardian-name',
        );
      }
      if (!parentGuardianRelationship.trim()) {
        return failValidation(
          'Specify the guardian relationship (e.g., Mother, Father, Legal Guardian).',
          undefined,
          'reg-guardian-rel',
        );
      }
      if (!parentalConsentConfirmed) {
        return failValidation(
          'Verifiable parental or legal guardian consent is required for participants under 13.',
          undefined,
          'reg-parental-consent',
        );
      }
    }
    if (!emergencyContactName.trim()) {
      return failValidation('Please enter an emergency contact person.', emergencyNameInputRef);
    }
    if (emergencyContactPhone.trim().length < 4) {
      return failValidation('Please enter a valid emergency contact number.', emergencyPhoneInputRef);
    }
    if (!acceptedRegistrationTerms) {
      return failValidation(
        'Please accept the Terms of Service, Privacy Policy, Refund Policy, and Cookie Policy before submitting.',
        undefined,
        'reg-terms-consent',
      );
    }

    const termsAcceptedAt = existingForRace?.termsAcceptedAt || new Date().toISOString();
    const finalDistance = distance === 'Custom' ? customDistance.trim() || 'Custom Run' : distance;
    const memberCount = entryMemberCount[entryCategory];
    const normalizedMembers =
      entryCategory === 'solo'
        ? [validatedName.fullName]
        : [validatedName.fullName, ...teamMembers.slice(1, memberCount).map((member) => member.trim())];
    if (entryCategory !== 'solo' && !teamName.trim()) {
      return failValidation('Please enter your team name.', undefined, 'reg-team-name');
    }
    const missingMemberOffset = normalizedMembers.findIndex((member) => !member);
    if (missingMemberOffset !== -1) {
      return failValidation(
        `Enter all ${memberCount} ${entryCategoryLabels[entryCategory]} member names.`,
        undefined,
        `reg-team-member-${missingMemberOffset + 1}`,
      );
    }

    const selectedDistance = raceDistances.find((item) => item.label === distance);
    const activeCoupon =
      appliedCoupon && appliedCoupon.distance === finalDistance ? appliedCoupon : null;
    if (
      !existingForRace &&
      selectedDistance?.hasCoupons &&
      (selectedRace.onlinePaymentEnabled || selectedRace.manualPaymentEnabled) &&
      couponInput.trim() &&
      !activeCoupon
    ) {
      return failValidation(
        'Click Apply to verify your coupon code, or clear the coupon box before continuing.',
        undefined,
        'reg-coupon-code',
      );
    }
    const effectiveFee = activeCoupon ? activeCoupon.finalAmount : selectedDistance?.price || 0;
    const shouldPayOnline = !existingForRace && !!selectedRace.onlinePaymentEnabled && (selectedDistance?.price || 0) > 0;
    const shouldUseManualPayment =
      !existingForRace &&
      !selectedRace.onlinePaymentEnabled &&
      !!selectedRace.manualPaymentEnabled &&
      (selectedDistance?.price || 0) > 0;
    if (shouldUseManualPayment && effectiveFee > 0 && paymentReference.trim().length < 4) {
      return failValidation(
        'Enter the payment reference number from your GCash or bank transaction.',
        undefined,
        'reg-payment-ref',
      );
    }

    submitLockRef.current = true;
    setSaving(true);
    try {
      const serverPayload = {
        raceId: selectedRace.id,
        distance: finalDistance,
        entryCategory,
        fullName: entryCategory === 'solo' ? validatedName.fullName : teamName.trim().toUpperCase(),
        firstName: validatedName.firstName,
        ...(validatedName.middleInitial ? { middleInitial: validatedName.middleInitial } : {}),
        lastName: validatedName.lastName,
        gender,
        age: parsedAge,
        emergencyContactName: emergencyContactName.trim().toUpperCase(),
        emergencyContactPhone: emergencyContactPhone.trim(),
        ...(parsedAge < 13
          ? {
              parentalConsentConfirmed: true,
              parentalGuardianName: parentGuardianName.trim().toUpperCase(),
              parentalGuardianRelationship: parentGuardianRelationship.trim().toUpperCase(),
            }
          : {}),
        termsAcceptedAt,
        marketingOptIn,
        ...(shirtSize ? { shirtSize } : {}),
        ...(entryCategory !== 'solo'
          ? {
              teamName: teamName.trim().toUpperCase(),
              teamMembers: normalizedMembers.map((member) => member.toUpperCase()),
            }
          : {}),
        ...(activeCoupon ? { couponCode: activeCoupon.code } : {}),
      };

      if (shouldPayOnline) {
        const signals = buildHumanFormSignals(honeypot, formOpenedAtRef.current, turnstileToken);
        const checkout = await createPayMongoCheckout(serverPayload, signals);
        if (checkout.compCompleted === true) {
          setConfirmation({ registration: checkout.registration, wasUpdate: false });
          return;
        }
        window.location.assign(checkout.checkoutUrl);
        return;
      }

      if (shouldUseManualPayment && activeCoupon) {
        const signals = buildHumanFormSignals(honeypot, formOpenedAtRef.current, '');
        const manualResult = await createManualCouponRegistration({
          registration: serverPayload,
          couponCode: activeCoupon.code,
          paymentReference: effectiveFee > 0 ? paymentReference.trim().toUpperCase() : undefined,
          signals,
        });
        setConfirmation({ registration: manualResult.registration, wasUpdate: false });
        return;
      }

      const selectedDistanceKm = selectedDistance?.km ?? null;
      const buildRecord = (bibNumber: string): RunnerProfile => ({
        uid,
        raceId: selectedRace.id,
        fullName: entryCategory === 'solo' ? validatedName.fullName : teamName.trim().toUpperCase(),
        firstName: validatedName.firstName,
        ...(existingForRace || validatedName.middleInitial ? { middleInitial: validatedName.middleInitial } : {}),
        lastName: validatedName.lastName,
        bibNumber,
        distance: finalDistance,
        entryCategory,
        gender,
        age: parsedAge,
        emergencyContactName: emergencyContactName.trim().toUpperCase(),
        emergencyContactPhone: emergencyContactPhone.trim(),
        createdAt: existingForRace?.createdAt || new Date().toISOString(),
        termsAcceptedAt,
        marketingOptIn,
        ...(parsedAge < 13
          ? {
              parentalConsentConfirmed: true,
              parentalGuardianName: parentGuardianName.trim().toUpperCase(),
              parentGuardianRelationship: parentGuardianRelationship.trim().toUpperCase(),
            }
          : {}),
        ...(existingForRace?.chipId ? { chipId: existingForRace.chipId } : {}),
        ...(existingForRace?.kitClaimedAt ? { kitClaimedAt: existingForRace.kitClaimedAt } : {}),
        ...(shirtSize ? { shirtSize } : {}),
        ...(entryCategory !== 'solo'
          ? {
              teamName: teamName.trim().toUpperCase(),
              teamMembers: normalizedMembers.map((member) => member.toUpperCase()),
            }
          : {}),
        ...(shouldUseManualPayment
          ? {
              paymentStatus: 'pending' as const,
              paymentMethod: 'manual',
              paymentAmount: selectedDistance!.price,
              paymentReference: paymentReference.trim().toUpperCase(),
            }
          : {}),
      });

      const runnerRef = doc(db, 'runners', `${uid}_${selectedRace.id}`);
      let record: RunnerProfile;
      if (existingForRace) {
        record = buildRecord(existingForRace.bibNumber);
        const updatePatch = buildRunnerProfileUpdatePatch(existingForRace, record);
        if (Object.keys(updatePatch).length > 0) {
          await updateDoc(runnerRef, updatePatch);
        }
      } else {
        const counterRef = doc(db, 'bibCounters', bibCounterDocId(selectedRace.id, finalDistance, entryCategory));
        record = await runTransaction(db, async (tx) => {
          const [existingSnap, counterSnap] = await Promise.all([
            tx.get(runnerRef),
            tx.get(counterRef),
          ]);
          if (existingSnap.exists()) {
            const existingData = existingSnap.data() as RunnerProfile;
            const existingBib = String(existingData.bibNumber || '');
            const merged = buildRecord(existingBib || formatGeneratedBib(selectedDistanceKm, entryCategory, 1));
            const updatePatch = buildRunnerProfileUpdatePatch(existingData, merged);
            if (Object.keys(updatePatch).length > 0) {
              tx.update(runnerRef, updatePatch);
            }
            return { ...existingData, ...updatePatch };
          }
          const next = (counterSnap.exists() ? Number(counterSnap.data().count || 0) : 0) + 1;
          const nextBib = formatGeneratedBib(selectedDistanceKm, entryCategory, next);
          const created = buildRecord(nextBib);
          tx.set(counterRef, { count: next, raceId: selectedRace.id });
          tx.set(runnerRef, created);
          return created;
        });
      }
      setConfirmation({ registration: record, wasUpdate: !!existingForRace });
    } catch (err: any) {
      if (shouldPayOnline) setTurnstileNonce((n) => n + 1);
      failValidation(err.message || 'Failed to save your race profile.');
    } finally {
      submitLockRef.current = false;
      setSaving(false);
    }
  };

  if (confirmation) {
    const confirmedRace = races.find((race) => race.id === confirmation.registration.raceId);
    return (
      <RegistrationConfirmation
        race={confirmedRace}
        registration={confirmation.registration}
        updated={confirmation.wasUpdate}
        onViewMyRace={onSaved}
        onOpenEngraving={onOpenEngraving}
        onRegisterAnother={() => {
          setConfirmation(null);
          setShowForm(false);
          setMobileInspecting(false);
          setError('');
        }}
      />
    );
  }

  if (paymentReturn?.status === 'paid') {
    return (
      <div className="max-w-xl mx-auto px-3 sm:px-4 py-3 space-y-4">
        <RegistrationProgress currentStep={3} />
        <div className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] p-4 sm:p-6 text-center space-y-4">
          <div className="w-12 h-12 rounded-full mx-auto bg-emerald-500/10 border border-emerald-500/25 flex items-center justify-center text-emerald-700 dark:text-emerald-400">
            <CheckCircle2 className="w-7 h-7" aria-hidden="true" />
          </div>
          <div>
            <h2 className="text-lg font-semibold font-display uppercase text-[var(--text-primary)]">
              Race registration confirmed
            </h2>
            <p className="text-xs font-semibold uppercase tracking-[0.16em] text-emerald-700 dark:text-emerald-400 mt-1">
              Payment verified
            </p>
            <p className="text-xs text-[var(--text-secondary)] mt-1.5">
              Your PayMongo payment was confirmed securely. Your race pass is ready in My Races.
            </p>
          </div>
          <div className={`grid grid-cols-1 ${onOpenEngraving ? 'sm:grid-cols-2' : ''} gap-2`}>
            <button
              type="button"
              onClick={onSaved}
              className="min-h-11 w-full py-2.5 rounded-xl font-display font-semibold uppercase text-xs tracking-widest text-white bg-red-700 hover:bg-red-600 transition cursor-pointer"
            >
              Open My Races
            </button>
            {onOpenEngraving && (
              <button
                type="button"
                onClick={onOpenEngraving}
                className="min-h-11 w-full py-2.5 rounded-xl font-display font-semibold uppercase text-xs tracking-widest border border-red-600/35 bg-red-600/10 hover:bg-red-700 hover:text-white text-red-700 dark:text-red-400 inline-flex items-center justify-center gap-1.5 transition cursor-pointer"
              >
                <Award className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>Engraving</span>
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  const handleStartRegistration = (race: Race) => {
    const redirectUrl = getRaceRegistrationRedirectUrl(race);
    if (redirectUrl) {
      openExternalRegistrationUrl(redirectUrl);
      return;
    }
    setSelectedRaceId(race.id);
    setShowForm(true);
  };

  if (showForm && selectedRace) {
    const activeRedirectUrl = getRaceRegistrationRedirectUrl(selectedRace);
    if (activeRedirectUrl) {
      return (
        <div className="max-w-2xl mx-auto px-3 sm:px-4 py-6 space-y-4">
          <button
            type="button"
            onClick={() => setShowForm(false)}
            className="min-h-11 py-1 text-xs font-semibold text-[var(--text-secondary)] hover:text-red-700 dark:hover:text-red-400 inline-flex items-center gap-2 transition cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" aria-hidden="true" /> Back to Event Details
          </button>
          <div className="glass-panel p-5 sm:p-6 space-y-4">
            <div className="space-y-1.5">
              <h2 className="text-base sm:text-lg font-semibold font-display text-[var(--text-primary)]">
                External registration for {selectedRace.name}
              </h2>
              <p className="text-xs text-[var(--text-secondary)]">
                This event uses an external registration page configured by the organizer. Continue below to register outside RacePulsePH.
              </p>
            </div>
            <p className="break-all rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] px-3 py-2 font-mono text-xs text-[var(--text-secondary)]">
              {activeRedirectUrl}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <a
                href={activeRedirectUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="min-h-11 px-4 rounded-xl bg-red-700 hover:bg-red-600 text-white text-xs font-semibold inline-flex items-center justify-center gap-2 transition-colors"
              >
                <ExternalLink className="w-4 h-4" aria-hidden="true" />
                <span>Open External Registration</span>
                <span className="sr-only"> (opens in a new tab)</span>
              </a>
              <button
                type="button"
                onClick={() => setShowForm(false)}
                className="min-h-11 px-4 rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] hover:bg-[var(--surface-hover)] text-xs font-semibold text-[var(--text-primary)] cursor-pointer"
              >
                Back to Event Details
              </button>
            </div>
          </div>
        </div>
      );
    }
    const selectedDistanceObj = raceDistances.find((item) => item.label === distance);
    const entryFee = selectedDistanceObj?.price || 0;
    const finalEntryFee = activeCouponForDistance ? activeCouponForDistance.finalAmount : entryFee;
    const isFreeCompByCoupon = Boolean(activeCouponForDistance?.isFreeComp);
    const showCouponBox =
      !existingForRace &&
      entryFee > 0 &&
      Boolean(selectedRace.onlinePaymentEnabled || selectedRace.manualPaymentEnabled) &&
      Boolean(selectedDistanceObj?.hasCoupons);
    const passedOnFee = selectedRace.onlinePaymentEnabled && selectedRace.paymentFeeMode === 'passed_on';
    const readiness = evaluateRegistrationReadiness(guideInput);
    const paymentSummary = summarizeRacePaymentMode(selectedRace, existingForRace ? 0 : finalEntryFee);
    const useRadioDistanceCards = !existingForRace && raceDistances.length >= 1 && raceDistances.length <= 5;

    const firstNameError = getFieldError('firstName');
    const middleInitialError = getFieldError('middleInitial');
    const lastNameError = getFieldError('lastName');
    const customDistanceError = getFieldError('customDistance');
    const teamNameError = getFieldError('teamName');
    const ageError = getFieldError('age');
    const guardianNameError = getFieldError('parentGuardianName');
    const guardianRelError = getFieldError('parentGuardianRelationship');
    const parentalConsentError = getFieldError('parentalConsentConfirmed');
    const emergencyNameError = getFieldError('emergencyContactName');
    const emergencyPhoneError = getFieldError('emergencyContactPhone');
    const paymentRefError = getFieldError('paymentReference');
    const termsError = getFieldError('acceptedRegistrationTerms');

    return (
      <div className="max-w-6xl mx-auto px-3 sm:px-4 py-3 pb-32 min-[600px]:pb-6 space-y-4">
        <div aria-live="polite" className="sr-only">
          {liveAnnouncement}
        </div>

        <RegistrationProgress currentStep={2} raceName={selectedRace.name} />

        {/* Compact Mobile Readiness Checklist Bar */}
        <div className="lg:hidden rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] p-3 space-y-2">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="font-semibold text-[var(--text-primary)]">
              Step 2 Checklist ({readiness.completedCount}/{readiness.totalCount} ready)
            </span>
            <span className="font-mono font-semibold tabular-nums text-red-700 dark:text-red-400">
              {readiness.percent}%
            </span>
          </div>
          <div
            role="progressbar"
            aria-label="Registration form readiness"
            aria-valuenow={readiness.percent}
            aria-valuemin={0}
            aria-valuemax={100}
            className="h-1.5 w-full rounded-full bg-[var(--surface-inset)] overflow-hidden"
          >
            <div
              className="h-full rounded-full bg-red-700 transition-all duration-200"
              style={{ width: `${readiness.percent}%` }}
            />
          </div>
          <div className="flex flex-wrap gap-1.5">
            {readiness.items.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => jumpToField(item.targetFieldId)}
                className={`min-h-11 px-2.5 py-1.5 rounded-md border text-xs font-semibold inline-flex items-center gap-1 cursor-pointer ${
                  item.done
                    ? 'border-emerald-600/30 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300'
                    : 'border-[var(--border-default)] bg-[var(--surface-inset)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                {item.done && <Check className="w-3 h-3 shrink-0" aria-hidden="true" />}
                <span>{item.label}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
          <div className="lg:col-span-7 rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] p-3 sm:p-5 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => setShowForm(false)}
                className="min-h-11 py-1 text-xs font-semibold text-[var(--text-secondary)] hover:text-red-700 dark:hover:text-red-400 inline-flex items-center gap-2 transition cursor-pointer"
              >
                <ArrowLeft className="w-4 h-4" aria-hidden="true" /> Back to Event Details
              </button>
              {onOpenGuide && (
                <button
                  type="button"
                  onClick={onOpenGuide}
                  className="min-h-11 lg:min-h-9 px-3 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] hover:bg-[var(--surface-hover)] text-xs font-semibold text-[var(--text-primary)] inline-flex items-center gap-1.5 cursor-pointer transition-colors"
                >
                  <HelpCircle className="w-3.5 h-3.5 text-red-700 dark:text-red-400 shrink-0" aria-hidden="true" />
                  <span>Registration Guide</span>
                </button>
              )}
            </div>

            <div>
              <h2
                ref={formHeadingRef}
                id="runner-registration-heading"
                tabIndex={-1}
                className="text-base sm:text-lg font-semibold font-display uppercase tracking-tight text-[var(--text-primary)] focus:outline-none"
              >
                {existingForRace ? 'Update Registration for' : 'Register for'} {selectedRace.name}
              </h2>
              <p className="text-xs text-[var(--text-secondary)] mt-1">
                Complete the four guided sections below to link your account to an official race bib and QR pass.
              </p>
            </div>

            <form
              id="runner-registration-form"
              aria-labelledby="runner-registration-heading"
              onSubmit={handleSubmit}
              className="space-y-5"
              noValidate
            >
              <fieldset className="contents" disabled={!can('personal.register')}>
                <fieldset className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-inset)]/45 p-3.5 sm:p-4 space-y-4">
                  <legend className="px-1.5 text-xs font-semibold uppercase tracking-wider text-red-700 dark:text-red-400">
                    1. Athlete Identity
                  </legend>

                  <div className="grid grid-cols-12 gap-3">
                    <div className="col-span-8 sm:col-span-5">
                      <label
                        htmlFor="reg-first-name"
                        className="block text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)] mb-1.5"
                      >
                        First Name <span className="text-red-700 dark:text-red-400">*</span>
                      </label>
                      <div className="relative">
                        <User
                          className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-[var(--text-secondary)] pointer-events-none"
                          aria-hidden="true"
                        />
                        <input
                          ref={firstNameInputRef}
                          id="reg-first-name"
                          name="firstName"
                          type="text"
                          required
                          maxLength={50}
                          autoComplete="given-name"
                          enterKeyHint="next"
                          aria-invalid={Boolean(firstNameError)}
                          aria-describedby={firstNameError ? 'reg-first-name-error' : undefined}
                          value={firstName}
                          onChange={(e) => {
                            const val = e.target.value.toUpperCase();
                            setFirstName(val);
                            if (liveAnnouncement) setLiveAnnouncement('');
                          }}
                          onBlur={() => handleFieldBlur('firstName', 'First Name')}
                          className={`w-full min-h-11 glass-inset pl-10 pr-3 py-2.5 text-base sm:text-sm font-semibold text-[var(--text-primary)] focus:outline-none focus:ring-2 ${
                            firstNameError
                              ? 'border-red-600 focus:ring-red-600'
                              : 'focus:ring-red-600 dark:focus:ring-red-400'
                          }`}
                          placeholder="EX: JUAN"
                        />
                      </div>
                      {firstNameError && (
                        <p id="reg-first-name-error" className="mt-1.5 text-xs font-semibold text-red-700 dark:text-red-400 flex items-center gap-1">
                          <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                          <span>{firstNameError}</span>
                        </p>
                      )}
                    </div>

                    <div className="col-span-4 sm:col-span-2">
                      <label
                        htmlFor="reg-middle-initial"
                        className="block text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)] mb-1.5"
                      >
                        M.I.
                      </label>
                      <input
                        ref={middleInitialInputRef}
                        id="reg-middle-initial"
                        name="middleInitial"
                        type="text"
                        maxLength={3}
                        autoComplete="additional-name"
                        enterKeyHint="next"
                        aria-invalid={Boolean(middleInitialError)}
                        aria-describedby={middleInitialError ? 'reg-middle-initial-error' : undefined}
                        value={middleInitial}
                        onChange={(e) => setMiddleInitial(e.target.value.toUpperCase())}
                        onBlur={() => {
                          let normalized = middleInitial;
                          if (isValidMiddleInitialInput(middleInitial)) {
                            normalized = normalizeMiddleInitial(middleInitial);
                            setMiddleInitial(normalized);
                          }
                          handleFieldBlur('middleInitial', 'Middle Initial', { middleInitial: normalized });
                        }}
                        className={`w-full min-h-11 glass-inset px-3 py-2.5 text-base sm:text-sm font-semibold text-center uppercase text-[var(--text-primary)] focus:outline-none focus:ring-2 ${
                          middleInitialError
                            ? 'border-red-600 focus:ring-red-600'
                            : 'focus:ring-red-600 dark:focus:ring-red-400'
                        }`}
                        placeholder="A."
                      />
                      {middleInitialError && (
                        <p id="reg-middle-initial-error" className="mt-1.5 text-xs font-semibold text-red-700 dark:text-red-400">
                          {middleInitialError}
                        </p>
                      )}
                    </div>

                    <div className="col-span-12 sm:col-span-5">
                      <label
                        htmlFor="reg-last-name"
                        className="block text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)] mb-1.5"
                      >
                        Last Name <span className="text-red-700 dark:text-red-400">*</span>
                      </label>
                      <input
                        ref={lastNameInputRef}
                        id="reg-last-name"
                        name="lastName"
                        type="text"
                        required
                        maxLength={50}
                        autoComplete="family-name"
                        enterKeyHint="next"
                        aria-invalid={Boolean(lastNameError)}
                        aria-describedby={lastNameError ? 'reg-last-name-error' : undefined}
                        value={lastName}
                        onChange={(e) => setLastName(e.target.value.toUpperCase())}
                        onBlur={() => handleFieldBlur('lastName', 'Last Name')}
                        className={`w-full min-h-11 glass-inset px-4 py-2.5 text-base sm:text-sm font-semibold text-[var(--text-primary)] focus:outline-none focus:ring-2 ${
                          lastNameError
                            ? 'border-red-600 focus:ring-red-600'
                            : 'focus:ring-red-600 dark:focus:ring-red-400'
                        }`}
                        placeholder="EX: DELA CRUZ"
                      />
                      {lastNameError && (
                        <p id="reg-last-name-error" className="mt-1.5 text-xs font-semibold text-red-700 dark:text-red-400 flex items-center gap-1">
                          <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                          <span>{lastNameError}</span>
                        </p>
                      )}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label
                        htmlFor="reg-gender"
                        className="block text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)] mb-1.5"
                      >
                        Gender
                      </label>
                      <Select
                        id="reg-gender"
                        value={gender}
                        onChange={(value) => setGender(value as Gender)}
                        surface="inset"
                        size="md"
                        options={[
                          { value: 'male', label: 'Male' },
                          { value: 'female', label: 'Female' },
                        ]}
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="reg-age"
                        className="block text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)] mb-1.5"
                      >
                        Age <span className="text-red-700 dark:text-red-400">*</span>
                      </label>
                      <input
                        ref={ageInputRef}
                        id="reg-age"
                        name="age"
                        type="text"
                        inputMode="numeric"
                        pattern="[0-9]*"
                        required
                        maxLength={3}
                        enterKeyHint="next"
                        aria-invalid={Boolean(ageError)}
                        aria-describedby={ageError ? 'reg-age-help reg-age-error' : 'reg-age-help'}
                        value={age}
                        onChange={(e) => setAge(e.target.value.replace(/[^\d]/g, '').slice(0, 3))}
                        onBlur={() => handleFieldBlur('age', 'Age')}
                        className={`w-full min-h-11 glass-inset px-4 py-2.5 text-base sm:text-sm font-semibold tabular-nums text-[var(--text-primary)] focus:outline-none focus:ring-2 ${
                          ageError
                            ? 'border-red-600 focus:ring-red-600'
                            : 'focus:ring-red-600 dark:focus:ring-red-400'
                        }`}
                        placeholder="EX: 27"
                      />
                      <p id="reg-age-help" className="text-xs text-[var(--text-secondary)] mt-1">
                        Used to place you in the right age category on race reports.
                      </p>
                      {ageError && (
                        <p id="reg-age-error" className="mt-1 text-xs font-semibold text-red-700 dark:text-red-400 flex items-center gap-1">
                          <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                          <span>{ageError}</span>
                        </p>
                      )}
                    </div>
                  </div>

                  {age !== '' && !Number.isNaN(Number(age)) && Number(age) >= 1 && Number(age) < 13 && (
                    <div className="rounded-xl border border-amber-600/40 bg-amber-500/10 p-3.5 space-y-3">
                      <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-amber-900 dark:text-amber-300">
                        <ShieldCheck className="w-4 h-4 shrink-0" aria-hidden="true" />
                        Verifiable Parental Consent (Under 13 / COPPA &amp; GDPR-K)
                      </div>
                      <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                        This participant is under 13 years old. A parent or legal guardian aged 18 or older must authorize this
                        race entry and the publication of event timing records.
                      </p>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <label
                            htmlFor="reg-guardian-name"
                            className="block text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)] mb-1.5"
                          >
                            Parent / Legal Guardian Name <span className="text-red-700 dark:text-red-400">*</span>
                          </label>
                          <input
                            id="reg-guardian-name"
                            name="parentGuardianName"
                            type="text"
                            required
                            maxLength={100}
                            aria-invalid={Boolean(guardianNameError)}
                            aria-describedby={guardianNameError ? 'reg-guardian-name-error' : undefined}
                            value={parentGuardianName}
                            onChange={(e) => setParentGuardianName(e.target.value)}
                            onBlur={() => handleFieldBlur('parentGuardianName', 'Parent or Guardian Name')}
                            placeholder="EX: MARIA DELA CRUZ"
                            className="w-full min-h-11 glass-inset px-4 py-2 text-base sm:text-sm font-semibold text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-red-600 dark:focus:ring-red-400"
                          />
                          {guardianNameError && (
                            <p id="reg-guardian-name-error" className="mt-1 text-xs font-semibold text-red-700 dark:text-red-400">
                              {guardianNameError}
                            </p>
                          )}
                        </div>
                        <div>
                          <label
                            htmlFor="reg-guardian-rel"
                            className="block text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)] mb-1.5"
                          >
                            Relationship <span className="text-red-700 dark:text-red-400">*</span>
                          </label>
                          <input
                            id="reg-guardian-rel"
                            name="parentGuardianRelationship"
                            type="text"
                            required
                            maxLength={40}
                            aria-invalid={Boolean(guardianRelError)}
                            aria-describedby={guardianRelError ? 'reg-guardian-rel-error' : undefined}
                            value={parentGuardianRelationship}
                            onChange={(e) => setParentGuardianRelationship(e.target.value)}
                            onBlur={() => handleFieldBlur('parentGuardianRelationship', 'Guardian Relationship')}
                            placeholder="Mother, Father, Guardian"
                            className="w-full min-h-11 glass-inset px-4 py-2 text-base sm:text-sm font-semibold text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-red-600 dark:focus:ring-red-400"
                          />
                          {guardianRelError && (
                            <p id="reg-guardian-rel-error" className="mt-1 text-xs font-semibold text-red-700 dark:text-red-400">
                              {guardianRelError}
                            </p>
                          )}
                        </div>
                      </div>
                      <div className="flex items-start gap-2 pt-1">
                        <input
                          id="reg-parental-consent"
                          type="checkbox"
                          aria-invalid={Boolean(parentalConsentError)}
                          aria-describedby={parentalConsentError ? 'reg-parental-consent-error' : undefined}
                          checked={parentalConsentConfirmed}
                          onChange={(e) => {
                            const checked = e.target.checked;
                            setParentalConsentConfirmed(checked);
                            handleFieldBlur('parentalConsentConfirmed', 'Parental Consent', {
                              parentalConsentConfirmed: checked,
                            });
                          }}
                          className="rp-checkbox shrink-0"
                        />
                        <div className="pt-2 text-xs text-[var(--text-primary)] leading-relaxed flex-1 min-w-0 space-y-2">
                          <label htmlFor="reg-parental-consent" className="cursor-pointer block">
                            I certify that I am the parent or legal guardian (aged 18+) of this minor participant and grant
                            verifiable parental consent for race participation, emergency contact use, and event timing under the
                            Privacy Policy.
                          </label>
                          {parentalConsentError && (
                            <p id="reg-parental-consent-error" className="text-xs font-semibold text-red-700 dark:text-red-400">
                              {parentalConsentError}
                            </p>
                          )}
                          <div>
                            <a
                              href="/privacy-policy"
                              onClick={(e) => {
                                e.stopPropagation();
                                if (!isClientNavigationClick(e)) return;
                                e.preventDefault();
                                openLegalDoc('privacy');
                              }}
                              className="inline-flex items-center whitespace-nowrap min-h-11 lg:min-h-8 px-2.5 py-1 rounded-lg border border-[var(--border-default)] bg-[var(--surface-card)] text-xs font-semibold text-red-700 dark:text-red-400 underline underline-offset-2 hover:border-red-600/50 hover:bg-red-50 dark:hover:bg-red-950/30 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400"
                            >
                              Read Privacy Policy
                            </a>
                          </div>
                        </div>
                      </div>
                    </div>
                  )}
                </fieldset>

                <fieldset className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-inset)]/45 p-3.5 sm:p-4 space-y-4">
                  <legend className="px-1.5 text-xs font-semibold uppercase tracking-wider text-red-700 dark:text-red-400">
                    2. Race Distance &amp; Category
                  </legend>

                  <div>
                    <span
                      id="reg-distance-label"
                      className="block text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)] mb-2"
                    >
                      Choose Distance
                    </span>
                    {existingForRace ? (
                      <div className="glass-inset px-4 py-3 text-sm font-semibold text-[var(--text-primary)] flex items-center gap-2">
                        <MapPin className="w-4 h-4 text-red-700 dark:text-red-400" aria-hidden="true" />
                        <span>{existingForRace.distance}</span>
                      </div>
                    ) : useRadioDistanceCards ? (
                      <div
                        id="reg-distance"
                        tabIndex={-1}
                        role="radiogroup"
                        aria-labelledby="reg-distance-label"
                        className="grid grid-cols-2 sm:grid-cols-3 gap-2 focus:outline-none"
                      >
                        {raceDistances.map((d) => {
                          const checked = distance === d.label;
                          return (
                            <label
                              key={d.id}
                              className={`min-h-11 rounded-xl border px-3 py-2.5 cursor-pointer flex items-center justify-between gap-2 transition-colors focus-within:ring-2 focus-within:ring-red-600 dark:focus-within:ring-red-400 ${
                                checked
                                  ? 'border-red-600 bg-red-600/10 text-[var(--text-primary)]'
                                  : 'border-[var(--border-default)] bg-[var(--surface-card)] text-[var(--text-secondary)] hover:border-red-600/50 hover:text-[var(--text-primary)]'
                              }`}
                            >
                              <input
                                type="radio"
                                name="reg-distance-choice"
                                value={d.label}
                                checked={checked}
                                onChange={() => setDistance(d.label)}
                                className="sr-only"
                              />
                              <span className="text-xs font-semibold text-[var(--text-primary)] truncate">
                                {d.label}
                              </span>
                              <span className="font-mono text-xs font-semibold tabular-nums text-red-700 dark:text-red-400 shrink-0">
                                {d.price > 0 ? `₱${d.price.toFixed(0)}` : 'Free'}
                              </span>
                            </label>
                          );
                        })}
                        <label
                          className={`min-h-11 rounded-xl border px-3 py-2.5 cursor-pointer flex items-center justify-between gap-2 transition-colors focus-within:ring-2 focus-within:ring-red-600 dark:focus-within:ring-red-400 ${
                            distance === 'Custom'
                              ? 'border-red-600 bg-red-600/10 text-[var(--text-primary)]'
                              : 'border-[var(--border-default)] bg-[var(--surface-card)] text-[var(--text-secondary)] hover:border-red-600/50 hover:text-[var(--text-primary)]'
                          }`}
                        >
                          <input
                            type="radio"
                            name="reg-distance-choice"
                            value="Custom"
                            checked={distance === 'Custom'}
                            onChange={() => setDistance('Custom')}
                            className="sr-only"
                          />
                          <span className="text-xs font-semibold text-[var(--text-primary)] truncate">Custom</span>
                          <span className="font-mono text-xs text-[var(--text-secondary)] shrink-0">Open</span>
                        </label>
                      </div>
                    ) : (
                      <Select
                        id="reg-distance"
                        value={distance}
                        onChange={setDistance}
                        leadingIcon={<MapPin className="w-4 h-4" aria-hidden="true" />}
                        surface="inset"
                        size="md"
                        options={[
                          ...raceDistances.map((d) => ({
                            value: d.label,
                            label: `${d.label}${d.price > 0 ? ` (PHP ${d.price.toFixed(0)})` : ' (Free)'}`,
                          })),
                          { value: 'Custom', label: 'Custom Distance...' },
                        ]}
                      />
                    )}
                    {!existingForRace && raceDistances.length === 0 && (
                      <p className="text-xs text-[var(--text-secondary)] mt-2 pl-1">
                        This race has no preset distances yet. Enter your distance label below.
                      </p>
                    )}
                  </div>

                  {!existingForRace && distance === 'Custom' && (
                    <div>
                      <label
                        htmlFor="reg-custom-distance"
                        className="block text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)] mb-1.5"
                      >
                        Custom Distance Label <span className="text-red-700 dark:text-red-400">*</span>
                      </label>
                      <input
                        id="reg-custom-distance"
                        name="customDistance"
                        type="text"
                        required
                        aria-invalid={Boolean(customDistanceError)}
                        aria-describedby={customDistanceError ? 'reg-custom-distance-error' : undefined}
                        value={customDistance}
                        onChange={(e) => setCustomDistance(e.target.value.toUpperCase())}
                        onBlur={() => handleFieldBlur('customDistance', 'Custom Distance')}
                        className="w-full min-h-11 glass-inset px-4 py-2.5 text-base sm:text-sm font-semibold text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-red-600 dark:focus:ring-red-400"
                        placeholder="EX: 15K TRAIL RUN"
                      />
                      {customDistanceError && (
                        <p id="reg-custom-distance-error" className="mt-1 text-xs font-semibold text-red-700 dark:text-red-400">
                          {customDistanceError}
                        </p>
                      )}
                    </div>
                  )}

                  <div>
                    <span className="block text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)] mb-2">
                      Entry Category
                    </span>
                    {existingForRace ? (
                      <div className="glass-inset px-4 py-3 text-sm font-semibold text-[var(--text-primary)] flex items-center gap-2">
                        <Users2 className="w-4 h-4 text-red-700 dark:text-red-400" aria-hidden="true" />
                        <span>{entryCategoryLabels[runnerEntryCategory(existingForRace)]}</span>
                      </div>
                    ) : (
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2" role="group" aria-label="Entry category">
                        {availableEntryCategories.map((category) => (
                          <button
                            key={category}
                            type="button"
                            onClick={() => setEntryCategory(category)}
                            aria-pressed={entryCategory === category}
                            className={`min-h-11 rounded-xl border px-3 py-2 text-xs font-semibold uppercase tracking-wide transition cursor-pointer ${
                              entryCategory === category
                                ? 'border-red-600 bg-red-600/10 text-red-700 dark:text-red-400'
                                : 'border-[var(--border-default)] bg-[var(--surface-card)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                            }`}
                          >
                            {entryCategoryLabels[category]}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>

                  {entryCategory !== 'solo' && (
                    <div className="glass-inset p-4 space-y-3">
                      <div>
                        <label
                          htmlFor="reg-team-name"
                          className="block text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)] mb-1.5"
                        >
                          {entryCategoryLabels[entryCategory]} Team Name <span className="text-red-700 dark:text-red-400">*</span>
                        </label>
                        <input
                          id="reg-team-name"
                          name="teamName"
                          type="text"
                          required
                          aria-invalid={Boolean(teamNameError)}
                          aria-describedby={teamNameError ? 'reg-team-name-error' : undefined}
                          value={teamName}
                          onChange={(e) => setTeamName(e.target.value.toUpperCase())}
                          onBlur={() => handleFieldBlur('teamName', 'Team Name')}
                          className="w-full min-h-11 glass-inset px-4 py-2.5 text-base sm:text-sm font-semibold text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-red-600 dark:focus:ring-red-400"
                          placeholder="EX: TEAM RACEPULSE"
                        />
                        {teamNameError && (
                          <p id="reg-team-name-error" className="mt-1 text-xs font-semibold text-red-700 dark:text-red-400">
                            {teamNameError}
                          </p>
                        )}
                      </div>
                      {Array.from({ length: entryMemberCount[entryCategory] }).map((_, index) => {
                        const memberId = `reg-team-member-${index + 1}`;
                        const memberErrId = `${memberId}-error`;
                        const memberVal = index === 0 ? composedFullName : teamMembers[index] || '';
                        const memberErr =
                          index > 0 && (submitAttempted || touchedTeamMembers[index]) && !memberVal.trim()
                            ? `Enter Member ${index + 1}'s full name.`
                            : null;
                        return (
                          <div key={index}>
                            <label
                              htmlFor={memberId}
                              className="block text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)] mb-1.5"
                            >
                              Member {index + 1}
                              {index === 0 ? ' / Team Captain' : ''}
                            </label>
                            <input
                              id={memberId}
                              type="text"
                              required
                              readOnly={index === 0}
                              aria-invalid={Boolean(memberErr)}
                              aria-describedby={memberErr ? memberErrId : undefined}
                              value={memberVal}
                              onChange={(e) => {
                                if (index === 0) return;
                                const value = e.target.value.toUpperCase();
                                setTeamMembers((current) => {
                                  const next = [...current];
                                  next[index] = value;
                                  return next;
                                });
                              }}
                              onBlur={() => {
                                if (index === 0) return;
                                setTouchedTeamMembers((prev) => ({ ...prev, [index]: true }));
                                if (!(teamMembers[index] || '').trim()) {
                                  setLiveAnnouncement(`Member ${index + 1}: Enter Member ${index + 1}'s full name.`);
                                } else {
                                  setLiveAnnouncement('');
                                }
                              }}
                              className={`w-full min-h-11 glass-inset px-4 py-2.5 text-base sm:text-sm font-semibold text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-red-600 dark:focus:ring-red-400 ${
                                index === 0 ? 'opacity-85 cursor-not-allowed' : ''
                              }`}
                              placeholder={`FULL NAME OF MEMBER ${index + 1}`}
                            />
                            {memberErr && (
                              <p id={memberErrId} className="mt-1 text-xs font-semibold text-red-700 dark:text-red-400">
                                {memberErr}
                              </p>
                            )}
                            {index === 0 && (
                              <p className="text-xs text-[var(--text-secondary)] mt-1">
                                Synced from your registrant name above.
                              </p>
                            )}
                          </div>
                        );
                      })}
                      <p className="text-xs text-[var(--text-secondary)]">
                        One shared bib and timing chip is assigned to this team. Your result is ranked against{' '}
                        {entryCategoryLabels[entryCategory]} teams only.
                      </p>
                    </div>
                  )}
                </fieldset>

                <fieldset className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-inset)]/45 p-3.5 sm:p-4 space-y-4">
                  <legend className="px-1.5 text-xs font-semibold uppercase tracking-wider text-red-700 dark:text-red-400">
                    3. Emergency Contact &amp; Race Kit
                  </legend>

                  <div className="space-y-3">
                    <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)]">
                      <HeartPulse className="w-4 h-4 text-red-700 dark:text-red-400" aria-hidden="true" />
                      <span>Collected strictly for race-day medical emergency response by authorized organizers.</span>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label
                          htmlFor="reg-emergency-name"
                          className="block text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)] mb-1.5"
                        >
                          Contact Person <span className="text-red-700 dark:text-red-400">*</span>
                        </label>
                        <input
                          ref={emergencyNameInputRef}
                          id="reg-emergency-name"
                          name="emergencyContactName"
                          type="text"
                          required
                          enterKeyHint="next"
                          aria-invalid={Boolean(emergencyNameError)}
                          aria-describedby={emergencyNameError ? 'reg-emergency-name-error' : undefined}
                          value={emergencyContactName}
                          onChange={(e) => setEmergencyContactName(e.target.value.toUpperCase())}
                          onBlur={() => handleFieldBlur('emergencyContactName', 'Emergency Contact Person')}
                          maxLength={100}
                          className={`w-full min-h-11 glass-inset px-4 py-2.5 text-base sm:text-sm font-semibold text-[var(--text-primary)] focus:outline-none focus:ring-2 ${
                            emergencyNameError
                              ? 'border-red-600 focus:ring-red-600'
                              : 'focus:ring-red-600 dark:focus:ring-red-400'
                          }`}
                          placeholder="EX: MARIA DELA CRUZ (MOTHER)"
                        />
                        {emergencyNameError && (
                          <p id="reg-emergency-name-error" className="mt-1.5 text-xs font-semibold text-red-700 dark:text-red-400 flex items-center gap-1">
                            <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                            <span>{emergencyNameError}</span>
                          </p>
                        )}
                      </div>
                      <div>
                        <label
                          htmlFor="reg-emergency-phone"
                          className="block text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)] mb-1.5"
                        >
                          Contact Number <span className="text-red-700 dark:text-red-400">*</span>
                        </label>
                        <div className="relative">
                          <Phone
                            className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-[var(--text-secondary)] pointer-events-none"
                            aria-hidden="true"
                          />
                          <input
                            ref={emergencyPhoneInputRef}
                            id="reg-emergency-phone"
                            name="emergencyContactPhone"
                            type="tel"
                            inputMode="tel"
                            autoComplete="tel"
                            enterKeyHint="done"
                            required
                            aria-invalid={Boolean(emergencyPhoneError)}
                            aria-describedby={emergencyPhoneError ? 'reg-emergency-phone-error' : undefined}
                            value={emergencyContactPhone}
                            onChange={(e) => setEmergencyContactPhone(e.target.value)}
                            onBlur={() => handleFieldBlur('emergencyContactPhone', 'Emergency Contact Number')}
                            maxLength={30}
                            className={`w-full min-h-11 glass-inset pl-10 pr-4 py-2.5 text-base sm:text-sm font-semibold text-[var(--text-primary)] focus:outline-none focus:ring-2 ${
                              emergencyPhoneError
                                ? 'border-red-600 focus:ring-red-600'
                                : 'focus:ring-red-600 dark:focus:ring-red-400'
                            }`}
                            placeholder="EX: 0917 123 4567"
                          />
                        </div>
                        {emergencyPhoneError && (
                          <p id="reg-emergency-phone-error" className="mt-1.5 text-xs font-semibold text-red-700 dark:text-red-400 flex items-center gap-1">
                            <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                            <span>{emergencyPhoneError}</span>
                          </p>
                        )}
                      </div>
                    </div>
                  </div>

                  <div>
                    <label
                      htmlFor="reg-shirt-size"
                      className="block text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)] mb-1.5"
                    >
                      Shirt Size{' '}
                      <span className="normal-case font-normal text-[var(--text-secondary)]">
                        (optional unless included with race kit)
                      </span>
                    </label>
                    <ShirtSizePicker
                      id="reg-shirt-size"
                      key={`${selectedRace.id}_${existingForRace?.shirtSize || initialShirtSize || ''}`}
                      value={shirtSize}
                      onChange={setShirtSize}
                      emptyLabel="Select shirt size"
                    />
                    <p className="text-xs text-[var(--text-secondary)] mt-1.5 pl-1">
                      Shared only with the kit desk for size allocation.
                    </p>
                  </div>
                </fieldset>

                <fieldset className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-inset)]/45 p-3.5 sm:p-4 space-y-4">
                  <legend className="px-1.5 text-xs font-semibold uppercase tracking-wider text-red-700 dark:text-red-400">
                    4. Payment &amp; Policy Confirmation
                  </legend>

                  {showCouponBox && (
                    <div className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] p-3.5 space-y-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <label
                          htmlFor="reg-coupon-code"
                          className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-[var(--text-primary)]"
                        >
                          <Tag className="w-3.5 h-3.5 text-red-700 dark:text-red-400 shrink-0" aria-hidden="true" />
                          <span>Discount coupon for {distance}</span>
                        </label>
                        <span className="text-xs text-[var(--text-secondary)]">Optional</span>
                      </div>
                      {activeCouponForDistance ? (
                        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-500/35 bg-emerald-500/10 px-3 py-2 text-xs">
                          <div className="min-w-0">
                            <p className="font-mono font-semibold text-emerald-800 dark:text-emerald-300">
                              {activeCouponForDistance.code} applied (-PHP {activeCouponForDistance.discountAmount.toFixed(2)})
                            </p>
                            <p className="text-[var(--text-secondary)] mt-0.5 tabular-nums">
                              New total for {distance}: PHP {activeCouponForDistance.finalAmount.toFixed(2)}
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={handleRemoveCoupon}
                            className="min-h-11 rounded-lg border border-emerald-600/35 px-3 text-xs font-semibold text-emerald-800 dark:text-emerald-300 hover:bg-emerald-600/15 transition cursor-pointer"
                          >
                            Remove
                          </button>
                        </div>
                      ) : (
                        <div className="flex flex-col sm:flex-row gap-2">
                          <input
                            id="reg-coupon-code"
                            type="text"
                            value={couponInput}
                            onChange={(e) => {
                              setCouponInput(e.target.value.toUpperCase().replace(/[^A-Z0-9_-]/g, ''));
                              if (couponError) setCouponError('');
                            }}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                void handleApplyCoupon();
                              }
                            }}
                            maxLength={32}
                            autoCapitalize="characters"
                            autoCorrect="off"
                            spellCheck={false}
                            placeholder="Enter coupon code"
                            aria-invalid={Boolean(couponError)}
                            aria-describedby={couponError ? 'reg-coupon-error' : undefined}
                            className="flex-1 min-h-11 glass-inset px-3 py-2 text-base sm:text-sm font-mono font-semibold uppercase tracking-wide text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-red-600 dark:focus:ring-red-400"
                          />
                          <button
                            type="button"
                            disabled={couponChecking || !couponInput.trim()}
                            onClick={() => void handleApplyCoupon()}
                            className="min-h-11 px-4 rounded-xl border border-red-600/40 bg-red-600/10 hover:bg-red-700 hover:text-white text-red-700 dark:text-red-400 text-xs font-semibold uppercase tracking-wider transition cursor-pointer disabled:cursor-not-allowed disabled:opacity-50 shrink-0"
                          >
                            {couponChecking ? 'Checking...' : 'Apply'}
                          </button>
                        </div>
                      )}
                      {couponError && (
                        <p
                          id="reg-coupon-error"
                          role="alert"
                          className="text-xs font-semibold text-red-700 dark:text-red-400 flex items-center gap-1"
                        >
                          <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                          <span>{couponError}</span>
                        </p>
                      )}
                    </div>
                  )}

                  {!existingForRace && selectedRace.onlinePaymentEnabled && entryFee > 0 && (
                    <div className="text-xs text-emerald-800 dark:text-emerald-300 border border-emerald-500/30 bg-emerald-500/10 rounded-xl px-3.5 py-2.5 flex items-start gap-2">
                      <Coins className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                      <span>
                        {isFreeCompByCoupon && activeCouponForDistance ? (
                          <>
                            <strong className="font-semibold">
                              100% Covered by Coupon {activeCouponForDistance.code} (PHP 0.00):
                            </strong>{' '}
                            No gateway payment is required. Submit to receive your official bib immediately.
                          </>
                        ) : (
                          <>
                            <strong className="font-semibold">
                              Online Checkout (PHP {finalEntryFee.toFixed(2)}):
                            </strong>{' '}
                            {activeCouponForDistance
                              ? `Includes PHP ${activeCouponForDistance.discountAmount.toFixed(2)} off from PHP ${entryFee.toFixed(2)}. `
                              : ''}
                            Supports GCash, Maya, QRPh, and cards via PayMongo. Your bib is confirmed immediately after payment verification.
                          </>
                        )}
                      </span>
                    </div>
                  )}

                  {!existingForRace && !selectedRace.onlinePaymentEnabled && selectedRace.manualPaymentEnabled && entryFee > 0 && (
                    isFreeCompByCoupon && activeCouponForDistance ? (
                      <div className="text-xs text-emerald-800 dark:text-emerald-300 border border-emerald-500/30 bg-emerald-500/10 rounded-xl px-3.5 py-2.5 flex items-start gap-2">
                        <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                        <span>
                          <strong className="font-semibold">
                            100% Covered by Coupon {activeCouponForDistance.code} (PHP 0.00):
                          </strong>{' '}
                          No transfer or payment reference is required. Submit to receive your official bib immediately.
                        </span>
                      </div>
                    ) : (
                      <div className="text-xs text-amber-900 dark:text-amber-300 border border-amber-500/30 bg-amber-500/10 rounded-xl px-4 py-3 space-y-2.5">
                        <p className="font-semibold tabular-nums">
                          Manual transfer · PHP {finalEntryFee.toFixed(2)}
                          {activeCouponForDistance && (
                            <span className="ml-2 font-mono font-normal line-through text-[var(--text-secondary)]">
                              PHP {entryFee.toFixed(2)}
                            </span>
                          )}
                        </p>
                        <p className="text-[var(--text-secondary)] whitespace-pre-line">
                          {selectedRace.manualPaymentInstructions ||
                            'Transfer the entry fee using the organizer instructions below, then enter your transaction reference number to reserve your bib.'}
                        </p>
                        {selectedRace.manualPaymentQrImage && (
                          <div className="pt-2 text-center">
                            <p className="text-xs font-semibold uppercase tracking-widest text-amber-900 dark:text-amber-300 mb-2">
                              Scan to pay
                            </p>
                            <img
                              src={selectedRace.manualPaymentQrImage}
                              alt="GCash or QRPh payment code"
                              className="mx-auto w-48 max-w-full rounded-xl bg-white p-2 shadow-sm"
                            />
                          </div>
                        )}
                        <div>
                          <label
                            htmlFor="reg-payment-ref"
                            className="block text-xs font-semibold uppercase tracking-widest text-amber-900 dark:text-amber-300 mb-1.5"
                          >
                            Payment reference number <span className="text-red-700 dark:text-red-400">*</span>
                          </label>
                          <input
                            id="reg-payment-ref"
                            name="paymentReference"
                            type="text"
                            required
                            aria-invalid={Boolean(paymentRefError)}
                            aria-describedby={paymentRefError ? 'reg-payment-ref-help reg-payment-ref-error' : 'reg-payment-ref-help'}
                            value={paymentReference}
                            onChange={(event) => setPaymentReference(event.target.value.toUpperCase())}
                            onBlur={() => handleFieldBlur('paymentReference', 'Payment Reference')}
                            maxLength={100}
                            autoCapitalize="characters"
                            autoCorrect="off"
                            spellCheck={false}
                            enterKeyHint="done"
                            placeholder="GCash / bank transaction reference"
                            className="w-full min-h-11 glass-inset px-3 py-2 text-base sm:text-sm font-mono font-semibold tracking-wide text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-amber-500/50"
                          />
                          <p id="reg-payment-ref-help" className="mt-1.5 text-xs text-[var(--text-secondary)]">
                            Used solely to reconcile your transfer. A screenshot is not required.
                          </p>
                          {paymentRefError && (
                            <p id="reg-payment-ref-error" className="mt-1 text-xs font-semibold text-red-700 dark:text-red-400 flex items-center gap-1">
                              <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                              <span>{paymentRefError}</span>
                            </p>
                          )}
                        </div>
                      </div>
                    )
                  )}

                  {!existingForRace && !isFreeCompByCoupon && paymentSummary.mode === 'free' && (
                    <div className="text-xs text-[var(--text-secondary)] border border-[var(--border-default)] bg-[var(--surface-card)] rounded-xl px-3.5 py-2.5 flex items-start gap-2">
                      <CheckCircle2 className="w-4 h-4 text-emerald-700 dark:text-emerald-400 shrink-0 mt-0.5" aria-hidden="true" />
                      <span>{paymentSummary.nextStepHint}</span>
                    </div>
                  )}

                  {(checkingPayment || (!paymentReturnCancelled && (paymentReturn?.status === 'pending' || paymentReturn?.status === 'creating') && !paymentPollTimedOut)) && (
                    <p className="text-xs text-amber-900 dark:text-amber-300 border border-amber-500/30 bg-amber-500/10 rounded-xl px-3 py-2 flex items-center gap-2">
                      <RefreshCw className="w-3.5 h-3.5 motion-safe:animate-spin shrink-0" aria-hidden="true" />
                      Verifying your PayMongo payment securely...
                    </p>
                  )}

                  {paymentPollTimedOut && !paymentReturnCancelled && (paymentReturn?.status === 'pending' || paymentReturn?.status === 'creating') && (
                    <div
                      role="status"
                      className="text-xs text-amber-900 dark:text-amber-300 border border-amber-500/30 bg-amber-500/10 rounded-xl px-3 py-2.5 flex flex-wrap items-center justify-between gap-2"
                    >
                      <span>Confirmation is taking longer than expected. Refresh once your payment finishes.</span>
                      <button
                        type="button"
                        disabled={checkingPayment}
                        onClick={() => setPaymentCheckNonce((n) => n + 1)}
                        className="min-h-11 lg:min-h-9 px-3 rounded-lg border border-amber-600/40 bg-amber-500/15 font-semibold hover:bg-amber-500/25 transition-colors"
                      >
                        Refresh status
                      </button>
                    </div>
                  )}

                  {(paymentReturnCancelled || paymentReturn?.status === 'failed' || paymentReturn?.status === 'expired') && (
                    <p
                      role="alert"
                      className="text-xs text-red-700 dark:text-red-400 border border-red-500/30 bg-red-500/10 rounded-xl px-3 py-2"
                    >
                      {paymentReturnCancelled
                        ? 'PayMongo checkout was cancelled before payment completed. No registration or charge was created; you may retry checkout anytime.'
                        : 'Your checkout was not completed. No registration or charge was created; you may retry payment anytime.'}
                    </p>
                  )}

                  <div
                    aria-hidden="true"
                    style={{ position: 'absolute', left: '-9999px', width: '1px', height: '1px', overflow: 'hidden', opacity: 0, pointerEvents: 'none' }}
                  >
                    <label htmlFor="reg-company-website">Leave blank</label>
                    <input
                      id="reg-company-website"
                      type="text"
                      tabIndex={-1}
                      autoComplete="off"
                      value={honeypot}
                      onChange={(e) => setHoneypot(e.target.value)}
                    />
                  </div>

                  {!existingForRace && selectedRace.onlinePaymentEnabled && entryFee > 0 && (
                    <TurnstileChallenge action="checkout" resetNonce={turnstileNonce} onToken={setTurnstileToken} />
                  )}

                  <div className="bg-[var(--surface-card)] border border-[var(--border-default)] p-3.5 space-y-3 rounded-xl">
                    <div className="flex items-start gap-2">
                      <input
                        id="reg-terms-consent"
                        type="checkbox"
                        aria-invalid={Boolean(termsError)}
                        aria-describedby={termsError ? 'reg-terms-error' : undefined}
                        checked={acceptedRegistrationTerms}
                        onChange={(e) => {
                          const checked = e.target.checked;
                          setAcceptedRegistrationTerms(checked);
                          handleFieldBlur('acceptedRegistrationTerms', 'Event Policies', {
                            acceptedRegistrationTerms: checked,
                          });
                        }}
                        className="rp-checkbox shrink-0"
                      />
                      <div className="pt-2 text-xs text-[var(--text-primary)] leading-relaxed flex-1 min-w-0">
                        <label htmlFor="reg-terms-consent" className="cursor-pointer block">
                          I accept the Terms of Service, Privacy Policy, Refund Policy, and Cookie Policy for this event
                          registration, including official timing and public leaderboard publication.
                        </label>
                        {termsError && (
                          <p id="reg-terms-error" className="mt-1.5 text-xs font-semibold text-red-700 dark:text-red-400 flex items-center gap-1">
                            <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                            <span>{termsError}</span>
                          </p>
                        )}
                        <div className="flex flex-wrap items-center gap-2 pt-2" role="group" aria-label="Event legal and cookie policies">
                          {(
                            [
                              { docKey: 'terms', href: '/terms-of-service', label: 'Terms of Service' },
                              { docKey: 'privacy', href: '/privacy-policy', label: 'Privacy Policy' },
                              { docKey: 'refund', href: '/refund-policy', label: 'Refund Policy' },
                              { docKey: 'cookies', href: '/cookie-policy', label: 'Cookie Policy' },
                            ] as const
                          ).map((item) => (
                            <a
                              key={item.docKey}
                              href={item.href}
                              onClick={(e) => {
                                e.stopPropagation();
                                if (!isClientNavigationClick(e)) return;
                                e.preventDefault();
                                openLegalDoc(item.docKey);
                              }}
                              className="inline-flex items-center whitespace-nowrap min-h-11 lg:min-h-8 px-2.5 py-1 rounded-lg border border-[var(--border-default)] bg-[var(--surface-inset)] text-xs font-semibold text-red-700 dark:text-red-400 underline underline-offset-2 hover:border-red-600/50 hover:bg-red-50 dark:hover:bg-red-950/30 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400"
                            >
                              {item.label}
                            </a>
                          ))}
                        </div>
                      </div>
                    </div>
                    <label htmlFor="reg-marketing-optin" className="min-h-11 flex items-start gap-2 cursor-pointer">
                      <input
                        id="reg-marketing-optin"
                        type="checkbox"
                        checked={marketingOptIn}
                        onChange={(e) => setMarketingOptIn(e.target.checked)}
                        className="rp-checkbox shrink-0"
                      />
                      <span className="text-xs text-[var(--text-secondary)] leading-relaxed">
                        Send me optional announcements about future runs and post-race certificates (optional, unsubscribe
                        anytime).
                      </span>
                    </label>
                  </div>
                </fieldset>

                {error && (
                  <div
                    ref={errorAlertRef}
                    tabIndex={-1}
                    role="alert"
                    className="rounded-xl border border-red-600/35 bg-red-500/10 px-4 py-3 text-xs text-red-700 dark:text-red-400 font-semibold flex items-start gap-2 focus:outline-none focus:ring-2 focus:ring-red-600"
                  >
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                    <span>{error}</span>
                  </div>
                )}

                {(isSplitPane || imeOpen) && (
                  <button
                    type="submit"
                    disabled={saving || !can('personal.register')}
                    className="min-h-12 w-full py-3 px-6 rounded-xl font-display font-semibold uppercase text-xs tracking-widest flex items-center justify-center gap-2 transition text-white bg-red-700 hover:bg-red-600 disabled:opacity-60 tabular-nums cursor-pointer"
                  >
                    {saving ? (
                      <RefreshCw className="w-4 h-4 motion-safe:animate-spin" aria-hidden="true" />
                    ) : (
                      <ClipboardList className="w-4 h-4" aria-hidden="true" />
                    )}
                    <span>
                      {existingForRace
                        ? 'Update Registration'
                        : isFreeCompByCoupon
                          ? 'Complete Free Registration (PHP 0.00)'
                          : selectedRace.onlinePaymentEnabled && finalEntryFee > 0
                            ? `Continue to checkout (PHP ${finalEntryFee.toFixed(2)})`
                            : !selectedRace.onlinePaymentEnabled && selectedRace.manualPaymentEnabled && finalEntryFee > 0
                              ? `Register to this race (PHP ${finalEntryFee.toFixed(2)})`
                              : 'Save Race Registration'}
                    </span>
                  </button>
                )}
              </fieldset>
            </form>
          </div>

          <aside className="lg:col-span-5 rounded-xl border border-[var(--border-default)] border-l-4 border-l-red-600 bg-[var(--surface-card)] p-3 sm:p-5 space-y-3.5 lg:sticky lg:top-20">
            <div className="flex items-start justify-between gap-3 pb-2.5 border-b border-[var(--border-subtle)]">
              <div className="min-w-0">
                <p className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                  Registration Summary
                </p>
                <h3 className="text-base font-display font-semibold text-[var(--text-primary)] truncate mt-0.5">
                  {selectedRace.name}
                </h3>
                <p className="text-xs font-mono tabular-nums text-[var(--text-secondary)] mt-0.5">{selectedRace.date}</p>
              </div>
              <span className="shrink-0 px-2.5 py-0.5 rounded-full border border-emerald-600/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 text-xs font-semibold tabular-nums">
                {existingForRace ? `Bib #${existingForRace.bibNumber}` : 'Open'}
              </span>
            </div>

            {/* Live Readiness Checklist */}
            <div className="hidden lg:block border-b border-[var(--border-subtle)] pb-3 space-y-2">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="font-semibold uppercase tracking-wider text-[var(--text-primary)]">
                  Readiness Checklist
                </span>
                <span className="font-mono font-semibold tabular-nums text-red-700 dark:text-red-400">
                  {readiness.completedCount}/{readiness.totalCount} ({readiness.percent}%)
                </span>
              </div>
              <div
                role="progressbar"
                aria-label="Registration readiness progress"
                aria-valuenow={readiness.percent}
                aria-valuemin={0}
                aria-valuemax={100}
                className="h-1.5 w-full rounded-full bg-[var(--surface-inset)] overflow-hidden"
              >
                <div
                  className="h-full rounded-full bg-red-700 transition-all duration-200"
                  style={{ width: `${readiness.percent}%` }}
                />
              </div>
              <ul className="space-y-1">
                {readiness.items.map((item) => (
                  <li key={item.id}>
                    <button
                      type="button"
                      onClick={() => jumpToField(item.targetFieldId)}
                      className="w-full min-h-9 py-1 px-2 rounded-lg hover:bg-[var(--surface-hover)] flex items-center justify-between gap-2 text-xs text-left cursor-pointer transition-colors"
                    >
                      <span className="flex items-center gap-2 min-w-0">
                        {item.done ? (
                          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400 shrink-0" aria-hidden="true" />
                        ) : (
                          <span className="w-3.5 h-3.5 rounded-full border border-[var(--border-control)] shrink-0" aria-hidden="true" />
                        )}
                        <span className={item.done ? 'font-semibold text-[var(--text-primary)]' : 'text-[var(--text-secondary)]'}>
                          {item.label}
                        </span>
                      </span>
                      <span className={`font-mono text-[11px] shrink-0 ${item.done ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-700 dark:text-red-400'}`}>
                        {item.done ? 'Ready' : 'Go'}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>

            <div className="border-b border-[var(--border-subtle)] pb-2.5 text-xs flex items-start gap-2 text-[var(--text-secondary)]">
              <Hash className="w-4 h-4 text-red-700 dark:text-red-400 shrink-0 mt-0.5" aria-hidden="true" />
              <span>
                {existingForRace
                  ? `Your official bib number remains #${existingForRace.bibNumber}.`
                  : paymentSummary.nextStepHint}
              </span>
            </div>

            {!existingForRace && entryFee > 0 && (
              <div className="border-b border-[var(--border-subtle)] pb-3 space-y-2.5">
                <h4 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-primary)] flex items-center gap-2">
                  <Coins className="w-4 h-4 text-red-700 dark:text-red-400 shrink-0" aria-hidden="true" />
                  Upfront Cost, Tax, and Cancellation Summary
                </h4>
                <dl className="divide-y divide-[var(--border-subtle)] text-xs">
                  <div className="py-1.5 flex items-center justify-between gap-4">
                    <dt className="text-[var(--text-secondary)]">Entry fee ({distance})</dt>
                    <dd className="font-mono font-semibold tabular-nums text-[var(--text-primary)]">
                      PHP {entryFee.toFixed(2)}
                    </dd>
                  </div>
                  {activeCouponForDistance && (
                    <>
                      <div className="py-1.5 flex items-center justify-between gap-4">
                        <dt className="text-emerald-700 dark:text-emerald-400">
                          Coupon ({activeCouponForDistance.code})
                        </dt>
                        <dd className="font-mono font-semibold tabular-nums text-emerald-700 dark:text-emerald-400">
                          -PHP {activeCouponForDistance.discountAmount.toFixed(2)}
                        </dd>
                      </div>
                      <div className="py-1.5 flex items-center justify-between gap-4">
                        <dt className="font-semibold text-[var(--text-primary)]">Total due</dt>
                        <dd className="font-mono font-semibold tabular-nums text-[var(--text-primary)]">
                          PHP {finalEntryFee.toFixed(2)}
                        </dd>
                      </div>
                    </>
                  )}
                  <div className="py-1.5 flex items-center justify-between gap-4">
                    <dt className="text-[var(--text-secondary)]">RacePulsePH platform surcharge</dt>
                    <dd className="font-semibold tabular-nums text-[var(--text-primary)]">PHP 0.00 (No hidden fees)</dd>
                  </div>
                  <div className="py-1.5 flex items-start justify-between gap-4">
                    <dt className="text-[var(--text-secondary)] shrink-0">Gateway processing &amp; taxes</dt>
                    <dd className="text-right text-[var(--text-secondary)]">
                      {selectedRace.onlinePaymentEnabled
                        ? passedOnFee
                          ? 'Applicable taxes included; PayMongo gateway fee itemized on checkout screen before final confirmation.'
                          : 'Applicable taxes and PayMongo gateway fee absorbed by organizer (PHP 0.00 surcharge).'
                        : 'No online gateway fee added (direct transfer per organizer instructions).'}
                    </dd>
                  </div>
                  <div className="py-1.5 flex items-center justify-between gap-4">
                    <dt className="text-[var(--text-secondary)]">Billing schedule</dt>
                    <dd className="font-semibold text-[var(--text-primary)]">One-time charge (no subscription)</dd>
                  </div>
                </dl>
                <p className="text-xs text-[var(--text-secondary)] leading-relaxed pt-1">
                  Cancellation &amp; refunds: Full refund if organizer cancels. Runner cancellations follow our{' '}
                  <a
                    href="/refund-policy"
                    onClick={(event) => {
                      event.stopPropagation();
                      if (!isClientNavigationClick(event)) return;
                      event.preventDefault();
                      openLegalDoc('refund');
                    }}
                    className="inline-flex items-center min-h-11 lg:min-h-7 py-0.5 font-semibold text-red-700 dark:text-red-400 underline underline-offset-2 rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400"
                  >
                    Refund Policy
                  </a>{' '}
                  (100% at 14+ days before race day unless organizer terms state otherwise).
                </p>
              </div>
            )}

            {friendIdentity?.username && can('personal.invites') && (
              <InviteFriendsToRace uid={uid} senderName={friendIdentity.displayName} race={selectedRace} sharedFriends={sharedFriends} />
            )}

            <EventCourseRunnerPanel
              race={selectedRace}
              preferredDistance={distance !== 'Custom' ? distance : customDistance}
              compact
            />
            <RaceFramesCard
              race={selectedRace}
              uid={uid}
              defaultCaption={buildRaceFrameDefaultCaption({
                raceName: selectedRace.name,
                distance: distance !== 'Custom' ? distance : customDistance,
              })}
              compact
            />
          </aside>
        </div>

        {!isSplitPane && (
          <RunnerThumbActionBar hidden={imeOpen}>
            <button
              type="submit"
              form="runner-registration-form"
              disabled={saving || !can('personal.register')}
              className="min-h-11 w-full px-4 rounded-xl font-display font-semibold uppercase text-xs tracking-wider flex items-center justify-center gap-2 transition text-white bg-red-700 hover:bg-red-600 disabled:opacity-60 tabular-nums"
            >
              {saving ? (
                <RefreshCw className="w-4 h-4 motion-safe:animate-spin" aria-hidden="true" />
              ) : (
                <ClipboardList className="w-4 h-4" aria-hidden="true" />
              )}
              <span>
                {existingForRace
                  ? 'Update Registration'
                  : isFreeCompByCoupon
                    ? 'Complete Registration (PHP 0.00)'
                    : selectedRace.onlinePaymentEnabled && finalEntryFee > 0
                      ? `Checkout (PHP ${finalEntryFee.toFixed(2)})`
                      : !selectedRace.onlinePaymentEnabled && selectedRace.manualPaymentEnabled && finalEntryFee > 0
                        ? `Register to This Race (PHP ${finalEntryFee.toFixed(2)})`
                        : 'Save Registration'}
              </span>
            </button>
          </RunnerThumbActionBar>
        )}
      </div>
    );
  }

  const showCompactCanvas = Boolean(isCompact && mobileInspecting && selectedRace);

  return (
    <>
      {showCompactCanvas && selectedRace ? (
        <OpenEventCanvasView
          uid={uid}
          race={selectedRace}
          raceDistances={raceDistances}
          existingForRace={existingForRace}
          preferredDistance={distanceFilter !== 'all' ? distanceFilter : distance}
          canRegister={can('personal.register')}
          canInvite={can('personal.invites')}
          friendIdentity={friendIdentity}
          sharedFriends={sharedFriends}
          onStartForm={() => handleStartRegistration(selectedRace)}
          onBrowseAllRaces={onBrowseAllRaces}
          onOpenLightbox={setLightboxMedia}
          onBack={() => setMobileInspecting(false)}
        />
      ) : (
        <div id="runner_events_directory_main" className="w-full flex flex-col flex-1 min-h-0 min-[600px]:overflow-hidden">
          {(checkingPayment ||
            paymentReturnCancelled ||
            Boolean(paymentReturnError) ||
            Boolean(paymentReturn)) && (
            <div className="shrink-0 mx-3 mt-2 mb-1 space-y-2">
              {(checkingPayment ||
                (!paymentReturnCancelled &&
                  (paymentReturn?.status === 'pending' || paymentReturn?.status === 'creating') &&
                  !paymentPollTimedOut)) && (
                <div
                  role="status"
                  className="rounded-xl border border-amber-500/35 bg-amber-500/10 px-3 py-2.5 text-xs font-semibold text-amber-900 dark:text-amber-300 flex items-center justify-between gap-2"
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <RefreshCw className="w-4 h-4 motion-safe:animate-spin shrink-0" aria-hidden="true" />
                    <span>
                      Verifying your PayMongo payment{paymentReturn?.raceName ? ` for ${paymentReturn.raceName}` : ''} securely...
                    </span>
                  </span>
                </div>
              )}

              {paymentPollTimedOut &&
                !paymentReturnCancelled &&
                (paymentReturn?.status === 'pending' || paymentReturn?.status === 'creating') && (
                  <div
                    role="status"
                    className="rounded-xl border border-amber-500/35 bg-amber-500/10 px-3 py-2.5 text-xs text-amber-900 dark:text-amber-300 flex flex-wrap items-center justify-between gap-2"
                  >
                    <span className="font-semibold">
                      Payment confirmation is taking longer than expected. Refresh once your PayMongo payment completes.
                    </span>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        disabled={checkingPayment}
                        onClick={() => setPaymentCheckNonce((n) => n + 1)}
                        className="min-h-11 lg:min-h-9 px-3 rounded-lg border border-amber-600/40 bg-amber-500/15 font-semibold hover:bg-amber-500/25 transition-colors cursor-pointer"
                      >
                        Refresh status
                      </button>
                      <button
                        type="button"
                        onClick={dismissPaymentReturnNotice}
                        aria-label="Dismiss payment verification notice"
                        className="min-h-11 min-w-11 lg:min-h-9 lg:min-w-9 rounded-lg inline-flex items-center justify-center hover:bg-amber-500/15 cursor-pointer"
                      >
                        <X className="w-4 h-4" aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                )}

              {(paymentReturnCancelled || paymentReturn?.status === 'failed' || paymentReturn?.status === 'expired') && (
                <div
                  role="alert"
                  className="rounded-xl border border-red-500/35 bg-red-500/10 px-3 py-2.5 text-xs text-red-700 dark:text-red-300 flex flex-wrap items-center justify-between gap-2"
                >
                  <span className="flex items-center gap-2 min-w-0 font-semibold">
                    <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
                    <span>
                      {paymentReturnCancelled
                        ? `PayMongo checkout${paymentReturn?.raceName ? ` for ${paymentReturn.raceName}` : ''} was cancelled. No registration or charge was created.`
                        : `Your checkout${paymentReturn?.raceName ? ` for ${paymentReturn.raceName}` : ''} was not completed. No registration or charge was created.`}
                    </span>
                  </span>
                  <div className="flex items-center gap-2 shrink-0">
                    {selectedRace && can('personal.register') && (
                      <button
                        type="button"
                        onClick={() => {
                          dismissPaymentReturnNotice();
                          handleStartRegistration(selectedRace);
                        }}
                        className="min-h-11 lg:min-h-9 px-3 rounded-lg bg-red-700 hover:bg-red-600 text-white font-semibold transition-colors cursor-pointer"
                      >
                        Try checkout again
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={dismissPaymentReturnNotice}
                      aria-label="Dismiss cancelled checkout notice"
                      className="min-h-11 min-w-11 lg:min-h-9 lg:min-w-9 rounded-lg inline-flex items-center justify-center hover:bg-red-500/15 cursor-pointer"
                    >
                      <X className="w-4 h-4" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              )}

              {paymentReturnError && !checkingPayment && !paymentReturnCancelled && (
                <div
                  role="alert"
                  className="rounded-xl border border-red-500/35 bg-red-500/10 px-3 py-2.5 text-xs text-red-700 dark:text-red-300 flex flex-wrap items-center justify-between gap-2"
                >
                  <span className="flex items-center gap-2 min-w-0 font-semibold">
                    <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
                    <span>{paymentReturnError}</span>
                  </span>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => setPaymentCheckNonce((n) => n + 1)}
                      className="min-h-11 lg:min-h-9 px-3 rounded-lg border border-red-600/40 bg-red-500/15 font-semibold hover:bg-red-500/25 transition-colors cursor-pointer"
                    >
                      Retry check
                    </button>
                    <button
                      type="button"
                      onClick={dismissPaymentReturnNotice}
                      aria-label="Dismiss payment status error"
                      className="min-h-11 min-w-11 lg:min-h-9 lg:min-w-9 rounded-lg inline-flex items-center justify-center hover:bg-red-500/15 cursor-pointer"
                    >
                      <X className="w-4 h-4" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {deepLinkNotice && (
            <div
              role="alert"
              className="shrink-0 mx-3 mt-2 mb-1 rounded-xl border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-xs font-semibold text-amber-900 dark:text-amber-300 flex items-center justify-between gap-2"
            >
              <span className="flex items-center gap-2 min-w-0">
                <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>{deepLinkNotice}</span>
              </span>
              <button
                type="button"
                onClick={() => setDeepLinkNotice('')}
                aria-label="Dismiss registration notice"
                className="min-h-11 min-w-11 lg:min-h-8 lg:min-w-8 rounded-lg inline-flex items-center justify-center shrink-0 hover:bg-amber-500/15"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>
          )}

          {/* Master-Detail Split Workspace */}
          <div className="flex-1 min-h-0 flex flex-col min-[600px]:grid min-[600px]:grid-cols-[minmax(236px,38%)_minmax(0,1fr)] min-[920px]:grid-cols-[340px_minmax(0,1fr)] lg:grid-cols-[minmax(0,65fr)_minmax(0,35fr)]">
            <section
              aria-label="Open race events directory"
              className="rp-pane-contain flex flex-col flex-1 min-h-0 bg-[var(--surface-page)] min-[600px]:border-r min-[600px]:border-[var(--border-default)] overflow-hidden"
            >
              {!isDesktop && !hideStatusFilterRail && (
                <RunnerFilterRail<OpenEventsFilter>
                  ariaLabel="Filter open events"
                  options={[
                    { key: 'all', label: 'All', count: counts.total },
                    { key: 'unjoined', label: 'Open', count: counts.unjoined },
                    { key: 'registered', label: 'Joined', count: counts.registered },
                  ]}
                  value={statusFilter}
                  onChange={onStatusFilterChange}
                  searchValue={searchQuery}
                  onSearchChange={onSearchQueryChange}
                  searchPlaceholder="Search race, date, distance..."
                  searchLabel="Search open events by name, date, or distance"
                  searchInputId="runner_events_mobile_search"
                  searchInputRef={mobileSearchRef}
                />
              )}

              <div
                tabIndex={0}
                role="region"
                aria-label="Open events list"
                className="flex-1 min-h-0 overflow-x-hidden overflow-y-auto overscroll-y-contain rp-runner-scroll"
              >
                {(availableDistances.length > 0 || (onOpenGuide && !hideGuideButton) || Boolean(searchQuery.trim())) && (
                  <div className="px-3 py-1.5 border-b border-[var(--border-subtle)] bg-[var(--surface-card)] flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      {availableDistances.length > 0 && (
                        <Select
                          value={distanceFilter}
                          onChange={setDistanceFilter}
                          ariaLabel="Filter open events by distance"
                          surface="inset"
                          size="sm"
                          leadingIcon={<Flag className="w-3.5 h-3.5 text-[var(--text-secondary)]" aria-hidden="true" />}
                          triggerClassName="min-h-11 min-[600px]:min-h-8 w-auto min-w-[144px] max-w-[200px]"
                          options={[
                            { value: 'all', label: 'All distances' },
                            ...availableDistances.map((label) => ({ value: label, label })),
                          ]}
                        />
                      )}
                      <span className="font-mono text-xs tabular-nums text-[var(--text-secondary)] whitespace-nowrap">
                        {filteredRaces.length} {filteredRaces.length === 1 ? 'race' : 'races'}
                      </span>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      {(distanceFilter !== 'all' || Boolean(searchQuery.trim())) && (
                        <button
                          type="button"
                          onClick={() => {
                            setDistanceFilter('all');
                            onSearchQueryChange('');
                          }}
                          className="min-h-11 min-[600px]:min-h-8 px-2.5 rounded-lg text-xs font-semibold text-red-700 dark:text-red-400 hover:bg-red-600/10 cursor-pointer transition-colors whitespace-nowrap"
                        >
                          Reset
                        </button>
                      )}
                      {onOpenGuide && !hideGuideButton && (
                        <button
                          type="button"
                          onClick={onOpenGuide}
                          className="min-h-11 min-[600px]:min-h-8 px-2.5 rounded-lg border border-[var(--border-default)] bg-[var(--surface-inset)] hover:bg-[var(--surface-hover)] text-xs font-semibold text-[var(--text-primary)] inline-flex items-center gap-1.5 shrink-0 cursor-pointer transition-colors"
                        >
                          <HelpCircle className="w-3.5 h-3.5 text-red-700 dark:text-red-400 shrink-0" aria-hidden="true" />
                          <span>Guide</span>
                        </button>
                      )}
                    </div>
                  </div>
                )}

                {!racesLoaded ? (
                  <RunnerQueueSkeleton rows={5} label="Loading open events" />
                ) : racesError ? (
                  <div role="alert" className="flex flex-col items-center justify-center py-10 px-3 text-center">
                    <AlertTriangle className="w-6 h-6 text-red-700 dark:text-red-400 mb-2" aria-hidden="true" />
                    <h3 className="text-sm font-semibold text-[var(--text-primary)]">Unable to load open events</h3>
                    <p className="text-xs text-[var(--text-secondary)] mt-1 max-w-sm">{racesError}</p>
                  </div>
                ) : openRaces.length === 0 ? (
                  <div className="flex flex-col items-center justify-center py-10 px-3 text-center">
                    <LayoutGrid className="w-7 h-7 text-[var(--text-secondary)] mb-2" aria-hidden="true" />
                    <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                      No races are open for registration right now
                    </h3>
                    <p className="text-xs text-[var(--text-secondary)] mt-1 max-w-sm">
                      Browse All Races to inspect upcoming schedules, past results, and finisher certificates.
                    </p>
                    <button
                      type="button"
                      onClick={onBrowseAllRaces}
                      className="mt-3 min-h-11 px-4 rounded-xl bg-red-700 hover:bg-red-600 text-white text-xs font-semibold inline-flex items-center gap-2"
                    >
                      <Trophy className="w-4 h-4" aria-hidden="true" />
                      <span>Browse All Races</span>
                    </button>
                  </div>
                ) : filteredRaces.length === 0 ? (
                  <div className="flex flex-col items-center justify-center py-10 px-3 text-center">
                    <Search className="w-6 h-6 text-[var(--text-secondary)] mb-2" aria-hidden="true" />
                    <h3 className="text-sm font-semibold text-[var(--text-primary)]">No matching open events</h3>
                    <p className="text-xs text-[var(--text-secondary)] mt-1 max-w-sm">
                      Adjust your search term, status filter, or distance selection.
                    </p>
                    <button
                      type="button"
                      onClick={() => {
                        onSearchQueryChange('');
                        onStatusFilterChange('all');
                        setDistanceFilter('all');
                      }}
                      className="mt-3 min-h-11 px-4 rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] hover:bg-[var(--surface-hover)] text-xs font-semibold text-[var(--text-primary)]"
                    >
                      Reset filters
                    </button>
                  </div>
                ) : !isDesktop ? (
                  <div id="runner_events_list" className="p-3 space-y-3 bg-[var(--surface-page)]">
                    {filteredRaces.map((race, raceIndex) => {
                      const isSelected = selectedRace?.id === race.id;
                      const isJoined = registeredRaceIds.has(race.id);
                      const dists = sortedRaceDistances(race);
                      const distSummary = dists.map((d) => d.label).join(' · ');
                      const countdown = computeRegistrationCountdown(race.date, todayStr);
                      const minPositivePrice = dists.reduce((min, d) => (d.price > 0 && (min === 0 || d.price < min) ? d.price : min), 0);
                      const paymentSummary = summarizeRacePaymentMode(race, minPositivePrice);
                      return (
                        <article
                          key={race.id}
                          className={`rounded-2xl border bg-[var(--surface-card)] overflow-hidden transition-colors ${
                            raceIndex >= 2 ? 'rp-deferred-card ' : ''
                          }${
                            isSelected && isSplitPane
                              ? 'border-red-600 ring-2 ring-red-600'
                              : 'border-[var(--border-default)]'
                          }`}
                        >
                          <div className="relative aspect-video w-full bg-[#141416] border-b border-[var(--border-default)] overflow-hidden">
                            {race.posterImage ? (
                              <>
                                <img
                                  src={race.posterImage}
                                  alt={`${race.name} official event poster`}
                                  width={800}
                                  height={450}
                                  loading={raceIndex === 0 ? 'eager' : 'lazy'}
                                  fetchPriority={raceIndex >= 2 ? 'low' : undefined}
                                  className="w-full h-full object-contain block"
                                />
                                <button
                                  type="button"
                                  onClick={() =>
                                    setLightboxMedia({
                                      title: race.name,
                                      subtitle: race.date,
                                      src: race.posterImage!,
                                      alt: `${race.name} full event poster`,
                                    })
                                  }
                                  aria-label={`View full poster for ${race.name}`}
                                  className="absolute top-2 right-2 min-h-11 px-3 rounded-xl border border-white/20 bg-[#141416]/90 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                                >
                                  <Maximize2 className="w-3.5 h-3.5" aria-hidden="true" />
                                  <span>Poster</span>
                                </button>
                              </>
                            ) : (
                              <div className="w-full h-full flex flex-col items-center justify-center p-4 text-center text-white">
                                <Flag className="w-7 h-7 text-red-400 mb-1.5" aria-hidden="true" />
                                <span className="font-display text-sm font-semibold line-clamp-2">{race.name}</span>
                              </div>
                            )}
                          </div>

                          <div className="p-3.5 space-y-2.5">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span
                                  className={`inline-flex items-center px-2.5 py-0.5 rounded-lg border text-xs font-semibold leading-tight ${
                                    isJoined
                                      ? 'bg-red-500/10 text-red-700 dark:text-red-300 border-red-500/30'
                                      : 'bg-emerald-100 text-emerald-900 border-emerald-400 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-700'
                                  }`}
                                >
                                  {isJoined ? 'Joined' : 'Reg Open'}
                                </span>
                                {isTestRace(race) && (
                                  <span className="inline-flex items-center px-2 py-0.5 rounded-lg border border-amber-500/35 bg-amber-500/10 text-xs font-semibold text-amber-800 dark:text-amber-300">
                                    Test Run
                                  </span>
                                )}
                                {countdown && (
                                  <span className="inline-flex items-center px-2 py-0.5 rounded-lg border border-[var(--border-default)] bg-[var(--surface-inset)] text-xs font-mono font-semibold tabular-nums text-[var(--text-secondary)]">
                                    {countdown.label}
                                  </span>
                                )}
                              </div>
                              <span className="font-mono text-xs font-semibold tabular-nums text-[var(--text-secondary)]">
                                {race.date} · {formatFeeRangePH(dists)}
                              </span>
                            </div>

                            <h3 className="font-display font-semibold text-base text-[var(--text-primary)] leading-snug">
                              {race.name}
                            </h3>

                            {distSummary && (
                              <p className="font-mono text-xs text-[var(--text-secondary)] truncate">
                                {distSummary} · {paymentSummary.badgeLabel}
                              </p>
                            )}

                            <div className="pt-1 space-y-2">
                              <div className="flex items-center gap-2">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setSelectedRaceId(race.id);
                                    if (isCompact) setMobileInspecting(true);
                                  }}
                                  className="min-h-11 flex-1 px-3 rounded-xl border border-[var(--border-button)] bg-[var(--surface-inset)] hover:bg-[var(--surface-hover)] text-xs font-semibold text-[var(--text-primary)] cursor-pointer"
                                >
                                  Event details
                                </button>
                                {(() => {
                                  const cardRedirectUrl = getRaceRegistrationRedirectUrl(race);
                                  return (
                                    <button
                                      type="button"
                                      data-tour-target={raceIndex === 0 ? 'race-register-btn' : undefined}
                                      onClick={() => handleStartRegistration(race)}
                                      className="min-h-11 flex-1 px-3 rounded-xl bg-red-700 hover:bg-red-600 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
                                    >
                                      <span>{cardRedirectUrl ? 'Register' : isJoined ? 'Edit entry' : 'Register'}</span>
                                      {cardRedirectUrl ? (
                                        <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                                      ) : (
                                        <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
                                      )}
                                      {cardRedirectUrl && (
                                        <span className="sr-only"> (opens external registration in a new tab)</span>
                                      )}
                                    </button>
                                  );
                                })()}
                              </div>
                              <button
                                type="button"
                                onClick={() => setInviteModalRace(race)}
                                className="min-h-11 w-full px-3 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] hover:border-red-600/45 hover:text-red-700 dark:hover:text-red-400 text-xs font-semibold text-[var(--text-primary)] inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
                              >
                                <UserPlus className="w-3.5 h-3.5 text-red-700 dark:text-red-400 shrink-0" aria-hidden="true" />
                                <span>Invite a friend</span>
                              </button>
                            </div>
                          </div>
                        </article>
                      );
                    })}
                    {onScanQr && (
                      <div className="pt-1">
                        <button
                          type="button"
                          onClick={onScanQr}
                          className="min-h-11 w-full px-4 rounded-xl border border-[var(--border-button)] bg-[var(--surface-card)] hover:border-red-600 text-xs font-semibold text-[var(--text-primary)] inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
                        >
                          <QrCode className="w-4 h-4 text-red-700 dark:text-red-400" aria-hidden="true" />
                          <span>Join via Event QR</span>
                        </button>
                      </div>
                    )}
                  </div>
                ) : (
                  <div id="runner_events_table" className="@container bg-[var(--surface-page)]">
                    <div className="sticky top-0 z-10 px-4 py-2 border-b border-[var(--border-default)] bg-[var(--surface-card)] flex flex-wrap items-center justify-between gap-2 text-xs">
                      <div
                        role="group"
                        aria-label="Sort open events"
                        className="flex flex-wrap items-center gap-2"
                      >
                        <span className="font-semibold text-[var(--text-secondary)] mr-1">Sort by:</span>
                        {(
                          [
                            { key: 'date', label: 'Date' },
                            { key: 'name', label: 'Event name' },
                            { key: 'distances', label: 'Distances' },
                            { key: 'fee', label: 'Entry fee' },
                          ] as const
                        ).map((col) => (
                          <button
                            key={col.key}
                            type="button"
                            onClick={() => toggleSort(col.key)}
                            aria-pressed={sortKey === col.key}
                            className={`min-h-8 px-2.5 rounded-lg border text-xs font-semibold inline-flex items-center cursor-pointer transition-colors ${
                              sortKey === col.key
                                ? 'border-red-600 bg-red-500/10 text-red-700 dark:text-red-400'
                                : 'border-[var(--border-default)] bg-[var(--surface-inset)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                            }`}
                          >
                            <span>{col.label}</span>
                            {renderSortMarker(col.key)}
                          </button>
                        ))}
                      </div>
                      {onScanQr && (
                        <button
                          type="button"
                          onClick={onScanQr}
                          className="min-h-8 px-2.5 rounded-lg border border-[var(--border-default)] bg-[var(--surface-inset)] hover:border-red-600/45 hover:text-[var(--text-primary)] text-xs font-semibold text-[var(--text-secondary)] inline-flex items-center gap-1.5 cursor-pointer transition-colors"
                        >
                          <QrCode className="w-3.5 h-3.5 text-red-700 dark:text-red-400 shrink-0" aria-hidden="true" />
                          <span>Join via Event QR</span>
                        </button>
                      )}
                    </div>

                    <div className="p-4 grid grid-cols-1 @xl:grid-cols-2 gap-4">
                      {filteredRaces.map((race, raceIndex) => {
                        const isSelected = selectedRace?.id === race.id;
                        const isJoined = registeredRaceIds.has(race.id);
                        const dists = sortedRaceDistances(race);
                        const distSummary = dists.map((d) => d.label).join(' · ');
                        const countdown = computeRegistrationCountdown(race.date, todayStr);
                        const minPositivePrice = dists.reduce((min, d) => (d.price > 0 && (min === 0 || d.price < min) ? d.price : min), 0);
                        const paymentSummary = summarizeRacePaymentMode(race, minPositivePrice);

                        return (
                          <article
                            key={race.id}
                            className={`rounded-2xl border bg-[var(--surface-card)] overflow-hidden flex flex-col justify-between transition-colors ${
                              raceIndex >= 2 ? 'rp-deferred-card ' : ''
                            }${
                              isSelected
                                ? 'border-red-600 ring-2 ring-red-600'
                                : 'border-[var(--border-default)] hover:border-[var(--border-button)]'
                            }`}
                          >
                            <div>
                              <div className="relative aspect-video w-full bg-[#141416] border-b border-[var(--border-default)] overflow-hidden">
                                {race.posterImage ? (
                                  <button
                                    type="button"
                                    onClick={() => setSelectedRaceId(race.id)}
                                    aria-label={`Select ${race.name}`}
                                    className="block w-full h-full cursor-pointer"
                                  >
                                    <img
                                      src={race.posterImage}
                                      alt={`${race.name} official event poster`}
                                      width={800}
                                      height={450}
                                      loading={raceIndex === 0 ? 'eager' : 'lazy'}
                                      fetchPriority={raceIndex >= 2 ? 'low' : undefined}
                                      className="w-full h-full object-contain block"
                                    />
                                  </button>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() => setSelectedRaceId(race.id)}
                                    aria-label={`Select ${race.name}`}
                                    className="w-full h-full flex flex-col items-center justify-center p-4 text-center text-white cursor-pointer"
                                  >
                                    <Flag className="w-7 h-7 text-red-400 mb-1.5" aria-hidden="true" />
                                    <span className="font-display text-sm font-semibold line-clamp-2">{race.name}</span>
                                  </button>
                                )}
                              </div>

                              <div className="p-4 space-y-2">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <span
                                      className={`inline-flex items-center px-2 py-0.5 rounded-lg border text-xs font-semibold leading-tight ${
                                        isJoined
                                          ? 'bg-red-500/10 text-red-700 dark:text-red-300 border-red-500/30'
                                          : 'bg-emerald-100 text-emerald-900 border-emerald-400 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-700'
                                      }`}
                                    >
                                      {isJoined ? 'Registered' : 'Reg Open'}
                                    </span>
                                    {isTestRace(race) && (
                                      <span className="inline-flex items-center px-2 py-0.5 rounded-lg border border-amber-500/35 bg-amber-500/10 text-xs font-semibold text-amber-800 dark:text-amber-300">
                                        Test
                                      </span>
                                    )}
                                    {countdown && (
                                      <span className="inline-flex items-center px-2 py-0.5 rounded-lg border border-[var(--border-default)] bg-[var(--surface-inset)] text-xs font-mono font-semibold tabular-nums text-[var(--text-secondary)]">
                                        {countdown.label}
                                      </span>
                                    )}
                                  </div>
                                  <span className="font-mono text-xs font-semibold tabular-nums text-[var(--text-secondary)]">
                                    {race.date}
                                  </span>
                                </div>

                                <button
                                  type="button"
                                  onClick={() => setSelectedRaceId(race.id)}
                                  aria-pressed={isSelected}
                                  className="block w-full text-left font-display font-semibold text-base leading-snug text-[var(--text-primary)] hover:text-red-700 dark:hover:text-red-400 cursor-pointer"
                                >
                                  {race.name}
                                </button>

                                <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-mono text-[var(--text-secondary)]">
                                  <span className="truncate">{distSummary || 'Custom'} · {paymentSummary.badgeLabel}</span>
                                  <span className="font-semibold text-[var(--text-primary)] shrink-0">
                                    {formatFeeRangePH(dists)}
                                  </span>
                                </div>

                                <p className="text-xs text-[var(--text-secondary)] truncate">
                                  {(race.inclusions || []).length > 0
                                    ? `Includes: ${race.inclusions.slice(0, 3).join(', ')}`
                                    : `${(race.checkpoints || []).length} checkpoints`}
                                </p>
                              </div>
                            </div>

                            <div className="px-4 pb-4 space-y-2">
                              <div className="flex items-center gap-2">
                                <button
                                  type="button"
                                  onClick={() => setSelectedRaceId(race.id)}
                                  className="min-h-10 flex-1 px-3 rounded-xl border border-[var(--border-button)] bg-[var(--surface-inset)] hover:bg-[var(--surface-hover)] text-xs font-semibold text-[var(--text-primary)] cursor-pointer"
                                >
                                  {isSelected ? 'Viewing' : 'View details'}
                                </button>
                                {(() => {
                                  const desktopCardRedirectUrl = getRaceRegistrationRedirectUrl(race);
                                  return (
                                    <button
                                      type="button"
                                      data-tour-target={raceIndex === 0 ? 'race-register-btn' : undefined}
                                      onClick={() => handleStartRegistration(race)}
                                      className={`min-h-10 px-3.5 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
                                        isJoined && !desktopCardRedirectUrl
                                          ? 'border border-[var(--border-button)] bg-[var(--surface-card)] hover:border-red-600 text-[var(--text-primary)]'
                                          : 'bg-red-700 hover:bg-red-600 text-white'
                                      }`}
                                    >
                                      <span>{desktopCardRedirectUrl ? 'Register' : isJoined ? 'Update' : 'Register'}</span>
                                      {desktopCardRedirectUrl ? (
                                        <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                                      ) : (
                                        <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
                                      )}
                                      {desktopCardRedirectUrl && (
                                        <span className="sr-only"> (opens external registration in a new tab)</span>
                                      )}
                                    </button>
                                  );
                                })()}
                              </div>
                              <button
                                type="button"
                                onClick={() => setInviteModalRace(race)}
                                className="min-h-10 w-full px-3 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] hover:border-red-600/45 hover:text-red-700 dark:hover:text-red-400 text-xs font-semibold text-[var(--text-primary)] inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
                              >
                                <UserPlus className="w-3.5 h-3.5 text-red-700 dark:text-red-400 shrink-0" aria-hidden="true" />
                                <span>Invite a friend</span>
                              </button>
                            </div>
                          </article>
                        );
                      })}
                    </div>
                  </div>
                )}
            </div>
          </section>

        {/* RIGHT EVENT INSPECTOR DOCK (>= 600px Split Canvas) */}
        {isSplitPane && (
          <aside
            id="runner_event_inspector_dock"
            aria-label="Selected event details and registration"
            className="rp-pane-contain flex flex-col min-h-0 h-full bg-[var(--surface-card)] overflow-hidden"
          >
            {selectedRace ? (
              <>
                <div className="shrink-0 px-3 sm:px-4 py-2 border-b border-[var(--border-default)] bg-[var(--surface-inset)]/60 space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 flex-wrap min-w-0">
                      <span
                        className={`inline-flex items-center px-2 py-0.5 rounded-full border text-xs font-semibold whitespace-nowrap tabular-nums ${
                          existingForRace
                            ? 'bg-amber-500/10 text-amber-800 dark:text-amber-300 border-amber-500/30'
                            : 'bg-emerald-100 text-emerald-900 border-emerald-400 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-700'
                        }`}
                      >
                        {existingForRace ? `Bib #${existingForRace.bibNumber}` : 'Registration Open'}
                      </span>
                      {isTestRace(selectedRace) && (
                        <span className="inline-flex items-center px-2 py-0.5 rounded-full border border-amber-500/35 bg-amber-500/10 text-xs font-semibold whitespace-nowrap text-amber-800 dark:text-amber-300">
                          Test Run
                        </span>
                      )}
                      <span className="inline-flex items-center gap-1 text-xs font-mono font-semibold tabular-nums whitespace-nowrap text-[var(--text-secondary)]">
                        <Calendar className="w-3.5 h-3.5 text-red-700 dark:text-red-400" aria-hidden="true" />
                        {selectedRace.date}
                      </span>
                    </div>

                    {filteredRaces.length > 1 && (
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => stepSelectedRace(-1)}
                          aria-label="Previous open event"
                          className="w-8 h-8 rounded-lg border border-[var(--border-default)] bg-[var(--surface-card)] hover:bg-[var(--surface-hover)] flex items-center justify-center text-[var(--text-primary)]"
                        >
                          <ChevronLeft className="w-4 h-4" aria-hidden="true" />
                        </button>
                        <span className="px-1 font-mono text-xs font-semibold tabular-nums text-[var(--text-secondary)]">
                          {selectedIndex >= 0 ? selectedIndex + 1 : 1}/{filteredRaces.length}
                        </span>
                        <button
                          type="button"
                          onClick={() => stepSelectedRace(1)}
                          aria-label="Next open event"
                          className="w-8 h-8 rounded-lg border border-[var(--border-default)] bg-[var(--surface-card)] hover:bg-[var(--surface-hover)] flex items-center justify-center text-[var(--text-primary)]"
                        >
                          <ChevronRight className="w-4 h-4" aria-hidden="true" />
                        </button>
                      </div>
                    )}
                  </div>
                  <h2 className="text-base font-display font-semibold text-[var(--text-primary)] truncate">
                    {selectedRace.name}
                  </h2>
                </div>

                <div className="flex-1 min-h-0 overflow-y-auto overscroll-y-contain p-3 sm:p-4 space-y-3">
                  {/* Uncropped 16:9 Poster Preview */}
                  <div
                    aria-label="Uncropped event poster preview"
                    className="relative aspect-video w-full rounded-xl border border-[var(--border-default)] bg-[#141416] overflow-hidden"
                  >
                    {selectedRace.posterImage ? (
                      <>
                        <img
                          src={selectedRace.posterImage}
                          alt={`${selectedRace.name} uncropped event poster`}
                          width={800}
                          height={450}
                          className="w-full h-full object-contain block"
                        />
                        <button
                          type="button"
                          onClick={() =>
                            setLightboxMedia({
                              title: selectedRace.name,
                              subtitle: selectedRace.date,
                              src: selectedRace.posterImage!,
                              alt: `${selectedRace.name} full event poster`,
                            })
                          }
                          aria-label={`Inspect full poster for ${selectedRace.name}`}
                          className="absolute top-2 right-2 min-h-11 lg:min-h-0 lg:h-8 px-3 rounded-lg border border-white/20 bg-[#141416]/90 hover:bg-[#141416] text-xs font-semibold text-white inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Maximize2 className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>Full View</span>
                        </button>
                      </>
                    ) : (
                      <div className="w-full h-full flex flex-col items-center justify-center text-center px-3 text-white">
                        <Flag className="w-6 h-6 text-zinc-400 mx-auto mb-1.5" aria-hidden="true" />
                        <p className="text-xs font-semibold text-zinc-300">
                          No promotional poster uploaded yet.
                        </p>
                      </div>
                    )}
                  </div>

                  <RunnerTelemetryStrip
                    ariaLabel="Event quick metrics"
                    className="rounded-xl border border-[var(--border-default)]"
                    items={[
                      { key: 'cats', label: 'Categories', value: String(raceDistances.length || 1) },
                      { key: 'splits', label: 'Checkpoints', value: String((selectedRace.checkpoints || []).length) },
                      { key: 'fee', label: 'Entry Fee', value: formatFeeRangePH(raceDistances), accent: 'red', wide: true },
                    ]}
                  />

                  <OpenEventDetailsSections
                    uid={uid}
                    race={selectedRace}
                    raceDistances={raceDistances}
                    existingForRace={existingForRace}
                    preferredDistance={distanceFilter !== 'all' ? distanceFilter : distance}
                    friendIdentity={friendIdentity}
                    sharedFriends={sharedFriends}
                    canInvite={can('personal.invites')}
                    onOpenLightbox={setLightboxMedia}
                    compactCourse={false}
                  />
                </div>

                {/* Pinned Dock Footer */}
                <div className="shrink-0 p-3 border-t border-[var(--border-default)] bg-[var(--surface-inset)]/70 grid grid-cols-1 [@media(max-height:480px)]:grid-cols-2 gap-2">
                  {(() => {
                    const dockRedirectUrl = getRaceRegistrationRedirectUrl(selectedRace);
                    return (
                      <button
                        type="button"
                        onClick={() => handleStartRegistration(selectedRace)}
                        disabled={!can('personal.register')}
                        className="min-h-11 w-full px-4 rounded-xl bg-red-700 hover:bg-red-600 text-white text-xs font-semibold uppercase tracking-wider inline-flex items-center justify-center gap-2 transition-colors disabled:opacity-50"
                      >
                        <span>
                          {dockRedirectUrl
                            ? 'Open External Registration'
                            : existingForRace
                              ? 'Continue to Update Details'
                              : 'Continue to Runner Details'}
                        </span>
                        {dockRedirectUrl ? (
                          <ExternalLink className="w-4 h-4" aria-hidden="true" />
                        ) : (
                          <ArrowRight className="w-4 h-4" aria-hidden="true" />
                        )}
                        {dockRedirectUrl && (
                          <span className="sr-only"> (opens in a new tab)</span>
                        )}
                      </button>
                    );
                  })()}
                  <button
                    type="button"
                    onClick={onBrowseAllRaces}
                    className="min-h-11 lg:min-h-9 w-full px-3 rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] hover:bg-[var(--surface-hover)] text-xs font-semibold text-[var(--text-primary)] inline-flex items-center justify-center gap-2 transition-colors"
                  >
                    <Trophy className="w-3.5 h-3.5 text-red-700 dark:text-red-400" aria-hidden="true" />
                    <span>View All Event Leaderboards</span>
                  </button>
                </div>
              </>
            ) : (
              <div className="flex-1 flex flex-col items-center justify-center p-4 text-center">
                <LayoutGrid className="w-7 h-7 text-[var(--text-secondary)] mb-2" aria-hidden="true" />
                <h2 className="text-sm font-semibold text-[var(--text-primary)]">Select an event</h2>
                <p className="text-xs text-[var(--text-secondary)] mt-1 max-w-xs">
                  Select an open race from the list to view distances, kit design, route checkpoints, and register.
                </p>
              </div>
            )}
          </aside>
        )}
      </div>
    </div>
      )}

      {/* Full-Resolution Poster / Kit Lightbox */}
      {lightboxMedia && (
        <DialogSurface
          variant="sheet"
          dismissOnBackdropClick
          maxWidthCss="56rem"
          titleId="runner_event_media_lightbox"
          onRequestClose={() => setLightboxMedia(null)}
          bodyClassName="p-3 sm:p-4 space-y-3"
        >
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <h2
                  id="runner_event_media_lightbox"
                  className="text-base font-display font-semibold text-[var(--text-primary)] truncate"
                >
                  {lightboxMedia.title}
                </h2>
                <p className="text-xs font-mono tabular-nums text-[var(--text-secondary)]">{lightboxMedia.subtitle}</p>
              </div>
              <button
                type="button"
                onClick={() => setLightboxMedia(null)}
                aria-label="Close full image view"
                className="min-h-11 min-w-11 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] hover:bg-[var(--surface-hover)] flex items-center justify-center text-[var(--text-primary)]"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>
            <div className="max-h-[70dvh] w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-inset)] p-2 flex items-center justify-center overflow-hidden">
              <img
                src={lightboxMedia.src}
                alt={lightboxMedia.alt}
                width={1200}
                height={800}
                className="max-w-full max-h-[66dvh] w-auto h-auto object-contain rounded"
              />
            </div>
          </div>
        </DialogSurface>
      )}
      <InviteFriendSheet
        open={Boolean(inviteModalRace)}
        race={inviteModalRace}
        uid={uid}
        senderName={friendIdentity?.displayName || composedFullName || 'A runner friend'}
        hasUsername={Boolean(friendIdentity?.username)}
        canInvite={can('personal.invites')}
        sharedFriends={sharedFriends}
        onClose={() => setInviteModalRace(null)}
      />
    </>
  );
}
