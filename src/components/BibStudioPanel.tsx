import { ChangeEvent, useEffect, useMemo, useRef, useState } from 'react';
import { FileDown, FileSpreadsheet, ImagePlus, Printer, RefreshCw, Upload, WandSparkles } from 'lucide-react';
import { Race, RaceBibCustomField, RaceBibCustomFont, RaceBibFont, RaceBibLayout, RaceBibTemplate, RunnerProfile } from '../types';
import { generateRaceBibsPdf } from '../lib/raceBibPdf';
import { resizeImageToDataUrl } from '../lib/image';
import { ensureRaceBibCustomFont, raceBibFontFamily } from '../lib/raceBibFont';
import { MAX_ROSTER_ROWS, MAX_XLSX_BYTES, assertSafeImportFile } from '../lib/security';
import { readSpreadsheetSheets, sheetRowsToObjects } from '../lib/spreadsheet';
import { raceBibCustomFieldHasColumn, raceBibCustomFieldPreviewText, raceBibCustomFieldText, raceBibCustomFieldUsesRosterColumn, raceBibCustomFieldValue } from '../lib/raceBib';
import { useFormDraft } from '../hooks/useFormDraft';
import { AdminPageHeader, AdminPageShell } from './admin/AdminPageChrome';
import DraftStatusBanner from './ui/DraftStatusBanner';
import { useFeedback } from './ui/FeedbackProvider';

type StudioRow = { id: string; fullName: string; bibNumber: string; distance: string; extraValues: Record<string, string> };

const defaultLayout: RaceBibLayout = {
  bibNumberX: 50,
  bibNumberY: 48,
  raffleNumberX: 50,
  raffleNumberY: 88,
  runnerNameX: 50,
  runnerNameY: 70,
  bibNumberSize: 18,
  raffleNumberSize: 7,
  runnerNameSize: 6,
  bibNumberColor: '#FFFFFF',
  raffleNumberColor: '#FFFFFF',
  runnerNameColor: '#FFFFFF',
  bibNumberStrokeColor: '#000000',
  raffleNumberStrokeColor: '#000000',
  runnerNameStrokeColor: '#000000',
  bibNumberStrokeWidth: 0,
  raffleNumberStrokeWidth: 0,
  runnerNameStrokeWidth: 0,
  bibNumberShadowEnabled: true,
  raffleNumberShadowEnabled: true,
  runnerNameShadowEnabled: true,
  bibNumberFont: 'mono',
  raffleNumberFont: 'mono',
  runnerNameFont: 'display',
};

const cleanHeader = (value: unknown) => String(value || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
const cleanValue = (value: unknown) => String(value ?? '').trim();

function valueFromRow(row: Record<string, unknown>, choices: string[]): string {
  const entry = Object.entries(row).find(([key]) => choices.includes(cleanHeader(key)));
  return cleanValue(entry?.[1]);
}

function CustomFieldControls({ field, index, customFont, hasRosterColumn, onChange, onRemove }: {
  field: RaceBibCustomField;
  index: number;
  customFont?: RaceBibCustomFont;
  hasRosterColumn: boolean;
  onChange: (patch: Partial<RaceBibCustomField>) => void;
  onRemove: () => void;
}) {
  const valueSource = field.valueSource ?? (hasRosterColumn ? 'roster-column' : 'bib-number');
  return (
    <fieldset className="space-y-3 rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] p-3">
      <legend className="px-1 text-xs font-semibold text-[var(--text-primary)]">Custom field {index + 1}</legend>
      <div className="grid grid-cols-1 gap-3">
        <label className="block text-xs font-semibold text-[var(--text-secondary)]">
          Field name (not printed)
          <input value={field.label} maxLength={32} placeholder="Meal stub" onChange={(event) => onChange({ label: event.target.value })} className="mt-1 min-h-11 w-full glass-inset px-3 py-2 text-sm text-[var(--text-primary)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-700" />
        </label>
        <label className="block text-xs font-semibold text-[var(--text-secondary)]">
          Value source
          <select value={valueSource} onChange={(event) => onChange({ valueSource: event.target.value === 'roster-column' ? 'roster-column' : 'bib-number' })} className="mt-1 min-h-11 w-full glass-inset px-2 py-2 text-xs font-semibold text-[var(--text-primary)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-700">
            <option value="bib-number">Race bib number</option>
            <option value="roster-column">Roster column</option>
          </select>
        </label>
        {valueSource === 'roster-column' && <label className="block text-xs font-semibold text-[var(--text-secondary)]">
          Roster column
          <input value={field.sourceColumn} list="bib-studio-roster-columns" maxLength={64} placeholder="Meal Stub" onChange={(event) => onChange({ sourceColumn: event.target.value })} className="mt-1 min-h-11 w-full glass-inset px-3 py-2 text-sm text-[var(--text-primary)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-700" />
        </label>}
      </div>
      <Range label="X position" value={field.x} min={5} max={95} suffix="%" onChange={(value) => onChange({ x: value })} />
      <Range label="Y position" value={field.y} min={5} max={95} suffix="%" onChange={(value) => onChange({ y: value })} />
      <Range label="Size" value={field.size} min={3} max={16} step={0.5} onChange={(value) => onChange({ size: value })} />
      <div className="grid grid-cols-2 gap-2">
        <Color label="Text" value={field.color} onChange={(value) => onChange({ color: value })} />
        <Color label="Border" value={field.strokeColor} onChange={(value) => onChange({ strokeColor: value })} />
      </div>
      <Range label="Border thickness" value={field.strokeWidth} min={0} max={2} step={0.1} onChange={(value) => onChange({ strokeWidth: value })} />
      <label className="block text-xs font-semibold text-[var(--text-secondary)]">
        Font
        <select value={field.font} onChange={(event) => onChange({ font: event.target.value as RaceBibFont })} className="mt-1 min-h-11 w-full glass-inset px-2 py-2 text-xs font-semibold text-[var(--text-primary)]">
          <option value="display">Racing Bold</option>
          <option value="sans">Clean Sans</option>
          <option value="mono">Timing Mono</option>
          <option value="condensed">Condensed</option>
          {customFont && <option value="custom">Custom upload</option>}
        </select>
      </label>
      <label className="min-h-11 flex cursor-pointer items-center gap-2 text-xs font-semibold text-[var(--text-secondary)]">
        <input type="checkbox" checked={field.shadowEnabled} onChange={(event) => onChange({ shadowEnabled: event.target.checked })} className="rp-checkbox shrink-0" />
        Add text shadow
      </label>
      <button type="button" onClick={onRemove} className="min-h-11 w-full rounded-lg border border-red-700/30 px-3 py-2 text-xs font-semibold text-red-700 hover:bg-red-700/5 dark:text-red-400">Remove field</button>
    </fieldset>
  );
}

function parseRoster(rows: Record<string, unknown>[], namesAreOptional: boolean): { entries: StudioRow[]; rejected: number } {
  let rejected = 0;
  const usedBibs = new Set<string>();
  const entries = rows.flatMap((row, index) => {
    const fullName = valueFromRow(row, ['fullname', 'runnername', 'name']);
    const bibNumber = valueFromRow(row, ['racebibnumber', 'bibnumber', 'bib', 'racenumber']);
    const distance = valueFromRow(row, ['distance', 'km', 'category']) || 'General';
    const bibKey = bibNumber.toUpperCase();
    if ((!namesAreOptional && !fullName) || !bibNumber || usedBibs.has(bibKey)) {
      rejected += 1;
      return [];
    }
    usedBibs.add(bibKey);
    const extraValues = Object.fromEntries(Object.entries(row).map(([header, value]) => [header, cleanValue(value)]));
    return [{ id: `${index}-${bibKey}`, fullName, bibNumber, distance, extraValues }];
  });
  return { entries, rejected };
}

interface BibStudioDraftPayload {
  jobName: string;
  layout: RaceBibLayout;
  hideRunnerNames: boolean;
  showRaffleNumber: boolean;
  quickPrefix: string;
  quickStart: string;
  quickCount: string;
  quickDigits: string;
  quickDistance: string;
  rows: StudioRow[];
  customFields: RaceBibCustomField[];
}

export default function BibStudioPanel({ draftUid = 'bib-studio' }: { draftUid?: string }) {
  const { confirm } = useFeedback();
  const [jobName, setJobName] = useState('');
  const [rows, setRows] = useState<StudioRow[]>([]);
  const [templateImage, setTemplateImage] = useState('');
  const [distanceTemplates, setDistanceTemplates] = useState<Record<string, RaceBibTemplate>>({});
  const [layout, setLayout] = useState<RaceBibLayout>(defaultLayout);
  const [customFields, setCustomFields] = useState<RaceBibCustomField[]>([]);
  const [customFont, setCustomFont] = useState<RaceBibCustomFont>();
  const [customFontMessage, setCustomFontMessage] = useState('');
  const [hideRunnerNames, setHideRunnerNames] = useState(false);
  const [showRaffleNumber, setShowRaffleNumber] = useState(false);
  const [quickPrefix, setQuickPrefix] = useState('');
  const [quickStart, setQuickStart] = useState('1');
  const [quickCount, setQuickCount] = useState('10');
  const [quickDigits, setQuickDigits] = useState('3');
  const [quickDistance, setQuickDistance] = useState('General');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const fileInputRef = useRef<HTMLInputElement>(null);
  const templateInputRef = useRef<HTMLInputElement>(null);
  const customFontInputRef = useRef<HTMLInputElement>(null);
  const distanceInputRefs = useRef<Record<string, HTMLInputElement | null>>({});

  const bibDraftState = useMemo<BibStudioDraftPayload>(
    () => ({
      jobName,
      layout,
      hideRunnerNames,
      showRaffleNumber,
      quickPrefix,
      quickStart,
      quickCount,
      quickDigits,
      quickDistance,
      rows: rows.slice(0, 500),
      customFields,
    }),
    [
      jobName,
      layout,
      hideRunnerNames,
      showRaffleNumber,
      quickPrefix,
      quickStart,
      quickCount,
      quickDigits,
      quickDistance,
      customFields,
      rows,
    ],
  );
  const isBibDraftDirty = Boolean(
    jobName.trim() ||
      rows.length > 0 ||
      hideRunnerNames ||
      showRaffleNumber ||
      quickPrefix.trim() ||
      quickStart !== '1' ||
      quickCount !== '10' ||
      quickDigits !== '3' ||
      quickDistance !== 'General' ||
      customFields.length > 0 ||
      JSON.stringify(layout) !== JSON.stringify(defaultLayout),
  );
  const bibFormDraft = useFormDraft<BibStudioDraftPayload>({
    uid: draftUid,
    scope: 'bib-studio',
    entityKey: 'current',
    data: bibDraftState,
    isDirty: isBibDraftDirty,
    label: jobName.trim() || 'Bib print job',
    onRestore: (restored) => {
      setJobName(restored.jobName || '');
      if (restored.layout) setLayout({ ...defaultLayout, ...restored.layout });
      setHideRunnerNames(Boolean(restored.hideRunnerNames));
      setShowRaffleNumber(Boolean(restored.showRaffleNumber));
      setQuickPrefix(restored.quickPrefix || '');
      setQuickStart(restored.quickStart || '1');
      setQuickCount(restored.quickCount || '10');
      setQuickDigits(restored.quickDigits || '3');
      setQuickDistance(restored.quickDistance || 'General');
      const restoredRows = Array.isArray(restored.rows) ? restored.rows : [];
      if (Array.isArray(restored.rows)) setRows(restoredRows);
      if (Array.isArray(restored.customFields)) {
        setCustomFields(restored.customFields.map((field) => {
          if (field.valueSource === 'bib-number' || field.valueSource === 'roster-column') return field;
          const hasRosterColumn = restoredRows.some((row) => raceBibCustomFieldHasColumn(field, row.extraValues || {}));
          return { ...field, valueSource: hasRosterColumn ? 'roster-column' : 'bib-number' };
        }));
      }
    },
  });

  const distances = useMemo(() => [...new Set(rows.map((row) => row.distance).filter(Boolean))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })), [rows]);
  const preview = rows[0] || { fullName: 'RUNNER NAME', bibNumber: 'BIB-001', distance: 'General', extraValues: {} };
  const rosterColumns = Object.keys(rows[0]?.extraValues || {});

  useEffect(() => () => {
    if (customFont?.url.startsWith('blob:')) URL.revokeObjectURL(customFont.url);
  }, [customFont?.url]);

  const readRoster = async (file: File) => {
    setMessage('');
    try {
      assertSafeImportFile(file, MAX_XLSX_BYTES, /\.(xlsx|csv|tsv)$/i, 'Choose an Excel (.xlsx), CSV, or TSV file.');
      const sheets = await readSpreadsheetSheets(file, file.name, { maxSheets: 1, maxRows: MAX_ROSTER_ROWS + 1 });
      const firstSheet = sheets[0];
      if (!firstSheet) throw new Error('No worksheet was found in that file.');
      const parsed = sheetRowsToObjects(firstSheet.rows, { maxRows: MAX_ROSTER_ROWS });
      const { entries, rejected } = parseRoster(parsed, hideRunnerNames);
      if (entries.length === 0) throw new Error(`No valid rows found. Use ${hideRunnerNames ? 'Race Bib Number and Distance' : 'Full Name, Race Bib Number, and Distance'} columns.`);
      setRows(entries);
      setMessage(`${entries.length} bibs ready${rejected ? ` · ${rejected} duplicate or incomplete row${rejected === 1 ? '' : 's'} skipped` : ''}.`);
    } catch (error: any) {
      setMessage(error.message || 'Could not import the roster.');
    }
  };

  const onRosterSelected = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (file) void readRoster(file);
  };

  const loadTemplate = async (file: File, distance?: string) => {
    setBusy(true);
    setMessage('');
    try {
      const image = await resizeImageToDataUrl(file, 1200, 800, 0.84);
      if (distance) setDistanceTemplates((current) => ({ ...current, [distance]: { image, layout } }));
      else setTemplateImage(image);
    } catch (error: any) {
      setMessage(error.message || 'Could not process the bib artwork.');
    } finally {
      setBusy(false);
    }
  };

  const onTemplateSelected = (event: ChangeEvent<HTMLInputElement>, distance?: string) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (file) void loadTemplate(file, distance);
  };

  const onCustomFontSelected = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;

    const extension = file.name.split('.').pop()?.toLowerCase();
    if (!extension || !['woff2', 'woff', 'ttf', 'otf'].includes(extension)) {
      setCustomFontMessage('Choose a WOFF2, WOFF, TTF, or OTF font file.');
      return;
    }
    if (file.size > 1.5 * 1024 * 1024) {
      setCustomFontMessage('Keep the custom font under 1.5 MB so the PDF stays fast to prepare.');
      return;
    }

    const nextFont: RaceBibCustomFont = {
      family: `BibStudio-${Date.now()}`,
      name: file.name,
      url: URL.createObjectURL(file),
    };
    setBusy(true);
    setCustomFontMessage('Loading custom font...');
    try {
      await ensureRaceBibCustomFont(nextFont);
      setCustomFont(nextFont);
      setCustomFontMessage(`${file.name} is ready. Select Custom upload in any font menu.`);
    } catch {
      URL.revokeObjectURL(nextFont.url);
      setCustomFontMessage('This font could not load. Try another WOFF2, WOFF, TTF, or OTF file.');
    } finally {
      setBusy(false);
    }
  };

  const updateLayout = (patch: Partial<RaceBibLayout>) => {
    const cleanPatch = Object.fromEntries(
      Object.entries(patch).filter(([, value]) => value !== undefined),
    ) as Partial<RaceBibLayout>;
    setLayout((current) => ({ ...current, ...cleanPatch }));
    setDistanceTemplates((current) => {
      const next: Record<string, RaceBibTemplate> = {};
      for (const [distance, template] of Object.entries(current)) {
        next[distance] = { ...template, layout: { ...(template.layout ?? defaultLayout), ...cleanPatch } };
      }
      return next;
    });
  };

  const addCustomField = () => {
    setCustomFields((current) => [...current, {
      id: `custom-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
      label: '',
      sourceColumn: '',
      valueSource: 'bib-number',
      x: 50,
      y: 86,
      size: 6,
      color: '#FFFFFF',
      strokeColor: '#000000',
      strokeWidth: 0,
      font: 'mono',
      shadowEnabled: true,
    }]);
  };

  const updateCustomField = (id: string, patch: Partial<RaceBibCustomField>) => {
    setCustomFields((current) => current.map((field) => field.id === id ? { ...field, ...patch } : field));
  };

  const removeCustomFont = () => {
    updateLayout({
      ...(layout.bibNumberFont === 'custom' ? { bibNumberFont: 'mono' } : {}),
      ...(layout.runnerNameFont === 'custom' ? { runnerNameFont: 'display' } : {}),
      ...(layout.raffleNumberFont === 'custom' ? { raffleNumberFont: 'mono' } : {}),
    });
    setCustomFields((current) => current.map((field) => field.font === 'custom' ? { ...field, font: 'mono' } : field));
    setCustomFont(undefined);
    setCustomFontMessage('Custom font removed. Built-in font choices remain available.');
  };

  const createBlankBibs = async () => {
    const count = Math.floor(Number(quickCount));
    const firstNumber = Math.floor(Number(quickStart));
    const digits = Math.floor(Number(quickDigits));
    const prefix = quickPrefix.trim();
    const distance = quickDistance.trim() || 'General';
    if (!Number.isFinite(count) || count < 1 || count > 2000) return setMessage('Enter a quantity from 1 to 2,000 bibs.');
    if (!Number.isFinite(firstNumber) || firstNumber < 0) return setMessage('Enter a valid first bib number.');
    if (!Number.isFinite(digits) || digits < 1 || digits > 8) return setMessage('Use 1 to 8 digits for the bib sequence.');
    if (rows.length > 0) {
      const confirmed = await confirm({
        title: 'Replace current roster?',
        message: 'Current bib rows in the studio will be replaced with the new blank bib sequence.',
        confirmLabel: 'Replace roster',
        cancelLabel: 'Keep roster',
        destructive: true,
      });
      if (!confirmed) return;
    }

    const entries = Array.from({ length: count }, (_, index) => ({
      id: `blank-${prefix}-${firstNumber + index}`,
      fullName: '',
      bibNumber: `${prefix}${String(firstNumber + index).padStart(digits, '0')}`,
      distance,
      extraValues: {},
    }));
    setRows(entries);
    setHideRunnerNames(true);
    setMessage(`${count} blank race bib${count === 1 ? '' : 's'} ready: ${entries[0].bibNumber} to ${entries[entries.length - 1].bibNumber}.`);
  };

  const generate = async (distance?: string) => {
    if (!jobName.trim()) return setMessage('Enter the client or event name first.');
    if (rows.length === 0) return setMessage('Import a roster before generating the PDF.');
    if (!templateImage && Object.keys(distanceTemplates).length === 0) return setMessage('Upload a default bib design or a design for every distance.');
    if (customFields.some((field) => !field.label.trim() || (raceBibCustomFieldUsesRosterColumn(field, rows.some((row) => raceBibCustomFieldHasColumn(field, row.extraValues))) && !field.sourceColumn.trim()))) {
      return setMessage('Add a field name and choose a roster column for fields using roster values, or remove any unfinished fields.');
    }
    const selectedRows = distance ? rows.filter((row) => row.distance === distance) : rows;
    const missingColumns = customFields.filter((field) => (
      raceBibCustomFieldUsesRosterColumn(field, selectedRows.some((row) => raceBibCustomFieldHasColumn(field, row.extraValues)))
      && !selectedRows.some((row) => raceBibCustomFieldHasColumn(field, row.extraValues))
    ));
    const missingTemplate = selectedRows.find((row) => !distanceTemplates[row.distance]?.image && !templateImage);
    if (missingTemplate) return setMessage(`No design is available for ${missingTemplate.distance}. Upload its distance design or a default design.`);

    setBusy(true);
    setMessage('Preparing your print-ready PDF…');
    try {
      const race: Race = {
        id: `bib-studio-${Date.now()}`,
        name: jobName.trim(),
        date: new Date().toISOString().slice(0, 10),
        checkpoints: [],
        ageCategories: [],
        distances: distances.map((label, index) => ({ id: `studio-${index}`, km: index + 1, label, price: 0 })),
        inclusions: [],
        createdBy: 'bib-studio',
        createdAt: new Date().toISOString(),
        raceBibTemplateImage: templateImage || undefined,
        raceBibLayout: layout,
        raceBibCustomFont: customFont,
        raceBibShowRaffleNumber: showRaffleNumber,
        raceBibTemplatesByDistance: Object.keys(distanceTemplates).length ? distanceTemplates : undefined,
      };
      const now = new Date().toISOString();
      const runners: RunnerProfile[] = selectedRows.map((row, index) => ({
        uid: `studio-${index}`,
        raceId: race.id,
        fullName: hideRunnerNames ? '' : row.fullName,
        bibNumber: row.bibNumber,
        distance: row.distance,
        raceBibCustomValues: Object.fromEntries(customFields.map((field) => [
          field.id,
          raceBibCustomFieldValue(field, row.extraValues, row.bibNumber),
        ])),
        gender: 'male',
        age: 0,
        createdAt: now,
        isFreeSlot: hideRunnerNames,
      }));
      const count = await generateRaceBibsPdf(race, runners, distance, { customFields });
      const missingValuesNotice = missingColumns.length
        ? ` Custom values were left blank because no matching roster column was found for: ${missingColumns.map((field) => field.label).join(', ')}.`
        : '';
      setMessage(`${count} personalized race bib${count === 1 ? '' : 's'} downloaded as a print-ready PDF.${missingValuesNotice}`);
    } catch (error: any) {
      setMessage(error.message || 'Could not generate the PDF.');
    } finally {
      setBusy(false);
    }
  };

  const reset = () => {
    bibFormDraft.clearCurrentDraft();
    setJobName('');
    setRows([]);
    setTemplateImage('');
    setDistanceTemplates({});
    setLayout(defaultLayout);
    setCustomFields([]);
    setCustomFont(undefined);
    setCustomFontMessage('');
    setHideRunnerNames(false);
    setShowRaffleNumber(false);
    setQuickPrefix('');
    setQuickStart('1');
    setQuickCount('10');
    setQuickDigits('3');
    setQuickDistance('General');
    setMessage('New printing job ready.');
  };

  return (
    <AdminPageShell>
      <AdminPageHeader
        icon={<Printer className="w-5 h-5" aria-hidden="true" />}
        title="Race Bib Studio"
        subtitle="Standalone print service: import names and bib numbers, overlay them on artwork, and download two borderless bibs per A4 PDF page."
        actions={
          <button
            type="button"
            onClick={reset}
            className="min-h-11 shrink-0 rounded-xl border border-[var(--border-control)] bg-[var(--surface-inset)] hover:bg-[var(--surface-hover)] px-4 py-2 text-xs font-semibold text-[var(--text-primary)] cursor-pointer transition"
          >
            New Job
          </button>
        }
      />

      <DraftStatusBanner
        isOnline={bibFormDraft.isOnline}
        isDirty={isBibDraftDirty}
        lastSavedAt={bibFormDraft.lastSavedAt}
        hadOmittedLocalBinary={bibFormDraft.hadOmittedLocalBinary}
        pendingRecovery={bibFormDraft.pendingRecovery}
        entityNoun="bib print job"
        onRestore={() => bibFormDraft.restoreDraft()}
        onDiscard={() => reset()}
      />

      <div className="grid grid-cols-1 xl:grid-cols-[1fr_1.05fr] gap-6">
        <section className="glass-panel p-5 space-y-5">
          <div>
            <label htmlFor="bib-studio-job-name" className="block text-xs font-semibold uppercase tracking-widest text-[var(--text-secondary)] mb-2">Client / event name</label>
            <input id="bib-studio-job-name" value={jobName} onChange={(event) => setJobName(event.target.value)} placeholder="Example: Sumilao Trail Run 2026" className="w-full min-h-11 glass-inset px-4 py-3 text-sm font-semibold text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-violet-600/50" />
          </div>

          <div className="rounded-2xl border border-dashed border-violet-500/35 bg-violet-500/[0.03] p-4">
            <div className="flex items-start justify-between gap-3"><div><p className="text-xs font-semibold uppercase tracking-widest text-[var(--text-primary)]">1. Import roster</p><p className="mt-1 text-xs text-[var(--text-secondary)]">Excel, CSV, or TSV. Required columns: <strong>{hideRunnerNames ? 'Race Bib Number and Distance' : 'Full Name, Race Bib Number, and Distance'}</strong>.</p></div><FileSpreadsheet className="w-5 h-5 text-violet-700 dark:text-violet-400 shrink-0" aria-hidden="true" /></div>
            <label className="mt-4 min-h-11 flex cursor-pointer items-center gap-2 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] px-3 py-2 text-xs font-semibold text-[var(--text-primary)]"><input type="checkbox" checked={hideRunnerNames} onChange={(event) => setHideRunnerNames(event.target.checked)} className="rp-checkbox shrink-0" /> Do not print runner names <span className="text-xs font-normal text-[var(--text-secondary)]">(bib number only)</span></label>
            <input ref={fileInputRef} type="file" accept=".xlsx,.csv,.tsv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" className="hidden" onChange={onRosterSelected} />
            <button type="button" onClick={() => fileInputRef.current?.click()} disabled={busy} className="mt-4 min-h-11 w-full rounded-xl bg-violet-700 px-4 py-3 text-xs font-semibold uppercase tracking-widest text-white hover:bg-violet-800 disabled:opacity-60 flex items-center justify-center gap-2"><Upload className="w-4 h-4" aria-hidden="true" /> Upload roster</button>
            {rows.length > 0 && <div className="mt-3 rounded-xl bg-[var(--surface-inset)] px-3 py-2 text-xs text-[var(--text-secondary)]"><strong className="text-emerald-700 dark:text-emerald-400">{rows.length} bibs ready</strong> · {distances.join(', ')}</div>}
          </div>

          <div className="rounded-2xl border border-dashed border-amber-500/40 bg-amber-500/[0.04] p-4">
            <div className="flex items-start justify-between gap-3"><div><p className="text-xs font-semibold uppercase tracking-widest text-[var(--text-primary)]">Or create blank bibs</p><p className="mt-1 text-xs text-[var(--text-secondary)]">No roster needed. Choose the number range and we will generate bib-number-only PDFs.</p></div><WandSparkles className="w-5 h-5 text-amber-800 dark:text-amber-300 shrink-0" aria-hidden="true" /></div>
            <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4"><Field label="Prefix" value={quickPrefix} placeholder="Example: 5-" onChange={setQuickPrefix} /><Field label="First no." value={quickStart} inputMode="numeric" onChange={setQuickStart} /><Field label="Quantity" value={quickCount} inputMode="numeric" onChange={setQuickCount} /><Field label="Digits" value={quickDigits} inputMode="numeric" onChange={setQuickDigits} /></div>
            <div className="mt-3 grid grid-cols-1 sm:grid-cols-[1fr_auto] gap-3"><Field label="Distance / label" value={quickDistance} placeholder="Example: 5K" onChange={setQuickDistance} /><button type="button" onClick={() => void createBlankBibs()} disabled={busy} className="min-h-11 self-end rounded-xl bg-amber-500 px-4 py-2 text-xs font-semibold uppercase tracking-widest text-black hover:bg-amber-400 disabled:opacity-60">Create blank bibs</button></div>
            <p className="mt-2 text-xs text-[var(--text-secondary)]">Example: Prefix <strong>18-</strong>, First no. <strong>1</strong>, Digits <strong>3</strong> creates 18-001, 18-002, 18-003…</p>
          </div>

          <div>
            <div className="flex items-center justify-between gap-3 mb-2"><div><p className="text-xs font-semibold uppercase tracking-widest text-[var(--text-secondary)]">2. Default bib design</p><p className="mt-1 text-xs text-[var(--text-secondary)]">Recommended artwork: 1200 × 800 px, landscape 3:2.</p></div>{templateImage && <button type="button" onClick={() => setTemplateImage('')} className="min-h-11 px-2 text-xs font-semibold uppercase tracking-wide text-red-700 dark:text-red-400 hover:underline">Remove</button>}</div>
            <input ref={templateInputRef} type="file" accept="image/*" className="hidden" onChange={(event) => onTemplateSelected(event)} />
            {templateImage ? <button type="button" onClick={() => templateInputRef.current?.click()} className="group relative block w-full overflow-hidden rounded-2xl border border-[var(--border-default)]"><img src={templateImage} alt="Default bib design" className="aspect-[3/2] w-full object-cover" /><span className="absolute inset-x-0 bottom-0 bg-black/75 px-3 py-2 text-left text-xs font-semibold uppercase tracking-widest text-white opacity-0 transition group-hover:opacity-100 group-focus-visible:opacity-100">Replace default design</span></button> : <button type="button" onClick={() => templateInputRef.current?.click()} disabled={busy} className="min-h-11 w-full aspect-[3/2] rounded-2xl border-2 border-dashed border-[var(--border-default)] flex flex-col items-center justify-center gap-2 text-[var(--text-secondary)] hover:text-violet-700 dark:hover:text-violet-400 hover:border-violet-500/50 transition disabled:opacity-60"><ImagePlus className="w-7 h-7" aria-hidden="true" /><span className="text-xs font-semibold uppercase tracking-wide">Upload default design</span></button>}
          </div>

          {distances.length > 0 && <div className="space-y-3"><div><p className="text-xs font-semibold uppercase tracking-widest text-[var(--text-secondary)]">Optional distance designs</p><p className="mt-1 text-xs text-[var(--text-secondary)]">Use a different artwork for each distance; otherwise the default design is used.</p></div><div className="grid grid-cols-1 sm:grid-cols-2 gap-3">{distances.map((distance) => <div key={distance} className="glass-inset p-3"><div className="flex items-center justify-between gap-2"><span className="text-xs font-semibold text-[var(--text-primary)]">{distance}</span>{distanceTemplates[distance] && <button type="button" onClick={() => setDistanceTemplates((current) => { const next = { ...current }; delete next[distance]; return next; })} className="min-h-11 px-2 text-xs font-semibold uppercase text-red-700 dark:text-red-400">Remove</button>}</div><input ref={(node) => { distanceInputRefs.current[distance] = node; }} type="file" accept="image/*" className="hidden" onChange={(event) => onTemplateSelected(event, distance)} />{distanceTemplates[distance] ? <button type="button" onClick={() => distanceInputRefs.current[distance]?.click()} className="mt-2 w-full overflow-hidden rounded-lg border border-[var(--border-default)]"><img src={distanceTemplates[distance].image} alt={`${distance} bib design`} className="aspect-[3/2] w-full object-cover" /></button> : <button type="button" onClick={() => distanceInputRefs.current[distance]?.click()} className="mt-2 min-h-11 w-full rounded-lg border border-dashed border-[var(--border-default)] px-2 py-4 text-xs font-semibold uppercase tracking-wide text-violet-700 dark:text-violet-400 hover:bg-violet-500/5">Add {distance} design</button>}</div>)}</div></div>}
        </section>

        <section className="glass-panel p-5 space-y-5">
          <div>
            <p className="text-xs font-semibold uppercase tracking-widest text-[var(--text-secondary)]">3. Text & print layout</p>
            <p className="mt-1 text-xs text-[var(--text-secondary)]">Choose a text block, then adjust it while the live bib stays beside the controls. Settings apply to the default and all distance designs.</p>
          </div>
          <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,0.95fr)_minmax(280px,1.05fr)] xl:items-start">
            <div className="space-y-3 xl:sticky xl:top-4">
              <BibPreview
                templateImage={templateImage}
                previewImage={distanceTemplates[preview.distance]?.image}
                preview={preview}
                layout={layout}
                customFont={customFont}
                hideRunnerNames={hideRunnerNames}
                showRaffleNumber={showRaffleNumber}
                customFields={customFields}
              />
              <p id="bib-studio-preview-help" className="rounded-xl border border-violet-500/25 bg-violet-500/[0.05] px-3 py-2 text-xs text-[var(--text-secondary)]">Choose the race bib number or a roster column as the value source. Only the value prints, not the field name.</p>
            </div>
            <div className="space-y-4">
              <div className="rounded-2xl border border-violet-500/25 bg-violet-500/[0.04] p-4">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <p className="text-xs font-semibold uppercase tracking-widest text-[var(--text-primary)]">Custom font</p>
                    <p id="bib-studio-custom-font-help" className="mt-1 text-xs text-[var(--text-secondary)]">Add one font for this printing job. It stays on this device and is included in the PDF render.</p>
                  </div>
                  <input ref={customFontInputRef} type="file" accept=".woff2,.woff,.ttf,.otf,font/woff2,font/woff,font/ttf,font/otf,application/font-woff,application/x-font-ttf" className="hidden" onChange={(event) => void onCustomFontSelected(event)} />
                  <button type="button" onClick={() => customFontInputRef.current?.click()} disabled={busy} className="min-h-11 shrink-0 rounded-xl border border-violet-600/40 bg-[var(--surface-card)] px-4 py-2 text-xs font-semibold uppercase tracking-wide text-violet-700 hover:border-violet-700 hover:bg-violet-700 hover:text-white disabled:cursor-not-allowed disabled:opacity-60 dark:text-violet-400">{customFont ? 'Replace font' : 'Upload custom font'}</button>
                </div>
                {customFont && <div className="mt-3 flex items-center justify-between gap-3 rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] px-3 py-2"><p className="min-w-0 truncate text-xs font-semibold text-[var(--text-primary)]">Loaded: {customFont.name}</p><button type="button" onClick={removeCustomFont} className="min-h-11 shrink-0 px-2 text-xs font-semibold text-red-700 hover:underline dark:text-red-400">Remove</button></div>}
                {customFontMessage && <p role={customFontMessage.includes('could not') || customFontMessage.includes('Choose') || customFontMessage.includes('Keep') ? 'alert' : 'status'} className={`mt-3 rounded-xl px-3 py-2 text-xs font-semibold ${customFontMessage.includes('could not') || customFontMessage.includes('Choose') || customFontMessage.includes('Keep') ? 'bg-red-500/10 text-red-700 dark:text-red-400' : 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'}`}>{customFontMessage}</p>}
              </div>
              <label className="min-h-11 flex cursor-pointer items-center gap-2 rounded-xl border border-amber-500/25 bg-amber-500/[0.04] px-3 py-2 text-xs font-semibold text-[var(--text-primary)]"><input type="checkbox" checked={showRaffleNumber} onChange={(event) => setShowRaffleNumber(event.target.checked)} className="rp-checkbox shrink-0" /> Print raffle number at bottom <span className="text-xs font-normal text-[var(--text-secondary)]">(same as bib number)</span></label>
              <div className="space-y-4" aria-describedby="bib-studio-preview-help">
                <LayoutControls title="Bib number" layout={layout} customFont={customFont} onChange={updateLayout} prefix="bibNumber" />
                <LayoutControls title="Runner name" layout={layout} customFont={customFont} onChange={updateLayout} prefix="runnerName" />
                {showRaffleNumber && <LayoutControls title="Raffle number" layout={layout} customFont={customFont} onChange={updateLayout} prefix="raffleNumber" />}
                <section className="glass-inset p-4 space-y-3" aria-labelledby="bib-studio-custom-fields-title">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <h3 id="bib-studio-custom-fields-title" className="text-xs font-semibold uppercase tracking-widest text-[var(--text-primary)]">Extra print fields</h3>
                      <p className="mt-1 text-xs text-[var(--text-secondary)]">Choose the race bib number or map a roster column. Only the selected value prints.</p>
                    </div>
                    <button type="button" onClick={addCustomField} className="min-h-11 shrink-0 rounded-lg border border-[var(--border-control)] bg-[var(--surface-card)] px-3 py-2 text-xs font-semibold text-[var(--text-primary)] hover:bg-[var(--surface-hover)]">Add field</button>
                  </div>
                  {customFields.length === 0 ? (
                    <p className="rounded-lg border border-dashed border-[var(--border-default)] px-3 py-3 text-xs text-[var(--text-secondary)]">No extra fields. Add one for meal stubs, baggage tags, or another roster value.</p>
                  ) : (
                    <div className="space-y-3">
                      <datalist id="bib-studio-roster-columns">{rosterColumns.map((column) => <option key={column} value={column} />)}</datalist>
                      {customFields.map((field, index) => (
                        <CustomFieldControls
                          key={field.id}
                          field={field}
                          index={index}
                          customFont={customFont}
                          hasRosterColumn={rows.some((row) => raceBibCustomFieldHasColumn(field, row.extraValues))}
                          onChange={(patch) => updateCustomField(field.id, patch)}
                          onRemove={() => setCustomFields((current) => current.filter((entry) => entry.id !== field.id))}
                        />
                      ))}
                    </div>
                  )}
                </section>
              </div>
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <button type="button" onClick={() => void generate()} disabled={busy || rows.length === 0} className="min-h-11 rounded-xl bg-red-700 px-4 py-3 text-xs font-semibold uppercase tracking-widest text-white hover:bg-red-800 disabled:opacity-60 flex items-center justify-center gap-2">{busy ? <RefreshCw className="w-4 h-4 motion-safe:animate-spin" aria-hidden="true" /> : <FileDown className="w-4 h-4" aria-hidden="true" />} Download all PDF</button>
            {distances.length > 1 && <div className="grid grid-cols-2 gap-2">{distances.map((distance) => <button key={distance} type="button" onClick={() => void generate(distance)} disabled={busy} className="min-h-11 rounded-xl border border-violet-500/30 bg-violet-500/10 px-3 py-3 text-xs font-semibold uppercase tracking-wide text-violet-700 dark:text-violet-400 hover:bg-violet-700 hover:text-white disabled:opacity-60">{distance} PDF</button>)}</div>}
          </div>
          {message && <p role="status" className={`rounded-xl px-3 py-2 text-xs font-semibold ${message.includes('Custom values were left blank') ? 'bg-amber-500/10 text-amber-700 dark:text-amber-400' : message.includes('Could not') || message.includes('Enter ') || message.includes('Import ') || message.includes('No design') || message.includes('Add a field name') ? 'bg-red-500/10 text-red-700 dark:text-red-400' : 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'}`}>{message}</p>}
        </section>
      </div>
    </AdminPageShell>
  );
}

function previewTextShadow(enabled: boolean, size: number): string | undefined {
  if (!enabled) return undefined;
  return `0 ${Math.max(0.2, size * 0.025)}cqw ${Math.max(0.3, size * 0.035)}cqw rgba(0, 0, 0, 0.75)`;
}

function BibPreview({ templateImage, previewImage, preview, layout, customFont, hideRunnerNames, showRaffleNumber, customFields }: {
  templateImage: string;
  previewImage?: string;
  preview: Pick<StudioRow, 'fullName' | 'bibNumber' | 'distance' | 'extraValues'>;
  layout: RaceBibLayout;
  customFont?: RaceBibCustomFont;
  hideRunnerNames: boolean;
  showRaffleNumber: boolean;
  customFields: RaceBibCustomField[];
}) {
  const imageSrc = previewImage || templateImage;

  return (
    <figure className="overflow-hidden rounded-2xl border border-[var(--border-default)] bg-black">
      <div className="relative aspect-[3/2]" style={{ containerType: 'inline-size' }}>
        {imageSrc ? <img src={imageSrc} alt="Live race bib preview" className="absolute inset-0 h-full w-full object-cover" /> : <div className="absolute inset-0 grid place-items-center bg-gradient-to-br from-zinc-800 to-zinc-950 px-4 text-center text-xs text-zinc-300">Upload a design to preview</div>}
        {imageSrc && <>
          <span style={{ left: `${layout.bibNumberX}%`, top: `${layout.bibNumberY}%`, fontSize: `${layout.bibNumberSize || 18}cqw`, color: layout.bibNumberColor, fontFamily: raceBibFontFamily(layout.bibNumberFont, customFont), textShadow: previewTextShadow(layout.bibNumberShadowEnabled !== false, layout.bibNumberSize || 18), WebkitTextStroke: `${Math.max(0, layout.bibNumberStrokeWidth || 0)}cqw ${layout.bibNumberStrokeColor || '#000000'}`, paintOrder: 'stroke fill' }} className="absolute -translate-x-1/2 -translate-y-1/2 whitespace-nowrap font-black leading-none">{preview.bibNumber}</span>
          {showRaffleNumber && <span style={{ left: `${layout.raffleNumberX ?? 50}%`, top: `${layout.raffleNumberY ?? 88}%`, fontSize: `${layout.raffleNumberSize ?? 7}cqw`, color: layout.raffleNumberColor ?? '#FFFFFF', fontFamily: raceBibFontFamily(layout.raffleNumberFont ?? 'mono', customFont), textShadow: previewTextShadow(layout.raffleNumberShadowEnabled !== false, layout.raffleNumberSize ?? 7), WebkitTextStroke: `${Math.max(0, layout.raffleNumberStrokeWidth || 0)}cqw ${layout.raffleNumberStrokeColor || '#000000'}`, paintOrder: 'stroke fill' }} className="absolute -translate-x-1/2 -translate-y-1/2 whitespace-nowrap font-black leading-none">{preview.bibNumber}</span>}
          {!hideRunnerNames && <span style={{ left: `${layout.runnerNameX}%`, top: `${layout.runnerNameY}%`, fontSize: `${layout.runnerNameSize || 6}cqw`, color: layout.runnerNameColor, fontFamily: raceBibFontFamily(layout.runnerNameFont, customFont), textShadow: previewTextShadow(layout.runnerNameShadowEnabled !== false, layout.runnerNameSize || 6), WebkitTextStroke: `${Math.max(0, layout.runnerNameStrokeWidth || 0)}cqw ${layout.runnerNameStrokeColor || '#000000'}`, paintOrder: 'stroke fill' }} className="absolute -translate-x-1/2 -translate-y-1/2 max-w-[90%] truncate whitespace-nowrap font-black leading-none">{preview.fullName}</span>}
        </>}
        {customFields.map((field) => {
          const value = raceBibCustomFieldValue(field, preview.extraValues, preview.bibNumber);
          const text = raceBibCustomFieldPreviewText(value);
          return <span key={field.id} style={{ left: `${field.x}%`, top: `${field.y}%`, fontSize: `${field.size}cqw`, color: field.color, fontFamily: raceBibFontFamily(field.font, customFont), textShadow: previewTextShadow(field.shadowEnabled, field.size), WebkitTextStroke: `${Math.max(0, field.strokeWidth)}cqw ${field.strokeColor}`, paintOrder: 'stroke fill' }} className="absolute -translate-x-1/2 -translate-y-1/2 max-w-[90%] truncate whitespace-nowrap font-black leading-none">{text}</span>;
        })}
      </div>
      <figcaption className="border-t border-[var(--border-default)] bg-[var(--surface-inset)] px-3 py-2 text-xs font-semibold text-[var(--text-primary)]">Live race bib preview</figcaption>
    </figure>
  );
}

function LayoutControls({ title, layout, customFont, onChange, prefix }: { title: string; layout: RaceBibLayout; customFont?: RaceBibCustomFont; onChange: (patch: Partial<RaceBibLayout>) => void; prefix: 'bibNumber' | 'runnerName' | 'raffleNumber' }) {
  const isMainBib = prefix === 'bibNumber';
  const isName = prefix === 'runnerName';
  const defaultSize = isMainBib ? 18 : isName ? 6 : 7;
  const xKey = `${prefix}X` as const;
  const yKey = `${prefix}Y` as const;
  const sizeKey = `${prefix}Size` as const;
  const colorKey = `${prefix}Color` as const;
  const strokeColorKey = `${prefix}StrokeColor` as const;
  const strokeWidthKey = `${prefix}StrokeWidth` as const;
  const shadowKey = `${prefix}ShadowEnabled` as const;
  const fontKey = `${prefix}Font` as const;
  return <div className="glass-inset p-4 space-y-3"><p className="text-xs font-semibold uppercase tracking-widest text-[var(--text-primary)]">{title}</p><Range label="X position" value={layout[xKey] ?? 50} min={5} max={95} suffix="%" onChange={(value) => onChange({ [xKey]: value })} /><Range label="Y position" value={layout[yKey] ?? (isName ? 70 : isMainBib ? 48 : 88)} min={5} max={95} suffix="%" onChange={(value) => onChange({ [yKey]: value })} /><Range label="Size" value={layout[sizeKey] || defaultSize} min={isName ? 3 : isMainBib ? 8 : 3} max={isMainBib ? 30 : 16} step={0.5} onChange={(value) => onChange({ [sizeKey]: value })} /><div className="grid grid-cols-2 gap-2"><Color label="Text" value={layout[colorKey] || '#FFFFFF'} onChange={(value) => onChange({ [colorKey]: value })} /><Color label="Border" value={layout[strokeColorKey] || '#000000'} onChange={(value) => onChange({ [strokeColorKey]: value })} /></div><Range label="Border thickness" value={layout[strokeWidthKey] || 0} min={0} max={2} step={0.1} onChange={(value) => onChange({ [strokeWidthKey]: value })} /><label className="block text-xs font-semibold text-[var(--text-secondary)]">Font<select value={layout[fontKey] || (isName ? 'display' : 'mono')} onChange={(event) => onChange({ [fontKey]: event.target.value as RaceBibFont })} className="mt-1 min-h-11 w-full glass-inset px-2 py-2 text-xs font-semibold text-[var(--text-primary)]"><option value="display">Racing Bold</option><option value="sans">Clean Sans</option><option value="mono">Timing Mono</option><option value="condensed">Condensed</option></select></label></div>;
}

function Range({ label, value, min, max, step = 1, suffix = '', onChange }: { label: string; value: number; min: number; max: number; step?: number; suffix?: string; onChange: (value: number) => void }) {
  return <label className="block text-xs font-semibold text-[var(--text-secondary)]"><span className="flex justify-between gap-2"><span>{label}</span><span className="font-mono text-[var(--text-primary)]">{value}{suffix}</span></span><input className="mt-2 w-full accent-red-700" type="range" min={min} max={max} step={step} value={value} onChange={(event) => onChange(Number(event.target.value))} /></label>;
}

function Color({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  return <label className="text-xs font-semibold text-[var(--text-secondary)]">{label}<span className="mt-1 flex items-center gap-2"><input type="color" value={value} onChange={(event) => onChange(event.target.value)} className="h-11 w-11 rounded border-0 bg-transparent p-0" /><span className="font-mono text-xs text-[var(--text-primary)]">{value}</span></span></label>;
}

function Field({ label, value, placeholder, inputMode, onChange }: { label: string; value: string; placeholder?: string; inputMode?: 'numeric' | 'text'; onChange: (value: string) => void }) {
  return <label className="block text-xs font-semibold text-[var(--text-secondary)]">{label}<input value={value} placeholder={placeholder} inputMode={inputMode} onChange={(event) => onChange(event.target.value)} className="mt-1 min-h-11 w-full glass-inset px-3 py-2 text-xs font-semibold text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-amber-500/40" /></label>;
}
