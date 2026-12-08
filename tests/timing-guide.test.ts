import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  TIMING_GUIDE_SECTIONS,
  TIMING_KEYBOARD_SHORTCUTS,
  filterTimingGuideEntries,
  getAllTimingGuideEntries,
  resolveGuideSectionForMode,
} from '../src/lib/timingGuide';
import type { TimingConsoleMode } from '../src/lib/timingWorkspaces';

test('TIMING_GUIDE_SECTIONS documents every timing mode and operational tool without em dashes', () => {
  const allEntries = getAllTimingGuideEntries();
  assert.ok(allEntries.length >= 18, `Expected at least 18 documented guide entries, got ${allEntries.length}`);

  const allModes: TimingConsoleMode[] = [
    'roster',
    'assign',
    'mobile-checkin',
    'payments',
    'zone-test',
    'rollcall',
    'record',
    'rankings',
  ];

  for (const mode of allModes) {
    const documented = allEntries.some(
      (entry) => entry.jumpTarget?.kind === 'mode' && entry.jumpTarget.mode === mode,
    );
    assert.ok(documented, `Timing mode "${mode}" must be documented with a jumpTarget in TIMING_GUIDE_SECTIONS`);
  }

  const requiredCapabilities = [
    'spool',
    'diagnostics',
    'sandbox',
    'wave',
    'exception',
    'gear',
    'swap',
    'finish',
  ];

  for (const term of requiredCapabilities) {
    const hits = filterTimingGuideEntries(allEntries, term, 'all');
    assert.ok(hits.length > 0, `Expected guide entries matching capability "${term}"`);
  }

  for (const section of TIMING_GUIDE_SECTIONS) {
    assert.equal(section.title.includes('\u2014'), false, `Section title contains em dash: ${section.title}`);
    assert.equal(section.description.includes('\u2014'), false, `Section description contains em dash: ${section.description}`);
    for (const entry of section.entries) {
      assert.equal(entry.title.includes('\u2014'), false, `Entry title contains em dash: ${entry.title}`);
      assert.equal(entry.summary.includes('\u2014'), false, `Entry summary contains em dash: ${entry.summary}`);
      assert.equal(entry.whenToUse.includes('\u2014'), false, `Entry whenToUse contains em dash: ${entry.whenToUse}`);
      for (const point of entry.keyPoints) {
        assert.equal(point.includes('\u2014'), false, `Entry keyPoint contains em dash: ${point}`);
      }
    }
  }

  assert.ok(TIMING_KEYBOARD_SHORTCUTS.length >= 4);
  for (const shortcut of TIMING_KEYBOARD_SHORTCUTS) {
    assert.equal(shortcut.action.includes('\u2014'), false);
    assert.equal(shortcut.scope.includes('\u2014'), false);
    assert.equal(shortcut.action.includes('_'), false, `Shortcut action contains underscore: ${shortcut.action}`);
    assert.equal(shortcut.scope.includes('_'), false, `Shortcut scope contains underscore: ${shortcut.scope}`);
  }

  const forbiddenTechnicalTerms = [
    'MISSING_CHECKIN',
    'LATE_NO_START',
    'OUT_OF_SEQUENCE',
    'testRuns/',
    'liveResults',
    'SplitDeque',
    'startsAfterBib',
    'WAL',
  ];
  for (const section of TIMING_GUIDE_SECTIONS) {
    for (const field of [section.title, section.shortLabel, section.description]) {
      assert.equal(field.includes('_'), false, `Section copy contains underscore: ${field}`);
      for (const term of forbiddenTechnicalTerms) {
        assert.equal(field.includes(term), false, `Section copy contains technical term "${term}": ${field}`);
      }
    }
    for (const entry of section.entries) {
      const texts = [
        entry.title,
        entry.summary,
        entry.whenToUse,
        ...entry.keyPoints,
        ...entry.keywords,
        entry.jumpTarget?.label ?? '',
      ];
      for (const text of texts) {
        assert.equal(text.includes('_'), false, `Guide copy contains underscore: ${text}`);
        for (const term of forbiddenTechnicalTerms) {
          assert.equal(text.includes(term), false, `Guide copy contains technical term "${term}": ${text}`);
        }
      }
    }
  }
});

test('resolveGuideSectionForMode maps every workspace mode to its matching guide section', () => {
  assert.equal(resolveGuideSectionForMode('roster'), 'pre-race');
  assert.equal(resolveGuideSectionForMode('assign'), 'pre-race');
  assert.equal(resolveGuideSectionForMode('mobile-checkin'), 'pre-race');
  assert.equal(resolveGuideSectionForMode('payments'), 'pre-race');
  assert.equal(resolveGuideSectionForMode('zone-test'), 'pre-race');
  assert.equal(resolveGuideSectionForMode('rollcall'), 'start-line');
  assert.equal(resolveGuideSectionForMode('record'), 'live-timing');
  assert.equal(resolveGuideSectionForMode('rankings'), 'results');
});

test('filterTimingGuideEntries filters cleanly by section and search query', () => {
  const allEntries = getAllTimingGuideEntries();

  assert.equal(filterTimingGuideEntries(allEntries, '', 'all').length, allEntries.length);

  const preRaceOnly = filterTimingGuideEntries(allEntries, '', 'pre-race');
  assert.ok(preRaceOnly.length >= 5);
  assert.ok(preRaceOnly.every((entry) => entry.sectionId === 'pre-race'));

  const spoolMatches = filterTimingGuideEntries(allEntries, 'spool', 'all');
  assert.ok(spoolMatches.some((entry) => entry.jumpTarget?.kind === 'spool'));

  const qrShortcutMatches = filterTimingGuideEntries(allEntries, 'F4', 'all');
  assert.ok(qrShortcutMatches.length >= 1);

  const antennaMatches = filterTimingGuideEntries(allEntries, 'antenna', 'all');
  assert.ok(antennaMatches.some((entry) => entry.jumpTarget?.kind === 'mode' && entry.jumpTarget.mode === 'zone-test'));

  const sandboxMatches = filterTimingGuideEntries(allEntries, 'SANDBOX', 'all');
  assert.ok(sandboxMatches.some((entry) => entry.jumpTarget?.kind === 'sandbox'));

  const gearMatches = filterTimingGuideEntries(allEntries, 'gear penalty', 'all');
  assert.ok(gearMatches.length >= 1);

  const swapMatches = filterTimingGuideEntries(allEntries, 'swap', 'all');
  assert.ok(swapMatches.length >= 1);
});
