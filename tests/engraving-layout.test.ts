import assert from 'node:assert/strict';
import test from 'node:test';
import {
  type EngravingTemplate,
  type EngravingTextItem,
  type EngravingTextMeasurer,
  buildEngravingClipboardText,
  buildLightBurnFileName,
  buildLightBurnFontDescriptor,
  buildLightBurnProject,
  cleanEngravingText,
  createDefaultEngravingTemplate,
  createStaticEngravingItem,
  formatEngravingRaceDate,
  formatEngravingTimeVariant,
  getEngravingWarnings,
  isEngravingItemInsideMedal,
  loadEngravingOverrides,
  loadEngravingTemplate,
  resolveEngravingFieldValues,
  resolveEngravingItems,
  sanitizeEngravingTemplate,
  saveEngravingOverrides,
  saveEngravingTemplate,
  toLightBurnPoint,
} from '../src/lib/engravingLayout';
import type { EngravingOrder } from '../src/types';

function makeOrder(overrides: Partial<EngravingOrder> = {}): EngravingOrder {
  return {
    id: '8842',
    runnerName: 'Juan Dela Cruz',
    bibNumber: '8842',
    distance: '21KM',
    finishingTime: '01:58:42.37',
    status: 'queued',
    createdAt: '2026-12-06T00:00:00.000Z',
    updatedAt: '2026-12-06T00:00:00.000Z',
    rank: '#12 (M 30-39 #3)',
    customInscription: 'First half',
    ...overrides,
  };
}

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    removeItem: (key: string) => void map.delete(key),
    map,
  };
}

/** Deterministic measurer: every character is 0.6 x cap height wide. */
const fakeMeasure: EngravingTextMeasurer = (_item, text, heightMm) => text.length * heightMm * 0.6;

function onlyVisible(template: EngravingTemplate, ids: string[]): EngravingTemplate {
  return { ...template, items: template.items.map((item) => ({ ...item, visible: ids.includes(item.id) })) };
}

test('cleanEngravingText normalizes whitespace, control chars, zero-width and smart quotes', () => {
  assert.equal(cleanEngravingText('  Juan\t\u200BDela\nCruz\u0007  '), 'Juan Dela Cruz');
  assert.equal(cleanEngravingText('\u201CSub 2\u201D runner\u2019s'), '"Sub 2" runner\'s');
  // NFC: decomposed n + combining tilde becomes a single code point.
  assert.equal(cleanEngravingText('Pen\u0303a'), 'Pe\u00F1a');
  assert.equal(cleanEngravingText(undefined), '');
});

test('formatEngravingTimeVariant supports medal styles and treats unknown time as empty', () => {
  assert.equal(formatEngravingTimeVariant('01:58:42.37', 'full'), '01:58:42.37');
  assert.equal(formatEngravingTimeVariant('01:58:42.37', 'hms'), '01:58:42');
  assert.equal(formatEngravingTimeVariant('01:58:42.37', 'short'), '1:58:42');
  assert.equal(formatEngravingTimeVariant('00:28:05.10', 'short'), '28:05');
  assert.equal(formatEngravingTimeVariant('01:58:4212345', 'full'), '01:58:42.12');
  assert.equal(formatEngravingTimeVariant('00:00:00.00', 'full'), '');
  assert.equal(formatEngravingTimeVariant('', 'full'), '');
});

test('formatEngravingRaceDate does not drift across timezones', () => {
  assert.equal(formatEngravingRaceDate('2026-12-06'), 'DEC 6, 2026');
  assert.equal(formatEngravingRaceDate('2026-01-31T23:00:00Z'), 'JAN 31, 2026');
});

test('resolveEngravingFieldValues uses roster, race, results, and per-runner overrides', () => {
  const values = resolveEngravingFieldValues(makeOrder(), {
    race: { name: 'Manila Half', date: '2026-12-06' },
    runner: { firstName: 'Juan', lastName: 'Dela Cruz', teamName: 'QC Runners' },
    result: { categoryLabel: 'M 30-39' },
    overrides: { runnerName: 'JUAN D. CRUZ', club: '' },
  });
  assert.equal(values.runnerName, 'JUAN D. CRUZ');
  assert.equal(values.firstName, 'Juan');
  assert.equal(values.lastName, 'Dela Cruz');
  assert.equal(values.bibNumber, '8842');
  assert.equal(values.distance, '21KM');
  assert.equal(values.finishingTime, '01:58:42.37');
  assert.equal(values.category, 'M 30-39');
  assert.equal(values.club, '', 'intentional blank override wins over roster value');
  assert.equal(values.raceName, 'Manila Half');
  assert.equal(values.raceDate, 'DEC 6, 2026');
});

test('resolveEngravingItems respects toggles, prefixes, uppercase, and time format', () => {
  const base = createDefaultEngravingTemplate();
  const template = onlyVisible(base, ['runnerName', 'finishingTime', 'bibNumber']);
  template.items = template.items.map((item) => (item.id === 'finishingTime' ? { ...item, timeFormat: 'short' } : item));
  const values = resolveEngravingFieldValues(makeOrder());
  const resolved = resolveEngravingItems(template, values, { rawFinishingTime: '01:58:42.37' });
  assert.deepEqual(
    resolved.map((entry) => [entry.item.id, entry.text]),
    [
      ['runnerName', 'JUAN DELA CRUZ'],
      ['finishingTime', '1:58:42'],
      ['bibNumber', 'BIB 8842'],
    ],
  );
});

test('time override is used verbatim instead of the formatted official time', () => {
  const template = onlyVisible(createDefaultEngravingTemplate(), ['finishingTime']);
  const values = resolveEngravingFieldValues(makeOrder(), { overrides: { finishingTime: '1:58:43' } });
  const resolved = resolveEngravingItems(template, values, { rawFinishingTime: '01:58:42.37', timeOverridden: true });
  assert.equal(resolved[0].text, '1:58:43');
});

test('fit-to-width shrinks long names but never grows short ones', () => {
  const template = onlyVisible(createDefaultEngravingTemplate(), ['runnerName']);
  const nameItem = template.items.find((item) => item.id === 'runnerName')!;
  assert.equal(nameItem.maxWidthMm, 46);
  const longValues = resolveEngravingFieldValues(makeOrder({ runnerName: 'Maria Concepcion Villanueva-Santiago' }));
  const [long] = resolveEngravingItems(template, longValues, { measure: fakeMeasure });
  assert.ok(long.heightMm < nameItem.heightMm);
  assert.ok((long.widthMm ?? 0) <= 46.01, `width ${long.widthMm} should fit 46 mm`);

  const shortValues = resolveEngravingFieldValues(makeOrder({ runnerName: 'Al' }));
  const [short] = resolveEngravingItems(template, shortValues, { measure: fakeMeasure });
  assert.equal(short.heightMm, nameItem.heightMm);
});

test('clipboard text is ordered top-to-bottom and matches preview strings exactly', () => {
  const template = onlyVisible(createDefaultEngravingTemplate(), ['runnerName', 'distance', 'finishingTime', 'customInscription']);
  const values = resolveEngravingFieldValues(makeOrder());
  const resolved = resolveEngravingItems(template, values, { rawFinishingTime: '01:58:42.37' });
  assert.equal(buildEngravingClipboardText(resolved), 'JUAN DELA CRUZ\n21KM\n01:58:42.37\nFirst half');
});

test('LightBurn coordinates flip Y and honour the medal centre', () => {
  const template = createDefaultEngravingTemplate(); // 60 x 60, centre (50, 50)
  assert.deepEqual(toLightBurnPoint(template, 30, 30), { x: 50, y: 50 });
  assert.deepEqual(toLightBurnPoint(template, 0, 0), { x: 20, y: 80 });
  assert.deepEqual(toLightBurnPoint(template, 60, 60), { x: 80, y: 20 });
});

test('font descriptor follows Qt QFont::toString with bold/italic flags', () => {
  assert.equal(buildLightBurnFontDescriptor({ fontFamily: 'Arial', bold: false, italic: false }), 'Arial,-1,100,5,50,0,0,0,0,0');
  assert.equal(buildLightBurnFontDescriptor({ fontFamily: 'Segoe UI', bold: true, italic: true }), 'Segoe UI,-1,100,5,75,1,0,0,0,0');
  assert.equal(buildLightBurnFontDescriptor({ fontFamily: 'Bad,Font', bold: false, italic: false }), 'Bad Font,-1,100,5,50,0,0,0,0,0');
});

test('buildLightBurnProject writes one escaped text shape per visible field', () => {
  const template = onlyVisible(createDefaultEngravingTemplate(), ['runnerName', 'finishingTime']);
  const values = resolveEngravingFieldValues(makeOrder({ runnerName: 'Ana "Bolt" & <Co> Peña' }));
  const resolved = resolveEngravingItems(template, values, { rawFinishingTime: '01:58:42.37' });
  const xml = buildLightBurnProject(template, resolved);

  assert.ok(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n<LightBurnProject '));
  assert.ok(xml.trimEnd().endsWith('</LightBurnProject>'));
  assert.equal((xml.match(/<Shape Type="Text"/g) || []).length, 2);
  assert.ok(xml.includes('Str="ANA &quot;BOLT&quot; &amp; &lt;CO&gt; PEÑA"'), xml);
  assert.ok(xml.includes('Str="01:58:42.37"'));
  // runnerName: x=30, y=22 -> LightBurn (50, 58); centred, middle-anchored, bold Arial at 4.5 mm.
  assert.ok(xml.includes('Font="Arial,-1,100,5,75,0,0,0,0,0"'));
  assert.ok(xml.includes('H="4.5" LS="0" LnS="0" Ah="1" Av="1" Weld="1"'));
  assert.ok(xml.includes('<XForm>1 0 0 1 50 58</XForm>'));
  assert.ok(xml.includes('<XForm>1 0 0 1 50 39</XForm>'));
  assert.ok(xml.includes('<CutSetting type="Scan">'));
  assert.ok(!xml.includes('Ellipse'), 'outline is opt-in');
  // No raw ampersands or angle brackets leak into attributes.
  assert.ok(!/Str="[^"]*[<>][^"]*"/.test(xml));
});

test('buildLightBurnProject adds a non-output outline layer only when requested', () => {
  const template = createDefaultEngravingTemplate();
  template.lightburn = { ...template.lightburn, includeOutline: true, layerMode: 'line' };
  const xml = buildLightBurnProject(template, []);
  assert.ok(xml.includes('<CutSetting type="Cut">\n        <index Value="0"/>'));
  assert.ok(xml.includes('<doOutput Value="0"/>'));
  assert.ok(xml.includes('<Shape Type="Ellipse" CutIndex="1" Rx="30" Ry="30">'));
  assert.ok(xml.includes('<XForm>1 0 0 1 50 50</XForm>'));
});

test('file names are safe and readable', () => {
  assert.equal(buildLightBurnFileName(makeOrder({ runnerName: 'José  Peña-Cruz' })), 'RP-8842-JOSE-PENA-CRUZ.lbrn2');
  assert.equal(buildLightBurnFileName(makeOrder({ runnerName: '../../etc' })), 'RP-8842-ETC.lbrn2');
});

test('bounds checks flag text that runs past a round medal edge', () => {
  const template = createDefaultEngravingTemplate();
  const item: EngravingTextItem = { ...template.items[1], x: 30, y: 30, heightMm: 4, align: 'center' };
  assert.equal(isEngravingItemInsideMedal({ item, text: 'X', heightMm: 4, widthMm: 20 }, template), true);
  assert.equal(isEngravingItemInsideMedal({ item: { ...item, y: 3 }, text: 'X', heightMm: 4, widthMm: 20 }, template), false);
  assert.equal(isEngravingItemInsideMedal({ item, text: 'X', heightMm: 4, widthMm: 70 }, template), false);
});

test('warnings catch missing time, empty toggled fields, provisional rank, and missing fonts', () => {
  const template = onlyVisible(createDefaultEngravingTemplate(), ['runnerName', 'finishingTime', 'club', 'rank']);
  const values = resolveEngravingFieldValues(makeOrder({ finishingTime: '00:00:00.00' }));
  const resolved = resolveEngravingItems(template, values, { rawFinishingTime: '00:00:00.00', measure: fakeMeasure });
  const messages = getEngravingWarnings(template, resolved, { rankProvisional: true, missingFonts: ['Fancy Script'] }).map((w) => w.message);
  assert.ok(messages.some((m) => m.startsWith('Finish time is missing')));
  assert.ok(messages.some((m) => m.startsWith('Club / team is turned on but empty')));
  assert.ok(messages.some((m) => m.startsWith('Rank is provisional')));
  assert.ok(messages.some((m) => m.includes('"Fancy Script"')));
});

test('sanitizeEngravingTemplate rejects junk and clamps hostile values', () => {
  assert.equal(sanitizeEngravingTemplate(null), null);
  assert.equal(sanitizeEngravingTemplate({ items: 'nope' }), null);
  const parsed = sanitizeEngravingTemplate({
    name: 'Test',
    widthMm: 99999,
    heightMm: -5,
    items: [
      { id: 'a', source: 'runnerName', heightMm: 9999, fontFamily: 'Arial","x', align: 'weird' },
      { id: 'a', source: 'static', staticText: 'Hi' },
      { id: 'b', source: '__proto__' },
    ],
    lightburn: { maxPowerPct: 500, minPowerPct: 90, passes: 0, speedMmS: -1 },
  });
  assert.ok(parsed);
  assert.equal(parsed.widthMm, 400);
  assert.equal(parsed.heightMm, 10);
  assert.equal(parsed.items.length, 2);
  assert.equal(parsed.items[0].heightMm, 100);
  assert.equal(parsed.items[0].fontFamily, 'Arialx');
  assert.equal(parsed.items[0].align, 'center');
  assert.notEqual(parsed.items[0].id, parsed.items[1].id, 'duplicate ids are made unique');
  assert.equal(parsed.lightburn.maxPowerPct, 100);
  assert.equal(parsed.lightburn.minPowerPct, 90);
  assert.equal(parsed.lightburn.passes, 1);
  assert.equal(parsed.lightburn.speedMmS, 1);
});

test('templates and overrides persist per race with a station-wide fallback', () => {
  const storage = memoryStorage();
  const template = createDefaultEngravingTemplate();
  template.name = 'Race A layout';
  template.items = [...template.items, createStaticEngravingItem(template)];
  assert.equal(saveEngravingTemplate('raceA', template, storage), true);
  assert.equal(loadEngravingTemplate('raceA', storage).name, 'Race A layout');
  assert.equal(loadEngravingTemplate('raceB', storage).name, 'Race A layout', 'new race starts from the last saved layout');
  storage.setItem('racepulse_engraving_template_v1::raceC', '{broken');
  assert.equal(loadEngravingTemplate('raceC', storage).name, 'Race A layout');

  saveEngravingOverrides('raceA', { '8842': { runnerName: 'JUAN D.' }, 'bad key!': { runnerName: 'x' } }, storage);
  assert.deepEqual(loadEngravingOverrides('raceA', storage), { '8842': { runnerName: 'JUAN D.' } });
  assert.deepEqual(loadEngravingOverrides('raceB', storage), {});
});
