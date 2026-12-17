import { useMemo, useState } from 'react';
import { deleteDoc, doc, updateDoc } from 'firebase/firestore';
import { CheckCircle2, Search } from 'lucide-react';
import { db } from '../../firebase';
import { useAccess } from '../../lib/access';
import { formatDateTime } from '../../lib/preciseTime';
import { Race, RunnerProfile } from '../../types';
import { useFeedback } from '../ui/FeedbackProvider';
import { Select } from '../ui/Select';

interface PaymentListPanelProps {
  race: Race;
  runnerProfiles: RunnerProfile[];
}

type PaymentFilter = 'all' | 'pending' | 'paid';

export function PaymentListPanel({ race, runnerProfiles }: PaymentListPanelProps) {
  const { can } = useAccess();
  const { confirm, notify } = useFeedback();
  const [filter, setFilter] = useState<PaymentFilter>('all');
  const [queryText, setQueryText] = useState('');
  const [distanceFilter, setDistanceFilter] = useState('all');
  const [busyRunnerUid, setBusyRunnerUid] = useState<string | null>(null);

  const paymentRunners = useMemo(
    () => runnerProfiles.filter((runner) => runner.paymentStatus === 'pending' || runner.paymentStatus === 'paid'),
    [runnerProfiles],
  );
  const distances = useMemo(
    () => [...new Set(paymentRunners.map((runner) => runner.distance))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })),
    [paymentRunners],
  );
  const summary = useMemo(() => {
    const pending = paymentRunners.filter((runner) => runner.paymentStatus === 'pending');
    const paid = paymentRunners.filter((runner) => runner.paymentStatus === 'paid');
    const sum = (items: RunnerProfile[]) => items.reduce((total, runner) => total + Math.max(0, Number(runner.paymentAmount || 0)), 0);
    return {
      pendingCount: pending.length,
      pendingAmount: sum(pending),
      paidCount: paid.length,
      paidAmount: sum(paid),
    };
  }, [paymentRunners]);
  const visiblePayments = useMemo(() => {
    const term = queryText.trim().toUpperCase().replace(/^#/, '');
    return [...paymentRunners]
      .filter((runner) => filter === 'all' || runner.paymentStatus === filter)
      .filter((runner) => distanceFilter === 'all' || runner.distance === distanceFilter)
      .filter((runner) => !term
        || runner.fullName.toUpperCase().includes(term)
        || runner.bibNumber.toUpperCase().includes(term)
        || (runner.paymentReference || '').toUpperCase().includes(term)
        || (runner.couponCode || '').toUpperCase().includes(term))
      .sort((a, b) => {
        if (a.paymentStatus !== b.paymentStatus) return a.paymentStatus === 'pending' ? -1 : 1;
        return a.fullName.localeCompare(b.fullName);
      });
  }, [distanceFilter, filter, paymentRunners, queryText]);

  const confirmManualPayment = async (runner: RunnerProfile) => {
    if (!can('payment.confirm') || runner.paymentStatus !== 'pending' || runner.paymentMethod !== 'manual') return;
    const amount = Math.max(0, Number(runner.paymentAmount || 0));
    const reference = runner.paymentReference || 'No reference supplied';
    const couponDetail = runner.couponCode
      ? `, coupon ${runner.couponCode} (-₱${Math.max(0, Number(runner.discountAmount || 0)).toFixed(2)})`
      : '';
    const registeredAt = runner.createdAt ? `, registered ${formatDateTime(runner.createdAt)}` : '';
    const approved = await confirm({
      title: `Confirm payment for bib #${runner.bibNumber}?`,
      message: `${runner.fullName}, ₱${amount.toFixed(2)}${couponDetail}, reference: ${reference}${registeredAt}. Confirm only after verifying this transaction in your GCash, bank, or cash record.`,
      confirmLabel: 'Confirm payment',
      cancelLabel: 'Cancel',
    });
    if (!approved) return;

    setBusyRunnerUid(runner.uid);
    try {
      const paidAt = new Date().toISOString();
      await updateDoc(doc(db, 'runners', `${runner.uid}_${race.id}`), {
        paymentStatus: 'paid',
        paymentMethod: 'manual',
        paymentId: `manual_${race.id}_${runner.uid}`.slice(0, 120),
        paymentPaidAt: paidAt,
      });
      notify({ tone: 'success', title: 'Payment confirmed', message: `${runner.fullName} is marked paid.` });
    } catch (error: any) {
      notify({ tone: 'error', title: 'Payment not confirmed', message: error.message || 'Try again after checking your connection.' });
    } finally {
      setBusyRunnerUid(null);
    }
  };

  const declineManualPayment = async (runner: RunnerProfile) => {
    if (!can('payment.confirm') || !can('roster.remove') || runner.paymentStatus !== 'pending' || runner.paymentMethod !== 'manual') return;
    if (runner.chipId || runner.kitClaimedAt) {
      notify({
        tone: 'error',
        title: 'Cannot decline registration',
        message: 'Clear assigned chip or kit claim before removing this runner.',
      });
      return;
    }
    if (runner.startsAfterBib || runnerProfiles.some((item) => item.startsAfterBib === runner.bibNumber)) {
      notify({
        tone: 'error',
        title: 'Cannot decline registration',
        message: 'Unlink consecutive entries in the roster before removing this runner.',
      });
      return;
    }
    const amount = Math.max(0, Number(runner.paymentAmount || 0));
    const reference = runner.paymentReference || 'No reference supplied';
    const registeredAt = runner.createdAt ? `, registered ${formatDateTime(runner.createdAt)}` : '';
    const approved = await confirm({
      title: `Decline payment for bib #${runner.bibNumber}?`,
      message: `${runner.fullName}, ₱${amount.toFixed(2)}, reference: ${reference}${registeredAt}. Declining removes this unpaid registration (for missing or unverified payment reference) so the runner can register again with a valid reference.`,
      confirmLabel: 'Decline & remove',
      cancelLabel: 'Cancel',
      destructive: true,
    });
    if (!approved) return;

    setBusyRunnerUid(runner.uid);
    try {
      await deleteDoc(doc(db, 'runners', `${runner.uid}_${race.id}`));
      notify({
        tone: 'success',
        title: 'Payment declined',
        message: `${runner.fullName} (bib #${runner.bibNumber}) was declined and removed from the roster.`,
      });
    } catch (error: unknown) {
      notify({
        tone: 'error',
        title: 'Could not decline payment',
        message: error instanceof Error ? error.message : 'Try again after checking your connection.',
      });
    } finally {
      setBusyRunnerUid(null);
    }
  };

  return (
    <section className="glass-panel flex flex-col gap-4 p-4 lg:flex-1 lg:min-h-0" aria-labelledby="payment-list-heading">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between shrink-0">
        <div>
          <h2 id="payment-list-heading" className="flex items-center gap-2 text-sm font-semibold text-[var(--text-primary)]">
            <CheckCircle2 className="h-5 w-5 text-red-700 dark:text-red-400" aria-hidden="true" /> Payment list
          </h2>
          <p className="mt-1 text-xs text-[var(--text-secondary)]">Review manual references and payment status for {race.name}.</p>
        </div>
        <span className="text-xs font-mono font-semibold tabular-nums text-[var(--text-secondary)]">{paymentRunners.length} payment records</span>
      </div>

      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3 shrink-0" aria-label="Payment totals">
        <div className="glass-inset px-3 py-3">
          <p className="text-xs text-[var(--text-secondary)]">Pending manual payments</p>
          <p className="mt-1 text-base font-semibold tabular-nums text-amber-800 dark:text-amber-300">{summary.pendingCount} <span className="text-xs font-normal">runner{summary.pendingCount === 1 ? '' : 's'}</span></p>
          <p className="mt-1 text-xs font-mono tabular-nums text-[var(--text-secondary)]">₱{summary.pendingAmount.toFixed(2)}</p>
        </div>
        <div className="glass-inset px-3 py-3">
          <p className="text-xs text-[var(--text-secondary)]">Confirmed payments</p>
          <p className="mt-1 text-base font-semibold tabular-nums text-emerald-700 dark:text-emerald-400">{summary.paidCount} <span className="text-xs font-normal">runner{summary.paidCount === 1 ? '' : 's'}</span></p>
          <p className="mt-1 text-xs font-mono tabular-nums text-[var(--text-secondary)]">₱{summary.paidAmount.toFixed(2)}</p>
        </div>
        <div className="glass-inset px-3 py-3">
          <p className="text-xs text-[var(--text-secondary)]">Registered payment value</p>
          <p className="mt-1 text-base font-semibold tabular-nums text-[var(--text-primary)]">₱{(summary.pendingAmount + summary.paidAmount).toFixed(2)}</p>
          <p className="mt-1 text-xs text-[var(--text-secondary)]">Includes pending and confirmed records</p>
        </div>
      </div>

      <div className="flex flex-col gap-2 sm:flex-row shrink-0">
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--text-muted)]" aria-hidden="true" />
          <input
            type="search"
            value={queryText}
            onChange={(event) => setQueryText(event.target.value)}
            placeholder="Search name, bib, ref, or coupon"
            className="min-h-11 w-full glass-inset py-2 pl-9 pr-3 text-sm text-[var(--text-primary)] placeholder-[var(--text-muted)] focus:outline-none focus:ring-2 focus:ring-red-600/50"
          />
        </div>
        {distances.length > 1 && (
          <Select
            aria-label="Filter payments by distance"
            value={distanceFilter}
            onChange={setDistanceFilter}
            surface="inset"
            size="md"
            className="w-full sm:w-auto sm:min-w-[160px] shrink-0"
            options={[
              { value: 'all', label: 'All distances' },
              ...distances.map((distance) => ({ value: distance, label: distance })),
            ]}
          />
        )}
      </div>

      <div className="flex flex-wrap gap-2 shrink-0" role="tablist" aria-label="Payment status filters">
        {([
          ['all', `All (${paymentRunners.length})`],
          ['pending', `Pending (${summary.pendingCount})`],
          ['paid', `Paid (${summary.paidCount})`],
        ] as const).map(([value, label]) => (
          <button
            key={value}
            type="button"
            role="tab"
            aria-selected={filter === value}
            onClick={() => setFilter(value)}
            className={`min-h-11 rounded-xl border px-4 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 ${
              filter === value
                ? 'border-red-700 bg-red-700 text-white'
                : 'border-[var(--border-default)] bg-[var(--surface-inset)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="space-y-2 lg:min-h-0 lg:flex-1 lg:overflow-y-auto lg:pr-1">
        {paymentRunners.length === 0 ? (
          <div className="glass-inset px-4 py-8 text-center">
            <p className="text-sm font-semibold text-[var(--text-primary)]">No payment records yet</p>
            <p className="mt-1 text-xs text-[var(--text-secondary)]">Manual or online payment registrations will appear here.</p>
          </div>
        ) : visiblePayments.length === 0 ? (
          <div className="glass-inset px-4 py-8 text-center">
            <p className="text-sm font-semibold text-[var(--text-primary)]">No matching payment records</p>
            <p className="mt-1 text-xs text-[var(--text-secondary)]">Change the search or filter to view another payment.</p>
          </div>
        ) : visiblePayments.map((runner) => {
          const isPendingManual = runner.paymentStatus === 'pending' && runner.paymentMethod === 'manual';
          const isBusy = busyRunnerUid === runner.uid;
          return (
            <article key={runner.uid} className="glass-inset flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <p className="truncate text-sm font-semibold text-[var(--text-primary)]">{runner.fullName}</p>
                  <span className="font-mono text-xs font-semibold text-[var(--text-secondary)]">#{runner.bibNumber}</span>
                  <span className={`text-xs font-semibold ${runner.paymentStatus === 'paid' ? 'text-emerald-700 dark:text-emerald-400' : 'text-amber-800 dark:text-amber-300'}`}>
                    {runner.paymentStatus === 'paid' ? 'Paid' : 'Pending'}
                  </span>
                </div>
                <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs text-[var(--text-secondary)]">
                  <span>{runner.distance}</span>
                  <span className="capitalize">{runner.paymentMethod || 'Manual'} payment</span>
                  {runner.couponCode && (
                    <span className="font-mono font-semibold text-emerald-700 dark:text-emerald-400">
                      Coupon: {runner.couponCode}
                      {Number(runner.discountAmount || 0) > 0 ? ` (-₱${Number(runner.discountAmount).toFixed(2)})` : ''}
                    </span>
                  )}
                  {runner.paymentReference && <span className="font-mono break-all">Ref: {runner.paymentReference}</span>}
                  {runner.createdAt && <span className="tabular-nums">Reg: {formatDateTime(runner.createdAt)}</span>}
                  {runner.paymentPaidAt && <span className="tabular-nums">Paid: {formatDateTime(runner.paymentPaidAt)}</span>}
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-3 sm:flex-col sm:items-end sm:gap-1">
                <div className="text-left sm:text-right">
                  <p className="font-mono text-sm font-semibold tabular-nums text-[var(--text-primary)]">₱{Math.max(0, Number(runner.paymentAmount || 0)).toFixed(2)}</p>
                  {runner.couponCode && Number(runner.originalAmount || 0) > Number(runner.paymentAmount || 0) && (
                    <p className="font-mono text-xs line-through tabular-nums text-[var(--text-secondary)]">₱{Number(runner.originalAmount).toFixed(2)}</p>
                  )}
                </div>
                {isPendingManual && can('payment.confirm') && (
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void confirmManualPayment(runner)}
                      disabled={isBusy}
                      className="min-h-11 rounded-xl border border-emerald-700/35 bg-emerald-500/10 px-3 text-xs font-semibold text-emerald-700 transition-colors hover:bg-emerald-700 hover:text-white dark:text-emerald-400 disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      {isBusy ? 'Updating...' : 'Confirm payment'}
                    </button>
                    {can('roster.remove') && (
                      <button
                        type="button"
                        onClick={() => void declineManualPayment(runner)}
                        disabled={isBusy}
                        className="min-h-11 rounded-xl border border-red-700/35 bg-red-500/10 px-3 text-xs font-semibold text-red-700 transition-colors hover:bg-red-700 hover:text-white dark:text-red-400 disabled:cursor-not-allowed disabled:opacity-60"
                      >
                        Decline
                      </button>
                    )}
                  </div>
                )}
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}
