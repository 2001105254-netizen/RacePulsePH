import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type PointerEvent as ReactPointerEvent,
  type WheelEvent as ReactWheelEvent,
} from 'react';
import {
  Archive,
  Camera,
  Check,
  Download,
  FileArchive,
  Frame as FrameIcon,
  ImagePlus,
  Layers,
  Maximize2,
  Minimize2,
  Plus,
  RefreshCw,
  RotateCw,
  Share2,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  computePhotoPlacement,
  createDefaultPhotoAdjust,
  findTransparentWindow,
  hasTransparency,
  knockoutDarkCenter,
  resolveRunnerFramesForRace,
  slugifyFileName,
  sortFramesForRace,
  type FrameWindowRect,
  type PhotoAdjustState,
} from '../../lib/frames/frameCompose';
import {
  deleteFrameTemplate,
  FRAME_MAX_BYTES,
  subscribeFrameTemplates,
  updateFrameTemplate,
  uploadFrameTemplate,
  validateFrameDimensions,
  validateFrameName,
  validateFrameUploadFile,
  type FrameTemplate,
} from '../../lib/frames/frameStore';
import { createStoredZip } from '../../lib/frames/zip';
import { subscribeSharedRaces } from '../../lib/racesStore';
import type { Race } from '../../types';
import DialogSurface from '../ui/DialogSurface';
import { Select } from '../ui/Select';

const MAX_TRAY_PHOTOS = 50;
const MAX_DECODED_EDGE_PX = 2048;
const PREVIEW_MAX_EDGE_PX = 720;

interface TrayPhoto {
  id: string;
  name: string;
  bitmap: ImageBitmap;
  width: number;
  height: number;
  previewUrl: string;
  adjust: PhotoAdjustState;
}

interface ProcessedFrameCacheEntry {
  canvas: HTMLCanvasElement;
  thumbUrl: string;
  width: number;
  height: number;
  window: FrameWindowRect | null;
  tainted: boolean;
}

type ExportSizePreset = '1080' | '2048' | 'native';
type ExportFormat = 'jpeg' | 'png';
type CaptionPosition = 'top' | 'bottom';

export interface FrameStudioProps {
  mode: 'staff' | 'runner';
  uid: string;
  raceId?: string | null;
  initialFrameId?: string | null;
  initialCaption?: string;
  framesOverride?: readonly FrameTemplate[];
}

function loadFrameImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    if (!src.startsWith('data:') && !src.startsWith('blob:')) {
      img.crossOrigin = 'anonymous';
    }
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not load frame image.'));
    img.src = src;
  });
}

async function decodeTrayPhoto(file: File): Promise<TrayPhoto> {
  let bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const maxSide = Math.max(bitmap.width, bitmap.height);
  if (maxSide > MAX_DECODED_EDGE_PX) {
    const scale = MAX_DECODED_EDGE_PX / maxSide;
    const targetW = Math.max(1, Math.round(bitmap.width * scale));
    const targetH = Math.max(1, Math.round(bitmap.height * scale));
    const offscreen = document.createElement('canvas');
    offscreen.width = targetW;
    offscreen.height = targetH;
    const ctx = offscreen.getContext('2d');
    if (ctx) {
      ctx.drawImage(bitmap, 0, 0, targetW, targetH);
      bitmap.close();
      bitmap = await createImageBitmap(offscreen);
    }
  }

  // Lightweight thumbnail for tray UI
  const thumbCanvas = document.createElement('canvas');
  const thumbScale = 144 / Math.max(1, Math.max(bitmap.width, bitmap.height));
  thumbCanvas.width = Math.max(1, Math.round(bitmap.width * thumbScale));
  thumbCanvas.height = Math.max(1, Math.round(bitmap.height * thumbScale));
  const thumbCtx = thumbCanvas.getContext('2d');
  if (thumbCtx) {
    thumbCtx.drawImage(bitmap, 0, 0, thumbCanvas.width, thumbCanvas.height);
  }
  const previewUrl = thumbCanvas.toDataURL('image/jpeg', 0.78);

  return {
    id: `photo_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    name: file.name || 'photo.jpg',
    bitmap,
    width: bitmap.width,
    height: bitmap.height,
    previewUrl,
    adjust: createDefaultPhotoAdjust(),
  };
}

function renderComposition(params: {
  canvas: HTMLCanvasElement;
  outWidth: number;
  outHeight: number;
  frame: ProcessedFrameCacheEntry | null;
  photo: TrayPhoto | null;
  opaqueBackground: boolean;
  captionText: string;
  captionPosition: CaptionPosition;
}): void {
  const {
    canvas,
    outWidth,
    outHeight,
    frame,
    photo,
    opaqueBackground,
    captionText,
    captionPosition,
  } = params;

  if (canvas.width !== outWidth) canvas.width = outWidth;
  if (canvas.height !== outHeight) canvas.height = outHeight;

  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  ctx.clearRect(0, 0, outWidth, outHeight);
  if (opaqueBackground) {
    ctx.fillStyle = '#09090b';
    ctx.fillRect(0, 0, outWidth, outHeight);
  }

  const win = frame?.window ?? null;
  const target = win
    ? {
        x: win.x * outWidth,
        y: win.y * outHeight,
        w: win.w * outWidth,
        h: win.h * outHeight,
      }
    : { x: 0, y: 0, w: outWidth, h: outHeight };

  if (photo) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(target.x, target.y, target.w, target.h);
    ctx.clip();

    const placement = computePhotoPlacement(photo.width, photo.height, target, photo.adjust);
    ctx.translate(placement.cx, placement.cy);
    ctx.rotate(placement.rotationRad);
    ctx.drawImage(
      photo.bitmap,
      -placement.drawW / 2,
      -placement.drawH / 2,
      placement.drawW,
      placement.drawH,
    );
    ctx.restore();
  }

  if (frame) {
    ctx.drawImage(frame.canvas, 0, 0, outWidth, outHeight);
  }

  const trimmedCaption = captionText.trim();
  if (trimmedCaption) {
    const fontSize = Math.max(16, Math.round(outWidth * 0.036));
    ctx.save();
    ctx.font = `600 ${fontSize}px "Plus Jakarta Sans", system-ui, -apple-system, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = captionPosition === 'top' ? 'top' : 'bottom';
    ctx.fillStyle = '#ffffff';
    ctx.shadowColor = 'rgba(0, 0, 0, 0.85)';
    ctx.shadowBlur = Math.max(4, Math.round(fontSize * 0.3));
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = Math.max(1, Math.round(fontSize * 0.08));
    const padY = Math.round(outHeight * 0.04);
    const y = captionPosition === 'top' ? padY : outHeight - padY;
    ctx.fillText(trimmedCaption, outWidth / 2, y, outWidth * 0.86);
    ctx.restore();
  }
}

function canvasToBlob(canvas: HTMLCanvasElement, format: ExportFormat): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const mime = format === 'png' ? 'image/png' : 'image/jpeg';
    const quality = format === 'jpeg' ? 0.92 : undefined;
    try {
      canvas.toBlob(
        (blob) => {
          if (!blob) {
            reject(new Error('Could not export framed image.'));
            return;
          }
          resolve(blob);
        },
        mime,
        quality,
      );
    } catch (err) {
      reject(err);
    }
  });
}

function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function resolveOutputDimensions(
  frameW: number,
  frameH: number,
  preset: ExportSizePreset,
): { outW: number; outH: number } {
  const safeW = Math.max(1, frameW);
  const safeH = Math.max(1, frameH);
  if (preset === 'native') {
    return { outW: safeW, outH: safeH };
  }
  const targetEdge = preset === '2048' ? 2048 : 1080;
  const maxSide = Math.max(safeW, safeH);
  const scale = targetEdge / maxSide;
  return {
    outW: Math.max(1, Math.round(safeW * scale)),
    outH: Math.max(1, Math.round(safeH * scale)),
  };
}

function isSecurityTaintError(err: unknown): boolean {
  if (err instanceof DOMException && err.name === 'SecurityError') return true;
  if (err instanceof Error && /tainted|securityerror|cross-origin/i.test(err.message)) return true;
  return false;
}

export default function FrameStudio({
  mode,
  uid,
  raceId = null,
  initialFrameId = null,
  initialCaption = '',
  framesOverride,
}: FrameStudioProps) {
  const [frames, setFrames] = useState<FrameTemplate[]>(() =>
    framesOverride ? [...framesOverride] : [],
  );
  const [cloudError, setCloudError] = useState<string | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [selectedFrameId, setSelectedFrameId] = useState<string>(
    initialFrameId || 'builtin_asturias_trail_quest',
  );
  const userSelectedFrameRef = useRef(false);

  const [photos, setPhotos] = useState<TrayPhoto[]>([]);
  const [activePhotoId, setActivePhotoId] = useState<string | null>(null);
  const [trayDragOver, setTrayDragOver] = useState(false);

  const [sizePreset, setSizePreset] = useState<ExportSizePreset>('1080');
  const [exportFormat, setExportFormat] = useState<ExportFormat>('jpeg');
  const [captionText, setCaptionText] = useState(() => initialCaption.slice(0, 60));
  const [captionPosition, setCaptionPosition] = useState<CaptionPosition>('bottom');

  const [busyLabel, setBusyLabel] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);

  // Staff upload & edit state
  const [uploadOpen, setUploadOpen] = useState(false);
  const [uploadName, setUploadName] = useState('');
  const [uploadVisibility, setUploadVisibility] = useState<'runners' | 'staff'>('runners');
  const [uploadRaceId, setUploadRaceId] = useState('');
  const [uploadNeedsKnockout, setUploadNeedsKnockout] = useState(false);
  const [uploadKnockoutMode, setUploadKnockoutMode] = useState<'dark' | 'light'>('dark');
  const [uploadThreshold, setUploadThreshold] = useState(40);
  const [uploadFeather, setUploadFeather] = useState(24);
  const [uploadDims, setUploadDims] = useState<{ w: number; h: number } | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploadBusy, setUploadBusy] = useState(false);
  const uploadSourceCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const uploadPreviewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const uploadFileInputRef = useRef<HTMLInputElement | null>(null);

  const [races, setRaces] = useState<Race[]>([]);
  const [staffRaceFilter, setStaffRaceFilter] = useState<string>('all');
  const [editName, setEditName] = useState('');
  const [editRaceId, setEditRaceId] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [manageBusy, setManageBusy] = useState(false);

  const processedFramesRef = useRef<Record<string, ProcessedFrameCacheEntry>>({});
  const [frameCacheVersion, setFrameCacheVersion] = useState(0);
  const [frameLoadError, setFrameLoadError] = useState<string | null>(null);
  const [frameRetrySeq, setFrameRetrySeq] = useState(0);

  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const photoInputRef = useRef<HTMLInputElement | null>(null);
  const cameraPhotoInputRef = useRef<HTMLInputElement | null>(null);
  const activePointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const pinchStateRef = useRef<{ startDistance: number; startZoom: number } | null>(null);
  const dragStateRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    origOffsetX: number;
    origOffsetY: number;
  } | null>(null);

  const photosRef = useRef<TrayPhoto[]>([]);
  photosRef.current = photos;

  useEffect(() => {
    return () => {
      for (const photo of photosRef.current) {
        try {
          photo.bitmap.close();
        } catch {
          // ignore closed bitmaps
        }
      }
    };
  }, []);

  useEffect(() => {
    userSelectedFrameRef.current = false;
  }, [initialFrameId, raceId]);

  useEffect(() => {
    setCloudError(null);
    if (framesOverride) {
      setFrames([...framesOverride]);
      return undefined;
    }
    return subscribeFrameTemplates(
      { audience: mode === 'staff' ? 'staff' : 'runner' },
      (nextFrames) => {
        setFrames(nextFrames);
      },
      (err) => {
        setCloudError(err.message);
      },
    );
  }, [mode, framesOverride]);

  useEffect(() => {
    if (mode !== 'staff') return undefined;
    return subscribeSharedRaces(setRaces);
  }, [mode]);

  const sortedRaces = useMemo(
    () => [...races].sort((a, b) => (b.date || '').localeCompare(a.date || '') || a.name.localeCompare(b.name)),
    [races],
  );

  const raceNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const race of races) {
      map.set(race.id, race.name);
    }
    return map;
  }, [races]);

  const raceAssignOptions = useMemo(
    () => [
      { value: '', label: 'All events / general', sublabel: 'Shown on every race' },
      ...sortedRaces.map((race) => ({
        value: race.id,
        label: race.name,
        sublabel: race.date || undefined,
      })),
    ],
    [sortedRaces],
  );

  const staffFilterOptions = useMemo(
    () => [
      { value: 'all', label: 'All races & general' },
      { value: 'general', label: 'General (all events)' },
      ...sortedRaces.map((race) => ({
        value: race.id,
        label: race.name,
        sublabel: race.date || undefined,
      })),
    ],
    [sortedRaces],
  );

  const visibleFrames = useMemo(() => {
    if (mode === 'runner' && raceId) {
      return resolveRunnerFramesForRace(frames, raceId);
    }
    const filtered = frames.filter((f) => (mode === 'staff' && showArchived ? true : !f.archived));
    if (mode === 'staff' && staffRaceFilter !== 'all') {
      if (staffRaceFilter === 'general') {
        return filtered.filter((f) => f.raceId === null);
      }
      return filtered.filter((f) => f.raceId === staffRaceFilter);
    }
    return sortFramesForRace(filtered, raceId);
  }, [frames, mode, showArchived, raceId, staffRaceFilter]);

  const selectedFrame = useMemo(
    () => visibleFrames.find((f) => f.id === selectedFrameId) || visibleFrames[0] || null,
    [visibleFrames, selectedFrameId],
  );

  useEffect(() => {
    if (visibleFrames.length === 0) return;
    if (!userSelectedFrameRef.current) {
      if (initialFrameId && visibleFrames.some((f) => f.id === initialFrameId)) {
        if (selectedFrameId !== initialFrameId) {
          setSelectedFrameId(initialFrameId);
        }
        return;
      }
      if (raceId) {
        const raceMatch = visibleFrames.find((f) => f.raceId === raceId);
        if (raceMatch) {
          if (selectedFrameId !== raceMatch.id) {
            setSelectedFrameId(raceMatch.id);
          }
          return;
        }
      }
    }
    if (selectedFrame && selectedFrame.id !== selectedFrameId) {
      setSelectedFrameId(selectedFrame.id);
    }
  }, [visibleFrames, initialFrameId, raceId, selectedFrame, selectedFrameId]);

  useEffect(() => {
    setEditName(selectedFrame?.name || '');
    setEditRaceId(selectedFrame?.raceId || '');
    setConfirmDeleteId(null);
  }, [selectedFrame?.id, selectedFrame?.name, selectedFrame?.raceId]);

  useEffect(() => {
    setCaptionText(initialCaption.slice(0, 60));
  }, [initialCaption]);

  // Process & cache selected frame image (and knockout black window if needed)
  useEffect(() => {
    if (!selectedFrame) return;
    setFrameLoadError(null);
    if (processedFramesRef.current[selectedFrame.id]) return;

    let cancelled = false;
    void (async () => {
      try {
        const img = await loadFrameImageElement(selectedFrame.imageUrl);
        if (cancelled) return;
        const w = img.naturalWidth || selectedFrame.width || 1024;
        const h = img.naturalHeight || selectedFrame.height || 1024;
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.drawImage(img, 0, 0, w, h);

        let tainted = false;
        let detectedWindow: FrameWindowRect | null = selectedFrame.window;

        try {
          const imgData = ctx.getImageData(0, 0, w, h);
          if (selectedFrame.knockout) {
            knockoutDarkCenter(
              { data: imgData.data, width: w, height: h },
              {
                threshold: selectedFrame.knockout.threshold,
                feather: selectedFrame.knockout.feather,
              },
            );
            ctx.putImageData(imgData, 0, 0);
          }
          if (!detectedWindow) {
            detectedWindow = findTransparentWindow(imgData.data, w, h);
          }
        } catch {
          tainted = true;
        }

        let thumbUrl = selectedFrame.imageUrl;
        if (!tainted && selectedFrame.knockout) {
          try {
            const thumbCanvas = document.createElement('canvas');
            const thumbScale = 220 / Math.max(1, Math.max(w, h));
            thumbCanvas.width = Math.max(1, Math.round(w * thumbScale));
            thumbCanvas.height = Math.max(1, Math.round(h * thumbScale));
            const tCtx = thumbCanvas.getContext('2d');
            if (tCtx) {
              tCtx.drawImage(canvas, 0, 0, thumbCanvas.width, thumbCanvas.height);
              thumbUrl = thumbCanvas.toDataURL('image/png');
            }
          } catch {
            // Keep original thumbnail URL if preview canvas export fails
          }
        }

        processedFramesRef.current[selectedFrame.id] = {
          canvas,
          thumbUrl,
          width: w,
          height: h,
          window: detectedWindow,
          tainted,
        };
        if (!cancelled) {
          setFrameLoadError(null);
          setFrameCacheVersion((v) => v + 1);
        }
      } catch (err) {
        if (!cancelled) {
          const msg = err instanceof Error ? err.message : 'Unable to load selected frame.';
          setFrameLoadError(msg);
          setActionError(msg);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [selectedFrame, frameRetrySeq]);

  const activeProcessedFrame = useMemo(() => {
    if (!selectedFrame) return null;
    void frameCacheVersion;
    return processedFramesRef.current[selectedFrame.id] || null;
  }, [selectedFrame, frameCacheVersion]);

  const activePhoto = useMemo(
    () => photos.find((p) => p.id === activePhotoId) || photos[0] || null,
    [photos, activePhotoId],
  );

  useEffect(() => {
    if (activePhoto && activePhoto.id !== activePhotoId) {
      setActivePhotoId(activePhoto.id);
    } else if (!activePhoto && activePhotoId !== null) {
      setActivePhotoId(null);
    }
  }, [activePhoto, activePhotoId]);

  // Render preview canvas
  useEffect(() => {
    const canvas = previewCanvasRef.current;
    if (!canvas) return;
    const baseW = activeProcessedFrame?.width || selectedFrame?.width || 1024;
    const baseH = activeProcessedFrame?.height || selectedFrame?.height || 1024;
    const scale = PREVIEW_MAX_EDGE_PX / Math.max(1, Math.max(baseW, baseH));
    const previewW = Math.max(1, Math.round(baseW * scale));
    const previewH = Math.max(1, Math.round(baseH * scale));

    renderComposition({
      canvas,
      outWidth: previewW,
      outHeight: previewH,
      frame: activeProcessedFrame,
      photo: activePhoto,
      opaqueBackground: false,
      captionText,
      captionPosition,
    });
  }, [activeProcessedFrame, activePhoto, selectedFrame, captionText, captionPosition, frameCacheVersion]);

  const addPhotoFiles = useCallback(async (fileList: FileList | File[]) => {
    const files = Array.from(fileList).filter((f) => f.type.startsWith('image/') || /\.(png|jpe?g|webp|gif|avif|heic)$/i.test(f.name));
    if (files.length === 0) return;

    const remainingSlots = Math.max(0, MAX_TRAY_PHOTOS - photosRef.current.length);
    if (remainingSlots === 0) {
      setActionError(`Tray limit reached (${MAX_TRAY_PHOTOS} photos). Remove a photo to add more.`);
      return;
    }

    const slice = files.slice(0, remainingSlots);
    setActionError(null);
    setActionSuccess(null);

    const decoded: TrayPhoto[] = [];
    for (const file of slice) {
      try {
        decoded.push(await decodeTrayPhoto(file));
      } catch {
        // skip unreadable image file
      }
    }
    if (decoded.length === 0) {
      setActionError('Could not decode the selected image files.');
      return;
    }

    setPhotos((prev) => [...prev, ...decoded]);
    setActivePhotoId((prevId) => prevId || decoded[0].id);
    if (files.length > remainingSlots) {
      setActionError(`Added ${decoded.length} photos. Limit is ${MAX_TRAY_PHOTOS} photos per batch.`);
    }
  }, []);

  const removePhoto = (photoId: string) => {
    setPhotos((prev) => {
      const target = prev.find((p) => p.id === photoId);
      if (target) {
        try {
          target.bitmap.close();
        } catch {
          // ignore
        }
      }
      return prev.filter((p) => p.id !== photoId);
    });
  };

  const updateActiveAdjust = useCallback(
    (updater: (prev: PhotoAdjustState) => PhotoAdjustState) => {
      if (!activePhoto) return;
      setPhotos((prev) =>
        prev.map((p) => (p.id === activePhoto.id ? { ...p, adjust: updater(p.adjust) } : p)),
      );
    },
    [activePhoto],
  );

  const handleApplyPlacementToAll = () => {
    if (!activePhoto || photos.length < 2) return;
    const sourceAdjust = { ...activePhoto.adjust };
    setPhotos((prev) => prev.map((p) => ({ ...p, adjust: { ...sourceAdjust } })));
    setActionSuccess(`Applied zoom and fit settings to all ${photos.length} photos.`);
  };

  const handleCanvasPointerDown = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!activePhoto) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    activePointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });

    if (activePointersRef.current.size === 2) {
      const [p1, p2] = Array.from(activePointersRef.current.values());
      const dist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
      pinchStateRef.current = {
        startDistance: Math.max(10, dist),
        startZoom: activePhoto.adjust.zoom,
      };
      dragStateRef.current = null;
      return;
    }

    if (activePointersRef.current.size === 1) {
      dragStateRef.current = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        origOffsetX: activePhoto.adjust.offsetX,
        origOffsetY: activePhoto.adjust.offsetY,
      };
    }
  };

  const handleCanvasPointerMove = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (activePointersRef.current.has(event.pointerId)) {
      activePointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    }

    if (activePointersRef.current.size === 2 && pinchStateRef.current) {
      const [p1, p2] = Array.from(activePointersRef.current.values());
      const dist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
      const scaleFactor = dist / pinchStateRef.current.startDistance;
      const nextZoom = Math.max(1, Math.min(5, Number((pinchStateRef.current.startZoom * scaleFactor).toFixed(2))));
      updateActiveAdjust((prev) => ({ ...prev, zoom: nextZoom }));
      return;
    }

    const drag = dragStateRef.current;
    if (!drag || drag.pointerId !== event.pointerId || !previewCanvasRef.current) return;
    const rect = previewCanvasRef.current.getBoundingClientRect();
    const winW = (activeProcessedFrame?.window?.w ?? 1) * Math.max(1, rect.width);
    const winH = (activeProcessedFrame?.window?.h ?? 1) * Math.max(1, rect.height);
    const dx = (event.clientX - drag.startX) / winW;
    const dy = (event.clientY - drag.startY) / winH;
    updateActiveAdjust((prev) => ({
      ...prev,
      offsetX: Math.max(-1, Math.min(1, drag.origOffsetX + dx)),
      offsetY: Math.max(-1, Math.min(1, drag.origOffsetY + dy)),
    }));
  };

  const handleCanvasPointerUp = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    activePointersRef.current.delete(event.pointerId);
    if (activePointersRef.current.size < 2) {
      pinchStateRef.current = null;
    }
    if (dragStateRef.current?.pointerId === event.pointerId) {
      dragStateRef.current = null;
    }
  };

  const handleCanvasWheel = (event: ReactWheelEvent<HTMLCanvasElement>) => {
    if (!activePhoto) return;
    event.preventDefault();
    const delta = event.deltaY < 0 ? 0.12 : -0.12;
    updateActiveAdjust((prev) => ({
      ...prev,
      zoom: Math.max(1, Math.min(5, Number((prev.zoom + delta).toFixed(2)))),
    }));
  };

  const renderSingleExportBlob = async (
    targetPhoto: TrayPhoto,
    offscreen: HTMLCanvasElement,
  ): Promise<{ blob: Blob; filename: string }> => {
    if (!selectedFrame || !activeProcessedFrame) {
      throw new Error('Select a frame before exporting.');
    }
    if (activeProcessedFrame.tainted) {
      throw new Error("This frame's image host blocks exporting. Re-upload the frame.");
    }
    const { outW, outH } = resolveOutputDimensions(
      activeProcessedFrame.width,
      activeProcessedFrame.height,
      sizePreset,
    );
    renderComposition({
      canvas: offscreen,
      outWidth: outW,
      outHeight: outH,
      frame: activeProcessedFrame,
      photo: targetPhoto,
      opaqueBackground: exportFormat === 'jpeg',
      captionText,
      captionPosition,
    });
    const blob = await canvasToBlob(offscreen, exportFormat);
    const ext = exportFormat === 'png' ? 'png' : 'jpg';
    const index = Math.max(0, photos.findIndex((p) => p.id === targetPhoto.id));
    const filename = `${slugifyFileName(selectedFrame.name)}-${String(index + 1).padStart(2, '0')}-${slugifyFileName(targetPhoto.name)}.${ext}`;
    return { blob, filename };
  };

  const handleDownloadSingle = async () => {
    if (!activePhoto || busyLabel) return;
    setActionError(null);
    setActionSuccess(null);
    setBusyLabel('Preparing photo...');
    try {
      const offscreen = document.createElement('canvas');
      const { blob, filename } = await renderSingleExportBlob(activePhoto, offscreen);
      triggerDownload(blob, filename);
      setActionSuccess(`Downloaded ${filename}.`);
    } catch (err) {
      setActionError(
        isSecurityTaintError(err)
          ? "This frame's image host blocks exporting. Re-upload the frame."
          : err instanceof Error
            ? err.message
            : 'Export failed.',
      );
    } finally {
      setBusyLabel(null);
    }
  };

  const handleDownloadAllZip = async () => {
    if (photos.length === 0 || !selectedFrame || busyLabel) return;
    setActionError(null);
    setActionSuccess(null);
    try {
      const offscreen = document.createElement('canvas');
      const entries: Array<{ name: string; data: Uint8Array }> = [];
      for (let i = 0; i < photos.length; i += 1) {
        setBusyLabel(`Framing ${i + 1} of ${photos.length}`);
        // Yield a frame so progress text paints cleanly on large batches
        await new Promise((r) => window.setTimeout(r, 0));
        const { blob, filename } = await renderSingleExportBlob(photos[i], offscreen);
        const buf = new Uint8Array(await blob.arrayBuffer());
        entries.push({ name: filename, data: buf });
      }
      const zipBytes = createStoredZip(entries);
      const zipBlob = new Blob([zipBytes.buffer as ArrayBuffer], { type: 'application/zip' });
      const zipName = `${slugifyFileName(selectedFrame.name)}-framed.zip`;
      triggerDownload(zipBlob, zipName);
      setActionSuccess(`Downloaded ${entries.length} framed photos in ${zipName}.`);
    } catch (err) {
      setActionError(
        isSecurityTaintError(err)
          ? "This frame's image host blocks exporting. Re-upload the frame."
          : err instanceof Error
            ? err.message
            : 'Batch ZIP export failed.',
      );
    } finally {
      setBusyLabel(null);
    }
  };

  const canWebShareFiles = useMemo(() => {
    if (typeof navigator === 'undefined' || typeof navigator.canShare !== 'function') return false;
    try {
      return navigator.canShare({ files: [new File(['x'], 'check.jpg', { type: 'image/jpeg' })] });
    } catch {
      return false;
    }
  }, []);

  const handleShareSingle = async () => {
    if (!activePhoto || !selectedFrame || busyLabel) return;
    setActionError(null);
    setActionSuccess(null);
    setBusyLabel('Preparing share file...');
    try {
      const offscreen = document.createElement('canvas');
      const { blob, filename } = await renderSingleExportBlob(activePhoto, offscreen);
      const file = new File([blob], filename, { type: blob.type });
      if (!navigator.canShare?.({ files: [file] })) {
        triggerDownload(blob, filename);
        setActionSuccess(`Saved ${filename} for sharing.`);
        return;
      }
      await navigator.share({ files: [file], title: selectedFrame.name });
      setActionSuccess('Shared framed photo.');
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      setActionError(
        isSecurityTaintError(err)
          ? "This frame's image host blocks exporting. Re-upload the frame."
          : err instanceof Error
            ? err.message
            : 'Share failed.',
      );
    } finally {
      setBusyLabel(null);
    }
  };

  // Staff upload preview rendering
  const renderUploadPreview = useCallback(
    (needsKnockout: boolean, knockoutMode: 'dark' | 'light', threshold: number, feather: number) => {
      const srcCanvas = uploadSourceCanvasRef.current;
      const previewCanvas = uploadPreviewCanvasRef.current;
      if (!srcCanvas || !previewCanvas) return;
      const w = srcCanvas.width;
      const h = srcCanvas.height;
      previewCanvas.width = w;
      previewCanvas.height = h;
      const pCtx = previewCanvas.getContext('2d');
      const sCtx = srcCanvas.getContext('2d');
      if (!pCtx || !sCtx) return;

      const imgData = sCtx.getImageData(0, 0, w, h);
      if (needsKnockout) {
        knockoutDarkCenter(
          { data: imgData.data, width: w, height: h },
          { mode: knockoutMode, threshold, feather },
        );
      }
      pCtx.putImageData(imgData, 0, 0);
    },
    [],
  );

  useEffect(() => {
    if (!uploadOpen || !uploadDims) return;
    renderUploadPreview(uploadNeedsKnockout, uploadKnockoutMode, uploadThreshold, uploadFeather);
  }, [uploadOpen, uploadDims, uploadNeedsKnockout, uploadKnockoutMode, uploadThreshold, uploadFeather, renderUploadPreview]);

  const handleSelectFrameFile = async (file: File | null) => {
    if (!file) return;
    setUploadError(null);
    const fileCheck = validateFrameUploadFile(file);
    if (!fileCheck.ok) {
      setUploadError(fileCheck.error);
      return;
    }
    try {
      const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
      const dimCheck = validateFrameDimensions(bmp.width, bmp.height);
      if (!dimCheck.ok) {
        bmp.close();
        setUploadError(dimCheck.error);
        return;
      }
      const srcCanvas = document.createElement('canvas');
      srcCanvas.width = bmp.width;
      srcCanvas.height = bmp.height;
      const sCtx = srcCanvas.getContext('2d');
      if (!sCtx) {
        bmp.close();
        setUploadError('Canvas 2D context is unavailable.');
        return;
      }
      sCtx.drawImage(bmp, 0, 0);
      bmp.close();

      const imgData = sCtx.getImageData(0, 0, srcCanvas.width, srcCanvas.height);
      const transparent = hasTransparency(imgData.data);
      // Inspect center pixel brightness to suggest dark vs light cutout automatically.
      const centerOff = (Math.floor(srcCanvas.height / 2) * srcCanvas.width + Math.floor(srcCanvas.width / 2)) * 4;
      const centerLuma = 0.2126 * imgData.data[centerOff] + 0.7152 * imgData.data[centerOff + 1] + 0.0722 * imgData.data[centerOff + 2];
      const suggestedMode: 'dark' | 'light' = centerLuma > 180 ? 'light' : 'dark';
      uploadSourceCanvasRef.current = srcCanvas;
      setUploadDims({ w: srcCanvas.width, h: srcCanvas.height });
      setUploadNeedsKnockout(!transparent);
      setUploadKnockoutMode(suggestedMode);
      setUploadThreshold(suggestedMode === 'light' ? 215 : 40);
      if (!uploadName.trim()) {
        setUploadName(file.name.replace(/\.[a-z0-9]+$/i, '').slice(0, 80));
      }
    } catch {
      setUploadError('Could not decode selected frame file.');
    }
  };

  const handleSaveUploadedFrame = async () => {
    if (!uploadPreviewCanvasRef.current || !uploadDims || uploadBusy) return;
    const nameCheck = validateFrameName(uploadName);
    if (!nameCheck.ok) {
      setUploadError(nameCheck.error);
      return;
    }
    setUploadError(null);
    setUploadBusy(true);
    try {
      const previewCanvas = uploadPreviewCanvasRef.current;
      const pCtx = previewCanvas.getContext('2d');
      const win = pCtx
        ? findTransparentWindow(
            pCtx.getImageData(0, 0, previewCanvas.width, previewCanvas.height).data,
            previewCanvas.width,
            previewCanvas.height,
          )
        : null;

      let exportWidth = uploadDims.w;
      let exportHeight = uploadDims.h;
      let blob = await canvasToBlob(previewCanvas, 'png');
      // If full-resolution PNG exceeds Storage 8 MB limit, re-encode as transparent WebP or downscaled PNG.
      if (blob.size >= FRAME_MAX_BYTES) {
        const webpBlob = await new Promise<Blob | null>((resolve) =>
          previewCanvas.toBlob((b) => resolve(b), 'image/webp', 0.92),
        );
        if (webpBlob && webpBlob.size < FRAME_MAX_BYTES) {
          blob = webpBlob;
        } else {
          const maxSide = Math.max(uploadDims.w, uploadDims.h);
          const scale = Math.min(1, 2048 / maxSide);
          const scaledCanvas = document.createElement('canvas');
          scaledCanvas.width = Math.max(600, Math.round(uploadDims.w * scale));
          scaledCanvas.height = Math.max(600, Math.round(uploadDims.h * scale));
          const scCtx = scaledCanvas.getContext('2d');
          if (scCtx) {
            scCtx.drawImage(previewCanvas, 0, 0, scaledCanvas.width, scaledCanvas.height);
            blob = await canvasToBlob(scaledCanvas, 'png');
            exportWidth = scaledCanvas.width;
            exportHeight = scaledCanvas.height;
          }
        }
      }

      const created = await uploadFrameTemplate({
        uid,
        blob,
        name: nameCheck.value,
        raceId: uploadRaceId || null,
        visibility: uploadVisibility,
        width: exportWidth,
        height: exportHeight,
        window: win,
      });
      setSelectedFrameId(created.id);
      setUploadOpen(false);
      setUploadName('');
      setUploadRaceId('');
      setUploadDims(null);
      uploadSourceCanvasRef.current = null;
      setActionSuccess(`Uploaded frame "${created.name}".`);
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Frame upload failed.');
    } finally {
      setUploadBusy(false);
    }
  };

  const handleSaveCustomMeta = async (patch: Partial<Pick<FrameTemplate, 'name' | 'visibility' | 'raceId' | 'archived'>>) => {
    if (!selectedFrame || manageBusy) return;
    setManageBusy(true);
    setActionError(null);
    setActionSuccess(null);
    try {
      await updateFrameTemplate(
        selectedFrame.id,
        patch,
        selectedFrame.builtIn ? { builtInFrame: selectedFrame, uid } : undefined,
      );
      if (patch.raceId !== undefined) {
        const assignedLabel = patch.raceId ? (raceNameById.get(patch.raceId) || 'selected race') : 'All events / general';
        setActionSuccess(`Assigned "${selectedFrame.name}" to ${assignedLabel}.`);
      } else {
        setActionSuccess('Updated frame settings.');
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not update frame.');
    } finally {
      setManageBusy(false);
    }
  };

  const handleDeleteCustomFrame = async () => {
    if (!selectedFrame || selectedFrame.builtIn || manageBusy) return;
    setManageBusy(true);
    setActionError(null);
    try {
      const removedName = selectedFrame.name;
      await deleteFrameTemplate(selectedFrame);
      delete processedFramesRef.current[selectedFrame.id];
      setConfirmDeleteId(null);
      setActionSuccess(`Deleted frame "${removedName}".`);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not delete frame.');
    } finally {
      setManageBusy(false);
    }
  };

  const handleDropOnTray = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setTrayDragOver(false);
    if (event.dataTransfer.files?.length) {
      void addPhotoFiles(event.dataTransfer.files);
    }
  };

  const frameAspectStyle = useMemo(() => {
    const w = activeProcessedFrame?.width || selectedFrame?.width || 1024;
    const h = activeProcessedFrame?.height || selectedFrame?.height || 1024;
    return { aspectRatio: `${w} / ${h}` };
  }, [activeProcessedFrame, selectedFrame]);

  const checkerboardBgStyle = {
    backgroundImage:
      'linear-gradient(45deg, rgba(128,128,128,0.14) 25%, transparent 25%), linear-gradient(-45deg, rgba(128,128,128,0.14) 25%, transparent 25%), linear-gradient(45deg, transparent 75%, rgba(128,128,128,0.14) 75%), linear-gradient(-45deg, transparent 75%, rgba(128,128,128,0.14) 75%)',
    backgroundSize: '16px 16px',
    backgroundPosition: '0 0, 0 8px, 8px -8px, -8px 0',
  };

  return (
    <div className="space-y-4">
      {/* Frame Library Bar */}
      <section className="rounded-2xl border border-[var(--border-default)] bg-[var(--surface-card)] p-3 sm:p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">Frame Templates</h2>
            <p className="text-xs text-[var(--text-secondary)]">
              Pick a race frame to overlay on one photo or a full batch.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {mode === 'staff' && (
              <div className="w-full sm:w-56">
                <Select
                  value={staffRaceFilter}
                  onChange={setStaffRaceFilter}
                  ariaLabel="Filter frames by race"
                  surface="inset"
                  size="sm"
                  searchable={staffFilterOptions.length >= 6}
                  searchPlaceholder="Filter races..."
                  triggerClassName="min-h-11 text-xs"
                  options={staffFilterOptions}
                />
              </div>
            )}
            {mode === 'staff' && (
              <label className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] px-3 text-xs font-semibold text-[var(--text-primary)] cursor-pointer">
                <input
                  type="checkbox"
                  checked={showArchived}
                  onChange={(e) => setShowArchived(e.target.checked)}
                  className="accent-red-600"
                />
                <span>Show archived</span>
              </label>
            )}
            {mode === 'staff' && (
              <button
                type="button"
                onClick={() => {
                  setUploadError(null);
                  setUploadRaceId(
                    staffRaceFilter !== 'all' && staffRaceFilter !== 'general' ? staffRaceFilter : '',
                  );
                  setUploadOpen(true);
                }}
                className="min-h-11 inline-flex items-center gap-1.5 rounded-xl bg-red-700 px-3.5 text-xs font-semibold text-white hover:bg-red-600"
              >
                <Upload className="w-4 h-4" aria-hidden="true" />
                <span>Upload frame</span>
              </button>
            )}
          </div>
        </div>

        {visibleFrames.length === 0 ? (
          <div className="rounded-xl border border-dashed border-[var(--border-default)] bg-[var(--surface-inset)] px-4 py-6 text-center space-y-2">
            <p className="text-xs font-semibold text-[var(--text-primary)]">
              No frames assigned to this filter yet.
            </p>
            <p className="text-xs text-[var(--text-secondary)]">
              Upload a new frame for this race or clear the race filter to assign an existing frame.
            </p>
            {mode === 'staff' && (
              <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    setUploadError(null);
                    setUploadRaceId(
                      staffRaceFilter !== 'all' && staffRaceFilter !== 'general' ? staffRaceFilter : '',
                    );
                    setUploadOpen(true);
                  }}
                  className="min-h-11 inline-flex items-center gap-1.5 rounded-xl bg-red-700 px-3.5 text-xs font-semibold text-white hover:bg-red-600"
                >
                  <Upload className="w-4 h-4" aria-hidden="true" />
                  <span>Upload frame for this race</span>
                </button>
                <button
                  type="button"
                  onClick={() => setStaffRaceFilter('all')}
                  className="min-h-11 rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] px-3.5 text-xs font-semibold text-[var(--text-primary)] hover:border-red-600/50"
                >
                  Show all frames
                </button>
              </div>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-2.5">
            {visibleFrames.map((frame) => {
              const active = selectedFrame?.id === frame.id;
              const assignedRaceLabel = frame.raceId ? (raceNameById.get(frame.raceId) || 'Specific race') : 'All events';
              return (
                <button
                  key={frame.id}
                  type="button"
                  onClick={() => {
                    userSelectedFrameRef.current = true;
                    setSelectedFrameId(frame.id);
                  }}
                  className={`group rounded-xl border p-2 text-left transition-colors ${
                    active
                      ? 'border-red-600 bg-red-600/10'
                      : 'border-[var(--border-default)] bg-[var(--surface-inset)] hover:border-red-600/50'
                  }`}
                >
                  <div
                    className="w-full aspect-square rounded-lg overflow-hidden border border-[var(--border-subtle)] flex items-center justify-center"
                    style={checkerboardBgStyle}
                  >
                    <img
                      src={processedFramesRef.current[frame.id]?.thumbUrl || frame.imageUrl}
                      alt={frame.name}
                      className="w-full h-full object-contain"
                      loading="lazy"
                    />
                  </div>
                  <p className="mt-1.5 truncate text-xs font-semibold text-[var(--text-primary)]">
                    {frame.name}
                  </p>
                  <div className="mt-0.5 flex items-center justify-between gap-1 text-[11px] text-[var(--text-secondary)]">
                    <span>{frame.builtIn ? 'Built-in' : frame.visibility === 'runners' ? 'Runners' : 'Staff'}</span>
                    {raceId && frame.raceId === raceId ? (
                      <span className="font-semibold text-red-700 dark:text-red-400">This race</span>
                    ) : frame.archived ? (
                      <span className="text-amber-600 dark:text-amber-400">Archived</span>
                    ) : null}
                  </div>
                  {mode === 'staff' && (
                    <p
                      title={assignedRaceLabel}
                      className={`mt-1 truncate text-[11px] font-semibold ${
                        frame.raceId ? 'text-red-700 dark:text-red-400' : 'text-[var(--text-secondary)]'
                      }`}
                    >
                      {assignedRaceLabel}
                    </p>
                  )}
                </button>
              );
            })}
          </div>
        )}

        {cloudError && (
          <p role="status" className="text-xs text-[var(--text-secondary)]">
            Showing built-in frames only ({cloudError}).
          </p>
        )}

        {mode === 'staff' && selectedFrame && (
          <div className="space-y-2.5 border-t border-[var(--border-subtle)] pt-3">
            <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_minmax(240px,320px)] gap-2.5 items-end">
              <div className="flex flex-wrap items-end gap-2">
                <label className="flex-1 min-w-[180px] space-y-1 text-xs">
                  <span className="block font-semibold text-[var(--text-secondary)]">Frame name</span>
                  <input
                    type="text"
                    value={editName}
                    maxLength={80}
                    onChange={(e) => setEditName(e.target.value)}
                    aria-label="Frame name"
                    className="min-h-11 w-full rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] px-3 text-xs text-[var(--text-primary)]"
                  />
                </label>
                <button
                  type="button"
                  disabled={manageBusy || editName.trim() === selectedFrame.name}
                  onClick={() => void handleSaveCustomMeta({ name: editName })}
                  className="min-h-11 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] px-3 text-xs font-semibold text-[var(--text-primary)] hover:border-red-600/50 disabled:opacity-45"
                >
                  Rename
                </button>
              </div>

              <div className="space-y-1 text-xs">
                <label
                  htmlFor="frame-assigned-race-select"
                  className="block font-semibold text-[var(--text-secondary)]"
                >
                  Assigned race
                </label>
                <Select
                  id="frame-assigned-race-select"
                  value={editRaceId}
                  disabled={manageBusy}
                  ariaLabel="Assigned race"
                  searchable={raceAssignOptions.length >= 6}
                  searchPlaceholder="Search races..."
                  surface="inset"
                  size="sm"
                  triggerClassName="min-h-11 text-xs"
                  onChange={(nextRaceId) => {
                    setEditRaceId(nextRaceId);
                    void handleSaveCustomMeta({ raceId: nextRaceId || null });
                  }}
                  options={raceAssignOptions}
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs text-[var(--text-secondary)]">
                {selectedFrame.raceId ? (
                  <>
                    Assigned exclusively to{' '}
                    <span className="font-semibold text-[var(--text-primary)]">
                      {raceNameById.get(selectedFrame.raceId) || 'the selected race'}
                    </span>
                    . Hidden on other races.
                  </>
                ) : (
                  'Shown across all races whenever runner visibility is enabled.'
                )}
              </p>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={manageBusy}
                  onClick={() =>
                    void handleSaveCustomMeta({
                      visibility: selectedFrame.visibility === 'runners' ? 'staff' : 'runners',
                    })
                  }
                  className="min-h-11 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] px-3 text-xs font-semibold text-[var(--text-primary)] hover:border-red-600/50 disabled:opacity-45"
                >
                  {selectedFrame.visibility === 'runners' ? 'Hide from runners' : 'Show to runners'}
                </button>
                <button
                  type="button"
                  disabled={manageBusy}
                  onClick={() => void handleSaveCustomMeta({ archived: !selectedFrame.archived })}
                  className="min-h-11 inline-flex items-center gap-1.5 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] px-3 text-xs font-semibold text-[var(--text-primary)] hover:border-red-600/50 disabled:opacity-45"
                >
                  <Archive className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>{selectedFrame.archived ? 'Restore' : 'Archive'}</span>
                </button>
                {!selectedFrame.builtIn && (
                  confirmDeleteId === selectedFrame.id ? (
                    <div className="inline-flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={manageBusy}
                        onClick={() => void handleDeleteCustomFrame()}
                        className="min-h-11 inline-flex items-center gap-1.5 rounded-xl bg-red-700 hover:bg-red-600 px-3 text-xs font-semibold text-white disabled:opacity-45"
                      >
                        <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>Confirm delete</span>
                      </button>
                      <button
                        type="button"
                        disabled={manageBusy}
                        onClick={() => setConfirmDeleteId(null)}
                        className="min-h-11 rounded-xl border border-[var(--border-default)] px-3 text-xs font-semibold text-[var(--text-secondary)]"
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      disabled={manageBusy}
                      onClick={() => setConfirmDeleteId(selectedFrame.id)}
                      className="min-h-11 inline-flex items-center gap-1.5 rounded-xl border border-red-600/35 bg-red-600/10 px-3 text-xs font-semibold text-red-700 dark:text-red-300 hover:bg-red-700 hover:text-white disabled:opacity-45 transition-colors"
                    >
                      <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Delete</span>
                    </button>
                  )
                )}
              </div>
            </div>
          </div>
        )}
      </section>

      {/* Main Editor + Controls */}
      <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)] gap-4">
        {/* Preview Stage */}
        <section className="rounded-2xl border border-[var(--border-default)] bg-[var(--surface-card)] p-3 sm:p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">Preview Stage</h2>
            <span className="font-mono text-xs text-[var(--text-secondary)]">
              {selectedFrame ? `${selectedFrame.width}x${selectedFrame.height}` : ''}
            </span>
          </div>

          <div
            className="relative w-full max-w-[540px] mx-auto rounded-xl overflow-hidden border border-[var(--border-default)]"
            style={{ ...frameAspectStyle, ...checkerboardBgStyle }}
          >
            <canvas
              ref={previewCanvasRef}
              onPointerDown={handleCanvasPointerDown}
              onPointerMove={handleCanvasPointerMove}
              onPointerUp={handleCanvasPointerUp}
              onPointerCancel={handleCanvasPointerUp}
              onWheel={handleCanvasWheel}
              className="w-full h-full block cursor-grab active:cursor-grabbing"
              style={{ touchAction: 'none' }}
            />
            {frameLoadError && (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-zinc-950/80 p-4 text-center">
                <p className="text-xs font-semibold text-white">{frameLoadError}</p>
                <button
                  type="button"
                  onClick={() => {
                    if (selectedFrame) delete processedFramesRef.current[selectedFrame.id];
                    setFrameLoadError(null);
                    setActionError(null);
                    setFrameRetrySeq((seq) => seq + 1);
                  }}
                  className="min-h-11 inline-flex items-center gap-1.5 rounded-xl bg-red-700 hover:bg-red-600 px-3.5 text-xs font-semibold text-white"
                >
                  <RefreshCw className="w-4 h-4" aria-hidden="true" />
                  <span>Retry frame</span>
                </button>
              </div>
            )}
            {!activePhoto && !frameLoadError && (
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-4 text-center">
                <div className="rounded-xl bg-black/70 px-3.5 py-2 text-xs font-semibold text-white">
                  Add photos to frame them
                </div>
              </div>
            )}
          </div>

          {/* Photo Positioning Controls */}
          <div className="space-y-2.5 pt-1">
            <div className="flex items-center gap-3">
              <label htmlFor="frame-zoom-range" className="text-xs font-semibold text-[var(--text-secondary)] w-12">
                Zoom
              </label>
              <input
                id="frame-zoom-range"
                type="range"
                min={1}
                max={5}
                step={0.05}
                disabled={!activePhoto}
                value={activePhoto?.adjust.zoom ?? 1}
                onChange={(e) => {
                  const nextZoom = Number(e.target.value);
                  updateActiveAdjust((prev) => ({ ...prev, zoom: nextZoom }));
                }}
                className="flex-1 accent-red-600"
              />
              <span className="font-mono text-xs tabular-nums text-[var(--text-primary)] w-12 text-right">
                {(activePhoto?.adjust.zoom ?? 1).toFixed(2)}x
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={!activePhoto}
                onClick={() =>
                  updateActiveAdjust((prev) => ({
                    ...prev,
                    rotation: ((prev.rotation + 90) % 360) as 0 | 90 | 180 | 270,
                  }))
                }
                className="min-h-11 inline-flex items-center gap-1.5 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] px-3 text-xs font-semibold text-[var(--text-primary)] hover:border-red-600/50 disabled:opacity-45"
              >
                <RotateCw className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Rotate 90</span>
              </button>
              <button
                type="button"
                disabled={!activePhoto}
                onClick={() =>
                  updateActiveAdjust((prev) => ({
                    ...prev,
                    fit: prev.fit === 'cover' ? 'contain' : 'cover',
                  }))
                }
                className="min-h-11 inline-flex items-center gap-1.5 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] px-3 text-xs font-semibold text-[var(--text-primary)] hover:border-red-600/50 disabled:opacity-45"
              >
                {activePhoto?.adjust.fit === 'contain' ? (
                  <Maximize2 className="w-3.5 h-3.5" aria-hidden="true" />
                ) : (
                  <Minimize2 className="w-3.5 h-3.5" aria-hidden="true" />
                )}
                <span>{activePhoto?.adjust.fit === 'contain' ? 'Fill window' : 'Fit inside'}</span>
              </button>
              <button
                type="button"
                disabled={!activePhoto}
                onClick={() => updateActiveAdjust(() => createDefaultPhotoAdjust())}
                className="min-h-11 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] px-3 text-xs font-semibold text-[var(--text-primary)] hover:border-red-600/50 disabled:opacity-45"
              >
                Reset
              </button>
              {photos.length > 1 && (
                <button
                  type="button"
                  disabled={!activePhoto}
                  onClick={handleApplyPlacementToAll}
                  className="min-h-11 inline-flex items-center gap-1.5 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] px-3 text-xs font-semibold text-[var(--text-primary)] hover:border-red-600/50 disabled:opacity-45"
                >
                  <Layers className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Apply placement to all</span>
                </button>
              )}
            </div>
          </div>
        </section>

        {/* Photo Tray & Export Controls */}
        <div className="space-y-4">
          {/* Batch Photo Tray */}
          <section
            onDragOver={(e) => {
              e.preventDefault();
              setTrayDragOver(true);
            }}
            onDragLeave={() => setTrayDragOver(false)}
            onDrop={handleDropOnTray}
            className={`rounded-2xl border p-3 sm:p-4 space-y-3 transition-colors ${
              trayDragOver
                ? 'border-red-600 bg-red-600/10'
                : 'border-[var(--border-default)] bg-[var(--surface-card)]'
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                  Photo Tray ({photos.length}/{MAX_TRAY_PHOTOS})
                </h2>
                <p className="text-xs text-[var(--text-secondary)]">
                  Select multiple race photos and adjust each crop before batch export.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <input
                  ref={photoInputRef}
                  type="file"
                  accept="image/*"
                  multiple
                  className="sr-only"
                  onChange={(e) => {
                    if (e.target.files?.length) {
                      void addPhotoFiles(e.target.files);
                      e.target.value = '';
                    }
                  }}
                />
                <input
                  ref={cameraPhotoInputRef}
                  type="file"
                  accept="image/*"
                  capture="environment"
                  className="sr-only"
                  onChange={(e) => {
                    if (e.target.files?.length) {
                      void addPhotoFiles(e.target.files);
                      e.target.value = '';
                    }
                  }}
                />
                <button
                  type="button"
                  onClick={() => cameraPhotoInputRef.current?.click()}
                  className="min-h-11 inline-flex items-center gap-1.5 rounded-xl border border-red-600/40 bg-red-600/10 px-3 text-xs font-semibold text-red-700 dark:text-red-300 hover:bg-red-700 hover:text-white transition-colors"
                >
                  <Camera className="w-4 h-4" aria-hidden="true" />
                  <span>Take photo</span>
                </button>
                <button
                  type="button"
                  onClick={() => photoInputRef.current?.click()}
                  className="min-h-11 inline-flex items-center gap-1.5 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] px-3.5 text-xs font-semibold text-[var(--text-primary)] hover:border-red-600/50"
                >
                  <Plus className="w-4 h-4" aria-hidden="true" />
                  <span>Add photos</span>
                </button>
              </div>
            </div>

            {photos.length === 0 ? (
              <button
                type="button"
                onClick={() => photoInputRef.current?.click()}
                className="w-full min-h-28 rounded-xl border border-dashed border-[var(--border-default)] bg-[var(--surface-inset)] p-4 flex flex-col items-center justify-center gap-1.5 text-center hover:border-red-600/50"
              >
                <ImagePlus className="w-6 h-6 text-[var(--text-secondary)]" aria-hidden="true" />
                <span className="text-xs font-semibold text-[var(--text-primary)]">
                  Drop race photos here or tap to browse
                </span>
                <span className="text-[11px] text-[var(--text-secondary)]">
                  Up to {MAX_TRAY_PHOTOS} photos per ZIP batch
                </span>
              </button>
            ) : (
              <div className="grid grid-cols-3 sm:grid-cols-4 gap-2 max-h-64 overflow-y-auto pr-1">
                {photos.map((photo) => {
                  const selected = activePhoto?.id === photo.id;
                  return (
                    <div
                      key={photo.id}
                      className={`relative rounded-xl border overflow-hidden ${
                        selected
                          ? 'border-red-600 ring-2 ring-red-600/30'
                          : 'border-[var(--border-default)]'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => setActivePhotoId(photo.id)}
                        className="w-full aspect-square block bg-[var(--surface-inset)]"
                        aria-label={`Select ${photo.name}`}
                      >
                        <img
                          src={photo.previewUrl}
                          alt={photo.name}
                          className="w-full h-full object-cover"
                        />
                      </button>
                      <button
                        type="button"
                        onClick={() => removePhoto(photo.id)}
                        aria-label={`Remove ${photo.name}`}
                        className="absolute top-1 right-1 w-7 h-7 rounded-full bg-black/70 text-white flex items-center justify-center hover:bg-red-700"
                      >
                        <X className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Output Settings & Export Actions */}
          <section className="rounded-2xl border border-[var(--border-default)] bg-[var(--surface-card)] p-3 sm:p-4 space-y-3">
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">Export Settings</h2>

            <div className="grid grid-cols-2 gap-2.5">
              <label className="space-y-1 text-xs">
                <span className="font-semibold text-[var(--text-secondary)]">Output size</span>
                <select
                  value={sizePreset}
                  onChange={(e) => setSizePreset(e.target.value as ExportSizePreset)}
                  className="min-h-11 w-full rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] px-3 text-xs font-semibold text-[var(--text-primary)]"
                >
                  <option value="1080">1080px social</option>
                  <option value="2048">2048px high-res</option>
                  <option value="native">Frame native</option>
                </select>
              </label>

              <label className="space-y-1 text-xs">
                <span className="font-semibold text-[var(--text-secondary)]">Format</span>
                <select
                  value={exportFormat}
                  onChange={(e) => setExportFormat(e.target.value as ExportFormat)}
                  className="min-h-11 w-full rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] px-3 text-xs font-semibold text-[var(--text-primary)]"
                >
                  <option value="jpeg">JPEG (0.92)</option>
                  <option value="png">PNG</option>
                </select>
              </label>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2 text-xs">
                <label htmlFor="frame-caption-input" className="font-semibold text-[var(--text-secondary)]">
                  Optional caption
                </label>
                <div className="flex items-center gap-1">
                  {(['top', 'bottom'] as const).map((pos) => (
                    <button
                      key={pos}
                      type="button"
                      onClick={() => setCaptionPosition(pos)}
                      className={`min-h-8 rounded-lg border px-2 text-[11px] font-semibold capitalize ${
                        captionPosition === pos
                          ? 'border-red-600 bg-red-600 text-white'
                          : 'border-[var(--border-default)] bg-[var(--surface-inset)] text-[var(--text-secondary)]'
                      }`}
                    >
                      {pos}
                    </button>
                  ))}
                </div>
              </div>
              <input
                id="frame-caption-input"
                type="text"
                maxLength={60}
                value={captionText}
                onChange={(e) => setCaptionText(e.target.value)}
                placeholder="e.g., 21K Finisher · Happy running ka Racepulse!"
                className="min-h-11 w-full rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] px-3 text-xs text-[var(--text-primary)]"
              />
            </div>

            {actionError && (
              <div
                role="alert"
                className="rounded-xl border border-red-600/40 bg-red-500/10 px-3 py-2 text-xs font-semibold text-red-700 dark:text-red-300"
              >
                {actionError}
              </div>
            )}

            {actionSuccess && (
              <div
                role="status"
                className="rounded-xl border border-emerald-600/40 bg-emerald-500/10 px-3 py-2 text-xs font-semibold text-emerald-700 dark:text-emerald-300"
              >
                {actionSuccess}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button
                type="button"
                disabled={!activePhoto || !activeProcessedFrame || Boolean(busyLabel)}
                onClick={() => void handleDownloadSingle()}
                className="min-h-11 flex-1 inline-flex items-center justify-center gap-1.5 rounded-xl bg-red-700 px-4 text-xs font-semibold text-white hover:bg-red-600 disabled:opacity-45"
              >
                <Download className="w-4 h-4" aria-hidden="true" />
                <span>{busyLabel || 'Download photo'}</span>
              </button>

              <button
                type="button"
                disabled={photos.length === 0 || !activeProcessedFrame || Boolean(busyLabel)}
                onClick={() => void handleDownloadAllZip()}
                className="min-h-11 inline-flex items-center justify-center gap-1.5 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] px-4 text-xs font-semibold text-[var(--text-primary)] hover:border-red-600/50 disabled:opacity-45"
              >
                <FileArchive className="w-4 h-4" aria-hidden="true" />
                <span>Download all (ZIP)</span>
              </button>

              {canWebShareFiles && (
                <button
                  type="button"
                  disabled={!activePhoto || !activeProcessedFrame || Boolean(busyLabel)}
                  onClick={() => void handleShareSingle()}
                  className="min-h-11 inline-flex items-center justify-center gap-1.5 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] px-3.5 text-xs font-semibold text-[var(--text-primary)] hover:border-red-600/50 disabled:opacity-45"
                >
                  <Share2 className="w-4 h-4" aria-hidden="true" />
                  <span>Share</span>
                </button>
              )}
            </div>
          </section>
        </div>
      </div>

      {/* Staff Upload Frame Modal */}
      {mode === 'staff' && uploadOpen && (
        <DialogSurface
          titleId="frame-upload-dialog-title"
          descriptionId="frame-upload-dialog-desc"
          onRequestClose={() => {
            if (!uploadBusy) setUploadOpen(false);
          }}
          maxWidthCss="560px"
          className="w-full rounded-2xl border border-[var(--border-default)] bg-[var(--surface-card)] p-4 sm:p-5 text-[var(--text-primary)]"
        >
          <div className="space-y-3">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 id="frame-upload-dialog-title" className="text-base font-semibold text-[var(--text-primary)]">
                  Upload Race Frame
                </h2>
                <p id="frame-upload-dialog-desc" className="text-xs text-[var(--text-secondary)]">
                  Upload a PNG with a transparent center, or cut out a dark JPG window automatically.
                </p>
              </div>
              <button
                type="button"
                disabled={uploadBusy}
                onClick={() => setUploadOpen(false)}
                aria-label="Close upload dialog"
                className="min-h-11 min-w-11 inline-flex items-center justify-center rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>
            <div>
              <input
                ref={uploadFileInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="sr-only"
                onChange={(e) => {
                  const file = e.target.files?.[0] || null;
                  void handleSelectFrameFile(file);
                  e.target.value = '';
                }}
              />
              <button
                type="button"
                onClick={() => uploadFileInputRef.current?.click()}
                className="min-h-11 w-full inline-flex items-center justify-center gap-2 rounded-xl border border-dashed border-[var(--border-default)] bg-[var(--surface-inset)] px-4 text-xs font-semibold text-[var(--text-primary)] hover:border-red-600/50"
              >
                <FrameIcon className="w-4 h-4" aria-hidden="true" />
                <span>
                  {uploadDims
                    ? `Selected (${uploadDims.w}x${uploadDims.h}) · Tap to replace`
                    : 'Choose PNG, JPEG, or WebP frame (min 600px, max 8 MB)'}
                </span>
              </button>
            </div>

            {uploadDims && (
              <div className="space-y-2">
                <div
                  className="w-full max-w-[280px] mx-auto aspect-square rounded-xl overflow-hidden border border-[var(--border-default)]"
                  style={checkerboardBgStyle}
                >
                  <canvas
                    ref={uploadPreviewCanvasRef}
                    className="w-full h-full object-contain block"
                  />
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={uploadNeedsKnockout}
                      onChange={(e) => setUploadNeedsKnockout(e.target.checked)}
                      className="accent-red-600"
                    />
                    <span>Cut out solid center window</span>
                  </label>
                  {uploadNeedsKnockout && (
                    <div role="group" aria-label="Center cutout color" className="flex items-center gap-1.5">
                      {([
                        ['dark', 'Dark center', 40],
                        ['light', 'White center', 215],
                      ] as const).map(([modeKey, label, defaultThreshold]) => (
                        <button
                          key={modeKey}
                          type="button"
                          aria-pressed={uploadKnockoutMode === modeKey}
                          onClick={() => {
                            setUploadKnockoutMode(modeKey);
                            setUploadThreshold(defaultThreshold);
                          }}
                          className={`min-h-8 rounded-lg border px-2.5 text-xs font-semibold ${
                            uploadKnockoutMode === modeKey
                              ? 'border-red-600 bg-red-600 text-white'
                              : 'border-[var(--border-default)] bg-[var(--surface-inset)] text-[var(--text-secondary)]'
                          }`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                {uploadNeedsKnockout && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-inset)] p-3 text-xs">
                    <label className="space-y-1">
                      <div className="flex justify-between">
                        <span className="font-semibold text-[var(--text-secondary)]">Threshold</span>
                        <span className="font-mono">{uploadThreshold}</span>
                      </div>
                      <input
                        type="range"
                        min={uploadKnockoutMode === 'light' ? 140 : 10}
                        max={uploadKnockoutMode === 'light' ? 250 : 120}
                        value={uploadThreshold}
                        onChange={(e) => setUploadThreshold(Number(e.target.value))}
                        className="w-full accent-red-600"
                      />
                    </label>
                    <label className="space-y-1">
                      <div className="flex justify-between">
                        <span className="font-semibold text-[var(--text-secondary)]">Feather</span>
                        <span className="font-mono">{uploadFeather}</span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={60}
                        value={uploadFeather}
                        onChange={(e) => setUploadFeather(Number(e.target.value))}
                        className="w-full accent-red-600"
                      />
                    </label>
                  </div>
                )}
              </div>
            )}

            <label className="block space-y-1 text-xs">
              <span className="font-semibold text-[var(--text-secondary)]">Frame name</span>
              <input
                type="text"
                maxLength={80}
                value={uploadName}
                onChange={(e) => setUploadName(e.target.value)}
                placeholder="e.g., Asturias Trail Quest 2026"
                className="min-h-11 w-full rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] px-3 text-xs text-[var(--text-primary)]"
              />
            </label>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 items-end">
              <div className="space-y-1 text-xs">
                <label htmlFor="frame-upload-race-select" className="block font-semibold text-[var(--text-secondary)]">
                  Assigned race
                </label>
                <Select
                  id="frame-upload-race-select"
                  value={uploadRaceId}
                  onChange={setUploadRaceId}
                  ariaLabel="Assigned race for uploaded frame"
                  searchable={raceAssignOptions.length >= 6}
                  searchPlaceholder="Search races..."
                  surface="inset"
                  size="sm"
                  triggerClassName="min-h-11 text-xs"
                  options={raceAssignOptions}
                />
              </div>

              <label className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] px-3 text-xs font-semibold text-[var(--text-primary)] cursor-pointer">
                <input
                  type="checkbox"
                  checked={uploadVisibility === 'runners'}
                  onChange={(e) => setUploadVisibility(e.target.checked ? 'runners' : 'staff')}
                  className="accent-red-600"
                />
                <span>Show to runners</span>
              </label>
            </div>

            {uploadError && (
              <div
                role="alert"
                className="rounded-xl border border-red-600/40 bg-red-500/10 px-3 py-2 text-xs font-semibold text-red-700 dark:text-red-300"
              >
                {uploadError}
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={uploadBusy}
                onClick={() => setUploadOpen(false)}
                className="min-h-11 rounded-xl border border-[var(--border-default)] px-4 text-xs font-semibold text-[var(--text-secondary)]"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={uploadBusy || !uploadDims}
                onClick={() => void handleSaveUploadedFrame()}
                className="min-h-11 inline-flex items-center gap-1.5 rounded-xl bg-red-700 px-4 text-xs font-semibold text-white hover:bg-red-600 disabled:opacity-45"
              >
                <Check className="w-4 h-4" aria-hidden="true" />
                <span>{uploadBusy ? 'Saving frame...' : 'Save frame'}</span>
              </button>
            </div>
          </div>
        </DialogSurface>
      )}
    </div>
  );
}
