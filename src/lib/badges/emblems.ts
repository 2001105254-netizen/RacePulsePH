import type { BadgeEmblemId, BadgeEmblemPreset } from './types';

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

export function getBadgeEmblemPreset(id: string | undefined): BadgeEmblemPreset {
  if (id && EMBLEM_BY_ID.has(id as BadgeEmblemId)) {
    return EMBLEM_BY_ID.get(id as BadgeEmblemId)!;
  }
  return BADGE_EMBLEM_PRESETS[0];
}
