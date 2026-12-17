import type { jsPDF as JsPDFInstance } from 'jspdf';
import { formatDateTime } from './preciseTime';
import { AgeCategory, Gender, Race, RunnerProfile } from '../types';
import { runnerDivisionLabel, runnerEntryCategory } from './raceEntry';
import { findRunnerAgeCategory } from './timing';

type JsPdfWithAutoTable = JsPDFInstance & { lastAutoTable?: { finalY?: number } };

function nextAutoTableY(pdf: JsPDFInstance, fallback: number, offset: number): number {
  const finalY = (pdf as JsPdfWithAutoTable).lastAutoTable?.finalY;
  return (typeof finalY === 'number' && Number.isFinite(finalY) ? finalY : fallback) + offset;
}

export function findAgeCategory(ageCategories: AgeCategory[], gender: Gender, age: number): AgeCategory | undefined {
  return ageCategories.find((c) => c.gender === gender && age >= c.minAge && age <= c.maxAge);
}

export interface RunnerReportGroup {
  distance: string;
  categoryLabel: string;
  runners: RunnerProfile[];
}

const NAME_SUFFIXES = new Set(['JR', 'JR.', 'SR', 'SR.', 'II', 'III', 'IV', 'V']);

/**
 * Formats a runner's name as "LASTNAME, FIRSTNAME M." for easy alphabetical
 * lookup in printed/PDF race rosters. Team entries and single-word/free-slot
 * names keep their original fullName.
 */
export function formatRunnerRosterPdfName(runner: Pick<RunnerProfile, 'fullName' | 'firstName' | 'middleInitial' | 'lastName' | 'entryCategory' | 'isFreeSlot'>): string {
  const full = (runner.fullName || '').trim();
  if (runner.isFreeSlot || runnerEntryCategory(runner) !== 'solo') {
    return full;
  }

  const last = (runner.lastName || '').trim();
  const first = (runner.firstName || '').trim();
  const middle = (runner.middleInitial || '').trim();
  if (last && first) {
    const middlePart = middle ? ` ${middle.endsWith('.') ? middle : `${middle}.`}` : '';
    return `${last}, ${first}${middlePart}`;
  }

  if (!full || full.includes(',')) {
    return full;
  }

  const tokens = full.split(/\s+/);
  if (tokens.length < 2) return full;

  // Keep suffixes (Jr., Sr., III) attached to the given-name side so "JUAN CRUZ JR."
  // sorts under "CRUZ" instead of "JR.".
  let suffix = '';
  if (tokens.length >= 3 && NAME_SUFFIXES.has(tokens[tokens.length - 1].toUpperCase())) {
    suffix = ` ${tokens.pop()!}`;
  }
  const derivedLast = tokens.pop()!;
  const derivedFirst = tokens.join(' ');
  return `${derivedLast}, ${derivedFirst}${suffix}`;
}

function compareRunnersByLastName(a: RunnerProfile, b: RunnerProfile): number {
  const aName = formatRunnerRosterPdfName(a);
  const bName = formatRunnerRosterPdfName(b);
  const cmp = aName.localeCompare(bName, undefined, { sensitivity: 'base' });
  if (cmp !== 0) return cmp;
  return a.bibNumber.localeCompare(b.bibNumber, undefined, { numeric: true, sensitivity: 'base' });
}

// Buckets runners by distance, then by age category within that distance -
// exactly the shape the roster PDF renders section by section.
export function groupRunnersForReport(runners: RunnerProfile[], ageCategories: AgeCategory[]): RunnerReportGroup[] {
  const groups = new Map<string, RunnerProfile[]>();

  for (const runner of runners) {
    const isSolo = runnerEntryCategory(runner) === 'solo';
    const category = isSolo && !runner.ageNotProvided
      ? findRunnerAgeCategory(ageCategories, runner)
      : undefined;
    const categoryLabel = isSolo ? (category?.label || 'Unclassified') : 'Team division (no age category)';
    const key = `${runnerDivisionLabel(runner)}|||${categoryLabel}`;
    const list = groups.get(key) ?? [];
    list.push(runner);
    groups.set(key, list);
  }

  return Array.from(groups.entries())
    .map(([key, groupRunners]) => {
      const [distance, categoryLabel] = key.split('|||');
      return {
        distance,
        categoryLabel,
        runners: groupRunners.sort(compareRunnersByLastName),
      };
    })
    .sort((a, b) => a.distance.localeCompare(b.distance, undefined, { numeric: true }) || a.categoryLabel.localeCompare(b.categoryLabel, undefined, { numeric: true }));
}

export interface DistanceGroup {
  distance: string;
  runners: RunnerProfile[];
}

export type RosterSortBy = 'bib' | 'alphabetical' | 'date';
export type RosterSortDirection = 'asc' | 'desc';

export interface RosterSortOptions {
  sortBy?: RosterSortBy;
  sortDirection?: RosterSortDirection;
}

const ROSTER_DATE_FORMATTER = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
});

export function parseRosterTimestampMs(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const ms = Date.parse(trimmed);
    return Number.isFinite(ms) ? ms : null;
  }
  if (value && typeof value === 'object') {
    const candidate = value as { toMillis?: unknown; seconds?: unknown; nanoseconds?: unknown };
    if (typeof candidate.toMillis === 'function') {
      const ms = Number((candidate as { toMillis: () => unknown }).toMillis());
      return Number.isFinite(ms) ? ms : null;
    }
    if (typeof candidate.seconds === 'number' && Number.isFinite(candidate.seconds)) {
      const nanos = typeof candidate.nanoseconds === 'number' && Number.isFinite(candidate.nanoseconds) ? candidate.nanoseconds : 0;
      const ms = candidate.seconds * 1000 + Math.floor(nanos / 1_000_000);
      return Number.isFinite(ms) ? ms : null;
    }
  }
  return null;
}

export function formatRosterRegistrationDate(value: unknown): string {
  const ms = parseRosterTimestampMs(value);
  if (ms === null) return 'No date';
  return ROSTER_DATE_FORMATTER.format(new Date(ms));
}

function compareBibNumbers(a: RunnerProfile, b: RunnerProfile): number {
  return a.bibNumber.localeCompare(b.bibNumber, undefined, { numeric: true, sensitivity: 'base' });
}

function compareRunnerNames(a: RunnerProfile, b: RunnerProfile): number {
  return a.fullName.trim().localeCompare(b.fullName.trim(), undefined, { sensitivity: 'base' });
}

export function compareRosterRunners(a: RunnerProfile, b: RunnerProfile, options: RosterSortOptions = {}): number {
  const sortBy = options.sortBy ?? 'bib';
  const dir = (options.sortDirection ?? 'asc') === 'desc' ? -1 : 1;
  const compareUid = a.uid.localeCompare(b.uid);

  if (sortBy === 'alphabetical') {
    const cmp = compareRunnerNames(a, b);
    return cmp !== 0 ? cmp * dir : compareBibNumbers(a, b) || compareUid;
  }

  if (sortBy === 'date') {
    const aMs = parseRosterTimestampMs(a.createdAt);
    const bMs = parseRosterTimestampMs(b.createdAt);
    if (aMs === null && bMs !== null) return 1;
    if (aMs !== null && bMs === null) return -1;
    if (aMs !== null && bMs !== null && aMs !== bMs) {
      return (aMs - bMs) * dir;
    }
    return compareRunnerNames(a, b) || compareBibNumbers(a, b) || compareUid;
  }

  const cmp = compareBibNumbers(a, b);
  return cmp !== 0 ? cmp * dir : compareRunnerNames(a, b) || compareUid;
}

export function sortRosterRunners(runners: RunnerProfile[], options: RosterSortOptions = {}): RunnerProfile[] {
  return [...runners].sort((a, b) => compareRosterRunners(a, b, options));
}

const shirtSizeColumns = ['XS', 'S', 'M', 'L', 'XL', '2XL', '3XL'] as const;

function shirtInventoryRow(distance: string, runners: RunnerProfile[]): (string | number)[] {
  const counts = new Map<string, number>();
  runners.forEach((runner) => {
    const size = runner.shirtSize || 'No size';
    counts.set(size, (counts.get(size) || 0) + 1);
  });
  return [distance, runners.length, ...shirtSizeColumns.map((size) => counts.get(size) || 0), counts.get('No size') || 0];
}

// Simple distance-only bucketing for the on-screen roster (the PDF report
// further splits each of these by age category - see groupRunnersForReport).
export function groupRunnersByDistance(runners: RunnerProfile[], options: RosterSortOptions = {}): DistanceGroup[] {
  const groups = new Map<string, RunnerProfile[]>();
  for (const runner of runners) {
    const division = runnerDivisionLabel(runner);
    const list = groups.get(division) ?? [];
    list.push(runner);
    groups.set(division, list);
  }
  return Array.from(groups.entries())
    .map(([distance, groupRunners]) => ({
      distance,
      runners: sortRosterRunners(groupRunners, options),
    }))
    .sort((a, b) => a.distance.localeCompare(b.distance, undefined, { numeric: true, sensitivity: 'base' }));
}

// Renders the kit inventory first (runner totals by distance and shirt size),
// followed by the full roster grouped by distance and age category.
export async function generateRunnerRosterPdf(race: Race, runners: RunnerProfile[]): Promise<boolean> {
  if (runners.length === 0) return false;

  const [{ jsPDF }, { default: autoTable }] = await Promise.all([
    import('jspdf'),
    import('jspdf-autotable'),
  ]);
  const groups = groupRunnersForReport(runners, race.ageCategories || []);
  const pdf = new jsPDF();

  pdf.setFillColor(20, 20, 20);
  pdf.rect(0, 0, 210, 26, 'F');
  pdf.setTextColor(255, 255, 255);
  pdf.setFontSize(15);
  pdf.setFont('helvetica', 'bold');
  pdf.text(race.name.toUpperCase(), 14, 12);
  pdf.setFontSize(8.5);
  pdf.setTextColor(245, 158, 11);
  pdf.text(`RUNNER ROSTER & KIT INVENTORY  |  ${runners.length} TOTAL RUNNERS  |  GENERATED ${formatDateTime(new Date())}`, 14, 19);

  const distanceGroups = groupRunnersByDistance(runners);
  pdf.setFontSize(11);
  pdf.setTextColor(220, 38, 38);
  pdf.setFont('helvetica', 'bold');
  pdf.text('KIT INVENTORY BY DISTANCE & SHIRT SIZE', 14, 34);
  autoTable(pdf, {
    startY: 38,
    head: [['Distance', 'Runners', ...shirtSizeColumns, 'No size']],
    body: [
      ...distanceGroups.map((group) => shirtInventoryRow(group.distance, group.runners)),
      shirtInventoryRow('TOTAL', runners),
    ],
    styles: { fontSize: 7, cellPadding: 2, textColor: [40, 40, 40], halign: 'center' },
    headStyles: { fillColor: [30, 30, 35], textColor: [255, 255, 255], fontStyle: 'bold' },
    columnStyles: { 0: { halign: 'left', fontStyle: 'bold' } },
    alternateRowStyles: { fillColor: [248, 248, 250] },
    margin: { left: 14, right: 14 },
  });

  let cursorY = nextAutoTableY(pdf, 38, 12);
  let currentDistance = '';

  groups.forEach((group) => {
    if (cursorY > 265) {
      pdf.addPage();
      cursorY = 20;
    }
    if (group.distance !== currentDistance) {
      currentDistance = group.distance;
      pdf.setFontSize(12);
      pdf.setTextColor(220, 38, 38);
      pdf.setFont('helvetica', 'bold');
      pdf.text(`DISTANCE: ${group.distance.toUpperCase()}`, 14, cursorY);
      cursorY += 6;
    }
    pdf.setFontSize(9.5);
    pdf.setTextColor(80, 80, 80);
    pdf.setFont('helvetica', 'bolditalic');
    pdf.text(group.categoryLabel.toUpperCase(), 14, cursorY);
    cursorY += 2;

    autoTable(pdf, {
      startY: cursorY,
      head: [['#', 'Bib', 'Runner Name (Last, First)', 'Gender', 'Age', 'Shirt']],
      body: group.runners.map((r, idx) => [
        idx + 1,
        r.bibNumber,
        formatRunnerRosterPdfName(r),
        r.ageNotProvided ? '--' : r.gender.toUpperCase(),
        r.ageNotProvided ? '--' : r.age,
        r.shirtSize || 'Not selected',
      ]),
      styles: { fontSize: 8, cellPadding: 2.5, textColor: [40, 40, 40] },
      headStyles: { fillColor: [30, 30, 35], textColor: [255, 255, 255], fontStyle: 'bold' },
      alternateRowStyles: { fillColor: [248, 248, 250] },
      margin: { left: 14, right: 14 },
    });
    cursorY = nextAutoTableY(pdf, cursorY, 8);
  });

  const sanitizedName = race.name.trim().replace(/[^a-zA-Z0-9_-]/g, '_') || 'Race';
  pdf.save(`${sanitizedName}_Runner_Roster.pdf`);
  return true;
}
