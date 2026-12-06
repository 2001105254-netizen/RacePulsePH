import type { EngravingOrder, EngravingStatus } from '../types';
import { sanitizeCsvCell } from './security';

export const ENGRAVING_DISTANCE_PRESETS = ['3KM', '5KM', '10KM', '16KM', '21KM', '42KM'] as const;
export const DEFAULT_ENGRAVING_DISTANCE = '42KM';
export const DEFAULT_ENGRAVING_TIME = '00:00:00.00';

const FORBIDDEN_REF_CODES = new Set([
  '__proto__',
  'prototype',
  'constructor',
  'tostring',
  'tolocalestring',
  'valueof',
  'hasownproperty',
  'isprototypeof',
  'propertyisenumerable',
]);

const ENGRAVING_TIME_RE = /^(\d{1,3}):([0-5]\d):([0-5]\d)(?:\.(\d{1,9})|(\d{5}))?$/;
const VALID_ENGRAVING_STATUSES = new Set<EngravingStatus>(['queued', 'inprogress', 'ready', 'completed']);

/** Normalize a race bib into an uppercase engraving reference code (max 20 chars). */
export function normalizeEngravingBib(raw?: string | null): string {
  if (!raw) return '';
  return raw
    .trim()
    .replace(/[^a-zA-Z0-9-]/g, '')
    .toUpperCase()
    .slice(0, 20);
}

/** Validate that a normalized bib string is safe to use as an order document ID and reference code. */
export function isValidEngravingRefCode(raw?: string | null): boolean {
  const trimmed = (raw || '').trim();
  if (!trimmed) return false;
  if (FORBIDDEN_REF_CODES.has(trimmed.toLowerCase())) return false;
  const normalized = normalizeEngravingBib(trimmed);
  if (!normalized || normalized.length > 20) return false;
  if (FORBIDDEN_REF_CODES.has(normalized.toLowerCase())) return false;
  return /^[A-Z0-9][A-Z0-9-]{0,19}$/.test(normalized);
}

/** Resolve the display and export reference code for an engraving order (bib number, with id fallback). */
export function getOrderRefCode(order: Pick<EngravingOrder, 'id' | 'bibNumber'>): string {
  return normalizeEngravingBib(order.bibNumber) || order.id;
}

/** Format an engraving finishing time to HH:MM:SS.cc (2 decimal places). */
export function formatEngravingTime(
  value: string | undefined | null,
  fallback = '--:--:--.--',
): string {
  if (!value || !value.trim()) return fallback;
  const trimmed = value.trim();
  const match = ENGRAVING_TIME_RE.exec(trimmed);
  if (!match) return trimmed;
  const hours = match[1].padStart(2, '0');
  const mins = match[2];
  const secs = match[3];
  const hundredths = (match[4] || match[5] || '').padEnd(2, '0').slice(0, 2);
  return `${hours}:${mins}:${secs}.${hundredths}`;
}

/** Parse a finishing time string into padded hour, minute, second, and hundredths parts. */
export function parseEngravingTimeParts(raw?: string | null): {
  hour: string;
  min: string;
  sec: string;
  hundredths: string;
} | null {
  if (!raw || !raw.trim()) return null;
  const match = ENGRAVING_TIME_RE.exec(raw.trim());
  if (!match) return null;
  return {
    hour: match[1].padStart(2, '0'),
    min: match[2],
    sec: match[3],
    hundredths: (match[4] || match[5] || '').padEnd(2, '0').slice(0, 2),
  };
}

/** Assemble HH:MM:SS.cc from individual selector/input values. */
export function buildEngravingTime(
  hour: string,
  min: string,
  sec: string,
  hundredths?: string,
): string {
  const hNum = Math.max(0, Number.parseInt(hour, 10) || 0);
  const mNum = Math.min(59, Math.max(0, Number.parseInt(min, 10) || 0));
  const sNum = Math.min(59, Math.max(0, Number.parseInt(sec, 10) || 0));
  const cleanHundredths = (hundredths || '')
    .replace(/[^0-9]/g, '')
    .padEnd(2, '0')
    .slice(0, 2);
  return `${String(hNum).padStart(2, '0')}:${String(mNum).padStart(2, '0')}:${String(sNum).padStart(2, '0')}.${cleanHundredths}`;
}

function formatKmNumber(num: number): string {
  const rounded = Math.round(num * 1000) / 1000;
  return rounded.toFixed(3).replace(/\.?0+$/, '');
}

/** Validate and format a custom numeric kilometer input into e.g. "15KM" or "21.1KM". */
export function buildCustomKmDistance(raw?: string | null): string | null {
  if (!raw) return null;
  const cleaned = raw
    .trim()
    .replace(/\s*(?:km|k)\s*$/i, '')
    .trim();
  if (!/^\d+(?:\.\d+)?$/.test(cleaned)) return null;
  const num = Number(cleaned);
  if (!Number.isFinite(num) || num <= 0 || num > 999) return null;
  return `${formatKmNumber(num)}KM`;
}

/** Normalize legacy or verbose distance labels into specific "<number>KM" engraving strings. */
export function formatEngravingDistance(
  raw?: string | null,
  fallback = DEFAULT_ENGRAVING_DISTANCE,
): string {
  const trimmed = (raw || '').trim();
  if (!trimmed) return fallback;
  if (/^(?:full\s*)?marathon$/i.test(trimmed)) return '42KM';
  if (/^half\s*marathon$/i.test(trimmed)) return '21KM';

  const unitMatch = /(\d+(?:\.\d+)?)\s*(?:km|k)\b/i.exec(trimmed);
  if (unitMatch) {
    const num = Number(unitMatch[1]);
    if (Number.isFinite(num) && num > 0) {
      return `${formatKmNumber(num)}KM`;
    }
  }

  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const num = Number(trimmed);
    if (Number.isFinite(num) && num > 0) {
      return `${formatKmNumber(num)}KM`;
    }
  }

  return trimmed.toUpperCase();
}

/** Resolve a raw distance string into a preset KM option or a custom numeric KM draft. */
export function resolveEngravingDistanceOption(raw?: string | null): {
  distance: string;
  customDistance: string;
} {
  const normalized = formatEngravingDistance(raw);
  if ((ENGRAVING_DISTANCE_PRESETS as readonly string[]).includes(normalized)) {
    return { distance: normalized, customDistance: '' };
  }
  const kmMatch = /^(\d+(?:\.\d+)?)KM$/.exec(normalized);
  return {
    distance: 'Custom',
    customDistance: kmMatch ? kmMatch[1] : normalized,
  };
}

/** Find an order in the queue by exact id or normalized bib reference code (optional leading #). */
export function findOrderByRefCode(
  orders: EngravingOrder[],
  queryCode: string,
): EngravingOrder | null {
  const cleaned = queryCode.trim().replace(/^#/, '').toUpperCase();
  if (!cleaned) return null;
  const byId = orders.find((o) => o.id.toUpperCase() === cleaned);
  if (byId) return byId;
  const normalizedBib = normalizeEngravingBib(cleaned);
  if (!normalizedBib) return null;
  return orders.find((o) => normalizeEngravingBib(o.bibNumber) === normalizedBib) || null;
}

/** Check whether an order already exists for the given bib number. */
export function findDuplicateBibOrder(
  orders: EngravingOrder[],
  bibRaw: string,
): EngravingOrder | null {
  const normalized = normalizeEngravingBib(bibRaw);
  if (!normalized) return null;
  return (
    orders.find(
      (o) =>
        o.id.toUpperCase() === normalized ||
        normalizeEngravingBib(o.bibNumber) === normalized,
    ) || null
  );
}

export type LightBurnCsvScope = 'active' | 'filtered' | 'all';

export interface LightBurnCsvField {
  token: string;
  header: string;
  label: string;
  example: string;
}

export const LIGHTBURN_CSV_FIELDS: readonly LightBurnCsvField[] = [
  { token: '%0', header: 'Index', label: 'Row Index', example: '1' },
  { token: '%1', header: 'RefCode', label: 'Ref Code (Bib #)', example: '8842' },
  { token: '%2', header: 'RunnerName', label: 'Runner Name', example: 'MARIA SANTOS' },
  { token: '%3', header: 'BibNumber', label: 'Bib Number', example: '8842' },
  { token: '%4', header: 'FinishingTime', label: 'Finishing Time', example: '02:45:10.00' },
  { token: '%5', header: 'Distance', label: 'Race Distance (KM)', example: '42KM' },
  { token: '%6', header: 'Rank', label: 'Official Rank', example: '3rd Age Group' },
  { token: '%7', header: 'CustomInscription', label: 'Custom Inscription', example: 'SUB 3 GOAL' },
  { token: '%8', header: 'Status', label: 'Queue Status', example: 'queued' },
] as const;

export function selectOrdersForLightBurnCsv(
  orders: EngravingOrder[],
  scope: LightBurnCsvScope,
  filteredOrders: EngravingOrder[] = orders,
): EngravingOrder[] {
  if (scope === 'active') {
    return orders.filter((order) => order.status === 'queued' || order.status === 'inprogress');
  }
  if (scope === 'filtered') {
    return filteredOrders;
  }
  return orders;
}

/** Build a single 9-column LightBurn CSV row aligned with LIGHTBURN_CSV_FIELDS (%0..%8). */
export function buildEngravingCsvRow(order: EngravingOrder, index = 1): string {
  const refCode = getOrderRefCode(order);
  return [
    index,
    sanitizeCsvCell(refCode),
    sanitizeCsvCell(order.runnerName),
    sanitizeCsvCell(refCode),
    sanitizeCsvCell(formatEngravingTime(order.finishingTime)),
    sanitizeCsvCell(formatEngravingDistance(order.distance)),
    sanitizeCsvCell(order.rank || ''),
    sanitizeCsvCell(order.customInscription || ''),
    sanitizeCsvCell(order.status),
  ].join(',');
}

/** Export orders to LightBurn Variable-Text CSV keeping %0..%8 column positions intact. */
export function buildEngravingCsv(
  orders: EngravingOrder[],
  options?: { includeHeader?: boolean },
): string {
  const includeHeader = options?.includeHeader ?? true;
  const orderPriority: Record<EngravingStatus, number> = {
    queued: 0,
    inprogress: 1,
    ready: 2,
    completed: 3,
  };
  const sortedOrders = [...orders].sort(
    (a, b) => orderPriority[a.status] - orderPriority[b.status],
  );

  const headers = LIGHTBURN_CSV_FIELDS.map((field) => field.header);
  const rows = sortedOrders.map((order, idx) => buildEngravingCsvRow(order, idx + 1));

  return includeHeader ? [headers.join(','), ...rows].join('\n') : rows.join('\n');
}

/** Build a single tab-separated row for quick clipboard paste into LightBurn or Excel. */
export function buildEngravingTsvRow(order: EngravingOrder): string {
  return [
    order.runnerName,
    getOrderRefCode(order),
    formatEngravingDistance(order.distance),
    formatEngravingTime(order.finishingTime),
    order.rank || '',
    order.customInscription || '',
  ].join('\t');
}

/** Build an offline RXPv2 QR payload using bib as reference code, KM distance, and 2-decimal time. */
export function buildEngravingQrPayload(
  order: Pick<
    EngravingOrder,
    'id' | 'runnerName' | 'bibNumber' | 'distance' | 'finishingTime' | 'rank' | 'customInscription'
  >,
): string {
  const refCode = getOrderRefCode(order);
  return [
    'RXPv2',
    refCode,
    order.runnerName || '',
    refCode,
    formatEngravingDistance(order.distance),
    formatEngravingTime(order.finishingTime),
    order.rank || '',
    order.customInscription || '',
  ]
    .map((val) => String(val).replace(/\|/g, ' '))
    .join('|');
}

export interface ParsedEngravingQrOrder {
  id: string;
  runnerName: string;
  bibNumber: string;
  distance: string;
  finishingTime: string;
  rank: string;
  customInscription: string;
  status: EngravingStatus;
}

/** Parse RXPv2 pipe or legacy JSON QR payloads and normalize id, KM distance, and 2-decimal time. */
export function parseEngravingQrPayload(qrDataText: string): ParsedEngravingQrOrder {
  if (qrDataText.startsWith('RXPv2|') || qrDataText.includes('|')) {
    const parts = qrDataText.split('|');
    if (parts.length < 4) {
      throw new Error('Invalid or abbreviated pipe QR Sync format.');
    }
    const runnerName = (parts[2] || '').trim();
    const bibNumber = normalizeEngravingBib(parts[3] || parts[1]);
    if (!isValidEngravingRefCode(bibNumber) || !runnerName) {
      throw new Error('Missing critical runner details in QR code.');
    }
    return {
      id: bibNumber,
      runnerName,
      bibNumber,
      distance: formatEngravingDistance(parts[4]),
      finishingTime: formatEngravingTime(parts[5], DEFAULT_ENGRAVING_TIME),
      rank: (parts[6] || '').trim(),
      customInscription: (parts[7] || '').trim(),
      status: 'queued',
    };
  }

  const data = JSON.parse(qrDataText) as Record<string, unknown>;
  if (!data || typeof data !== 'object' || !data.rn || (!data.bn && !data.id)) {
    throw new Error('Invalid or incompatible QR Sync Ticket format.');
  }
  const runnerName = typeof data.rn === 'string' ? data.rn.trim() : '';
  const bibNumber = normalizeEngravingBib(
    typeof data.bn === 'string' ? data.bn : typeof data.id === 'string' ? data.id : '',
  );
  if (!isValidEngravingRefCode(bibNumber) || !runnerName) {
    throw new Error('Missing critical runner details in QR code.');
  }
  const status =
    typeof data.st === 'string' && VALID_ENGRAVING_STATUSES.has(data.st as EngravingStatus)
      ? (data.st as EngravingStatus)
      : 'queued';

  return {
    id: bibNumber,
    runnerName,
    bibNumber,
    distance: formatEngravingDistance(typeof data.ds === 'string' ? data.ds : undefined),
    finishingTime: formatEngravingTime(
      typeof data.ft === 'string' ? data.ft : undefined,
      DEFAULT_ENGRAVING_TIME,
    ),
    rank: typeof data.rk === 'string' ? data.rk.trim() : '',
    customInscription: typeof data.ci === 'string' ? data.ci.trim() : '',
    status,
  };
}
