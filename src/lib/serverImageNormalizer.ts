export type SupportedUploadImageMime = 'image/webp' | 'image/avif' | 'image/png' | 'image/jpeg';

export interface NormalizeUploadedImageOptions {
  declaredMime?: string;
  maxBytes?: number;
  forPdfCertificate?: boolean;
}

export interface NormalizedImageResult {
  buffer: Buffer;
  mimeType: SupportedUploadImageMime;
  originalBytes: number;
  normalizedBytes: number;
  skippedRecompression: boolean;
  strippedMetadataSegments: number;
  pdfFallbackApplied: boolean;
}

const DEFAULT_MAX_UPLOAD_IMAGE_BYTES = 5 * 1024 * 1024;

export function sniffImageMimeFromBuffer(buf: Buffer): SupportedUploadImageMime | null {
  if (!Buffer.isBuffer(buf) || buf.byteLength < 12) return null;

  // WebP: RIFF....WEBP
  if (
    buf.subarray(0, 4).toString('ascii') === 'RIFF'
    && buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf[0] === 0x89
    && buf[1] === 0x50
    && buf[2] === 0x4e
    && buf[3] === 0x47
    && buf[4] === 0x0d
    && buf[5] === 0x0a
    && buf[6] === 0x1a
    && buf[7] === 0x0a
  ) {
    return 'image/png';
  }

  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }

  // AVIF: ISO BMFF ....ftypavif or ....ftypavis
  if (buf.subarray(4, 8).toString('ascii') === 'ftyp') {
    const brand = buf.subarray(8, 12).toString('ascii');
    if (brand === 'avif' || brand === 'avis') {
      return 'image/avif';
    }
  }

  return null;
}

/**
 * Strips EXIF/GPS (APP1) and IPTC/Photoshop (APP13) metadata segments from a JPEG stream
 * while keeping image frames (SOF/DHT/DQT/SOS) intact.
 */
export function stripJpegMetadataSegments(buf: Buffer): { buffer: Buffer; strippedCount: number } {
  if (buf.byteLength < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) {
    return { buffer: buf, strippedCount: 0 };
  }

  const out: Buffer[] = [buf.subarray(0, 2)];
  let pos = 2;
  let strippedCount = 0;

  while (pos + 1 < buf.byteLength) {
    if (buf[pos] !== 0xff) {
      out.push(buf.subarray(pos));
      break;
    }
    const marker = buf[pos + 1];
    // Start of Scan (FF DA) or End of Image (FF D9): copy remainder verbatim
    if (marker === 0xda || marker === 0xd9) {
      out.push(buf.subarray(pos));
      break;
    }
    // Standalone markers (RST0..RST7, TEM, SOI) have no length field
    if (marker === 0x00 || (marker >= 0xd0 && marker <= 0xd8)) {
      out.push(buf.subarray(pos, pos + 2));
      pos += 2;
      continue;
    }
    if (pos + 3 >= buf.byteLength) {
      out.push(buf.subarray(pos));
      break;
    }
    const segLen = buf.readUInt16BE(pos + 2);
    if (segLen < 2 || pos + 2 + segLen > buf.byteLength) {
      out.push(buf.subarray(pos));
      break;
    }
    // Strip APP1 (0xE1 EXIF/XMP/GPS) and APP13 (0xED IPTC) while keeping APP0/APP2 (ICC) & SOF
    if (marker === 0xe1 || marker === 0xed) {
      strippedCount += 1;
      pos += 2 + segLen;
      continue;
    }
    out.push(buf.subarray(pos, pos + 2 + segLen));
    pos += 2 + segLen;
  }

  return {
    buffer: strippedCount > 0 ? Buffer.concat(out) : buf,
    strippedCount,
  };
}

type SharpLikeFactory = (input: Buffer) => {
  rotate: () => {
    jpeg: (opts: { quality: number; progressive: boolean; mozjpeg: boolean }) => { toBuffer: () => Promise<Buffer> };
    toBuffer: () => Promise<Buffer>;
  };
};

async function tryLoadOptionalSharp(): Promise<SharpLikeFactory | null> {
  try {
    const modName = 'sharp';
    const imported = (await import(modName)) as { default?: SharpLikeFactory };
    return typeof imported?.default === 'function' ? imported.default : null;
  } catch {
    return null;
  }
}

/**
 * Validates image MIME magic bytes, prevents double-compression on already-optimized
 * WebP/AVIF payloads, strips EXIF/GPS metadata, and supports progressive JPEG fallback
 * for legacy PDF certificate exports (using optional `sharp` when present).
 */
export async function normalizeUploadedImageBuffer(
  input: Buffer,
  options: NormalizeUploadedImageOptions = {},
): Promise<NormalizedImageResult> {
  const maxBytes = Math.max(1024, options.maxBytes ?? DEFAULT_MAX_UPLOAD_IMAGE_BYTES);
  if (!Buffer.isBuffer(input) || input.byteLength === 0 || input.byteLength > maxBytes) {
    throw new Error('Image payload is empty or exceeds maximum allowed size.');
  }

  const detectedMime = sniffImageMimeFromBuffer(input);
  if (!detectedMime) {
    throw new Error('Unsupported or invalid image payload.');
  }

  if (options.declaredMime) {
    const normalizedDeclared = options.declaredMime.trim().toLowerCase() === 'image/jpg'
      ? 'image/jpeg'
      : options.declaredMime.trim().toLowerCase();
    if (normalizedDeclared !== detectedMime) {
      throw new Error(`Image MIME mismatch: declared ${normalizedDeclared}, detected ${detectedMime}.`);
    }
  }

  // Skip re-compressing already-optimized WebP/AVIF payloads unless PDF fallback requires JPEG
  if ((detectedMime === 'image/webp' || detectedMime === 'image/avif') && !options.forPdfCertificate) {
    return {
      buffer: input,
      mimeType: detectedMime,
      originalBytes: input.byteLength,
      normalizedBytes: input.byteLength,
      skippedRecompression: true,
      strippedMetadataSegments: 0,
      pdfFallbackApplied: false,
    };
  }

  if (options.forPdfCertificate) {
    const sharpFn = await tryLoadOptionalSharp();
    if (sharpFn) {
      try {
        const jpegBuffer = await sharpFn(input)
          .rotate()
          .jpeg({ quality: 86, progressive: true, mozjpeg: true })
          .toBuffer();
        return {
          buffer: jpegBuffer,
          mimeType: 'image/jpeg',
          originalBytes: input.byteLength,
          normalizedBytes: jpegBuffer.byteLength,
          skippedRecompression: false,
          strippedMetadataSegments: 1,
          pdfFallbackApplied: true,
        };
      } catch {
        // Fall through to pure-Node JPEG/EXIF stripping
      }
    }
  }

  if (detectedMime === 'image/jpeg') {
    const stripped = stripJpegMetadataSegments(input);
    return {
      buffer: stripped.buffer,
      mimeType: 'image/jpeg',
      originalBytes: input.byteLength,
      normalizedBytes: stripped.buffer.byteLength,
      skippedRecompression: true,
      strippedMetadataSegments: stripped.strippedCount,
      pdfFallbackApplied: Boolean(options.forPdfCertificate),
    };
  }

  return {
    buffer: input,
    mimeType: detectedMime,
    originalBytes: input.byteLength,
    normalizedBytes: input.byteLength,
    skippedRecompression: true,
    strippedMetadataSegments: 0,
    pdfFallbackApplied: Boolean(options.forPdfCertificate),
  };
}
