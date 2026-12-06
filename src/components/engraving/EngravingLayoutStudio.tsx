import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  AlignCenter,
  AlignLeft,
  AlignRight,
  Bold,
  CaseUpper,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Copy,
  Eye,
  EyeOff,
  FileDown,
  FileUp,
  Italic,
  Minus,
  Play,
  Plus,
  RotateCcw,
  Trash2,
  Type,
  X,
} from 'lucide-react';
import type { EngravingOrder, EngravingStatus, PublicLeaderboardEntry, Race, RunnerProfile } from '../../types';
import { getOrderRefCode, normalizeEngravingBib } from '../../lib/engraving';
import {
  ENGRAVING_FIELD_LABELS,
  ENGRAVING_FONT_PRESETS,
  ENGRAVING_LIMITS,
  type EngravingFieldKey,
  type EngravingOverridesByRunner,
  type EngravingTemplate,
  type EngravingTextItem,
  type ResolvedEngravingItem,
  buildEngravingClipboardText,
  buildLightBurnFileName,
  buildLightBurnProject,
  createDefaultEngravingTemplate,
  createStaticEngravingItem,
  getEngravingItemBounds,
  getEngravingWarnings,
  isEngravingItemInsideMedal,
  loadEngravingOverrides,
  loadEngravingTemplate,
  resolveEngravingFieldValues,
  resolveEngravingItems,
  sanitizeEngravingTemplate,
  saveEngravingOverrides,
  saveEngravingTemplate,
} from '../../lib/engravingLayout';
import {
  copyEngravingText,
  engravingCssFontFamily,
  getPreviewFontSizeMm,
  isEngravingFontInstalled,
  measureEngravingTextMm,
} from '../../lib/engravingFontMetrics';
import { assertSafeImportFile, stripUnsafeKeys } from '../../lib/security';
import DialogSurface from '../ui/DialogSurface';

const SAMPLE_ORDER: EngravingOrder = {
  id: 'SAMPLE',
  runnerName: 'Juan Dela Cruz',
  bibNumber: '8842',
  distance: '21KM',
  finishingTime: '01:58:42.37',
  rank: '#12 (M 30-39 #3)',
  customInscription: 'First half marathon',
  status: 'queued',
  createdAt: new Date(0).toISOString(),
  updatedAt: new Date(0).toISOString(),
};

const STATUS_LABEL: Record<EngravingStatus, string> = {
  queued: 'Queued',
  inprogress: 'Engraving',
  ready: 'Ready',
  completed: 'Completed',
};

const ZOOM_LEVELS = [1, 1.5, 2, 3] as const;
const MAX_TEMPLATE_BYTES = 256 * 1024;

export interface EngravingLayoutStudioProps {
  raceId: string;
  race?: Race | null;
  orders: EngravingOrder[];
  activeOrderId: string | null;
  onActiveOrderChange: (orderId: string) => void;
  rosterByBib: Map<string, RunnerProfile>;
  resultsByBib: Map<string, PublicLeaderboardEntry>;
  resultsFinal: boolean;
  canExport: boolean;
  canUpdateStatus: boolean;
  onUpdateStatus: (orderId: string, status: EngravingStatus) => Promise<void> | void;
  onClose: () => void;
}

function snap(value: number, step: number): number {
  return Math.round(value / step) * step;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/** Numeric mm input that lets the operator type freely and commits valid numbers. */
function NumberField({
  id,
  label,
  value,
  onCommit,
  min,
  max,
  step = 0.1,
  suffix = 'mm',
}: {
  id: string;
  label: string;
  value: number;
  onCommit: (value: number) => void;
  min: number;
  max: number;
  step?: number;
  suffix?: string;
}) {
  const [draft, setDraft] = useState(() => String(round2(value)));
  const focused = useRef(false);
  useEffect(() => {
    if (!focused.current) setDraft(String(round2(value)));
  }, [value]);
  return (
    <label htmlFor={id} className="flex flex-col gap-1 min-w-0">
      <span className="text-xs text-[var(--text-secondary)]">{label}</span>
      <span className="flex items-center rounded-lg border border-[var(--border-control)] bg-[var(--surface-inset)] focus-within:ring-2 focus-within:ring-red-600 dark:focus-within:ring-red-400">
        <input
          id={id}
          type="number"
          inputMode="decimal"
          step={step}
          min={min}
          max={max}
          value={draft}
          onFocus={() => {
            focused.current = true;
          }}
          onBlur={() => {
            focused.current = false;
            setDraft(String(round2(value)));
          }}
          onChange={(event) => {
            setDraft(event.target.value);
            const parsed = Number.parseFloat(event.target.value);
            if (Number.isFinite(parsed)) onCommit(Math.min(max, Math.max(min, parsed)));
          }}
          className="w-full min-w-0 h-9 bg-transparent px-2 text-sm font-mono tabular-nums text-[var(--text-primary)] focus:outline-none"
        />
        <span className="pr-2 text-xs text-[var(--text-secondary)]">{suffix}</span>
      </span>
    </label>
  );
}

function ToggleButton({
  pressed,
  onClick,
  label,
  children,
}: {
  pressed: boolean;
  onClick: () => void;
  label: string;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      aria-label={label}
      title={label}
      onClick={onClick}
      className={`h-9 w-9 rounded-lg border flex items-center justify-center transition-colors ${
        pressed
          ? 'bg-red-700 border-red-700 text-white'
          : 'border-[var(--border-default)] bg-[var(--surface-inset)] text-[var(--text-primary)] hover:bg-[var(--surface-hover)]'
      }`}
    >
      {children}
    </button>
  );
}

export default function EngravingLayoutStudio({
  raceId,
  race,
  orders,
  activeOrderId,
  onActiveOrderChange,
  rosterByBib,
  resultsByBib,
  resultsFinal,
  canExport,
  canUpdateStatus,
  onUpdateStatus,
  onClose,
}: EngravingLayoutStudioProps) {
  const [template, setTemplate] = useState<EngravingTemplate>(() => loadEngravingTemplate(raceId));
  const [overrides, setOverrides] = useState<EngravingOverridesByRunner>(() => loadEngravingOverrides(raceId));
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [zoom, setZoom] = useState<number>(1);
  const [saveState, setSaveState] = useState<'saved' | 'failed'>('saved');
  const [flash, setFlash] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [fontsVersion, setFontsVersion] = useState(0);

  const dialogBodyRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const importInputRef = useRef<HTMLInputElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const skipSaveRef = useRef(true);
  const skipOverrideSaveRef = useRef(true);
  const dragRef = useRef<
    | { mode: 'move'; itemId: string; pointerId: number; startX: number; startY: number; itemX: number; itemY: number }
    | { mode: 'scale'; itemId: string; pointerId: number; startY: number; startHeight: number }
    | null
  >(null);

  // Reload the template and per-runner edits when the race changes.
  useEffect(() => {
    skipSaveRef.current = true;
    skipOverrideSaveRef.current = true;
    setTemplate(loadEngravingTemplate(raceId));
    setOverrides(loadEngravingOverrides(raceId));
    setSelectedId(null);
  }, [raceId]);

  // Auto-save every layout change to this station.
  useEffect(() => {
    if (skipSaveRef.current) {
      skipSaveRef.current = false;
      return;
    }
    const timer = window.setTimeout(() => {
      setSaveState(saveEngravingTemplate(raceId, template) ? 'saved' : 'failed');
    }, 250);
    return () => window.clearTimeout(timer);
  }, [raceId, template]);

  useEffect(() => {
    if (skipOverrideSaveRef.current) {
      skipOverrideSaveRef.current = false;
      return;
    }
    if (!saveEngravingOverrides(raceId, overrides)) setSaveState('failed');
  }, [raceId, overrides]);

  // Web fonts may finish loading after first paint; re-measure when they do.
  useEffect(() => {
    if (typeof document === 'undefined' || !document.fonts) return;
    let cancelled = false;
    void document.fonts.ready.then(() => {
      if (!cancelled) setFontsVersion((v) => v + 1);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!flash) return;
    const timer = window.setTimeout(() => setFlash(null), 3500);
    return () => window.clearTimeout(timer);
  }, [flash]);

  const activeOrder = useMemo(
    () => orders.find((order) => order.id === activeOrderId) || null,
    [orders, activeOrderId],
  );
  const order = activeOrder || orders[0] || SAMPLE_ORDER;
  const isSample = order === SAMPLE_ORDER;
  const orderIndex = isSample ? -1 : orders.findIndex((o) => o.id === order.id);
  const refCode = isSample ? 'SAMPLE' : getOrderRefCode(order);
  const bibKey = normalizeEngravingBib(order.bibNumber);
  const runner = rosterByBib.get(bibKey) || null;
  const result = resultsByBib.get(bibKey) || null;
  const runnerOverrides = overrides[refCode] || null;
  const timeOverridden = typeof runnerOverrides?.finishingTime === 'string';

  // Keep the dashboard selection in sync when the studio falls back to the first order.
  useEffect(() => {
    if (!activeOrder && orders[0]) onActiveOrderChange(orders[0].id);
  }, [activeOrder, orders, onActiveOrderChange]);

  // A message about the previous runner must never show while another runner is on screen.
  useEffect(() => {
    setFlash(null);
    setCopiedKey(null);
  }, [order.id]);

  const baseValues = useMemo(
    () => resolveEngravingFieldValues(order, { race, runner, result }),
    [order, race, runner, result],
  );
  const values = useMemo(
    () => resolveEngravingFieldValues(order, { race, runner, result, overrides: runnerOverrides }),
    [order, race, runner, result, runnerOverrides],
  );

  const resolved = useMemo(
    () =>
      resolveEngravingItems(template, values, {
        rawFinishingTime: order.finishingTime,
        timeOverridden,
        measure: measureEngravingTextMm,
      }),
    [template, values, order.finishingTime, timeOverridden, fontsVersion],
  );

  const missingFonts = useMemo(() => {
    const families = new Set(resolved.map((entry) => entry.item.fontFamily));
    return [...families].filter((family) => !isEngravingFontInstalled(family));
  }, [resolved, fontsVersion]);

  const warnings = useMemo(
    () =>
      getEngravingWarnings(template, resolved, {
        rankProvisional: !resultsFinal && Boolean(values.rank),
        missingFonts,
      }),
    [template, resolved, resultsFinal, values.rank, missingFonts],
  );
  const warningItemIds = useMemo(() => new Set(warnings.map((w) => w.itemId).filter(Boolean) as string[]), [warnings]);

  const resolvedById = useMemo(() => new Map(resolved.map((entry) => [entry.item.id, entry])), [resolved]);
  const selectedItem = template.items.find((item) => item.id === selectedId) || null;

  const clipboardText = useMemo(() => buildEngravingClipboardText(resolved), [resolved]);

  // ---------------------------------------------------------------------------
  // Mutations
  // ---------------------------------------------------------------------------

  const updateTemplate = useCallback((patch: Partial<EngravingTemplate>) => {
    setTemplate((prev) => ({ ...prev, ...patch, updatedAt: new Date().toISOString() }));
  }, []);

  const updateItem = useCallback((itemId: string, patch: Partial<EngravingTextItem>) => {
    setTemplate((prev) => ({
      ...prev,
      updatedAt: new Date().toISOString(),
      items: prev.items.map((item) => (item.id === itemId ? { ...item, ...patch } : item)),
    }));
  }, []);

  const updateLightBurn = (patch: Partial<EngravingTemplate['lightburn']>) => {
    setTemplate((prev) => ({
      ...prev,
      updatedAt: new Date().toISOString(),
      lightburn: { ...prev.lightburn, ...patch },
    }));
  };

  const setRunnerOverride = (key: EngravingFieldKey, value: string | null) => {
    if (isSample) return;
    setOverrides((prev) => {
      const current = { ...(prev[refCode] || {}) };
      if (value === null || value === baseValues[key]) delete current[key];
      else current[key] = value;
      const next = { ...prev };
      if (Object.keys(current).length === 0) delete next[refCode];
      else next[refCode] = current;
      return next;
    });
  };

  const addStaticItem = () => {
    if (template.items.length >= ENGRAVING_LIMITS.maxItems) {
      setFlash({ tone: 'error', text: `Limit reached: ${ENGRAVING_LIMITS.maxItems} text objects per layout.` });
      return;
    }
    const item = createStaticEngravingItem(template);
    setTemplate((prev) => ({ ...prev, updatedAt: new Date().toISOString(), items: [...prev.items, item] }));
    setSelectedId(item.id);
  };

  const removeItem = (itemId: string) => {
    setTemplate((prev) => ({
      ...prev,
      updatedAt: new Date().toISOString(),
      items: prev.items.filter((item) => item.id !== itemId),
    }));
    setSelectedId(null);
  };

  const setAllVisible = (visible: boolean) => {
    setTemplate((prev) => ({
      ...prev,
      updatedAt: new Date().toISOString(),
      items: prev.items.map((item) => ({ ...item, visible })),
    }));
  };

  // ---------------------------------------------------------------------------
  // Canvas pointer interaction
  // ---------------------------------------------------------------------------

  const clientToMm = (clientX: number, clientY: number): { x: number; y: number } | null => {
    const svg = svgRef.current;
    const ctm = svg?.getScreenCTM();
    if (!svg || !ctm) return null;
    const point = new DOMPoint(clientX, clientY).matrixTransform(ctm.inverse());
    return { x: point.x, y: point.y };
  };

  const beginMove = (event: React.PointerEvent, item: EngravingTextItem) => {
    event.stopPropagation();
    setSelectedId(item.id);
    const point = clientToMm(event.clientX, event.clientY);
    if (!point) return;
    svgRef.current?.setPointerCapture(event.pointerId);
    dragRef.current = {
      mode: 'move',
      itemId: item.id,
      pointerId: event.pointerId,
      startX: point.x,
      startY: point.y,
      itemX: item.x,
      itemY: item.y,
    };
  };

  const beginScale = (event: React.PointerEvent, item: EngravingTextItem) => {
    event.stopPropagation();
    const point = clientToMm(event.clientX, event.clientY);
    if (!point) return;
    svgRef.current?.setPointerCapture(event.pointerId);
    dragRef.current = { mode: 'scale', itemId: item.id, pointerId: event.pointerId, startY: point.y, startHeight: item.heightMm };
  };

  const onCanvasPointerMove = (event: React.PointerEvent) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const point = clientToMm(event.clientX, event.clientY);
    if (!point) return;
    if (drag.mode === 'move') {
      const step = event.altKey ? 0.1 : 0.5;
      updateItem(drag.itemId, {
        x: round2(snap(drag.itemX + point.x - drag.startX, step)),
        y: round2(snap(drag.itemY + point.y - drag.startY, step)),
      });
    } else {
      // Dragging the bottom edge grows the text symmetrically around its middle anchor.
      const next = drag.startHeight + 2 * (point.y - drag.startY);
      updateItem(drag.itemId, {
        heightMm: round2(
          Math.min(ENGRAVING_LIMITS.maxTextHeightMm, Math.max(ENGRAVING_LIMITS.minTextHeightMm, snap(next, 0.1))),
        ),
      });
    }
  };

  const endDrag = (event: React.PointerEvent) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    if (svgRef.current?.hasPointerCapture(event.pointerId)) svgRef.current.releasePointerCapture(event.pointerId);
  };

  const onCanvasKeyDown = (event: React.KeyboardEvent) => {
    if (!selectedItem) return;
    const step = event.shiftKey ? 5 : event.altKey ? 0.1 : 0.5;
    const moves: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, -step],
      ArrowDown: [0, step],
    };
    const delta = moves[event.key];
    if (delta) {
      event.preventDefault();
      updateItem(selectedItem.id, { x: round2(selectedItem.x + delta[0]), y: round2(selectedItem.y + delta[1]) });
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      setSelectedId(null);
    }
  };

  // ---------------------------------------------------------------------------
  // Output: clipboard, .lbrn2, template files
  // ---------------------------------------------------------------------------

  const copy = async (key: string, text: string, okMessage: string) => {
    if (!text) {
      setFlash({ tone: 'error', text: 'Nothing to copy. Turn on at least one field with a value.' });
      return;
    }
    const ok = await copyEngravingText(text, dialogBodyRef.current);
    if (ok) {
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey((current) => (current === key ? null : current)), 1500);
      setFlash({ tone: 'success', text: okMessage });
    } else {
      setFlash({ tone: 'error', text: 'Copy blocked by the browser. Select the text in the field list and press Ctrl+C.' });
    }
  };

  const downloadBlob = (content: string, filename: string, type: string) => {
    const blob = new Blob([content], { type });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    (dialogBodyRef.current || document.body).appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleDownloadLightBurn = () => {
    if (resolved.length === 0) {
      setFlash({ tone: 'error', text: 'Nothing to engrave. Turn on at least one field with a value.' });
      return;
    }
    const filename = buildLightBurnFileName(order);
    downloadBlob(buildLightBurnProject(template, resolved), filename, 'application/octet-stream');
    setFlash({ tone: 'success', text: `Saved ${filename}. Open it from your downloads to launch LightBurn.` });
  };

  const handleExportTemplate = () => {
    const safeName = template.name.replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'layout';
    downloadBlob(JSON.stringify(template, null, 2), `racepulse-engraving-${safeName}.json`, 'application/json');
  };

  const handleImportTemplate = async (file: File) => {
    try {
      assertSafeImportFile(file, MAX_TEMPLATE_BYTES, /\.json$/i, 'Select a .json layout file.');
      const parsed = sanitizeEngravingTemplate(stripUnsafeKeys(JSON.parse(await file.text())));
      if (!parsed) throw new Error('This file is not a RacePulse engraving layout.');
      setTemplate({ ...parsed, updatedAt: new Date().toISOString() });
      setSelectedId(null);
      setFlash({ tone: 'success', text: `Loaded layout "${parsed.name}".` });
    } catch (err) {
      setFlash({ tone: 'error', text: err instanceof Error ? err.message : 'Could not read layout file.' });
    }
  };

  const goToOffset = (delta: -1 | 1) => {
    if (orders.length === 0) return;
    const base = orderIndex === -1 ? 0 : orderIndex;
    const next = orders[(base + delta + orders.length) % orders.length];
    if (next) onActiveOrderChange(next.id);
  };

  const handleMarkReadyAndNext = async () => {
    if (isSample) return;
    const currentId = order.id;
    const nextOrder =
      orders.slice(orderIndex + 1).find((o) => o.status === 'queued' || o.status === 'inprogress') ||
      orders.slice(0, Math.max(0, orderIndex)).find((o) => o.status === 'queued' || o.status === 'inprogress');
    await onUpdateStatus(currentId, 'ready');
    if (nextOrder && nextOrder.id !== currentId) onActiveOrderChange(nextOrder.id);
  };

  // ---------------------------------------------------------------------------
  // Render helpers
  // ---------------------------------------------------------------------------

  const W = template.widthMm;
  const H = template.heightMm;
  const pad = Math.max(8, Math.round(Math.max(W, H) * 0.14));
  const rulerFont = Math.max(2, pad * 0.28);
  const gridMinor = Math.max(W, H) <= 140 ? 1 : 5;

  const gridLines = useMemo(() => {
    const lines: Array<{ key: string; x1: number; y1: number; x2: number; y2: number; major: boolean; mid: boolean }> = [];
    for (let x = 0; x <= W + 1e-6; x += gridMinor) {
      const major = Math.abs(x % 10) < 1e-6;
      const mid = !major && Math.abs(x % 5) < 1e-6;
      lines.push({ key: `vx${x}`, x1: x, y1: 0, x2: x, y2: H, major, mid });
    }
    for (let y = 0; y <= H + 1e-6; y += gridMinor) {
      const major = Math.abs(y % 10) < 1e-6;
      const mid = !major && Math.abs(y % 5) < 1e-6;
      lines.push({ key: `hy${y}`, x1: 0, y1: y, x2: W, y2: y, major, mid });
    }
    return lines;
  }, [W, H, gridMinor]);

  const rulerMarks = useMemo(() => {
    const step = Math.max(W, H) > 200 ? 20 : 10;
    const xs: number[] = [];
    const ys: number[] = [];
    for (let v = 0; v <= W + 1e-6; v += step) xs.push(v);
    for (let v = 0; v <= H + 1e-6; v += step) ys.push(v);
    return { xs, ys };
  }, [W, H]);

  const placeholderItems = template.items.filter((item) => item.visible && !resolvedById.has(item.id));

  const renderText = (entry: ResolvedEngravingItem) => {
    const { item, text, heightMm } = entry;
    const fontSize = getPreviewFontSizeMm(item, heightMm);
    const anchor = item.align === 'left' ? 'start' : item.align === 'right' ? 'end' : 'middle';
    const bounds = getEngravingItemBounds(entry);
    const selected = item.id === selectedId;
    const outside = !isEngravingItemInsideMedal(entry, template);
    return (
      <g key={item.id} data-item-id={item.id}>
        <text
          x={item.x}
          y={item.y + heightMm / 2}
          textAnchor={anchor}
          fontSize={fontSize}
          fontFamily={engravingCssFontFamily(item.fontFamily)}
          fontWeight={item.bold ? 700 : 400}
          fontStyle={item.italic ? 'italic' : 'normal'}
          fill={outside ? '#b91c1c' : '#111111'}
          style={{ cursor: 'move', userSelect: 'none' }}
          onPointerDown={(event) => beginMove(event, item)}
        >
          {text}
        </text>
        {bounds && (
          <rect
            x={bounds.left - 0.4}
            y={bounds.top - 0.4}
            width={bounds.right - bounds.left + 0.8}
            height={bounds.bottom - bounds.top + 0.8}
            fill="transparent"
            stroke={selected ? '#dc2626' : 'transparent'}
            strokeWidth={0.25}
            strokeDasharray={selected ? '1 0.6' : undefined}
            style={{ cursor: 'move' }}
            onPointerDown={(event) => beginMove(event, item)}
          />
        )}
        {selected && bounds && (
          <>
            <circle cx={item.x} cy={item.y} r={0.6} fill="#dc2626" pointerEvents="none" />
            <rect
              x={bounds.right - 0.2}
              y={bounds.bottom - 0.2}
              width={Math.max(1.6, pad * 0.14)}
              height={Math.max(1.6, pad * 0.14)}
              fill="#ffffff"
              stroke="#dc2626"
              strokeWidth={0.3}
              style={{ cursor: 'ns-resize' }}
              onPointerDown={(event) => beginScale(event, item)}
            >
              <title>Drag to resize text height</title>
            </rect>
          </>
        )}
      </g>
    );
  };

  const fieldText = (item: EngravingTextItem) => resolvedById.get(item.id)?.text || '';

  const panelClass = 'shrink-0 lg:shrink min-h-0 flex flex-col bg-[var(--surface-card)]';
  const sectionTitle = 'text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]';
  const inputClass =
    'w-full h-9 rounded-lg border border-[var(--border-control)] bg-[var(--surface-inset)] px-2 text-sm text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-red-600 dark:focus:ring-red-400';

  const statusAction = (() => {
    if (isSample || !canUpdateStatus) return null;
    if (order.status === 'queued') {
      return (
        <button
          type="button"
          onClick={() => void onUpdateStatus(order.id, 'inprogress')}
          className="min-h-11 px-4 rounded-xl bg-red-700 hover:bg-red-600 text-white text-xs font-semibold inline-flex items-center gap-2"
        >
          <Play className="w-4 h-4" aria-hidden="true" />
          Start laser
        </button>
      );
    }
    if (order.status === 'inprogress') {
      return (
        <button
          type="button"
          onClick={() => void handleMarkReadyAndNext()}
          className="min-h-11 px-4 rounded-xl bg-blue-700 hover:bg-blue-600 text-white text-xs font-semibold inline-flex items-center gap-2"
        >
          <CheckCircle2 className="w-4 h-4" aria-hidden="true" />
          Mark ready, next runner
        </button>
      );
    }
    return null;
  })();

  return (
    <DialogSurface
      titleId="engraving-studio-title"
      onRequestClose={onClose}
      initialFocusRef={closeButtonRef}
      className="w-[calc(100vw-1rem)] max-w-[1680px] rounded-2xl"
    >
      <div ref={dialogBodyRef} className="flex flex-col h-[calc(100dvh-2rem-2px)] min-h-0">
        {/* Header: runner switcher + save state */}
        <header className="shrink-0 flex flex-wrap items-center gap-2 lg:gap-3 px-4 py-3 border-b border-[var(--border-default)] bg-[var(--surface-inset)]">
          <div className="order-1 flex items-center gap-2 min-w-0">
            <Type className="w-4 h-4 text-red-700 dark:text-red-400 shrink-0" aria-hidden="true" />
            <h2 id="engraving-studio-title" className="text-base font-semibold text-[var(--text-primary)] whitespace-nowrap">
              Engraving layout
            </h2>
          </div>

          <div className="order-3 lg:order-2 w-full lg:w-auto flex items-center gap-1 min-w-0 lg:flex-1">
            <button
              type="button"
              onClick={() => goToOffset(-1)}
              disabled={orders.length < 2}
              aria-label="Previous runner"
              title="Previous runner"
              className="w-11 h-11 lg:w-9 lg:h-9 shrink-0 rounded-lg border border-[var(--border-default)] bg-[var(--surface-card)] hover:bg-[var(--surface-hover)] flex items-center justify-center disabled:opacity-40"
            >
              <ChevronLeft className="w-4 h-4" aria-hidden="true" />
            </button>
            <label htmlFor="engraving-studio-runner" className="sr-only">
              Runner to engrave
            </label>
            <select
              id="engraving-studio-runner"
              value={isSample ? '' : order.id}
              onChange={(event) => event.target.value && onActiveOrderChange(event.target.value)}
              disabled={orders.length === 0}
              className="min-w-0 flex-1 lg:max-w-[420px] h-11 lg:h-9 rounded-lg border border-[var(--border-control)] bg-[var(--surface-card)] px-2 text-sm font-semibold text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-red-600 dark:focus:ring-red-400"
            >
              {orders.length === 0 && <option value="">Sample runner (queue is empty)</option>}
              {orders.map((o) => (
                <option key={o.id} value={o.id}>
                  #{getOrderRefCode(o)} · {o.runnerName} · {STATUS_LABEL[o.status]}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => goToOffset(1)}
              disabled={orders.length < 2}
              aria-label="Next runner"
              title="Next runner"
              className="w-11 h-11 lg:w-9 lg:h-9 shrink-0 rounded-lg border border-[var(--border-default)] bg-[var(--surface-card)] hover:bg-[var(--surface-hover)] flex items-center justify-center disabled:opacity-40"
            >
              <ChevronRight className="w-4 h-4" aria-hidden="true" />
            </button>
            {orders.length > 0 && (
              <span className="hidden sm:inline text-xs font-mono tabular-nums text-[var(--text-secondary)] whitespace-nowrap px-1">
                {orderIndex + 1} / {orders.length}
              </span>
            )}
          </div>

          <span
            role="status"
            className={`order-4 lg:order-3 w-full lg:w-auto text-xs lg:whitespace-nowrap ${saveState === 'saved' ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-700 dark:text-red-400'}`}
          >
            {saveState === 'saved' ? 'Layout saved on this station' : 'Save failed: browser storage is full or blocked'}
          </span>

          <button
            ref={closeButtonRef}
            type="button"
            onClick={onClose}
            aria-label="Close engraving layout"
            className="order-2 lg:order-4 ml-auto lg:ml-0 w-11 h-11 lg:w-9 lg:h-9 rounded-lg flex items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </header>

        {/* Body: fields | canvas | properties */}
        <div className="flex-1 min-h-0 overflow-y-auto lg:overflow-hidden flex flex-col lg:grid lg:grid-cols-[264px_minmax(0,1fr)_304px]">
          {/* LEFT: Field toggles (LightBurn "Objects" list) */}
          <section aria-labelledby="studio-fields-title" className={`${panelClass} order-2 lg:order-1 border-t lg:border-t-0 lg:border-r border-[var(--border-default)]`}>
            <div className="shrink-0 px-4 pt-3 pb-2 flex items-center justify-between gap-2">
              <h3 id="studio-fields-title" className={sectionTitle}>
                Fields on medal
              </h3>
              <div className="flex items-center gap-1">
                <button type="button" onClick={() => setAllVisible(true)} className="min-h-8 px-2 rounded-md text-xs font-semibold text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]">
                  All on
                </button>
                <button type="button" onClick={() => setAllVisible(false)} className="min-h-8 px-2 rounded-md text-xs font-semibold text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]">
                  All off
                </button>
              </div>
            </div>
            <ul className="lg:flex-1 lg:min-h-0 lg:overflow-y-auto px-2 pb-2 space-y-1">
              {template.items.map((item) => {
                const text = fieldText(item);
                const selected = item.id === selectedId;
                const flagged = warningItemIds.has(item.id);
                return (
                  <li
                    key={item.id}
                    className={`flex items-center gap-2 rounded-lg border px-2 py-1.5 ${
                      selected ? 'border-red-600 bg-red-500/[0.08]' : 'border-transparent hover:bg-[var(--surface-hover)]'
                    }`}
                  >
                    <input
                      id={`studio-toggle-${item.id}`}
                      type="checkbox"
                      checked={item.visible}
                      onChange={(event) => updateItem(item.id, { visible: event.target.checked })}
                      className="w-4 h-4 accent-red-700 shrink-0"
                      aria-label={`Show ${item.label} on medal`}
                    />
                    <button
                      type="button"
                      onClick={() => setSelectedId(item.id)}
                      className="min-w-0 flex-1 text-left min-h-9"
                    >
                      <span className="flex items-center gap-1 text-xs font-semibold text-[var(--text-primary)]">
                        {flagged && <AlertTriangle className="w-3 h-3 text-amber-600 shrink-0" aria-label="Has a warning" />}
                        <span className="truncate">{item.label}</span>
                      </span>
                      <span className={`block truncate text-xs ${item.visible ? 'text-[var(--text-secondary)]' : 'text-[var(--text-secondary)]/60 line-through'}`}>
                        {item.visible ? text || 'Empty for this runner' : 'Hidden'}
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void copy(`field_${item.id}`, text, `Copied ${item.label}.`)}
                      disabled={!text}
                      aria-label={`Copy ${item.label}`}
                      title="Copy text"
                      className="w-8 h-8 shrink-0 rounded-md flex items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--surface-card)] hover:text-[var(--text-primary)] disabled:opacity-30"
                    >
                      {copiedKey === `field_${item.id}` ? (
                        <Check className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400" aria-hidden="true" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
            <div className="shrink-0 p-3 border-t border-[var(--border-subtle)]">
              <button
                type="button"
                onClick={addStaticItem}
                className="w-full min-h-11 lg:min-h-9 rounded-lg border border-dashed border-[var(--border-default)] text-xs font-semibold text-[var(--text-primary)] hover:bg-[var(--surface-hover)] inline-flex items-center justify-center gap-2"
              >
                <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                Add custom text
              </button>
            </div>
          </section>

          {/* CENTER: Workspace canvas */}
          <section aria-label="Medal workspace preview" className="order-1 lg:order-2 shrink-0 lg:shrink min-h-[420px] lg:min-h-0 flex flex-col bg-[#d4d4d8] dark:bg-[#27272a]">
            <div className="shrink-0 flex items-center justify-between gap-2 px-3 py-2 border-b border-[var(--border-default)] bg-[var(--surface-card)]">
              <p className="text-xs text-[var(--text-secondary)] truncate">
                {isSample ? 'Sample runner shown. Scan or queue a runner to preview real data.' : `Bib #${refCode} · ${order.runnerName}`}
                {runnerOverrides ? ' · edited for this runner' : ''}
              </p>
              <div className="flex items-center gap-1 shrink-0" role="group" aria-label="Zoom">
                <button
                  type="button"
                  onClick={() => setZoom((z) => ZOOM_LEVELS[Math.max(0, ZOOM_LEVELS.indexOf(z as (typeof ZOOM_LEVELS)[number]) - 1)])}
                  disabled={zoom === ZOOM_LEVELS[0]}
                  aria-label="Zoom out"
                  className="w-9 h-9 rounded-lg border border-[var(--border-default)] flex items-center justify-center hover:bg-[var(--surface-hover)] disabled:opacity-40"
                >
                  <Minus className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
                <span className="w-12 text-center text-xs font-mono tabular-nums text-[var(--text-primary)]">{zoom === 1 ? 'Fit' : `${zoom}x`}</span>
                <button
                  type="button"
                  onClick={() => setZoom((z) => ZOOM_LEVELS[Math.min(ZOOM_LEVELS.length - 1, ZOOM_LEVELS.indexOf(z as (typeof ZOOM_LEVELS)[number]) + 1)])}
                  disabled={zoom === ZOOM_LEVELS[ZOOM_LEVELS.length - 1]}
                  aria-label="Zoom in"
                  className="w-9 h-9 rounded-lg border border-[var(--border-default)] flex items-center justify-center hover:bg-[var(--surface-hover)] disabled:opacity-40"
                >
                  <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
              </div>
            </div>
            <div className="flex-1 min-h-0 overflow-auto p-3">
              <div
                className="mx-auto"
                style={{
                  width: `${zoom * 100}%`,
                  // At "Fit", cap the width so the whole medal stays visible vertically on desktop.
                  maxWidth: zoom === 1 ? `max(320px, calc((100dvh - 19rem) * ${((W + pad * 2) / (H + pad * 2)).toFixed(4)}))` : undefined,
                }}
              >
                <svg
                  ref={svgRef}
                  role="application"
                  aria-label="Medal layout canvas. Select a text object, then use arrow keys to nudge it."
                  tabIndex={0}
                  viewBox={`${-pad} ${-pad} ${W + pad * 2} ${H + pad * 2}`}
                  className="block w-full h-auto rounded-lg shadow-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-red-600 touch-none"
                  onPointerMove={onCanvasPointerMove}
                  onPointerUp={endDrag}
                  onPointerCancel={endDrag}
                  onPointerDown={() => setSelectedId(null)}
                  onKeyDown={onCanvasKeyDown}
                >
                  <rect x={-pad} y={-pad} width={W + pad * 2} height={H + pad * 2} fill="#f4f4f5" />
                  {/* Rulers */}
                  {rulerMarks.xs.map((v) => (
                    <g key={`rx${v}`} pointerEvents="none">
                      <line x1={v} y1={-pad * 0.35} x2={v} y2={0} stroke="#71717a" strokeWidth={0.2} />
                      <text x={v} y={-pad * 0.45} fontSize={rulerFont} textAnchor="middle" fill="#52525b" fontFamily="Consolas, monospace">
                        {v}
                      </text>
                    </g>
                  ))}
                  {rulerMarks.ys.map((v) => (
                    <g key={`ry${v}`} pointerEvents="none">
                      <line x1={-pad * 0.35} y1={v} x2={0} y2={v} stroke="#71717a" strokeWidth={0.2} />
                      <text x={-pad * 0.45} y={v + rulerFont * 0.35} fontSize={rulerFont} textAnchor="end" fill="#52525b" fontFamily="Consolas, monospace">
                        {v}
                      </text>
                    </g>
                  ))}
                  {/* Work area + grid */}
                  <rect x={0} y={0} width={W} height={H} fill="#ffffff" pointerEvents="none" />
                  {gridLines.map((line) => (
                    <line
                      key={line.key}
                      x1={line.x1}
                      y1={line.y1}
                      x2={line.x2}
                      y2={line.y2}
                      stroke={line.major ? '#c4c4cc' : line.mid ? '#dcdce2' : '#ececf0'}
                      strokeWidth={line.major ? 0.18 : 0.1}
                      pointerEvents="none"
                    />
                  ))}
                  {/* Medal outline + centre guides */}
                  {template.shape === 'circle' ? (
                    <ellipse cx={W / 2} cy={H / 2} rx={W / 2} ry={H / 2} fill="rgba(250,204,21,0.10)" stroke="#a16207" strokeWidth={0.35} pointerEvents="none" />
                  ) : (
                    <rect x={0} y={0} width={W} height={H} fill="rgba(250,204,21,0.10)" stroke="#a16207" strokeWidth={0.35} pointerEvents="none" />
                  )}
                  <line x1={W / 2} y1={0} x2={W / 2} y2={H} stroke="#60a5fa" strokeWidth={0.15} strokeDasharray="1 1" pointerEvents="none" />
                  <line x1={0} y1={H / 2} x2={W} y2={H / 2} stroke="#60a5fa" strokeWidth={0.15} strokeDasharray="1 1" pointerEvents="none" />
                  {/* Empty-slot placeholders (never exported) */}
                  {placeholderItems.map((item) => (
                    <text
                      key={`ph_${item.id}`}
                      x={item.x}
                      y={item.y + item.heightMm / 2}
                      textAnchor={item.align === 'left' ? 'start' : item.align === 'right' ? 'end' : 'middle'}
                      fontSize={getPreviewFontSizeMm(item, item.heightMm) * 0.8}
                      fontFamily={engravingCssFontFamily(item.fontFamily)}
                      fill="#a1a1aa"
                      style={{ cursor: 'move', userSelect: 'none' }}
                      onPointerDown={(event) => beginMove(event, item)}
                    >
                      [{item.label}]
                    </text>
                  ))}
                  {resolved.map(renderText)}
                </svg>
              </div>
              <p className="mt-2 text-center text-xs text-[var(--text-secondary)]">
                Drag text to move (0.5 mm snap, hold Alt for 0.1 mm). Drag the corner square to resize. Arrow keys nudge.
              </p>
            </div>
          </section>

          {/* RIGHT: Properties */}
          <section aria-labelledby="studio-props-title" className={`${panelClass} order-3 border-t lg:border-t-0 lg:border-l border-[var(--border-default)]`}>
            <div className="lg:flex-1 lg:min-h-0 lg:overflow-y-auto p-4 space-y-4">
              {selectedItem ? (
                <>
                  <div className="flex items-center justify-between gap-2">
                    <h3 id="studio-props-title" className={sectionTitle}>
                      {selectedItem.label}
                    </h3>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => updateItem(selectedItem.id, { visible: !selectedItem.visible })}
                        aria-label={selectedItem.visible ? 'Hide this field' : 'Show this field'}
                        title={selectedItem.visible ? 'Hide' : 'Show'}
                        className="w-9 h-9 rounded-lg border border-[var(--border-default)] flex items-center justify-center hover:bg-[var(--surface-hover)]"
                      >
                        {selectedItem.visible ? <Eye className="w-4 h-4" aria-hidden="true" /> : <EyeOff className="w-4 h-4" aria-hidden="true" />}
                      </button>
                      {selectedItem.source === 'static' && (
                        <button
                          type="button"
                          onClick={() => removeItem(selectedItem.id)}
                          aria-label="Delete custom text"
                          title="Delete"
                          className="w-9 h-9 rounded-lg border border-[var(--border-default)] flex items-center justify-center text-red-700 dark:text-red-400 hover:bg-red-600/10"
                        >
                          <Trash2 className="w-4 h-4" aria-hidden="true" />
                        </button>
                      )}
                    </div>
                  </div>

                  {selectedItem.source === 'static' ? (
                    <div className="space-y-3">
                      <label className="flex flex-col gap-1">
                        <span className="text-xs text-[var(--text-secondary)]">Label</span>
                        <input
                          value={selectedItem.label}
                          maxLength={40}
                          onChange={(event) => updateItem(selectedItem.id, { label: event.target.value })}
                          className={inputClass}
                        />
                      </label>
                      <label className="flex flex-col gap-1">
                        <span className="text-xs text-[var(--text-secondary)]">Text (same for every runner)</span>
                        <input
                          value={selectedItem.staticText}
                          maxLength={ENGRAVING_LIMITS.maxTextLength}
                          onChange={(event) => updateItem(selectedItem.id, { staticText: event.target.value })}
                          className={inputClass}
                        />
                      </label>
                    </div>
                  ) : (
                    <div className="space-y-1">
                      <label htmlFor="studio-runner-value" className="text-xs text-[var(--text-secondary)]">
                        {ENGRAVING_FIELD_LABELS[selectedItem.source]} for this runner
                      </label>
                      <div className="flex items-center gap-1">
                        <input
                          id="studio-runner-value"
                          value={runnerOverrides?.[selectedItem.source] ?? baseValues[selectedItem.source]}
                          maxLength={ENGRAVING_LIMITS.maxTextLength}
                          disabled={isSample}
                          onChange={(event) => setRunnerOverride(selectedItem.source as EngravingFieldKey, event.target.value)}
                          className={inputClass}
                        />
                        {typeof runnerOverrides?.[selectedItem.source] === 'string' && (
                          <button
                            type="button"
                            onClick={() => setRunnerOverride(selectedItem.source as EngravingFieldKey, null)}
                            aria-label="Reset to race data"
                            title="Reset to race data"
                            className="w-9 h-9 shrink-0 rounded-lg border border-[var(--border-default)] flex items-center justify-center hover:bg-[var(--surface-hover)]"
                          >
                            <RotateCcw className="w-4 h-4" aria-hidden="true" />
                          </button>
                        )}
                      </div>
                      <p className="text-xs text-[var(--text-secondary)]">
                        {isSample
                          ? 'Sample data. Select a real runner to edit values.'
                          : typeof runnerOverrides?.[selectedItem.source] === 'string'
                            ? 'Edited for this runner only. Other runners keep their own data.'
                            : 'Filled from race data. Typing here changes this runner only.'}
                      </p>
                    </div>
                  )}

                  <div className="grid grid-cols-2 gap-2">
                    <label className="flex flex-col gap-1">
                      <span className="text-xs text-[var(--text-secondary)]">Prefix</span>
                      <input
                        value={selectedItem.prefix}
                        maxLength={ENGRAVING_LIMITS.maxAffixLength}
                        placeholder="e.g. BIB "
                        onChange={(event) => updateItem(selectedItem.id, { prefix: event.target.value })}
                        className={inputClass}
                      />
                    </label>
                    <label className="flex flex-col gap-1">
                      <span className="text-xs text-[var(--text-secondary)]">Suffix</span>
                      <input
                        value={selectedItem.suffix}
                        maxLength={ENGRAVING_LIMITS.maxAffixLength}
                        placeholder="e.g.  FINISHER"
                        onChange={(event) => updateItem(selectedItem.id, { suffix: event.target.value })}
                        className={inputClass}
                      />
                    </label>
                  </div>

                  {selectedItem.source === 'finishingTime' && (
                    <label className="flex flex-col gap-1">
                      <span className="text-xs text-[var(--text-secondary)]">Time format</span>
                      <select
                        value={selectedItem.timeFormat}
                        onChange={(event) =>
                          updateItem(selectedItem.id, { timeFormat: event.target.value as EngravingTextItem['timeFormat'] })
                        }
                        className={inputClass}
                      >
                        <option value="full">01:58:42.37 (hundredths)</option>
                        <option value="hms">01:58:42</option>
                        <option value="short">1:58:42</option>
                      </select>
                    </label>
                  )}

                  <div className="border-t border-[var(--border-subtle)] pt-4 space-y-3">
                    <h4 className={sectionTitle}>Position and size</h4>
                    <div className="grid grid-cols-2 gap-2">
                      <NumberField id="studio-x" label="X (from left)" value={selectedItem.x} min={-W} max={W * 2} onCommit={(x) => updateItem(selectedItem.id, { x })} />
                      <NumberField id="studio-y" label="Y (from top)" value={selectedItem.y} min={-H} max={H * 2} onCommit={(y) => updateItem(selectedItem.id, { y })} />
                      <NumberField
                        id="studio-h"
                        label="Text height"
                        value={selectedItem.heightMm}
                        min={ENGRAVING_LIMITS.minTextHeightMm}
                        max={ENGRAVING_LIMITS.maxTextHeightMm}
                        onCommit={(heightMm) => updateItem(selectedItem.id, { heightMm })}
                      />
                      <NumberField
                        id="studio-maxw"
                        label="Fit width (0 = off)"
                        value={selectedItem.maxWidthMm}
                        min={0}
                        max={ENGRAVING_LIMITS.maxSizeMm}
                        step={0.5}
                        onCommit={(maxWidthMm) => updateItem(selectedItem.id, { maxWidthMm })}
                      />
                    </div>
                    {(() => {
                      const entry = resolvedById.get(selectedItem.id);
                      if (!entry || entry.heightMm === selectedItem.heightMm) return null;
                      return (
                        <p className="text-xs text-[var(--text-secondary)]">
                          Shrunk to {round2(entry.heightMm)} mm so this runner's text fits {selectedItem.maxWidthMm} mm.
                        </p>
                      );
                    })()}
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => updateItem(selectedItem.id, { x: W / 2 })}
                        className="flex-1 min-h-9 rounded-lg border border-[var(--border-default)] text-xs font-semibold hover:bg-[var(--surface-hover)]"
                      >
                        Center horizontally
                      </button>
                      <button
                        type="button"
                        onClick={() => updateItem(selectedItem.id, { y: H / 2 })}
                        className="flex-1 min-h-9 rounded-lg border border-[var(--border-default)] text-xs font-semibold hover:bg-[var(--surface-hover)]"
                      >
                        Center vertically
                      </button>
                    </div>
                  </div>

                  <div className="border-t border-[var(--border-subtle)] pt-4 space-y-3">
                    <h4 className={sectionTitle}>Font</h4>
                    <label className="flex flex-col gap-1">
                      <span className="text-xs text-[var(--text-secondary)]">Font family (must match a font installed for LightBurn)</span>
                      <input
                        list="studio-font-presets"
                        value={selectedItem.fontFamily}
                        maxLength={ENGRAVING_LIMITS.maxFontLength}
                        onChange={(event) => updateItem(selectedItem.id, { fontFamily: event.target.value.replace(/[,"]/g, '') })}
                        onBlur={(event) => {
                          if (!event.target.value.trim()) updateItem(selectedItem.id, { fontFamily: 'Arial' });
                        }}
                        className={inputClass}
                        style={{ fontFamily: engravingCssFontFamily(selectedItem.fontFamily) }}
                      />
                      <datalist id="studio-font-presets">
                        {ENGRAVING_FONT_PRESETS.map((font) => (
                          <option key={font} value={font} />
                        ))}
                      </datalist>
                    </label>
                    {!isEngravingFontInstalled(selectedItem.fontFamily) && (
                      <p className="text-xs text-amber-700 dark:text-amber-400">
                        Not installed on this computer. Install it or pick another font so LightBurn shows the same letters.
                      </p>
                    )}
                    <div className="flex items-center gap-2" role="group" aria-label="Text style and alignment">
                      <ToggleButton pressed={selectedItem.bold} onClick={() => updateItem(selectedItem.id, { bold: !selectedItem.bold })} label="Bold">
                        <Bold className="w-4 h-4" aria-hidden="true" />
                      </ToggleButton>
                      <ToggleButton pressed={selectedItem.italic} onClick={() => updateItem(selectedItem.id, { italic: !selectedItem.italic })} label="Italic">
                        <Italic className="w-4 h-4" aria-hidden="true" />
                      </ToggleButton>
                      <ToggleButton pressed={selectedItem.uppercase} onClick={() => updateItem(selectedItem.id, { uppercase: !selectedItem.uppercase })} label="All caps">
                        <CaseUpper className="w-4 h-4" aria-hidden="true" />
                      </ToggleButton>
                      <span className="w-px h-6 bg-[var(--border-subtle)]" aria-hidden="true" />
                      <ToggleButton pressed={selectedItem.align === 'left'} onClick={() => updateItem(selectedItem.id, { align: 'left' })} label="Align left">
                        <AlignLeft className="w-4 h-4" aria-hidden="true" />
                      </ToggleButton>
                      <ToggleButton pressed={selectedItem.align === 'center'} onClick={() => updateItem(selectedItem.id, { align: 'center' })} label="Align center">
                        <AlignCenter className="w-4 h-4" aria-hidden="true" />
                      </ToggleButton>
                      <ToggleButton pressed={selectedItem.align === 'right'} onClick={() => updateItem(selectedItem.id, { align: 'right' })} label="Align right">
                        <AlignRight className="w-4 h-4" aria-hidden="true" />
                      </ToggleButton>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => setSelectedId(null)}
                    className="w-full min-h-9 rounded-lg text-xs font-semibold text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
                  >
                    Done, show medal settings
                  </button>
                </>
              ) : (
                <>
                  <h3 id="studio-props-title" className={sectionTitle}>
                    Medal
                  </h3>
                  <label className="flex flex-col gap-1">
                    <span className="text-xs text-[var(--text-secondary)]">Layout name</span>
                    <input value={template.name} maxLength={60} onChange={(event) => updateTemplate({ name: event.target.value })} className={inputClass} />
                  </label>
                  <div className="flex flex-col gap-1">
                    <span className="text-xs text-[var(--text-secondary)]" id="studio-shape-label">
                      Shape
                    </span>
                    <div className="grid grid-cols-2 gap-2" role="group" aria-labelledby="studio-shape-label">
                      {(['circle', 'rect'] as const).map((shape) => (
                        <button
                          key={shape}
                          type="button"
                          aria-pressed={template.shape === shape}
                          onClick={() => updateTemplate({ shape })}
                          className={`min-h-9 rounded-lg border text-xs font-semibold ${
                            template.shape === shape
                              ? 'bg-red-700 border-red-700 text-white'
                              : 'border-[var(--border-default)] hover:bg-[var(--surface-hover)]'
                          }`}
                        >
                          {shape === 'circle' ? 'Round' : 'Rectangle'}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <NumberField id="studio-w" label="Width" value={W} min={ENGRAVING_LIMITS.minSizeMm} max={ENGRAVING_LIMITS.maxSizeMm} step={1} onCommit={(widthMm) => updateTemplate({ widthMm })} />
                    <NumberField id="studio-hh" label="Height" value={H} min={ENGRAVING_LIMITS.minSizeMm} max={ENGRAVING_LIMITS.maxSizeMm} step={1} onCommit={(heightMm) => updateTemplate({ heightMm })} />
                  </div>

                  <div className="border-t border-[var(--border-subtle)] pt-4 space-y-3">
                    <h4 className={sectionTitle}>LightBurn file</h4>
                    <div className="grid grid-cols-2 gap-2">
                      <NumberField
                        id="studio-cx"
                        label="Medal center X"
                        value={template.lightburn.centerXmm}
                        min={-ENGRAVING_LIMITS.maxBedMm}
                        max={ENGRAVING_LIMITS.maxBedMm}
                        step={0.5}
                        onCommit={(centerXmm) => updateLightBurn({ centerXmm })}
                      />
                      <NumberField
                        id="studio-cy"
                        label="Medal center Y"
                        value={template.lightburn.centerYmm}
                        min={-ENGRAVING_LIMITS.maxBedMm}
                        max={ENGRAVING_LIMITS.maxBedMm}
                        step={0.5}
                        onCommit={(centerYmm) => updateLightBurn({ centerYmm })}
                      />
                    </div>
                    <p className="text-xs text-[var(--text-secondary)]">Set this to your jig position so every file lands on the medal.</p>
                    <label className="flex flex-col gap-1">
                      <span className="text-xs text-[var(--text-secondary)]">Layer mode</span>
                      <select
                        value={template.lightburn.layerMode}
                        onChange={(event) => updateLightBurn({ layerMode: event.target.value === 'line' ? 'line' : 'fill' })}
                        className={inputClass}
                      >
                        <option value="fill">Fill (engrave letters solid)</option>
                        <option value="line">Line (trace letter outlines)</option>
                      </select>
                    </label>
                    <div className="grid grid-cols-2 gap-2">
                      <NumberField id="studio-speed" label="Speed" suffix="mm/s" value={template.lightburn.speedMmS} min={1} max={ENGRAVING_LIMITS.maxSpeed} step={1} onCommit={(speedMmS) => updateLightBurn({ speedMmS })} />
                      <NumberField id="studio-passes" label="Passes" suffix="x" value={template.lightburn.passes} min={1} max={20} step={1} onCommit={(passes) => updateLightBurn({ passes: Math.round(passes) })} />
                      <NumberField
                        id="studio-pmax"
                        label="Max power"
                        suffix="%"
                        value={template.lightburn.maxPowerPct}
                        min={0}
                        max={100}
                        step={1}
                        onCommit={(maxPowerPct) => updateLightBurn({ maxPowerPct, minPowerPct: Math.min(template.lightburn.minPowerPct, maxPowerPct) })}
                      />
                      <NumberField
                        id="studio-pmin"
                        label="Min power"
                        suffix="%"
                        value={template.lightburn.minPowerPct}
                        min={0}
                        max={template.lightburn.maxPowerPct}
                        step={1}
                        onCommit={(minPowerPct) => updateLightBurn({ minPowerPct })}
                      />
                    </div>
                    <label className="flex items-start gap-2 text-xs text-[var(--text-primary)]">
                      <input
                        type="checkbox"
                        checked={template.lightburn.includeOutline}
                        onChange={(event) => updateLightBurn({ includeOutline: event.target.checked })}
                        className="w-4 h-4 mt-0.5 accent-red-700"
                      />
                      <span>Add medal outline on layer C01 with output off (alignment guide only)</span>
                    </label>
                  </div>

                  <div className="border-t border-[var(--border-subtle)] pt-4 space-y-2">
                    <h4 className={sectionTitle}>Layout file</h4>
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={handleExportTemplate}
                        className="min-h-9 rounded-lg border border-[var(--border-default)] text-xs font-semibold hover:bg-[var(--surface-hover)] inline-flex items-center justify-center gap-1"
                      >
                        <FileDown className="w-3.5 h-3.5" aria-hidden="true" />
                        Export
                      </button>
                      <button
                        type="button"
                        onClick={() => importInputRef.current?.click()}
                        className="min-h-9 rounded-lg border border-[var(--border-default)] text-xs font-semibold hover:bg-[var(--surface-hover)] inline-flex items-center justify-center gap-1"
                      >
                        <FileUp className="w-3.5 h-3.5" aria-hidden="true" />
                        Import
                      </button>
                    </div>
                    <input
                      ref={importInputRef}
                      type="file"
                      accept=".json,application/json"
                      className="sr-only"
                      tabIndex={-1}
                      aria-label="Import engraving layout file"
                      onChange={(event) => {
                        const file = event.target.files?.[0];
                        event.target.value = '';
                        if (file) void handleImportTemplate(file);
                      }}
                    />
                    <button
                      type="button"
                      onClick={() => {
                        setTemplate({ ...createDefaultEngravingTemplate(), updatedAt: new Date().toISOString() });
                        setSelectedId(null);
                      }}
                      className="w-full min-h-9 rounded-lg text-xs font-semibold text-red-700 dark:text-red-400 hover:bg-red-600/10 inline-flex items-center justify-center gap-1"
                    >
                      <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                      Reset to default layout
                    </button>
                  </div>
                </>
              )}
            </div>
          </section>
        </div>

        {/* Footer: warnings + output actions */}
        <footer className="shrink-0 border-t border-[var(--border-default)] bg-[var(--surface-inset)] px-4 py-3 space-y-2">
          {warnings.length > 0 && (
            <ul aria-label="Pre-flight warnings" className="flex flex-col gap-1">
              {warnings.slice(0, 4).map((warning) => (
                <li key={`${warning.itemId || 'g'}_${warning.message}`} className="flex items-start gap-2 text-xs text-amber-800 dark:text-amber-300">
                  <AlertTriangle className="w-3.5 h-3.5 mt-px shrink-0" aria-hidden="true" />
                  <span>{warning.message}</span>
                </li>
              ))}
              {warnings.length > 4 && <li className="text-xs text-amber-800 dark:text-amber-300">+{warnings.length - 4} more</li>}
            </ul>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void copy('all', clipboardText, `Copied ${resolved.length} line${resolved.length === 1 ? '' : 's'}. Paste into a LightBurn text object.`)}
              disabled={resolved.length === 0}
              className="min-h-11 px-4 rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] hover:bg-[var(--surface-hover)] text-xs font-semibold text-[var(--text-primary)] inline-flex items-center gap-2 disabled:opacity-40"
            >
              {copiedKey === 'all' ? <Check className="w-4 h-4 text-emerald-700 dark:text-emerald-400" aria-hidden="true" /> : <Copy className="w-4 h-4" aria-hidden="true" />}
              Copy all text
            </button>
            {canExport && (
              <button
                type="button"
                onClick={handleDownloadLightBurn}
                disabled={resolved.length === 0}
                className="min-h-11 px-4 rounded-xl bg-red-700 hover:bg-red-600 text-white text-xs font-semibold inline-flex items-center gap-2 disabled:opacity-40"
              >
                <FileDown className="w-4 h-4" aria-hidden="true" />
                Download LightBurn file (.lbrn2)
              </button>
            )}
            {statusAction}
            {!isSample && (
              <span className="text-xs text-[var(--text-secondary)]">Status: {STATUS_LABEL[order.status]}</span>
            )}
            <span role="status" aria-live="polite" className="ml-auto text-xs">
              {flash && (
                <span className={flash.tone === 'success' ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-700 dark:text-red-400'}>
                  {flash.text}
                </span>
              )}
            </span>
          </div>
          <p className="hidden sm:block text-xs text-[var(--text-secondary)]">
            Tip: in Chrome downloads, open the file menu and choose "Always open files of this type". After that, one click opens the runner straight in LightBurn.
          </p>
        </footer>
      </div>
    </DialogSurface>
  );
}
