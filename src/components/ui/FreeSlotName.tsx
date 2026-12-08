import React from 'react';
import { formatFreeSlotDisplayName } from '../../lib/raceEntry';

interface FreeSlotNameProps {
  runner?: { fullName?: string; bibNumber?: string; isFreeSlot?: boolean } | null;
  fallbackBib?: string;
  className?: string;
  nameClassName?: string;
  badgeClassName?: string;
}

/**
 * Displays a runner's real name with a compact `Free-slot` pill badge stacked
 * directly above it whenever the entry is a Free Slot. Uses phrasing `<span>`
 * elements only so it can safely render inside headings, buttons, and paragraphs.
 */
export function FreeSlotName({
  runner,
  fallbackBib,
  className = 'inline-flex flex-col min-w-0 max-w-full align-middle',
  nameClassName = 'block truncate font-semibold text-[var(--text-primary)]',
  badgeClassName = 'inline-flex w-fit items-center rounded-full px-1.5 py-0.5 mb-0.5 text-[10px] font-semibold tracking-wide bg-cyan-500/20 border border-cyan-600/45 text-cyan-900 dark:text-cyan-200 leading-none',
}: FreeSlotNameProps) {
  const { displayName, showFreeSlotLabel } = formatFreeSlotDisplayName(runner, fallbackBib);
  return (
    <span className={className}>
      {showFreeSlotLabel && (
        <span className={badgeClassName}>Free-slot</span>
      )}
      <span className={nameClassName}>{displayName}</span>
    </span>
  );
}
