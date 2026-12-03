import { useEffect, useId, useRef, useState } from 'react';
import { Download, Share2, X } from 'lucide-react';
import {
  exportStoryCardPngBlob,
  renderStoryCardToCanvas,
  type StoryCardFormat,
  type StoryCardModel,
  type StoryCardTheme,
} from '../../lib/shareStoryCard';
import DialogSurface from '../ui/DialogSurface';
import { useFeedback } from '../ui/FeedbackProvider';

export interface ShareStoryCardDialogProps {
  model: StoryCardModel | null;
  onClose: () => void;
}

const FORMAT_OPTIONS: readonly { key: StoryCardFormat; label: string }[] = [
  { key: 'story', label: 'Story (9:16)' },
  { key: 'square', label: 'Post (1:1)' },
];

const THEME_OPTIONS: readonly { key: StoryCardTheme; label: string }[] = [
  { key: 'crimson', label: 'Crimson Track' },
  { key: 'midnight', label: 'Midnight Trail' },
  { key: 'sunrise', label: 'Sunrise PH' },
];

export default function ShareStoryCardDialog({
  model,
  onClose,
}: ShareStoryCardDialogProps) {
  const { notify } = useFeedback();
  const baseId = useId();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [format, setFormat] = useState<StoryCardFormat>('story');
  const [theme, setTheme] = useState<StoryCardTheme>('crimson');
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    if (!model || !canvasRef.current) return;
    renderStoryCardToCanvas(canvasRef.current, model, { format, theme });
  }, [model, format, theme]);

  if (!model) return null;

  const downloadBlob = (blob: Blob) => {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `racepulseph-${model.kind}-${format}.png`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const handleDownload = async () => {
    if (exporting) return;
    setExporting(true);
    try {
      const blob = await exportStoryCardPngBlob(model, { format, theme });
      downloadBlob(blob);
      notify({
        tone: 'success',
        title: 'Story card saved',
        message: 'PNG card downloaded cleanly.',
      });
    } catch (err) {
      notify({
        tone: 'error',
        title: 'Export failed',
        message: err instanceof Error && err.message ? err.message : 'Unable to export image.',
      });
    } finally {
      setExporting(false);
    }
  };

  const handleShare = async () => {
    if (exporting) return;
    setExporting(true);
    try {
      const blob = await exportStoryCardPngBlob(model, { format, theme });
      const file = new File([blob], `racepulseph-${model.kind}-${format}.png`, {
        type: 'image/png',
      });
      if (
        typeof navigator !== 'undefined' &&
        typeof navigator.share === 'function' &&
        (!navigator.canShare || navigator.canShare({ files: [file] }))
      ) {
        await navigator.share({
          title: `${model.title} · RacePulsePH`,
          text: `${model.heroValue} on RacePulsePH. Happy running ka Racepulse!`,
          files: [file],
        });
      } else {
        downloadBlob(blob);
        notify({
          tone: 'success',
          title: 'Image ready to post',
          message: 'Saved PNG image so you can share it anywhere.',
        });
      }
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') return;
      notify({
        tone: 'error',
        title: 'Share failed',
        message: err instanceof Error && err.message ? err.message : 'Unable to share card.',
      });
    } finally {
      setExporting(false);
    }
  };

  return (
    <DialogSurface
      variant="sheet"
      dismissOnBackdropClick={!exporting}
      maxWidthCss="32rem"
      titleId={`${baseId}-title`}
      onRequestClose={onClose}
      bodyClassName="p-4 sm:p-5 space-y-4"
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2
            id={`${baseId}-title`}
            className="font-display font-semibold text-lg text-[var(--text-primary)]"
          >
            Share Story Card
          </h2>
          <p className="text-xs text-[var(--text-secondary)]">
            High-resolution PNG built from your verified RacePulsePH stats.
          </p>
        </div>

        <button
          type="button"
          onClick={onClose}
          aria-label="Close share story card"
          className="min-h-11 min-w-11 flex items-center justify-center rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer shrink-0"
        >
          <X className="w-4 h-4" aria-hidden="true" />
        </button>
      </div>

      {/* Format & Theme Controls */}
      <div className="space-y-2">
        <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)]">
          {FORMAT_OPTIONS.map((opt) => (
            <button
              key={opt.key}
              type="button"
              aria-pressed={format === opt.key}
              onClick={() => setFormat(opt.key)}
              className={`min-h-11 px-3 rounded-lg text-xs font-semibold cursor-pointer transition-colors ${
                format === opt.key
                  ? 'bg-red-700 text-white'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>

        <div className="grid grid-cols-3 gap-1.5">
          {THEME_OPTIONS.map((opt) => (
            <button
              key={opt.key}
              type="button"
              aria-pressed={theme === opt.key}
              onClick={() => setTheme(opt.key)}
              className={`min-h-11 px-2.5 rounded-xl border text-xs font-semibold cursor-pointer transition-colors ${
                theme === opt.key
                  ? 'border-red-600 bg-red-600/10 text-red-700 dark:text-red-300'
                  : 'border-[var(--border-default)] bg-[var(--surface-inset)] text-[var(--text-secondary)]'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      {/* Live Canvas Preview */}
      <div className="rounded-2xl border border-[var(--border-default)] bg-zinc-950 p-3 flex items-center justify-center">
        <canvas
          ref={canvasRef}
          className={
            format === 'story'
              ? 'max-h-[340px] w-auto rounded-xl shadow-md'
              : 'max-h-[290px] w-auto rounded-xl shadow-md'
          }
        />
      </div>

      {/* Actions */}
      <div className="flex flex-col sm:flex-row gap-2">
        <button
          type="button"
          disabled={exporting}
          onClick={() => void handleDownload()}
          className="min-h-11 flex-1 px-4 rounded-xl border border-[var(--border-button)] bg-[var(--surface-inset)] hover:bg-[var(--surface-hover)] text-xs font-semibold text-[var(--text-primary)] inline-flex items-center justify-center gap-2 cursor-pointer"
        >
          <Download className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>Download PNG</span>
        </button>
        <button
          type="button"
          disabled={exporting}
          onClick={() => void handleShare()}
          className="min-h-11 flex-1 px-4 rounded-xl bg-red-700 hover:bg-red-600 text-white text-xs font-semibold inline-flex items-center justify-center gap-2 cursor-pointer"
        >
          <Share2 className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>Share</span>
        </button>
      </div>
    </DialogSurface>
  );
}
