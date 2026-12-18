import assert from 'node:assert/strict';
import test from 'node:test';
import { RaceBibCustomField } from '../src/types';
import {
  raceBibCustomFieldHasColumn,
  raceBibCustomFieldPreviewText,
  raceBibCustomFieldText,
  raceBibCustomFieldUsesRosterColumn,
  raceBibCustomFieldValue,
} from '../src/lib/raceBib';

const field: RaceBibCustomField = {
  id: 'meal-stub',
  label: 'Meal',
  sourceColumn: 'Meal Stub',
  valueSource: 'roster-column',
  x: 50,
  y: 86,
  size: 6,
  color: '#FFFFFF',
  strokeColor: '#000000',
  strokeWidth: 0,
  font: 'mono',
  shadowEnabled: true,
};

test('custom bib fields map roster columns without depending on header punctuation or case', () => {
  const values = { 'MEAL-STUB': ' 003 ' };

  assert.equal(raceBibCustomFieldHasColumn(field, values), true);
  assert.equal(raceBibCustomFieldValue(field, values), '003');
  assert.equal(raceBibCustomFieldText(raceBibCustomFieldValue(field, values)), '003');
});

test('custom bib fields omit missing and blank values', () => {
  assert.equal(raceBibCustomFieldHasColumn(field, { Baggage: '12' }), false);
  assert.equal(raceBibCustomFieldValue(field, {}), '');
  assert.equal(raceBibCustomFieldValue(field, { 'Meal Stub': '  ' }), '');
  assert.equal(raceBibCustomFieldText(''), '');
});

test('custom bib fields can print the runner bib number without roster columns', () => {
  const bibNumberField = { ...field, sourceColumn: '', valueSource: 'bib-number' as const };

  assert.equal(raceBibCustomFieldUsesRosterColumn(bibNumberField), false);
  assert.equal(raceBibCustomFieldValue(bibNumberField, {}, '80-466'), '80-466');
  assert.equal(raceBibCustomFieldPreviewText(raceBibCustomFieldValue(bibNumberField, {}, '80-466')), '80-466');
});

test('legacy custom fields use the bib number when their saved roster column is missing', () => {
  const legacyField = { ...field, valueSource: undefined };

  assert.equal(raceBibCustomFieldUsesRosterColumn(legacyField, false), false);
  assert.equal(raceBibCustomFieldValue(legacyField, {}, '80-466'), '80-466');
  assert.equal(raceBibCustomFieldUsesRosterColumn(legacyField, true), true);
  assert.equal(raceBibCustomFieldValue(legacyField, { 'Meal Stub': '005' }, '80-466'), '005');
});

test('custom bib field preview shows a number placeholder until a roster value is mapped', () => {
  assert.equal(raceBibCustomFieldPreviewText(''), '[number]');
  assert.equal(raceBibCustomFieldPreviewText('12'), '12');
});
