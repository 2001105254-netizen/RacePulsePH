export const ANDROID_GUIDE_STORAGE_PREFIX = 'racepulse_android_guide_v1:';

export type AndroidGuideStepId =
  | 'home'
  | 'explore'
  | 'register'
  | 'details'
  | 'payment'
  | 'discover'
  | 'map'
  | 'socials'
  | 'inbox'
  | 'passes'
  | 'profile';

export type AndroidGuidePreviewIcon =
  | 'qr'
  | 'bell'
  | 'switch'
  | 'flag'
  | 'clipboard'
  | 'invite'
  | 'shield'
  | 'online'
  | 'manual'
  | 'free'
  | 'route'
  | 'club'
  | 'ranking'
  | 'map'
  | 'gps'
  | 'xp'
  | 'feed'
  | 'cheer'
  | 'message'
  | 'friends'
  | 'streak'
  | 'ticket'
  | 'results'
  | 'engrave'
  | 'trophy'
  | 'rewind'
  | 'settings';

export interface AndroidGuidePreviewItem {
  id: string;
  title: string;
  badge: string;
  summary: string;
  icon: AndroidGuidePreviewIcon;
}

export interface AndroidGuideStep {
  id: AndroidGuideStepId;
  stepNumber: number;
  shortLabel: string;
  title: string;
  body: string;
  mode: 'spotlight' | 'stage';
  targetSelector?: string;
  fallbackSelector?: string;
  actionLabel?: string;
  previewItems?: readonly AndroidGuidePreviewItem[];
}

export const ANDROID_GUIDE_STEPS: readonly AndroidGuideStep[] = [
  {
    id: 'home',
    stepNumber: 1,
    shortLabel: 'Home',
    title: 'Your Runner home, alerts, and quick shortcuts',
    body: 'Start from Home to see race-week countdowns, your Starter Trail progress, and quick shortcuts across the Runner portal.',
    mode: 'spotlight',
    targetSelector: '[data-tour-target="nav-home"]',
    fallbackSelector: '[data-tour-target="nav-explore"]',
    actionLabel: 'Next: Events',
    previewItems: [
      {
        id: 'home-qr',
        title: 'Claim Printed Bib or Event QR',
        badge: 'My Passes',
        summary: 'Claim a printed race bib by QR in My Passes to link live splits, or open an organizer event QR in Events.',
        icon: 'qr',
      },
      {
        id: 'home-trail',
        title: 'Race Week Pass & Starter Trail',
        badge: 'Alerts',
        summary: 'Upcoming events within 7 days appear at the top with Alerts reminders and quick actions for runs, events, and friends.',
        icon: 'bell',
      },
      {
        id: 'home-switch',
        title: 'Participation & Socials',
        badge: '2 Views',
        summary: 'Switch anytime between My participation (races, map, passes) and Socials (community feed, cheers, and stories).',
        icon: 'switch',
      },
    ],
  },
  {
    id: 'explore',
    stepNumber: 2,
    shortLabel: 'Events',
    title: 'Open Events to browse Philippine races',
    body: 'Filter by Open Now, Upcoming, Completed, All, or Joined, or use search to find races by name, date, or distance.',
    mode: 'spotlight',
    targetSelector: '[data-tour-target="nav-events"]',
    fallbackSelector: '[data-tour-target="nav-explore"]',
    actionLabel: 'Next: Register & Invite',
  },
  {
    id: 'register',
    stepNumber: 3,
    shortLabel: 'Register & Invite',
    title: 'Inspect, Register, or Invite a Friend',
    body: 'Each race card lets you read route and kit details, start registration, or share an Invite a Friend link with your crew.',
    mode: 'spotlight',
    targetSelector: '[data-tour-target="race-register-btn"]',
    fallbackSelector: '[data-tour-target="explore-open-filter"]',
    actionLabel: 'Next: Sign-Up Form',
    previewItems: [
      {
        id: 'register-signup',
        title: 'Event Details & Register',
        badge: '4 Steps',
        summary: 'Open Event details to review distances, aid stations, and inclusions, then tap Register when ready.',
        icon: 'flag',
      },
      {
        id: 'register-invite',
        title: 'Invite a Friend on Each Card',
        badge: 'Crew Link',
        summary: 'Use Invite a Friend on any race card to message a connected runner or copy a direct invite link for your run group.',
        icon: 'invite',
      },
    ],
  },
  {
    id: 'details',
    stepNumber: 4,
    shortLabel: 'Sign-Up Form',
    title: 'Fill in your runner details',
    body: 'Choose your distance and Solo or Team entry, then enter your name, age, emergency contact, shirt size, and accept the terms.',
    mode: 'stage',
    actionLabel: 'Next: Payments',
    previewItems: [
      {
        id: 'distance',
        title: 'Distance & Entry',
        badge: '10K Solo',
        summary: 'Pick 5K, 10K, 21K, 42K, or ultra categories and select Solo, Duo, Trio, or Group entry.',
        icon: 'clipboard',
      },
      {
        id: 'runner',
        title: 'Runner & Emergency Details',
        badge: 'Required',
        summary: 'Enter your full name, age, emergency contact, and shirt size so organizers prepare the right kit.',
        icon: 'clipboard',
      },
      {
        id: 'terms',
        title: 'Terms & Consent',
        badge: 'Accept',
        summary: 'Check the event policy consent box to continue to payment or free confirmation.',
        icon: 'shield',
      },
    ],
  },
  {
    id: 'payment',
    stepNumber: 5,
    shortLabel: 'Payments',
    title: 'Pay to confirm your bib',
    body: 'Paid races use either Online Checkout (GCash, Maya, QRPh, or card) for instant confirmation, or Manual Transfer where you enter your reference number. Free races confirm right away.',
    mode: 'stage',
    actionLabel: 'Next: Routes, Clubs & Rankings',
    previewItems: [
      {
        id: 'online',
        title: 'Online Checkout',
        badge: 'Checkout · Paid',
        summary: 'Pay via PayMongo (GCash, Maya, QRPh, or card). Your bib confirms automatically once payment clears.',
        icon: 'online',
      },
      {
        id: 'manual',
        title: 'Manual Transfer',
        badge: 'Paste Ref · Reserve',
        summary: 'Scan the organizer QR or transfer via GCash or bank, enter your reference number, then tap Register to This Race.',
        icon: 'manual',
      },
      {
        id: 'free',
        title: 'Free Race Event',
        badge: 'Free · Confirmed',
        summary: 'Free events skip payment and assign your official bib number right away.',
        icon: 'free',
      },
    ],
  },
  {
    id: 'discover',
    stepNumber: 6,
    shortLabel: 'Routes & Rankings',
    title: 'Courses, Running Clubs, and Rankings',
    body: 'Explore verified GPX trails, find local run clubs, and check Fastest KM or Overall Level leaderboards across the Philippines.',
    mode: 'spotlight',
    targetSelector: '[data-tour-target="explore-section-tabs"]',
    fallbackSelector: '[data-tour-target="nav-routes-clubs"]',
    actionLabel: 'Next: Map & Speed XP',
    previewItems: [
      {
        id: 'discover-routes',
        title: 'Routes Across Luzon, Visayas & Mindanao',
        badge: 'GPX Maps',
        summary: 'Inspect official race courses with elevation profiles, checkpoints, and surface breakdowns, then open them directly on your Map.',
        icon: 'route',
      },
      {
        id: 'discover-clubs',
        title: 'Clubs & Group Chats',
        badge: 'Community',
        summary: 'Join local running clubs, set your primary club tag, view member standings, and jump into club group chats.',
        icon: 'club',
      },
      {
        id: 'discover-rankings',
        title: 'Fastest KM & Overall Level Rankings',
        badge: 'Leaderboard',
        summary: 'Compare Fastest KM efforts across 1K Split, 5K, 10K, 21K, and 42K plus Overall Level, filtered by This Month or All-Time, region, My Friends, My Club, division, and opt-in Privacy with sticky Your Standing.',
        icon: 'ranking',
      },
    ],
  },
  {
    id: 'map',
    stepNumber: 7,
    shortLabel: 'Map & Speed XP',
    title: 'Clear light Map, GPS tracker, and Speed XP',
    body: 'View routes clearly in light map default across both light and dark modes, record runs live, and earn XP scaled to distance, climb, and pace.',
    mode: 'spotlight',
    targetSelector: '[data-tour-target="nav-record"]',
    actionLabel: 'Next: Socials & Cheers',
    previewItems: [
      {
        id: 'map-controls',
        title: 'Clear Light Map & Collapsible Controls',
        badge: 'Clean View',
        summary: 'Pick a saved race course or Free Run, toggle 3D relief, and collapse or expand the panel below the map anytime.',
        icon: 'map',
      },
      {
        id: 'map-gps',
        title: 'Live Tracking, Splits & 200 m Trim',
        badge: 'Privacy',
        summary: 'Track live distance, pace, and per-kilometer splits, export GPX, choose Public, Followers, or Private, and hide the first and last 200 m around home.',
        icon: 'gps',
      },
      {
        id: 'map-xp',
        title: 'Speed-Relative Run XP Formula',
        badge: '86 XP Example',
        summary: 'Earn 10 XP/km base plus 1 XP per 10 m climb, boosted up to +100% for paces faster than 7:00 /km (down to 3:30 /km). Example: 5 km at 4:30 /km earns 86 XP.',
        icon: 'xp',
      },
    ],
  },
  {
    id: 'socials',
    stepNumber: 8,
    shortLabel: 'Socials & Cheers',
    title: 'Socials feed, Prestige tags, and Cheers',
    body: 'Switch to Socials to post run recaps and photos, cheer on friends with Filipino running reactions, and open athlete prestige profiles.',
    mode: 'spotlight',
    targetSelector: '[data-tour-target="workspace-switch-socials"]',
    fallbackSelector: '[data-tour-target="nav-home"]',
    actionLabel: 'Next: Inbox & Friends',
    previewItems: [
      {
        id: 'socials-posts',
        title: 'Discover & Following Feeds',
        badge: 'Run Cards',
        summary: 'Post photos, saved GPS run cards, and location tags to your Discover or Following feed, or comment and repost updates.',
        icon: 'feed',
      },
      {
        id: 'socials-cheers',
        title: 'Running Cheers & Moderation',
        badge: 'Kudos · Lakas!',
        summary: 'Send Kudos, Lakas!, Speed, Climb, or Milestone cheers on posts, tap any author Lv X · Rank badge to inspect their trophies, or Report and Block.',
        icon: 'cheer',
      },
    ],
  },
  {
    id: 'inbox',
    stepNumber: 9,
    shortLabel: 'Inbox & Friends',
    title: 'Messages, Crew Search, and Streaks',
    body: 'Message running partners, join club group chats, connect with friends by handle, and keep daily PHT chat streaks alive.',
    mode: 'spotlight',
    targetSelector: '[data-tour-target="nav-inbox"]',
    actionLabel: 'Next: Passes & Engraving',
    previewItems: [
      {
        id: 'inbox-chats',
        title: 'Direct Messages & Club Threads',
        badge: '1-on-1 & Club',
        summary: 'Chat directly with friends, share photos in threads, or coordinate training meetups in your club chat room.',
        icon: 'message',
      },
      {
        id: 'inbox-friends',
        title: 'Friends, Invites & Daily Streaks',
        badge: 'Chat Streak',
        summary: 'Search runners by @username, accept friend requests and race invites, and build consecutive PHT daily chat streaks and race reminders.',
        icon: 'streak',
      },
    ],
  },
  {
    id: 'passes',
    stepNumber: 10,
    shortLabel: 'My Races',
    title: 'My Races, QR Passes, Results, and Engraving',
    body: 'Open My Races in You anytime to check your Bib Number, QR check-in pass, official finish results, and medal engraving.',
    mode: 'spotlight',
    targetSelector: '[data-tour-target="nav-my-races"]',
    fallbackSelector: '[data-tour-target="nav-you"]',
    actionLabel: 'Next: Trophies & Rewind',
    previewItems: [
      {
        id: 'passes-bib',
        title: 'Bib Number & QR Pass',
        badge: 'Check-In',
        summary: 'Pull up your verified bib number, payment status, and check-in QR pass on race morning.',
        icon: 'ticket',
      },
      {
        id: 'passes-results',
        title: 'Claim Bib & Official Results',
        badge: 'Verified Time',
        summary: 'Scan a printed bib QR to import past entries, view finalized split times, and download finisher certificates.',
        icon: 'results',
      },
      {
        id: 'passes-engrave',
        title: 'Medal Engraving',
        badge: 'Finisher Kit',
        summary: 'Check and submit custom name or time engraving details for qualifying finished events.',
        icon: 'engrave',
      },
    ],
  },
  {
    id: 'profile',
    stepNumber: 11,
    shortLabel: 'Trophies & Rewind',
    title: 'Trophy Pins, Running Rewind, and Story Cards',
    body: 'Show up to 3 earned trophies on your public profile, replay your Running Rewind, and export 9:16 Stories or 1:1 Posts.',
    mode: 'spotlight',
    targetSelector: '[data-tour-target="nav-profile-badges"]',
    fallbackSelector: '[data-tour-target="nav-you"]',
    actionLabel: 'Finish Guide',
    previewItems: [
      {
        id: 'profile-pins',
        title: 'Trophy Case & 3 Pinned Badges',
        badge: 'Pin 3/3',
        summary: 'Earn XP badges across distance, climb, streaks, regions, and races, and pin up to 3 favorites onto your profile and Rankings row.',
        icon: 'trophy',
      },
      {
        id: 'profile-rewind',
        title: 'Running Rewind & Share Story Cards',
        badge: '9:16 · 1:1',
        summary: 'Watch your 4-slide Running Rewind recap and export high-resolution 9:16 Story or 1:1 Post PNG cards from Rewind, saved runs, or trophies.',
        icon: 'rewind',
      },
      {
        id: 'profile-settings',
        title: 'Profile, Weight & Privacy',
        badge: 'Settings',
        summary: 'Manage your @username, run club, weight in kg for calorie math, leaderboard opt-in toggle, and account security.',
        icon: 'settings',
      },
    ],
  },
] as const;

export interface InitialGuideStepContext {
  eventsInFormFlow: boolean;
  tab: string;
  exploreSection?: string;
  youSection?: string;
}

export function resolveInitialGuideStep(context: InitialGuideStepContext): AndroidGuideStepId {
  if (context.eventsInFormFlow) {
    return 'details';
  }
  switch (context.tab) {
    case 'home':
      return 'home';
    case 'explore':
      if (
        context.exploreSection === 'routes' ||
        context.exploreSection === 'clubs' ||
        context.exploreSection === 'rankings'
      ) {
        return 'discover';
      }
      return 'explore';
    case 'record':
      return 'map';
    case 'inbox':
      return 'inbox';
    case 'you':
      if (context.youSection === 'passes' || context.youSection === 'engraving') {
        return 'passes';
      }
      if (context.youSection === 'friends') {
        return 'inbox';
      }
      return 'profile';
    default:
      return 'home';
  }
}

export function androidGuideStorageKey(uid: string): string {
  const trimmed = uid.trim();
  return trimmed ? `${ANDROID_GUIDE_STORAGE_PREFIX}${trimmed}` : '';
}

function resolveStorage(storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null): Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null {
  if (storage !== undefined) return storage;
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function hasCompletedAndroidGuide(
  uid: string,
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null,
): boolean {
  const key = androidGuideStorageKey(uid);
  if (!key) return false;
  try {
    const target = resolveStorage(storage);
    const val = target?.getItem(key);
    return val === 'completed' || val === 'skipped';
  } catch {
    return false;
  }
}

export function markAndroidGuideCompleted(
  uid: string,
  status: 'completed' | 'skipped' = 'completed',
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null,
): boolean {
  const key = androidGuideStorageKey(uid);
  if (!key) return false;
  try {
    const target = resolveStorage(storage);
    if (!target) return false;
    target.setItem(key, status);
    return true;
  } catch {
    return false;
  }
}

export function resetAndroidGuide(
  uid: string,
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null,
): boolean {
  const key = androidGuideStorageKey(uid);
  if (!key) return false;
  try {
    const target = resolveStorage(storage);
    if (!target) return false;
    target.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

export interface AndroidGuideAutoLaunchInput {
  isAndroid: boolean;
  uid: string;
  hasCompleted: boolean;
  canRegister: boolean;
  hasExploreTab: boolean;
  profilesLoaded: boolean;
  blocked: boolean;
}

export function shouldAutoLaunchAndroidGuide(input: AndroidGuideAutoLaunchInput): boolean {
  if (!input.isAndroid) return false;
  if (!input.uid.trim()) return false;
  if (!input.profilesLoaded) return false;
  if (input.hasCompleted) return false;
  if (input.blocked) return false;
  if (!input.canRegister) return false;
  if (!input.hasExploreTab) return false;
  return true;
}

export function isAndroidGuideEnabled(options: {
  isAndroidNative: boolean;
  isDev: boolean;
  sessionFlag?: string | null;
  search?: string;
}): boolean {
  if (options.isAndroidNative) return true;
  if (!options.isDev) return false;

  let sessionFlag = options.sessionFlag;
  let search = options.search;
  if (typeof window !== 'undefined') {
    if (sessionFlag === undefined) {
      try {
        sessionFlag = window.sessionStorage.getItem('racepulse_e2e_android_tutorial');
      } catch {
        sessionFlag = null;
      }
    }
    if (search === undefined) {
      search = window.location.search;
    }
  }

  if (sessionFlag === '1') return true;
  if (search && new URLSearchParams(search).get('previewAndroidGuide') === '1') return true;
  return false;
}

export interface RectLike {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface ViewportSize {
  width: number;
  height: number;
}

export interface SpotlightBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface CursorPoint {
  x: number;
  y: number;
}

export interface SpotlightPlacement {
  cardPlacement: 'top' | 'bottom' | 'center';
  spotlightBox: SpotlightBox | null;
  cursorPoint: CursorPoint | null;
}

function clamp(value: number, min: number, max: number): number {
  if (max < min) return min;
  return Math.min(Math.max(value, min), max);
}

export function computeSpotlightPlacement(
  targetRect: RectLike | null,
  viewport: ViewportSize,
): SpotlightPlacement {
  if (
    !targetRect ||
    !Number.isFinite(targetRect.left) ||
    !Number.isFinite(targetRect.top) ||
    !Number.isFinite(targetRect.width) ||
    !Number.isFinite(targetRect.height) ||
    targetRect.width <= 0 ||
    targetRect.height <= 0 ||
    viewport.width <= 0 ||
    viewport.height <= 0
  ) {
    return {
      cardPlacement: 'center',
      spotlightBox: null,
      cursorPoint: null,
    };
  }

  const pad = 6;
  const rawLeft = clamp(targetRect.left - pad, 0, Math.max(0, viewport.width - 12));
  const rawTop = clamp(targetRect.top - pad, 0, Math.max(0, viewport.height - 12));
  const rawRight = clamp(targetRect.left + targetRect.width + pad, rawLeft + 12, viewport.width);
  const rawBottom = clamp(targetRect.top + targetRect.height + pad, rawTop + 12, viewport.height);

  const spotlightBox: SpotlightBox = {
    left: Math.round(rawLeft),
    top: Math.round(rawTop),
    width: Math.round(rawRight - rawLeft),
    height: Math.round(rawBottom - rawTop),
  };

  // Anchor pointer tip on the lower-right interior of the highlighted control so the
  // cursor arrow body does not cover the target label.
  const cursorX = clamp(
    targetRect.left + targetRect.width * 0.72,
    8,
    Math.max(8, viewport.width - 24),
  );
  const cursorY = clamp(
    targetRect.top + targetRect.height * 0.66,
    8,
    Math.max(8, viewport.height - 24),
  );

  const targetCenterY = targetRect.top + targetRect.height / 2;
  const cardPlacement = targetCenterY >= viewport.height * 0.5 ? 'top' : 'bottom';

  return {
    cardPlacement,
    spotlightBox,
    cursorPoint: {
      x: Math.round(cursorX),
      y: Math.round(cursorY),
    },
  };
}
