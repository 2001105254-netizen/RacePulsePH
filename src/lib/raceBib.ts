import { Race, RaceBibCustomField, RaceBibLayout, RaceBibTemplate, RaceEntryCategory, RunnerProfile } from '../types';

const defaultLayout: RaceBibLayout = {
  bibNumberX: 50,
  bibNumberY: 48,
  runnerNameX: 50,
  runnerNameY: 70,
};

export interface ResolvedRaceBibTemplate {
  image: string;
  layout: RaceBibLayout;
}

// Entry-category artwork is the most specific option, followed by distance,
// then the original default template. Existing races remain compatible.
export function resolveRaceBibTemplate(race: Race, distance: string, entryCategory: RaceEntryCategory = 'solo'): ResolvedRaceBibTemplate | null {
  const entryCategoryTemplate: RaceBibTemplate | undefined = race.raceBibTemplatesByEntryCategory?.[entryCategory];
  const distanceTemplate: RaceBibTemplate | undefined = race.raceBibTemplatesByDistance?.[distance];
  const selectedTemplate = entryCategoryTemplate || distanceTemplate;
  const image = selectedTemplate?.image || race.raceBibTemplateImage;
  if (!image) return null;

  return {
    image,
    layout: selectedTemplate?.layout || race.raceBibLayout || defaultLayout,
  };
}

export function hasRaceBibTemplate(race: Race): boolean {
  return Boolean(
    race.raceBibTemplateImage
    || Object.values(race.raceBibTemplatesByDistance || {}).some((template) => template?.image)
    || Object.values(race.raceBibTemplatesByEntryCategory || {}).some((template) => template?.image),
  );
}

// Team entries share one bib/chip, but every team member needs to stay
// readable on that bib. Prefer the structured member list over the combined
// display name retained by older roster imports.
export function raceBibNameLines(runner: Pick<RunnerProfile, 'fullName' | 'teamMembers'>): string[] {
  const members = (runner.teamMembers || [])
    .map((member) => member.trim())
    .filter((member, index, list) => Boolean(member) && list.indexOf(member) === index);
  return members.length > 1 ? members : [runner.fullName.trim()];
}

export function raceBibCustomFieldHasColumn(field: RaceBibCustomField, values: Record<string, string>): boolean {
  const sourceColumn = field.sourceColumn.trim().toLowerCase().replace(/[^a-z0-9]/g, '');
  return Boolean(sourceColumn) && Object.keys(values).some(
    (column) => column.trim().toLowerCase().replace(/[^a-z0-9]/g, '') === sourceColumn,
  );
}

export function raceBibCustomFieldUsesRosterColumn(field: RaceBibCustomField, hasMatchingColumn = Boolean(field.sourceColumn.trim())): boolean {
  if (field.valueSource === 'bib-number') return false;
  if (field.valueSource === 'roster-column') return true;
  return hasMatchingColumn;
}

export function raceBibCustomFieldValue(field: RaceBibCustomField, values: Record<string, string>, bibNumber = ''): string {
  if (field.valueSource === 'bib-number' || (field.valueSource === undefined && !raceBibCustomFieldHasColumn(field, values))) {
    return bibNumber.trim();
  }
  const sourceColumn = field.sourceColumn.trim().toLowerCase().replace(/[^a-z0-9]/g, '');
  const entry = Object.entries(values).find(
    ([column]) => column.trim().toLowerCase().replace(/[^a-z0-9]/g, '') === sourceColumn,
  );
  return String(entry?.[1] ?? '').trim();
}

export function raceBibCustomFieldText(value: string): string {
  return value.trim();
}

export function raceBibCustomFieldPreviewText(value: string): string {
  return value.trim() || '[number]';
}
