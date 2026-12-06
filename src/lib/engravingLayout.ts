import type { EngravingOrder, PublicLeaderboardEntry, Race, RunnerProfile } from '../types';
import { DEFAULT_ENGRAVING_TIME, formatEngravingDistance, formatEngravingTime, getOrderRefCode } from './engraving';

/**
 * Medal engraving layout model.
 *
 * Coordinates inside a template are millimetres measured from the top-left
 * corner of the medal face (Y grows downward, like the on-screen canvas).
 * Each text item is anchored at (x, y): horizontally by `align`, vertically at
 * the middle of its capital letters. This matches LightBurn text objects with
 * Align X = item align and Align Y = Middle, so the preview and the exported
 * .lbrn2 file place text on the same anchor point.
 */

export type EngravingFieldKey =
  | 'runnerName'
  | 'firstName'
  | 'lastName'
  | 'bibNumber'
  | 'distance'
  | 'finishingTime'
  | 'rank'
  | 'category'
  | 'club'
  | 'raceName'
  | 'raceDate'
  | 'customInscription';

export type EngravingItemSource = EngravingFieldKey | 'static';
export type EngravingTextAlign = 'left' | 'center' | 'right';
export type EngravingTimeFormat = 'full' | 'hms' | 'short';
export type EngravingMedalShape = 'circle' | 'rect';
export type EngravingLayerMode = 'fill' | 'line';

export const ENGRAVING_FIELD_LABELS: Record<EngravingFieldKey, string> = {
  runnerName: 'Runner name',
  firstName: 'First name',
  lastName: 'Last name',
  bibNumber: 'Bib number',
  distance: 'Distance (KM)',
  finishingTime: 'Finish time',
  rank: 'Rank',
  category: 'Category',
  club: 'Club / team',
  raceName: 'Race name',
  raceDate: 'Race date',
  customInscription: 'Custom inscription',
};

export const ENGRAVING_FIELD_KEYS = Object.keys(ENGRAVING_FIELD_LABELS) as EngravingFieldKey[];

export const ENGRAVING_FONT_PRESETS: readonly string[] = [
  'Arial',
  'Arial Black',
  'Arial Narrow',
  'Bahnschrift',
  'Calibri',
  'Cambria',
  'Century Gothic',
  'Consolas',
  'Courier New',
  'Franklin Gothic Medium',
  'Georgia',
  'Impact',
  'Segoe UI',
  'Tahoma',
  'Times New Roman',
  'Trebuchet MS',
  'Verdana',
  'Montserrat',
  'Oswald',
  'Roboto',
  'Bebas Neue',
];

export interface EngravingTextItem {
  id: string;
  source: EngravingItemSource;
  label: string;
  /** Only used when source === 'static'. */
  staticText: string;
  prefix: string;
  suffix: string;
  visible: boolean;
  x: number;
  y: number;
  fontFamily: string;
  /** LightBurn text height in mm (capital-letter height). */
  heightMm: number;
  bold: boolean;
  italic: boolean;
  uppercase: boolean;
  align: EngravingTextAlign;
  /** 0 disables. When set, text shrinks so its width never exceeds this value. */
  maxWidthMm: number;
  /** Only used when source === 'finishingTime'. */
  timeFormat: EngravingTimeFormat;
}

export interface EngravingLightBurnSettings {
  /** Where the medal centre lands on the LightBurn workspace (mm). */
  centerXmm: number;
  centerYmm: number;
  layerMode: EngravingLayerMode;
  speedMmS: number;
  maxPowerPct: number;
  minPowerPct: number;
  passes: number;
  /** Adds the medal outline on a second, non-output layer for alignment. */
  includeOutline: boolean;
}

export interface EngravingTemplate {
  version: 1;
  name: string;
  shape: EngravingMedalShape;
  widthMm: number;
  heightMm: number;
  items: EngravingTextItem[];
  lightburn: EngravingLightBurnSettings;
  updatedAt: string;
}

export type EngravingFieldValues = Record<EngravingFieldKey, string>;
export type EngravingRunnerOverrides = Partial<Record<EngravingFieldKey, string>>;

export const ENGRAVING_LIMITS = {
  minSizeMm: 10,
  maxSizeMm: 400,
  minTextHeightMm: 0.5,
  maxTextHeightMm: 100,
  maxItems: 24,
  maxTextLength: 120,
  maxAffixLength: 24,
  maxFontLength: 64,
  maxBedMm: 2000,
  maxSpeed: 20000,
} as const;

function makeItem(partial: Partial<EngravingTextItem> & Pick<EngravingTextItem, 'id' | 'source'>): EngravingTextItem {
  return {
    label: partial.source === 'static' ? 'Custom text' : ENGRAVING_FIELD_LABELS[partial.source as EngravingFieldKey],
    staticText: '',
    prefix: '',
    suffix: '',
    visible: true,
    x: 30,
    y: 30,
    fontFamily: 'Arial',
    heightMm: 4,
    bold: false,
    italic: false,
    uppercase: true,
    align: 'center',
    maxWidthMm: 0,
    timeFormat: 'full',
    ...partial,
  };
}

/** Default 60 mm round medal: name, distance, time, inscription visible; others ready to toggle on. */
export function createDefaultEngravingTemplate(): EngravingTemplate {
  return {
    version: 1,
    name: 'Round medal 60 mm',
    shape: 'circle',
    widthMm: 60,
    heightMm: 60,
    items: [
      makeItem({ id: 'raceName', source: 'raceName', y: 13, heightMm: 2.6, visible: false, maxWidthMm: 40 }),
      makeItem({ id: 'runnerName', source: 'runnerName', y: 22, heightMm: 4.5, bold: true, maxWidthMm: 46 }),
      makeItem({ id: 'club', source: 'club', y: 28, heightMm: 2.6, visible: false, maxWidthMm: 44 }),
      makeItem({ id: 'distance', source: 'distance', y: 33, heightMm: 5, bold: true }),
      makeItem({ id: 'finishingTime', source: 'finishingTime', y: 41, heightMm: 4 }),
      makeItem({ id: 'bibNumber', source: 'bibNumber', y: 47, heightMm: 2.6, prefix: 'BIB ', visible: false }),
      makeItem({ id: 'rank', source: 'rank', y: 47, heightMm: 2.6, visible: false, maxWidthMm: 40 }),
      makeItem({ id: 'customInscription', source: 'customInscription', y: 50, heightMm: 2.6, italic: true, uppercase: false, maxWidthMm: 38 }),
      makeItem({ id: 'raceDate', source: 'raceDate', y: 54, heightMm: 2.2, visible: false }),
    ],
    lightburn: {
      centerXmm: 50,
      centerYmm: 50,
      layerMode: 'fill',
      speedMmS: 100,
      maxPowerPct: 20,
      minPowerPct: 10,
      passes: 1,
      includeOutline: false,
    },
    updatedAt: new Date(0).toISOString(),
  };
}

// ---------------------------------------------------------------------------
// Text cleaning and value resolution
// ---------------------------------------------------------------------------

const CONTROL_CHARS_RE = /[\u0000-\u001F\u007F-\u009F]/g;
const ZERO_WIDTH_RE = /[\u200B-\u200D\u2060\uFEFF]/g;

/** Normalize text exactly once so preview, clipboard, and .lbrn2 output are byte-identical. */
export function cleanEngravingText(raw: unknown, maxLength: number = ENGRAVING_LIMITS.maxTextLength): string {
  if (typeof raw !== 'string') return '';
  return raw
    .normalize('NFC')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(CONTROL_CHARS_RE, '')
    .replace(ZERO_WIDTH_RE, '')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
}

/** Format an engraving time into one of the supported medal styles. Returns '' when unknown. */
export function formatEngravingTimeVariant(raw: string | undefined | null, variant: EngravingTimeFormat): string {
  const full = formatEngravingTime(raw, '');
  if (!full || full === DEFAULT_ENGRAVING_TIME) return '';
  const match = /^(\d{2,3}):(\d{2}):(\d{2})\.(\d{2})$/.exec(full);
  if (!match) return full;
  if (variant === 'full') return full;
  const hms = `${match[1]}:${match[2]}:${match[3]}`;
  if (variant === 'hms') return hms;
  const hours = Number.parseInt(match[1], 10);
  return hours > 0 ? `${hours}:${match[2]}:${match[3]}` : `${match[2]}:${match[3]}`;
}

const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

/** Format a YYYY-MM-DD race date as "DEC 6, 2026" without timezone drift. */
export function formatEngravingRaceDate(raw?: string | null): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec((raw || '').trim());
  if (!match) return cleanEngravingText(raw || '');
  const month = MONTHS[Number.parseInt(match[2], 10) - 1];
  if (!month) return cleanEngravingText(raw || '');
  return `${month} ${Number.parseInt(match[3], 10)}, ${match[1]}`;
}

function splitName(fullName: string): { first: string; last: string } {
  const parts = cleanEngravingText(fullName).split(' ').filter(Boolean);
  if (parts.length <= 1) return { first: parts[0] || '', last: '' };
  return { first: parts[0], last: parts[parts.length - 1] };
}

export interface EngravingValueContext {
  race?: Pick<Race, 'name' | 'date'> | null;
  runner?: Pick<RunnerProfile, 'firstName' | 'lastName' | 'teamName'> | null;
  result?: Pick<PublicLeaderboardEntry, 'categoryLabel'> | null;
  overrides?: EngravingRunnerOverrides | null;
}

/** Build every field value for one order. Overrides win, including intentional blanks. */
export function resolveEngravingFieldValues(
  order: Pick<EngravingOrder, 'id' | 'runnerName' | 'bibNumber' | 'distance' | 'finishingTime' | 'rank' | 'customInscription'>,
  context: EngravingValueContext = {},
): EngravingFieldValues {
  const runnerName = cleanEngravingText(order.runnerName);
  const split = splitName(runnerName);
  const base: EngravingFieldValues = {
    runnerName,
    firstName: cleanEngravingText(context.runner?.firstName) || split.first,
    lastName: cleanEngravingText(context.runner?.lastName) || split.last,
    bibNumber: getOrderRefCode(order),
    distance: formatEngravingDistance(order.distance, ''),
    finishingTime: formatEngravingTimeVariant(order.finishingTime, 'full'),
    rank: cleanEngravingText(order.rank),
    category: cleanEngravingText(context.result?.categoryLabel),
    club: cleanEngravingText(context.runner?.teamName),
    raceName: cleanEngravingText(context.race?.name),
    raceDate: formatEngravingRaceDate(context.race?.date),
    customInscription: cleanEngravingText(order.customInscription),
  };
  const overrides = context.overrides || {};
  for (const key of ENGRAVING_FIELD_KEYS) {
    const value = overrides[key];
    if (typeof value === 'string') base[key] = cleanEngravingText(value);
  }
  return base;
}

/** Final engraved string for one item (prefix + value + suffix, upper-cased when enabled). */
export function resolveEngravingItemText(
  item: EngravingTextItem,
  values: EngravingFieldValues,
  rawFinishingTime?: string | null,
  timeOverridden = false,
): string {
  let value: string;
  if (item.source === 'static') {
    value = cleanEngravingText(item.staticText);
  } else if (item.source === 'finishingTime' && !timeOverridden && rawFinishingTime !== undefined) {
    value = formatEngravingTimeVariant(rawFinishingTime, item.timeFormat);
  } else {
    value = values[item.source] || '';
  }
  if (!value) return '';
  const composed = cleanEngravingText(`${item.prefix}${value}${item.suffix}`, ENGRAVING_LIMITS.maxTextLength + 2 * ENGRAVING_LIMITS.maxAffixLength);
  return item.uppercase ? composed.toUpperCase() : composed;
}

export interface ResolvedEngravingItem {
  item: EngravingTextItem;
  text: string;
  /** Height actually written to LightBurn (may be reduced by fit-to-width). */
  heightMm: number;
  /** Measured width at `heightMm`, when a measurer was provided. */
  widthMm: number | null;
}

/** Width of `text` in mm when drawn at the item's font and the given cap height. */
export type EngravingTextMeasurer = (item: EngravingTextItem, text: string, heightMm: number) => number | null;

function round(value: number, digits = 3): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/** Resolve visible, non-empty items with fit-to-width heights applied. */
export function resolveEngravingItems(
  template: EngravingTemplate,
  values: EngravingFieldValues,
  options: { rawFinishingTime?: string | null; timeOverridden?: boolean; measure?: EngravingTextMeasurer } = {},
): ResolvedEngravingItem[] {
  const resolved: ResolvedEngravingItem[] = [];
  for (const item of template.items) {
    if (!item.visible) continue;
    const text = resolveEngravingItemText(item, values, options.rawFinishingTime, options.timeOverridden);
    if (!text) continue;
    let heightMm = item.heightMm;
    let widthMm = options.measure ? options.measure(item, text, heightMm) : null;
    if (widthMm !== null && item.maxWidthMm > 0 && widthMm > item.maxWidthMm) {
      heightMm = Math.max(ENGRAVING_LIMITS.minTextHeightMm, round((item.heightMm * item.maxWidthMm) / widthMm, 2));
      widthMm = options.measure ? options.measure(item, text, heightMm) : widthMm * (heightMm / item.heightMm);
    }
    resolved.push({ item, text, heightMm, widthMm });
  }
  return resolved;
}

/** Plain text block for clipboard: one line per visible item, top-to-bottom, then left-to-right. */
export function buildEngravingClipboardText(resolved: ResolvedEngravingItem[]): string {
  return [...resolved]
    .sort((a, b) => a.item.y - b.item.y || a.item.x - b.item.x)
    .map((entry) => entry.text)
    .join('\n');
}

/** Item bounding box in template mm (top-left origin). Requires a measured width. */
export function getEngravingItemBounds(entry: ResolvedEngravingItem): { left: number; top: number; right: number; bottom: number } | null {
  if (entry.widthMm === null) return null;
  const { item, heightMm, widthMm } = entry;
  const left = item.align === 'left' ? item.x : item.align === 'right' ? item.x - widthMm : item.x - widthMm / 2;
  return { left, right: left + widthMm, top: item.y - heightMm / 2, bottom: item.y + heightMm / 2 };
}

/** True when the item bounding box sits fully inside the medal face. */
export function isEngravingItemInsideMedal(entry: ResolvedEngravingItem, template: Pick<EngravingTemplate, 'shape' | 'widthMm' | 'heightMm'>): boolean {
  const bounds = getEngravingItemBounds(entry);
  if (!bounds) return true;
  const { widthMm: w, heightMm: h } = template;
  if (bounds.left < 0 || bounds.top < 0 || bounds.right > w || bounds.bottom > h) return false;
  if (template.shape === 'rect') return true;
  const rx = w / 2;
  const ry = h / 2;
  const corners: Array<[number, number]> = [
    [bounds.left, bounds.top],
    [bounds.right, bounds.top],
    [bounds.left, bounds.bottom],
    [bounds.right, bounds.bottom],
  ];
  return corners.every(([px, py]) => ((px - rx) / rx) ** 2 + ((py - ry) / ry) ** 2 <= 1.0001);
}

export interface EngravingWarning {
  itemId?: string;
  message: string;
}

/** Pre-flight checks so nothing wrong reaches the laser. */
export function getEngravingWarnings(
  template: EngravingTemplate,
  resolved: ResolvedEngravingItem[],
  options: { rawFinishingTime?: string | null; rankProvisional?: boolean; missingFonts?: string[] } = {},
): EngravingWarning[] {
  const warnings: EngravingWarning[] = [];
  const visibleTime = template.items.find((item) => item.visible && item.source === 'finishingTime');
  if (visibleTime && !resolved.some((entry) => entry.item.id === visibleTime.id)) {
    warnings.push({ itemId: visibleTime.id, message: 'Finish time is missing or 00:00:00.00. Check the result before engraving.' });
  }
  for (const item of template.items) {
    if (!item.visible || item.source === 'static' || item.source === 'finishingTime') continue;
    if (!resolved.some((entry) => entry.item.id === item.id)) {
      warnings.push({ itemId: item.id, message: `${item.label} is turned on but empty for this runner.` });
    }
  }
  if (options.rankProvisional && resolved.some((entry) => entry.item.source === 'rank')) {
    warnings.push({ message: 'Rank is provisional until the race is closed. Later chip times can still change it.' });
  }
  for (const entry of resolved) {
    if (!isEngravingItemInsideMedal(entry, template)) {
      warnings.push({ itemId: entry.item.id, message: `${entry.item.label} runs past the medal edge.` });
    }
  }
  for (const font of options.missingFonts || []) {
    warnings.push({ message: `Font "${font}" is not installed on this computer. LightBurn will substitute another font.` });
  }
  return warnings;
}

// ---------------------------------------------------------------------------
// LightBurn .lbrn2 export
// ---------------------------------------------------------------------------

function xmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function num(value: number): string {
  if (!Number.isFinite(value)) return '0';
  const fixed = round(value, 4).toFixed(4);
  return fixed.replace(/\.?0+$/, '') || '0';
}

/** Qt QFont::toString() descriptor used by LightBurn: family,pt,px,hint,weight,italic,underline,strike,fixed,raw. */
export function buildLightBurnFontDescriptor(item: Pick<EngravingTextItem, 'fontFamily' | 'bold' | 'italic'>): string {
  const family = cleanEngravingText(item.fontFamily, ENGRAVING_LIMITS.maxFontLength).replace(/,/g, ' ').trim() || 'Arial';
  return `${family},-1,100,5,${item.bold ? 75 : 50},${item.italic ? 1 : 0},0,0,0,0`;
}

const LIGHTBURN_ALIGN_X: Record<EngravingTextAlign, number> = { left: 0, center: 1, right: 2 };
/** LightBurn Align Y = Middle (centre of capital letters), matching the preview anchor. */
export const LIGHTBURN_ALIGN_Y_MIDDLE = 1;

/** Convert a template point (top-left origin, Y down) into LightBurn workspace mm (Y up). */
export function toLightBurnPoint(template: Pick<EngravingTemplate, 'widthMm' | 'heightMm' | 'lightburn'>, x: number, y: number): { x: number; y: number } {
  const { centerXmm, centerYmm } = template.lightburn;
  return {
    x: centerXmm - template.widthMm / 2 + x,
    y: centerYmm + template.heightMm / 2 - y,
  };
}

/** Build a LightBurn project with one editable text object per visible field. */
export function buildLightBurnProject(template: EngravingTemplate, resolved: ResolvedEngravingItem[]): string {
  const lb = template.lightburn;
  const lines: string[] = [];
  lines.push('<?xml version="1.0" encoding="UTF-8"?>');
  lines.push('<LightBurnProject AppVersion="1.4.00" FormatVersion="1" MaterialHeight="0" MirrorX="False" MirrorY="False">');
  lines.push(`    <CutSetting type="${lb.layerMode === 'fill' ? 'Scan' : 'Cut'}">`);
  lines.push('        <index Value="0"/>');
  lines.push('        <name Value="C00"/>');
  lines.push(`        <minPower Value="${num(lb.minPowerPct)}"/>`);
  lines.push(`        <maxPower Value="${num(lb.maxPowerPct)}"/>`);
  lines.push(`        <maxPower2 Value="${num(lb.maxPowerPct)}"/>`);
  lines.push(`        <speed Value="${num(lb.speedMmS)}"/>`);
  lines.push(`        <numPasses Value="${Math.max(1, Math.round(lb.passes))}"/>`);
  lines.push('        <priority Value="0"/>');
  lines.push('    </CutSetting>');
  if (lb.includeOutline) {
    lines.push('    <CutSetting type="Cut">');
    lines.push('        <index Value="1"/>');
    lines.push('        <name Value="C01"/>');
    lines.push('        <doOutput Value="0"/>');
    lines.push('        <priority Value="1"/>');
    lines.push('    </CutSetting>');
  }

  for (const entry of resolved) {
    const point = toLightBurnPoint(template, entry.item.x, entry.item.y);
    lines.push(
      `    <Shape Type="Text" CutIndex="0" Font="${xmlAttr(buildLightBurnFontDescriptor(entry.item))}" Str="${xmlAttr(entry.text)}" H="${num(entry.heightMm)}" LS="0" LnS="0" Ah="${LIGHTBURN_ALIGN_X[entry.item.align]}" Av="${LIGHTBURN_ALIGN_Y_MIDDLE}" Weld="1" HasBackupPath="0">`,
    );
    lines.push(`        <XForm>1 0 0 1 ${num(point.x)} ${num(point.y)}</XForm>`);
    lines.push('    </Shape>');
  }

  if (lb.includeOutline) {
    const center = toLightBurnPoint(template, template.widthMm / 2, template.heightMm / 2);
    if (template.shape === 'circle') {
      lines.push(`    <Shape Type="Ellipse" CutIndex="1" Rx="${num(template.widthMm / 2)}" Ry="${num(template.heightMm / 2)}">`);
    } else {
      lines.push(`    <Shape Type="Rect" CutIndex="1" W="${num(template.widthMm)}" H="${num(template.heightMm)}" Cr="0">`);
    }
    lines.push(`        <XForm>1 0 0 1 ${num(center.x)} ${num(center.y)}</XForm>`);
    lines.push('    </Shape>');
  }

  lines.push('</LightBurnProject>');
  return `${lines.join('\n')}\n`;
}

/** Safe, readable file name such as RP-8842-JUAN-DELA-CRUZ.lbrn2 */
export function buildLightBurnFileName(order: Pick<EngravingOrder, 'id' | 'bibNumber' | 'runnerName'>): string {
  const slug = cleanEngravingText(order.runnerName)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  const ref = getOrderRefCode(order).replace(/[^A-Z0-9-]/gi, '') || 'RUNNER';
  return `RP-${ref}${slug ? `-${slug}` : ''}.lbrn2`;
}

// ---------------------------------------------------------------------------
// Validation + station persistence
// ---------------------------------------------------------------------------

function clampNumber(raw: unknown, min: number, max: number, fallback: number): number {
  const value = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number.parseFloat(raw) : Number.NaN;
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

function pickString(raw: unknown, max: number, fallback = ''): string {
  return typeof raw === 'string' ? cleanEngravingText(raw, max) : fallback;
}

/** Affixes keep their edge spaces ("BIB " + 8842), so only strip unsafe characters. */
function pickAffix(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw
    .normalize('NFC')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(CONTROL_CHARS_RE, '')
    .replace(ZERO_WIDTH_RE, '')
    .slice(0, ENGRAVING_LIMITS.maxAffixLength);
}

const VALID_SOURCES = new Set<string>([...ENGRAVING_FIELD_KEYS, 'static']);

function sanitizeItem(raw: unknown, index: number, size: { w: number; h: number }): EngravingTextItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const data = raw as Record<string, unknown>;
  const source = typeof data.source === 'string' && VALID_SOURCES.has(data.source) ? (data.source as EngravingItemSource) : null;
  if (!source) return null;
  const id = typeof data.id === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(data.id) ? data.id : `item_${index}`;
  const defaultLabel = source === 'static' ? 'Custom text' : ENGRAVING_FIELD_LABELS[source];
  return {
    id,
    source,
    label: pickString(data.label, 40, defaultLabel) || defaultLabel,
    staticText: pickString(data.staticText, ENGRAVING_LIMITS.maxTextLength),
    prefix: pickAffix(data.prefix),
    suffix: pickAffix(data.suffix),
    visible: data.visible !== false,
    x: clampNumber(data.x, -size.w, size.w * 2, size.w / 2),
    y: clampNumber(data.y, -size.h, size.h * 2, size.h / 2),
    fontFamily: pickString(data.fontFamily, ENGRAVING_LIMITS.maxFontLength, 'Arial').replace(/[,"]/g, '') || 'Arial',
    heightMm: clampNumber(data.heightMm, ENGRAVING_LIMITS.minTextHeightMm, ENGRAVING_LIMITS.maxTextHeightMm, 4),
    bold: data.bold === true,
    italic: data.italic === true,
    uppercase: data.uppercase !== false,
    align: data.align === 'left' || data.align === 'right' ? data.align : 'center',
    maxWidthMm: clampNumber(data.maxWidthMm, 0, ENGRAVING_LIMITS.maxSizeMm, 0),
    timeFormat: data.timeFormat === 'hms' || data.timeFormat === 'short' ? data.timeFormat : 'full',
  };
}

/** Validate an untrusted template (localStorage or imported JSON). Returns null when unusable. */
export function sanitizeEngravingTemplate(raw: unknown): EngravingTemplate | null {
  if (!raw || typeof raw !== 'object') return null;
  const data = raw as Record<string, unknown>;
  if (!Array.isArray(data.items)) return null;
  const fallback = createDefaultEngravingTemplate();
  const widthMm = clampNumber(data.widthMm, ENGRAVING_LIMITS.minSizeMm, ENGRAVING_LIMITS.maxSizeMm, fallback.widthMm);
  const heightMm = clampNumber(data.heightMm, ENGRAVING_LIMITS.minSizeMm, ENGRAVING_LIMITS.maxSizeMm, fallback.heightMm);
  const seen = new Set<string>();
  const items: EngravingTextItem[] = [];
  data.items.slice(0, ENGRAVING_LIMITS.maxItems).forEach((rawItem, index) => {
    const item = sanitizeItem(rawItem, index, { w: widthMm, h: heightMm });
    if (!item) return;
    let id = item.id;
    let n = 1;
    while (seen.has(id)) id = `${item.id}_${n++}`;
    seen.add(id);
    items.push({ ...item, id });
  });
  const lbRaw = (data.lightburn && typeof data.lightburn === 'object' ? data.lightburn : {}) as Record<string, unknown>;
  const lb = fallback.lightburn;
  const maxPowerPct = clampNumber(lbRaw.maxPowerPct, 0, 100, lb.maxPowerPct);
  return {
    version: 1,
    name: pickString(data.name, 60, fallback.name) || fallback.name,
    shape: data.shape === 'rect' ? 'rect' : 'circle',
    widthMm,
    heightMm,
    items,
    lightburn: {
      centerXmm: clampNumber(lbRaw.centerXmm, -ENGRAVING_LIMITS.maxBedMm, ENGRAVING_LIMITS.maxBedMm, lb.centerXmm),
      centerYmm: clampNumber(lbRaw.centerYmm, -ENGRAVING_LIMITS.maxBedMm, ENGRAVING_LIMITS.maxBedMm, lb.centerYmm),
      layerMode: lbRaw.layerMode === 'line' ? 'line' : 'fill',
      speedMmS: clampNumber(lbRaw.speedMmS, 1, ENGRAVING_LIMITS.maxSpeed, lb.speedMmS),
      maxPowerPct,
      minPowerPct: Math.min(maxPowerPct, clampNumber(lbRaw.minPowerPct, 0, 100, lb.minPowerPct)),
      passes: Math.round(clampNumber(lbRaw.passes, 1, 20, lb.passes)),
      includeOutline: lbRaw.includeOutline === true,
    },
    updatedAt: typeof data.updatedAt === 'string' ? data.updatedAt.slice(0, 64) : new Date().toISOString(),
  };
}

const TEMPLATE_KEY_PREFIX = 'racepulse_engraving_template_v1::';
const TEMPLATE_LAST_KEY = `${TEMPLATE_KEY_PREFIX}last`;
const OVERRIDES_KEY_PREFIX = 'racepulse_engraving_overrides_v1::';

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function defaultStorage(): StorageLike | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

function readJson(storage: StorageLike | null, key: string): unknown {
  if (!storage) return null;
  try {
    const raw = storage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

/** Race template, else the station's last saved template, else the default. */
export function loadEngravingTemplate(raceId: string, storage: StorageLike | null = defaultStorage()): EngravingTemplate {
  const raceKey = `${TEMPLATE_KEY_PREFIX}${raceId || 'global'}`;
  return (
    sanitizeEngravingTemplate(readJson(storage, raceKey)) ||
    sanitizeEngravingTemplate(readJson(storage, TEMPLATE_LAST_KEY)) ||
    createDefaultEngravingTemplate()
  );
}

export function saveEngravingTemplate(raceId: string, template: EngravingTemplate, storage: StorageLike | null = defaultStorage()): boolean {
  if (!storage) return false;
  try {
    const payload = JSON.stringify(template);
    storage.setItem(`${TEMPLATE_KEY_PREFIX}${raceId || 'global'}`, payload);
    storage.setItem(TEMPLATE_LAST_KEY, payload);
    return true;
  } catch {
    return false;
  }
}

export type EngravingOverridesByRunner = Record<string, EngravingRunnerOverrides>;

export function loadEngravingOverrides(raceId: string, storage: StorageLike | null = defaultStorage()): EngravingOverridesByRunner {
  const raw = readJson(storage, `${OVERRIDES_KEY_PREFIX}${raceId || 'global'}`);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const result: EngravingOverridesByRunner = {};
  for (const [ref, value] of Object.entries(raw as Record<string, unknown>).slice(0, 5000)) {
    if (!/^[A-Za-z0-9-]{1,64}$/.test(ref) || !value || typeof value !== 'object') continue;
    const entry: EngravingRunnerOverrides = {};
    for (const key of ENGRAVING_FIELD_KEYS) {
      const fieldValue = (value as Record<string, unknown>)[key];
      if (typeof fieldValue === 'string') entry[key] = cleanEngravingText(fieldValue);
    }
    if (Object.keys(entry).length > 0) result[ref] = entry;
  }
  return result;
}

export function saveEngravingOverrides(raceId: string, overrides: EngravingOverridesByRunner, storage: StorageLike | null = defaultStorage()): boolean {
  if (!storage) return false;
  try {
    storage.setItem(`${OVERRIDES_KEY_PREFIX}${raceId || 'global'}`, JSON.stringify(overrides));
    return true;
  } catch {
    return false;
  }
}

/** Create a new custom static text item with a unique id. */
export function createStaticEngravingItem(template: EngravingTemplate): EngravingTextItem {
  const ids = new Set(template.items.map((item) => item.id));
  let n = 1;
  while (ids.has(`text_${n}`)) n++;
  return makeItem({
    id: `text_${n}`,
    source: 'static',
    label: `Custom text ${n}`,
    staticText: 'FINISHER',
    x: template.widthMm / 2,
    y: template.heightMm / 2,
    heightMm: 3,
  });
}
