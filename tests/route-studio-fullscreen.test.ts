import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  resolveFullscreenEscapeAction,
  selectStudioTabInFullscreen,
  toggleStudioFullscreen,
  type FullscreenStudioState,
} from '../src/lib/routes/fullscreenStudio.ts';

const baseState: FullscreenStudioState = {
  studioFullscreen: false,
  fullscreenInspectorOpen: false,
  fullscreenElevationOpen: false,
  mobileInspectorOpen: false,
  mobileControlsOpen: false,
  activeTab: 'course',
};

test('toggleStudioFullscreen enters fullscreen cleanly and resets non-map tabs to course', () => {
  const fromPublish = toggleStudioFullscreen({
    ...baseState,
    activeTab: 'publish',
    mobileInspectorOpen: true,
    mobileControlsOpen: true,
  });
  assert.equal(fromPublish.studioFullscreen, true);
  assert.equal(fromPublish.activeTab, 'course');
  assert.equal(fromPublish.mobileInspectorOpen, false);
  assert.equal(fromPublish.mobileControlsOpen, false);
  assert.equal(fromPublish.fullscreenInspectorOpen, false);

  const fromMarkers = toggleStudioFullscreen({
    ...baseState,
    activeTab: 'markers',
  });
  assert.equal(fromMarkers.studioFullscreen, true);
  assert.equal(fromMarkers.activeTab, 'markers');
});

test('toggleStudioFullscreen exits fullscreen and collapses fullscreen inspector', () => {
  const exited = toggleStudioFullscreen({
    ...baseState,
    studioFullscreen: true,
    fullscreenInspectorOpen: true,
    fullscreenElevationOpen: true,
    activeTab: 'photos',
  });
  assert.equal(exited.studioFullscreen, false);
  assert.equal(exited.fullscreenInspectorOpen, false);
  assert.equal(exited.activeTab, 'photos');
});

test('selectStudioTabInFullscreen keeps fullscreen for map-synced tabs and exits for full-page tabs', () => {
  const activeFullscreen: FullscreenStudioState = {
    ...baseState,
    studioFullscreen: true,
    fullscreenInspectorOpen: true,
    activeTab: 'course',
  };

  for (const mapTab of ['course', 'markers', 'photos', 'analytics'] as const) {
    const next = selectStudioTabInFullscreen(activeFullscreen, mapTab);
    assert.equal(next.studioFullscreen, true);
    assert.equal(next.fullscreenInspectorOpen, true);
    assert.equal(next.activeTab, mapTab);
  }

  for (const fullPageTab of ['versions', 'publish'] as const) {
    const next = selectStudioTabInFullscreen(activeFullscreen, fullPageTab);
    assert.equal(next.studioFullscreen, false);
    assert.equal(next.fullscreenInspectorOpen, false);
    assert.equal(next.activeTab, fullPageTab);
  }
});

test('resolveFullscreenEscapeAction respects top-layer dialogs/popovers, active map move/menus, and layered drawer close', () => {
  assert.equal(
    resolveFullscreenEscapeAction({
      defaultPrevented: true,
      hasBlockingTopOverlay: false,
      movingMarkerActive: true,
      mapMenuOpen: true,
      studioFullscreen: true,
      fullscreenInspectorOpen: true,
      mobileInspectorOpen: false,
    }),
    'ignore',
  );

  assert.equal(
    resolveFullscreenEscapeAction({
      defaultPrevented: false,
      hasBlockingTopOverlay: true,
      movingMarkerActive: false,
      mapMenuOpen: false,
      studioFullscreen: true,
      fullscreenInspectorOpen: false,
      mobileInspectorOpen: false,
    }),
    'ignore',
  );

  assert.equal(
    resolveFullscreenEscapeAction({
      defaultPrevented: false,
      hasBlockingTopOverlay: false,
      movingMarkerActive: true,
      mapMenuOpen: true,
      studioFullscreen: true,
      fullscreenInspectorOpen: true,
      mobileInspectorOpen: false,
    }),
    'cancel-move-marker',
  );

  assert.equal(
    resolveFullscreenEscapeAction({
      defaultPrevented: false,
      hasBlockingTopOverlay: false,
      movingMarkerActive: false,
      mapMenuOpen: true,
      studioFullscreen: true,
      fullscreenInspectorOpen: true,
      mobileInspectorOpen: false,
    }),
    'close-map-menu',
  );

  assert.equal(
    resolveFullscreenEscapeAction({
      defaultPrevented: false,
      hasBlockingTopOverlay: false,
      movingMarkerActive: false,
      mapMenuOpen: false,
      studioFullscreen: true,
      fullscreenInspectorOpen: true,
      mobileInspectorOpen: false,
    }),
    'close-inspector',
  );

  assert.equal(
    resolveFullscreenEscapeAction({
      defaultPrevented: false,
      hasBlockingTopOverlay: false,
      movingMarkerActive: false,
      mapMenuOpen: false,
      studioFullscreen: true,
      fullscreenInspectorOpen: false,
      mobileInspectorOpen: false,
    }),
    'exit-fullscreen',
  );

  assert.equal(
    resolveFullscreenEscapeAction({
      defaultPrevented: false,
      hasBlockingTopOverlay: false,
      movingMarkerActive: false,
      mapMenuOpen: false,
      studioFullscreen: false,
      fullscreenInspectorOpen: false,
      mobileInspectorOpen: true,
    }),
    'close-mobile-inspector',
  );
});

test('RouteStudioPanel manages fullscreen workspace with complete tools and host-managed RouteMapCanvas', () => {
  const studioSource = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/routes/RouteStudioPanel.tsx'),
    'utf8',
  );
  const mapSource = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/routes/RouteMapCanvas.tsx'),
    'utf8',
  );

  assert.match(mapSource, /fullscreenContainerManaged\?:\s*boolean/);
  assert.match(studioSource, /fullscreenContainerManaged/);
  assert.match(studioSource, /data-studio-fullscreen=\{studioFullscreen \? 'true' : 'false'\}/);
  assert.match(studioSource, /aria-label="Toggle studio tools panel"/);
  assert.match(studioSource, /aria-label="Toggle elevation profile"/);
  assert.match(studioSource, /aria-label="Exit fullscreen editor"/);
});
