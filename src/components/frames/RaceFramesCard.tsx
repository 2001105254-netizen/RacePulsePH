import { Suspense, lazy, useEffect, useId, useMemo, useState } from 'react';
import { Frame, X } from 'lucide-react';
import { auth } from '../../firebase';
import { knockoutDarkCenter, resolveRunnerFramesForRace } from '../../lib/frames/frameCompose';
import { subscribeFrameTemplates, type FrameTemplate } from '../../lib/frames/frameStore';
import type { Race } from '../../types';
import DialogSurface from '../ui/DialogSurface';

const FrameStudio = lazy(() => import('./FrameStudio'));

export interface RaceFramesCardProps {
  race: Pick<Race, 'id' | 'name'>;
  uid?: string;
  defaultCaption?: string;
  compact?: boolean;
  framesOverride?: readonly FrameTemplate[];
}

export default function RaceFramesCard({
  race,
  uid,
  defaultCaption,
  compact = false,
  framesOverride,
}: RaceFramesCardProps) {
  const titleId = useId();
  const descId = useId();
  const [frames, setFrames] = useState<FrameTemplate[]>(() =>
    framesOverride ? [...framesOverride] : [],
  );
  const [modalOpen, setModalOpen] = useState(false);
  const [activeFrameId, setActiveFrameId] = useState<string | null>(null);
  const [knockoutThumbs, setKnockoutThumbs] = useState<Record<string, string>>({});

  useEffect(() => {
    if (framesOverride) {
      setFrames([...framesOverride]);
      return undefined;
    }
    return subscribeFrameTemplates({ audience: 'runner' }, setFrames, () => {});
  }, [framesOverride]);

  const raceFrames = useMemo(
    () => resolveRunnerFramesForRace(frames, race.id),
    [frames, race.id],
  );

  useEffect(() => {
    const targets = raceFrames.filter((frame) => frame.knockout && !knockoutThumbs[frame.id]);
    if (targets.length === 0) return undefined;
    let cancelled = false;
    for (const frame of targets) {
      const img = new Image();
      if (!frame.imageUrl.startsWith('data:') && !frame.imageUrl.startsWith('blob:')) {
        img.crossOrigin = 'anonymous';
      }
      img.onload = () => {
        if (cancelled) return;
        try {
          const maxEdge = 220;
          const natW = img.naturalWidth || frame.width || 1024;
          const natH = img.naturalHeight || frame.height || 1024;
          const scale = Math.min(1, maxEdge / Math.max(1, natW, natH));
          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round(natW * scale));
          canvas.height = Math.max(1, Math.round(natH * scale));
          const ctx = canvas.getContext('2d');
          if (!ctx) return;
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
          knockoutDarkCenter(
            { data: imgData.data, width: canvas.width, height: canvas.height },
            {
              threshold: frame.knockout?.threshold ?? 40,
              feather: frame.knockout?.feather ?? 24,
            },
          );
          ctx.putImageData(imgData, 0, 0);
          const dataUrl = canvas.toDataURL('image/png');
          if (!cancelled) {
            setKnockoutThumbs((prev) => ({ ...prev, [frame.id]: dataUrl }));
          }
        } catch {
          // Keep original URL if cross-origin canvas read is restricted
        }
      };
      img.src = frame.imageUrl;
    }
    return () => {
      cancelled = true;
    };
  }, [raceFrames, knockoutThumbs]);

  if (raceFrames.length === 0) return null;

  const effectiveUid = uid || auth.currentUser?.uid || 'runner';

  const openModalWithFrame = (frameId: string) => {
    setActiveFrameId(frameId);
    setModalOpen(true);
  };

  return (
    <>
      <section
        aria-label={`${race.name} official photo frames`}
        className={`rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] ${
          compact ? 'p-3 space-y-2.5' : 'p-3 sm:p-4 space-y-3'
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <h3 className="flex items-center gap-1.5 text-sm font-display font-semibold text-[var(--text-primary)]">
              <Frame className="w-4 h-4 text-red-700 dark:text-red-400 shrink-0" aria-hidden="true" />
              <span>
                {raceFrames.length === 1 ? 'Official Race Photo Frame' : 'Official Race Photo Frames'}
              </span>
            </h3>
            <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
              Frame your race photos with official overlays from this event.
            </p>
          </div>
          <button
            type="button"
            onClick={() => openModalWithFrame(raceFrames[0].id)}
            className="min-h-11 inline-flex items-center gap-1.5 rounded-xl bg-red-700 px-3.5 text-xs font-semibold text-white hover:bg-red-600 shrink-0"
          >
            <Frame className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Frame photos</span>
          </button>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2">
          {raceFrames.map((frame) => (
            <button
              key={frame.id}
              type="button"
              onClick={() => openModalWithFrame(frame.id)}
              className="min-h-11 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] p-2 text-left hover:border-red-600/50 transition-colors"
            >
              <div
                className="w-full aspect-square rounded-lg overflow-hidden border border-[var(--border-subtle)] flex items-center justify-center"
                style={{
                  backgroundImage:
                    'linear-gradient(45deg, rgba(128,128,128,0.14) 25%, transparent 25%), linear-gradient(-45deg, rgba(128,128,128,0.14) 25%, transparent 25%), linear-gradient(45deg, transparent 75%, rgba(128,128,128,0.14) 75%), linear-gradient(-45deg, transparent 75%, rgba(128,128,128,0.14) 75%)',
                  backgroundSize: '14px 14px',
                  backgroundPosition: '0 0, 0 7px, 7px -7px, -7px 0',
                }}
              >
                <img
                  src={knockoutThumbs[frame.id] || frame.imageUrl}
                  alt={frame.name}
                  className="w-full h-full object-contain"
                  loading="lazy"
                />
              </div>
              <p className="mt-1.5 truncate text-xs font-semibold text-[var(--text-primary)]">
                {frame.name}
              </p>
            </button>
          ))}
        </div>
      </section>

      {modalOpen && (
        <DialogSurface
          titleId={titleId}
          descriptionId={descId}
          onRequestClose={() => setModalOpen(false)}
          maxWidthCss="1120px"
          className="w-full rounded-2xl border border-[var(--border-default)] bg-[var(--surface-page)] p-4 sm:p-5 text-[var(--text-primary)] max-h-[90dvh] overflow-y-auto"
        >
          <div className="space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 id={titleId} className="text-base sm:text-lg font-semibold font-display text-[var(--text-primary)]">
                  {race.name} Photo Frames
                </h2>
                <p id={descId} className="text-xs text-[var(--text-secondary)]">
                  Overlay official race frames on your photos and download individually or as a ZIP.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                aria-label="Close photo frames"
                className="min-h-11 min-w-11 inline-flex items-center justify-center rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>
            <Suspense
              fallback={
                <div
                  role="status"
                  className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] p-4 text-xs text-[var(--text-secondary)]"
                >
                  Loading photo frames...
                </div>
              }
            >
              <FrameStudio
                mode="runner"
                uid={effectiveUid}
                raceId={race.id}
                initialFrameId={activeFrameId || raceFrames[0].id}
                initialCaption={defaultCaption}
                framesOverride={framesOverride ?? frames}
              />
            </Suspense>
          </div>
        </DialogSurface>
      )}
    </>
  );
}
