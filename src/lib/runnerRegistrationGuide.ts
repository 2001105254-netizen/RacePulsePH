import { validatePersonNameParts } from './personName';
import { entryCategoryLabels, entryMemberCount } from './raceEntry';
import { safeRegistrationRedirectUrl } from './raceRegistration';
import type { ExploreRacesFilter, ExploreSection, RunnerTab, YouSection } from './runnerShell';
import type { Race, RaceEntryCategory } from '../types';

const MS_PER_DAY = 86_400_000;

function parseUtcCalendarMs(raw: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const utcMs = Date.UTC(year, month - 1, day);
  const check = new Date(utcMs);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return null;
  }
  return utcMs;
}

export interface RegistrationCountdown {
  label: string;
  daysUntil: number;
  urgent: boolean;
}

export function computeRegistrationCountdown(
  raceDate: string,
  todayIso: string,
): RegistrationCountdown | null {
  const raceMs = parseUtcCalendarMs(raceDate);
  const todayMs = parseUtcCalendarMs(todayIso);
  if (raceMs === null || todayMs === null) return null;

  const daysUntil = Math.round((raceMs - todayMs) / MS_PER_DAY);
  if (daysUntil < 0) return null;

  if (daysUntil === 0) {
    return { label: 'Race Day', daysUntil: 0, urgent: true };
  }
  if (daysUntil === 1) {
    return { label: 'Tomorrow', daysUntil: 1, urgent: true };
  }
  return {
    label: `In ${daysUntil} days`,
    daysUntil,
    urgent: daysUntil <= 7,
  };
}

export interface RacePaymentModeSummary {
  mode: 'online' | 'manual' | 'free' | 'external';
  badgeLabel: string;
  nextStepHint: string;
}

export function summarizeRacePaymentMode(
  race: Pick<Race, 'onlinePaymentEnabled' | 'manualPaymentEnabled' | 'registrationRedirectEnabled' | 'registrationRedirectUrl'>,
  selectedFee: number,
): RacePaymentModeSummary {
  if (race.registrationRedirectEnabled === true && safeRegistrationRedirectUrl(race.registrationRedirectUrl)) {
    return {
      mode: 'external',
      badgeLabel: 'External Link',
      nextStepHint: 'Registration for this race opens on the organizer external link.',
    };
  }
  const fee = Number.isFinite(selectedFee) && selectedFee > 0 ? selectedFee : 0;
  if (fee > 0 && race.onlinePaymentEnabled) {
    return {
      mode: 'online',
      badgeLabel: 'Online Checkout',
      nextStepHint: 'You will complete payment on PayMongo (GCash, Maya, QRPh, or card) and receive instant bib confirmation.',
    };
  }
  if (fee > 0 && race.manualPaymentEnabled) {
    return {
      mode: 'manual',
      badgeLabel: 'Manual Transfer',
      nextStepHint: 'Transfer via the organizer QR or bank details, enter your reference number, and reserve your bib while they verify.',
    };
  }
  if (fee > 0) {
    return {
      mode: 'free',
      badgeLabel: 'On-Site / Direct',
      nextStepHint: 'No online checkout is required here. Submit to receive your official bib number and settle the entry fee directly with the organizer.',
    };
  }
  return {
    mode: 'free',
    badgeLabel: 'Free Entry',
    nextStepHint: 'No entry fee is required. Your official bib number and QR race pass are created right after you submit.',
  };
}

export interface RegistrationGuideInput {
  firstName: string;
  middleInitial: string;
  lastName: string;
  distance: string;
  customDistance: string;
  entryCategory: RaceEntryCategory;
  teamName: string;
  teamMembers: readonly string[];
  age: string;
  parentGuardianName: string;
  parentGuardianRelationship: string;
  parentalConsentConfirmed: boolean;
  emergencyContactName: string;
  emergencyContactPhone: string;
  requiresManualPaymentRef: boolean;
  paymentReference: string;
  acceptedRegistrationTerms: boolean;
}

export interface RegistrationReadinessItem {
  id: 'athlete' | 'distance' | 'team' | 'age' | 'emergency' | 'paymentRef' | 'terms';
  label: string;
  done: boolean;
  targetFieldId: string;
}

export interface RegistrationReadinessSummary {
  completedCount: number;
  totalCount: number;
  percent: number;
  items: RegistrationReadinessItem[];
}

export type RegistrationValidatedField =
  | 'firstName'
  | 'middleInitial'
  | 'lastName'
  | 'customDistance'
  | 'teamName'
  | 'age'
  | 'parentGuardianName'
  | 'parentGuardianRelationship'
  | 'parentalConsentConfirmed'
  | 'emergencyContactName'
  | 'emergencyContactPhone'
  | 'paymentReference'
  | 'acceptedRegistrationTerms';

export function validateRegistrationField(
  field: RegistrationValidatedField,
  input: RegistrationGuideInput,
): string | null {
  const parsedAge = parseInt(input.age, 10);
  const ageValid = Boolean(input.age.trim()) && !Number.isNaN(parsedAge) && parsedAge >= 1 && parsedAge <= 120;
  const isMinor = ageValid && parsedAge < 13;

  switch (field) {
    case 'firstName': {
      const raw = input.firstName.trim();
      if (!raw) return 'Enter your first name.';
      if (raw.length > 50) return 'First name must be 50 characters or fewer.';
      return null;
    }
    case 'middleInitial': {
      const check = validatePersonNameParts(
        { firstName: 'A', middleInitial: input.middleInitial, lastName: 'B' },
        { uppercase: true },
      );
      if (!check.ok && check.field === 'middleInitial') return check.error;
      return null;
    }
    case 'lastName': {
      const check = validatePersonNameParts(
        { firstName: input.firstName.trim() || 'A', middleInitial: input.middleInitial, lastName: input.lastName },
        { uppercase: true },
      );
      if (!check.ok && check.field === 'lastName') return check.error;
      return null;
    }
    case 'customDistance': {
      if (input.distance === 'Custom' && !input.customDistance.trim()) {
        return 'Enter your custom distance label (for example, 15K Trail Run).';
      }
      return null;
    }
    case 'teamName': {
      if (input.entryCategory !== 'solo' && !input.teamName.trim()) {
        return 'Enter your team name.';
      }
      return null;
    }
    case 'age': {
      if (!ageValid) return 'Enter a valid age between 1 and 120.';
      return null;
    }
    case 'parentGuardianName': {
      if (isMinor && !input.parentGuardianName.trim()) {
        return 'Enter the parent or legal guardian full name for participants under 13.';
      }
      return null;
    }
    case 'parentGuardianRelationship': {
      if (isMinor && !input.parentGuardianRelationship.trim()) {
        return 'Specify the guardian relationship (for example, Mother or Father).';
      }
      return null;
    }
    case 'parentalConsentConfirmed': {
      if (isMinor && !input.parentalConsentConfirmed) {
        return 'Confirm parental or legal guardian consent for participants under 13.';
      }
      return null;
    }
    case 'emergencyContactName': {
      if (!input.emergencyContactName.trim()) {
        return 'Enter an emergency contact person.';
      }
      return null;
    }
    case 'emergencyContactPhone': {
      if (input.emergencyContactPhone.trim().length < 4) {
        return 'Enter a valid emergency contact number.';
      }
      return null;
    }
    case 'paymentReference': {
      if (input.requiresManualPaymentRef && input.paymentReference.trim().length < 4) {
        return 'Enter the payment reference number from your GCash or bank transfer.';
      }
      return null;
    }
    case 'acceptedRegistrationTerms': {
      if (!input.acceptedRegistrationTerms) {
        return 'Accept the Terms of Service, Privacy Policy, Refund Policy, and Cookie Policy.';
      }
      return null;
    }
  }
}

export function evaluateRegistrationReadiness(
  input: RegistrationGuideInput,
): RegistrationReadinessSummary {
  const nameResult = validatePersonNameParts(
    { firstName: input.firstName, middleInitial: input.middleInitial, lastName: input.lastName },
    { uppercase: true },
  );
  const athleteTargetId = nameResult.ok
    ? 'reg-first-name'
    : nameResult.field === 'firstName'
      ? 'reg-first-name'
      : nameResult.field === 'middleInitial'
        ? 'reg-middle-initial'
        : 'reg-last-name';

  const distanceDone = input.distance !== 'Custom' || Boolean(input.customDistance.trim());
  const distanceTargetId = input.distance === 'Custom' ? 'reg-custom-distance' : 'reg-distance';

  const parsedAge = parseInt(input.age, 10);
  const ageValid = Boolean(input.age.trim()) && !Number.isNaN(parsedAge) && parsedAge >= 1 && parsedAge <= 120;
  const isMinor = ageValid && parsedAge < 13;
  const guardianDone =
    !isMinor ||
    (Boolean(input.parentGuardianName.trim()) &&
      Boolean(input.parentGuardianRelationship.trim()) &&
      input.parentalConsentConfirmed);
  const ageDone = ageValid && guardianDone;
  const ageTargetId = !ageValid
    ? 'reg-age'
    : !input.parentGuardianName.trim()
      ? 'reg-guardian-name'
      : !input.parentGuardianRelationship.trim()
        ? 'reg-guardian-rel'
        : 'reg-parental-consent';

  const emergencyNameDone = Boolean(input.emergencyContactName.trim());
  const emergencyPhoneDone = input.emergencyContactPhone.trim().length >= 4;
  const emergencyDone = emergencyNameDone && emergencyPhoneDone;
  const emergencyTargetId = !emergencyNameDone ? 'reg-emergency-name' : 'reg-emergency-phone';

  const items: RegistrationReadinessItem[] = [
    {
      id: 'athlete',
      label: 'Athlete full name',
      done: nameResult.ok,
      targetFieldId: athleteTargetId,
    },
    {
      id: 'distance',
      label: 'Distance selected',
      done: distanceDone,
      targetFieldId: distanceTargetId,
    },
  ];

  if (input.entryCategory !== 'solo') {
    const memberCount = entryMemberCount[input.entryCategory];
    const teamNameDone = Boolean(input.teamName.trim());
    let firstMissingMemberIdx = -1;
    for (let i = 1; i < memberCount; i += 1) {
      if (!(input.teamMembers[i] || '').trim()) {
        firstMissingMemberIdx = i;
        break;
      }
    }
    const membersDone = firstMissingMemberIdx === -1;
    items.push({
      id: 'team',
      label: `${entryCategoryLabels[input.entryCategory]} team details`,
      done: teamNameDone && membersDone,
      targetFieldId: !teamNameDone
        ? 'reg-team-name'
        : firstMissingMemberIdx >= 1
          ? `reg-team-member-${firstMissingMemberIdx + 1}`
          : 'reg-team-name',
    });
  }

  items.push(
    {
      id: 'age',
      label: isMinor ? 'Age & guardian consent' : 'Age category',
      done: ageDone,
      targetFieldId: ageTargetId,
    },
    {
      id: 'emergency',
      label: 'Emergency contact',
      done: emergencyDone,
      targetFieldId: emergencyTargetId,
    },
  );

  if (input.requiresManualPaymentRef) {
    items.push({
      id: 'paymentRef',
      label: 'Payment reference #',
      done: input.paymentReference.trim().length >= 4,
      targetFieldId: 'reg-payment-ref',
    });
  }

  items.push({
    id: 'terms',
    label: 'Event policies accepted',
    done: input.acceptedRegistrationTerms,
    targetFieldId: 'reg-terms-consent',
  });

  const completedCount = items.filter((item) => item.done).length;
  const totalCount = items.length;
  const percent = totalCount > 0 ? Math.round((completedCount / totalCount) * 100) : 100;
  return { completedCount, totalCount, percent, items };
}

export type RunnerDesktopNavKey =
  | 'events'
  | 'all-races'
  | 'my-races'
  | 'friends'
  | 'engraving'
  | 'home'
  | 'routes-clubs'
  | 'record'
  | 'inbox'
  | 'profile-badges';

export function resolveRunnerDesktopNavActiveKey(state: {
  tab: RunnerTab;
  exploreSection: ExploreSection;
  exploreRacesFilter: ExploreRacesFilter;
  youSection: YouSection;
}): RunnerDesktopNavKey {
  if (state.tab === 'home') return 'home';
  if (state.tab === 'record') return 'record';
  if (state.tab === 'inbox') return 'inbox';
  if (state.tab === 'explore') {
    if (state.exploreSection === 'races') {
      return state.exploreRacesFilter === 'open' || state.exploreRacesFilter === 'joined'
        ? 'events'
        : 'all-races';
    }
    return 'routes-clubs';
  }
  switch (state.youSection) {
    case 'passes':
      return 'my-races';
    case 'friends':
      return 'friends';
    case 'engraving':
      return 'engraving';
    default:
      return 'profile-badges';
  }
}
