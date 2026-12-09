import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  BarChart2,
  Bell,
  Calendar,
  Check,
  CheckCircle2,
  CheckSquare,
  ChevronLeft,
  ChevronRight,
  Clock,
  Coins,
  Copy,
  Cpu,
  DownloadCloud,
  FileDown,
  FileText,
  Flag,
  HelpCircle,
  ListOrdered,
  PenTool,
  Play,
  Printer,
  QrCode,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Trash2,
  Users,
  Volume2,
  VolumeX,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import {
  collection,
  deleteDoc,
  doc,
  getDocs,
  onSnapshot,
  query,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { db } from '../firebase';
import { authenticatedFetch, useAccess, useScopedRaces } from '../lib/access';
import { MAX_BACKUP_JSON_BYTES, assertSafeImportFile, stripUnsafeKeys } from '../lib/security';
import { startLanJsonPoller } from '../lib/lanBridge';
import {
  DEFAULT_ENGRAVING_TIME,
  LIGHTBURN_CSV_FIELDS,
  type LightBurnCsvScope,
  buildEngravingCsv,
  buildEngravingCsvRow,
  buildEngravingTsvRow,
  findDuplicateBibOrder,
  findOrderByRefCode,
  formatEngravingDistance,
  formatEngravingTime,
  getOrderRefCode,
  isValidEngravingRefCode,
  normalizeEngravingBib,
  parseEngravingQrPayload,
  selectOrdersForLightBurnCsv,
} from '../lib/engraving';
import { cleanEngravingText } from '../lib/engravingLayout';
import { subscribeLiveResultByRace } from '../lib/liveResultsStore';
import { getSharedRaceRunnersSnapshot, subscribeSharedRaceRunners } from '../lib/raceDataStore';
import { formatDateTime } from '../lib/preciseTime';
import { useWorkspaceHeader } from '../lib/workspaceHeader';
import { EngravingOrder, EngravingStats, EngravingStatus, PublicLeaderboardEntry, RunnerProfile } from '../types';
import QrScannerModal from './QrScannerModal';
import DialogSurface from './ui/DialogSurface';
import { useFeedback } from './ui/FeedbackProvider';
import { AnimatedMetricValue, ValueSkeleton } from './ui/MotionPrimitives';
import { Select } from './ui/Select';

const EngravingLayoutStudio = lazy(() => import('./engraving/EngravingLayoutStudio'));

type MasterView = 'queue' | 'roster';

/** Rank text stored on an order, e.g. "#12 (M 30-39 #3)" (max 50 chars per Firestore rules). */
function buildFinisherRankText(entry: PublicLeaderboardEntry): string {
  if (entry.podiumIneligible) return '';
  const overall = entry.overallRank ?? entry.rank;
  if (!overall || overall <= 0) return '';
  const category = entry.categoryRank ? ` (${entry.categoryLabel || 'Cat'} #${entry.categoryRank})` : '';
  return `#${overall}${category}`.slice(0, 50);
}

const DESKTOP_QUERY = '(min-width: 1024px)';

function useIsDesktop(): boolean {
  const [isDesktop, setIsDesktop] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.matchMedia(DESKTOP_QUERY).matches : true,
  );

  useEffect(() => {
    const media = window.matchMedia(DESKTOP_QUERY);
    const update = () => setIsDesktop(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);

  return isDesktop;
}

const STATUS_META: Record<
  EngravingStatus,
  { label: string; shortLabel: string; badgeClass: string; rowAccent: string }
> = {
  queued: {
    label: 'Queued',
    shortLabel: 'Queued',
    badgeClass:
      'bg-yellow-100 text-yellow-900 border-yellow-400 dark:bg-yellow-950/60 dark:text-yellow-300 dark:border-yellow-700',
    rowAccent: 'border-l-yellow-600 dark:border-l-yellow-500',
  },
  inprogress: {
    label: 'Engraving',
    shortLabel: 'Engraving',
    badgeClass:
      'bg-red-100 text-red-800 border-red-400 dark:bg-red-950/60 dark:text-red-300 dark:border-red-700',
    rowAccent: 'border-l-red-600 dark:border-l-red-500',
  },
  ready: {
    label: 'Ready',
    shortLabel: 'Ready',
    badgeClass:
      'bg-blue-100 text-blue-900 border-blue-400 dark:bg-blue-950/60 dark:text-blue-300 dark:border-blue-700',
    rowAccent: 'border-l-blue-600 dark:border-l-blue-500',
  },
  completed: {
    label: 'Completed',
    shortLabel: 'Done',
    badgeClass:
      'bg-emerald-100 text-emerald-900 border-emerald-400 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-700',
    rowAccent: 'border-l-emerald-600 dark:border-l-emerald-500',
  },
};

function StatusIcon({ status }: { status: EngravingStatus }) {
  switch (status) {
    case 'queued':
      return <Clock className="w-3 h-3 shrink-0" aria-hidden="true" />;
    case 'inprogress':
      return <Play className="w-3 h-3 shrink-0" aria-hidden="true" />;
    case 'ready':
      return <CheckCircle2 className="w-3 h-3 shrink-0" aria-hidden="true" />;
    case 'completed':
      return <CheckSquare className="w-3 h-3 shrink-0" aria-hidden="true" />;
  }
}

export interface EngravingLaunchRequest {
  raceId: string;
  nonce: number;
}

interface OperatorDashboardProps {
  launchRequest?: EngravingLaunchRequest | null;
  fixtureOrders?: EngravingOrder[];
}

export default function OperatorDashboard({ launchRequest, fixtureOrders }: OperatorDashboardProps = {}) {
  const { can, authority } = useAccess();
  const races = useScopedRaces(!fixtureOrders);
  const { notify } = useFeedback();
  const headerCtx = useWorkspaceHeader();
  const isDesktop = useIsDesktop();

  const [orders, setOrders] = useState<EngravingOrder[]>(() => fixtureOrders || []);
  const [loading, setLoading] = useState(() => !fixtureOrders);
  const [ordersError, setOrdersError] = useState<string | null>(null);
  const [selectedRaceId, setSelectedRaceId] = useState(
    () => launchRequest?.raceId || localStorage.getItem('racepulse_engraving_race') || '',
  );
  useEffect(() => {
    if (!launchRequest?.raceId) return;
    localStorage.setItem('racepulse_engraving_race', launchRequest.raceId);
    setSelectedRaceId(launchRequest.raceId);
    setRunnerSearch('');
  }, [launchRequest?.nonce, launchRequest?.raceId]);
  const [eventRunners, setEventRunners] = useState<RunnerProfile[]>([]);
  const [eventRunnersLoading, setEventRunnersLoading] = useState(false);
  const [eventRunnersError, setEventRunnersError] = useState<string | null>(null);
  const [runnerSearch, setRunnerSearch] = useState('');
  const [masterView, setMasterView] = useState<MasterView>('queue');
  const [showLayoutStudio, setShowLayoutStudio] = useState(false);
  const [finishersOnly, setFinishersOnly] = useState(false);
  const [liveResultsByBib, setLiveResultsByBib] = useState<Map<string, PublicLeaderboardEntry>>(() => new Map());
  const [liveResultsFinal, setLiveResultsFinal] = useState(false);
  const [queueingBib, setQueueingBib] = useState<string | null>(null);

  // Filtering and Searching State
  const [searchTerm, setSearchTerm] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | EngravingStatus>('all');

  // Double-Check helper input & active detail selection
  const [doubleCheckCode, setDoubleCheckCode] = useState('');

  // State for showing copy check mark feedback per-field
  const [copiedStates, setCopiedStates] = useState<Record<string, boolean>>({});

  // Sound & Header Config Popover
  const [soundEnabled, setSoundEnabled] = useState(false);
  const [newOrderAlert, setNewOrderAlert] = useState<string | null>(null);
  const [showConfigPopover, setShowConfigPopover] = useState(false);
  const [showLightBurnModal, setShowLightBurnModal] = useState(false);
  const [csvScope, setCsvScope] = useState<LightBurnCsvScope>('active');
  const [csvIncludeHeader, setCsvIncludeHeader] = useState(true);

  // Offline & QR Sync States
  const [showQrScanModal, setShowQrScanModal] = useState(false);
  const [qrScanSuccessMessage, setQrScanSuccessMessage] = useState('');
  const [qrScanError, setQrScanError] = useState('');

  const [showBackupModal, setShowBackupModal] = useState(false);
  const [backupSuccessMessage, setBackupSuccessMessage] = useState('');
  const [backupErrorMessage, setBackupErrorMessage] = useState('');

  // PDF Report Generation Modal States
  const [showPdfModal, setShowPdfModal] = useState(false);
  const [pdfRaceName, setPdfRaceName] = useState('ANNUAL MARATHON CHAMPIONSHIP');
  const [pdfReportFilter, setPdfReportFilter] = useState<
    'all' | 'completed' | 'queued' | 'inprogress' | 'ready'
  >('all');

  // Dual Offline LAN + Firestore sync state
  const [lanConnected, setLanConnected] = useState<boolean | null>(null);
  const [isOnline, setIsOnline] = useState<boolean>(
    typeof navigator !== 'undefined' ? navigator.onLine : true,
  );
  const [pricePerMedal, setPricePerMedal] = useState<number>(() => {
    const saved = localStorage.getItem('price_per_medal');
    const parsed = saved ? parseFloat(saved) : 150;
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : 150;
  });

  const handlePriceChange = (val: number) => {
    const safe = Number.isFinite(val) && val >= 0 ? val : 0;
    setPricePerMedal(safe);
    localStorage.setItem('price_per_medal', safe.toString());
  };

  const [deleteConfirmOrder, setDeleteConfirmOrder] = useState<EngravingOrder | null>(null);
  const [showPurgeConfirm, setShowPurgeConfirm] = useState(false);

  const firestoreOrdersRef = useRef<EngravingOrder[]>([]);
  const localOrdersRef = useRef<EngravingOrder[]>([]);
  const prevCountRef = useRef<number>(0);
  const ordersRef = useRef<EngravingOrder[]>([]);
  ordersRef.current = orders;
  const soundEnabledRef = useRef<boolean>(soundEnabled);
  soundEnabledRef.current = soundEnabled;

  const queueSearchRef = useRef<HTMLInputElement>(null);
  const doubleCheckInputRef = useRef<HTMLInputElement>(null);
  const pricingInputRef = useRef<HTMLInputElement>(null);

  // Coordinate desktop viewport lock with App shell & WorkspaceShell
  const setDesktopLocked = headerCtx?.setDesktopLocked;
  useEffect(() => {
    if (!setDesktopLocked) return;
    setDesktopLocked(isDesktop);
    return () => setDesktopLocked(false);
  }, [isDesktop, setDesktopLocked]);

  // Network online/offline reactivity
  useEffect(() => {
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  const triggerBeepSound = () => {
    try {
      const audioCtx = new (window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext)();
      const oscillator = audioCtx.createOscillator();
      const gainNode = audioCtx.createGain();

      oscillator.type = 'sine';
      oscillator.frequency.value = 880;
      gainNode.gain.setValueAtTime(0.1, audioCtx.currentTime);
      gainNode.gain.exponentialRampToValueAtTime(0.01, audioCtx.currentTime + 0.3);

      oscillator.connect(gainNode);
      gainNode.connect(audioCtx.destination);

      oscillator.start();
      oscillator.stop(audioCtx.currentTime + 0.3);
    } catch {
      // Browser autoplay policy may block audio before user gesture.
    }
  };

  // Unified data blending merger with timestamp-based conflict resolving
  const mergeAndPublish = () => {
    const combinedMap = new Map<string, EngravingOrder>();

    const insertOrResolve = (o: EngravingOrder) => {
      const existing = combinedMap.get(o.id);
      if (!existing) {
        combinedMap.set(o.id, o);
      } else {
        const timeExisting = new Date(existing.updatedAt).getTime() || 0;
        const timeNew = new Date(o.updatedAt).getTime() || 0;
        if (timeNew > timeExisting) {
          combinedMap.set(o.id, o);
        }
      }
    };

    firestoreOrdersRef.current.forEach(insertOrResolve);
    localOrdersRef.current.forEach(insertOrResolve);

    const mergedList = Array.from(combinedMap.values());

    // Sort active laser work first, then queued, then ready, then completed
    mergedList.sort((a, b) => {
      const orderWeight: Record<EngravingStatus, number> = {
        inprogress: 1,
        queued: 2,
        ready: 3,
        completed: 4,
      };
      const weightA = orderWeight[a.status] || 99;
      const weightB = orderWeight[b.status] || 99;

      if (weightA !== weightB) return weightA - weightB;
      return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
    });

    if (mergedList.length > prevCountRef.current && prevCountRef.current > 0) {
      const newlyAdded = mergedList.find((o) => !ordersRef.current.some((exist) => exist.id === o.id));
      if (newlyAdded) {
        setNewOrderAlert(`New order queued: ${newlyAdded.runnerName} (Bib #${getOrderRefCode(newlyAdded)})`);
        window.setTimeout(() => setNewOrderAlert(null), 5000);
        if (soundEnabledRef.current) triggerBeepSound();
      }
    }

    setOrders(mergedList);
    prevCountRef.current = mergedList.length;
    setLoading(false);
  };

  // Fixture sync for visual/interactive testing
  useEffect(() => {
    if (!fixtureOrders) return;
    setOrders(fixtureOrders);
    setLoading(false);
    setOrdersError(null);
  }, [fixtureOrders]);

  // 1. Firestore Cloud Database Listener
  useEffect(() => {
    if (fixtureOrders) return;
    const q = query(collection(db, 'orders'));
    const unsubscribe = onSnapshot(
      q,
      (snapshot) => {
        const ordersList: EngravingOrder[] = [];
        snapshot.forEach((docSnap) => {
          ordersList.push(docSnap.data() as EngravingOrder);
        });
        firestoreOrdersRef.current = ordersList;
        setOrdersError(null);
        mergeAndPublish();
      },
      (error) => {
        console.warn('Cloud Firestore stream offline or restricted:', error.message);
        if (localOrdersRef.current.length === 0) {
          setOrdersError('Cloud sync unavailable. Waiting for local LAN queue or reconnect.');
        }
        setLoading(false);
      },
    );
    return () => unsubscribe();
  }, [fixtureOrders]);

  // Event-scoped registration roster listener
  useEffect(() => {
    localStorage.setItem('racepulse_engraving_race', selectedRaceId);
    if (fixtureOrders || !selectedRaceId) {
      setEventRunners([]);
      setEventRunnersLoading(false);
      setEventRunnersError(null);
      return;
    }
    const warm = getSharedRaceRunnersSnapshot(selectedRaceId);
    if (warm.loaded) {
      setEventRunners(
        [...warm.items].sort((a, b) => a.bibNumber.localeCompare(b.bibNumber, undefined, { numeric: true })),
      );
      setEventRunnersLoading(false);
      setEventRunnersError(null);
    } else {
      setEventRunnersLoading(true);
      setEventRunnersError(null);
    }
    const unsubscribe = subscribeSharedRaceRunners(selectedRaceId, (snap) => {
      if (snap.loaded) {
        const runners = [...snap.items].sort((a, b) =>
          a.bibNumber.localeCompare(b.bibNumber, undefined, { numeric: true }),
        );
        setEventRunners(runners);
        setEventRunnersLoading(false);
        setEventRunnersError(null);
      } else if (snap.error) {
        console.warn('Engraving event roster listener failed:', snap.error);
        setEventRunners([]);
        setEventRunnersLoading(false);
        setEventRunnersError('Could not load event roster. Check network connection or permissions.');
      }
    });
    return () => unsubscribe();
  }, [fixtureOrders, selectedRaceId]);

  // Published results for the selected race. Timing publishes each finisher as
  // soon as they cross, so medals can be engraved before the last runner is in.
  useEffect(() => {
    if (fixtureOrders || !selectedRaceId) {
      setLiveResultsByBib(new Map());
      setLiveResultsFinal(false);
      return;
    }
    return subscribeLiveResultByRace(selectedRaceId, (summary) => {
      const next = new Map<string, PublicLeaderboardEntry>();
      for (const entry of summary?.officialResults || []) {
        const bib = normalizeEngravingBib(entry.bibNumber);
        if (bib && entry.finishTime) next.set(bib, entry);
      }
      setLiveResultsByBib(next);
      setLiveResultsFinal(summary?.status === 'completed');
    });
  }, [fixtureOrders, selectedRaceId]);

  // 2. Local Express LAN Server Sync
  useEffect(() => {
    if (fixtureOrders) return;
    return startLanJsonPoller({
      endpoint: '/api/orders',
      fetcher: authenticatedFetch,
      activeIntervalMs: 2000,
      onData: (payload) => {
        const record = (payload && typeof payload === 'object') ? (payload as { orders?: EngravingOrder[] }) : {};
        setLanConnected(true);
        setOrdersError(null);
        localOrdersRef.current = record.orders || [];
        mergeAndPublish();
      },
      onDisconnected: () => setLanConnected(false),
    });
  }, [fixtureOrders]);

  // Stats calculation
  const stats: EngravingStats = useMemo(
    () =>
      orders.reduce(
        (acc, order) => {
          acc.total += 1;
          acc[order.status] += 1;
          const dist = formatEngravingDistance(order.distance, 'Other');
          acc.byDistance[dist] = (acc.byDistance[dist] || 0) + 1;
          return acc;
        },
        {
          total: 0,
          queued: 0,
          inprogress: 0,
          ready: 0,
          completed: 0,
          byDistance: {} as Record<string, number>,
        },
      ),
    [orders],
  );

  // Action: Update Order Status
  const handleUpdateStatus = async (orderId: string, nextStatus: EngravingStatus) => {
    const timestamp = new Date().toISOString();

    if (fixtureOrders) {
      setOrders((prev) =>
        prev.map((o) => (o.id === orderId ? { ...o, status: nextStatus, updatedAt: timestamp } : o)),
      );
      return;
    }

    try {
      await updateDoc(doc(db, 'orders', orderId), {
        status: nextStatus,
        updatedAt: timestamp,
      });
    } catch (e) {
      console.warn('Cloud Firestore update deferred or offline:', e);
    }

    try {
      const existingOrder = orders.find((o) => o.id === orderId);
      if (existingOrder) {
        await authenticatedFetch('/api/orders', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...existingOrder, status: nextStatus, updatedAt: timestamp }),
        });
      }
    } catch (laneErr) {
      console.warn('LAN status sync skipped:', laneErr);
    }
  };

  // Action: Trigger Confirmation Deletion
  const handleDeleteOrder = (orderId: string, runner: string) => {
    const found = orders.find((o) => o.id === orderId);
    if (found) {
      setDeleteConfirmOrder(found);
    } else {
      const now = new Date().toISOString();
      setDeleteConfirmOrder({
        id: orderId,
        runnerName: runner,
        bibNumber: orderId,
        distance: '42KM',
        finishingTime: '00:00:00.00',
        status: 'queued',
        createdAt: now,
        updatedAt: now,
      });
    }
  };

  // Action: Perform Single Order Deletion
  const handleExecuteDeleteOrder = async () => {
    if (!deleteConfirmOrder) return;
    const { id: orderId, bibNumber } = deleteConfirmOrder;
    setDeleteConfirmOrder(null);
    if (
      doubleCheckCode.toUpperCase() === orderId.toUpperCase() ||
      normalizeEngravingBib(doubleCheckCode) === normalizeEngravingBib(bibNumber)
    ) {
      setDoubleCheckCode('');
    }

    if (fixtureOrders) {
      setOrders((prev) => prev.filter((o) => o.id !== orderId));
      return;
    }

    try {
      await deleteDoc(doc(db, 'orders', orderId));
    } catch (e) {
      console.warn('Cloud Firestore delete offline or deferred:', e);
    }

    try {
      await authenticatedFetch(`/api/orders/${orderId}`, { method: 'DELETE' });
    } catch (laneErr) {
      console.warn('LAN delete sync skipped:', laneErr);
    }
  };

  const handlePurgeDatabase = () => {
    setShowConfigPopover(false);
    setShowPurgeConfirm(true);
  };

  const handleExecutePurgeDatabase = async () => {
    setShowPurgeConfirm(false);
    setDoubleCheckCode('');
    if (fixtureOrders) {
      setOrders([]);
      return;
    }
    try {
      setLoading(true);
      const snapshot = await getDocs(query(collection(db, 'orders')));
      const batch = writeBatch(db);
      snapshot.forEach((docSnap) => batch.delete(docSnap.ref));
      await batch.commit();
    } catch (e) {
      console.warn('Cloud database purge skipped/offline:', e);
    }

    try {
      await authenticatedFetch('/api/orders/reset', { method: 'POST' });
    } catch (laneErr) {
      console.warn('LAN purge sync skipped:', laneErr);
    } finally {
      setLoading(false);
    }
  };

  const handleDownloadCSV = (
    targetOrders: EngravingOrder[] = lightBurnCsvOrders,
    includeHeader = csvIncludeHeader,
    filename = 'racepulse_lightburn_sync.csv',
  ) => {
    if (targetOrders.length === 0) {
      notify({
        tone: 'info',
        title: 'No matching orders to export',
        message: 'Scan a runner ticket or choose another scope before downloading a LightBurn CSV.',
      });
      return;
    }

    const csvContent = buildEngravingCsv(targetOrders, { includeHeader });
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.setAttribute('href', url);
    link.setAttribute('download', filename);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    notify({
      tone: 'success',
      title: 'CSV exported',
      message: `Saved ${targetOrders.length} order${targetOrders.length === 1 ? '' : 's'} to ${filename}.`,
    });
  };

  const handleGeneratePdfReport = async () => {
    const ordersToExport =
      pdfReportFilter === 'all' ? orders : orders.filter((o) => o.status === pdfReportFilter);

    if (ordersToExport.length === 0) {
      notify({
        tone: 'info',
        title: 'No matching orders',
        message: 'Choose a different status filter or wait for orders before generating a PDF.',
      });
      return;
    }

    const [{ jsPDF }, { default: autoTable }] = await Promise.all([
      import('jspdf'),
      import('jspdf-autotable'),
    ]);
    const pdfDoc = new jsPDF({ orientation: 'landscape' });

    pdfDoc.setFillColor(20, 20, 22);
    pdfDoc.rect(0, 0, 297, 30, 'F');

    pdfDoc.setTextColor(255, 255, 255);
    pdfDoc.setFontSize(18);
    pdfDoc.setFont('helvetica', 'bold');
    pdfDoc.text(pdfRaceName.toUpperCase() || 'RACE MEDAL ENGRAVING REPORT', 14, 15);

    pdfDoc.setFontSize(10);
    pdfDoc.setTextColor(255, 98, 89);
    const dateStr = formatDateTime(new Date());
    pdfDoc.text(
      `Generated: ${dateStr}   |   Total Athletes: ${ordersToExport.length}   |   Status Filter: ${pdfReportFilter.toUpperCase()}`,
      14,
      24,
    );

    const tableRows = ordersToExport.map((o, index) => [
      index + 1,
      getOrderRefCode(o),
      o.runnerName,
      formatEngravingDistance(o.distance),
      formatEngravingTime(o.finishingTime),
      o.rank || '-',
      o.customInscription || '-',
      o.status.toUpperCase(),
    ]);

    autoTable(pdfDoc, {
      startY: 36,
      head: [['#', 'Ref / Bib', 'Athlete Name', 'Distance', 'Time', 'Rank', 'Inscription', 'Status']],
      body: tableRows,
      styles: { fontSize: 9, cellPadding: 3, textColor: [40, 40, 40] },
      headStyles: { fillColor: [30, 30, 35], textColor: [255, 255, 255], fontStyle: 'bold' },
      alternateRowStyles: { fillColor: [248, 248, 250] },
      columnStyles: {
        0: { cellWidth: 12 },
        1: { cellWidth: 22, fontStyle: 'bold' },
        2: { cellWidth: 50 },
        3: { cellWidth: 25 },
        4: { cellWidth: 25 },
        5: { cellWidth: 20 },
        6: { cellWidth: 85 },
        7: { cellWidth: 30 },
      },
      didParseCell: (data) => {
        if (data.section === 'body' && data.column.index === 7) {
          const val = data.cell.raw as string;
          if (val === 'COMPLETED') {
            data.cell.styles.textColor = [16, 185, 129];
            data.cell.styles.fontStyle = 'bold';
          } else if (val === 'INPROGRESS') {
            data.cell.styles.textColor = [224, 54, 44];
            data.cell.styles.fontStyle = 'bold';
          } else if (val === 'QUEUED') {
            data.cell.styles.textColor = [180, 83, 9];
          }
        }
      },
    });

    const sanitizedFileName = (pdfRaceName.trim() || 'Race_Report').replace(/[^a-zA-Z0-9_-]/g, '_');
    pdfDoc.save(`${sanitizedFileName}_Medals_Report.pdf`);
    setShowPdfModal(false);
    notify({
      tone: 'success',
      title: 'PDF report downloaded',
      message: `Exported ${ordersToExport.length} athlete records.`,
    });
  };

  const handleCopyText = (key: string, value: string) => {
    void navigator.clipboard?.writeText(value)?.catch(() => undefined);
    setCopiedStates((prev) => ({ ...prev, [key]: true }));
    window.setTimeout(() => {
      setCopiedStates((prev) => ({ ...prev, [key]: false }));
    }, 1500);
  };

  const handleCopyLightBurnCsv = (content: string, count: number, key = 'lightburn_csv_all') => {
    if (!content) {
      notify({
        tone: 'info',
        title: 'Nothing to copy',
        message: 'Select a scope with at least one engraving order.',
      });
      return;
    }
    handleCopyText(key, content);
    notify({
      tone: 'success',
      title: 'CSV copied for LightBurn',
      message: `Copied ${count} row${count === 1 ? '' : 's'} to your clipboard.`,
    });
  };

  const handleCopyTSVRow = (order: EngravingOrder) => {
    handleCopyText(`${order.id}_tsv_all`, buildEngravingTsvRow(order));
  };

  const handleRegisterScannedOrder = async (qrDataText: string) => {
    setQrScanError('');
    setQrScanSuccessMessage('');
    try {
      const parsed = parseEngravingQrPayload(qrDataText);
      const existing = findDuplicateBibOrder(orders, parsed.bibNumber);
      if (existing) {
        triggerBeepSound();
        setDoubleCheckCode(existing.id);
        setQrScanSuccessMessage(
          `Bib #${getOrderRefCode(existing)} is already in the queue (${STATUS_META[existing.status].label}). Opened in Double-Check Terminal.`,
        );
        return true;
      }

      const timestamp = new Date().toISOString();
      const scannedOrder: EngravingOrder = {
        id: parsed.id,
        runnerName: parsed.runnerName,
        bibNumber: parsed.bibNumber,
        distance: parsed.distance,
        finishingTime: parsed.finishingTime,
        rank: parsed.rank,
        customInscription: parsed.customInscription,
        status: parsed.status,
        createdAt: timestamp,
        updatedAt: timestamp,
      };

      if (fixtureOrders) {
        setOrders((prev) => [scannedOrder, ...prev]);
      } else {
        await setDoc(doc(db, 'orders', scannedOrder.id), scannedOrder);
        void authenticatedFetch('/api/orders', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(scannedOrder),
        }).catch((laneErr) => {
          console.warn('LAN QR order sync skipped:', laneErr);
        });
      }
      triggerBeepSound();
      setDoubleCheckCode(scannedOrder.id);
      setQrScanSuccessMessage(
        `Loaded ticket #${getOrderRefCode(scannedOrder)} for "${scannedOrder.runnerName}" into queue.`,
      );
      return true;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to parse coupon details.';
      setQrScanError(msg);
      return false;
    }
  };

  // Queue a runner who already crossed the finish, using their published result.
  const handleQueueFinisher = async (runner: RunnerProfile, entry: PublicLeaderboardEntry) => {
    const bibNumber = normalizeEngravingBib(runner.bibNumber);
    const runnerName = cleanEngravingText(runner.fullName || entry.fullName).slice(0, 100);
    if (!isValidEngravingRefCode(bibNumber) || !runnerName) {
      notify({ tone: 'error', title: 'Cannot queue this runner', message: 'The bib or runner name is missing.' });
      return;
    }
    const existing = findDuplicateBibOrder(orders, bibNumber);
    if (existing) {
      setDoubleCheckCode(existing.id);
      notify({
        tone: 'info',
        title: `Bib #${bibNumber} is already queued`,
        message: `Status: ${STATUS_META[existing.status].label}. Opened it in the Double-Check Terminal.`,
      });
      return;
    }
    const timestamp = new Date().toISOString();
    const rank = buildFinisherRankText(entry);
    const finisherOrder: EngravingOrder = {
      id: bibNumber,
      runnerName,
      bibNumber,
      distance: formatEngravingDistance(runner.distance || entry.distance).slice(0, 50),
      finishingTime: formatEngravingTime(entry.finishTime, DEFAULT_ENGRAVING_TIME),
      ...(rank ? { rank } : {}),
      status: 'queued',
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    setQueueingBib(bibNumber);
    try {
      if (fixtureOrders) {
        setOrders((prev) => [finisherOrder, ...prev]);
      } else {
        await setDoc(doc(db, 'orders', finisherOrder.id), finisherOrder);
        void authenticatedFetch('/api/orders', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(finisherOrder),
        }).catch((laneErr) => console.warn('LAN finisher order sync skipped:', laneErr));
      }
      setDoubleCheckCode(finisherOrder.id);
      notify({
        tone: 'success',
        title: `Queued ${runnerName}`,
        message: `Bib #${bibNumber} · ${finisherOrder.distance} · ${finisherOrder.finishingTime}`,
      });
    } catch (err) {
      notify({
        tone: 'error',
        title: 'Could not queue finisher',
        message: err instanceof Error ? err.message : 'Check the connection and try again.',
      });
    } finally {
      setQueueingBib(null);
    }
  };

  const handleExportOfflineBackup = () => {
    setBackupSuccessMessage('');
    setBackupErrorMessage('');
    try {
      const dataStr = JSON.stringify(orders, null, 2);
      const blob = new Blob([dataStr], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      const dateStr = new Date().toISOString().slice(0, 10);
      link.download = `racepulse_offline_backup_${dateStr}.json`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
      setBackupSuccessMessage('Backup exported to downloads.');
    } catch (err: unknown) {
      setBackupErrorMessage(err instanceof Error ? err.message : 'Error occurred during export.');
    }
  };

  const handleImportOfflineBackup = async (file: File) => {
    setBackupSuccessMessage('');
    setBackupErrorMessage('');
    try {
      assertSafeImportFile(file, MAX_BACKUP_JSON_BYTES, /\.json$/i, 'Invalid file type. Select a .json backup file.');
      const text = await file.text();
      const parsed = stripUnsafeKeys(JSON.parse(text));
      if (!Array.isArray(parsed)) {
        throw new Error('Invalid file content. Expected an array of engraving orders.');
      }
      if (parsed.length > 5000) {
        throw new Error('Backup contains too many rows (maximum 5,000 orders per import).');
      }

      const VALID_IMPORT_STATUSES = new Set(['queued', 'inprogress', 'ready', 'completed']);
      let count = 0;
      let skipped = 0;
      const seenBibs = new Set<string>(orders.map((o) => normalizeEngravingBib(o.bibNumber)));
      const importedFixtureOrders: EngravingOrder[] = [];

      for (const rawItem of parsed) {
        if (!rawItem || typeof rawItem !== 'object') continue;
        const item = rawItem as Record<string, unknown>;
        const runnerName = typeof item.runnerName === 'string' ? item.runnerName.trim() : '';
        const rawBib = typeof item.bibNumber === 'string' ? item.bibNumber : '';
        const bibNumber = normalizeEngravingBib(rawBib);
        if (!isValidEngravingRefCode(bibNumber) || !runnerName) continue;
        if (seenBibs.has(bibNumber)) {
          skipped++;
          continue;
        }
        seenBibs.add(bibNumber);

        const status = (
          typeof item.status === 'string' && VALID_IMPORT_STATUSES.has(item.status)
            ? item.status
            : 'queued'
        ) as EngravingStatus;
        const importedOrder: EngravingOrder = {
          id: bibNumber,
          runnerName: runnerName.slice(0, 100),
          bibNumber,
          distance: formatEngravingDistance(typeof item.distance === 'string' ? item.distance.slice(0, 50) : undefined),
          finishingTime: formatEngravingTime(
            typeof item.finishingTime === 'string' ? item.finishingTime.slice(0, 32) : undefined,
            '00:00:00.00',
          ),
          ...(typeof item.rank === 'string' && item.rank.trim() ? { rank: item.rank.trim().slice(0, 50) } : {}),
          ...(typeof item.customInscription === 'string' && item.customInscription.trim()
            ? { customInscription: item.customInscription.trim().slice(0, 150) }
            : {}),
          ...(typeof item.ownerUid === 'string' && item.ownerUid.trim()
            ? { ownerUid: item.ownerUid.trim().slice(0, 128) }
            : {}),
          status,
          createdAt: typeof item.createdAt === 'string' ? item.createdAt.slice(0, 64) : new Date().toISOString(),
          updatedAt: typeof item.updatedAt === 'string' ? item.updatedAt.slice(0, 64) : new Date().toISOString(),
        };

        if (fixtureOrders) {
          importedFixtureOrders.push(importedOrder);
        } else {
          await setDoc(doc(db, 'orders', bibNumber), importedOrder);
        }
        count++;
      }

      if (fixtureOrders && importedFixtureOrders.length > 0) {
        setOrders((prev) => [...importedFixtureOrders, ...prev]);
      }

      triggerBeepSound();
      setBackupSuccessMessage(
        `Imported and synchronized ${count} orders from JSON.${skipped > 0 ? ` (${skipped} duplicate bib(s) skipped.)` : ''}`,
      );
    } catch (err: unknown) {
      setBackupErrorMessage(err instanceof Error ? err.message : 'Failed to load backup file.');
    }
  };

  const filteredOrders = useMemo(
    () =>
      orders.filter((o) => {
        const needle = searchTerm.toLowerCase();
        const refCode = getOrderRefCode(o).toLowerCase();
        const distKm = formatEngravingDistance(o.distance).toLowerCase();
        const matchSearch =
          o.id.toLowerCase().includes(needle) ||
          o.runnerName.toLowerCase().includes(needle) ||
          o.bibNumber.toLowerCase().includes(needle) ||
          refCode.includes(needle) ||
          distKm.includes(needle);
        const matchStatus = statusFilter === 'all' ? true : o.status === statusFilter;
        return matchSearch && matchStatus;
      }),
    [orders, searchTerm, statusFilter],
  );

  const activeQueueCount = useMemo(
    () => orders.filter((order) => order.status === 'queued' || order.status === 'inprogress').length,
    [orders],
  );
  const lightBurnCsvOrders = useMemo(
    () => selectOrdersForLightBurnCsv(orders, csvScope, filteredOrders),
    [orders, csvScope, filteredOrders],
  );
  const lightBurnCsvContent = useMemo(
    () => (lightBurnCsvOrders.length > 0 ? buildEngravingCsv(lightBurnCsvOrders, { includeHeader: csvIncludeHeader }) : ''),
    [lightBurnCsvOrders, csvIncludeHeader],
  );
  const openLightBurnModal = () => {
    setCsvScope(activeQueueCount > 0 ? 'active' : 'all');
    setShowLightBurnModal(true);
  };

  const selectedRace = races.find((race) => race.id === selectedRaceId);
  const queuedBibs = useMemo(() => new Set(orders.map((o) => normalizeEngravingBib(o.bibNumber))), [orders]);
  const rosterByBib = useMemo(
    () => new Map(eventRunners.map((runner) => [normalizeEngravingBib(runner.bibNumber), runner])),
    [eventRunners],
  );
  const finisherCount = useMemo(
    () => eventRunners.filter((runner) => liveResultsByBib.has(normalizeEngravingBib(runner.bibNumber))).length,
    [eventRunners, liveResultsByBib],
  );
  const finishersNotQueued = useMemo(
    () =>
      eventRunners.filter((runner) => {
        const bib = normalizeEngravingBib(runner.bibNumber);
        return liveResultsByBib.has(bib) && !queuedBibs.has(bib);
      }).length,
    [eventRunners, liveResultsByBib, queuedBibs],
  );
  const filteredEventRunners = useMemo(
    () =>
      eventRunners.filter((runner) => {
        if (finishersOnly && !liveResultsByBib.has(normalizeEngravingBib(runner.bibNumber))) return false;
        const needle = runnerSearch.trim().toLowerCase();
        if (!needle) return true;
        return (
          runner.fullName.toLowerCase().includes(needle) ||
          runner.bibNumber.toLowerCase().includes(needle) ||
          runner.distance.toLowerCase().includes(needle)
        );
      }),
    [eventRunners, runnerSearch, finishersOnly, liveResultsByBib],
  );

  const sortedRaces = useMemo(
    () => [...races].sort((a, b) => b.date.localeCompare(a.date)),
    [races],
  );

  const foundDoubleCheckOrder = doubleCheckCode.trim()
    ? findOrderByRefCode(orders, doubleCheckCode)
    : null;

  const activeOrderIndex = foundDoubleCheckOrder
    ? filteredOrders.findIndex((o) => o.id === foundDoubleCheckOrder.id)
    : -1;

  const stepActiveOrder = (delta: -1 | 1) => {
    if (filteredOrders.length === 0) return;
    if (activeOrderIndex === -1) {
      setDoubleCheckCode(filteredOrders[0].id);
      return;
    }
    const nextIdx = (activeOrderIndex + delta + filteredOrders.length) % filteredOrders.length;
    setDoubleCheckCode(filteredOrders[nextIdx].id);
  };

  const openQrModal = () => {
    setQrScanError('');
    setQrScanSuccessMessage('');
    setShowQrScanModal(true);
  };

  const openPdfModal = () => {
    if (selectedRace?.name) {
      setPdfRaceName(selectedRace.name);
    }
    setShowPdfModal(true);
  };

  const openBackupModal = () => {
    setBackupSuccessMessage('');
    setBackupErrorMessage('');
    setShowBackupModal(true);
  };

  const toggleBuzzer = () => {
    setSoundEnabled((prev) => !prev);
    triggerBeepSound();
  };

  const openLayoutStudio = () => {
    if (!foundDoubleCheckOrder) {
      const first = filteredOrders[0] || orders[0];
      if (first) setDoubleCheckCode(first.id);
    }
    setShowLayoutStudio(true);
  };
  const studioOrders = filteredOrders.length > 0 ? filteredOrders : orders;
  const handleStudioActiveOrderChange = useCallback((orderId: string) => setDoubleCheckCode(orderId), []);

  // Single-key desktop command shortcuts (active only when not typing in a field or modal)
  useEffect(() => {
    const anyModalOpen =
      showQrScanModal ||
      showPdfModal ||
      showBackupModal ||
      showLightBurnModal ||
      showLayoutStudio ||
      Boolean(deleteConfirmOrder) ||
      showPurgeConfirm;

    const onKeyDown = (event: KeyboardEvent) => {
      if (anyModalOpen || event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }

      const key = event.key.toLowerCase();
      if (key === 'q') {
        event.preventDefault();
        openQrModal();
      } else if (key === 'e' && can('engraving.export')) {
        event.preventDefault();
        openLightBurnModal();
      } else if (key === 'l') {
        event.preventDefault();
        openLayoutStudio();
      } else if (key === 'p' && can('engraving.export')) {
        event.preventDefault();
        openPdfModal();
      } else if (key === 'b') {
        event.preventDefault();
        toggleBuzzer();
      } else if (key === 'o' && can('engraving.backup')) {
        event.preventDefault();
        openBackupModal();
      } else if (key === '/') {
        event.preventDefault();
        queueSearchRef.current?.focus();
      } else if (key === 'd') {
        event.preventDefault();
        doubleCheckInputRef.current?.focus();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  // Desktop Header Left Context Switcher (Portaled next to RACEPULSEPH logo in App.tsx)
  const headerLeftMarkup = (
    <div className="flex items-center gap-3 min-w-0 flex-1">
      <span className="h-5 w-px bg-white/15 shrink-0" aria-hidden="true" />
      <div className="flex items-center gap-2 min-w-0">
        <Calendar className="w-3.5 h-3.5 text-red-400 shrink-0" aria-hidden="true" />
        <label htmlFor="header_event_select" className="sr-only">
          Active race event for engraving
        </label>
        <Select
          id="header_event_select"
          value={selectedRaceId}
          onChange={(nextRaceId) => {
            setSelectedRaceId(nextRaceId);
            setRunnerSearch('');
          }}
          searchable={sortedRaces.length >= 6}
          searchPlaceholder="Filter race events..."
          surface="header"
          size="sm"
          className="w-auto min-w-[160px] max-w-[210px] xl:max-w-[300px]"
          options={[
            { value: '', label: 'All Events (Global Queue)' },
            ...sortedRaces.map((race) => ({
              value: race.id,
              label: `${race.name} (${race.date})`,
            })),
          ]}
        />
        {selectedRaceId && (
          <button
            type="button"
            onClick={() => setMasterView((prev) => (prev === 'roster' ? 'queue' : 'roster'))}
            aria-pressed={masterView === 'roster'}
            title={masterView === 'roster' ? 'Return to engraving queue' : 'View selected race roster'}
            className={`hidden xl:inline-flex items-center gap-2 h-9 px-3 rounded-lg border text-xs font-semibold transition-colors whitespace-nowrap ${
              masterView === 'roster'
                ? 'bg-red-700 text-white border-red-500/40'
                : 'bg-white/10 text-zinc-200 border-white/15 hover:bg-white/15 hover:text-white'
            }`}
          >
            <Users className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Roster: {eventRunners.length}</span>
          </button>
        )}
      </div>

      {/* Static telemetry link status (no pulsing loops) */}
      <div
        className="hidden xl:flex items-center gap-2 px-3 h-8 rounded-lg border border-white/10 bg-white/5 text-xs font-mono text-zinc-200 shrink-0"
        title={
          isOnline
            ? lanConnected
              ? 'Cloud Firestore and local LAN co-processing active'
              : 'Cloud Firestore active'
            : 'Offline local sync mode'
        }
      >
        {isOnline ? (
          <Wifi className="w-3.5 h-3.5 text-emerald-400" aria-hidden="true" />
        ) : (
          <WifiOff className="w-3.5 h-3.5 text-red-400" aria-hidden="true" />
        )}
        <span>{isOnline ? 'ONLINE' : 'OFFLINE'}</span>
        {lanConnected && (
          <span className="border-l border-white/15 pl-2 text-emerald-300">LAN</span>
        )}
      </div>
    </div>
  );

  // Desktop Header Right Action Cluster (Portaled beside Theme Toggle in App.tsx)
  const headerRightMarkup = (
    <div className="flex items-center gap-2" role="toolbar" aria-label="Engraving command actions">
      <button
        type="button"
        onClick={openQrModal}
        title="Scan runner QR ticket (Shortcut: Q)"
        className="min-h-11 px-3 rounded-lg bg-red-700 hover:bg-red-600 text-white border border-red-500/30 text-xs font-semibold flex items-center gap-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400 whitespace-nowrap"
      >
        <QrCode className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        <span>Scan QR</span>
        <kbd className="hidden xl:inline-flex items-center justify-center px-2 h-5 text-xs font-mono bg-black/30 rounded border border-white/20 text-white/90">
          Q
        </kbd>
      </button>

      <button
        type="button"
        onClick={openLayoutStudio}
        title="Open the engraving layout editor (Shortcut: L)"
        className="min-h-11 px-3 rounded-lg border border-white/15 bg-white/10 hover:bg-white/15 text-white text-xs font-semibold flex items-center gap-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400 whitespace-nowrap"
      >
        <PenTool className="w-3.5 h-3.5 text-red-300 shrink-0" aria-hidden="true" />
        <span>Layout</span>
        <kbd className="hidden xl:inline-flex items-center justify-center px-2 h-5 text-xs font-mono bg-black/30 rounded border border-white/15 text-zinc-200">
          L
        </kbd>
      </button>

      <button
        type="button"
        hidden={!can('engraving.export')}
        onClick={openLightBurnModal}
        title="Copy or export LightBurn CSV (Shortcut: E)"
        className="min-h-11 px-3 rounded-lg border border-white/15 bg-white/10 hover:bg-white/15 text-white text-xs font-semibold flex items-center gap-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400 whitespace-nowrap"
      >
        <FileDown className="w-3.5 h-3.5 text-zinc-200 shrink-0" aria-hidden="true" />
        <span>CSV</span>
        <kbd className="hidden xl:inline-flex items-center justify-center px-2 h-5 text-xs font-mono bg-black/30 rounded border border-white/15 text-zinc-200">
          E
        </kbd>
      </button>

      <button
        type="button"
        hidden={!can('engraving.export')}
        onClick={openPdfModal}
        title="Generate PDF report (Shortcut: P)"
        className="min-h-11 px-3 rounded-lg border border-white/15 bg-white/10 hover:bg-white/15 text-white text-xs font-semibold flex items-center gap-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400 whitespace-nowrap"
      >
        <FileText className="w-3.5 h-3.5 text-red-400 shrink-0" aria-hidden="true" />
        <span>PDF</span>
        <kbd className="hidden xl:inline-flex items-center justify-center px-2 h-5 text-xs font-mono bg-black/30 rounded border border-white/15 text-zinc-200">
          P
        </kbd>
      </button>

      <button
        type="button"
        onClick={toggleBuzzer}
        aria-pressed={soundEnabled}
        title="Toggle new-order buzzer sound (Shortcut: B)"
        className={`min-h-11 px-3 rounded-lg border text-xs font-semibold flex items-center gap-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400 whitespace-nowrap ${
          soundEnabled
            ? 'bg-emerald-700/80 border-emerald-500/40 text-white'
            : 'bg-white/10 border-white/15 text-zinc-200 hover:bg-white/15 hover:text-white'
        }`}
      >
        {soundEnabled ? (
          <Volume2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        ) : (
          <VolumeX className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        )}
        <span className="hidden xl:inline">{soundEnabled ? 'Buzzer On' : 'Buzzer'}</span>
        <kbd className="hidden xl:inline-flex items-center justify-center px-2 h-5 text-xs font-mono bg-black/30 rounded border border-white/15 text-zinc-200">
          B
        </kbd>
      </button>

      <button
        type="button"
        hidden={!can('engraving.backup')}
        onClick={openBackupModal}
        title="Offline JSON backup & dual-laptop sync (Shortcut: O)"
        className="min-h-11 px-3 rounded-lg border border-white/15 bg-white/10 hover:bg-white/15 text-white text-xs font-semibold flex items-center gap-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400 whitespace-nowrap"
      >
        <DownloadCloud className="w-3.5 h-3.5 text-emerald-400 shrink-0" aria-hidden="true" />
        <span className="hidden xl:inline">Offline</span>
        <kbd className="hidden xl:inline-flex items-center justify-center px-2 h-5 text-xs font-mono bg-black/30 rounded border border-white/15 text-zinc-200">
          O
        </kbd>
      </button>

      {/* Setup Pricing & Station Settings Config Modal Trigger */}
      <button
        type="button"
        onClick={() => setShowConfigPopover((prev) => !prev)}
        aria-expanded={showConfigPopover}
        aria-haspopup="dialog"
        title="Station configuration and medal pricing"
        className={`min-h-11 px-3 rounded-lg border text-xs font-semibold font-mono flex items-center gap-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400 whitespace-nowrap ${
          showConfigPopover
            ? 'bg-white/20 border-white/30 text-white'
            : 'bg-white/10 border-white/15 text-zinc-100 hover:bg-white/15'
        }`}
      >
        <Coins className="w-3.5 h-3.5 text-red-400 shrink-0" aria-hidden="true" />
        <span>₱{pricePerMedal}</span>
        <SlidersHorizontal className="w-3 h-3 text-zinc-300 shrink-0" aria-hidden="true" />
      </button>

      {showConfigPopover && (
        <DialogSurface
          titleId="engraving-station-config-title"
          onRequestClose={() => setShowConfigPopover(false)}
          dismissOnBackdropClick
          initialFocusRef={pricingInputRef}
          className="w-full max-w-sm rounded-2xl p-5"
        >
          <div className="space-y-4">
            <div className="flex items-center justify-between border-b border-[var(--border-subtle)] pb-2">
              <h2
                id="engraving-station-config-title"
                className="text-base font-semibold text-[var(--text-primary)]"
              >
                Station configuration
              </h2>
              <button
                type="button"
                onClick={() => setShowConfigPopover(false)}
                aria-label="Close station config"
                className="w-11 h-11 rounded-lg flex items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>

            <div>
              <label
                htmlFor="pricing_per_medal_input"
                className="block text-xs font-semibold text-[var(--text-primary)] mb-2"
              >
                Setup Pricing (PHP per medal)
              </label>
              <div className="flex items-center gap-2 rounded-lg border border-[var(--border-control)] bg-[var(--surface-inset)] px-3 min-h-11 focus-within:ring-2 focus-within:ring-red-600 dark:focus-within:ring-red-400">
                <span className="text-sm font-mono font-semibold text-red-700 dark:text-red-400">₱</span>
                <input
                  ref={pricingInputRef}
                  id="pricing_per_medal_input"
                  type="number"
                  min="0"
                  value={pricePerMedal === 0 ? '' : pricePerMedal}
                  onChange={(e) => {
                    const val = parseFloat(e.target.value);
                    handlePriceChange(Number.isNaN(val) ? 0 : val);
                  }}
                  placeholder="150"
                  className="w-full bg-transparent text-sm font-mono font-semibold text-[var(--text-primary)] focus:outline-none"
                />
              </div>
              <p className="text-xs text-[var(--text-secondary)] mt-1">
                Used to compute completed and potential earnings in the telemetry strip.
              </p>
            </div>

            {Object.keys(stats.byDistance).length > 0 && (
              <div className="border-t border-[var(--border-subtle)] pt-3 space-y-2">
                <span className="block text-xs font-semibold text-[var(--text-secondary)]">
                  Distance Breakdown
                </span>
                <div className="flex flex-wrap gap-2">
                  {Object.entries(stats.byDistance).map(([distName, distCount]) => (
                    <span
                      key={distName}
                      className="inline-flex items-center gap-1 rounded-md border border-[var(--border-default)] bg-[var(--surface-inset)] px-2 py-1 text-xs font-mono text-[var(--text-primary)]"
                    >
                      <span>{distName}</span>
                      <span className="font-semibold text-red-700 dark:text-red-400">{distCount}</span>
                    </span>
                  ))}
                </div>
              </div>
            )}

            <div className="border-t border-[var(--border-subtle)] pt-3 flex flex-col gap-2">
              <button
                type="button"
                hidden={!can('engraving.export')}
                onClick={() => {
                  setShowConfigPopover(false);
                  openLightBurnModal();
                }}
                className="w-full min-h-11 px-3 rounded-lg border border-[var(--border-control)] bg-[var(--surface-inset)] hover:bg-[var(--surface-hover)] text-xs font-semibold text-[var(--text-primary)] flex items-center justify-between"
              >
                <span className="flex items-center gap-2">
                  <HelpCircle className="w-4 h-4 text-red-700 dark:text-red-400" aria-hidden="true" />
                  LightBurn CSV Guide
                </span>
                <ChevronRight className="w-3.5 h-3.5 text-[var(--text-secondary)]" aria-hidden="true" />
              </button>

              <button
                type="button"
                hidden={!authority}
                onClick={handlePurgeDatabase}
                className="w-full min-h-11 px-3 rounded-lg border border-red-600/30 bg-red-600/10 hover:bg-red-700 hover:text-white text-xs font-semibold text-red-700 dark:text-red-400 flex items-center gap-2 transition-colors"
              >
                <Trash2 className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>Purge Queue Database...</span>
              </button>
            </div>
          </div>
        </DialogSurface>
      )}

      <button
        type="button"
        hidden={!can('engraving.export')}
        onClick={openLightBurnModal}
        aria-label="Open LightBurn Variable-Text guide"
        title="LightBurn Variable-Text integration guide"
        className="h-9 w-9 rounded-lg border border-white/15 bg-white/10 hover:bg-white/15 text-zinc-200 hover:text-white flex items-center justify-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400 shrink-0"
      >
        <HelpCircle className="w-4 h-4" aria-hidden="true" />
      </button>
    </div>
  );

  // Action transition helper for active order
  const renderPrimaryStatusButton = (order: EngravingOrder, compact = false) => {
    if (!can('engraving.status')) return null;
    const baseClass = compact
      ? 'min-h-11 lg:min-h-8 px-2.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1 transition-colors whitespace-nowrap'
      : 'flex-1 min-h-11 px-4 rounded-xl text-xs font-semibold uppercase tracking-wider inline-flex items-center justify-center gap-2 transition-colors whitespace-nowrap';

    if (order.status === 'queued') {
      return (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            void handleUpdateStatus(order.id, 'inprogress');
          }}
          className={`${baseClass} bg-red-700 hover:bg-red-600 text-white`}
        >
          <Play className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span>Start Laser</span>
        </button>
      );
    }
    if (order.status === 'inprogress') {
      return (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            void handleUpdateStatus(order.id, 'ready');
          }}
          className={`${baseClass} bg-blue-700 hover:bg-blue-600 text-white`}
        >
          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span>Mark Ready</span>
        </button>
      );
    }
    if (order.status === 'ready') {
      return (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            void handleUpdateStatus(order.id, 'completed');
          }}
          className={`${baseClass} bg-emerald-700 hover:bg-emerald-600 text-white`}
        >
          <CheckSquare className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span>Picked Up</span>
        </button>
      );
    }
    return (
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          void handleUpdateStatus(order.id, 'queued');
        }}
        className={`${baseClass} border border-[var(--border-default)] bg-[var(--surface-inset)] hover:bg-[var(--surface-hover)] text-[var(--text-primary)]`}
      >
        <RefreshCw className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        <span>Requeue</span>
      </button>
    );
  };

  // Telemetry Strip (6 read-only status & revenue KPIs in 48px horizontal ribbon)
  const telemetryItems: {
    key: 'all' | EngravingStatus;
    label: string;
    value: number;
    accentClass: string;
  }[] = [
    { key: 'all', label: 'Recorded', value: stats.total, accentClass: 'text-[var(--text-primary)]' },
    {
      key: 'queued',
      label: 'Awaiting Cut',
      value: stats.queued,
      accentClass: 'text-yellow-700 dark:text-yellow-400',
    },
    {
      key: 'inprogress',
      label: 'Laser Active',
      value: stats.inprogress,
      accentClass: 'text-red-700 dark:text-red-400',
    },
    {
      key: 'ready',
      label: 'Ready for P/U',
      value: stats.ready,
      accentClass: 'text-blue-700 dark:text-blue-400',
    },
    {
      key: 'completed',
      label: 'Handed Over',
      value: stats.completed,
      accentClass: 'text-emerald-700 dark:text-emerald-400',
    },
  ];

  const distanceEntries = Object.entries(stats.byDistance);

  return (
    <div
      id="operator_flow_main"
      className="w-full flex flex-col lg:flex-1 lg:min-h-0 lg:overflow-hidden"
    >
      {/* Semantic H1 for screen readers without consuming vertical space above the fold */}
      <h1 className="sr-only">Medal Engraving Command Center</h1>

      {/* Portaled Desktop Global Header Controls */}
      {isDesktop && headerCtx?.leftSlotEl && createPortal(headerLeftMarkup, headerCtx.leftSlotEl)}
      {isDesktop && headerCtx?.rightSlotEl && createPortal(headerRightMarkup, headerCtx.rightSlotEl)}

      {/* Mobile / Tablet Responsive Action & Event Bar (< 1024px) */}
      {!isDesktop && (
        <div className="space-y-2 mb-2">
          <div className="glass-panel p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-lg font-display font-semibold text-[var(--text-primary)]">
                  Medal Engraving Command
                </h2>
                <p className="text-xs text-[var(--text-secondary)]">
                  {isOnline ? 'Online sync active' : 'Offline sync mode'}
                  {lanConnected ? ' · LAN connected' : ''}
                </p>
              </div>
              <button
                type="button"
                onClick={openQrModal}
                className="min-h-11 px-4 rounded-xl bg-red-700 hover:bg-red-600 text-white text-xs font-semibold uppercase tracking-wider flex items-center gap-2"
              >
                <QrCode className="w-4 h-4" aria-hidden="true" /> Scan QR
              </button>
            </div>

            <div>
              <label
                htmlFor="mobile_event_select"
                className="block text-xs font-semibold text-[var(--text-secondary)] mb-1"
              >
                Race event
              </label>
              <Select
                id="mobile_event_select"
                value={selectedRaceId}
                onChange={(nextRaceId) => {
                  setSelectedRaceId(nextRaceId);
                  setRunnerSearch('');
                }}
                searchable={sortedRaces.length >= 6}
                searchPlaceholder="Filter race events..."
                surface="inset"
                size="md"
                options={[
                  { value: '', label: 'All Events (Global Queue)' },
                  ...sortedRaces.map((race) => ({
                    value: race.id,
                    label: `${race.name} (${race.date})`,
                  })),
                ]}
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={openLayoutStudio}
                className="min-h-11 px-3 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] text-xs font-semibold text-[var(--text-primary)] flex items-center gap-2"
              >
                <PenTool className="w-3.5 h-3.5 text-red-700 dark:text-red-400" aria-hidden="true" /> Layout
              </button>
              <button
                type="button"
                hidden={!can('engraving.export')}
                onClick={openLightBurnModal}
                className="min-h-11 px-3 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] text-xs font-semibold text-[var(--text-primary)] flex items-center gap-2"
              >
                <FileDown className="w-3.5 h-3.5" aria-hidden="true" /> LightBurn CSV
              </button>
              <button
                type="button"
                hidden={!can('engraving.export')}
                onClick={openPdfModal}
                className="min-h-11 px-3 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] text-xs font-semibold text-[var(--text-primary)] flex items-center gap-2"
              >
                <FileText className="w-3.5 h-3.5 text-red-700 dark:text-red-400" aria-hidden="true" /> PDF
              </button>
              <button
                type="button"
                onClick={toggleBuzzer}
                aria-pressed={soundEnabled}
                className="min-h-11 px-3 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] text-xs font-semibold text-[var(--text-primary)] flex items-center gap-2"
              >
                {soundEnabled ? <Volume2 className="w-3.5 h-3.5" aria-hidden="true" /> : <VolumeX className="w-3.5 h-3.5" aria-hidden="true" />}
                {soundEnabled ? 'Buzzer On' : 'Buzzer Off'}
              </button>
              <button
                type="button"
                hidden={!can('engraving.backup')}
                onClick={openBackupModal}
                className="min-h-11 px-3 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] text-xs font-semibold text-[var(--text-primary)] flex items-center gap-2"
              >
                <DownloadCloud className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400" aria-hidden="true" /> Offline
              </button>
              <div className="flex items-center gap-2 ml-auto">
                <label htmlFor="mobile_price_input" className="text-xs font-semibold text-[var(--text-secondary)]">
                  ₱
                </label>
                <input
                  id="mobile_price_input"
                  type="number"
                  min="0"
                  aria-label="Price per medal in PHP"
                  value={pricePerMedal === 0 ? '' : pricePerMedal}
                  onChange={(e) => {
                    const val = parseFloat(e.target.value);
                    handlePriceChange(Number.isNaN(val) ? 0 : val);
                  }}
                  className="w-20 min-h-11 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] px-3 text-sm font-mono font-semibold text-[var(--text-primary)]"
                />
              </div>
            </div>
          </div>
        </div>
      )}

      {/* New Arrival Inline Toast Banner (non-bouncing) */}
      {newOrderAlert && (
        <div
          role="status"
          className="shrink-0 bg-red-700 text-white px-4 py-2 border-b border-red-800 flex items-center justify-between text-xs font-semibold"
        >
          <div className="flex items-center gap-2 min-w-0">
            <Bell className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span className="truncate">{newOrderAlert}</span>
          </div>
          <button
            type="button"
            onClick={() => setNewOrderAlert(null)}
            aria-label="Dismiss new order alert"
            className="min-h-11 min-w-11 lg:min-h-8 lg:min-w-8 flex items-center justify-center rounded hover:bg-black/20"
          >
            <X className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        </div>
      )}

      {/* Compact 48px Telemetry Strip directly beneath Top Header (ISO 11064-5: read-only telemetry) */}
      <section
        id="operator_stats_grid"
        aria-label="Engraving queue telemetry"
        className="shrink-0 border border-[var(--border-default)] lg:border-x-0 lg:border-t-0 rounded-2xl lg:rounded-none bg-[var(--surface-card)] mb-2 lg:mb-0 lg:h-12 px-3 sm:px-4 py-2 lg:py-0 flex flex-wrap lg:flex-nowrap items-center justify-between gap-2 lg:gap-4 lg:overflow-x-auto"
      >
        <div className="flex flex-wrap lg:flex-nowrap items-center gap-2 min-w-0">
          {telemetryItems.map((item) => {
            const active = masterView === 'queue' && statusFilter === item.key;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => {
                  setMasterView('queue');
                  setStatusFilter(item.key);
                }}
                aria-pressed={active}
                className={`min-h-11 lg:min-h-8 lg:h-8 px-3 rounded-lg border text-xs font-semibold inline-flex items-center gap-2 transition-colors whitespace-nowrap ${
                  active
                    ? 'border-red-600 bg-red-50 dark:bg-red-950/40 text-[var(--text-primary)]'
                    : 'border-transparent hover:border-[var(--border-subtle)] hover:bg-[var(--surface-hover)] text-[var(--text-secondary)]'
                }`}
              >
                <span className="font-normal">{item.label}</span>
                <span className={`font-mono font-semibold tabular-nums ${item.accentClass}`}>
                  <AnimatedMetricValue
                    value={item.value}
                    loading={loading}
                    skeletonWidthClass="w-6"
                    skeletonHeightClass="h-4"
                  />
                </span>
              </button>
            );
          })}

          <span className="hidden lg:block h-4 w-px bg-[var(--border-subtle)] mx-1 shrink-0" aria-hidden="true" />

          {/* Read-only Revenue Summary */}
          <div className="h-8 px-3 rounded-lg bg-[var(--surface-inset)] border border-[var(--border-subtle)] inline-flex items-center gap-2 text-xs whitespace-nowrap">
            <span className="text-[var(--text-secondary)]">Earned</span>
            <span className="font-mono font-semibold text-emerald-700 dark:text-emerald-400">
              <AnimatedMetricValue
                value={stats.completed * pricePerMedal}
                loading={loading}
                format={(v) => `₱${v.toLocaleString()}`}
                skeletonWidthClass="w-14"
                skeletonHeightClass="h-4"
              />
            </span>
            <span className="text-[var(--text-secondary)] hidden sm:inline font-mono">
              / <AnimatedMetricValue
                value={stats.total * pricePerMedal}
                loading={loading}
                format={(v) => `₱${v.toLocaleString()} pot.`}
                skeletonWidthClass="w-16"
                skeletonHeightClass="h-4"
              />
            </span>
          </div>
        </div>

        {/* Inline Distance Tallies (desktop xl+) */}
        {distanceEntries.length > 0 && (
          <div
            aria-label="Orders by race distance"
            className="hidden xl:flex items-center gap-2 shrink-0 text-xs font-mono text-[var(--text-secondary)]"
          >
            <BarChart2 className="w-3.5 h-3.5 text-red-700 dark:text-red-400 shrink-0" aria-hidden="true" />
            {distanceEntries.slice(0, 4).map(([distName, distCount]) => (
              <span
                key={distName}
                className="px-2 py-1 rounded border border-[var(--border-subtle)] bg-[var(--surface-inset)] text-[var(--text-primary)]"
              >
                {distName} {distCount}
              </span>
            ))}
            {distanceEntries.length > 4 && (
              <button
                type="button"
                onClick={() => setShowConfigPopover(true)}
                className="min-h-8 px-2 py-1 rounded hover:bg-[var(--surface-hover)] text-xs font-semibold text-red-700 dark:text-red-400"
              >
                +{distanceEntries.length - 4}
              </button>
            )}
          </div>
        )}
      </section>

      {/* Master-Detail Split-Screen Workspace (68% Queue Table Left / 32% Double-Check Detail Dock Right) */}
      <div className="flex-1 min-h-0 flex flex-col lg:grid lg:grid-cols-[minmax(0,68fr)_minmax(0,32fr)] gap-4 lg:gap-0">
        {/* LEFT MASTER PANE (65% Width): Search, Status Filters & Full-Height Scrollable Queue Table */}
        <section
          aria-label="Order queue and event roster"
          className="flex flex-col min-h-0 lg:h-full bg-[var(--surface-page)] rounded-2xl lg:rounded-none border border-[var(--border-default)] lg:border-y-0 lg:border-l-0 lg:border-r overflow-hidden"
        >
          {/* Compact Queue Toolbar */}
          <div className="shrink-0 px-3 sm:px-4 py-3 border-b border-[var(--border-default)] bg-[var(--surface-card)] flex flex-col gap-3">
            <div className="flex w-full flex-col sm:flex-row sm:items-center gap-2 min-w-0">
              {/* View Switcher: Order Queue vs Event Roster */}
              <div
                role="tablist"
                aria-label="Master list view"
                className="inline-flex self-start rounded-lg border border-[var(--border-default)] bg-[var(--surface-inset)] p-1 shrink-0"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={masterView === 'queue'}
                  onClick={() => setMasterView('queue')}
                  className={`min-h-11 lg:min-h-8 lg:h-8 px-3 rounded-md text-xs font-semibold inline-flex items-center gap-2 transition-colors ${
                    masterView === 'queue'
                      ? 'bg-red-700 text-white'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <ListOrdered className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Queue ({orders.length})</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={masterView === 'roster'}
                  onClick={() => setMasterView('roster')}
                  className={`min-h-11 lg:min-h-8 lg:h-8 px-3 rounded-md text-xs font-semibold inline-flex items-center gap-2 transition-colors ${
                    masterView === 'roster'
                      ? 'bg-red-700 text-white'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <Users className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Roster ({selectedRaceId ? eventRunners.length : 0})</span>
                </button>
              </div>

              {/* Search Input */}
              <div className="relative w-full min-w-0 sm:flex-1">
                <Search
                  className="w-3.5 h-3.5 text-[var(--text-secondary)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                  aria-hidden="true"
                />
                <label htmlFor="queue_master_search" className="sr-only">
                  {masterView === 'queue' ? 'Search engraving queue' : 'Search event roster'}
                </label>
                <input
                  ref={queueSearchRef}
                  id="queue_master_search"
                  type="text"
                  placeholder={
                    masterView === 'queue'
                      ? 'Search name, bib, or code... (/)'
                      : 'Find runner, bib, or distance...'
                  }
                  value={masterView === 'queue' ? searchTerm : runnerSearch}
                  onChange={(e) =>
                    masterView === 'queue'
                      ? setSearchTerm(e.target.value)
                      : setRunnerSearch(e.target.value)
                  }
                  className="w-full h-11 lg:h-9 rounded-lg border border-[var(--border-default)] bg-[var(--surface-inset)] pl-8 pr-11 text-xs font-semibold text-[var(--text-primary)] placeholder-[var(--text-secondary)] focus:outline-none focus:ring-2 focus:ring-red-600 dark:focus:ring-red-400"
                />
                {(masterView === 'queue' ? searchTerm : runnerSearch) && (
                  <button
                    type="button"
                    onClick={() =>
                      masterView === 'queue' ? setSearchTerm('') : setRunnerSearch('')
                    }
                    aria-label="Clear search"
                    className="absolute right-1 top-1/2 -translate-y-1/2 w-10 h-10 lg:w-8 lg:h-8 flex items-center justify-center rounded-md text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  >
                    <X className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                )}
              </div>
            </div>

            {/* Status Filter Pills (Queue Mode) */}
            {masterView === 'queue' && (
              <div className="flex items-center gap-2 overflow-x-auto racepulse-horizontal-scroll touch-pan-x max-w-full shrink-0 py-1" role="group" aria-label="Filter queue by status">
                {(['all', 'queued', 'inprogress', 'ready', 'completed'] as const).map((filterOpt) => {
                  const active = statusFilter === filterOpt;
                  const count =
                    filterOpt === 'all'
                      ? stats.total
                      : filterOpt === 'queued'
                        ? stats.queued
                        : filterOpt === 'inprogress'
                          ? stats.inprogress
                          : filterOpt === 'ready'
                            ? stats.ready
                            : stats.completed;
                  const label =
                    filterOpt === 'all' ? 'All' : STATUS_META[filterOpt].shortLabel;

                  return (
                    <button
                      key={filterOpt}
                      type="button"
                      onClick={() => setStatusFilter(filterOpt)}
                      aria-pressed={active}
                      className={`min-h-11 lg:min-h-8 lg:h-8 px-3 rounded-lg border text-xs font-semibold inline-flex items-center gap-2 whitespace-nowrap shrink-0 transition-colors ${
                        active
                          ? 'bg-red-700 border-red-700 text-white'
                          : 'bg-[var(--surface-inset)] border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--surface-hover)]'
                      }`}
                    >
                      <span>{label}</span>
                      <span
                        className={`font-mono text-xs ${
                          active ? 'text-white/90' : 'text-[var(--text-primary)]'
                        }`}
                      >
                        <AnimatedMetricValue
                          value={count}
                          loading={loading}
                          skeletonWidthClass="w-5"
                          skeletonHeightClass="h-4"
                        />
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
            {/* Finisher filter (Roster Mode): engrave runners as soon as they cross */}
            {masterView === 'roster' && selectedRaceId && (
              <div className="flex flex-wrap items-center gap-2 py-1" role="group" aria-label="Filter roster by finish">
                <button
                  type="button"
                  onClick={() => setFinishersOnly((prev) => !prev)}
                  aria-pressed={finishersOnly}
                  className={`min-h-11 lg:min-h-8 lg:h-8 px-3 rounded-lg border text-xs font-semibold inline-flex items-center gap-2 whitespace-nowrap transition-colors ${
                    finishersOnly
                      ? 'bg-red-700 border-red-700 text-white'
                      : 'bg-[var(--surface-inset)] border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--surface-hover)]'
                  }`}
                >
                  <Flag className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Finished only</span>
                  <span className="font-mono">{finisherCount}</span>
                </button>
                <span className="text-xs text-[var(--text-secondary)]">
                  {finisherCount === 0
                    ? 'Finishers appear here the moment timing records them.'
                    : `${finishersNotQueued} finisher${finishersNotQueued === 1 ? '' : 's'} not in the engraving queue yet.`}
                </span>
              </div>
            )}
          </div>

          {/* Scrollable Queue or Roster Content */}
          <div className="flex-1 min-h-0 overflow-y-auto overflow-x-auto">
            {masterView === 'roster' ? (
              !selectedRaceId ? (
                <div className="flex flex-col items-center justify-center py-16 px-4 text-center">
                  <Flag className="w-8 h-8 text-red-700 dark:text-red-400 mb-2" aria-hidden="true" />
                  <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                    No race event selected
                  </h2>
                  <p className="text-xs text-[var(--text-secondary)] mt-1 max-w-sm">
                    Select a race event in the top header bar to inspect its registered runner roster.
                  </p>
                </div>
              ) : eventRunnersLoading ? (
                <div role="status" aria-label="Loading event roster" className="p-4 space-y-3">
                  {[0, 1, 2, 3].map((idx) => (
                    <div key={idx} className="flex items-center justify-between gap-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-inset)] px-3 py-3">
                      <ValueSkeleton widthClass="w-40" heightClass="h-4" />
                      <ValueSkeleton widthClass="w-16" heightClass="h-4" />
                    </div>
                  ))}
                </div>
              ) : eventRunnersError ? (
                <div role="alert" className="flex flex-col items-center justify-center py-16 px-4 text-center">
                  <AlertTriangle className="w-8 h-8 text-red-700 dark:text-red-400 mb-2" aria-hidden="true" />
                  <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                    Roster unavailable
                  </h2>
                  <p className="text-xs text-[var(--text-secondary)] mt-1 max-w-sm">{eventRunnersError}</p>
                </div>
              ) : filteredEventRunners.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-16 px-4 text-center">
                  <Users className="w-8 h-8 text-[var(--text-secondary)] mb-2" aria-hidden="true" />
                  <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                    {eventRunners.length ? 'No matching runners' : 'No registered runners yet'}
                  </h2>
                  <p className="text-xs text-[var(--text-secondary)] mt-1 max-w-sm">
                    {eventRunners.length
                      ? finishersOnly && !runnerSearch
                        ? 'No runner has finished yet. Turn off "Finished only" to see the full roster.'
                        : `No runners in ${selectedRace?.name || 'this event'} match "${runnerSearch}".`
                      : 'Runners registered for this race will appear here automatically.'}
                  </p>
                  {runnerSearch && (
                    <button
                      type="button"
                      onClick={() => setRunnerSearch('')}
                      className="mt-3 min-h-11 px-4 rounded-lg border border-[var(--border-default)] bg-[var(--surface-card)] text-xs font-semibold text-[var(--text-primary)] hover:bg-[var(--surface-hover)]"
                    >
                      Clear search
                    </button>
                  )}
                </div>
              ) : (
                <table className="w-full text-left border-collapse">
                  <thead className="sticky top-0 z-10 bg-[var(--surface-inset)] border-b border-[var(--border-default)] text-xs font-semibold text-[var(--text-secondary)]">
                    <tr>
                      <th className="py-3 px-4">Bib #</th>
                      <th className="py-3 px-4">Runner Name</th>
                      <th className="py-3 px-4">Distance</th>
                      <th className="py-3 px-4">Finish</th>
                      <th className="py-3 px-4 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-subtle)] text-sm">
                    {filteredEventRunners.map((runner) => {
                      const isCopied = copiedStates[`runner_${runner.uid}`];
                      const runnerBib = normalizeEngravingBib(runner.bibNumber);
                      const finishEntry = liveResultsByBib.get(runnerBib);
                      const alreadyQueued = queuedBibs.has(runnerBib);
                      const blockedReason = !finishEntry
                        ? ''
                        : finishEntry.disqualified
                          ? 'Disqualified'
                          : finishEntry.finishReviewRequired
                            ? 'Finish under timing review'
                            : !runner.fullName
                              ? 'Runner name missing'
                              : '';
                      return (
                        <tr key={runner.uid} className="hover:bg-[var(--surface-hover)]/60">
                          <td className="py-3 px-4 font-mono font-semibold text-red-700 dark:text-red-400 whitespace-nowrap">
                            #{runner.bibNumber}
                          </td>
                          <td className="py-3 px-4 font-semibold text-[var(--text-primary)]">
                            {runner.fullName || 'Free runner slot'}
                            <span className="block text-xs font-normal text-[var(--text-secondary)] uppercase">
                              {runner.entryCategory || 'solo'}
                            </span>
                          </td>
                          <td className="py-3 px-4 text-xs font-mono font-semibold text-[var(--text-secondary)] whitespace-nowrap">
                            {formatEngravingDistance(runner.distance)}
                          </td>
                          <td className="py-3 px-4 text-xs whitespace-nowrap">
                            {finishEntry ? (
                              <>
                                <span className="font-mono font-semibold tabular-nums text-[var(--text-primary)]">
                                  {formatEngravingTime(finishEntry.finishTime)}
                                </span>
                                <span className="block text-[var(--text-secondary)]">
                                  {blockedReason || (liveResultsFinal ? 'Official' : 'Finished, rank provisional')}
                                </span>
                              </>
                            ) : (
                              <span className="text-[var(--text-secondary)]">Not finished yet</span>
                            )}
                          </td>
                          <td className="py-3 px-4 text-right whitespace-nowrap">
                            <div className="inline-flex items-center justify-end gap-1">
                            {finishEntry && can('engraving.create') && (
                              alreadyQueued ? (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setDoubleCheckCode(runnerBib);
                                    setMasterView('queue');
                                  }}
                                  className="min-h-11 lg:min-h-8 px-3 rounded-lg border border-[var(--border-default)] bg-[var(--surface-card)] hover:bg-[var(--surface-hover)] text-xs font-semibold text-[var(--text-secondary)] inline-flex items-center gap-1"
                                >
                                  <CheckSquare className="w-3.5 h-3.5" aria-hidden="true" />
                                  <span>In queue</span>
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  disabled={Boolean(blockedReason) || queueingBib === runnerBib}
                                  title={blockedReason || `Add ${runner.fullName} to the engraving queue with their finish time`}
                                  onClick={() => void handleQueueFinisher(runner, finishEntry)}
                                  className="min-h-11 lg:min-h-8 px-3 rounded-lg bg-red-700 hover:bg-red-600 text-white text-xs font-semibold inline-flex items-center gap-1 disabled:opacity-40 disabled:hover:bg-red-700"
                                >
                                  <ListOrdered className="w-3.5 h-3.5" aria-hidden="true" />
                                  <span>{queueingBib === runnerBib ? 'Queueing...' : 'Queue'}</span>
                                </button>
                              )
                            )}
                            <button
                              type="button"
                              onClick={() =>
                                handleCopyText(
                                  `runner_${runner.uid}`,
                                  `${runner.fullName}\t${runner.bibNumber}\t${formatEngravingDistance(runner.distance)}`,
                                )
                              }
                              aria-label={`Copy ${runner.fullName} details`}
                              className="min-h-11 lg:min-h-8 px-3 rounded-lg border border-[var(--border-default)] bg-[var(--surface-card)] hover:bg-[var(--surface-hover)] text-xs font-semibold text-[var(--text-primary)] inline-flex items-center gap-1"
                            >
                              {isCopied ? (
                                <>
                                  <Check className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400" aria-hidden="true" />
                                  <span>Copied</span>
                                </>
                              ) : (
                                <>
                                  <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                                  <span>Copy</span>
                                </>
                              )}
                            </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )
            ) : loading ? (
              <div role="status" className="flex flex-col items-center justify-center py-20 gap-2 text-xs font-semibold text-[var(--text-secondary)]">
                <RefreshCw className="w-6 h-6 text-red-700 dark:text-red-400 animate-spin" aria-hidden="true" />
                <span>Loading live engraving queue...</span>
              </div>
            ) : ordersError && filteredOrders.length === 0 ? (
              <div role="alert" className="flex flex-col items-center justify-center py-16 px-4 text-center">
                <AlertTriangle className="w-8 h-8 text-red-700 dark:text-red-400 mb-2" aria-hidden="true" />
                <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                  Queue connection interrupted
                </h2>
                <p className="text-xs text-[var(--text-secondary)] mt-1 max-w-sm">{ordersError}</p>
                <button
                  type="button"
                  onClick={openQrModal}
                  className="mt-3 min-h-11 px-4 rounded-lg bg-red-700 text-white text-xs font-semibold"
                >
                  Scan offline QR ticket
                </button>
              </div>
            ) : filteredOrders.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-16 px-4 text-center">
                <ListOrdered className="w-8 h-8 text-[var(--text-secondary)] mb-2" aria-hidden="true" />
                <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                  {orders.length === 0 ? 'Engraving queue is empty' : 'No matching orders'}
                </h2>
                <p className="text-xs text-[var(--text-secondary)] mt-1 max-w-sm">
                  {orders.length === 0
                    ? 'Scan a runner QR ticket using Scan QR (Q) or wait for incoming booth submissions.'
                    : 'No orders match the current search term or status filter.'}
                </p>
                {(searchTerm || statusFilter !== 'all') && (
                  <button
                    type="button"
                    onClick={() => {
                      setSearchTerm('');
                      setStatusFilter('all');
                    }}
                    className="mt-3 min-h-11 px-4 rounded-lg border border-[var(--border-default)] bg-[var(--surface-card)] text-xs font-semibold text-[var(--text-primary)] hover:bg-[var(--surface-hover)]"
                  >
                    Reset filters
                  </button>
                )}
              </div>
            ) : !isDesktop ? (
              /* Mobile / Tablet Compact Card List (< 1024px) */
              <div id="orders_cards_list" className="p-3 space-y-3">
                {filteredOrders.map((order) => {
                  const meta = STATUS_META[order.status];
                  const isSelected = foundDoubleCheckOrder?.id === order.id;
                  const isTsvCopied = copiedStates[`${order.id}_tsv_all`];

                  return (
                    <article
                      key={order.id}
                      className={`rounded-2xl border border-[var(--border-default)] border-l-4 ${meta.rowAccent} bg-[var(--surface-card)] p-4 space-y-3 transition-colors ${
                        isSelected ? 'ring-2 ring-red-600' : ''
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => setDoubleCheckCode(order.id)}
                          className="min-h-11 font-mono text-sm font-semibold px-3 py-2 rounded-lg border border-[var(--border-default)] bg-[var(--surface-inset)] text-red-700 dark:text-red-400"
                        >
                          #{getOrderRefCode(order)}
                        </button>
                        <span
                          className={`inline-flex items-center gap-1 px-3 py-1 rounded-full border text-xs font-semibold ${meta.badgeClass}`}
                        >
                          <StatusIcon status={order.status} />
                          <span>{meta.label}</span>
                        </span>
                      </div>

                      <div>
                        <button
                          type="button"
                          onClick={() => setDoubleCheckCode(order.id)}
                          className="w-full text-left min-h-11 py-1 rounded-lg text-base font-display font-semibold text-[var(--text-primary)] hover:text-red-700 dark:hover:text-red-400 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-700 dark:focus-visible:ring-red-400"
                        >
                          {order.runnerName}
                        </button>
                        <p className="text-xs text-[var(--text-secondary)] mt-1 font-mono tabular-nums">
                          {formatEngravingDistance(order.distance)} · {formatEngravingTime(order.finishingTime)}
                        </p>
                        {order.customInscription && (
                          <p className="text-xs text-[var(--text-secondary)] mt-1 italic">
                            "{order.customInscription}"
                          </p>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-[var(--border-subtle)]">
                        {renderPrimaryStatusButton(order)}
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleCopyTSVRow(order);
                          }}
                          className="min-h-11 px-3 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] text-xs font-semibold text-[var(--text-primary)] inline-flex items-center gap-1"
                        >
                          {isTsvCopied ? <Check className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                          <span>{isTsvCopied ? 'Copied' : 'TSV'}</span>
                        </button>
                        {authority && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleDeleteOrder(order.id, order.runnerName);
                            }}
                            aria-label={`Delete order ${order.id}`}
                            className="min-h-11 px-3 rounded-xl border border-[var(--border-default)] text-red-700 dark:text-red-400"
                          >
                            <Trash2 className="w-4 h-4" aria-hidden="true" />
                          </button>
                        )}
                      </div>
                    </article>
                  );
                })}
              </div>
            ) : (
              /* Desktop Full-Height Scrollable Data Table with Sticky Column Headers */
              <table id="orders_cards_list" className="w-full text-left border-collapse">
                <thead className="sticky top-0 z-10 bg-[var(--surface-inset)] border-b border-[var(--border-default)] text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                  <tr>
                    <th className="py-3 pl-3 pr-2 whitespace-nowrap">Ref / Bib</th>
                    <th className="py-3 px-2">Runner &amp; Inscription</th>
                    <th className="py-3 px-2 whitespace-nowrap">Dist</th>
                    <th className="py-3 px-2 whitespace-nowrap">Finish Time</th>
                    <th className="py-3 px-2 whitespace-nowrap">Status</th>
                    <th className="py-3 pl-2 pr-3 text-right whitespace-nowrap">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)] text-sm">
                  {filteredOrders.map((order) => {
                    const meta = STATUS_META[order.status];
                    const isSelected = foundDoubleCheckOrder?.id === order.id;
                    const isTsvCopied = copiedStates[`${order.id}_tsv_all`];
                    const isTimeCopied = copiedStates[`${order.id}_time`];
                    const refCode = getOrderRefCode(order);
                    const formattedDist = formatEngravingDistance(order.distance);
                    const formattedTime = formatEngravingTime(order.finishingTime);

                    return (
                      <tr
                        key={order.id}
                        onClick={() => setDoubleCheckCode(order.id)}
                        className={`cursor-pointer border-l-4 transition-colors ${
                          isSelected
                            ? 'border-l-red-600 bg-red-500/[0.08]'
                            : `${meta.rowAccent} hover:bg-[var(--surface-hover)]/65 ${
                                order.status === 'completed' ? 'opacity-75 hover:opacity-100' : ''
                              }`
                        }`}
                      >
                        <td className="py-3 pl-2.5 pr-2 align-middle whitespace-nowrap">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setDoubleCheckCode(order.id);
                            }}
                            aria-label={`Inspect order #${refCode} for ${order.runnerName}`}
                            className={`min-h-8 px-2 py-1 rounded-md font-mono text-xs font-semibold border transition-colors ${
                              isSelected
                                ? 'bg-red-700 text-white border-red-700'
                                : 'bg-[var(--surface-card)] text-red-700 dark:text-red-400 border-[var(--border-default)] hover:border-red-600'
                            }`}
                          >
                            #{refCode}
                          </button>
                        </td>

                        <td className="py-3 px-2 align-middle min-w-[110px] max-w-[165px] 2xl:max-w-[240px]">
                          <div className="font-display font-semibold text-[var(--text-primary)] truncate">
                            {order.runnerName}
                          </div>
                          {(order.customInscription || order.rank) && (
                            <div className="text-xs text-[var(--text-secondary)] truncate mt-1">
                              {order.rank ? `${order.rank}` : ''}
                              {order.rank && order.customInscription ? ' · ' : ''}
                              {order.customInscription ? `"${order.customInscription}"` : ''}
                            </div>
                          )}
                        </td>

                        <td className="py-3 px-2 align-middle whitespace-nowrap">
                          <span className="font-mono text-xs font-semibold text-[var(--text-primary)]">
                            {formattedDist}
                          </span>
                        </td>

                        <td className="py-3 px-2 align-middle whitespace-nowrap">
                          <div className="inline-flex items-center gap-1">
                            <span className="font-mono text-xs font-semibold text-[var(--text-primary)] tabular-nums">
                              {formattedTime}
                            </span>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleCopyText(`${order.id}_time`, formattedTime);
                              }}
                              aria-label={`Copy finish time for ${order.runnerName}`}
                              title="Copy finish time"
                              className="w-7 h-7 flex items-center justify-center rounded border border-transparent hover:border-[var(--border-default)] hover:bg-[var(--surface-card)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                            >
                              {isTimeCopied ? (
                                <Check className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400" aria-hidden="true" />
                              ) : (
                                <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                              )}
                            </button>
                          </div>
                        </td>

                        <td className="py-3 px-2 align-middle whitespace-nowrap">
                          <span
                            className={`inline-flex items-center gap-1 px-2 py-1 rounded-full border text-xs font-semibold ${meta.badgeClass}`}
                          >
                            <StatusIcon status={order.status} />
                            <span>{meta.label}</span>
                          </span>
                        </td>

                        <td className="py-3 pl-2 pr-3 align-middle text-right whitespace-nowrap">
                          <div className="inline-flex items-center justify-end gap-1">
                            {renderPrimaryStatusButton(order, true)}

                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleCopyTSVRow(order);
                              }}
                              title="Copy complete TSV row for LightBurn / Excel"
                              aria-label={`Copy TSV row for ${order.runnerName}`}
                              className={`h-8 px-2 rounded-lg border text-xs font-semibold inline-flex items-center gap-1 transition-colors ${
                                isTsvCopied
                                  ? 'border-emerald-600 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-400'
                                  : 'border-[var(--border-default)] bg-[var(--surface-card)] hover:bg-[var(--surface-hover)] text-[var(--text-primary)]'
                              }`}
                            >
                              {isTsvCopied ? (
                                <Check className="w-3.5 h-3.5" aria-hidden="true" />
                              ) : (
                                <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                              )}
                              <span className="hidden 2xl:inline">{isTsvCopied ? 'Copied' : 'TSV'}</span>
                            </button>

                            <button
                              type="button"
                              hidden={!authority}
                              onClick={(e) => {
                                e.stopPropagation();
                                handleDeleteOrder(order.id, order.runnerName);
                              }}
                              title="Delete order"
                              aria-label={`Delete order ${order.id}`}
                              className="h-8 w-8 rounded-lg border border-transparent hover:border-red-600/40 hover:bg-red-600/10 text-[var(--text-secondary)] hover:text-red-700 dark:hover:text-red-400 inline-flex items-center justify-center transition-colors"
                            >
                              <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        </section>

        {/* RIGHT DETAIL DOCK (35% Width): Persistent Double-Check Verification & Laser Control Panel */}
        <aside
          id="double_check_terminal"
          aria-label="Double-Check verification and laser controls"
          className="flex flex-col min-h-0 lg:h-full bg-[var(--surface-card)] rounded-2xl lg:rounded-none border lg:border-0 border-[var(--border-default)] overflow-hidden"
        >
          {/* Dock Header + Ref Code Lookup */}
          <div className="shrink-0 px-4 py-3 border-b border-[var(--border-default)] bg-[var(--surface-inset)]/60 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-display font-semibold uppercase tracking-wide text-[var(--text-primary)]">
                  Double-Check Terminal
                </h2>
                <p className="text-xs text-[var(--text-secondary)]">
                  Click any queue row or enter bib / ref code (D)
                </p>
              </div>

              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => stepActiveOrder(-1)}
                  disabled={filteredOrders.length === 0}
                  aria-label="Previous queue order"
                  title="Previous order in queue"
                  className="w-11 h-11 lg:w-8 lg:h-8 rounded-lg border border-[var(--border-default)] bg-[var(--surface-card)] hover:bg-[var(--surface-hover)] text-[var(--text-primary)] flex items-center justify-center disabled:opacity-40"
                >
                  <ChevronLeft className="w-4 h-4" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  onClick={() => stepActiveOrder(1)}
                  disabled={filteredOrders.length === 0}
                  aria-label="Next queue order"
                  title="Next order in queue"
                  className="w-11 h-11 lg:w-8 lg:h-8 rounded-lg border border-[var(--border-default)] bg-[var(--surface-card)] hover:bg-[var(--surface-hover)] text-[var(--text-primary)] flex items-center justify-center disabled:opacity-40"
                >
                  <ChevronRight className="w-4 h-4" aria-hidden="true" />
                </button>
              </div>
            </div>

            <div className="relative">
              <label htmlFor="double_check_code_input" className="sr-only">
                Bib reference code verification input
              </label>
              <input
                ref={doubleCheckInputRef}
                id="double_check_code_input"
                type="text"
                placeholder="BIB / REF CODE (E.G. 8842)"
                maxLength={20}
                value={doubleCheckCode}
                onChange={(e) => setDoubleCheckCode(e.target.value.toUpperCase())}
                className="w-full min-h-11 lg:min-h-10 lg:h-10 rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] px-4 pr-11 text-sm font-mono font-semibold tracking-wider text-[var(--text-primary)] placeholder-[var(--text-secondary)] focus:outline-none focus:ring-2 focus:ring-red-600 dark:focus:ring-red-400"
              />
              {doubleCheckCode && (
                <button
                  type="button"
                  onClick={() => setDoubleCheckCode('')}
                  aria-label="Clear verification code"
                  className="absolute right-1 top-1/2 -translate-y-1/2 w-11 h-11 lg:w-8 lg:h-8 flex items-center justify-center rounded text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                >
                  <X className="w-4 h-4" aria-hidden="true" />
                </button>
              )}
            </div>
          </div>

          {/* Dock Body */}
          <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-3">
            {foundDoubleCheckOrder ? (
              <>
                {/* Matched Code + Status Banner */}
                <div className="rounded-xl border border-red-600/30 bg-red-500/[0.06] px-4 py-3 flex items-center justify-between gap-3">
                  <div className="min-w-0 flex items-center gap-2">
                    <div className="min-w-0">
                      <span className="block text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                        Ref Code (Bib #)
                      </span>
                      <span className="text-2xl xl:text-3xl font-mono font-semibold text-red-700 dark:text-red-400 leading-tight break-all">
                        #{getOrderRefCode(foundDoubleCheckOrder)}
                      </span>
                      {foundDoubleCheckOrder.id !== getOrderRefCode(foundDoubleCheckOrder) && (
                        <span className="block text-xs font-mono text-[var(--text-secondary)] mt-0.5">
                          Legacy ID: {foundDoubleCheckOrder.id}
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => handleCopyText('lookup_bib', getOrderRefCode(foundDoubleCheckOrder))}
                      aria-label="Copy bib reference code"
                      title="Copy Bib"
                      className="shrink-0 w-11 h-11 lg:w-9 lg:h-9 rounded-lg border border-[var(--border-default)] bg-[var(--surface-card)] hover:bg-[var(--surface-hover)] text-[var(--text-primary)] flex items-center justify-center"
                    >
                      {copiedStates['lookup_bib'] ? (
                        <Check className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400" aria-hidden="true" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                      )}
                    </button>
                  </div>
                  <span
                    className={`inline-flex items-center gap-2 px-3 py-1 rounded-full border text-xs font-semibold shrink-0 ${
                      STATUS_META[foundDoubleCheckOrder.status].badgeClass
                    }`}
                  >
                    <StatusIcon status={foundDoubleCheckOrder.status} />
                    <span>{STATUS_META[foundDoubleCheckOrder.status].label}</span>
                  </span>
                </div>

                {/* Grand-Font Verification Fields */}
                <div className="space-y-3">
                  {/* 1. Runner Full Name (untruncated for spelling verification) */}
                  <div className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] p-3 flex items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <span className="block text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                        1. Runner Full Name
                      </span>
                      <p className="text-xl xl:text-2xl font-display font-semibold text-[var(--text-primary)] break-words leading-snug mt-1">
                        {foundDoubleCheckOrder.runnerName}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleCopyText('lookup_name', foundDoubleCheckOrder.runnerName)}
                      aria-label="Copy runner full name"
                      title="Copy Name"
                      className="shrink-0 w-11 h-11 lg:w-10 lg:h-10 rounded-lg border border-[var(--border-default)] bg-[var(--surface-card)] hover:bg-[var(--surface-hover)] text-[var(--text-primary)] flex items-center justify-center"
                    >
                      {copiedStates['lookup_name'] ? (
                        <Check className="w-4 h-4 text-emerald-700 dark:text-emerald-400" aria-hidden="true" />
                      ) : (
                        <Copy className="w-4 h-4" aria-hidden="true" />
                      )}
                    </button>
                  </div>

                  {/* 2. Finishing Time */}
                  <div className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] p-3 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <span className="block text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                        2. Finishing Time
                      </span>
                      <p className="text-xl xl:text-2xl font-mono font-semibold text-red-700 dark:text-red-400 mt-1 tabular-nums">
                        {formatEngravingTime(foundDoubleCheckOrder.finishingTime)}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        handleCopyText(
                          'lookup_time',
                          formatEngravingTime(foundDoubleCheckOrder.finishingTime),
                        )
                      }
                      aria-label="Copy finishing time"
                      title="Copy Time"
                      className="shrink-0 w-11 h-11 lg:w-10 lg:h-10 rounded-lg border border-[var(--border-default)] bg-[var(--surface-card)] hover:bg-[var(--surface-hover)] text-[var(--text-primary)] flex items-center justify-center"
                    >
                      {copiedStates['lookup_time'] ? (
                        <Check className="w-4 h-4 text-emerald-700 dark:text-emerald-400" aria-hidden="true" />
                      ) : (
                        <Copy className="w-4 h-4" aria-hidden="true" />
                      )}
                    </button>
                  </div>

                  {/* 3. Distance & 4. Official Rank */}
                  <div className="grid grid-cols-2 gap-3">
                    <div className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] p-3 flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <span className="block text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                          3. Distance
                        </span>
                        <p className="text-lg font-mono font-semibold text-[var(--text-primary)] truncate mt-1">
                          {formatEngravingDistance(foundDoubleCheckOrder.distance)}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          handleCopyText(
                            'lookup_dist',
                            formatEngravingDistance(foundDoubleCheckOrder.distance),
                          )
                        }
                        aria-label="Copy distance"
                        title="Copy Distance"
                        className="shrink-0 w-11 h-11 lg:w-9 lg:h-9 rounded-lg border border-[var(--border-default)] bg-[var(--surface-card)] hover:bg-[var(--surface-hover)] text-[var(--text-primary)] flex items-center justify-center"
                      >
                        {copiedStates['lookup_dist'] ? (
                          <Check className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400" aria-hidden="true" />
                        ) : (
                          <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                        )}
                      </button>
                    </div>

                    <div className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] p-3 flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <span className="block text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                          4. Official Rank
                        </span>
                        <p className="text-base font-semibold text-[var(--text-primary)] truncate mt-1">
                          {foundDoubleCheckOrder.rank || 'Not ranked'}
                        </p>
                      </div>
                      {foundDoubleCheckOrder.rank && (
                        <button
                          type="button"
                          onClick={() => handleCopyText('lookup_rank', foundDoubleCheckOrder.rank!)}
                          aria-label="Copy official rank"
                          title="Copy Rank"
                          className="shrink-0 w-11 h-11 lg:w-9 lg:h-9 rounded-lg border border-[var(--border-default)] bg-[var(--surface-card)] hover:bg-[var(--surface-hover)] text-[var(--text-primary)] flex items-center justify-center"
                        >
                          {copiedStates['lookup_rank'] ? (
                            <Check className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400" aria-hidden="true" />
                          ) : (
                            <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                          )}
                        </button>
                      )}
                    </div>
                  </div>

                  {/* 5. Custom Inscription */}
                  <div className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] p-3 flex items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <span className="block text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                        5. Custom Inscription
                      </span>
                      <p className="text-base font-semibold text-[var(--text-primary)] break-words mt-1">
                        {foundDoubleCheckOrder.customInscription
                          ? `"${foundDoubleCheckOrder.customInscription}"`
                          : 'No custom inscription'}
                      </p>
                    </div>
                    {foundDoubleCheckOrder.customInscription && (
                      <button
                        type="button"
                        onClick={() =>
                          handleCopyText(
                            'lookup_inscription',
                            foundDoubleCheckOrder.customInscription!,
                          )
                        }
                        aria-label="Copy custom inscription"
                        title="Copy Inscription"
                        className="shrink-0 w-11 h-11 lg:w-10 lg:h-10 rounded-lg border border-[var(--border-default)] bg-[var(--surface-card)] hover:bg-[var(--surface-hover)] text-[var(--text-primary)] flex items-center justify-center"
                      >
                        {copiedStates['lookup_inscription'] ? (
                          <Check className="w-4 h-4 text-emerald-700 dark:text-emerald-400" aria-hidden="true" />
                        ) : (
                          <Copy className="w-4 h-4" aria-hidden="true" />
                        )}
                      </button>
                    )}
                  </div>

                  {/* Quick LightBurn Single-Runner CSV Row Actions */}
                  <button
                    type="button"
                    onClick={() => setShowLayoutStudio(true)}
                    className="w-full min-h-11 px-3 rounded-xl bg-red-700 hover:bg-red-600 text-white text-xs font-semibold inline-flex items-center justify-center gap-2 transition-colors"
                  >
                    <PenTool className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Open engraving layout (L)</span>
                  </button>
                  <div className="pt-2 border-t border-[var(--border-subtle)] flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        handleCopyLightBurnCsv(
                          buildEngravingCsvRow(foundDoubleCheckOrder, 1),
                          1,
                          `lookup_csv_row_${foundDoubleCheckOrder.id}`,
                        )
                      }
                      className="min-h-11 flex-1 px-3 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] hover:bg-[var(--surface-hover)] text-xs font-semibold text-[var(--text-primary)] inline-flex items-center justify-center gap-1.5 transition-colors"
                    >
                      {copiedStates[`lookup_csv_row_${foundDoubleCheckOrder.id}`] ? (
                        <Check className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400" aria-hidden="true" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                      )}
                      <span>
                        {copiedStates[`lookup_csv_row_${foundDoubleCheckOrder.id}`]
                          ? 'Copied CSV Row'
                          : 'Copy CSV Row'}
                      </span>
                    </button>
                    <button
                      type="button"
                      hidden={!can('engraving.export')}
                      onClick={() =>
                        handleDownloadCSV(
                          [foundDoubleCheckOrder],
                          true,
                          `racepulse_${getOrderRefCode(foundDoubleCheckOrder)}_lightburn.csv`,
                        )
                      }
                      className="min-h-11 flex-1 px-3 rounded-xl border border-red-700/35 bg-red-500/10 hover:bg-red-700 hover:text-white text-xs font-semibold text-red-700 dark:text-red-400 inline-flex items-center justify-center gap-1.5 transition-colors"
                    >
                      <FileDown className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Download Runner .csv</span>
                    </button>
                  </div>
                </div>
              </>
            ) : doubleCheckCode.trim() ? (
              <div className="rounded-xl border border-red-600/30 bg-red-500/[0.06] p-5 text-center space-y-3">
                <AlertTriangle className="w-7 h-7 text-red-700 dark:text-red-400 mx-auto" aria-hidden="true" />
                <div>
                  <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                    No active order matches "{doubleCheckCode.toUpperCase()}"
                  </h3>
                  <p className="text-xs text-[var(--text-secondary)] mt-1">
                    Check the bib reference code or click a runner row in the queue.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setDoubleCheckCode('')}
                  className="min-h-11 px-4 rounded-lg border border-[var(--border-default)] bg-[var(--surface-card)] text-xs font-semibold text-[var(--text-primary)] hover:bg-[var(--surface-hover)]"
                >
                  Clear lookup
                </button>
              </div>
            ) : (
              <div className="rounded-xl border border-dashed border-[var(--border-default)] bg-[var(--surface-inset)] p-5 text-center space-y-3">
                <Printer className="w-7 h-7 text-red-700 dark:text-red-400 mx-auto" aria-hidden="true" />
                <div>
                  <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                    Ready for Laser Verification
                  </h3>
                  <p className="text-xs text-[var(--text-secondary)] mt-1 leading-relaxed">
                    Select any runner from the queue on the left or enter their bib reference code above to
                    inspect spelling and copy fields into LightBurn.
                  </p>
                </div>
                {filteredOrders.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setDoubleCheckCode(filteredOrders[0].id)}
                    className="min-h-11 px-4 rounded-xl bg-red-700 hover:bg-red-600 text-white text-xs font-semibold uppercase tracking-wider transition-colors"
                  >
                    Load Next Order (#{getOrderRefCode(filteredOrders[0])})
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Dock Pinned Laser Action Footer (when an order is loaded) */}
          {foundDoubleCheckOrder && (
            <div className="shrink-0 p-4 border-t border-[var(--border-default)] bg-[var(--surface-inset)]/70 space-y-2">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => handleCopyTSVRow(foundDoubleCheckOrder)}
                  className="flex-1 min-h-11 px-4 rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] hover:bg-[var(--surface-hover)] text-xs font-semibold uppercase tracking-wider text-[var(--text-primary)] inline-flex items-center justify-center gap-2 transition-colors"
                >
                  {copiedStates[`${foundDoubleCheckOrder.id}_tsv_all`] ? (
                    <>
                      <Check className="w-4 h-4 text-emerald-700 dark:text-emerald-400" aria-hidden="true" />
                      <span>Copied Row (TSV)</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-4 h-4" aria-hidden="true" />
                      <span>Copy Row (TSV)</span>
                    </>
                  )}
                </button>

                {renderPrimaryStatusButton(foundDoubleCheckOrder)}
              </div>

              {authority && (
                <button
                  type="button"
                  onClick={() =>
                    handleDeleteOrder(foundDoubleCheckOrder.id, foundDoubleCheckOrder.runnerName)
                  }
                  className="w-full min-h-11 lg:min-h-9 rounded-lg border border-red-600/25 hover:bg-red-600/10 text-xs font-semibold text-red-700 dark:text-red-400 inline-flex items-center justify-center gap-2 transition-colors"
                >
                  <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Delete Order</span>
                </button>
              )}
            </div>
          )}
        </aside>
      </div>

      {/* LightBurn CSV Export & Integration Modal */}
      {showLightBurnModal && (
        <DialogSurface
          titleId="lightburn_guide_title"
          onRequestClose={() => setShowLightBurnModal(false)}
          className="fixed inset-0 m-auto h-fit rounded-2xl w-[calc(100%-2rem)] max-w-3xl max-h-[90dvh] flex flex-col overflow-hidden shadow-2xl"
        >
          <div className="p-4 sm:p-5 border-b border-[var(--border-default)] flex items-center justify-between gap-3 bg-[var(--surface-inset)]">
            <div className="flex items-center gap-3 min-w-0">
              <Cpu className="w-5 h-5 text-red-700 dark:text-red-400 shrink-0" aria-hidden="true" />
              <div className="min-w-0">
                <h2
                  id="lightburn_guide_title"
                  className="text-base font-display font-semibold uppercase tracking-tight text-[var(--text-primary)] truncate"
                >
                  LightBurn Variable-Text CSV
                </h2>
                <p className="text-xs text-[var(--text-secondary)] font-mono truncate">
                  Copy CSV data directly or download .csv for LightBurn
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setShowLightBurnModal(false)}
              className="min-h-11 px-3 rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] hover:bg-[var(--surface-hover)] text-xs font-semibold text-[var(--text-primary)] flex items-center gap-1 shrink-0"
            >
              <X className="w-3.5 h-3.5" aria-hidden="true" /> Close
            </button>
          </div>

          <div className="p-4 sm:p-6 overflow-y-auto space-y-5 text-sm leading-relaxed">
            {/* Scope + Header Controls */}
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2" role="group" aria-label="LightBurn CSV scope">
                  {(
                    [
                      { key: 'active', label: `Active queue (${activeQueueCount})` },
                      { key: 'filtered', label: `Current filter (${filteredOrders.length})` },
                      { key: 'all', label: `All orders (${orders.length})` },
                    ] as const
                  ).map((item) => (
                    <button
                      key={item.key}
                      type="button"
                      aria-pressed={csvScope === item.key}
                      onClick={() => setCsvScope(item.key)}
                      className={`min-h-11 px-3.5 rounded-xl border text-xs font-semibold tabular-nums transition-colors ${
                        csvScope === item.key
                          ? 'border-red-700 bg-red-700 text-white'
                          : 'border-[var(--border-default)] bg-[var(--surface-inset)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>

                <label className="min-h-11 inline-flex items-center gap-2 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] px-3 text-xs font-semibold text-[var(--text-primary)] cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={csvIncludeHeader}
                    onChange={(e) => setCsvIncludeHeader(e.target.checked)}
                    className="h-4 w-4 accent-red-700"
                  />
                  <span>Include header row</span>
                </label>
              </div>

              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--text-secondary)]">
                  <span>
                    {lightBurnCsvOrders.length} order{lightBurnCsvOrders.length === 1 ? '' : 's'} ready
                  </span>
                  <span className="font-mono">
                    In LightBurn Variable Text: set Start = {csvIncludeHeader ? '1' : '0'}
                  </span>
                </div>
                <textarea
                  readOnly
                  aria-label="LightBurn CSV preview"
                  rows={6}
                  value={lightBurnCsvContent || 'No matching engraving orders for the selected scope.'}
                  onFocus={(e) => e.currentTarget.select()}
                  className="w-full rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] p-3 font-mono text-xs text-[var(--text-primary)] whitespace-pre overflow-x-auto focus:outline-none focus:ring-2 focus:ring-red-600/50"
                />
              </div>
            </div>

            {/* Copyable LightBurn %-Index Tokens */}
            <div className="space-y-2.5">
              <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-2">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-primary)]">
                  Variable-Text Tokens (Click to Copy)
                </h3>
                <span className="text-xs text-[var(--text-secondary)]">0-indexed CSV columns</span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 font-mono text-xs">
                {LIGHTBURN_CSV_FIELDS.map((field) => {
                  const tokenKey = `lb_token_${field.token}`;
                  const isCopied = Boolean(copiedStates[tokenKey]);
                  return (
                    <button
                      key={field.token}
                      type="button"
                      onClick={() => handleCopyText(tokenKey, field.token)}
                      className={`min-h-11 px-3 py-2 rounded-xl border text-left flex items-center justify-between gap-2 transition-colors ${
                        isCopied
                          ? 'border-emerald-600 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
                          : 'border-[var(--border-subtle)] bg-[var(--surface-inset)] hover:bg-[var(--surface-hover)] text-[var(--text-primary)]'
                      }`}
                    >
                      <span className="min-w-0 truncate">
                        <span className="text-red-700 dark:text-red-400 font-semibold">{field.token}</span>{' '}
                        <span className="font-sans font-normal text-[var(--text-secondary)]">{field.label}</span>
                      </span>
                      {isCopied ? (
                        <Check className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                      ) : (
                        <Copy className="w-3.5 h-3.5 text-[var(--text-secondary)] shrink-0" aria-hidden="true" />
                      )}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Quick LightBurn Setup Steps */}
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-inset)] p-4 space-y-2 text-xs text-[var(--text-secondary)]">
              <p className="font-semibold uppercase tracking-wider text-[var(--text-primary)]">
                Quick Setup in LightBurn
              </p>
              <p>
                1. Click <strong className="text-[var(--text-primary)]">Download .csv</strong> to save{' '}
                <code className="font-mono text-[var(--text-primary)]">racepulse_lightburn_sync.csv</code> (or click{' '}
                <strong className="text-[var(--text-primary)]">Copy CSV</strong> to paste into a .csv file on your laser PC).
              </p>
              <p>
                2. Place text objects like <code className="font-mono text-[var(--text-primary)]">%2</code> (Runner Name),{' '}
                <code className="font-mono text-[var(--text-primary)]">%4</code> (Time), and{' '}
                <code className="font-mono text-[var(--text-primary)]">%5</code> (Distance) with mode set to{' '}
                <strong className="text-[var(--text-primary)]">Merge/CSV</strong>.
              </p>
              <p>
                3. Open <code className="font-mono text-[var(--text-primary)]">Window &rarr; Variable Text</code>, browse to the CSV file, and set Current Row to{' '}
                <code className="font-mono text-[var(--text-primary)]">{csvIncludeHeader ? '1' : '0'}</code>.
              </p>
            </div>
          </div>

          <div className="p-4 border-t border-[var(--border-default)] bg-[var(--surface-inset)] flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              disabled={lightBurnCsvOrders.length === 0}
              onClick={() => handleCopyLightBurnCsv(lightBurnCsvContent, lightBurnCsvOrders.length)}
              className="min-h-11 px-4 rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] hover:bg-[var(--surface-hover)] text-xs font-semibold uppercase tracking-wider text-[var(--text-primary)] inline-flex items-center gap-2 disabled:opacity-50"
            >
              {copiedStates['lightburn_csv_all'] ? (
                <Check className="w-4 h-4 text-emerald-700 dark:text-emerald-400" aria-hidden="true" />
              ) : (
                <Copy className="w-4 h-4" aria-hidden="true" />
              )}
              <span>{copiedStates['lightburn_csv_all'] ? 'Copied CSV' : 'Copy CSV'}</span>
            </button>
            <button
              type="button"
              hidden={!can('engraving.export')}
              disabled={lightBurnCsvOrders.length === 0}
              onClick={() => handleDownloadCSV()}
              className="min-h-11 px-4 rounded-xl bg-red-700 hover:bg-red-600 text-white text-xs font-semibold uppercase tracking-wider inline-flex items-center gap-2 disabled:opacity-50"
            >
              <FileDown className="w-4 h-4" aria-hidden="true" /> Download .csv
            </button>
          </div>
        </DialogSurface>
      )}

      {/* QR SCANNER MODAL */}
      {showQrScanModal && (
        <QrScannerModal
          onClose={() => setShowQrScanModal(false)}
          onScanSuccess={handleRegisterScannedOrder}
          successMessage={qrScanSuccessMessage}
          errorMessage={qrScanError}
        />
      )}

      {/* PDF REPORT GENERATOR MODAL */}
      {showPdfModal && (
        <DialogSurface
          titleId="pdf_modal_title"
          onRequestClose={() => setShowPdfModal(false)}
          className="fixed inset-0 m-auto h-fit rounded-2xl w-[calc(100%-2rem)] max-w-md max-h-[90dvh] overflow-hidden shadow-2xl flex flex-col"
        >
          <div className="p-5 border-b border-[var(--border-default)] flex items-center justify-between bg-[var(--surface-inset)]">
            <div className="flex items-center gap-3">
              <FileText className="w-5 h-5 text-red-700 dark:text-red-400" aria-hidden="true" />
              <div>
                <h2
                  id="pdf_modal_title"
                  className="text-base font-display font-semibold uppercase tracking-tight text-[var(--text-primary)]"
                >
                  Generate PDF Report
                </h2>
                <p className="text-xs text-[var(--text-secondary)]">
                  Export race finisher records and laser status
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setShowPdfModal(false)}
              aria-label="Close PDF dialog"
              className="w-11 h-11 lg:w-9 lg:h-9 rounded-lg hover:bg-[var(--surface-hover)] text-[var(--text-secondary)] flex items-center justify-center"
            >
              <X className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>

          <div className="p-5 space-y-4">
            <div>
              <label
                htmlFor="pdf_race_name_input"
                className="block text-xs font-semibold uppercase tracking-wider text-[var(--text-primary)] mb-2"
              >
                Race / Event Name
              </label>
              <input
                id="pdf_race_name_input"
                type="text"
                value={pdfRaceName}
                onChange={(e) => setPdfRaceName(e.target.value)}
                placeholder="e.g. Bukidnon 42K Ultra Run"
                className="w-full min-h-11 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] px-4 text-sm font-semibold text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-red-600 dark:focus:ring-red-400"
              />
            </div>

            <div>
              <span className="block text-xs font-semibold uppercase tracking-wider text-[var(--text-primary)] mb-2">
                Filter Records to Include
              </span>
              <div className="grid grid-cols-2 gap-2">
                {[
                  { id: 'all', label: 'All Orders', count: orders.length },
                  {
                    id: 'completed',
                    label: 'Completed Only',
                    count: orders.filter((o) => o.status === 'completed').length,
                  },
                  {
                    id: 'queued',
                    label: 'Queued',
                    count: orders.filter((o) => o.status === 'queued').length,
                  },
                  {
                    id: 'inprogress',
                    label: 'Engraving',
                    count: orders.filter((o) => o.status === 'inprogress').length,
                  },
                ].map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() =>
                      setPdfReportFilter(item.id as 'all' | 'completed' | 'queued' | 'inprogress')
                    }
                    className={`min-h-11 px-3 rounded-xl border text-left flex items-center justify-between text-xs font-semibold transition-colors ${
                      pdfReportFilter === item.id
                        ? 'bg-red-50 dark:bg-red-950/40 border-red-600 text-[var(--text-primary)]'
                        : 'bg-[var(--surface-inset)] border-[var(--border-default)] text-[var(--text-secondary)] hover:bg-[var(--surface-hover)]'
                    }`}
                  >
                    <span>{item.label}</span>
                    <span className="font-mono text-xs">{item.count}</span>
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="p-4 border-t border-[var(--border-default)] bg-[var(--surface-inset)] flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowPdfModal(false)}
              className="min-h-11 px-4 rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] text-xs font-semibold text-[var(--text-primary)]"
            >
              Cancel
            </button>
            <button
              type="button"
              hidden={!can('engraving.export')}
              onClick={handleGeneratePdfReport}
              className="min-h-11 px-4 rounded-xl bg-red-700 hover:bg-red-600 text-white text-xs font-semibold uppercase tracking-wider inline-flex items-center gap-2"
            >
              <FileDown className="w-4 h-4" aria-hidden="true" /> Download PDF
            </button>
          </div>
        </DialogSurface>
      )}

      {/* OFFLINE BACKUP & SYNC MODAL */}
      {showBackupModal && (
        <DialogSurface
          titleId="backup_modal_title"
          onRequestClose={() => setShowBackupModal(false)}
          className="fixed inset-0 m-auto h-fit rounded-2xl w-[calc(100%-2rem)] max-w-md max-h-[90dvh] overflow-hidden shadow-2xl flex flex-col"
        >
          <div className="p-5 border-b border-[var(--border-default)] flex items-center justify-between bg-[var(--surface-inset)]">
            <div className="flex items-center gap-3">
              <DownloadCloud className="w-5 h-5 text-emerald-700 dark:text-emerald-400" aria-hidden="true" />
              <div>
                <h2
                  id="backup_modal_title"
                  className="text-base font-display font-semibold uppercase tracking-tight text-[var(--text-primary)]"
                >
                  Offline DB Sync
                </h2>
                <p className="text-xs text-[var(--text-secondary)] font-mono">
                  Dual-laptop JSON transfer
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setShowBackupModal(false)}
              className="min-h-11 px-3 rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] text-xs font-semibold text-[var(--text-primary)] flex items-center gap-1"
            >
              <X className="w-3.5 h-3.5" aria-hidden="true" /> Close
            </button>
          </div>

          <div className="p-5 space-y-4">
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-inset)] p-4 text-xs text-[var(--text-secondary)] space-y-2">
              <span className="font-semibold uppercase text-emerald-700 dark:text-emerald-400 block">
                Dual-Laptop Integration
              </span>
              <ol className="list-decimal pl-4 space-y-1">
                <li>Export the active queue JSON from the registration station.</li>
                <li>Transfer the `.json` file via USB flash drive to this engraving station.</li>
                <li>Import the file below to merge entries into the local queue.</li>
              </ol>
            </div>

            <div className="p-4 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] space-y-2">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-primary)]">
                1. Export Active Queue
              </h3>
              <button
                type="button"
                hidden={!can('engraving.backup')}
                onClick={handleExportOfflineBackup}
                className="w-full min-h-11 rounded-xl bg-emerald-700 hover:bg-emerald-600 text-white text-xs font-semibold uppercase tracking-wider flex items-center justify-center gap-2"
              >
                <DownloadCloud className="w-4 h-4" aria-hidden="true" /> Export Queue Backup
              </button>
            </div>

            <div className="p-4 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] space-y-2">
              <label
                htmlFor="offline_json_import"
                className="block text-xs font-semibold uppercase tracking-wider text-[var(--text-primary)]"
              >
                2. Import / Restore Queue (.json)
              </label>
              <input
                id="offline_json_import"
                type="file"
                accept=".json"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) void handleImportOfflineBackup(file);
                }}
                className="w-full min-h-11 text-xs text-[var(--text-secondary)] font-mono file:min-h-11 file:mr-3 file:py-2 file:px-3 file:rounded-lg file:border file:border-[var(--border-default)] file:text-xs file:font-semibold file:bg-[var(--surface-card)] file:text-[var(--text-primary)]"
              />
            </div>

            {backupErrorMessage && (
              <div
                role="alert"
                className="text-xs text-red-700 dark:text-red-400 font-semibold p-3 bg-red-500/10 border border-red-500/30 rounded-xl flex items-center gap-2"
              >
                <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>{backupErrorMessage}</span>
              </div>
            )}

            {backupSuccessMessage && (
              <div
                role="status"
                className="text-xs text-emerald-700 dark:text-emerald-400 font-semibold p-3 bg-emerald-500/10 border border-emerald-500/30 rounded-xl flex items-center gap-2"
              >
                <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>{backupSuccessMessage}</span>
              </div>
            )}
          </div>
        </DialogSurface>
      )}

      {/* DELETE SINGLE ORDER CONFIRMATION DIALOG */}
      {deleteConfirmOrder && (
        <DialogSurface
          titleId="delete_order_title"
          descriptionId="delete_order_desc"
          onRequestClose={() => setDeleteConfirmOrder(null)}
          alert
          className="rp-confirm"
        >
          <div className="rp-confirm-symbol is-destructive">
            <Trash2 size={24} aria-hidden="true" />
          </div>
          <h2 id="delete_order_title">Delete engraving order?</h2>
          <p id="delete_order_desc">
            Removing order <strong>#{getOrderRefCode(deleteConfirmOrder)}</strong> for{' '}
            <strong>{deleteConfirmOrder.runnerName}</strong> (
            {formatEngravingDistance(deleteConfirmOrder.distance)},{' '}
            {formatEngravingTime(deleteConfirmOrder.finishingTime)}) cannot be undone.
          </p>
          <div className="rp-confirm-actions">
            <button
              type="button"
              className="rp-button rp-button-secondary"
              onClick={() => setDeleteConfirmOrder(null)}
            >
              Keep order
            </button>
            <button
              type="button"
              hidden={!authority}
              className="rp-button rp-button-danger"
              onClick={handleExecuteDeleteOrder}
            >
              Confirm delete
            </button>
          </div>
        </DialogSurface>
      )}

      {/* PURGE QUEUE DATABASE CONFIRMATION DIALOG */}
      {showPurgeConfirm && (
        <DialogSurface
          titleId="purge_db_title"
          descriptionId="purge_db_desc"
          onRequestClose={() => setShowPurgeConfirm(false)}
          alert
          className="rp-confirm"
        >
          <div className="rp-confirm-symbol is-destructive">
            <AlertTriangle size={24} aria-hidden="true" />
          </div>
          <h2 id="purge_db_title">Purge all {stats.total} engraving orders?</h2>
          <p id="purge_db_desc">
            This clears all active, queued ({stats.queued + stats.inprogress + stats.ready}), and
            completed ({stats.completed}) orders from both Firestore and the local LAN server.
            Export an offline backup first if you need a record.
          </p>
          <div className="rp-confirm-actions">
            <button
              type="button"
              className="rp-button rp-button-secondary"
              onClick={() => setShowPurgeConfirm(false)}
            >
              Cancel
            </button>
            <button
              type="button"
              hidden={!authority}
              className="rp-button rp-button-danger"
              onClick={handleExecutePurgeDatabase}
            >
              Purge all orders
            </button>
          </div>
        </DialogSurface>
      )}

      {/* ENGRAVING LAYOUT STUDIO (LightBurn-style editor) */}
      {showLayoutStudio && (
        <Suspense fallback={null}>
          <EngravingLayoutStudio
            raceId={selectedRaceId}
            race={selectedRace || null}
            orders={studioOrders}
            activeOrderId={foundDoubleCheckOrder?.id || null}
            onActiveOrderChange={handleStudioActiveOrderChange}
            rosterByBib={rosterByBib}
            resultsByBib={liveResultsByBib}
            resultsFinal={liveResultsFinal}
            canExport={can('engraving.export')}
            canUpdateStatus={can('engraving.status')}
            onUpdateStatus={handleUpdateStatus}
            onClose={() => setShowLayoutStudio(false)}
          />
        </Suspense>
      )}
    </div>
  );
}
