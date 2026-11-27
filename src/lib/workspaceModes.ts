import type { NavDirection } from '../components/ui/MotionPrimitives';
import {
  PERSONAL_CAPABILITY_KEYS,
  type ExploreRacesFilter,
  type ExploreSection,
  type YouSection,
} from './runnerShell';
import type { TelemetryWorkspace } from './telemetry/types';

export type WorkspaceMode = 'operations' | 'personal' | 'socials';

export const WORKSPACE_MODE_ORDER: readonly WorkspaceMode[] = ['operations', 'personal', 'socials'];

export type PersonalNavigationIntent =
  | { tab: 'home' }
  | { tab: 'record' }
  | { tab: 'inbox'; peerUid?: string }
  | { tab: 'explore'; raceId?: string; section?: ExploreSection; filter?: ExploreRacesFilter }
  | { tab: 'you'; section?: YouSection };

export function hasNonSocialPersonalCapability(can: (action: string) => boolean): boolean {
  return PERSONAL_CAPABILITY_KEYS.some((key) => key !== 'personal.social' && can(key));
}

export function resolveAvailableWorkspaceModes(options: {
  operations: boolean;
  can: (action: string) => boolean;
}): WorkspaceMode[] {
  const available: WorkspaceMode[] = [];
  if (options.operations) {
    available.push('operations');
  }
  if (hasNonSocialPersonalCapability(options.can)) {
    available.push('personal');
  }
  if (options.can('personal.social')) {
    available.push('socials');
  }
  return available;
}

export function resolveDefaultWorkspaceMode(options: {
  available: readonly WorkspaceMode[];
  hasPaymentReturn?: boolean;
  hasRaceDeepLink?: boolean;
}): WorkspaceMode | null {
  if (options.available.length === 0) {
    return null;
  }
  if ((options.hasPaymentReturn || options.hasRaceDeepLink) && options.available.includes('personal')) {
    return 'personal';
  }
  return options.available[0];
}

export function resolveEffectiveWorkspaceMode(
  requested: WorkspaceMode,
  available: readonly WorkspaceMode[],
  defaultMode?: WorkspaceMode | null,
): WorkspaceMode | null {
  if (available.length === 0) {
    return null;
  }
  if (available.includes(requested)) {
    return requested;
  }
  if (defaultMode && available.includes(defaultMode)) {
    return defaultMode;
  }
  return available[0];
}

export function resolveWorkspacePresenceMode(mode: WorkspaceMode): TelemetryWorkspace {
  return mode === 'operations' ? 'operations' : 'personal';
}

export function resolveWorkspaceDirection(from: WorkspaceMode, to: WorkspaceMode): NavDirection {
  return WORKSPACE_MODE_ORDER.indexOf(to) >= WORKSPACE_MODE_ORDER.indexOf(from) ? 'forward' : 'back';
}
