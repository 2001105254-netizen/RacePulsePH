import { test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import LiveRankingsScreen from '../src/components/LiveRankingsScreen.tsx';
import { isTouchPresentationDevice } from '../src/lib/liveRankings.ts';
import type { Race, RunnerResult } from '../src/types.ts';

const race: Race = {
  id: 'race_touch_test',
  name: 'Cordillera Sunset 2026',
  date: '2026-12-06',
  createdBy: 'org_1',
  createdAt: '2026-11-01T00:00:00.000Z',
  distances: [
    { id: 'd5', label: '5K', km: 5, price: 700 },
    { id: 'd10', label: '10K', km: 10, price: 950 },
  ],
  ageCategories: [
    { id: 'm18', label: 'Male 18-29', gender: 'male', minAge: 18, maxAge: 29 },
  ],
  inclusions: [],
  checkpoints: [
    { id: 'cp_start', label: 'Start', type: 'start', order: 0 },
    { id: 'cp_finish', label: 'Finish', type: 'finish', order: 1 },
  ],
  gunStartTime: '2026-12-06T05:00:00.000Z',
};

const results: RunnerResult[] = [
  {
    bibNumber: '5-001',
    splits: [
      { checkpointId: 'cp_start', timestamp: '2026-12-06T05:00:00.000Z' },
      { checkpointId: 'cp_finish', timestamp: '2026-12-06T05:21:10.000Z' },
    ],
    finishTime: '00:21:1000000',
    finishSeconds: 1270,
    rank: 1,
    overallRank: 1,
    runnerProfile: {
      uid: 'u1',
      raceId: 'race_touch_test',
      fullName: 'Juan Santos',
      bibNumber: '5-001',
      distance: '5K',
      entryCategory: 'solo',
      gender: 'male',
      age: 24,
      createdAt: '2026-11-02T00:00:00.000Z',
    },
  },
];

test('isTouchPresentationDevice separates desktop/touch-laptops from mobile and iPadOS devices', () => {
  const desktopEnv = {
    matchMedia: () => ({ matches: false }),
    maxTouchPoints: 0,
    innerWidth: 1440,
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
  };
  assert.equal(isTouchPresentationDevice(desktopEnv), false);

  // Windows touchscreen laptop still defaults to fine mouse pointer + hover capability
  const windowsTouchLaptopEnv = {
    matchMedia: () => ({ matches: false }),
    maxTouchPoints: 10,
    innerWidth: 1366,
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
  };
  assert.equal(isTouchPresentationDevice(windowsTouchLaptopEnv), false);

  // iPadOS Safari desktop-mode UA reports Macintosh + maxTouchPoints > 1
  const ipadDesktopModeEnv = {
    matchMedia: () => ({ matches: false }),
    maxTouchPoints: 5,
    innerWidth: 1180,
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
  };
  assert.equal(isTouchPresentationDevice(ipadDesktopModeEnv), true);

  // Coarse pointer / hover: none query
  const coarseEnv = {
    matchMedia: (q: string) => ({ matches: q.includes('coarse') }),
    maxTouchPoints: 5,
    innerWidth: 1180,
    userAgent: 'Mozilla/5.0',
  };
  assert.equal(isTouchPresentationDevice(coarseEnv), true);

  // iPhone / Android UA
  assert.equal(
    isTouchPresentationDevice({
      matchMedia: () => ({ matches: false }),
      maxTouchPoints: 5,
      innerWidth: 1024,
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)',
    }),
    true,
  );

  // Narrow viewport (< 1024px)
  assert.equal(
    isTouchPresentationDevice({
      matchMedia: () => ({ matches: false }),
      maxTouchPoints: 0,
      innerWidth: 820,
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
    }),
    true,
  );
});

test('LiveRankingsScreen keeps desktop SSR button-free while rendering touch dock when enabled', () => {
  const desktopHtml = renderToStaticMarkup(
    React.createElement(LiveRankingsScreen, { race, results, onClose: () => {} }),
  );
  assert.equal(/<button\b/i.test(desktopHtml), false);
  assert.equal(desktopHtml.includes('Mobile and iPad broadcast controls'), false);

  const touchHtml = renderToStaticMarkup(
    React.createElement(LiveRankingsScreen, {
      race,
      results,
      onClose: () => {},
      forceTouchControls: true,
    }),
  );
  assert.match(touchHtml, /aria-label="Mobile and iPad broadcast controls"/);
  assert.match(touchHtml, />All distances</);
  assert.match(touchHtml, />5K</);
  assert.match(touchHtml, />10K</);
  assert.match(touchHtml, />Categories</);
  assert.match(touchHtml, />Pause</);
  assert.match(touchHtml, />Hide</);
  assert.match(touchHtml, />Exit</);
  assert.equal(touchHtml.includes('\u2014'), false);
});
