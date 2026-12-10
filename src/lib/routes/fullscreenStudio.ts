export type RouteStudioTab =
  | 'course'
  | 'markers'
  | 'photos'
  | 'analytics'
  | 'versions'
  | 'publish';

export interface FullscreenStudioState {
  studioFullscreen: boolean;
  fullscreenInspectorOpen: boolean;
  fullscreenElevationOpen: boolean;
  mobileInspectorOpen: boolean;
  mobileControlsOpen: boolean;
  activeTab: RouteStudioTab;
}

export interface FullscreenEscapeContext {
  defaultPrevented: boolean;
  hasBlockingTopOverlay: boolean;
  movingMarkerActive?: boolean;
  mapMenuOpen?: boolean;
  studioFullscreen: boolean;
  fullscreenInspectorOpen: boolean;
  mobileInspectorOpen: boolean;
}

export type FullscreenEscapeAction =
  | 'ignore'
  | 'cancel-move-marker'
  | 'close-map-menu'
  | 'close-inspector'
  | 'exit-fullscreen'
  | 'close-mobile-inspector';

export function isMapSyncedStudioTab(tab: RouteStudioTab): boolean {
  return tab !== 'versions' && tab !== 'publish';
}

export function toggleStudioFullscreen(
  state: FullscreenStudioState,
  forceNext?: boolean,
): FullscreenStudioState {
  const nextFullscreen = forceNext ?? !state.studioFullscreen;
  if (nextFullscreen) {
    return {
      ...state,
      studioFullscreen: true,
      fullscreenInspectorOpen: false,
      mobileInspectorOpen: false,
      mobileControlsOpen: false,
      activeTab: isMapSyncedStudioTab(state.activeTab) ? state.activeTab : 'course',
    };
  }
  return {
    ...state,
    studioFullscreen: false,
    fullscreenInspectorOpen: false,
  };
}

export function selectStudioTabInFullscreen(
  state: FullscreenStudioState,
  nextTab: RouteStudioTab,
): FullscreenStudioState {
  if (isMapSyncedStudioTab(nextTab)) {
    return {
      ...state,
      activeTab: nextTab,
    };
  }
  return {
    ...state,
    studioFullscreen: false,
    fullscreenInspectorOpen: false,
    mobileInspectorOpen: false,
    activeTab: nextTab,
  };
}

export function resolveFullscreenEscapeAction(
  ctx: FullscreenEscapeContext,
): FullscreenEscapeAction {
  if (ctx.defaultPrevented || ctx.hasBlockingTopOverlay) {
    return 'ignore';
  }
  if (ctx.movingMarkerActive) {
    return 'cancel-move-marker';
  }
  if (ctx.mapMenuOpen) {
    return 'close-map-menu';
  }
  if (ctx.studioFullscreen) {
    return ctx.fullscreenInspectorOpen ? 'close-inspector' : 'exit-fullscreen';
  }
  if (ctx.mobileInspectorOpen) {
    return 'close-mobile-inspector';
  }
  return 'ignore';
}

export function hasOpenTopLayerOverlay(doc: Document | null | undefined): boolean {
  if (!doc) return false;
  try {
    return Boolean(doc.querySelector('dialog[open], [popover]:popover-open'));
  } catch {
    return Boolean(doc.querySelector('dialog[open]'));
  }
}
