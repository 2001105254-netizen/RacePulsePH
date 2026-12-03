import { BadgeCheck } from 'lucide-react';

interface ClubVerifiedBadgeProps {
  variant?: 'icon' | 'pill';
  backdrop?: 'light' | 'dark';
  className?: string;
}

export default function ClubVerifiedBadge({
  variant = 'icon',
  backdrop,
  className = '',
}: ClubVerifiedBadgeProps) {
  if (variant === 'pill') {
    const toneClass =
      backdrop === 'light'
        ? 'border-sky-600/35 bg-sky-100 text-sky-900'
        : backdrop === 'dark'
          ? 'border-sky-400/35 bg-sky-500/15 text-sky-200'
          : 'border-sky-600/30 dark:border-sky-400/35 bg-sky-500/10 text-sky-800 dark:text-sky-300';

    return (
      <span
        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-xs font-semibold shrink-0 ${toneClass} ${className}`}
        title="Verified RacePulsePH Club"
      >
        <BadgeCheck className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        <span>Verified Club</span>
      </span>
    );
  }

  return (
    <span
      role="img"
      aria-label="Verified RacePulsePH Club"
      title="Verified RacePulsePH Club"
      className={`inline-flex items-center justify-center shrink-0 text-sky-600 dark:text-sky-400 ${className}`}
    >
      <BadgeCheck className="w-4 h-4 shrink-0" aria-hidden="true" />
    </span>
  );
}
