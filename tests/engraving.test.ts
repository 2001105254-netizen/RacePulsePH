import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ENGRAVING_DISTANCE_PRESETS,
  LIGHTBURN_CSV_FIELDS,
  buildCustomKmDistance,
  buildEngravingCsv,
  buildEngravingCsvRow,
  buildEngravingQrPayload,
  buildEngravingTime,
  buildEngravingTsvRow,
  findDuplicateBibOrder,
  findOrderByRefCode,
  formatEngravingDistance,
  formatEngravingTime,
  getOrderRefCode,
  isValidEngravingRefCode,
  normalizeEngravingBib,
  parseEngravingQrPayload,
  parseEngravingTimeParts,
  resolveEngravingDistanceOption,
  selectOrdersForLightBurnCsv,
} from '../src/lib/engraving';
import type { EngravingOrder } from '../src/types';

function makeOrder(overrides: Partial<EngravingOrder> = {}): EngravingOrder {
  return {
    id: '8842',
    runnerName: 'JUAN DELA CRUZ',
    bibNumber: '8842',
    distance: '42KM',
    finishingTime: '02:45:10.00',
    status: 'queued',
    createdAt: '2026-12-05T10:00:00Z',
    updatedAt: '2026-12-05T10:00:00Z',
    ...overrides,
  };
}

test('formatEngravingTime formats to 2 decimal places and handles legacy precision', () => {
  assert.equal(formatEngravingTime('00:00:10'), '00:00:10.00');
  assert.equal(formatEngravingTime('00:00:10.00'), '00:00:10.00');
  assert.equal(formatEngravingTime('00:00:10.5'), '00:00:10.50');
  assert.equal(formatEngravingTime('01:02:0312345'), '01:02:03.12');
  assert.equal(formatEngravingTime('01:02:03.9876543'), '01:02:03.98');
  assert.equal(formatEngravingTime('2:05:10.4'), '02:05:10.40');
  assert.equal(formatEngravingTime('125:59:59.9'), '125:59:59.90');
  assert.equal(formatEngravingTime(undefined), '--:--:--.--');
  assert.equal(formatEngravingTime('', '00:00:00.00'), '00:00:00.00');
  assert.equal(formatEngravingTime('Pending'), 'Pending');
});

test('parseEngravingTimeParts and buildEngravingTime round-trip 2-decimal parts', () => {
  assert.deepEqual(parseEngravingTimeParts('02:45:10.75'), {
    hour: '02',
    min: '45',
    sec: '10',
    hundredths: '75',
  });
  assert.deepEqual(parseEngravingTimeParts('01:02:0312345'), {
    hour: '01',
    min: '02',
    sec: '03',
    hundredths: '12',
  });
  assert.equal(buildEngravingTime('2', '5', '10', '7'), '02:05:10.70');
  assert.equal(buildEngravingTime('02', '45', '10', ''), '02:45:10.00');
  assert.equal(buildEngravingTime('02', '45', '10', '987'), '02:45:10.98');
});

test('KM distance presets, formatting, option resolution, and custom KM validation', () => {
  assert.deepEqual(ENGRAVING_DISTANCE_PRESETS, ['3KM', '5KM', '10KM', '16KM', '21KM', '42KM']);

  assert.equal(formatEngravingDistance('Marathon'), '42KM');
  assert.equal(formatEngravingDistance('Full Marathon'), '42KM');
  assert.equal(formatEngravingDistance('Half Marathon'), '21KM');
  assert.equal(formatEngravingDistance('5K'), '5KM');
  assert.equal(formatEngravingDistance('10K'), '10KM');
  assert.equal(formatEngravingDistance('3K Fun Run'), '3KM');
  assert.equal(formatEngravingDistance('21K Half Marathon'), '21KM');
  assert.equal(formatEngravingDistance('42K Full Marathon'), '42KM');
  assert.equal(formatEngravingDistance('15K TRAIL RUN'), '15KM');
  assert.equal(formatEngravingDistance('ULTRA 50K'), '50KM');
  assert.equal(formatEngravingDistance('21.1KM'), '21.1KM');
  assert.equal(formatEngravingDistance('50.0'), '50KM');
  assert.equal(formatEngravingDistance(''), '42KM');

  assert.deepEqual(resolveEngravingDistanceOption('Half Marathon'), {
    distance: '21KM',
    customDistance: '',
  });
  assert.deepEqual(resolveEngravingDistanceOption('16K'), {
    distance: '16KM',
    customDistance: '',
  });
  assert.deepEqual(resolveEngravingDistanceOption('32K'), {
    distance: 'Custom',
    customDistance: '32',
  });
  assert.deepEqual(resolveEngravingDistanceOption('21.1KM'), {
    distance: 'Custom',
    customDistance: '21.1',
  });

  assert.equal(buildCustomKmDistance('15'), '15KM');
  assert.equal(buildCustomKmDistance('50.0'), '50KM');
  assert.equal(buildCustomKmDistance('21.1'), '21.1KM');
  assert.equal(buildCustomKmDistance('0'), null);
  assert.equal(buildCustomKmDistance('-5'), null);
  assert.equal(buildCustomKmDistance('abc'), null);
  assert.equal(buildCustomKmDistance('1000'), null);
});

test('bib normalization, reference code validation, lookup, and duplicate detection', () => {
  assert.equal(normalizeEngravingBib(' 5-001 '), '5-001');
  assert.equal(normalizeEngravingBib('#8842a!'), '8842A');

  assert.equal(isValidEngravingRefCode('8842'), true);
  assert.equal(isValidEngravingRefCode('5-001'), true);
  assert.equal(isValidEngravingRefCode(''), false);
  assert.equal(isValidEngravingRefCode('constructor'), false);
  assert.equal(isValidEngravingRefCode('__proto__'), false);

  const legacyOrder = makeOrder({ id: 'A7K9M2P4', bibNumber: '8842' });
  assert.equal(getOrderRefCode(legacyOrder), '8842');

  const orders = [legacyOrder, makeOrder({ id: '5-001', bibNumber: '5-001' })];
  assert.equal(findOrderByRefCode(orders, '#8842')?.id, 'A7K9M2P4');
  assert.equal(findOrderByRefCode(orders, '8842')?.id, 'A7K9M2P4');
  assert.equal(findOrderByRefCode(orders, 'A7K9M2P4')?.id, 'A7K9M2P4');
  assert.equal(findDuplicateBibOrder(orders, '8842')?.id, 'A7K9M2P4');
  assert.equal(findDuplicateBibOrder(orders, '5-001')?.id, '5-001');
  assert.equal(findDuplicateBibOrder(orders, '9999'), null);
});

test('buildEngravingCsv and buildEngravingTsvRow format columns, sort status, and sanitize cells', () => {
  const orders: EngravingOrder[] = [
    makeOrder({
      id: '1002',
      bibNumber: '1002',
      runnerName: '=CMD()',
      distance: 'Half Marathon',
      finishingTime: '01:45:1050000',
      status: 'completed',
      rank: '3rd',
      customInscription: 'SUB 2',
    }),
    makeOrder({
      id: 'A7K9M2P4',
      bibNumber: '8842',
      runnerName: 'MARIA SANTOS',
      distance: 'Marathon',
      finishingTime: '03:12:09.1234',
      status: 'queued',
    }),
  ];

  const csv = buildEngravingCsv(orders);
  const lines = csv.split('\n');
  assert.equal(
    lines[0],
    'Index,RefCode,RunnerName,BibNumber,FinishingTime,Distance,Rank,CustomInscription,Status',
  );
  assert.equal(lines[1], '1,"8842","MARIA SANTOS","8842","03:12:09.12","42KM","","","queued"');
  assert.equal(lines[2], '2,"1002","\'=CMD()","1002","01:45:10.50","21KM","3rd","SUB 2","completed"');

  const tsv = buildEngravingTsvRow(orders[1]);
  assert.equal(tsv, 'MARIA SANTOS\t8842\t42KM\t03:12:09.12\t\t');

  // Headerless CSV for LightBurn Start = 0 & single-row copy alignment
  const headlessLines = buildEngravingCsv(orders, { includeHeader: false }).split('\n');
  assert.equal(headlessLines.length, 2);
  assert.equal(headlessLines[0], buildEngravingCsvRow(orders[1], 1));

  // Scope selection (active = queued + inprogress, filtered, all)
  const readyOrder = makeOrder({ id: '9001', bibNumber: '9001', status: 'ready' });
  const pool = [...orders, readyOrder];
  assert.deepEqual(
    selectOrdersForLightBurnCsv(pool, 'active').map((o) => o.id),
    ['A7K9M2P4'],
  );
  assert.deepEqual(
    selectOrdersForLightBurnCsv(pool, 'filtered', [readyOrder]).map((o) => o.id),
    ['9001'],
  );
  assert.equal(selectOrdersForLightBurnCsv(pool, 'all').length, 3);
  assert.deepEqual(
    LIGHTBURN_CSV_FIELDS.map((f) => f.header),
    lines[0].split(','),
  );
});

test('QR payload round-trip and legacy pipe/JSON parsing normalize id, km, and 2-decimal time', () => {
  const order = makeOrder({
    id: '8842',
    runnerName: 'JUAN DELA CRUZ',
    bibNumber: '8842',
    distance: '21KM',
    finishingTime: '01:48:10.45',
    rank: '#12',
    customInscription: 'MANILA RUNNERS',
  });
  const payload = buildEngravingQrPayload(order);
  const parts = payload.split('|');
  assert.equal(parts[0], 'RXPv2');
  assert.equal(parts[1], '8842');
  assert.equal(parts[3], '8842');
  assert.equal(parts[4], '21KM');
  assert.equal(parts[5], '01:48:10.45');

  assert.deepEqual(parseEngravingQrPayload(payload), {
    id: '8842',
    runnerName: 'JUAN DELA CRUZ',
    bibNumber: '8842',
    distance: '21KM',
    finishingTime: '01:48:10.45',
    rank: '#12',
    customInscription: 'MANILA RUNNERS',
    status: 'queued',
  });

  const legacyPipe = 'RXPv2|OLDID|NAME|8842|Marathon|02:45:1000000||';
  assert.deepEqual(parseEngravingQrPayload(legacyPipe), {
    id: '8842',
    runnerName: 'NAME',
    bibNumber: '8842',
    distance: '42KM',
    finishingTime: '02:45:10.00',
    rank: '',
    customInscription: '',
    status: 'queued',
  });

  const legacyJson = JSON.stringify({
    id: 'OLD9',
    rn: 'ANA REYES',
    bn: '5-019',
    ds: 'Half Marathon',
    ft: '01:55:09.876',
    rk: '2nd',
    ci: 'TEAM PH',
    st: 'ready',
  });
  assert.deepEqual(parseEngravingQrPayload(legacyJson), {
    id: '5-019',
    runnerName: 'ANA REYES',
    bibNumber: '5-019',
    distance: '21KM',
    finishingTime: '01:55:09.87',
    rank: '2nd',
    customInscription: 'TEAM PH',
    status: 'ready',
  });
});
