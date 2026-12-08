export type AdminTab =
  | 'events'
  | 'timing'
  | 'hub'
  | 'engraving'
  | 'race'
  | 'routes'
  | 'bibstudio'
  | 'frames'
  | 'highlights'
  | 'badges'
  | 'clubs'
  | 'moderation'
  | 'organizers'
  | 'runners'
  | 'access';

export type AdminNavGroupId = 'race-day' | 'race-build' | 'community' | 'people-access';

export interface AdminNavItemMeta {
  key: AdminTab;
  label: string;
  shortLabel: string;
  groupId: AdminNavGroupId;
  groupLabel: string;
}

export interface AdminNavGroupDefinition {
  id: AdminNavGroupId;
  label: string;
  defaultCollapsed: boolean;
  tabs: readonly AdminTab[];
}

export interface PermittedAdminNavGroup {
  id: AdminNavGroupId;
  label: string;
  defaultCollapsed: boolean;
  items: AdminNavItemMeta[];
}

export const ADMIN_NAV_GROUPS: readonly AdminNavGroupDefinition[] = [
  {
    id: 'race-day',
    label: 'Race Day',
    defaultCollapsed: false,
    tabs: ['events', 'timing', 'hub', 'engraving'],
  },
  {
    id: 'race-build',
    label: 'Race Build',
    defaultCollapsed: false,
    tabs: ['race', 'routes', 'bibstudio', 'frames'],
  },
  {
    id: 'community',
    label: 'Community',
    defaultCollapsed: true,
    tabs: ['highlights', 'badges', 'clubs', 'moderation'],
  },
  {
    id: 'people-access',
    label: 'People & Access',
    defaultCollapsed: true,
    tabs: ['organizers', 'runners', 'access'],
  },
] as const;

export const ADMIN_TAB_ORDER: readonly AdminTab[] = [
  'events',
  'timing',
  'hub',
  'engraving',
  'race',
  'routes',
  'bibstudio',
  'frames',
  'highlights',
  'badges',
  'clubs',
  'moderation',
  'organizers',
  'runners',
  'access',
] as const;

export const ADMIN_NAV_ITEM_META: Record<AdminTab, AdminNavItemMeta> = {
  events: {
    key: 'events',
    label: 'My Events',
    shortLabel: 'Events',
    groupId: 'race-day',
    groupLabel: 'Race Day',
  },
  timing: {
    key: 'timing',
    label: 'Timing',
    shortLabel: 'Timing',
    groupId: 'race-day',
    groupLabel: 'Race Day',
  },
  hub: {
    key: 'hub',
    label: 'Live Hub',
    shortLabel: 'Live Hub',
    groupId: 'race-day',
    groupLabel: 'Race Day',
  },
  engraving: {
    key: 'engraving',
    label: 'Engraving',
    shortLabel: 'Engrave',
    groupId: 'race-day',
    groupLabel: 'Race Day',
  },
  race: {
    key: 'race',
    label: 'Race Setup',
    shortLabel: 'Setup',
    groupId: 'race-build',
    groupLabel: 'Race Build',
  },
  routes: {
    key: 'routes',
    label: 'Route Studio',
    shortLabel: 'Routes',
    groupId: 'race-build',
    groupLabel: 'Race Build',
  },
  bibstudio: {
    key: 'bibstudio',
    label: 'Bib Studio',
    shortLabel: 'Bibs',
    groupId: 'race-build',
    groupLabel: 'Race Build',
  },
  frames: {
    key: 'frames',
    label: 'Frame Studio',
    shortLabel: 'Frames',
    groupId: 'race-build',
    groupLabel: 'Race Build',
  },
  highlights: {
    key: 'highlights',
    label: 'Highlights',
    shortLabel: 'Highlights',
    groupId: 'community',
    groupLabel: 'Community',
  },
  badges: {
    key: 'badges',
    label: 'Badge Studio',
    shortLabel: 'Badges',
    groupId: 'community',
    groupLabel: 'Community',
  },
  clubs: {
    key: 'clubs',
    label: 'Club Studio',
    shortLabel: 'Clubs',
    groupId: 'community',
    groupLabel: 'Community',
  },
  moderation: {
    key: 'moderation',
    label: 'Moderation',
    shortLabel: 'Safety',
    groupId: 'community',
    groupLabel: 'Community',
  },
  organizers: {
    key: 'organizers',
    label: 'Organizers',
    shortLabel: 'Orgs',
    groupId: 'people-access',
    groupLabel: 'People & Access',
  },
  runners: {
    key: 'runners',
    label: 'Runners',
    shortLabel: 'Runners',
    groupId: 'people-access',
    groupLabel: 'People & Access',
  },
  access: {
    key: 'access',
    label: 'Access',
    shortLabel: 'Access',
    groupId: 'people-access',
    groupLabel: 'People & Access',
  },
};

export const ADMIN_MOBILE_PREFERRED_TABS: readonly AdminTab[] = ['events', 'timing', 'hub', 'race'] as const;

export function buildPermittedAdminNavGroups(
  allowed: Record<AdminTab, boolean>,
): PermittedAdminNavGroup[] {
  const groups: PermittedAdminNavGroup[] = [];
  for (const def of ADMIN_NAV_GROUPS) {
    const items = def.tabs.filter((tab) => allowed[tab]).map((tab) => ADMIN_NAV_ITEM_META[tab]);
    if (items.length > 0) {
      groups.push({
        id: def.id,
        label: def.label,
        defaultCollapsed: def.defaultCollapsed,
        items,
      });
    }
  }
  return groups;
}

export function resolveAdminNavGroupForTab(tab: AdminTab): AdminNavGroupId {
  return ADMIN_NAV_ITEM_META[tab].groupId;
}

export function partitionAdminMobileNav(
  permittedTabs: readonly AdminTab[],
  maxPrimary = 4,
): { primary: AdminTab[]; overflow: AdminTab[] } {
  const uniquePermitted: AdminTab[] = [];
  const seen = new Set<AdminTab>();
  for (const tab of permittedTabs) {
    if (!seen.has(tab)) {
      seen.add(tab);
      uniquePermitted.push(tab);
    }
  }

  if (uniquePermitted.length <= maxPrimary + 1) {
    return { primary: uniquePermitted, overflow: [] };
  }

  const primary: AdminTab[] = [];
  const selectedSet = new Set<AdminTab>();

  for (const preferred of ADMIN_MOBILE_PREFERRED_TABS) {
    if (primary.length >= maxPrimary) break;
    if (seen.has(preferred) && !selectedSet.has(preferred)) {
      primary.push(preferred);
      selectedSet.add(preferred);
    }
  }

  for (const tab of uniquePermitted) {
    if (primary.length >= maxPrimary) break;
    if (!selectedSet.has(tab)) {
      primary.push(tab);
      selectedSet.add(tab);
    }
  }

  const overflow = uniquePermitted.filter((tab) => !selectedSet.has(tab));
  return { primary, overflow };
}

export function resolveInitialCollapsedGroups(
  storedRaw: string | null,
  groups: ReadonlyArray<{ id: string; defaultCollapsed: boolean; items: ReadonlyArray<{ key: string }> }>,
  activeTab: string,
): Record<string, boolean> {
  let parsed: Record<string, unknown> = {};
  if (storedRaw) {
    try {
      const candidate = JSON.parse(storedRaw) as unknown;
      if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
        parsed = candidate as Record<string, unknown>;
      }
    } catch {
      parsed = {};
    }
  }

  const result: Record<string, boolean> = {};
  for (const group of groups) {
    const containsActive = group.items.some((item) => item.key === activeTab);
    if (containsActive) {
      result[group.id] = false;
    } else if (typeof parsed[group.id] === 'boolean') {
      result[group.id] = parsed[group.id] as boolean;
    } else {
      result[group.id] = group.defaultCollapsed;
    }
  }
  return result;
}

export const ADMIN_ACTIVE_TAB_STORAGE_KEY = 'racepulse_admin_active_tab_v1';

const ADMIN_TAB_SET: ReadonlySet<string> = new Set(ADMIN_TAB_ORDER);

/** Reads the last active AdminDashboard tab from storage, defaulting to 'events'. */
export function readStoredAdminTab(storage?: Pick<Storage, 'getItem'> | null): AdminTab {
  if (!storage) return 'events';
  try {
    const raw = storage.getItem(ADMIN_ACTIVE_TAB_STORAGE_KEY);
    return raw && ADMIN_TAB_SET.has(raw) ? (raw as AdminTab) : 'events';
  } catch {
    return 'events';
  }
}

/** Saves the active AdminDashboard tab to storage without throwing in restricted contexts. */
export function writeStoredAdminTab(tab: AdminTab, storage?: Pick<Storage, 'setItem'> | null): void {
  if (!storage) return;
  try {
    storage.setItem(ADMIN_ACTIVE_TAB_STORAGE_KEY, tab);
  } catch {
    // Ignore storage quota or restricted storage errors.
  }
}
