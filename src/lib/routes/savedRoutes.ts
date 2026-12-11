import { validatePublicationReadiness, type RouteWorkspaceStore } from './routeStore';
import type { RaceRouteCatalogEntry } from './types';

export interface SavedStudioRouteOption {
  key: string;
  source: 'preset' | 'publication';
  presetId?: string;
  versionId?: string;
  publicationId?: string;
  title: string;
  region: string;
  distanceM: number;
  elevationGainM: number;
  markerCount: number;
  checkpointCount: number;
  hasStartAndFinish: boolean;
  readyToAttach: boolean;
  readinessIssue?: string;
  updatedAt: string;
  originRaceId?: string;
  originRaceName?: string;
  originDistanceId?: string;
  originDistanceLabel?: string;
  versionNumber?: number;
}

export function collectSavedStudioRoutes(
  store: RouteWorkspaceStore,
  catalogEntries: readonly RaceRouteCatalogEntry[] = [],
): SavedStudioRouteOption[] {
  const results: SavedStudioRouteOption[] = [];
  const coveredPresetIds = new Set<string>();
  const coveredPublicationIds = new Set<string>();

  for (const binding of Object.values(store.bindings)) {
    if (binding.presetId && store.presets[binding.presetId] && !store.presets[binding.presetId].archived && binding.currentPublicationId) {
      coveredPublicationIds.add(binding.currentPublicationId);
    }
  }

  for (const pub of Object.values(store.publications)) {
    if (pub.status === 'published' && pub.presetId && store.presets[pub.presetId] && !store.presets[pub.presetId].archived) {
      coveredPublicationIds.add(pub.id);
    }
  }

  for (const preset of Object.values(store.presets)) {
    if (preset.archived) continue;
    const draft = store.drafts[`${preset.id}::${preset.latestDraftId}`];
    const latestVersion = preset.latestVersionId ? store.versions[preset.latestVersionId] : undefined;

    const draftHasGeometry = Boolean(draft && !draft.canonicalGeometry.isCanvasCleared && draft.distanceM > 0);
    const versionHasGeometry = Boolean(latestVersion && !latestVersion.canonicalGeometry.isCanvasCleared && latestVersion.distanceM > 0);
    if (!draftHasGeometry && !versionHasGeometry) continue;

    const useDraft = draftHasGeometry;
    const title = (useDraft ? draft!.title : latestVersion!.title).trim() || preset.title;
    const region = (useDraft ? draft!.region : latestVersion!.region).trim() || preset.region || 'Philippines';
    const geometry = useDraft ? draft!.canonicalGeometry : latestVersion!.canonicalGeometry;
    const markers = useDraft ? draft!.markers : latestVersion!.markers;
    const distanceM = useDraft ? draft!.distanceM : latestVersion!.distanceM;
    const elevationGainM = useDraft ? draft!.elevationGainM : latestVersion!.elevationGainM;
    const updatedAt = (useDraft ? draft!.updatedAt : latestVersion!.createdAt) || preset.updatedAt;

    const hasStart = markers.some((marker) => marker.kind === 'start');
    const hasFinish = markers.some((marker) => marker.kind === 'finish');
    const readiness = validatePublicationReadiness({ title, geometry, markers });
    const firstError = readiness.issues.find((issue) => issue.severity === 'error');

    coveredPresetIds.add(preset.id);
    results.push({
      key: `preset:${preset.id}`,
      source: 'preset',
      presetId: preset.id,
      versionId: latestVersion?.id,
      title,
      region,
      distanceM,
      elevationGainM,
      markerCount: markers.length,
      checkpointCount: markers.filter((marker) => marker.kind === 'start' || marker.kind === 'finish' || marker.kind === 'timing').length,
      hasStartAndFinish: hasStart && hasFinish,
      readyToAttach: readiness.ready,
      ...(firstError ? { readinessIssue: firstError.message } : {}),
      updatedAt,
      ...(preset.raceId ? { originRaceId: preset.raceId } : {}),
      ...(preset.distanceId ? { originDistanceId: preset.distanceId } : {}),
      ...(preset.latestVersionNumber > 0 ? { versionNumber: preset.latestVersionNumber } : {}),
    });
  }

  const seenCatalogPubIds = new Set<string>(coveredPublicationIds);
  const combinedCatalog = [...Object.values(store.catalog), ...catalogEntries];
  for (const entry of combinedCatalog) {
    if (entry.status !== 'published' || !entry.currentPublicationId) continue;
    if (seenCatalogPubIds.has(entry.currentPublicationId)) continue;

    const localPub = store.publications[entry.currentPublicationId];
    if (localPub?.presetId && coveredPresetIds.has(localPub.presetId)) continue;

    seenCatalogPubIds.add(entry.currentPublicationId);
    results.push({
      key: `publication:${entry.currentPublicationId}`,
      source: 'publication',
      publicationId: entry.currentPublicationId,
      ...(localPub?.presetId ? { presetId: localPub.presetId } : {}),
      ...(localPub?.versionId ? { versionId: localPub.versionId } : {}),
      title: `${entry.raceName} (${entry.distanceLabel})`,
      region: entry.region || 'Philippines',
      distanceM: entry.measuredDistanceM,
      elevationGainM: entry.elevationGainM,
      markerCount: entry.checkpointCount,
      checkpointCount: entry.checkpointCount,
      hasStartAndFinish: true,
      readyToAttach: true,
      updatedAt: entry.publishedAt,
      originRaceId: entry.raceId,
      originRaceName: entry.raceName,
      originDistanceId: entry.distanceId,
      originDistanceLabel: entry.distanceLabel,
      versionNumber: entry.versionNumber,
    });
  }

  return results.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function sortSavedRoutesForDistance(
  options: readonly SavedStudioRouteOption[],
  targetDistanceKm?: number,
  currentRaceId?: string,
): SavedStudioRouteOption[] {
  const targetMeters = typeof targetDistanceKm === 'number' && Number.isFinite(targetDistanceKm) && targetDistanceKm > 0
    ? targetDistanceKm * 1000
    : null;

  return [...options].sort((a, b) => {
    if (a.readyToAttach !== b.readyToAttach) {
      return a.readyToAttach ? -1 : 1;
    }

    if (targetMeters !== null) {
      const diffA = Math.abs(a.distanceM - targetMeters);
      const diffB = Math.abs(b.distanceM - targetMeters);
      if (Math.abs(diffA - diffB) > 250) {
        return diffA - diffB;
      }
    }

    if (currentRaceId) {
      const aMatchesRace = a.originRaceId === currentRaceId ? 1 : 0;
      const bMatchesRace = b.originRaceId === currentRaceId ? 1 : 0;
      if (aMatchesRace !== bMatchesRace) {
        return bMatchesRace - aMatchesRace;
      }
    }

    return b.updatedAt.localeCompare(a.updatedAt);
  });
}

export function formatSavedRouteOptionLabel(option: SavedStudioRouteOption): string {
  const kmText = (option.distanceM / 1000).toFixed(2);
  const gainText = Math.round(option.elevationGainM);
  const readinessSuffix = option.readyToAttach ? '' : ' (Needs Start/Finish in Route Studio)';
  return `${option.title} · ${kmText} km · +${gainText} m${readinessSuffix}`;
}
