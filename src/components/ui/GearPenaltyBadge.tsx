import { formatPenaltyBadgeLabel, formatPenaltyDuration } from '../../lib/penalties';

interface GearPenaltyBadgeProps {
  penaltySeconds?: number;
  penaltyLabel?: string;
  missingGearNote?: string;
  variant?: 'default' | 'broadcast';
  className?: string;
}

export default function GearPenaltyBadge({
  penaltySeconds,
  penaltyLabel,
  missingGearNote,
  variant = 'default',
  className = '',
}: GearPenaltyBadgeProps) {
  if (!penaltySeconds || !Number.isFinite(penaltySeconds) || penaltySeconds <= 0) {
    return null;
  }

  const label = formatPenaltyBadgeLabel(penaltySeconds);
  const titleParts = [
    `${penaltyLabel || 'Without Mandatory Gear'} (${formatPenaltyDuration(penaltySeconds)})`,
  ];
  if (missingGearNote) {
    titleParts.push(`Missing: ${missingGearNote}`);
  }

  const toneClass =
    variant === 'broadcast'
      ? 'border-[#fb923c]/60 bg-[#2a1205] text-[#fdba74]'
      : 'border-orange-700/45 bg-orange-500/12 text-orange-900 dark:border-amber-400/50 dark:bg-amber-500/15 dark:text-amber-300';

  return (
    <span
      title={titleParts.join(' - ')}
      className={`inline-flex items-center whitespace-nowrap rounded-full border px-2 py-0.5 font-mono text-[11px] font-semibold leading-tight tracking-tight ${toneClass} ${className}`.trim()}
    >
      {label}
    </span>
  );
}
