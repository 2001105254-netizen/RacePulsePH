import { useId, useRef, type KeyboardEvent, type ReactNode } from 'react';

export interface AdminHeaderTab {
  id: string;
  label: string;
  count?: number;
  icon?: ReactNode;
  panelId?: string;
}

export interface AdminKpiItem {
  label: string;
  value: ReactNode;
  accent?: 'default' | 'red' | 'emerald' | 'amber' | 'sky';
}

export function AdminPageShell({
  children,
  className = '',
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={`w-full max-w-[1600px] mx-auto space-y-6 ${className}`}>
      {children}
    </div>
  );
}

export function AdminPageHeader({
  icon,
  title,
  subtitle,
  actions,
  tabs,
  activeTab,
  onSelectTab,
  tabListLabel,
  notice,
  headerIdPrefix,
}: {
  icon: ReactNode;
  title: string;
  subtitle: string;
  actions?: ReactNode;
  tabs?: readonly AdminHeaderTab[];
  activeTab?: string;
  onSelectTab?: (tabId: string) => void;
  tabListLabel?: string;
  notice?: ReactNode;
  headerIdPrefix?: string;
}) {
  const autoPrefix = useId();
  const prefix = headerIdPrefix || autoPrefix;
  const tabRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  const handleTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, currentIndex: number) => {
    if (!tabs || tabs.length === 0 || !onSelectTab) return;
    let nextIndex = currentIndex;
    if (event.key === 'ArrowRight') nextIndex = (currentIndex + 1) % tabs.length;
    else if (event.key === 'ArrowLeft') nextIndex = (currentIndex - 1 + tabs.length) % tabs.length;
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = tabs.length - 1;
    else return;
    event.preventDefault();
    const target = tabs[nextIndex];
    onSelectTab(target.id);
    tabRefs.current[target.id]?.focus();
  };

  return (
    <header className="glass-panel p-4 sm:p-6 space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div className="flex items-start gap-3 min-w-0">
          <div
            aria-hidden="true"
            className="w-10 h-10 rounded-xl border border-red-600/25 bg-red-600/10 text-red-700 dark:text-red-400 flex items-center justify-center shrink-0 mt-0.5"
          >
            {icon}
          </div>
          <div className="min-w-0 space-y-1">
            <h1 className="text-xl sm:text-2xl font-semibold font-display text-[var(--text-primary)] tracking-tight">
              {title}
            </h1>
            <p className="text-sm text-[var(--text-secondary)] leading-relaxed">
              {subtitle}
            </p>
          </div>
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2 shrink-0">{actions}</div>}
      </div>

      {tabs && tabs.length > 0 && onSelectTab && (
        <div
          role="tablist"
          aria-label={tabListLabel || `${title} sections`}
          className="flex flex-wrap gap-2 pt-3 border-t border-[var(--border-subtle)]"
        >
          {tabs.map((item, idx) => {
            const isSelected = activeTab === item.id;
            return (
              <button
                key={item.id}
                ref={(el) => {
                  tabRefs.current[item.id] = el;
                }}
                id={`${prefix}-tab-${item.id}`}
                type="button"
                role="tab"
                aria-selected={isSelected}
                aria-controls={item.panelId || `${prefix}-panel-${item.id}`}
                tabIndex={isSelected ? 0 : -1}
                onClick={() => onSelectTab(item.id)}
                onKeyDown={(ev) => handleTabKeyDown(ev, idx)}
                className={`min-h-11 px-4 py-2 rounded-xl text-xs font-semibold inline-flex items-center gap-2 cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400 ${
                  isSelected
                    ? 'bg-red-700 text-white'
                    : 'border border-[var(--border-control)] bg-[var(--surface-inset)] text-[var(--text-primary)] hover:bg-[var(--surface-hover)]'
                }`}
              >
                {item.icon && (
                  <span className="shrink-0" aria-hidden="true">
                    {item.icon}
                  </span>
                )}
                <span>{item.label}</span>
                {typeof item.count === 'number' && item.count > 0 && (
                  <span
                    className={`px-2 py-0.5 rounded-full text-xs font-mono tabular-nums ${
                      isSelected ? 'bg-white/20 text-white' : 'bg-red-700 text-white'
                    }`}
                  >
                    {item.count}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}

      {notice}
    </header>
  );
}

export function AdminKpiStrip({ items }: { items: readonly AdminKpiItem[] }) {
  const accentMap: Record<NonNullable<AdminKpiItem['accent']>, string> = {
    default: 'text-[var(--text-primary)]',
    red: 'text-red-700 dark:text-red-400',
    emerald: 'text-emerald-700 dark:text-emerald-400',
    amber: 'text-amber-700 dark:text-amber-300',
    sky: 'text-sky-700 dark:text-sky-400',
  };

  return (
    <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
      {items.map((item) => (
        <div key={item.label} className="glass-panel p-4 flex flex-col justify-between gap-1">
          <p className="text-xs font-semibold text-[var(--text-secondary)]">{item.label}</p>
          <p className={`text-2xl font-semibold font-mono tabular-nums ${accentMap[item.accent || 'default']}`}>
            {item.value}
          </p>
        </div>
      ))}
    </div>
  );
}
