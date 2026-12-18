import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server.browser';
import { QRCodeSVG } from 'qrcode.react';
import { Race, RaceBibCustomField, RunnerProfile } from '../types';
import { raceBibCustomFieldText, raceBibNameLines, resolveRaceBibTemplate } from './raceBib';
import { isUnnamedFreeSlot } from './raceEntry';
import { ensureRaceBibCustomFont, raceBibFontFamily } from './raceBibFont';

interface PrintableRaceBib {
  runner: RunnerProfile;
  runnerName: string;
}

function safeFilename(value: string): string {
  return value.trim().replace(/[^a-zA-Z0-9_-]/g, '_').replace(/_+/g, '_') || 'RacePulsePH';
}

function raceBibQrImage(value: string, size: number): Promise<HTMLImageElement> {
  // Reuse the same QR implementation used throughout the runner and staff
  // dashboards. Rendering it to SVG first keeps the printed code sharp even
  // when a bib is generated at high resolution for borderless A4 printing.
  const svg = renderToStaticMarkup(React.createElement(QRCodeSVG, {
    value,
    size,
    level: 'M',
    includeMargin: true,
    bgColor: '#FFFFFF',
    fgColor: '#000000',
  }));
  // Some mobile browsers are strict with percent-encoded SVG data URLs when
  // they are subsequently drawn to Canvas. Base64 keeps the QR image portable
  // across Chrome, Safari, and the in-app WebView used by staff devices.
  // renderToStaticMarkup omits the XML namespace because React normally
  // inserts the SVG straight into the DOM. A standalone SVG image needs it,
  // otherwise Safari/Chrome may reject it when Canvas tries to decode it.
  const standaloneSvg = svg.replace(/^<svg\b/, '<svg xmlns="http://www.w3.org/2000/svg"');
  const bytes = new TextEncoder().encode(standaloneSvg);
  let binary = '';
  bytes.forEach((byte) => { binary += String.fromCharCode(byte); });
  return loadImage(`data:image/svg+xml;base64,${btoa(binary)}`, 'race bib QR code');
}

async function loadImage(source: string, label = 'race bib template'): Promise<HTMLImageElement> {
  // A Storage download URL is cross-origin. Fetch it first and render the
  // resulting local blob URL instead, so Canvas can safely include it in the
  // printable PDF even when a browser is strict about cross-origin images.
  let objectUrl: string | null = null;
  let imageSource = source;
  if (!source.startsWith('data:') && !source.startsWith('blob:')) {
    const response = await fetch(source);
    if (!response.ok) throw new Error(`Unable to download the race bib template (HTTP ${response.status}).`);
    objectUrl = URL.createObjectURL(await response.blob());
    imageSource = objectUrl;
  }

  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => {
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      resolve(image);
    };
    image.onerror = () => {
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      reject(new Error(`Unable to load the ${label}.`));
    };
    image.src = imageSource;
  });
}

function drawFittedText(
  ctx: CanvasRenderingContext2D,
  text: string,
  width: number,
  height: number,
  xPercent: number,
  yPercent: number,
  sizePercent: number,
  color: string,
  strokeColor: string,
  strokeWidthPercent: number,
  fontFamily: string,
  shadowEnabled = true,
): void {
  let fontSize = Math.max(12, (width * sizePercent) / 100);
  const maxWidth = width * 0.9;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  do {
    ctx.font = `900 ${fontSize}px ${fontFamily}`;
    if (ctx.measureText(text).width <= maxWidth || fontSize <= 12) break;
    fontSize -= 1;
  } while (fontSize > 12);

  const x = Math.min(width * 0.95, Math.max(width * 0.05, (width * xPercent) / 100));
  const safeHalfHeight = fontSize * 0.62;
  const y = Math.min(height - safeHalfHeight - 6, Math.max(safeHalfHeight + 6, (height * yPercent) / 100));
  const strokeWidth = Math.max(0, (width * strokeWidthPercent) / 100);
  if (strokeWidth > 0) {
    ctx.lineJoin = 'round';
    ctx.lineWidth = strokeWidth * 2;
    ctx.strokeStyle = strokeColor;
    ctx.strokeText(text, x, y);
  }
  ctx.fillStyle = color;
  if (shadowEnabled) {
    ctx.shadowColor = 'rgba(0, 0, 0, 0.75)';
    ctx.shadowBlur = Math.max(1.5, fontSize * 0.035);
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = Math.max(1, fontSize * 0.025);
  }
  ctx.fillText(text, x, y);
  ctx.shadowColor = 'transparent';
  ctx.shadowBlur = 0;
  ctx.shadowOffsetY = 0;
}

function drawFittedTextLines(
  ctx: CanvasRenderingContext2D,
  lines: string[],
  width: number,
  height: number,
  xPercent: number,
  yPercent: number,
  sizePercent: number,
  color: string,
  strokeColor: string,
  strokeWidthPercent: number,
  fontFamily: string,
  shadowEnabled = true,
): void {
  if (lines.length <= 1) {
    drawFittedText(ctx, lines[0] || '', width, height, xPercent, yPercent, sizePercent, color, strokeColor, strokeWidthPercent, fontFamily, shadowEnabled);
    return;
  }

  const maxWidth = width * 0.9;
  // Reserve generous space around the name block because many templates have
  // inclusions/medal artwork along the lower third of the bib. Five-member
  // Group names must stay clear of that artwork.
  const maxBlockHeight = height * 0.18;
  let fontSize = Math.max(12, Math.min((width * sizePercent) / 100, maxBlockHeight / (lines.length * 1.16)));
  do {
    ctx.font = `900 ${fontSize}px ${fontFamily}`;
    if (lines.every((line) => ctx.measureText(line).width <= maxWidth) || fontSize <= 12) break;
    fontSize -= 1;
  } while (fontSize > 12);

  const x = Math.min(width * 0.95, Math.max(width * 0.05, (width * xPercent) / 100));
  const lineHeight = fontSize * 1.16;
  const blockHalfHeight = (lineHeight * (lines.length - 1)) / 2 + fontSize * 0.62;
  const centerY = Math.min(height - blockHalfHeight - 6, Math.max(blockHalfHeight + 6, (height * yPercent) / 100));
  const firstY = centerY - (lineHeight * (lines.length - 1)) / 2;
  const strokeWidth = Math.max(0, (width * strokeWidthPercent) / 100);

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = color;
  if (shadowEnabled) {
    ctx.shadowColor = 'rgba(0, 0, 0, 0.75)';
    ctx.shadowBlur = Math.max(1.5, fontSize * 0.035);
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = Math.max(1, fontSize * 0.025);
  }
  if (strokeWidth > 0) {
    ctx.lineJoin = 'round';
    ctx.lineWidth = strokeWidth * 2;
    ctx.strokeStyle = strokeColor;
  }
  for (const [index, line] of lines.entries()) {
    const y = firstY + lineHeight * index;
    if (strokeWidth > 0) ctx.strokeText(line, x, y);
    ctx.fillText(line, x, y);
  }
  ctx.shadowColor = 'transparent';
  ctx.shadowBlur = 0;
  ctx.shadowOffsetY = 0;
}

function sortByBib(runners: RunnerProfile[]): RunnerProfile[] {
  return [...runners].sort((a, b) => a.bibNumber.localeCompare(b.bibNumber, undefined, { numeric: true, sensitivity: 'base' }));
}

function printableRaceBibs(runners: RunnerProfile[]): PrintableRaceBib[] {
  return sortByBib(runners).flatMap((runner) => {
    // Unnamed free slots are printed as a clean numbered bib ready for late/on-site
    // runners. No placeholder name should appear on the physical bib.
    if (isUnnamedFreeSlot(runner)) return [{ runner, runnerName: '' }];
    const memberNames = raceBibNameLines(runner);
    // A Group has one shared timing chip and bib number, but each person gets
    // a physical identification bib showing their own name. Duo/Trio keep
    // their shared team-name layout unless an organizer requests otherwise.
    if (runner.entryCategory === 'group' && memberNames.length > 1) {
      return memberNames.map((runnerName) => ({ runner, runnerName }));
    }
    return [{ runner, runnerName: runner.fullName }];
  });
}

// Generates two full-bleed personalized bibs per A4 sheet. Each bib fills one
// exact half of a portrait A4, so an organizer can use borderless printing and
// make one straight centre cut after printing.
export async function generateRaceBibsPdf(
  race: Race,
  runners: RunnerProfile[],
  distanceLabel?: string,
  options: { customFields?: RaceBibCustomField[] } = {},
): Promise<number> {
  if (runners.length === 0) return 0;

  await ensureRaceBibCustomFont(race.raceBibCustomFont);
  await document.fonts?.ready;
  const canvas = document.createElement('canvas');
  // 1200 × 800 is crisp for half-A4 printing while keeping large rosters
  // manageable on a timing laptop.
  canvas.width = 1200;
  canvas.height = 800;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas rendering is not supported by this browser.');

  const { jsPDF } = await import('jspdf');
  const pdf = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4', compress: true });
  // A4 portrait is 210 × 297 mm. Full-width, half-page bibs deliberately use
  // the whole page with no PDF footer or outer margin for Epson borderless
  // printing. The 3:2 artwork is scaled very slightly in height to fit the
  // exact half-A4 cut line.
  const bibWidth = 210;
  const bibHeight = 148.5;
  const x = 0;
  const yPositions = [0, 148.5];
  const printableBibs = printableRaceBibs(runners);
  const loadedTemplates = new Map<string, HTMLImageElement>();
  const loadedQrCodes = new Map<string, HTMLImageElement>();

  for (let index = 0; index < printableBibs.length; index += 1) {
    const { runner, runnerName } = printableBibs[index];
    const bibTemplate = resolveRaceBibTemplate(race, runner.distance, runner.entryCategory || 'solo');
    if (!bibTemplate) {
      throw new Error(`No race bib template is configured for ${runner.distance}. Upload a template for that distance or add a default template.`);
    }
    let template = loadedTemplates.get(bibTemplate.image);
    if (!template) {
      template = await loadImage(bibTemplate.image);
      loadedTemplates.set(bibTemplate.image, template);
    }
    if (index > 0 && index % 2 === 0) pdf.addPage();

    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(template, 0, 0, canvas.width, canvas.height);
    const { layout } = bibTemplate;
    drawFittedText(ctx, runner.bibNumber, canvas.width, canvas.height, layout.bibNumberX, layout.bibNumberY, layout.bibNumberSize ?? 12, layout.bibNumberColor ?? '#FFFFFF', layout.bibNumberStrokeColor ?? '#000000', layout.bibNumberStrokeWidth ?? 0, raceBibFontFamily(layout.bibNumberFont, race.raceBibCustomFont, true), layout.bibNumberShadowEnabled !== false);
    if (race.raceBibShowRaffleNumber) {
      drawFittedText(ctx, runner.bibNumber, canvas.width, canvas.height, layout.raffleNumberX ?? 50, layout.raffleNumberY ?? 88, layout.raffleNumberSize ?? 7, layout.raffleNumberColor ?? '#FFFFFF', layout.raffleNumberStrokeColor ?? '#000000', layout.raffleNumberStrokeWidth ?? 0, raceBibFontFamily(layout.raffleNumberFont ?? 'mono', race.raceBibCustomFont, true), layout.raffleNumberShadowEnabled !== false);
    }
    const nameLines = isUnnamedFreeSlot(runner) ? [] : runner.entryCategory === 'group' ? [runnerName] : raceBibNameLines(runner);
    if (nameLines.length > 0) {
      drawFittedTextLines(ctx, nameLines, canvas.width, canvas.height, layout.runnerNameX, layout.runnerNameY, layout.runnerNameSize ?? 5, layout.runnerNameColor ?? '#FFFFFF', layout.runnerNameStrokeColor ?? '#000000', layout.runnerNameStrokeWidth ?? 0, raceBibFontFamily(layout.runnerNameFont, race.raceBibCustomFont, true), layout.runnerNameShadowEnabled !== false);
    }
    if (race.raceBibShowQrCode === true) {
      const qrPayload = `RPCHIPv1|${race.id}|${runner.bibNumber}`;
      let qr = loadedQrCodes.get(qrPayload);
      if (!qr) {
        qr = await raceBibQrImage(qrPayload, 240);
        loadedQrCodes.set(qrPayload, qr);
      }
      const qrSize = Math.min(canvas.width * 0.3, Math.max(canvas.width * 0.06, canvas.width * ((layout.qrCodeSize ?? 14) / 100)));
      const qrX = Math.min(canvas.width - qrSize / 2 - 6, Math.max(qrSize / 2 + 6, canvas.width * ((layout.qrCodeX ?? 90) / 100)));
      const qrY = Math.min(canvas.height - qrSize / 2 - 6, Math.max(qrSize / 2 + 6, canvas.height * ((layout.qrCodeY ?? 84) / 100)));
      // Use a white backing even when the source design is dark or busy;
      // camera scanners need a quiet zone around every QR module.
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(qrX - qrSize / 2, qrY - qrSize / 2, qrSize, qrSize);
      ctx.drawImage(qr, qrX - qrSize / 2, qrY - qrSize / 2, qrSize, qrSize);
    }
    for (const field of options.customFields || []) {
      const text = raceBibCustomFieldText(runner.raceBibCustomValues?.[field.id] || '');
      if (!text) continue;
      drawFittedText(
        ctx,
        text,
        canvas.width,
        canvas.height,
        field.x,
        field.y,
        field.size,
        field.color,
        field.strokeColor,
        field.strokeWidth,
        raceBibFontFamily(field.font, race.raceBibCustomFont, true),
        field.shadowEnabled,
      );
    }

    const pageSlot = index % 2;
    pdf.addImage(canvas.toDataURL('image/jpeg', 0.9), 'JPEG', x, yPositions[pageSlot], bibWidth, bibHeight, `bib-${index}`, 'FAST');

    // Let the browser repaint periodically when making a large 500+ bib file.
    if (index > 0 && index % 8 === 0) await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
  }

  const scope = distanceLabel ? safeFilename(distanceLabel) : 'All';
  pdf.save(`${safeFilename(race.name)}_${scope}_Race_Bibs_A4.pdf`);
  return printableBibs.length;
}
