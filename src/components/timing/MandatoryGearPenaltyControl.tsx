import { AlertTriangle, ShieldAlert } from 'lucide-react';
import { MISSING_GEAR_PRESET_ITEMS } from '../../lib/penalties';

interface MandatoryGearPenaltyControlProps {
  idPrefix: string;
  checked: boolean;
  note: string;
  onCheckedChange: (checked: boolean) => void;
  onNoteChange: (note: string) => void;
  disabled?: boolean;
  compact?: boolean;
  previewText?: string;
  cutoffWarning?: string;
}

export function MandatoryGearPenaltyControl({
  idPrefix,
  checked,
  note,
  onCheckedChange,
  onNoteChange,
  disabled = false,
  compact = false,
  previewText,
  cutoffWarning,
}: MandatoryGearPenaltyControlProps) {
  const checkboxId = `${idPrefix}-gear-penalty-checkbox`;
  const noteInputId = `${idPrefix}-missing-gear-note`;

  const applyPreset = (preset: string) => {
    const current = note.trim();
    if (!current) {
      onNoteChange(preset);
      return;
    }
    const existingItems = current
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean);
    const hasAlready = existingItems.some((item) => item.toLowerCase() === preset.toLowerCase());
    if (hasAlready) {
      onNoteChange(existingItems.filter((item) => item.toLowerCase() !== preset.toLowerCase()).join(', '));
      return;
    }
    onNoteChange([...existingItems, preset].join(', ').slice(0, 120));
  };

  return (
    <div
      className={`rounded-xl border transition-colors ${
        checked
          ? 'border-orange-700/45 bg-orange-500/10 dark:border-amber-400/45 dark:bg-amber-500/10'
          : 'border-[var(--border-default)] bg-[var(--surface-inset)]'
      } ${compact ? 'p-3 space-y-2.5' : 'p-3.5 space-y-3'}`}
    >
      <label
        htmlFor={checkboxId}
        className="flex items-center gap-3 min-h-11 cursor-pointer select-none"
      >
        <input
          id={checkboxId}
          type="checkbox"
          checked={checked}
          disabled={disabled}
          onChange={(event) => onCheckedChange(event.target.checked)}
          className="h-5 w-5 shrink-0 rounded border-[var(--border-strong)] accent-orange-600 focus:ring-2 focus:ring-orange-600/60"
        />
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]">
            <ShieldAlert className="w-3.5 h-3.5 text-orange-700 dark:text-amber-300 shrink-0" aria-hidden="true" />
            <span>Without Mandatory Gear (+30 mins)</span>
          </span>
          <span className="block text-xs text-[var(--text-secondary)] mt-0.5">
            Adds +00:30:00 to Official Time without overwriting raw RFID or QR timestamps.
          </span>
        </span>
      </label>

      {checked && (
        <div className="space-y-2.5 pt-2 border-t border-orange-700/20 dark:border-amber-400/20">
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Quick missing gear presets">
            {MISSING_GEAR_PRESET_ITEMS.map((item) => {
              const selected = note
                .split(',')
                .map((part) => part.trim().toLowerCase())
                .includes(item.toLowerCase());
              return (
                <button
                  key={item}
                  type="button"
                  disabled={disabled}
                  aria-pressed={selected}
                  onClick={() => applyPreset(item)}
                  className={`min-h-11 px-3 py-1.5 rounded-xl border text-xs font-semibold transition-colors disabled:opacity-50 ${
                    selected
                      ? 'border-orange-700 bg-orange-700 text-white dark:border-amber-400 dark:bg-amber-400 dark:text-zinc-950'
                      : 'border-[var(--border-default)] bg-[var(--surface-card)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:border-orange-700/50'
                  }`}
                >
                  {item}
                </button>
              );
            })}
          </div>

          <div className="space-y-1">
            <label
              htmlFor={noteInputId}
              className="block text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]"
            >
              Missing gear note (optional)
            </label>
            <input
              id={noteInputId}
              type="text"
              maxLength={120}
              disabled={disabled}
              value={note}
              onChange={(event) => onNoteChange(event.target.value)}
              placeholder="e.g., Headlamp, hydration, whistle, or first-aid kit"
              className="w-full min-h-11 rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] px-3 py-2 text-xs font-semibold text-[var(--text-primary)] placeholder-[var(--text-secondary)] focus:outline-none focus:ring-2 focus:ring-orange-600/60 disabled:opacity-55"
            />
          </div>

          {previewText && (
            <p className="text-xs font-mono font-semibold text-orange-900 dark:text-amber-300 tabular-nums">
              {previewText}
            </p>
          )}

          {cutoffWarning && (
            <p className="flex items-start gap-1.5 rounded-lg border border-red-700/35 bg-red-500/10 px-2.5 py-2 text-xs font-semibold text-red-700 dark:text-red-300">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" aria-hidden="true" />
              <span>{cutoffWarning}</span>
            </p>
          )}
        </div>
      )}
    </div>
  );
}
