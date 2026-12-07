import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildRaceFrameDefaultCaption,
  computePhotoPlacement,
  filterFramesForRace,
  findTransparentWindow,
  hasTransparency,
  knockoutDarkCenter,
  resolveRunnerFramesForRace,
  slugifyFileName,
  sortFramesForRace,
} from '../src/lib/frames/frameCompose.ts';

function buildSyntheticFrameRgba(): Uint8ClampedArray {
  const width = 64;
  const height = 64;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const off = (y * width + x) * 4;
      const inCenter = x >= 16 && x <= 47 && y >= 16 && y <= 47;
      const inCornerLogo = x >= 2 && x <= 7 && y >= 2 && y <= 7;
      if (inCenter || inCornerLogo) {
        data[off] = 0;
        data[off + 1] = 0;
        data[off + 2] = 0;
        data[off + 3] = 255;
      } else {
        data[off] = 0;
        data[off + 1] = 180;
        data[off + 2] = 0;
        data[off + 3] = 255;
      }
    }
  }
  return data;
}

test('knockoutDarkCenter clears center window while preserving separate dark corner logo', () => {
  const data = buildSyntheticFrameRgba();
  assert.equal(hasTransparency(data), false);

  const modified = knockoutDarkCenter({ data, width: 64, height: 64 }, { threshold: 40, feather: 24 });
  assert.equal(modified, 32 * 32);
  assert.equal(hasTransparency(data), true);

  // Center pixel is transparent
  const centerAlpha = data[(32 * 64 + 32) * 4 + 3];
  assert.equal(centerAlpha, 0);

  // Separate corner logo pixel stays opaque
  const cornerAlpha = data[(4 * 64 + 4) * 4 + 3];
  assert.equal(cornerAlpha, 255);

  const win = findTransparentWindow(data, 64, 64);
  assert.ok(win);
  assert.ok(Math.abs(win.x - 0.25) < 0.001);
  assert.ok(Math.abs(win.y - 0.25) < 0.001);
  assert.ok(Math.abs(win.w - 0.5) < 0.001);
  assert.ok(Math.abs(win.h - 0.5) < 0.001);
});

test('computePhotoPlacement handles cover, contain, 90-deg rotation, and clamping', () => {
  const target = { x: 100, y: 100, w: 400, h: 400 };

  const cover = computePhotoPlacement(2000, 1000, target, {
    zoom: 1,
    offsetX: 0,
    offsetY: 0,
    rotation: 0,
    fit: 'cover',
  });
  assert.equal(cover.drawH, target.h);
  assert.equal(cover.drawW, 800);
  assert.equal(cover.cx, 300);
  assert.equal(cover.cy, 300);

  const contain = computePhotoPlacement(2000, 1000, target, {
    zoom: 1,
    offsetX: 0,
    offsetY: 0,
    rotation: 0,
    fit: 'contain',
  });
  assert.equal(contain.drawW, target.w);
  assert.equal(contain.drawH, 200);

  const rotated = computePhotoPlacement(2000, 1000, target, {
    zoom: 9, // clamped to 5
    offsetX: 3, // clamped to 1
    offsetY: -4, // clamped to -1
    rotation: 90,
    fit: 'cover',
  });
  assert.ok(Math.abs(rotated.rotationRad - Math.PI / 2) < 1e-6);
  // With 90 deg rotation, effective width is 1000 and height is 2000 -> cover scale = 400/1000 = 0.4 * zoom(5) = 2
  assert.equal(rotated.drawW, 2000 * 2);
  assert.equal(rotated.drawH, 1000 * 2);
  assert.equal(rotated.cx, target.x + target.w / 2 + target.w);
  assert.equal(rotated.cy, target.y + target.h / 2 - target.h);
});

test('slugifyFileName normalizes filenames safely', () => {
  assert.equal(slugifyFileName('Asturias Trail Quest.jpg'), 'asturias-trail-quest');
  assert.equal(slugifyFileName('  IMG_2026 (1).PNG  '), 'img-2026-1');
  assert.equal(slugifyFileName('...'), 'photo');
});

test('filterFramesForRace and sortFramesForRace isolate and prioritize matching race frames', () => {
  const frames = [
    { id: 'f_general', raceId: null, visibility: 'runners', archived: false },
    { id: 'f_other', raceId: 'race_b', visibility: 'runners', archived: false },
    { id: 'f_staff', raceId: 'race_a', visibility: 'staff', archived: false },
    { id: 'f_arch', raceId: 'race_a', visibility: 'runners', archived: true },
    { id: 'f_match_1', raceId: 'race_a', visibility: 'runners', archived: false },
    { id: 'f_match_2', raceId: 'race_a', visibility: 'runners', archived: false },
  ];

  assert.deepEqual(
    filterFramesForRace(frames, 'race_a').map((f) => f.id),
    ['f_match_1', 'f_match_2'],
  );
  assert.deepEqual(filterFramesForRace(frames, null), []);

  assert.deepEqual(
    sortFramesForRace(frames, 'race_a').map((f) => f.id),
    ['f_staff', 'f_arch', 'f_match_1', 'f_match_2', 'f_general', 'f_other'],
  );
  assert.deepEqual(
    sortFramesForRace(frames, null).map((f) => f.id),
    frames.map((f) => f.id),
  );
});

test('buildRaceFrameDefaultCaption formats finisher and registration captions within 60 chars', () => {
  assert.equal(
    buildRaceFrameDefaultCaption({ raceName: 'Cebu Highlands', distance: '21K', finishTime: '2:14:32' }),
    '21K Finisher · 2:14:32',
  );
  assert.equal(
    buildRaceFrameDefaultCaption({ raceName: 'Asturias Trail Quest', distance: '10K' }),
    'Asturias Trail Quest · 10K',
  );
  const longCaption = buildRaceFrameDefaultCaption({
    raceName: 'Ultra Cordillera Trail Championship — Northern Luzon Edition 2026',
    distance: '100K',
  });
  assert.ok(longCaption.length <= 60);
  assert.equal(longCaption.includes('\u2014'), false);
});

test('findTransparentWindow ignores edge-connected transparent outer corners and locates the interior cutout', () => {
  const width = 64;
  const height = 64;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const off = (y * width + x) * 4;
      const isOuterCorner = (x < 4 && y < 4) || (x >= 60 && y < 4) || (x < 4 && y >= 60) || (x >= 60 && y >= 60);
      const isInnerCutout = x >= 16 && x <= 47 && y >= 20 && y <= 51;
      data[off] = 200;
      data[off + 1] = 40;
      data[off + 2] = 40;
      data[off + 3] = isOuterCorner || isInnerCutout ? 0 : 255;
    }
  }

  const win = findTransparentWindow(data, width, height);
  assert.ok(win);
  assert.ok(Math.abs(win.x - 16 / 64) < 0.001, `expected x=0.25, got ${win.x}`);
  assert.ok(Math.abs(win.y - 20 / 64) < 0.001, `expected y=0.3125, got ${win.y}`);
  assert.ok(Math.abs(win.w - 32 / 64) < 0.001, `expected w=0.5, got ${win.w}`);
  assert.ok(Math.abs(win.h - 32 / 64) < 0.001, `expected h=0.5, got ${win.h}`);
});

test('resolveRunnerFramesForRace prioritizes race-linked frames and falls back to general runner/built-in frames', () => {
  const frames = [
    { id: 'builtin_asturias', raceId: null, visibility: 'runners', archived: false, builtIn: true },
    { id: 'f_other_race', raceId: 'race_b', visibility: 'runners', archived: false },
    { id: 'f_staff_only', raceId: 'race_a', visibility: 'staff', archived: false },
    { id: 'f_archived', raceId: 'race_a', visibility: 'runners', archived: true },
    { id: 'f_race_a', raceId: 'race_a', visibility: 'runners', archived: false },
  ];

  // Race with custom frame gets race-specific frame first, plus general built-in frame
  assert.deepEqual(
    resolveRunnerFramesForRace(frames, 'race_a').map((f) => f.id),
    ['f_race_a', 'builtin_asturias'],
  );

  // Race without custom frame still gets built-in/general runner frames instead of empty
  assert.deepEqual(
    resolveRunnerFramesForRace(frames, 'race_unassigned').map((f) => f.id),
    ['builtin_asturias'],
  );
});

test('knockoutDarkCenter supports light-window knockout mode for white-center JPG frames', () => {
  const width = 40;
  const height = 40;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const off = (y * width + x) * 4;
      const inCenter = x >= 10 && x <= 29 && y >= 10 && y <= 29;
      if (inCenter) {
        data[off] = 250;
        data[off + 1] = 250;
        data[off + 2] = 250;
        data[off + 3] = 255;
      } else {
        data[off] = 20;
        data[off + 1] = 20;
        data[off + 2] = 20;
        data[off + 3] = 255;
      }
    }
  }

  const modified = knockoutDarkCenter(
    { data, width, height },
    { mode: 'light', threshold: 215, feather: 20 },
  );
  assert.equal(modified, 20 * 20);
  assert.equal(data[(20 * width + 20) * 4 + 3], 0);
  assert.equal(data[(2 * width + 2) * 4 + 3], 255);
});
