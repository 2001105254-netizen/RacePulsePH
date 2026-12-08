import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeUploadedImageBuffer } from '../src/lib/serverImageNormalizer';

function makeMinimalWebpBuffer(): Buffer {
  // Valid RIFF....WEBP VP8 header (16 bytes)
  const buf = Buffer.alloc(24, 0);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(16, 4);
  buf.write('WEBP', 8, 'ascii');
  buf.write('VP8 ', 12, 'ascii');
  buf.writeUInt32LE(4, 16);
  return buf;
}

function makeMinimalAvifBuffer(): Buffer {
  // ISO BMFF ftypavif
  const buf = Buffer.alloc(24, 0);
  buf.writeUInt32BE(24, 0);
  buf.write('ftyp', 4, 'ascii');
  buf.write('avif', 8, 'ascii');
  return buf;
}

function makeJpegWithExifApp1AndApp13(): Buffer {
  // SOI (FF D8) + APP1 EXIF/GPS (FF E1, len 10) + APP13 IPTC (FF ED, len 6) + SOF0 (FF C0, len 4) + EOI (FF D9)
  return Buffer.from([
    0xff, 0xd8,
    0xff, 0xe1, 0x00, 0x0a, 0x45, 0x78, 0x69, 0x66, 0x00, 0x00, 0x11, 0x22,
    0xff, 0xed, 0x00, 0x06, 0x38, 0x42, 0x49, 0x4d,
    0xff, 0xc0, 0x00, 0x04, 0x08, 0x00,
    0xff, 0xd9,
  ]);
}

test('Step 2.1: serverImageNormalizer validates MIME magic bytes, skips WebP/AVIF recompression, and strips JPEG EXIF/GPS', async () => {
  const webp = await normalizeUploadedImageBuffer(makeMinimalWebpBuffer(), { declaredMime: 'image/webp' });
  assert.equal(webp.mimeType, 'image/webp');
  assert.equal(webp.skippedRecompression, true);

  const avif = await normalizeUploadedImageBuffer(makeMinimalAvifBuffer(), { declaredMime: 'image/avif' });
  assert.equal(avif.mimeType, 'image/avif');
  assert.equal(avif.skippedRecompression, true);

  const jpeg = await normalizeUploadedImageBuffer(makeJpegWithExifApp1AndApp13(), {
    declaredMime: 'image/jpeg',
    forPdfCertificate: true,
  });
  assert.equal(jpeg.mimeType, 'image/jpeg');
  assert.equal(jpeg.strippedMetadataSegments, 2);
  assert.equal(jpeg.pdfFallbackApplied, true);
  // Ensure APP1 (FF E1) and APP13 (FF ED) markers are removed while SOI/SOF0/EOI remain
  assert.equal(jpeg.buffer[0], 0xff);
  assert.equal(jpeg.buffer[1], 0xd8);
  assert.equal(jpeg.buffer.includes(Buffer.from([0xff, 0xe1])), false);
  assert.equal(jpeg.buffer.includes(Buffer.from([0xff, 0xed])), false);
  assert.equal(jpeg.buffer.includes(Buffer.from([0xff, 0xc0])), true);

  // Reject spoofed/invalid payload
  await assert.rejects(
    () => normalizeUploadedImageBuffer(Buffer.from('not-an-image-payload'), { declaredMime: 'image/webp' }),
    /Unsupported or invalid image payload/i,
  );
});
