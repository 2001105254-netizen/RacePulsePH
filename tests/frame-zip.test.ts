import { test } from 'node:test';
import assert from 'node:assert/strict';
import { crc32, createStoredZip } from '../src/lib/frames/zip.ts';

test('crc32 matches standard IEEE 802.3 vector', () => {
  const bytes = new TextEncoder().encode('hello');
  assert.equal(crc32(bytes), 0x3610a686);
});

test('createStoredZip writes valid PK local headers and EOCD entry count', () => {
  const zip = createStoredZip([
    { name: 'photo-01.jpg', data: new Uint8Array([1, 2, 3, 4]) },
    { name: 'photo-02.jpg', data: new Uint8Array([5, 6, 7]) },
  ]);

  assert.equal(zip[0], 0x50);
  assert.equal(zip[1], 0x4b);
  assert.equal(zip[2], 0x03);
  assert.equal(zip[3], 0x04);

  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const eocdOffset = zip.length - 22;
  assert.equal(view.getUint32(eocdOffset, true), 0x06054b50);
  assert.equal(view.getUint16(eocdOffset + 10, true), 2);
});
