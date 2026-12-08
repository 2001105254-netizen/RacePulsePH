import { useLoadingProgress } from '../../lib/loadingProgress';

interface TopPulseLoadingBarProps {
  overridePercent?: number | null;
  overrideLabel?: string;
}

export default function TopPulseLoadingBar({
  overridePercent = null,
  overrideLabel,
}: TopPulseLoadingBarProps) {
  const snapshot = useLoadingProgress();
  const hasOverride = typeof overridePercent === 'number' && Number.isFinite(overridePercent);
  const visible = hasOverride || snapshot.active;
  const indeterminate = hasOverride ? false : snapshot.indeterminate;
  const percent = hasOverride
    ? Math.min(100, Math.max(0, Math.round(overridePercent)))
    : snapshot.percent;
  const label = (overrideLabel || snapshot.label || 'Loading progress').trim();

  return (
    <div
      aria-hidden={!visible}
      className={`fixed top-0 inset-x-0 z-[70] pointer-events-none transition-opacity duration-200 ${
        visible ? 'opacity-100' : 'opacity-0'
      }`}
    >
      <progress
        className="rp-top-pulse-progress block w-full h-[3px]"
        max={100}
        value={indeterminate ? undefined : percent}
        aria-label={label}
      />
    </div>
  );
}
