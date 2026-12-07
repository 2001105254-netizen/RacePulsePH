// Crops and downsizes an image client-side before it's embedded directly as a
// base64 data URI on a Firestore doc - keeps documents small with zero extra
// Firebase Storage setup. Crops to fill the exact target width/height (cover
// fit), so callers get a consistent aspect ratio regardless of source photo.
export function resizeImageToDataUrl(file: File, width: number, height: number, quality = 0.82): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Failed to read the selected file.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Failed to load the selected image.'));
      img.onload = () => {
        const targetRatio = width / height;
        const sourceRatio = img.width / img.height;
        let sx = 0;
        let sy = 0;
        let sw = img.width;
        let sh = img.height;
        if (sourceRatio > targetRatio) {
          sw = img.height * targetRatio;
          sx = (img.width - sw) / 2;
        } else {
          sh = img.width / targetRatio;
          sy = (img.height - sh) / 2;
        }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('Image processing is not supported in this browser.'));
          return;
        }
        ctx.drawImage(img, sx, sy, sw, sh, 0, 0, width, height);
        resolve(canvas.toDataURL('image/jpeg', quality));
      };
      img.src = reader.result as string;
    };
    reader.readAsDataURL(file);
  });
}

// Downsizes an image while preserving every edge of the source artwork. Use
// this for kit/shirt designs where cropping a size chart or small print would
// make the preview misleading.
export function resizeImageToDataUrlContain(file: File, maxWidth: number, maxHeight: number, quality = 0.82): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Failed to read the selected file.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Failed to load the selected image.'));
      img.onload = () => {
        const scale = Math.min(maxWidth / img.width, maxHeight / img.height, 1);
        const width = Math.max(1, Math.round(img.width * scale));
        const height = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('Image processing is not supported in this browser.'));
          return;
        }
        ctx.drawImage(img, 0, 0, width, height);
        resolve(canvas.toDataURL('image/jpeg', quality));
      };
      img.src = reader.result as string;
    };
    reader.readAsDataURL(file);
  });
}

const IMAGE_EXTENSION_BY_MIME: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/avif': 'avif',
};

export function imageExtensionForMime(mimeType: string): string {
  return IMAGE_EXTENSION_BY_MIME[mimeType.trim().toLowerCase()] || 'jpg';
}

// Decodes an image data URI directly into a Blob without calling fetch(),
// which avoids CSP connect-src blocks against `data:` URLs on deployed sites.
export function dataUrlToImageBlob(dataUrl: string): Blob {
  const commaIndex = dataUrl.indexOf(',');
  if (!dataUrl.startsWith('data:') || commaIndex === -1) {
    throw new Error('The selected race artwork is not a valid image.');
  }
  const header = dataUrl.slice(5, commaIndex);
  const body = dataUrl.slice(commaIndex + 1);
  const isBase64 = /;base64$/i.test(header);
  const mimeType =
    header.replace(/;base64$/i, '').split(';')[0].trim().toLowerCase() || 'image/jpeg';
  if (!(mimeType in IMAGE_EXTENSION_BY_MIME)) {
    throw new Error('The selected race artwork is not a valid image.');
  }
  let bytes: Uint8Array<ArrayBuffer>;
  if (isBase64) {
    const binary = atob(body.replace(/\s+/g, ''));
    bytes = new Uint8Array(new ArrayBuffer(binary.length));
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
  } else {
    const decoded = new TextEncoder().encode(decodeURIComponent(body));
    bytes = new Uint8Array(new ArrayBuffer(decoded.length));
    bytes.set(decoded);
  }
  return new Blob([bytes], { type: mimeType });
}
