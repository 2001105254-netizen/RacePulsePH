import { useAccess, authenticatedFetch } from '../lib/access';
import { startLanJsonPoller } from '../lib/lanBridge';
import {
  ENGRAVING_DISTANCE_PRESETS,
  buildCustomKmDistance,
  buildEngravingQrPayload,
  buildEngravingTime,
  findDuplicateBibOrder,
  formatEngravingDistance,
  formatEngravingTime,
  getOrderRefCode,
  isValidEngravingRefCode,
  normalizeEngravingBib,
  parseEngravingTimeParts,
  resolveEngravingDistanceOption,
} from '../lib/engraving';
import React, { useState, useEffect, useMemo, useRef } from 'react';
import { doc, setDoc, getDoc, onSnapshot, collection, query, where, deleteDoc } from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../firebase';
import { EngravingOrder, EngravingStatus } from '../types';
import { Award, Clock, ArrowRight, CheckCircle, RefreshCw, XCircle, Wifi, WifiOff, AlertTriangle, User, Hash, MapPin, Trophy, MessageSquare } from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import { useAndroidBackHandler } from '../lib/capacitorAndroid';
import DialogSurface from './ui/DialogSurface';
import { Select } from './ui/Select';

export interface EngravingRacePrefill {
  key: string;
  label: string;
  runnerName: string;
  bibNumber: string;
  distance: string;
  finishingTime?: string;
  rank?: string;
}

interface CustomerFormProps {
  onBackToRoleSelection: () => void;
  backLabel?: string;
  ownerUid?: string;
  initialRunnerName?: string;
  initialBibNumber?: string;
  racePrefills?: EngravingRacePrefill[];
  embedded?: boolean;
  fixtureOrders?: EngravingOrder[];
}

export default function CustomerForm({
  onBackToRoleSelection,
  backLabel = '← Exit Terminal',
  ownerUid,
  initialRunnerName = '',
  initialBibNumber = '',
  racePrefills = [],
  embedded = false,
  fixtureOrders,
}: CustomerFormProps) {
  const { can } = useAccess();
  // Navigation / screen states
  const [viewState, setViewState] = useState<'form' | 'confirmed'>('form');
  const [submitting, setSubmitting] = useState(false);
  const [createdOrder, setCreatedOrder] = useState<EngravingOrder | null>(null);
  const [visibleOrders, setVisibleOrders] = useState<EngravingOrder[]>(() => fixtureOrders || []);
  const [conflictOrder, setConflictOrder] = useState<EngravingOrder | null>(null);

  // Connection co-processing state
  const [lanConnected, setLanConnected] = useState<boolean | null>(null);

  const defaultPrefill = racePrefills.find((p) => Boolean(p.finishingTime)) || racePrefills[0];
  const initialDistance = resolveEngravingDistanceOption(defaultPrefill?.distance);
  const initialTime = parseEngravingTimeParts(defaultPrefill?.finishingTime);

  // Form Fields
  const [selectedPrefillKey, setSelectedPrefillKey] = useState(defaultPrefill?.key || '');
  const [runnerName, setRunnerName] = useState(defaultPrefill?.runnerName || initialRunnerName);
  const [bibNumber, setBibNumber] = useState(() =>
    normalizeEngravingBib(defaultPrefill?.bibNumber || initialBibNumber),
  );
  const [distance, setDistance] = useState(initialDistance.distance);
  const [customDistance, setCustomDistance] = useState(initialDistance.customDistance);

  // Robust Finishing Time parts (hours, minutes, seconds selectors + 2 decimal hundredths)
  const [timeHour, setTimeHour] = useState(initialTime?.hour || '02');
  const [timeMin, setTimeMin] = useState(initialTime?.min || '45');
  const [timeSec, setTimeSec] = useState(initialTime?.sec || '00');
  const [timeHundredths, setTimeHundredths] = useState(initialTime?.hundredths || '00');

  const [rank, setRank] = useState(defaultPrefill?.rank || '');
  const [customInscription, setCustomInscription] = useState('');
  const [submitAttempted, setSubmitAttempted] = useState(false);

  const hasEditedRef = useRef(false);
  const firestoreOrdersRef = useRef<EngravingOrder[]>([]);
  const lanOrdersRef = useRef<EngravingOrder[]>([]);
  const runnerNameInputRef = useRef<HTMLInputElement>(null);
  const bibNumberInputRef = useRef<HTMLInputElement>(null);
  const customDistanceInputRef = useRef<HTMLInputElement>(null);

  const applyPrefill = (prefill: EngravingRacePrefill) => {
    setSelectedPrefillKey(prefill.key);
    setRunnerName(prefill.runnerName.toUpperCase());
    setBibNumber(normalizeEngravingBib(prefill.bibNumber));
    const resolvedDist = resolveEngravingDistanceOption(prefill.distance);
    setDistance(resolvedDist.distance);
    setCustomDistance(resolvedDist.customDistance);
    const parsedTime = parseEngravingTimeParts(prefill.finishingTime);
    if (parsedTime) {
      setTimeHour(parsedTime.hour);
      setTimeMin(parsedTime.min);
      setTimeSec(parsedTime.sec);
      setTimeHundredths(parsedTime.hundredths);
    }
    setRank(prefill.rank || '');
  };

  useEffect(() => {
    if (hasEditedRef.current || racePrefills.length === 0) return;
    const preferred =
      racePrefills.find((item) => item.key === selectedPrefillKey && item.finishingTime) ||
      racePrefills.find((item) => Boolean(item.finishingTime)) ||
      racePrefills[0];
    if (preferred) applyPrefill(preferred);
  }, [racePrefills, selectedPrefillKey]);

  // Stats for wait-time estimations
  const [activeQueueCount, setActiveQueueCount] = useState(() =>
    fixtureOrders
      ? fixtureOrders.filter((o) => o.status === 'queued' || o.status === 'inprogress').length
      : 0,
  );
  const [isQrMaximized, setIsQrMaximized] = useState(false);
  const [showCancelConfirm, setShowCancelConfirm] = useState(false);
  const [formError, setFormError] = useState('');

  useAndroidBackHandler(isQrMaximized, () => setIsQrMaximized(false));
  useAndroidBackHandler(showCancelConfirm, () => setShowCancelConfirm(false));

  // Sync fixture orders when provided
  useEffect(() => {
    if (!fixtureOrders) return;
    setVisibleOrders(fixtureOrders);
    setActiveQueueCount(
      fixtureOrders.filter((o) => o.status === 'queued' || o.status === 'inprogress').length,
    );
  }, [fixtureOrders]);

  const publishMergedVisibleOrders = () => {
    const map = new Map<string, EngravingOrder>();
    for (const o of firestoreOrdersRef.current) map.set(o.id, o);
    for (const o of lanOrdersRef.current) {
      const prev = map.get(o.id);
      if (!prev || (Date.parse(o.updatedAt) || 0) > (Date.parse(prev.updatedAt) || 0)) {
        map.set(o.id, o);
      }
    }
    setVisibleOrders(Array.from(map.values()));
  };

  // Firestore Snapshot for live order status update (runners query only own orders per firestore.rules)
  const canViewAllOrders = can('engraving.view');
  const canViewOwnOrders = Boolean(ownerUid) && can('personal.engraving');

  useEffect(() => {
    if (fixtureOrders) return;
    if (!canViewAllOrders && !canViewOwnOrders) {
      setActiveQueueCount(0);
      setVisibleOrders([]);
      return;
    }

    const q = canViewAllOrders
      ? query(collection(db, 'orders'), where('status', 'in', ['queued', 'inprogress']))
      : query(collection(db, 'orders'), where('ownerUid', '==', ownerUid!));

    const unsubscribe = onSnapshot(q, (snapshot) => {
      const docs = snapshot.docs.map((d) => d.data() as EngravingOrder);
      firestoreOrdersRef.current = docs;
      publishMergedVisibleOrders();
      if (canViewAllOrders) {
        setActiveQueueCount(snapshot.size);
      } else {
        const count = docs.filter((d) => d.status === 'queued' || d.status === 'inprogress').length;
        setActiveQueueCount(count);
      }
    }, (error) => {
      console.error("Queue query failed: ", error);
      handleFirestoreError(error, OperationType.LIST, 'orders');
    });
    return () => unsubscribe();
  }, [fixtureOrders, canViewAllOrders, canViewOwnOrders, ownerUid]);

  // Listen to live updates of the submitted order when active
  useEffect(() => {
    if (fixtureOrders || !createdOrder?.id) return;

    const docRef = doc(db, 'orders', createdOrder.id);
    const unsubscribe = onSnapshot(docRef, (docSnap) => {
      if (docSnap.exists()) {
        setCreatedOrder(docSnap.data() as EngravingOrder);
      }
    }, (error) => {
      console.error("Order snapshot listener failed: ", error);
      handleFirestoreError(error, OperationType.GET, `orders/${createdOrder.id}`);
    });
    return () => unsubscribe();
  }, [fixtureOrders, createdOrder?.id]);

  const createdOrderRef = useRef(createdOrder);
  createdOrderRef.current = createdOrder;

  // Supplement with local LAN polling interval (runs offline when connected to local server)
  useEffect(() => {
    if (fixtureOrders) return;
    return startLanJsonPoller({
      endpoint: '/api/orders',
      fetcher: authenticatedFetch,
      activeIntervalMs: 2500,
      onData: (payload) => {
        setLanConnected(true);
        const record = (payload && typeof payload === 'object') ? (payload as { orders?: EngravingOrder[] }) : {};
        const localOrdersList: EngravingOrder[] = record.orders || [];
        lanOrdersRef.current = localOrdersList;
        publishMergedVisibleOrders();

        // 1. Update queue count
        const activeCount = localOrdersList.filter(o => o.status === 'queued' || o.status === 'inprogress').length;
        setActiveQueueCount(activeCount);

        // 2. Update created order status if matching
        const activeCreated = createdOrderRef.current;
        if (activeCreated?.id) {
          const matching = localOrdersList.find(o => o.id === activeCreated.id);
          if (matching && JSON.stringify(matching) !== JSON.stringify(activeCreated)) {
            setCreatedOrder(matching);
          }
        }
      },
      onDisconnected: () => setLanConnected(false),
    });
  }, [fixtureOrders]);

  const existingBibOrder = useMemo(() => {
    const fromList = findDuplicateBibOrder(visibleOrders, bibNumber);
    if (fromList) return fromList;
    if (conflictOrder) return findDuplicateBibOrder([conflictOrder], bibNumber);
    return null;
  }, [visibleOrders, bibNumber, conflictOrder]);

  // Submit form data
  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitAttempted(true);
    setFormError('');
    if (!runnerName.trim()) {
      setFormError('Please enter your full name.');
      runnerNameInputRef.current?.focus();
      return;
    }
    const normalizedBib = normalizeEngravingBib(bibNumber);
    if (!isValidEngravingRefCode(normalizedBib)) {
      setFormError('Please enter a valid bib number (letters, numbers, or hyphens).');
      bibNumberInputRef.current?.focus();
      return;
    }
    const customKm = distance === 'Custom' ? buildCustomKmDistance(customDistance) : null;
    if (distance === 'Custom' && !customKm) {
      setFormError('Please enter a valid kilometer number (for example, 15 or 21.1).');
      customDistanceInputRef.current?.focus();
      return;
    }

    if (existingBibOrder) {
      setFormError(
        `An engraving order for bib #${normalizedBib} already exists in the queue. View or cancel your existing order first.`,
      );
      bibNumberInputRef.current?.focus();
      return;
    }

    setSubmitting(true);
    try {
      // Assemble core inputs
      const finalDistance =
        distance === 'Custom' ? customKm! : formatEngravingDistance(distance);
      const formattedTime = buildEngravingTime(timeHour, timeMin, timeSec, timeHundredths);
      const orderCode = normalizedBib;

      // Perform a direct duplicate check when authorized to read /orders/{orderCode}
      if (!fixtureOrders && canViewAllOrders && typeof navigator !== 'undefined' && navigator.onLine) {
        try {
          const existingSnap = await getDoc(doc(db, 'orders', orderCode));
          if (existingSnap.exists()) {
            const existingData = existingSnap.data() as EngravingOrder;
            setConflictOrder(existingData);
            setFormError(
              `An engraving order for bib #${orderCode} already exists in the queue. View or cancel your existing order first.`,
            );
            return;
          }
        } catch (getErr) {
          console.warn("Fast uniqueness check bypassed (offline / no internet WAN):", getErr);
        }
      }

      const timestamp = new Date().toISOString();
      const newOrder: EngravingOrder = {
        id: orderCode,
        runnerName: runnerName.trim(),
        bibNumber: normalizedBib,
        distance: finalDistance,
        finishingTime: formattedTime,
        status: 'queued',
        createdAt: timestamp,
        updatedAt: timestamp,
      };

      if (ownerUid) {
        newOrder.ownerUid = ownerUid;
      }
      if (rank.trim()) {
        newOrder.rank = rank.trim();
      }
      if (customInscription.trim()) {
        newOrder.customInscription = customInscription.trim();
      }

      if (fixtureOrders) {
        setVisibleOrders((prev) => [newOrder, ...prev]);
        setActiveQueueCount((c) => c + 1);
        setCreatedOrder(newOrder);
        setViewState('confirmed');
        return;
      }

      // Write strictly to Firestore in the background (fully non-blocking)
      if (!can('personal.engraving') && !can('engraving.create')) throw new Error('Engraving requests are disabled.');
      await setDoc(doc(db, 'orders', orderCode), newOrder);

      // Simultaneously sync to local LAN backup server in background
      void authenticatedFetch('/api/orders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(newOrder)
      }).catch((laneErr) => {
        console.warn("LAN Server sync skipped (standalone browser or offline hotspot):", laneErr);
      });

      setCreatedOrder(newOrder);
      setViewState('confirmed');
    } catch (err) {
      console.error("Submission failed: ", err);
      const code = (err as { code?: string })?.code;
      if (code === 'permission-denied') {
        setFormError(
          `An engraving order for bib #${normalizedBib} already exists in the queue. View or cancel your existing order first, or ask the booth operator for help.`,
        );
      } else {
        setFormError('Could not submit your medal engraving order. Please try again.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  // Cancel order in confirmed screen
  const triggerCancelConfirm = () => {
    setShowCancelConfirm(true);
  };

  const handleExecuteCancelOrder = async () => {
    if (!createdOrder) return;
    const orderIdToDelete = createdOrder.id;

    try {
      if (fixtureOrders) {
        setVisibleOrders((prev) => prev.filter((o) => o.id !== orderIdToDelete));
        setActiveQueueCount((c) => Math.max(0, c - 1));
      } else {
        await Promise.allSettled([
          deleteDoc(doc(db, 'orders', orderIdToDelete)).catch((e) => {
            console.warn("Cloud Firestore delete offline or deferred:", e);
          }),
          authenticatedFetch(`/api/orders/${orderIdToDelete}`, {
            method: 'DELETE',
          }).catch((laneErr) => {
            console.warn("LAN Server sync delete skipped:", laneErr);
          }),
        ]);
      }
    } finally {
      setConflictOrder(null);
      setViewState('form');
      setCreatedOrder(null);
      setShowCancelConfirm(false);
    }
  };

  // Status Stepper Helper
  const getStepStatus = (step: EngravingStatus) => {
    if (!createdOrder) return 'inactive';
    const states: EngravingStatus[] = ['queued', 'inprogress', 'ready', 'completed'];
    const currentIndex = states.indexOf(createdOrder.status);
    const stepIndex = states.indexOf(step);

    if (currentIndex > stepIndex) return 'complete';
    if (currentIndex === stepIndex) return 'current';
    return 'inactive';
  };

  const getStatusDisplayLabel = (status: EngravingStatus) => {
    switch (status) {
      case 'queued': return 'In Engrave Queue';
      case 'inprogress': return 'Laser Engraving In Progress';
      case 'ready': return 'Ready for Pickup!';
      case 'completed': return 'Engraved & Picked Up';
    }
  };

  return (
    <div id="customer_flow_main" className={embedded ? 'w-full px-3 sm:px-4 py-3 space-y-4 relative' : 'w-full max-w-6xl mx-auto px-3 sm:px-6 py-4 sm:py-6 relative'}>

      {/* Header Bar */}
      {embedded ? (
        <div className="border-b border-[var(--border-default)] pb-2.5 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <Award className="w-4 h-4 text-red-700 dark:text-red-400 shrink-0" aria-hidden="true" />
            <h2 className="text-sm font-semibold font-display uppercase tracking-wider text-[var(--text-primary)] whitespace-nowrap">
              Medal Personalization
            </h2>
            <span className="text-xs text-[var(--text-secondary)] hidden sm:inline">
              Preview and queue custom finisher medal engraving
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {lanConnected !== null && (
              <span className={`inline-flex items-center gap-1.5 text-xs font-mono font-semibold tracking-wider uppercase px-2 py-0.5 rounded-full border ${
                lanConnected
                  ? 'bg-emerald-500/10 border-emerald-600/30 text-emerald-700 dark:text-emerald-400'
                  : 'bg-red-500/10 border-red-600/30 text-red-700 dark:text-red-400'
              }`}>
                <span className={`w-2 h-2 rounded-full ${lanConnected ? 'bg-emerald-600 dark:bg-emerald-400' : 'bg-red-600 dark:bg-red-400'}`} aria-hidden="true" />
                {lanConnected ? (
                  <>
                    <Wifi className="w-3.5 h-3.5" aria-hidden="true" /> LAN Sync
                  </>
                ) : (
                  <>
                    <WifiOff className="w-3.5 h-3.5" aria-hidden="true" /> Offline Queue
                  </>
                )}
              </span>
            )}
            <button
              type="button"
              onClick={onBackToRoleSelection}
              className="min-h-11 lg:min-h-9 px-3 py-1.5 rounded-lg border border-[var(--border-default)] bg-[var(--surface-inset)] hover:border-red-600/40 text-xs font-semibold text-[var(--text-primary)] transition-colors flex items-center gap-1.5 shrink-0"
            >
              {backLabel}
            </button>
          </div>
        </div>
      ) : (
        <div className="flex flex-col md:flex-row items-start md:items-center justify-between border-b border-[var(--border-default)] pb-4 mb-5 gap-3">
          <div className="text-left min-w-0 w-full">
            <h1 className="text-xl sm:text-2xl font-semibold tracking-tight font-display text-[var(--text-primary)] break-words">MEDAL PERSONALIZATION BOOTH</h1>
            <div className="flex flex-wrap items-center gap-2 mt-1">
              <p className="text-xs sm:text-sm text-[var(--text-secondary)]">Enter your race details carefully before confirming. Entries sync with the on-site laser station.</p>
              {lanConnected !== null && (
                <span className={`inline-flex max-w-full flex-wrap items-center gap-1.5 text-xs font-mono font-semibold tracking-wider uppercase px-2.5 py-0.5 rounded-full border ${
                  lanConnected
                    ? 'bg-emerald-500/10 border-emerald-600/30 text-emerald-700 dark:text-emerald-400'
                    : 'bg-red-500/10 border-red-600/30 text-red-700 dark:text-red-400'
                }`}>
                  <span className={`w-2 h-2 rounded-full ${lanConnected ? 'bg-emerald-600 dark:bg-emerald-400' : 'bg-red-600 dark:bg-red-400'}`} aria-hidden="true"></span>
                  {lanConnected ? (
                    <>
                      <Wifi className="w-3.5 h-3.5" aria-hidden="true" /> LAN Sync Linked
                    </>
                  ) : (
                    <>
                      <WifiOff className="w-3.5 h-3.5" aria-hidden="true" /> Standalone Mode
                    </>
                  )}
                </span>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={onBackToRoleSelection}
            className="min-h-11 w-full md:w-auto text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] hover:bg-[var(--surface-hover)] font-semibold px-4 py-2 transition flex items-center justify-center gap-2 shrink-0"
          >
            {backLabel}
          </button>
        </div>
      )}

      {viewState === 'form' ? (
        <div id="order_form_panel" className="grid grid-cols-1 lg:grid-cols-[minmax(0,7fr)_minmax(0,4fr)] gap-4 lg:gap-6 items-start">

          <div className="min-w-0 relative">
            <div className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] p-3 sm:p-5 space-y-4">
              <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-[var(--border-subtle)]">
                <div className="min-w-0">
                  <h2 className="font-display font-semibold uppercase tracking-wider text-xs sm:text-sm text-[var(--text-primary)]">Personalization Form</h2>
                  <p className="text-xs text-[var(--text-secondary)] mt-0.5">Laser-engraved exactly as typed. Check spelling carefully.</p>
                </div>
              </div>

              <form onSubmit={handleSubmit} className="space-y-6" noValidate>

                {racePrefills.length > 0 && (
                  <div className="rounded-[20px] border border-[var(--border-default)] bg-[var(--surface-inset)] p-4 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-semibold uppercase tracking-wider text-[var(--text-primary)]">
                        Auto-filled from your race entry
                      </span>
                      {racePrefills.find((item) => item.key === selectedPrefillKey)?.finishingTime && (
                        <span className="text-xs font-semibold text-emerald-700 dark:text-emerald-400">
                          Official result linked
                        </span>
                      )}
                    </div>
                    {racePrefills.length === 1 ? (
                      <p className="text-xs text-[var(--text-secondary)]">
                        {racePrefills[0].label}
                      </p>
                    ) : (
                      <div>
                        <label htmlFor="prefill_race_select" className="sr-only">Choose registered race to auto-fill engraving details</label>
                        <Select
                          id="prefill_race_select"
                          value={selectedPrefillKey}
                          onChange={(nextKey) => {
                            const found = racePrefills.find((item) => item.key === nextKey);
                            if (found) {
                              hasEditedRef.current = true;
                              applyPrefill(found);
                            }
                          }}
                          searchable={racePrefills.length >= 6}
                          searchPlaceholder="Filter registered races..."
                          surface="card"
                          size="md"
                          triggerClassName="text-xs"
                          options={racePrefills.map((item) => ({
                            value: item.key,
                            label: `${item.label}${item.finishingTime ? ' (Official time)' : ''}`,
                          }))}
                        />
                      </div>
                    )}
                  </div>
                )}

                {/* Section 1: Runner Identity */}
                <div role="group" aria-labelledby="section-runner-identity" className="space-y-4">
                  <div id="section-runner-identity" className="flex items-center gap-2 mb-1">
                    <span className="w-5 h-5 rounded-md bg-red-700/15 dark:bg-red-500/15 text-red-700 dark:text-red-400 flex items-center justify-center text-xs font-semibold shrink-0">1</span>
                    <span className="text-xs font-semibold font-display uppercase tracking-widest text-[var(--text-secondary)]">Runner Identity</span>
                  </div>

                  {/* Name input */}
                  <div id="group_runner_name">
                    <label htmlFor="runnerName" className="block text-xs font-semibold font-display uppercase tracking-wider text-[var(--text-secondary)] mb-2">
                      Full Name <span className="text-red-700 dark:text-red-400">*</span>
                    </label>
                    <div className="relative">
                      <User className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-[var(--text-secondary)] pointer-events-none" aria-hidden="true" />
                      <input
                        ref={runnerNameInputRef}
                        id="runnerName"
                        type="text"
                        required
                        aria-required="true"
                        aria-invalid={submitAttempted && !runnerName.trim()}
                        placeholder="EX: JUAN DELA CRUZ"
                        value={runnerName}
                        onChange={(e) => { hasEditedRef.current = true; setRunnerName(e.target.value.toUpperCase()); }}
                        className="w-full min-h-11 glass-inset pl-10 pr-4 py-3 text-sm font-semibold text-[var(--text-primary)] placeholder-[var(--text-secondary)] focus:outline-none focus:ring-2 focus:ring-red-700/50 dark:focus:ring-red-400/50 focus:border-red-700/60 transition"
                      />
                    </div>
                    <p className="text-xs text-[var(--text-secondary)] mt-2 pl-1">Exactly as it should appear on the medal.</p>
                  </div>

                  {/* Bib Input */}
                  <div id="group_bib_number">
                    <label htmlFor="bibNumber" className="block text-xs font-semibold font-display uppercase tracking-wider text-[var(--text-secondary)] mb-2">
                      Bib Number <span className="text-red-700 dark:text-red-400">*</span>
                    </label>
                    <div className="relative">
                      <Hash className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-[var(--text-secondary)] pointer-events-none" aria-hidden="true" />
                      <input
                        ref={bibNumberInputRef}
                        id="bibNumber"
                        type="text"
                        required
                        maxLength={20}
                        aria-required="true"
                        aria-invalid={submitAttempted && !isValidEngravingRefCode(bibNumber)}
                        placeholder="EX: 8842"
                        value={bibNumber}
                        onChange={(e) => {
                          hasEditedRef.current = true;
                          setFormError('');
                          setBibNumber(normalizeEngravingBib(e.target.value));
                        }}
                        className="w-full min-h-11 glass-inset pl-10 pr-4 py-3 text-sm font-mono font-semibold text-[var(--text-primary)] placeholder-[var(--text-secondary)] focus:outline-none focus:ring-2 focus:ring-red-700/50 dark:focus:ring-red-400/50 focus:border-red-700/60 transition"
                      />
                    </div>
                    <p className="text-xs text-[var(--text-secondary)] mt-2 pl-1">Used as your engraving reference code.</p>
                    {existingBibOrder && (
                      <div
                        role="status"
                        className="mt-2 rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 flex flex-wrap items-center justify-between gap-2 text-xs"
                      >
                        <span className="text-[var(--text-primary)] font-semibold">
                          Bib #{getOrderRefCode(existingBibOrder)} already has an engraving order ({getStatusDisplayLabel(existingBibOrder.status)}).
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            setFormError('');
                            setCreatedOrder(existingBibOrder);
                            setViewState('confirmed');
                          }}
                          className="min-h-11 lg:min-h-9 px-3 rounded-lg bg-red-700 hover:bg-red-600 text-white font-semibold uppercase tracking-wider text-xs transition"
                        >
                          View Existing Ticket
                        </button>
                      </div>
                    )}
                  </div>
                </div>

                {/* Section 2: Race Details */}
                <div role="group" aria-labelledby="section-race-details" className="space-y-4 pt-6 border-t border-[var(--border-subtle)]">
                  <div id="section-race-details" className="flex items-center gap-2 mb-1">
                    <span className="w-5 h-5 rounded-md bg-red-700/15 dark:bg-red-500/15 text-red-700 dark:text-red-400 flex items-center justify-center text-xs font-semibold shrink-0">2</span>
                    <span className="text-xs font-semibold font-display uppercase tracking-widest text-[var(--text-secondary)]">Race Details</span>
                  </div>

                  {/* Distance Selector */}
                  <div id="group_distance">
                    <label htmlFor="distance" className="block text-xs font-semibold font-display uppercase tracking-wider text-[var(--text-secondary)] mb-2">
                      Race Distance (KM) <span className="text-red-700 dark:text-red-400">*</span>
                    </label>
                    <Select
                      id="distance"
                      value={distance}
                      onChange={(nextValue) => { hasEditedRef.current = true; setDistance(nextValue); }}
                      leadingIcon={<MapPin className="w-4 h-4" aria-hidden="true" />}
                      surface="inset"
                      size="md"
                      options={[
                        ...ENGRAVING_DISTANCE_PRESETS.map((km) => ({ value: km, label: km })),
                        { value: 'Custom', label: 'Custom KM...' },
                      ]}
                    />
                  </div>

                  {/* Custom Distance numeric KM input */}
                  {distance === 'Custom' && (
                    <div id="group_custom_distance">
                      <label htmlFor="customDistance" className="block text-xs font-semibold font-display uppercase tracking-wider text-[var(--text-secondary)] mb-2">
                        Enter Kilometer Number <span className="text-red-700 dark:text-red-400">*</span>
                      </label>
                      <div className="relative">
                        <input
                          ref={customDistanceInputRef}
                          id="customDistance"
                          type="text"
                          inputMode="decimal"
                          required
                          maxLength={7}
                          aria-required="true"
                          aria-invalid={submitAttempted && distance === 'Custom' && !buildCustomKmDistance(customDistance)}
                          placeholder="EX: 15 or 50"
                          value={customDistance}
                          onChange={(e) => {
                            hasEditedRef.current = true;
                            const raw = e.target.value.replace(/[^0-9.]/g, '');
                            const dotIndex = raw.indexOf('.');
                            const sanitized =
                              dotIndex === -1
                                ? raw
                                : `${raw.slice(0, dotIndex + 1)}${raw.slice(dotIndex + 1).replace(/\./g, '').slice(0, 3)}`;
                            setCustomDistance(sanitized.slice(0, 7));
                          }}
                          className="w-full min-h-11 glass-inset pl-4 pr-12 py-3 text-sm font-mono font-semibold text-[var(--text-primary)] placeholder-[var(--text-secondary)] focus:outline-none focus:ring-2 focus:ring-red-700/50 dark:focus:ring-red-400/50 focus:border-red-700/60 transition"
                        />
                        <span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs font-mono font-semibold text-[var(--text-secondary)] pointer-events-none">
                          KM
                        </span>
                      </div>
                      <p className="text-xs text-[var(--text-secondary)] mt-2 pl-1">Enter a kilometer number (saved as e.g. 15KM or 21.1KM).</p>
                    </div>
                  )}

                  {/* Exact Finishing Time Selectors + 2-decimal Hundredths */}
                  <div id="group_finish_time">
                    <label className="block text-xs font-semibold font-display uppercase tracking-wider text-[var(--text-secondary)] mb-2">
                      Official Finishing Time (2 Decimals) <span className="text-red-700 dark:text-red-400">*</span>
                    </label>

                    <div className="grid grid-cols-2 sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)_auto_minmax(0,1fr)_auto_minmax(0,0.85fr)] items-end gap-2 glass-inset p-3">
                      {/* Hours */}
                      <div className="min-w-0">
                        <label htmlFor="timeHour" className="block text-xs uppercase tracking-wider font-semibold text-[var(--text-secondary)] text-center mb-1">Hours</label>
                        <Select
                          id="timeHour"
                          value={timeHour}
                          onChange={(nextValue) => { hasEditedRef.current = true; setTimeHour(nextValue); }}
                          surface="card"
                          size="md"
                          align="center"
                          minMenuWidth={92}
                          options={Array.from(
                            new Set([
                              ...Array.from({ length: 25 }, (_, i) => String(i).padStart(2, '0')),
                              timeHour,
                            ]),
                          ).map((h) => ({ value: h, label: h }))}
                        />
                      </div>

                      <span className="hidden sm:block text-lg font-semibold text-[var(--text-secondary)] self-end mb-2 shrink-0" aria-hidden="true">:</span>

                      {/* Minutes */}
                      <div className="min-w-0">
                        <label htmlFor="timeMin" className="block text-xs uppercase tracking-wider font-semibold text-[var(--text-secondary)] text-center mb-1">Mins</label>
                        <Select
                          id="timeMin"
                          value={timeMin}
                          onChange={(nextValue) => { hasEditedRef.current = true; setTimeMin(nextValue); }}
                          surface="card"
                          size="md"
                          align="center"
                          minMenuWidth={92}
                          options={Array.from({ length: 60 }, (_, i) => String(i).padStart(2, '0')).map((m) => ({ value: m, label: m }))}
                        />
                      </div>

                      <span className="hidden sm:block text-lg font-semibold text-[var(--text-secondary)] self-end mb-2 shrink-0" aria-hidden="true">:</span>

                      {/* Seconds */}
                      <div className="min-w-0">
                        <label htmlFor="timeSec" className="block text-xs uppercase tracking-wider font-semibold text-[var(--text-secondary)] text-center mb-1">Secs</label>
                        <Select
                          id="timeSec"
                          value={timeSec}
                          onChange={(nextValue) => { hasEditedRef.current = true; setTimeSec(nextValue); }}
                          surface="card"
                          size="md"
                          align="center"
                          minMenuWidth={92}
                          options={Array.from({ length: 60 }, (_, i) => String(i).padStart(2, '0')).map((s) => ({ value: s, label: s }))}
                        />
                      </div>

                      <span className="hidden sm:block text-lg font-semibold text-[var(--text-secondary)] self-end mb-2 shrink-0" aria-hidden="true">.</span>

                      {/* 2-decimal Hundredths */}
                      <div className="min-w-0">
                        <label htmlFor="timeHundredths" className="block text-xs uppercase tracking-wider font-semibold text-[var(--text-secondary)] text-center mb-1">
                          Dec (.00)
                        </label>
                        <input
                          id="timeHundredths"
                          type="text"
                          inputMode="numeric"
                          pattern="[0-9]{1,2}"
                          maxLength={2}
                          aria-label="Sub-second hundredths (2 decimal places)"
                          placeholder="00"
                          value={timeHundredths}
                          onChange={(event) => {
                            hasEditedRef.current = true;
                            setTimeHundredths(event.target.value.replace(/[^0-9]/g, '').slice(0, 2));
                          }}
                          onBlur={() => setTimeHundredths((prev) => prev.padEnd(2, '0').slice(0, 2))}
                          className="w-full min-h-11 rounded-xl border border-[var(--border-control)] bg-[var(--surface-card)] px-2 py-2 text-center text-sm font-mono font-semibold text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-red-700/50 dark:focus:ring-red-400/50"
                        />
                      </div>
                    </div>
                    <p className="text-xs font-mono text-[var(--text-secondary)] mt-2">
                      Engraved preview:{' '}
                      <span className="font-semibold text-[var(--text-primary)] tabular-nums">
                        {buildEngravingTime(timeHour, timeMin, timeSec, timeHundredths)}
                      </span>
                    </p>
                  </div>
                </div>

                {/* Section 3: Personalization (optional) */}
                <div role="group" aria-labelledby="section-personalization" className="space-y-4 pt-6 border-t border-[var(--border-subtle)]">
                  <div id="section-personalization" className="flex flex-wrap items-center gap-2 mb-1">
                    <span className="w-5 h-5 rounded-md bg-red-700/15 dark:bg-red-500/15 text-red-700 dark:text-red-400 flex items-center justify-center text-xs font-semibold shrink-0">3</span>
                    <span className="text-xs font-semibold font-display uppercase tracking-widest text-[var(--text-secondary)]">Personalization</span>
                    <span className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)] bg-[var(--surface-hover)] px-2 py-1 rounded-full">Optional</span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    {/* Rank (Optional) */}
                    <div id="group_rank">
                      <label htmlFor="rank" className="block text-xs font-semibold font-display uppercase tracking-wider text-[var(--text-secondary)] mb-2">
                        Rank / Place
                      </label>
                      <div className="relative">
                        <Trophy className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-[var(--text-secondary)] pointer-events-none" aria-hidden="true" />
                        <input
                          id="rank"
                          type="text"
                          placeholder="EX: 12 / 2400"
                          value={rank}
                          onChange={(e) => setRank(e.target.value.toUpperCase())}
                          className="w-full min-h-11 glass-inset pl-10 pr-4 py-3 text-sm font-semibold text-[var(--text-primary)] placeholder-[var(--text-secondary)] focus:outline-none focus:ring-2 focus:ring-red-700/50 dark:focus:ring-red-400/50 focus:border-red-700/60 transition"
                        />
                      </div>
                    </div>

                    {/* Inscription (Optional) */}
                    <div id="group_inscription">
                      <label htmlFor="customInscription" className="block text-xs font-semibold font-display uppercase tracking-wider text-[var(--text-secondary)] mb-2">
                        Custom Text
                      </label>
                      <div className="relative">
                        <MessageSquare className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-[var(--text-secondary)] pointer-events-none" aria-hidden="true" />
                        <input
                          id="customInscription"
                          type="text"
                          placeholder="EX: TEAM NAME"
                          value={customInscription}
                          onChange={(e) => setCustomInscription(e.target.value.toUpperCase())}
                          className="w-full min-h-11 glass-inset pl-10 pr-4 py-3 text-sm font-semibold text-[var(--text-primary)] placeholder-[var(--text-secondary)] focus:outline-none focus:ring-2 focus:ring-red-700/50 dark:focus:ring-red-400/50 focus:border-red-700/60 transition"
                        />
                      </div>
                    </div>
                  </div>
                </div>

                {formError && (
                  <p role="alert" className="text-xs font-semibold text-red-700 dark:text-red-400 bg-red-500/10 border border-red-500/30 rounded-[var(--radius-control)] px-4 py-3 flex items-center gap-2">
                    <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
                    <span>{formError}</span>
                  </p>
                )}

                {/* Submit Button */}
                <button
                  type="submit"
                  disabled={submitting}
                  className={`min-h-11 w-full py-4 px-6 rounded-[var(--radius-control)] font-display font-semibold uppercase text-xs tracking-widest shadow-xl flex items-center justify-center gap-2 transition duration-200 ${
                    submitting
                      ? 'bg-[var(--surface-hover)] text-[var(--text-secondary)] cursor-not-allowed'
                      : 'text-white bg-gradient-to-r from-red-700 to-red-800 hover:from-red-600 hover:to-red-700 shadow-red-900/30'
                  }`}
                >
                  {submitting ? (
                    <>
                      <RefreshCw className="w-4 h-4 motion-safe:animate-spin" aria-hidden="true" />
                      Connecting & Syncing...
                    </>
                  ) : (
                    <>
                      CONFIRM & REGISTER INSCRIPTION
                      <ArrowRight className="w-4 h-4" aria-hidden="true" />
                    </>
                  )}
                </button>

              </form>
            </div>
          </div>

          {/* Real-time Queue Status */}
          <div className="min-w-0 lg:sticky lg:top-6 flex flex-col">
            <div className="w-full min-w-0 rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] p-3 text-left space-y-2.5">
              <h3 className="text-xs font-semibold font-display uppercase tracking-widest text-[var(--text-secondary)] flex items-center gap-1.5">
                <Clock className="w-3.5 h-3.5 text-red-700 dark:text-red-400" aria-hidden="true" />
                Live Engraving Queue
              </h3>
              <dl className="grid grid-cols-2 divide-x divide-[var(--border-subtle)] rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-inset)]">
                <div className="px-2.5 py-2">
                  <dt className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">In Queue</dt>
                  <dd className="text-sm font-mono font-semibold tabular-nums text-red-700 dark:text-red-400 mt-0.5">
                    {activeQueueCount}
                  </dd>
                </div>
                <div className="px-2.5 py-2">
                  <dt className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">Est. Wait</dt>
                  <dd className="text-sm font-mono font-semibold tabular-nums text-[var(--text-primary)] mt-0.5">
                    ~{activeQueueCount * 2} min
                  </dd>
                </div>
              </dl>
            </div>
          </div>

        </div>
      ) : (
        /* CONFIRMED STATE / STATUS MONITORING SCREEN */
        <div id="confirmed_screen" className="max-w-4xl mx-auto rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] p-3 sm:p-6 text-center space-y-5">

          {/* Confirmed banner */}
          <div className="flex flex-col items-center">
            <div className="w-12 h-12 bg-red-500/10 rounded-full flex items-center justify-center border border-red-500/20 mb-3">
              <CheckCircle className="w-7 h-7 text-red-700 dark:text-red-400" aria-hidden="true" />
            </div>

            <h2 className="text-xl sm:text-2xl font-semibold font-display tracking-tight text-[var(--text-primary)] uppercase">Your Medal Inscription is Registered!</h2>
            <p className="text-xs sm:text-sm text-[var(--text-secondary)] mt-1.5 max-w-lg mx-auto">
              Walk to the engraving booth or stand by. This ticket monitor updates in real time.
            </p>
          </div>

          {/* Ticket ID Box */}
          <div className="max-w-md mx-auto glass-inset py-6 px-3 sm:px-4 relative overflow-x-clip">
            <div className="inline-flex sm:absolute sm:top-0 sm:right-0 py-1 px-3 bg-red-700 font-display font-semibold text-xs tracking-widest text-white rounded-full sm:rounded-none sm:rounded-bl-2xl uppercase mb-2 sm:mb-0">ACTIVE TICKET</div>

            <span className="block text-xs font-semibold text-[var(--text-secondary)] uppercase tracking-widest mb-2">Reference Code (Bib #)</span>

            {/* Highly readable, separated code display - responsive to never overflow on tiny phones! */}
            <div className="flex flex-wrap items-center justify-center gap-2 my-4">
              {(createdOrder ? getOrderRefCode(createdOrder) : '').split('').map((char, idx) => (
                <span
                  key={idx}
                  className="w-11 sm:w-14 h-14 sm:h-16 rounded-2xl bg-[var(--surface-card)] border border-[var(--border-default)] flex items-center justify-center text-2xl sm:text-3xl font-mono font-semibold text-red-700 dark:text-red-400 shadow-lg"
                >
                  {char}
                </span>
              ))}
            </div>

            <p className="text-xs text-[var(--text-secondary)] mt-2 font-normal">
              Operator can pull your data instantly using bib reference code{' '}
              <span className="font-mono bg-[var(--surface-card)] border border-[var(--border-default)] text-red-700 dark:text-red-400 px-2 py-1 rounded-lg text-sm">
                {createdOrder ? getOrderRefCode(createdOrder) : ''}
              </span>
              . No typing mistakes.
            </p>

            {/* Offline-resilient Sync QR Code Ticket block */}
            <div className="mt-6 pt-5 border-t border-[var(--border-subtle)] flex flex-col items-center">
              <span className="text-xs font-semibold text-red-700 dark:text-red-400 uppercase tracking-widest mb-2 font-sans flex items-center gap-2">
                <WifiOff className="w-3.5 h-3.5 text-red-700 dark:text-red-400" aria-hidden="true" />
                Offline Ultra-Scan QR Sync
              </span>
              <p className="text-xs text-[var(--text-secondary)] max-w-xs mb-4 text-center leading-relaxed font-sans font-normal">
                No internet on-site? Show this QR to the operator laptop camera. <strong className="text-red-700 dark:text-red-400">Select the QR below to view it full screen</strong> for easier scanning.
              </p>

              <button
                type="button"
                onClick={() => setIsQrMaximized(true)}
                aria-label="Open full-screen sync QR code"
                className="bg-white p-3 sm:p-4 rounded-2xl inline-block shadow-2xl border border-[var(--border-default)] cursor-pointer hover:scale-105 active:scale-95 transition-[transform,opacity] duration-200 relative group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600"
              >
                <span className="absolute inset-0 bg-black/5 opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 transition duration-150 rounded-2xl flex items-center justify-center">
                  <span className="bg-black/90 text-white font-mono text-xs py-1 px-2 rounded-lg tracking-wider">TAP TO ZOOM</span>
                </span>
                <QRCodeSVG
                  value={createdOrder ? buildEngravingQrPayload(createdOrder) : 'RXPv2'}
                  size={180}
                  level="M"
                />
              </button>
              <button
                type="button"
                onClick={() => setIsQrMaximized(true)}
                className="min-h-11 px-3 text-xs text-red-700 dark:text-red-400 font-mono mt-2 uppercase tracking-widest font-semibold hover:underline"
              >
                Tap to enlarge full screen
              </button>
              <span className="text-xs text-[var(--text-secondary)] font-mono tracking-wide mt-1">HIGH-CONTRAST QR SYNC TICKET</span>
            </div>

            {/* FULL SCREEN MAXIMIZED QR SHEET */}
            {isQrMaximized && (
              <DialogSurface
                variant="sheet"
                dismissOnBackdropClick
                maxWidthCss="28rem"
                titleId="engraving-qr-zoom-title"
                onRequestClose={() => setIsQrMaximized(false)}
                bodyClassName="p-4 sm:p-6 flex flex-col items-center text-center space-y-4"
              >
                <div className="w-full flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-red-700 dark:text-red-400 uppercase tracking-widest font-mono inline-flex items-center gap-1.5">
                    <WifiOff className="w-3.5 h-3.5" aria-hidden="true" />
                    Sync Ticket
                  </span>
                  <button
                    type="button"
                    onClick={() => setIsQrMaximized(false)}
                    aria-label="Close zoomed QR ticket"
                    className="min-h-11 px-3 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] hover:bg-[var(--surface-hover)] text-[var(--text-primary)] text-xs font-mono tracking-wider font-semibold uppercase transition"
                  >
                    Close
                  </button>
                </div>

                <div className="space-y-1">
                  <h3 id="engraving-qr-zoom-title" className="text-base font-semibold text-[var(--text-primary)] uppercase font-display tracking-tight">
                    Runner {createdOrder?.runnerName}
                  </h3>
                  <p className="text-xs text-[var(--text-secondary)] max-w-xs leading-normal">
                    Hold your screen directly in front of the laser station camera.
                  </p>
                </div>

                <div className="bg-white p-4 rounded-2xl border-2 border-red-500/30">
                  <QRCodeSVG
                    value={createdOrder ? buildEngravingQrPayload(createdOrder) : 'RXPv2'}
                    size={240}
                    level="L"
                  />
                </div>

                <div className="w-full rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] p-3">
                  <span className="text-xs font-mono text-[var(--text-secondary)] uppercase block tracking-wider mb-0.5">Bib Reference Code</span>
                  <span className="text-xl font-mono font-semibold tabular-nums text-red-700 dark:text-red-400 tracking-widest">
                    {createdOrder ? getOrderRefCode(createdOrder) : ''}
                  </span>
                </div>

                <button
                  type="button"
                  onClick={() => setIsQrMaximized(false)}
                  className="min-h-11 w-full bg-red-700 hover:bg-red-600 text-white font-mono font-semibold py-2.5 rounded-xl uppercase text-xs tracking-wider transition"
                >
                  Done Scanning
                </button>
              </DialogSurface>
            )}
          </div>

          {/* Live Status Tracker Stepper */}
          <div className="max-w-2xl mx-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-inset)] p-3 sm:p-5">
            <h3 className="text-xs font-semibold uppercase font-display tracking-widest text-[var(--text-secondary)] mb-4">
              Live Laser Operations Tracker
            </h3>

            {/* Steps bar */}
            <div className="grid grid-cols-4 gap-1 sm:gap-2 relative">
              {/* Progress Line bar Background */}
              <div className="absolute top-5 left-8 right-8 h-0.5 bg-[var(--surface-hover)] -z-0 rounded"></div>

              {/* Stepper items */}
              {(['queued', 'inprogress', 'ready', 'completed'] as EngravingStatus[]).map((step, idx) => {
                const status = getStepStatus(step);
                return (
                  <div key={step} className="flex flex-col items-center relative z-10">
                    {/* Circle Indicator */}
                    <div className={`w-10 h-10 rounded-full flex items-center justify-center border transition-colors duration-200 ${
                      status === 'complete'
                        ? 'bg-emerald-700 border-emerald-700 text-white'
                        : status === 'current'
                        ? 'bg-red-700 border-red-700 text-white font-semibold shadow-lg shadow-red-700/20'
                        : 'bg-[var(--surface-card)] border-[var(--border-default)] text-[var(--text-secondary)]'
                    }`}>
                      {status === 'complete' ? (
                        <span className="font-semibold">✓</span>
                      ) : (
                        <span className="font-mono text-xs">{idx + 1}</span>
                      )}
                    </div>
                    {/* Step label */}
                    <span className={`text-xs font-semibold tracking-normal sm:tracking-wider break-words uppercase mt-2 text-center leading-tight ${
                      status === 'current' ? 'text-red-700 dark:text-red-400' : 'text-[var(--text-secondary)]'
                    }`}>
                      {step === 'queued' ? 'Queued' : step === 'inprogress' ? 'Engraving' : step === 'ready' ? 'Ready' : 'Completed'}
                    </span>
                  </div>
                );
              })}
            </div>

            {/* Current State Indicator Alert Message */}
            {createdOrder && (
              <div className="mt-8 bg-[var(--surface-card)]/80 border border-[var(--border-subtle)] rounded-2xl p-4 text-center">
                <span className="text-xs uppercase font-semibold tracking-widest text-[var(--text-secondary)] block mb-1">Queue State Message</span>
                <p className="text-sm font-semibold text-[var(--text-primary)] mt-1 uppercase tracking-wide">
                  {getStatusDisplayLabel(createdOrder.status)}
                </p>
                {createdOrder.status === 'queued' && (
                  <p className="text-xs text-[var(--text-secondary)] mt-2 max-w-sm mx-auto">
                    Operator will retrieve your ticket code shortly. Stay close to the booth area.
                  </p>
                )}
                {createdOrder.status === 'inprogress' && (
                  <p className="text-xs text-[var(--text-secondary)] mt-2 max-w-sm mx-auto">
                    The laser inscriber is active. Your layout is being cut into the physical medal.
                  </p>
                )}
                {createdOrder.status === 'ready' && (
                  <div className="mt-3 flex flex-col items-center justify-center bg-emerald-950/15 dark:bg-emerald-950/30 border border-emerald-700/40 p-3 rounded-xl">
                    <CheckCircle className="w-5 h-5 text-emerald-700 dark:text-emerald-400" aria-hidden="true" />
                    <p className="text-xs text-emerald-800 dark:text-emerald-300 mt-2 font-semibold uppercase tracking-wider">
                      Please Walk up to the engraving operators now to collect!
                    </p>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Form details confirmation rundown to verify for safety */}
          <div className="max-w-md mx-auto glass-inset p-5 text-left space-y-4">
            <h4 className="text-xs font-semibold font-display uppercase tracking-widest text-[var(--text-secondary)] border-b border-[var(--border-subtle)] pb-3">Registered Inscription Verification</h4>
            <div className="grid grid-cols-2 gap-x-4 gap-y-4 text-xs text-[var(--text-primary)]">
              <div>
                <span className="text-[var(--text-secondary)] text-xs uppercase block mb-1">Name</span>
                <span className="font-semibold text-[var(--text-primary)] truncate block">{createdOrder?.runnerName}</span>
              </div>
              <div>
                <span className="text-[var(--text-secondary)] text-xs uppercase block mb-1">Ref / Bib</span>
                <span className="font-mono font-semibold text-[var(--text-primary)] block">#{createdOrder ? getOrderRefCode(createdOrder) : ''}</span>
              </div>
              <div>
                <span className="text-[var(--text-secondary)] text-xs uppercase block mb-1">Distance</span>
                <span className="font-mono font-semibold text-[var(--text-primary)] block">{formatEngravingDistance(createdOrder?.distance)}</span>
              </div>
              <div>
                <span className="text-[var(--text-secondary)] text-xs uppercase block mb-1">Finishing Time</span>
                <span className="font-mono font-semibold text-[var(--text-primary)] tabular-nums block">{formatEngravingTime(createdOrder?.finishingTime)}</span>
              </div>
              {createdOrder?.rank && (
                <div className="col-span-2 border-t border-[var(--border-subtle)] pt-3 mt-1">
                  <span className="text-[var(--text-secondary)] text-xs uppercase block mb-1">Rank</span>
                  <span className="font-semibold text-[var(--text-primary)] block">{createdOrder.rank}</span>
                </div>
              )}
              {createdOrder?.customInscription && (
                <div className="col-span-2 border-t border-[var(--border-subtle)] pt-3">
                  <span className="text-[var(--text-secondary)] text-xs uppercase block mb-1">Custom Inscription</span>
                  <span className="italic text-[var(--text-primary)] block">"{createdOrder.customInscription}"</span>
                </div>
              )}
            </div>
          </div>

          {/* Actions panel */}
          <div className="flex flex-col sm:flex-row justify-center items-center gap-4 pt-6 border-t border-[var(--border-subtle)]">
            <button
              type="button"
              onClick={() => {
                setViewState('form');
                setCreatedOrder(null);
                setConflictOrder(null);
                setFormError('');
                setSubmitAttempted(false);
                setRunnerName('');
                setBibNumber('');
                setRank('');
                setCustomInscription('');
              }}
              className="min-h-11 w-full sm:w-auto text-xs font-semibold font-display tracking-widest uppercase text-white bg-gradient-to-r from-red-700 to-red-800 hover:from-red-600 hover:to-red-700 px-6 py-3 rounded-[var(--radius-control)] flex items-center justify-center gap-2 transition shadow-lg shadow-red-900/30"
            >
              <Award className="w-4 h-4" aria-hidden="true" /> REGISTER ANOTHER MEDAL
            </button>
            {createdOrder?.status === 'queued' ? (
              <button
                type="button"
                onClick={triggerCancelConfirm}
                className="min-h-11 w-full sm:w-auto text-xs font-semibold font-display tracking-widest uppercase text-[var(--text-secondary)] hover:text-red-700 dark:hover:text-red-400 glass-inset hover:bg-[var(--surface-hover)] px-6 py-3 flex items-center justify-center gap-2 transition"
              >
                <XCircle className="w-4 h-4" aria-hidden="true" /> CANCEL MEDAL REGISTER
              </button>
            ) : (
              <p className="text-xs text-[var(--text-secondary)]">
                Order is already in progress; ask the engraving booth operator for any changes.
              </p>
            )}
          </div>

        </div>
      )}

      {/* BOTTOM-ANCHORED CONFIRMATION SHEET FOR CANCEL ORDER */}
      {showCancelConfirm && (
        <DialogSurface
          alert
          variant="sheet"
          maxWidthCss="28rem"
          titleId="cancel-medal-order-title"
          onRequestClose={() => setShowCancelConfirm(false)}
          className="border-red-500/30"
          bodyClassName="p-4 sm:p-6 text-center space-y-4"
        >
          <div className="mx-auto w-11 h-11 bg-red-500/10 text-red-700 dark:text-red-400 rounded-full flex items-center justify-center">
            <AlertTriangle className="w-5 h-5" aria-hidden="true" />
          </div>
          <div className="space-y-1.5">
            <h3 id="cancel-medal-order-title" className="text-base font-semibold text-[var(--text-primary)] uppercase tracking-tight">Cancel Medal Registration?</h3>
            <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
              This cancels and deletes your engraving request immediately.
            </p>
          </div>

          <div className="grid grid-cols-2 gap-2.5 pt-1">
            <button
              type="button"
              onClick={() => setShowCancelConfirm(false)}
              className="min-h-11 w-full rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] hover:bg-[var(--surface-hover)] text-[var(--text-primary)] font-semibold py-2.5 px-3 text-xs uppercase tracking-wider transition"
            >
              No, Keep It
            </button>
            <button
              type="button"
              onClick={handleExecuteCancelOrder}
              className="min-h-11 w-full bg-red-700 hover:bg-red-600 text-white font-semibold py-2.5 px-3 rounded-xl text-xs uppercase tracking-wider transition"
            >
              Yes, Cancel Order
            </button>
          </div>
        </DialogSurface>
      )}
    </div>
  );
}
