import type { RecordedRunSummary } from '../runs/types';
import type {
  AthleteProgression,
  AthleteRankTitle,
  BadgeAnimationEffect,
  BadgeBorderStyle,
  BadgeCategory,
  BadgeDefinition,
  BadgeEmblemId,
  BadgeEmblemPreset,
  BadgePresetTemplate,
  BadgeRuleConfig,
  BadgeRuleType,
  BadgeTier,
  LevelProgressSummary,
  RunXpBreakdown,
  RunXpPaceTierLabel,
  UserBadgeAward,
} from './types';

export const BADGE_TIERS: readonly BadgeTier[] = [
  'common',
  'rare',
  'special',
  'epic',
  'legendary',
  'alamat',
] as const;

export const BADGE_CATEGORIES: readonly BadgeCategory[] = [
  'onboarding',
  'distance',
  'elevation',
  'races',
  'exploration',
  'community',
  'streaks',
  'special',
] as const;

export const BADGE_BORDER_STYLES: readonly BadgeBorderStyle[] = [
  'solid-ring',
  'double-crest',
  'laurel-wreath',
  'hex-tactical',
  'sunburst-ph',
  'ribbon-medal',
  'diamond-cut',
  'cyber-bezel',
  'alamat-gold',
] as const;

export const BADGE_ANIMATION_EFFECTS: readonly BadgeAnimationEffect[] = [
  'none',
  'shimmer-sweep',
  'gentle-float',
  'pulse-glow',
  'prism-tilt',
  'sparkle-orbit',
  'flame-aura',
] as const;

export const BADGE_EMBLEM_IDS: readonly BadgeEmblemId[] = [
  'sunrise-burst',
  'mountain-peak',
  'lightning-bolt',
  'trophy-crest',
  'laurel-crown',
  'compass-rose',
  'flame-spirit',
  'shoe-wings',
  'stopwatch-gold',
  'island-archipelago',
  'jeepney-star',
  'volcano-summit',
  'wave-runner',
  'heart-pulse',
  'shield-vanguard',
  'flag-finish',
  'moon-night',
  'diamond-alamat',
] as const;

export const BADGE_RULE_TYPES: readonly BadgeRuleType[] = [
  'welcome',
  'profile_complete',
  'race_joined',
  'race_finished',
  'race_podium',
  'race_champion',
  'run_count',
  'run_single_distance_km',
  'run_total_distance_km',
  'run_total_elevation_m',
  'run_time_window',
  'regions_explored',
  'club_joined',
  'friends_count',
  'social_posts_count',
  'kudos_received',
  'run_streak_weeks',
  'inbox_streak_days',
  'manual_grant',
] as const;

export const BADGE_TIER_META: Readonly<
  Record<
    BadgeTier,
    {
      id: BadgeTier;
      label: string;
      rankOrder: number;
      defaultPrimary: string;
      defaultSecondary: string;
    }
  >
> = {
  common: {
    id: 'common',
    label: 'Common',
    rankOrder: 1,
    defaultPrimary: '#64748B',
    defaultSecondary: '#94A3B8',
  },
  rare: {
    id: 'rare',
    label: 'Rare',
    rankOrder: 2,
    defaultPrimary: '#0EA5E9',
    defaultSecondary: '#38BDF8',
  },
  special: {
    id: 'special',
    label: 'Special',
    rankOrder: 3,
    defaultPrimary: '#DC2626',
    defaultSecondary: '#FBBF24',
  },
  epic: {
    id: 'epic',
    label: 'Epic',
    rankOrder: 4,
    defaultPrimary: '#10B981',
    defaultSecondary: '#A3E635',
  },
  legendary: {
    id: 'legendary',
    label: 'Legendary',
    rankOrder: 5,
    defaultPrimary: '#2563EB',
    defaultSecondary: '#22D3EE',
  },
  alamat: {
    id: 'alamat',
    label: 'Alamat',
    rankOrder: 6,
    defaultPrimary: '#F59E0B',
    defaultSecondary: '#EF4444',
  },
};

export const BADGE_CATEGORY_META: Readonly<
  Record<BadgeCategory, { id: BadgeCategory; label: string; description: string }>
> = {
  onboarding: {
    id: 'onboarding',
    label: 'Onboarding',
    description: 'Starter milestones for new Ka-RacePulse athletes.',
  },
  distance: {
    id: 'distance',
    label: 'Distance',
    description: 'Single-run and lifetime kilometer achievements.',
  },
  elevation: {
    id: 'elevation',
    label: 'Elevation',
    description: 'Verified vertical gain and mountain climb totals.',
  },
  races: {
    id: 'races',
    label: 'Official Races',
    description: 'Event registrations and verified finish-mat results.',
  },
  exploration: {
    id: 'exploration',
    label: 'Exploration',
    description: 'Runs logged across Philippine island groups and regions.',
  },
  community: {
    id: 'community',
    label: 'Community',
    description: 'Running clubs, friends, route posts, and kudos.',
  },
  streaks: {
    id: 'streaks',
    label: 'Streaks',
    description: 'Weekly run consistency and daily friend chat streaks.',
  },
  special: {
    id: 'special',
    label: 'Special',
    description: 'Timed windows, seasonal drops, and admin honors.',
  },
};

export const BADGE_BORDER_META: Readonly<
  Record<BadgeBorderStyle, { id: BadgeBorderStyle; label: string; summary: string }>
> = {
  'solid-ring': {
    id: 'solid-ring',
    label: 'Solid Ring',
    summary: 'Clean circular bezel with crisp outer stroke.',
  },
  'double-crest': {
    id: 'double-crest',
    label: 'Double Crest',
    summary: 'Dual concentric ring with contrasting inner trim.',
  },
  'laurel-wreath': {
    id: 'laurel-wreath',
    label: 'Laurel Wreath',
    summary: 'Championship botanical frame inspired by marathon medals.',
  },
  'hex-tactical': {
    id: 'hex-tactical',
    label: 'Hex Tactical',
    summary: 'Six-sided trail shield with sharp geometric facets.',
  },
  'sunburst-ph': {
    id: 'sunburst-ph',
    label: 'Sunburst PH',
    summary: 'Eight-ray Philippine sun crown around the emblem.',
  },
  'ribbon-medal': {
    id: 'ribbon-medal',
    label: 'Ribbon Medal',
    summary: 'Official finisher medallion hung from a top race ribbon.',
  },
  'diamond-cut': {
    id: 'diamond-cut',
    label: 'Diamond Cut',
    summary: 'Rotated four-corner bevel for prestige milestones.',
  },
  'cyber-bezel': {
    id: 'cyber-bezel',
    label: 'Cyber Bezel',
    summary: 'Chamfered telemetry bracket frame with corner notches.',
  },
  'alamat-gold': {
    id: 'alamat-gold',
    label: 'Alamat Gold',
    summary: 'Sovereign dual-tone crest reserved for flagship awards.',
  },
};

export const BADGE_ANIMATION_META: Readonly<
  Record<BadgeAnimationEffect, { id: BadgeAnimationEffect; label: string; summary: string }>
> = {
  none: {
    id: 'none',
    label: 'Static',
    summary: 'Zero motion overlay for calm presentation.',
  },
  'shimmer-sweep': {
    id: 'shimmer-sweep',
    label: 'Shimmer Sweep',
    summary: 'Subtle diagonal specular glint across the crest.',
  },
  'gentle-float': {
    id: 'gentle-float',
    label: 'Gentle Float',
    summary: 'Soft vertical hover rhythm on GPU transform.',
  },
  'pulse-glow': {
    id: 'pulse-glow',
    label: 'Pulse Glow',
    summary: 'Calibrated outer aura fade using GPU opacity.',
  },
  'prism-tilt': {
    id: 'prism-tilt',
    label: 'Prism Tilt',
    summary: 'Slow metallic facet angle oscillation.',
  },
  'sparkle-orbit': {
    id: 'sparkle-orbit',
    label: 'Sparkle Orbit',
    summary: 'Orbiting star points rotating around the frame.',
  },
  'flame-aura': {
    id: 'flame-aura',
    label: 'Flame Aura',
    summary: 'Warm Alamat crest flare animated on transform and opacity.',
  },
};

export const BADGE_RULE_META: Readonly<
  Record<
    BadgeRuleType,
    {
      id: BadgeRuleType;
      label: string;
      description: string;
      usesThreshold: boolean;
      thresholdLabel?: string;
      unit?: string;
    }
  >
> = {
  welcome: {
    id: 'welcome',
    label: 'Welcome Account',
    description: 'Awarded automatically to active runner accounts.',
    usesThreshold: false,
  },
  profile_complete: {
    id: 'profile_complete',
    label: 'Complete Profile',
    description: 'Awarded when username and athlete profile details are saved.',
    usesThreshold: false,
  },
  race_joined: {
    id: 'race_joined',
    label: 'Race Registration',
    description: 'Counts confirmed event registrations or claimed race bibs.',
    usesThreshold: true,
    thresholdLabel: 'Races joined',
    unit: 'races',
  },
  race_finished: {
    id: 'race_finished',
    label: 'Official Race Finish',
    description: 'Requires finalized race results with a clean official finish.',
    usesThreshold: true,
    thresholdLabel: 'Races finished',
    unit: 'races',
  },
  race_podium: {
    id: 'race_podium',
    label: 'Race Podium Finish',
    description: 'Requires a Top 3 overall placement on finalized official race results.',
    usesThreshold: true,
    thresholdLabel: 'Podium finishes',
    unit: 'podiums',
  },
  race_champion: {
    id: 'race_champion',
    label: 'Overall Race Champion',
    description: 'Requires 1st Overall placement on finalized official race results.',
    usesThreshold: true,
    thresholdLabel: 'Championship wins',
    unit: 'wins',
  },
  run_count: {
    id: 'run_count',
    label: 'Verified Run Count',
    description: 'Counts server-verified GPS runs.',
    usesThreshold: true,
    thresholdLabel: 'Verified runs',
    unit: 'runs',
  },
  run_single_distance_km: {
    id: 'run_single_distance_km',
    label: 'Single Run Distance',
    description: 'Longest verified single session distance in kilometers.',
    usesThreshold: true,
    thresholdLabel: 'Target distance',
    unit: 'km',
  },
  run_total_distance_km: {
    id: 'run_total_distance_km',
    label: 'Cumulative Distance',
    description: 'Lifetime verified GPS distance across all runs.',
    usesThreshold: true,
    thresholdLabel: 'Total distance',
    unit: 'km',
  },
  run_total_elevation_m: {
    id: 'run_total_elevation_m',
    label: 'Cumulative Elevation',
    description: 'Lifetime verified elevation gain in meters.',
    usesThreshold: true,
    thresholdLabel: 'Total elevation gain',
    unit: 'm',
  },
  run_time_window: {
    id: 'run_time_window',
    label: 'PHT Time Window',
    description: 'Verified runs started within a Philippine Standard Time hour range.',
    usesThreshold: true,
    thresholdLabel: 'Qualifying runs',
    unit: 'runs',
  },
  regions_explored: {
    id: 'regions_explored',
    label: 'Regions Explored',
    description: 'Distinct Philippine island groups or published course regions.',
    usesThreshold: true,
    thresholdLabel: 'Regions required',
    unit: 'regions',
  },
  club_joined: {
    id: 'club_joined',
    label: 'Club Membership',
    description: 'Active memberships across RacePulsePH running clubs.',
    usesThreshold: true,
    thresholdLabel: 'Clubs joined',
    unit: 'clubs',
  },
  friends_count: {
    id: 'friends_count',
    label: 'Running Friends',
    description: 'Accepted athlete friend connections.',
    usesThreshold: true,
    thresholdLabel: 'Friends count',
    unit: 'friends',
  },
  social_posts_count: {
    id: 'social_posts_count',
    label: 'Community Posts',
    description: 'Active run stories or route snaps shared on Home.',
    usesThreshold: true,
    thresholdLabel: 'Posts shared',
    unit: 'posts',
  },
  kudos_received: {
    id: 'kudos_received',
    label: 'Kudos Received',
    description: 'Total community kudos earned on shared posts.',
    usesThreshold: true,
    thresholdLabel: 'Kudos total',
    unit: 'kudos',
  },
  run_streak_weeks: {
    id: 'run_streak_weeks',
    label: 'Weekly Run Streak',
    description: 'Consecutive PHT weeks with at least one verified run.',
    usesThreshold: true,
    thresholdLabel: 'Streak weeks',
    unit: 'weeks',
  },
  inbox_streak_days: {
    id: 'inbox_streak_days',
    label: 'Daily Chat Streak',
    description: 'Longest consecutive PHT day streak with a running friend.',
    usesThreshold: true,
    thresholdLabel: 'Streak days',
    unit: 'days',
  },
  manual_grant: {
    id: 'manual_grant',
    label: 'Manual Admin Grant',
    description: 'Issued directly by RacePulsePH admins or superadmins.',
    usesThreshold: false,
  },
};

export const BADGE_EMBLEM_PRESETS: readonly BadgeEmblemPreset[] = [
  {
    id: 'sunrise-burst',
    label: 'Sunrise Burst',
    summary: 'Eight-ray Philippine dawn over the horizon.',
    viewBox: '0 0 64 64',
    primitives: [
      { kind: 'circle', cx: 32, cy: 36, r: 11, fill: 'primary' },
      { kind: 'line', x1: 32, y1: 10, x2: 32, y2: 19, stroke: 'secondary', strokeWidth: 3.5, strokeLinecap: 'round' },
      { kind: 'line', x1: 14, y1: 18, x2: 20, y2: 24, stroke: 'secondary', strokeWidth: 3.5, strokeLinecap: 'round' },
      { kind: 'line', x1: 50, y1: 18, x2: 44, y2: 24, stroke: 'secondary', strokeWidth: 3.5, strokeLinecap: 'round' },
      { kind: 'line', x1: 9, y1: 36, x2: 17, y2: 36, stroke: 'secondary', strokeWidth: 3.5, strokeLinecap: 'round' },
      { kind: 'line', x1: 47, y1: 36, x2: 55, y2: 36, stroke: 'secondary', strokeWidth: 3.5, strokeLinecap: 'round' },
      { kind: 'path', d: 'M12 49 H52', stroke: 'primary', strokeWidth: 3.5, strokeLinecap: 'round' },
    ],
  },
  {
    id: 'mountain-peak',
    label: 'Mountain Peak',
    summary: 'Twin Cordillera ridgeline with snow-lit summit facet.',
    viewBox: '0 0 64 64',
    primitives: [
      { kind: 'polygon', points: '8,49 27,16 46,49', fill: 'primary' },
      { kind: 'polygon', points: '30,49 43,25 56,49', fill: 'secondary', opacity: 0.9 },
      { kind: 'polygon', points: '27,16 21,27 27,25 33,27', fill: 'secondary' },
    ],
  },
  {
    id: 'lightning-bolt',
    label: 'Lightning Bolt',
    summary: 'High-tempo speedwork and interval split bolt.',
    viewBox: '0 0 64 64',
    primitives: [
      { kind: 'polygon', points: '35,8 16,35 30,35 26,56 48,27 33,27', fill: 'primary', stroke: 'secondary', strokeWidth: 2, strokeLinejoin: 'round' },
    ],
  },
  {
    id: 'trophy-crest',
    label: 'Trophy Crest',
    summary: 'Official podium cup with twin handles and base.',
    viewBox: '0 0 64 64',
    primitives: [
      { kind: 'path', d: 'M20 14 H44 V26 C44 34 38.5 39 32 39 C25.5 39 20 34 20 26 Z', fill: 'primary' },
      { kind: 'path', d: 'M20 18 H13 C13 26 16 29 20 29', fill: 'none', stroke: 'secondary', strokeWidth: 3, strokeLinecap: 'round' },
      { kind: 'path', d: 'M44 18 H51 C51 26 48 29 44 29', fill: 'none', stroke: 'secondary', strokeWidth: 3, strokeLinecap: 'round' },
      { kind: 'rect', x: 29, y: 39, width: 6, height: 9, fill: 'secondary' },
      { kind: 'rect', x: 22, y: 48, width: 20, height: 5, rx: 2, fill: 'primary' },
    ],
  },
  {
    id: 'laurel-crown',
    label: 'Laurel Crown',
    summary: 'Victorious marathon leaves framing a central star.',
    viewBox: '0 0 64 64',
    primitives: [
      { kind: 'path', d: 'M24 49 C14 42 12 26 21 15', fill: 'none', stroke: 'primary', strokeWidth: 4, strokeLinecap: 'round' },
      { kind: 'path', d: 'M40 49 C50 42 52 26 43 15', fill: 'none', stroke: 'primary', strokeWidth: 4, strokeLinecap: 'round' },
      { kind: 'polygon', points: '32,16 35,25 44,25 37,30 39,39 32,34 25,39 27,30 20,25 29,25', fill: 'secondary' },
    ],
  },
  {
    id: 'compass-rose',
    label: 'Compass Rose',
    summary: 'Four-point expedition needle for route navigators.',
    viewBox: '0 0 64 64',
    primitives: [
      { kind: 'circle', cx: 32, cy: 32, r: 21, fill: 'none', stroke: 'primary', strokeWidth: 3 },
      { kind: 'polygon', points: '32,13 38,32 32,30 26,32', fill: 'secondary' },
      { kind: 'polygon', points: '32,51 38,32 32,34 26,32', fill: 'primary' },
      { kind: 'circle', cx: 32, cy: 32, r: 3.5, fill: 'secondary' },
    ],
  },
  {
    id: 'flame-spirit',
    label: 'Flame Spirit',
    summary: 'Twin-tongue streak flame for unbroken consistency.',
    viewBox: '0 0 64 64',
    primitives: [
      { kind: 'path', d: 'M34 9 C38 20 48 25 48 37 C48 47 41 54 32 54 C23 54 16 47 16 37 C16 28 22 23 26 17 C27 23 30 25 31 25 C30 18 32 13 34 9 Z', fill: 'primary' },
      { kind: 'path', d: 'M32 30 C36 35 39 38 39 43 C39 47 36 50 32 50 C28 50 25 47 25 43 C25 38 29 35 32 30 Z', fill: 'secondary' },
    ],
  },
  {
    id: 'shoe-wings',
    label: 'Shoe Wings',
    summary: 'Winged cadence emblem for road and track strides.',
    viewBox: '0 0 64 64',
    primitives: [
      { kind: 'path', d: 'M14 44 L48 44 C51 44 53 41 51 38 L42 33 L35 24 L25 28 L20 35 L13 37 C11 38 11 44 14 44 Z', fill: 'primary' },
      { kind: 'path', d: 'M24 26 L12 16 L18 26 L10 23 L19 31', fill: 'none', stroke: 'secondary', strokeWidth: 3, strokeLinecap: 'round', strokeLinejoin: 'round' },
    ],
  },
  {
    id: 'stopwatch-gold',
    label: 'Stopwatch Gold',
    summary: 'Precision chronometer dial calibrated for race pace.',
    viewBox: '0 0 64 64',
    primitives: [
      { kind: 'rect', x: 27, y: 10, width: 10, height: 5, rx: 1.5, fill: 'secondary' },
      { kind: 'circle', cx: 32, cy: 36, r: 18, fill: 'none', stroke: 'primary', strokeWidth: 4 },
      { kind: 'line', x1: 32, y1: 36, x2: 32, y2: 24, stroke: 'secondary', strokeWidth: 3, strokeLinecap: 'round' },
      { kind: 'line', x1: 32, y1: 36, x2: 41, y2: 40, stroke: 'primary', strokeWidth: 3, strokeLinecap: 'round' },
      { kind: 'circle', cx: 32, cy: 36, r: 3, fill: 'secondary' },
    ],
  },
  {
    id: 'island-archipelago',
    label: 'Island Archipelago',
    summary: 'Three-star silhouette honoring Luzon, Visayas, and Mindanao.',
    viewBox: '0 0 64 64',
    primitives: [
      { kind: 'path', d: 'M22 14 L30 18 L28 29 L20 26 Z', fill: 'primary' },
      { kind: 'path', d: 'M27 32 L38 30 L36 39 L26 38 Z', fill: 'secondary' },
      { kind: 'path', d: 'M34 42 L48 41 L46 53 L31 50 Z', fill: 'primary' },
      { kind: 'circle', cx: 18, cy: 19, r: 2.5, fill: 'secondary' },
      { kind: 'circle', cx: 45, cy: 27, r: 2.5, fill: 'secondary' },
      { kind: 'circle', cx: 24, cy: 48, r: 2.5, fill: 'secondary' },
    ],
  },
  {
    id: 'jeepney-star',
    label: 'Jeepney Star',
    summary: 'Festive Filipino crest inspired by jeepney ornament geometry.',
    viewBox: '0 0 64 64',
    primitives: [
      { kind: 'polygon', points: '32,10 38,24 53,26 42,36 45,51 32,44 19,51 22,36 11,26 26,24', fill: 'primary' },
      { kind: 'circle', cx: 32, cy: 32, r: 7, fill: 'secondary' },
    ],
  },
  {
    id: 'volcano-summit',
    label: 'Volcano Summit',
    summary: 'Symmetrical Mayon-inspired cone with glowing crater.',
    viewBox: '0 0 64 64',
    primitives: [
      { kind: 'polygon', points: '10,50 27,20 37,20 54,50', fill: 'primary' },
      { kind: 'path', d: 'M26 16 C28 11 36 11 38 16', fill: 'none', stroke: 'secondary', strokeWidth: 3.5, strokeLinecap: 'round' },
      { kind: 'line', x1: 27, y1: 20, x2: 37, y2: 20, stroke: 'secondary', strokeWidth: 3, strokeLinecap: 'round' },
    ],
  },
  {
    id: 'wave-runner',
    label: 'Wave Runner',
    summary: 'Twin coastal tide swells for baywalk and island runs.',
    viewBox: '0 0 64 64',
    primitives: [
      { kind: 'path', d: 'M10 30 C16 22 24 22 30 30 C36 38 44 38 54 28', fill: 'none', stroke: 'primary', strokeWidth: 4.5, strokeLinecap: 'round' },
      { kind: 'path', d: 'M10 43 C16 35 24 35 30 43 C36 51 44 51 54 41', fill: 'none', stroke: 'secondary', strokeWidth: 4.5, strokeLinecap: 'round' },
      { kind: 'circle', cx: 46, cy: 17, r: 4, fill: 'secondary' },
    ],
  },
  {
    id: 'heart-pulse',
    label: 'Heart Pulse',
    summary: 'Cardio crest crossed by a crisp effort waveform.',
    viewBox: '0 0 64 64',
    primitives: [
      { kind: 'path', d: 'M32 51 L14 33 C9 28 9 19 15 15 C20 11 28 13 32 19 C36 13 44 11 49 15 C55 19 55 28 50 33 Z', fill: 'primary' },
      { kind: 'path', d: 'M17 31 H25 L29 22 L35 39 L39 31 H47', fill: 'none', stroke: 'secondary', strokeWidth: 3, strokeLinecap: 'round', strokeLinejoin: 'round' },
    ],
  },
  {
    id: 'shield-vanguard',
    label: 'Shield Vanguard',
    summary: 'Protective starter shield with diagonal race stripe.',
    viewBox: '0 0 64 64',
    primitives: [
      { kind: 'path', d: 'M16 14 L32 10 L48 14 V31 C48 42 41 50 32 54 C23 50 16 42 16 31 Z', fill: 'primary' },
      { kind: 'path', d: 'M24 32 L30 38 L42 24', fill: 'none', stroke: 'secondary', strokeWidth: 4, strokeLinecap: 'round', strokeLinejoin: 'round' },
    ],
  },
  {
    id: 'flag-finish',
    label: 'Flag Finish',
    summary: 'Finish chute pennant raised beside a vertical pole.',
    viewBox: '0 0 64 64',
    primitives: [
      { kind: 'line', x1: 18, y1: 12, x2: 18, y2: 53, stroke: 'secondary', strokeWidth: 4, strokeLinecap: 'round' },
      { kind: 'polygon', points: '20,14 50,21 20,31', fill: 'primary' },
      { kind: 'rect', x: 25, y: 19, width: 6, height: 6, fill: 'secondary' },
    ],
  },
  {
    id: 'moon-night',
    label: 'Moon Night',
    summary: 'Crescent moon and beacon stars for late-evening runners.',
    viewBox: '0 0 64 64',
    primitives: [
      { kind: 'path', d: 'M39 14 C27 15 19 25 20 37 C21 46 29 52 39 51 C30 48 26 39 28 30 C30 22 34 17 39 14 Z', fill: 'primary' },
      { kind: 'polygon', points: '44,18 46,23 51,23 47,26 48,31 44,28 40,31 41,26 37,23 42,23', fill: 'secondary' },
    ],
  },
  {
    id: 'diamond-alamat',
    label: 'Diamond Alamat',
    summary: 'Faceted championship gem for Alamat-tier legends.',
    viewBox: '0 0 64 64',
    primitives: [
      { kind: 'polygon', points: '20,14 44,14 54,27 32,52 10,27', fill: 'primary' },
      { kind: 'polygon', points: '20,14 32,27 44,14', fill: 'secondary', opacity: 0.9 },
      { kind: 'line', x1: 10, y1: 27, x2: 54, y2: 27, stroke: 'secondary', strokeWidth: 2.5 },
      { kind: 'line', x1: 32, y1: 27, x2: 32, y2: 52, stroke: 'secondary', strokeWidth: 2.5 },
    ],
  },
] as const;

const EMBLEM_BY_ID = new Map<BadgeEmblemId, BadgeEmblemPreset>(
  BADGE_EMBLEM_PRESETS.map((preset) => [preset.id, preset]),
);

const RANK_THRESHOLDS: ReadonlyArray<{ minLevel: number; title: AthleteRankTitle }> = [
  { minLevel: 25, title: 'Alamat' },
  { minLevel: 15, title: 'Ultra Strider' },
  { minLevel: 10, title: 'Marathoner' },
  { minLevel: 6, title: 'Trail Blazer' },
  { minLevel: 3, title: 'Road Runner' },
  { minLevel: 1, title: 'Pacer' },
];

export function getBadgeEmblemPreset(id: string | undefined): BadgeEmblemPreset {
  if (id && EMBLEM_BY_ID.has(id as BadgeEmblemId)) {
    return EMBLEM_BY_ID.get(id as BadgeEmblemId)!;
  }
  return BADGE_EMBLEM_PRESETS[0];
}

export function sanitizeHexColor(input: string | undefined | null, fallback = '#FF3B30'): string {
  const rawFallback = typeof fallback === 'string' ? fallback.trim() : '';
  const safeFallback = /^#[0-9a-fA-F]{6}$/.test(rawFallback)
    ? rawFallback.toUpperCase()
    : '#FF3B30';
  const trimmed = typeof input === 'string' ? input.trim() : '';
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) return trimmed.toUpperCase();
  if (/^#[0-9a-fA-F]{3}$/.test(trimmed)) {
    const [, r, g, b] = trimmed.split('');
    return `#${r}${r}${g}${g}${b}${b}`.toUpperCase();
  }
  return safeFallback;
}

export function xpForLevel(level: number): number {
  if (typeof level !== 'number' || !Number.isFinite(level) || level <= 1) return 0;
  const wholeLevel = Math.floor(level);
  return 50 * (wholeLevel - 1) * wholeLevel;
}

export function computeLevelFromXp(totalXp: number): LevelProgressSummary {
  const safeXp =
    typeof totalXp === 'number' && Number.isFinite(totalXp) && totalXp > 0
      ? Math.floor(totalXp)
      : 0;

  let low = 1;
  let high = 1;
  while (xpForLevel(high) <= safeXp) {
    low = high;
    high *= 2;
  }
  while (low + 1 < high) {
    const mid = Math.floor((low + high) / 2);
    if (xpForLevel(mid) <= safeXp) low = mid;
    else high = mid;
  }

  let rankTitle: AthleteRankTitle = 'Pacer';
  for (const tier of RANK_THRESHOLDS) {
    if (low >= tier.minLevel) {
      rankTitle = tier.title;
      break;
    }
  }

  return {
    totalXp: safeXp,
    level: low,
    currentLevelXp: xpForLevel(low),
    nextLevelXp: xpForLevel(low + 1),
    rankTitle,
  };
}

export const SPEED_XP_BASELINE_PACE_SEC = 420;
export const SPEED_XP_CAP_PACE_SEC = 210;
export const SPEED_XP_MIN_FLOOR_PACE_SEC = 150;
export const SPEED_XP_MIN_DISTANCE_M = 1000;
export const MIN_RUN_COMPLETION_XP = 15;
export const MAX_RUN_COMPLETION_XP = 2000;

export type RunXpSummaryInput = Pick<
  RecordedRunSummary,
  'distanceM' | 'elevationGainM' | 'verificationStatus'
> & {
  avgPaceSecPerKm?: number | null;
  movingTimeMs?: number | null;
};

export function computeRunXpBreakdown(
  runSummary: RunXpSummaryInput | null | undefined,
): RunXpBreakdown {
  if (!runSummary || runSummary.verificationStatus !== 'verified') {
    return {
      totalXp: 0,
      baseDistanceXp: 0,
      speedBonusXp: 0,
      speedBonusPct: 0,
      elevationXp: 0,
      paceSecPerKm: null,
      paceTierLabel: 'Unverified',
    };
  }
  const distanceM =
    typeof runSummary.distanceM === 'number' &&
    Number.isFinite(runSummary.distanceM) &&
    runSummary.distanceM > 0
      ? runSummary.distanceM
      : 0;
  const elevationGainM =
    typeof runSummary.elevationGainM === 'number' &&
    Number.isFinite(runSummary.elevationGainM) &&
    runSummary.elevationGainM > 0
      ? runSummary.elevationGainM
      : 0;

  let paceSecPerKm: number | null = null;
  if (
    typeof runSummary.avgPaceSecPerKm === 'number' &&
    Number.isFinite(runSummary.avgPaceSecPerKm) &&
    runSummary.avgPaceSecPerKm > 0
  ) {
    paceSecPerKm = Math.round(runSummary.avgPaceSecPerKm * 10) / 10;
  } else if (
    distanceM > 0 &&
    typeof runSummary.movingTimeMs === 'number' &&
    Number.isFinite(runSummary.movingTimeMs) &&
    runSummary.movingTimeMs > 0
  ) {
    paceSecPerKm = Math.round(((runSummary.movingTimeMs / 1000 / distanceM) * 1000) * 10) / 10;
  }

  const baseDistanceXp = Math.round((distanceM / 1000) * 10);
  const elevationXp = Math.floor(elevationGainM / 10);

  let speedBonusPct = 0;
  if (
    distanceM >= SPEED_XP_MIN_DISTANCE_M &&
    paceSecPerKm !== null &&
    paceSecPerKm >= SPEED_XP_MIN_FLOOR_PACE_SEC
  ) {
    const clampedPace = Math.max(
      SPEED_XP_CAP_PACE_SEC,
      Math.min(SPEED_XP_BASELINE_PACE_SEC, Math.round(paceSecPerKm)),
    );
    speedBonusPct = Math.round(
      ((SPEED_XP_BASELINE_PACE_SEC - clampedPace) * 100) /
        (SPEED_XP_BASELINE_PACE_SEC - SPEED_XP_CAP_PACE_SEC),
    );
  }

  const speedBonusXp = Math.round((baseDistanceXp * speedBonusPct) / 100);
  const totalXp = Math.min(
    MAX_RUN_COMPLETION_XP,
    Math.max(MIN_RUN_COMPLETION_XP, baseDistanceXp + speedBonusXp + elevationXp),
  );

  let paceTierLabel: RunXpPaceTierLabel = 'Base Effort';
  if (speedBonusPct >= 95) paceTierLabel = 'Elite Pace';
  else if (speedBonusPct >= 65) paceTierLabel = 'Tempo Pace';
  else if (speedBonusPct >= 30) paceTierLabel = 'Strong Pace';
  else if (speedBonusPct > 0) paceTierLabel = 'Steady Pace';

  return {
    totalXp,
    baseDistanceXp,
    speedBonusXp,
    speedBonusPct,
    elevationXp,
    paceSecPerKm,
    paceTierLabel,
  };
}

export function computeRunCompletionXp(
  runSummary: RunXpSummaryInput | null | undefined,
): number {
  return computeRunXpBreakdown(runSummary).totalXp;
}

function pad2(num: number): string {
  const safe = typeof num === 'number' && Number.isFinite(num) ? Math.floor(num) : 0;
  return String(Math.max(0, Math.min(23, safe))).padStart(2, '0');
}

export function formatBadgeRuleSummary(rule: BadgeRuleConfig): string {
  const t = typeof rule.threshold === 'number' && Number.isFinite(rule.threshold) ? rule.threshold : 1;
  switch (rule.type) {
    case 'welcome':
      return 'Join RacePulsePH as an active runner';
    case 'profile_complete':
      return 'Complete your athlete profile and handle';
    case 'race_joined':
      return rule.raceId
        ? `Register for event ${rule.raceId}`
        : `Join ${t} official ${t === 1 ? 'race' : 'races'}`;
    case 'race_finished':
      return rule.raceId
        ? `Finish official event ${rule.raceId}`
        : `Finish ${t} finalized ${t === 1 ? 'race' : 'races'}`;
    case 'race_podium':
      return rule.raceId
        ? `Reach Top 3 podium in ${rule.raceId}`
        : `Reach Top 3 podium in ${t} ${t === 1 ? 'race' : 'races'}`;
    case 'race_champion':
      return rule.raceId
        ? `Win 1st Overall in ${rule.raceId}`
        : `Win 1st Overall in ${t} ${t === 1 ? 'race' : 'races'}`;
    case 'run_count':
      return `Complete ${t} verified ${t === 1 ? 'run' : 'runs'}`;
    case 'run_single_distance_km':
      return `Run ${t} km in a single verified session`;
    case 'run_total_distance_km':
      return `Log ${t.toLocaleString('en-US')} km total verified distance`;
    case 'run_total_elevation_m':
      return `Climb ${t.toLocaleString('en-US')} m total verified elevation`;
    case 'run_time_window': {
      const start = pad2(rule.startHourPht ?? 0);
      const end = pad2(rule.endHourPht ?? 23);
      return `Start ${t} verified ${t === 1 ? 'run' : 'runs'} between ${start}:00 and ${end}:59 PHT`;
    }
    case 'regions_explored':
      if (Array.isArray(rule.targetRegions) && rule.targetRegions.length > 0) {
        return `Explore ${t} of ${rule.targetRegions.join(', ')}`;
      }
      return `Explore ${t} Philippine ${t === 1 ? 'region' : 'regions'}`;
    case 'club_joined':
      return `Join ${t} running ${t === 1 ? 'club' : 'clubs'}`;
    case 'friends_count':
      return `Connect with ${t} running ${t === 1 ? 'friend' : 'friends'}`;
    case 'social_posts_count':
      return `Share ${t} community ${t === 1 ? 'post' : 'posts'}`;
    case 'kudos_received':
      return `Receive ${t.toLocaleString('en-US')} community kudos`;
    case 'run_streak_weeks':
      return `Hold a ${t}-week PHT run streak`;
    case 'inbox_streak_days':
      return `Hold a ${t}-day friend chat streak`;
    case 'manual_grant':
      return 'Awarded manually by RacePulsePH stewards';
  }
}

function lookupBadge(
  badgesById: ReadonlyMap<string, BadgeDefinition> | Readonly<Record<string, BadgeDefinition>>,
  badgeId: string,
): BadgeDefinition | undefined {
  if (badgesById instanceof Map) return badgesById.get(badgeId);
  const record = badgesById as Readonly<Record<string, BadgeDefinition>>;
  return Object.prototype.hasOwnProperty.call(record, badgeId) ? record[badgeId] : undefined;
}

export function selectNextToastBadge(
  awards: readonly UserBadgeAward[],
  badgesById: ReadonlyMap<string, BadgeDefinition> | Readonly<Record<string, BadgeDefinition>>,
): { award: UserBadgeAward; badge: BadgeDefinition } | null {
  const candidates: Array<{
    award: UserBadgeAward;
    badge: BadgeDefinition;
    tierOrder: number;
    xp: number;
    awardedMs: number;
  }> = [];

  for (const award of awards) {
    if (!award || award.seenByUser) continue;
    const badge = lookupBadge(badgesById, award.badgeId);
    if (!badge || badge.status === 'archived') continue;
    const tierOrder = BADGE_TIER_META[badge.tier]?.rankOrder ?? 0;
    const xp = Number.isFinite(badge.xpReward) ? badge.xpReward : award.xpAwarded;
    const parsedMs = Date.parse(award.earnedAt);
    candidates.push({
      award,
      badge,
      tierOrder,
      xp,
      awardedMs: Number.isFinite(parsedMs) ? parsedMs : 0,
    });
  }

  if (candidates.length === 0) return null;

  candidates.sort((a, b) => {
    if (b.tierOrder !== a.tierOrder) return b.tierOrder - a.tierOrder;
    if (b.xp !== a.xp) return b.xp - a.xp;
    if (b.awardedMs !== a.awardedMs) return b.awardedMs - a.awardedMs;
    if (a.badge.sortOrder !== b.badge.sortOrder) return a.badge.sortOrder - b.badge.sortOrder;
    return a.badge.badgeId.localeCompare(b.badge.badgeId);
  });

  return { award: candidates[0].award, badge: candidates[0].badge };
}

export interface LevelXpWindow {
  xpIntoLevel: number;
  xpForNextLevel: number;
  percent: number;
}

export function computeLevelXpWindow(
  progression: Pick<AthleteProgression, 'totalXp' | 'currentLevelXp' | 'nextLevelXp'>,
): LevelXpWindow {
  const floor =
    typeof progression.currentLevelXp === 'number' &&
    Number.isFinite(progression.currentLevelXp) &&
    progression.currentLevelXp > 0
      ? Math.floor(progression.currentLevelXp)
      : 0;
  const ceil =
    typeof progression.nextLevelXp === 'number' && Number.isFinite(progression.nextLevelXp)
      ? Math.floor(progression.nextLevelXp)
      : 0;
  if (ceil <= floor) {
    return { xpIntoLevel: 0, xpForNextLevel: 0, percent: 0 };
  }
  const span = ceil - floor;
  const total =
    typeof progression.totalXp === 'number' && Number.isFinite(progression.totalXp)
      ? Math.floor(progression.totalXp)
      : 0;
  const intoLevel = Math.max(0, total - floor);
  const percent = Math.max(0, Math.min(100, Math.floor((intoLevel * 100) / span)));
  return {
    xpIntoLevel: intoLevel,
    xpForNextLevel: span,
    percent,
  };
}

export function computeXpProgressPercent(
  progression: Pick<AthleteProgression, 'totalXp' | 'currentLevelXp' | 'nextLevelXp'>,
): number {
  return computeLevelXpWindow(progression).percent;
}

export function formatAchievementToastAnnouncement(
  badgeName: string,
  xpAwarded: number,
  hasAction: boolean,
): string {
  const name = (badgeName || 'Achievement').trim() || 'Achievement';
  const safeXp = Number.isFinite(xpAwarded) && xpAwarded > 0 ? Math.floor(xpAwarded) : 0;
  return `${name} unlocked. +${safeXp} XP.${hasAction ? ' Actions available.' : ''}`;
}

export function buildAwardFallbackBadge(award: UserBadgeAward): BadgeDefinition {
  const safeTier: BadgeTier =
    award.tier && BADGE_TIER_META[award.tier] ? award.tier : 'common';
  const safeCategory: BadgeCategory =
    award.category && BADGE_CATEGORY_META[award.category] ? award.category : 'special';
  const tierDefaults = BADGE_TIER_META[safeTier];
  return {
    badgeId: award.badgeId,
    name: award.badgeName?.trim() || award.badgeId,
    description: 'Earned milestone preserved on your RacePulsePH athlete record.',
    tier: safeTier,
    category: safeCategory,
    artworkType: 'emblem',
    emblemId: 'trophy-crest',
    artworkUrl: '',
    borderStyle: 'solid-ring',
    primaryColor: tierDefaults.defaultPrimary,
    secondaryColor: tierDefaults.defaultSecondary,
    animationEffect: 'none',
    xpReward: award.xpAwarded,
    rule: { type: 'manual_grant' },
    hiddenUntilEarned: false,
    status: 'archived',
    sortOrder: 9999,
    createdAt: award.earnedAt,
    createdBy: award.grantedBy || 'system',
    updatedAt: award.earnedAt,
    updatedBy: award.grantedBy || 'system',
  };
}

export const ACHIEVEMENT_PRESET_PACK: readonly BadgePresetTemplate[] = [
  {
    badgeId: 'welcome_ka_racepulse',
    name: 'Welcome, Ka-RacePulse',
    description: 'Joined the RacePulsePH running community and started your Starter Trail.',
    tier: 'common',
    category: 'onboarding',
    artworkType: 'emblem',
    emblemId: 'shield-vanguard',
    borderStyle: 'solid-ring',
    primaryColor: '#DC2626',
    secondaryColor: '#F59E0B',
    animationEffect: 'shimmer-sweep',
    xpReward: 50,
    rule: { type: 'welcome' },
    hiddenUntilEarned: false,
    status: 'active',
    sortOrder: 10,
  },
  {
    badgeId: 'profile_runner_ready',
    name: 'Profile Ready',
    description: 'Completed your public runner profile details, handle, and emergency info.',
    tier: 'common',
    category: 'onboarding',
    artworkType: 'emblem',
    emblemId: 'heart-pulse',
    borderStyle: 'solid-ring',
    primaryColor: '#0EA5E9',
    secondaryColor: '#38BDF8',
    animationEffect: 'gentle-float',
    xpReward: 75,
    rule: { type: 'profile_complete' },
    hiddenUntilEarned: false,
    status: 'active',
    sortOrder: 15,
  },
  {
    badgeId: 'first_gps_stride',
    name: 'First GPS Stride',
    description: 'Completed your first server-verified GPS run in the Record tracker.',
    tier: 'common',
    category: 'onboarding',
    artworkType: 'emblem',
    emblemId: 'shoe-wings',
    borderStyle: 'double-crest',
    primaryColor: '#10B981',
    secondaryColor: '#34D399',
    animationEffect: 'gentle-float',
    xpReward: 100,
    rule: { type: 'run_count', threshold: 1 },
    hiddenUntilEarned: false,
    status: 'active',
    sortOrder: 20,
  },
  {
    badgeId: 'ten_gps_runs',
    name: 'Consistent Ten',
    description: 'Logged 10 server-verified GPS runs in the Record tracker.',
    tier: 'rare',
    category: 'streaks',
    artworkType: 'emblem',
    emblemId: 'stopwatch-gold',
    borderStyle: 'double-crest',
    primaryColor: '#2563EB',
    secondaryColor: '#60A5FA',
    animationEffect: 'shimmer-sweep',
    xpReward: 250,
    rule: { type: 'run_count', threshold: 10 },
    hiddenUntilEarned: false,
    status: 'active',
    sortOrder: 25,
  },
  {
    badgeId: 'club_member_first',
    name: 'Club Crew Member',
    description: 'Joined an active Philippine running club community on RacePulsePH.',
    tier: 'common',
    category: 'community',
    artworkType: 'emblem',
    emblemId: 'shield-vanguard',
    borderStyle: 'ribbon-medal',
    primaryColor: '#DC2626',
    secondaryColor: '#FB923C',
    animationEffect: 'gentle-float',
    xpReward: 100,
    rule: { type: 'club_joined', threshold: 1 },
    hiddenUntilEarned: false,
    status: 'active',
    sortOrder: 30,
  },
  {
    badgeId: 'club_double_crew',
    name: 'Multi-Club Connector',
    description: 'Became an active member of 2 running club crews.',
    tier: 'rare',
    category: 'community',
    artworkType: 'emblem',
    emblemId: 'jeepney-star',
    borderStyle: 'sunburst-ph',
    primaryColor: '#EA580C',
    secondaryColor: '#FACC15',
    animationEffect: 'shimmer-sweep',
    xpReward: 220,
    rule: { type: 'club_joined', threshold: 2 },
    hiddenUntilEarned: false,
    status: 'active',
    sortOrder: 35,
  },
  {
    badgeId: 'first_running_friend',
    name: 'Pacer Buddy',
    description: 'Connected with your first running friend on RacePulsePH.',
    tier: 'common',
    category: 'community',
    artworkType: 'emblem',
    emblemId: 'heart-pulse',
    borderStyle: 'solid-ring',
    primaryColor: '#EC4899',
    secondaryColor: '#F472B6',
    animationEffect: 'gentle-float',
    xpReward: 80,
    rule: { type: 'friends_count', threshold: 1 },
    hiddenUntilEarned: false,
    status: 'active',
    sortOrder: 40,
  },
  {
    badgeId: 'barkada_pack_five',
    name: 'Barkada Run Pack',
    description: 'Built a running barkada of 5 friends on RacePulsePH.',
    tier: 'rare',
    category: 'community',
    artworkType: 'emblem',
    emblemId: 'jeepney-star',
    borderStyle: 'double-crest',
    primaryColor: '#8B5CF6',
    secondaryColor: '#C084FC',
    animationEffect: 'pulse-glow',
    xpReward: 200,
    rule: { type: 'friends_count', threshold: 5 },
    hiddenUntilEarned: false,
    status: 'active',
    sortOrder: 45,
  },
  {
    badgeId: 'story_sharer_3',
    name: 'Track Storyteller',
    description: 'Shared 3 public run stories or route snaps with the community feed.',
    tier: 'common',
    category: 'community',
    artworkType: 'emblem',
    emblemId: 'compass-rose',
    borderStyle: 'solid-ring',
    primaryColor: '#14B8A6',
    secondaryColor: '#5EEAD4',
    animationEffect: 'gentle-float',
    xpReward: 150,
    rule: { type: 'social_posts_count', threshold: 3 },
    hiddenUntilEarned: false,
    status: 'active',
    sortOrder: 50,
  },
  {
    badgeId: 'kudos_magnet_25',
    name: 'Community Kudos Star',
    description: 'Earned 25 kudos reactions from fellow athletes across your posts.',
    tier: 'special',
    category: 'community',
    artworkType: 'emblem',
    emblemId: 'flame-spirit',
    borderStyle: 'sunburst-ph',
    primaryColor: '#F43F5E',
    secondaryColor: '#FB923C',
    animationEffect: 'pulse-glow',
    xpReward: 300,
    rule: { type: 'kudos_received', threshold: 25 },
    hiddenUntilEarned: false,
    status: 'active',
    sortOrder: 55,
  },
  {
    badgeId: 'first_race_registered',
    name: 'Starting Corral',
    description: 'Confirmed registration or claimed an official bib for your first event.',
    tier: 'common',
    category: 'races',
    artworkType: 'emblem',
    emblemId: 'flag-finish',
    borderStyle: 'solid-ring',
    primaryColor: '#DC2626',
    secondaryColor: '#FCA5A5',
    animationEffect: 'gentle-float',
    xpReward: 100,
    rule: { type: 'race_joined', threshold: 1 },
    hiddenUntilEarned: false,
    status: 'active',
    sortOrder: 60,
  },
  {
    badgeId: 'race_finisher_1',
    name: '1st Official Finish',
    description: 'Completed 1 finalized RacePulsePH event with a clean official timing record.',
    tier: 'common',
    category: 'races',
    artworkType: 'emblem',
    emblemId: 'flag-finish',
    borderStyle: 'ribbon-medal',
    primaryColor: '#B91C1C',
    secondaryColor: '#F59E0B',
    animationEffect: 'shimmer-sweep',
    xpReward: 150,
    rule: { type: 'race_finished', threshold: 1 },
    hiddenUntilEarned: false,
    status: 'active',
    sortOrder: 65,
  },
  {
    badgeId: 'race_finisher_2',
    name: '2 Races Finished',
    description: 'Crossed the official finish mat across 2 finalized RacePulsePH events.',
    tier: 'rare',
    category: 'races',
    artworkType: 'emblem',
    emblemId: 'trophy-crest',
    borderStyle: 'double-crest',
    primaryColor: '#DC2626',
    secondaryColor: '#FBBF24',
    animationEffect: 'shimmer-sweep',
    xpReward: 250,
    rule: { type: 'race_finished', threshold: 2 },
    hiddenUntilEarned: false,
    status: 'active',
    sortOrder: 70,
  },
  {
    badgeId: 'race_finisher_3',
    name: '3 Races Finished',
    description: 'Earned 3 clean official finishes across finalized RacePulsePH events.',
    tier: 'rare',
    category: 'races',
    artworkType: 'emblem',
    emblemId: 'trophy-crest',
    borderStyle: 'ribbon-medal',
    primaryColor: '#EA580C',
    secondaryColor: '#FDE047',
    animationEffect: 'pulse-glow',
    xpReward: 350,
    rule: { type: 'race_finished', threshold: 3 },
    hiddenUntilEarned: false,
    status: 'active',
    sortOrder: 75,
  },
  {
    badgeId: 'race_finisher_4',
    name: '4 Races Finished',
    description: 'Completed 4 finalized RacePulsePH events with verified official timing.',
    tier: 'special',
    category: 'races',
    artworkType: 'emblem',
    emblemId: 'laurel-crown',
    borderStyle: 'laurel-wreath',
    primaryColor: '#0D9488',
    secondaryColor: '#FBBF24',
    animationEffect: 'pulse-glow',
    xpReward: 450,
    rule: { type: 'race_finished', threshold: 4 },
    hiddenUntilEarned: false,
    status: 'active',
    sortOrder: 80,
  },
  {
    badgeId: 'race_finisher_5',
    name: '5 Races Finisher Club',
    description: 'Completed 5 finalized RacePulsePH events on official timing sheets.',
    tier: 'epic',
    category: 'races',
    artworkType: 'emblem',
    emblemId: 'laurel-crown',
    borderStyle: 'sunburst-ph',
    primaryColor: '#7C3AED',
    secondaryColor: '#F59E0B',
    animationEffect: 'prism-tilt',
    xpReward: 600,
    rule: { type: 'race_finished', threshold: 5 },
    hiddenUntilEarned: false,
    status: 'active',
    sortOrder: 85,
  },
  {
    badgeId: 'race_finisher_10',
    name: '10 Races Legend',
    description: 'Logged 10 clean official finishes across finalized RacePulsePH events.',
    tier: 'legendary',
    category: 'races',
    artworkType: 'emblem',
    emblemId: 'diamond-alamat',
    borderStyle: 'diamond-cut',
    primaryColor: '#B91C1C',
    secondaryColor: '#FDE047',
    animationEffect: 'sparkle-orbit',
    xpReward: 1200,
    rule: { type: 'race_finished', threshold: 10 },
    hiddenUntilEarned: false,
    status: 'active',
    sortOrder: 90,
  },
  {
    badgeId: 'official_finisher',
    name: 'Official Finisher',
    description: 'Crossed the finish mat in a finalized RacePulsePH event with a clean timing record.',
    tier: 'special',
    category: 'races',
    artworkType: 'emblem',
    emblemId: 'trophy-crest',
    borderStyle: 'ribbon-medal',
    primaryColor: '#B91C1C',
    secondaryColor: '#FBBF24',
    animationEffect: 'pulse-glow',
    xpReward: 400,
    rule: { type: 'race_finished', threshold: 1 },
    hiddenUntilEarned: false,
    status: 'active',
    sortOrder: 95,
  },
  {
    badgeId: 'race_podium_first',
    name: 'Podium Breaker',
    description: 'Finished inside the overall Top 3 podium in an official finalized race.',
    tier: 'special',
    category: 'races',
    artworkType: 'emblem',
    emblemId: 'trophy-crest',
    borderStyle: 'sunburst-ph',
    primaryColor: '#D97706',
    secondaryColor: '#FEF08A',
    animationEffect: 'pulse-glow',
    xpReward: 400,
    rule: { type: 'race_podium', threshold: 1 },
    hiddenUntilEarned: false,
    status: 'active',
    sortOrder: 105,
  },
  {
    badgeId: 'race_podium_three',
    name: 'Three-Time Podiumist',
    description: 'Earned 3 Top 3 podium finishes in official finalized RacePulsePH events.',
    tier: 'epic',
    category: 'races',
    artworkType: 'emblem',
    emblemId: 'laurel-crown',
    borderStyle: 'diamond-cut',
    primaryColor: '#EA580C',
    secondaryColor: '#FDE047',
    animationEffect: 'sparkle-orbit',
    xpReward: 850,
    rule: { type: 'race_podium', threshold: 3 },
    hiddenUntilEarned: false,
    status: 'active',
    sortOrder: 110,
  },
  {
    badgeId: 'race_champion_first',
    name: 'Overall Race Champion',
    description: 'Captured 1st Overall victory in a finalized RacePulsePH event.',
    tier: 'epic',
    category: 'races',
    artworkType: 'emblem',
    emblemId: 'laurel-crown',
    borderStyle: 'alamat-gold',
    primaryColor: '#F59E0B',
    secondaryColor: '#DC2626',
    animationEffect: 'flame-aura',
    xpReward: 500,
    rule: { type: 'race_champion', threshold: 1 },
    hiddenUntilEarned: false,
    status: 'active',
    sortOrder: 115,
  },
  {
    badgeId: 'race_champion_multi',
    name: '2x Race Champion',
    description: 'Claimed 1st Overall victory in 2 finalized RacePulsePH races.',
    tier: 'legendary',
    category: 'races',
    artworkType: 'emblem',
    emblemId: 'diamond-alamat',
    borderStyle: 'alamat-gold',
    primaryColor: '#DC2626',
    secondaryColor: '#FACC15',
    animationEffect: 'flame-aura',
    xpReward: 1200,
    rule: { type: 'race_champion', threshold: 2 },
    hiddenUntilEarned: false,
    status: 'active',
    sortOrder: 120,
  },
  {
    badgeId: 'three_k_spark',
    name: '3K Spark',
    description: 'Completed a verified 3 km run or official 3K race distance.',
    tier: 'common',
    category: 'distance',
    artworkType: 'emblem',
    emblemId: 'lightning-bolt',
    borderStyle: 'solid-ring',
    primaryColor: '#0EA5E9',
    secondaryColor: '#7DD3FC',
    animationEffect: 'gentle-float',
    xpReward: 80,
    rule: { type: 'run_single_distance_km', threshold: 3 },
    hiddenUntilEarned: false,
    status: 'active',
    sortOrder: 125,
  },
  {
    badgeId: 'five_k_finisher',
    name: '5K Strider',
    description: 'Completed a verified 5 km run or official 5K race distance.',
    tier: 'common',
    category: 'distance',
    artworkType: 'emblem',
    emblemId: 'shoe-wings',
    borderStyle: 'double-crest',
    primaryColor: '#10B981',
    secondaryColor: '#6EE7B7',
    animationEffect: 'shimmer-sweep',
    xpReward: 120,
    rule: { type: 'run_single_distance_km', threshold: 5 },
    hiddenUntilEarned: false,
    status: 'active',
    sortOrder: 130,
  },
  {
    badgeId: 'ten_k_club',
    name: '10K Club',
    description: 'Logged a verified single run or official finish of at least 10 km.',
    tier: 'rare',
    category: 'distance',
    artworkType: 'emblem',
    emblemId: 'lightning-bolt',
    borderStyle: 'hex-tactical',
    primaryColor: '#0EA5E9',
    secondaryColor: '#38BDF8',
    animationEffect: 'shimmer-sweep',
    xpReward: 250,
    rule: { type: 'run_single_distance_km', threshold: 10 },
    hiddenUntilEarned: false,
    status: 'active',
    sortOrder: 135,
  },
  {
    badgeId: 'fifteen_k_endurance',
    name: '15K Trail Blazer',
    description: 'Conquered a verified 15 km long run or official trail race.',
    tier: 'special',
    category: 'distance',
    artworkType: 'emblem',
    emblemId: 'mountain-peak',
    borderStyle: 'hex-tactical',
    primaryColor: '#0D9488',
    secondaryColor: '#2DD4BF',
    animationEffect: 'prism-tilt',
    xpReward: 350,
    rule: { type: 'run_single_distance_km', threshold: 15 },
    hiddenUntilEarned: false,
    status: 'active',
    sortOrder: 140,
  },
  {
    badgeId: 'half_marathon_21k',
    name: 'Half Marathoner 21K',
    description: 'Completed a verified 21 km run or official Half Marathon race finish.',
    tier: 'epic',
    category: 'distance',
    artworkType: 'emblem',
    emblemId: 'stopwatch-gold',
    borderStyle: 'laurel-wreath',
    primaryColor: '#2563EB',
    secondaryColor: '#F59E0B',
    animationEffect: 'sparkle-orbit',
    xpReward: 550,
    rule: { type: 'run_single_distance_km', threshold: 21 },
    hiddenUntilEarned: false,
    status: 'active',
    sortOrder: 145,
  },
  {
    badgeId: 'marathon_legend_42k',
    name: 'Full Marathon 42K',
    description: 'Conquered the full 42 km marathon distance on GPS or official race sheet.',
    tier: 'legendary',
    category: 'distance',
    artworkType: 'emblem',
    emblemId: 'diamond-alamat',
    borderStyle: 'diamond-cut',
    primaryColor: '#7C3AED',
    secondaryColor: '#FDE047',
    animationEffect: 'flame-aura',
    xpReward: 1100,
    rule: { type: 'run_single_distance_km', threshold: 42 },
    hiddenUntilEarned: false,
    status: 'active',
    sortOrder: 150,
  },
  {
    badgeId: 'cumulative_50km',
    name: '50K Road Apprentice',
    description: 'Accumulated 50 km of verified GPS runs and official race finishes.',
    tier: 'rare',
    category: 'distance',
    artworkType: 'emblem',
    emblemId: 'wave-runner',
    borderStyle: 'double-crest',
    primaryColor: '#0284C7',
    secondaryColor: '#38BDF8',
    animationEffect: 'shimmer-sweep',
    xpReward: 200,
    rule: { type: 'run_total_distance_km', threshold: 50 },
    hiddenUntilEarned: false,
    status: 'active',
    sortOrder: 155,
  },
  {
    badgeId: 'cumulative_100km',
    name: 'Century Runner 100K',
    description: 'Accumulated 100 km across verified runs and official race finishes.',
    tier: 'special',
    category: 'distance',
    artworkType: 'emblem',
    emblemId: 'flame-spirit',
    borderStyle: 'sunburst-ph',
    primaryColor: '#EA580C',
    secondaryColor: '#FACC15',
    animationEffect: 'pulse-glow',
    xpReward: 400,
    rule: { type: 'run_total_distance_km', threshold: 100 },
    hiddenUntilEarned: false,
    status: 'active',
    sortOrder: 160,
  },
  {
    badgeId: 'cumulative_250km',
    name: 'Quarter-Millennium 250K',
    description: 'Logged 250 km across verified GPS runs and official race finishes.',
    tier: 'epic',
    category: 'distance',
    artworkType: 'emblem',
    emblemId: 'volcano-summit',
    borderStyle: 'cyber-bezel',
    primaryColor: '#4F46E5',
    secondaryColor: '#22D3EE',
    animationEffect: 'sparkle-orbit',
    xpReward: 800,
    rule: { type: 'run_total_distance_km', threshold: 250 },
    hiddenUntilEarned: false,
    status: 'active',
    sortOrder: 165,
  },
  {
    badgeId: 'cordillera_climber',
    name: 'Cordillera Climber',
    description: 'Accumulated 1,000 m of verified elevation gain across your recorded climbs.',
    tier: 'epic',
    category: 'elevation',
    artworkType: 'emblem',
    emblemId: 'mountain-peak',
    borderStyle: 'laurel-wreath',
    primaryColor: '#059669',
    secondaryColor: '#A3E635',
    animationEffect: 'prism-tilt',
    xpReward: 500,
    rule: { type: 'run_total_elevation_m', threshold: 1000 },
    hiddenUntilEarned: false,
    status: 'active',
    sortOrder: 170,
  },
  {
    badgeId: 'dawn_patrol_ph',
    name: 'Dawn Patrol PH',
    description: 'Started a verified run between 4:00 AM and 6:59 AM PHT before the morning heat.',
    tier: 'rare',
    category: 'special',
    artworkType: 'emblem',
    emblemId: 'sunrise-burst',
    borderStyle: 'sunburst-ph',
    primaryColor: '#F59E0B',
    secondaryColor: '#EA580C',
    animationEffect: 'pulse-glow',
    xpReward: 150,
    rule: { type: 'run_time_window', threshold: 1, startHourPht: 4, endHourPht: 6 },
    hiddenUntilEarned: false,
    status: 'active',
    sortOrder: 175,
  },
  {
    badgeId: 'night_owl_strider',
    name: 'BGC Night Strider',
    description: 'Started a verified evening run between 7:00 PM and 11:59 PM PHT.',
    tier: 'rare',
    category: 'special',
    artworkType: 'emblem',
    emblemId: 'moon-night',
    borderStyle: 'cyber-bezel',
    primaryColor: '#312E81',
    secondaryColor: '#38BDF8',
    animationEffect: 'gentle-float',
    xpReward: 150,
    rule: { type: 'run_time_window', threshold: 1, startHourPht: 19, endHourPht: 23 },
    hiddenUntilEarned: false,
    status: 'active',
    sortOrder: 180,
  },
  {
    badgeId: 'weekly_streak_4',
    name: 'Four-Week Fire',
    description: 'Maintained at least one verified GPS run every week for 4 consecutive PHT weeks.',
    tier: 'special',
    category: 'streaks',
    artworkType: 'emblem',
    emblemId: 'flame-spirit',
    borderStyle: 'ribbon-medal',
    primaryColor: '#E11D48',
    secondaryColor: '#FBBF24',
    animationEffect: 'pulse-glow',
    xpReward: 400,
    rule: { type: 'run_streak_weeks', threshold: 4 },
    hiddenUntilEarned: false,
    status: 'active',
    sortOrder: 185,
  },
  {
    badgeId: 'archipelago_explorer',
    name: 'Archipelago Explorer',
    description: 'Completed verified runs across Luzon, Visayas, and Mindanao.',
    tier: 'legendary',
    category: 'exploration',
    artworkType: 'emblem',
    emblemId: 'island-archipelago',
    borderStyle: 'diamond-cut',
    primaryColor: '#2563EB',
    secondaryColor: '#22D3EE',
    animationEffect: 'sparkle-orbit',
    xpReward: 1000,
    rule: {
      type: 'regions_explored',
      threshold: 3,
      targetRegions: ['Luzon', 'Visayas', 'Mindanao'],
    },
    hiddenUntilEarned: false,
    status: 'active',
    sortOrder: 190,
  },
  {
    badgeId: 'alamat_founder',
    name: 'Alamat Founder',
    description: 'Awarded by RacePulsePH stewards to founding athletes and community builders.',
    tier: 'alamat',
    category: 'special',
    artworkType: 'emblem',
    emblemId: 'diamond-alamat',
    borderStyle: 'alamat-gold',
    primaryColor: '#F59E0B',
    secondaryColor: '#EF4444',
    animationEffect: 'flame-aura',
    xpReward: 1500,
    rule: { type: 'manual_grant' },
    hiddenUntilEarned: true,
    status: 'active',
    sortOrder: 200,
  },
];

