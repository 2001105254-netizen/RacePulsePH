import React, { useEffect, useMemo, useState } from 'react';
import { doc, updateDoc, writeBatch, setDoc } from 'firebase/firestore';
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  Circle,
  Clock,
  Flag,
  Maximize2,
  Navigation,
  RefreshCw,
  Search,
  Send,
  ShieldCheck,
  Trophy,
  X,
  XCircle,
} from 'lucide-react';
import { auth, db } from '../../firebase';
import { ChipRead, Race, RunnerProfile, VirtualProofPhoto, VirtualProofSubmission } from '../../types';
import {
  buildVirtualRaceResults,
  buildVirtualReviewFlags,
  computeVirtualOfficialTime,
  formatVirtualTimestampWatermark,
  resolveVirtualRouteEnds,
  type VirtualRoutePoint,
} from '../../lib/virtualRace';
import { subscribeRacePublishedCourses } from '../../lib/routes/routeStore';
import { PhotoLocationBadge } from './VirtualRunProofCard';
import { buildPublicLiveResultsSnapshot } from '../../lib/liveResultsPayload';
import DialogSurface from '../ui/DialogSurface';
import { useFeedback } from '../ui/FeedbackProvider';

interface VirtualProofsReviewPanelProps {
  race: Race;
  runners: RunnerProfile[];
  proofs: VirtualProofSubmission[];
  chipReads?: ChipRead[];
  canVerify: boolean;
  canPublish: boolean;
  canFinishRace: boolean;
}

type ProofFilter = 'all' | 'submitted' | 'verified' | 'rejected' | 'missing';

export default function VirtualProofsReviewPanel({
  race,
  runners,
  proofs,
  chipReads = [],
  canVerify,
  canPublish,
  canFinishRace,
}: VirtualProofsReviewPanelProps) {
  const { confirm, notify } = useFeedback();
  const actorUid = auth.currentUser?.uid || '';

  const [filter, setFilter] = useState<ProofFilter>('all');
  const [search, setSearch] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [publishing, setPublishing] = useState(false);
  const [completing, setCompleting] = useState(false);
  const [rejectTarget, setRejectTarget] = useState<VirtualProofSubmission | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [lightbox, setLightbox] = useState<{ title: string; photo: VirtualProofPhoto } | null>(null);
  const [routeEndsByDistance, setRouteEndsByDistance] = useState<Record<string, { start?: VirtualRoutePoint; finish?: VirtualRoutePoint }>>({});

  useEffect(() => {
    return subscribeRacePublishedCourses(race.id, (courses) => {
      setRouteEndsByDistance(Object.fromEntries(courses.map((c) => [c.distanceLabel, resolveVirtualRouteEnds(c)])));
    });
  }, [race.id]);

  const readsByBib = useMemo(() => {
    const map = new Map<string, ChipRead[]>();
    for (const read of chipReads) {
      const key = read.bibNumber.trim().toUpperCase();
      const list = map.get(key) || [];
      list.push(read);
      map.set(key, list);
    }
    return map;
  }, [chipReads]);

  const virtualStartedCount = proofs.filter((p) => p.raceId === race.id && Boolean(p.startTimestamp) && p.status !== 'rejected').length;

  const reviewFor = (runner: RunnerProfile, proof?: VirtualProofSubmission) =>
    buildVirtualReviewFlags(
      race,
      runner.distance,
      proof,
      readsByBib.get(runner.bibNumber.trim().toUpperCase()) || [],
      routeEndsByDistance[runner.distance],
    );

  const proofByUid = useMemo(() => {
    const map = new Map<string, VirtualProofSubmission>();
    for (const p of proofs) {
      map.set(p.uid, p);
    }
    return map;
  }, [proofs]);

  const metrics = useMemo(() => {
    let submitted = 0;
    let verified = 0;
    let rejected = 0;
    for (const p of proofs) {
      if (p.status === 'submitted') submitted += 1;
      else if (p.status === 'verified') verified += 1;
      else if (p.status === 'rejected') rejected += 1;
    }
    return {
      registered: runners.length,
      submitted,
      verified,
      rejected,
      totalWithTime: submitted + verified,
    };
  }, [proofs, runners.length]);

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = runners.map((runner) => ({
      runner,
      proof: proofByUid.get(runner.uid),
    }));
    return list
      .filter(({ runner, proof }) => {
        if (filter === 'submitted' && proof?.status !== 'submitted') return false;
        if (filter === 'verified' && proof?.status !== 'verified') return false;
        if (filter === 'rejected' && proof?.status !== 'rejected') return false;
        if (filter === 'missing' && proof && proof.status !== 'draft') return false;
        if (!q) return true;
        return (
          runner.fullName.toLowerCase().includes(q) ||
          runner.bibNumber.toLowerCase().includes(q) ||
          runner.distance.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        const rankOrder = (p?: VirtualProofSubmission) =>
          p?.status === 'submitted' ? 0 : p?.status === 'verified' ? 1 : p?.status === 'rejected' ? 2 : 3;
        const diff = rankOrder(a.proof) - rankOrder(b.proof);
        if (diff !== 0) return diff;
        return (a.proof?.officialSeconds ?? Infinity) - (b.proof?.officialSeconds ?? Infinity);
      });
  }, [runners, proofByUid, filter, search]);

  const handleVerifyProof = async (proof: VirtualProofSubmission) => {
    if (!canVerify || busyId) return;
    const calc = computeVirtualOfficialTime(proof.startTimestamp, proof.finishTimestamp, race.date);
    if (!calc.ok || !calc.officialTime || calc.officialSeconds === undefined) {
      notify({ title: 'Cannot verify proof', message: calc.error || 'Invalid timestamps.', tone: 'error' });
      return;
    }
    setBusyId(proof.id);
    try {
      const now = new Date().toISOString();
      await updateDoc(doc(db, 'virtualProofs', proof.id), {
        status: 'verified',
        officialTime: calc.officialTime,
        officialSeconds: calc.officialSeconds,
        reviewedAt: now,
        reviewedBy: actorUid,
        reviewNote: '',
        updatedAt: now,
      });
      notify({ title: `Verified Bib #${proof.bibNumber}`, message: `Official time: ${calc.officialTime}`, tone: 'success' });
    } catch (err: unknown) {
      notify({
        title: 'Verification failed',
        message: err instanceof Error ? err.message : 'Unable to verify proof.',
        tone: 'error',
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleConfirmReject = async () => {
    if (!rejectTarget || !canVerify || busyId) return;
    setBusyId(rejectTarget.id);
    try {
      const now = new Date().toISOString();
      await updateDoc(doc(db, 'virtualProofs', rejectTarget.id), {
        status: 'rejected',
        reviewedAt: now,
        reviewedBy: actorUid,
        reviewNote: rejectReason.trim() || 'Please retake clear Start and Finish photos with visible timestamps.',
        updatedAt: now,
      });
      notify({ title: `Requested resubmission for Bib #${rejectTarget.bibNumber}`, tone: 'success' });
      setRejectTarget(null);
      setRejectReason('');
    } catch (err: unknown) {
      notify({
        title: 'Update failed',
        message: err instanceof Error ? err.message : 'Unable to update proof.',
        tone: 'error',
      });
    } finally {
      setBusyId(null);
    }
  };

  const handlePublishResults = async () => {
    if (!canPublish || publishing) return;
    setPublishing(true);
    try {
      const results = buildVirtualRaceResults(race, runners, proofs, { includeUnverifiedSubmitted: true, chipReads });
      const now = new Date().toISOString();
      const snapshot = {
        ...buildPublicLiveResultsSnapshot({
        race,
        runnerProfiles: runners,
        chipReads: [],
        results,
        completed: Boolean(race.completedAt),
        canPublishTiming: true,
        updatedAt: now,
      }),
        // Virtual runners start with their own Start photo, not a timing mat.
        totalStarted: virtualStartedCount,
      };
      await setDoc(doc(db, 'liveResults', race.id), snapshot);
      notify({
        title: 'Virtual results published',
        message: `${snapshot.totalFinished} official virtual ${snapshot.totalFinished === 1 ? 'finisher' : 'finishers'} published to the leaderboard.`,
        tone: 'success',
      });
    } catch (err: unknown) {
      notify({
        title: 'Publish failed',
        message: err instanceof Error ? err.message : 'Could not publish virtual results.',
        tone: 'error',
      });
    } finally {
      setPublishing(false);
    }
  };

  const handleFinishVirtualRace = async () => {
    if (!canFinishRace || completing || race.completedAt) return;
    const confirmed = await confirm({
      title: 'Complete this Virtual Race?',
      message: 'This publishes the final official virtual results, closes registration, and locks further proof uploads.',
      confirmLabel: 'Complete Virtual Race',
      cancelLabel: 'Cancel',
    });
    if (!confirmed) return;
    setCompleting(true);
    try {
      const results = buildVirtualRaceResults(race, runners, proofs, { includeUnverifiedSubmitted: true, chipReads });
      const completedAt = new Date().toISOString();
      const snapshot = {
        ...buildPublicLiveResultsSnapshot({
        race,
        runnerProfiles: runners,
        chipReads: [],
        results,
        completed: true,
        canPublishTiming: true,
        updatedAt: completedAt,
      }),
        // Virtual runners start with their own Start photo, not a timing mat.
        totalStarted: virtualStartedCount,
      };
      const batch = writeBatch(db);
      batch.update(doc(db, 'races', race.id), {
        completedAt,
        registrationOpen: false,
      });
      batch.set(doc(db, 'liveResults', race.id), snapshot);
      await batch.commit();
      notify({
        title: 'Virtual race completed',
        message: 'Official virtual results are now finalized.',
        tone: 'success',
      });
    } catch (err: unknown) {
      notify({
        title: 'Completion failed',
        message: err instanceof Error ? err.message : 'Could not complete virtual race.',
        tone: 'error',
      });
    } finally {
      setCompleting(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Header banner explaining Virtual Mode */}
      <div className="rounded-2xl border border-emerald-500/30 bg-emerald-500/5 p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="space-y-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-600 px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-wider text-white">
              <Camera className="w-3 h-3" aria-hidden="true" /> Virtual Race
            </span>
            <span className="text-xs font-semibold text-[var(--text-secondary)]">
              No timing hardware required
            </span>
          </div>
          <h3 className="text-base font-semibold font-display uppercase tracking-tight text-[var(--text-primary)]">
            Virtual Run Proof Submissions
          </h3>
          <p className="text-xs text-[var(--text-secondary)] max-w-2xl">
            Runners upload timestamped Start and Finish photos from their race pass. RacePulse identifies both timestamps and computes their official time automatically.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {canPublish && (
            <button
              type="button"
              disabled={publishing}
              onClick={handlePublishResults}
              className="min-h-11 rounded-xl bg-red-600 hover:bg-red-700 px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-white transition flex items-center gap-2 disabled:opacity-50"
            >
              {publishing ? (
                <RefreshCw className="w-4 h-4 animate-spin" aria-hidden="true" />
              ) : (
                <Send className="w-4 h-4" aria-hidden="true" />
              )}
              Publish Results
            </button>
          )}
          {canFinishRace && !race.completedAt && (
            <button
              type="button"
              disabled={completing}
              onClick={handleFinishVirtualRace}
              className="min-h-11 rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] hover:border-emerald-500/50 hover:text-emerald-700 dark:hover:text-emerald-400 px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-[var(--text-primary)] transition flex items-center gap-2 disabled:opacity-50"
            >
              {completing ? (
                <RefreshCw className="w-4 h-4 animate-spin" aria-hidden="true" />
              ) : (
                <Trophy className="w-4 h-4" aria-hidden="true" />
              )}
              Complete Race
            </button>
          )}
        </div>
      </div>

      {/* Summary metrics */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <div className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] p-3">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-secondary)]">Registered</p>
          <p className="mt-1 font-mono text-xl font-semibold text-[var(--text-primary)] tabular-nums">{metrics.registered}</p>
        </div>
        <div className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] p-3">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-secondary)]">Pending Review</p>
          <p className="mt-1 font-mono text-xl font-semibold text-sky-700 dark:text-sky-400 tabular-nums">{metrics.submitted}</p>
        </div>
        <div className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] p-3">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-secondary)]">Verified Official</p>
          <p className="mt-1 font-mono text-xl font-semibold text-emerald-700 dark:text-emerald-400 tabular-nums">{metrics.verified}</p>
        </div>
        <div className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] p-3">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-secondary)]">Rejected</p>
          <p className="mt-1 font-mono text-xl font-semibold text-red-700 dark:text-red-400 tabular-nums">{metrics.rejected}</p>
        </div>
      </div>

      {/* Search & Filter */}
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
        <div className="flex flex-wrap gap-1.5">
          {([
            ['all', `All (${runners.length})`],
            ['submitted', `Pending (${metrics.submitted})`],
            ['verified', `Verified (${metrics.verified})`],
            ['rejected', `Rejected (${metrics.rejected})`],
            ['missing', 'No Proof Yet'],
          ] as const).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setFilter(key)}
              className={`min-h-10 rounded-xl px-3 py-1.5 text-xs font-semibold transition border ${
                filter === key
                  ? 'border-red-600 bg-red-600 text-white'
                  : 'border-[var(--border-default)] bg-[var(--surface-card)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="relative sm:w-64">
          <Search className="w-4 h-4 text-[var(--text-secondary)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" aria-hidden="true" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search runner or bib..."
            className="w-full min-h-10 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] pl-9 pr-3 text-xs text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-red-500/50"
          />
        </div>
      </div>

      {/* Submissions list */}
      {rows.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-[var(--border-default)] bg-[var(--surface-card)] p-8 text-center">
          <Camera className="w-7 h-7 text-[var(--text-secondary)] mx-auto" aria-hidden="true" />
          <p className="mt-2 text-sm font-semibold text-[var(--text-primary)]">No runners match this filter</p>
          <p className="mt-1 text-xs text-[var(--text-secondary)]">
            As registered runners upload their Start and Finish photos, their proof cards will appear here in real time.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {rows.map(({ runner, proof }) => {
            const calc = proof
              ? computeVirtualOfficialTime(proof.startTimestamp, proof.finishTimestamp, race.date)
              : null;
            const review = reviewFor(runner, proof);
            return (
              <div
                key={`${runner.uid}_${runner.bibNumber}`}
                className="rounded-2xl border border-[var(--border-default)] bg-[var(--surface-card)] p-4 space-y-3"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-mono text-xs font-semibold px-2 py-0.5 rounded-md bg-red-600/10 text-red-700 dark:text-red-400">
                        #{runner.bibNumber}
                      </span>
                      <span className="text-sm font-semibold text-[var(--text-primary)]">
                        {runner.fullName}
                      </span>
                      <span className="text-xs font-semibold text-[var(--text-secondary)]">
                        {runner.distance}
                      </span>
                    </div>
                    {proof?.officialTime ? (
                      <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[var(--text-secondary)]">
                        <span className="font-mono font-semibold text-red-700 dark:text-red-400 tabular-nums">
                          Official Time: {proof.officialTime}
                        </span>
                        {proof.startTimestamp && (
                          <span className="font-mono tabular-nums">
                            Start: {formatVirtualTimestampWatermark(proof.startTimestamp)}
                          </span>
                        )}
                        {proof.finishTimestamp && (
                          <span className="font-mono tabular-nums">
                            Finish: {formatVirtualTimestampWatermark(proof.finishTimestamp)}
                          </span>
                        )}
                      </div>
                    ) : (
                      <p className="mt-1 text-xs text-[var(--text-secondary)]">
                        {proof?.startPhoto
                          ? 'Start photo uploaded. Waiting for Finish photo.'
                          : 'Waiting for runner to upload Start and Finish proof photos.'}
                      </p>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {proof?.status === 'verified' ? (
                      <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/35 bg-emerald-500/10 px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wide text-emerald-700 dark:text-emerald-300">
                        <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" /> Verified
                      </span>
                    ) : proof?.status === 'submitted' ? (
                      <span className="inline-flex items-center gap-1 rounded-full border border-sky-500/35 bg-sky-500/10 px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wide text-sky-700 dark:text-sky-300">
                        <Clock className="w-3.5 h-3.5" aria-hidden="true" /> Submitted
                      </span>
                    ) : proof?.status === 'rejected' ? (
                      <span className="inline-flex items-center gap-1 rounded-full border border-red-500/35 bg-red-500/10 px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wide text-red-700 dark:text-red-300">
                        <AlertTriangle className="w-3.5 h-3.5" aria-hidden="true" /> Rejected
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 rounded-full border border-[var(--border-default)] bg-[var(--surface-inset)] px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wide text-[var(--text-secondary)]">
                        Pending Proof
                      </span>
                    )}

                    {canVerify && proof && calc?.ok && proof.status !== 'verified' && (
                      <button
                        type="button"
                        disabled={busyId === proof.id}
                        onClick={() => handleVerifyProof(proof)}
                        className="min-h-10 rounded-xl bg-emerald-600 hover:bg-emerald-700 px-3 py-1.5 text-xs font-semibold uppercase tracking-wider text-white transition flex items-center gap-1.5 disabled:opacity-50"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                        Verify
                      </button>
                    )}

                    {canVerify && proof && (proof.startPhoto || proof.finishPhoto) && proof.status !== 'rejected' && (
                      <button
                        type="button"
                        disabled={busyId === proof.id}
                        onClick={() => {
                          setRejectTarget(proof);
                          setRejectReason(proof.reviewNote || '');
                        }}
                        className="min-h-10 rounded-xl border border-red-500/35 bg-red-500/10 hover:bg-red-500/20 px-3 py-1.5 text-xs font-semibold uppercase tracking-wider text-red-700 dark:text-red-300 transition flex items-center gap-1.5 disabled:opacity-50"
                      >
                        <XCircle className="w-3.5 h-3.5" aria-hidden="true" />
                        Reject
                      </button>
                    )}
                  </div>
                </div>

                {(proof?.startPhoto || proof?.finishPhoto) && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-[var(--border-subtle)]">
                    {/* Start photo preview */}
                    <div className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] p-2.5 space-y-2">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-semibold uppercase tracking-wider text-emerald-700 dark:text-emerald-400 flex items-center gap-1">
                          <Flag className="w-3.5 h-3.5" aria-hidden="true" /> Start Photo
                        </span>
                        {proof.startPhoto && (
                          <span className="text-[11px] text-[var(--text-secondary)]">
                            {proof.startPhoto.captureSource === 'camera' ? 'Camera' : 'Upload'}
                          </span>
                        )}
                      </div>
                      {proof.startPhoto ? (
                        <>
                          <button
                            type="button"
                            onClick={() =>
                              setLightbox({
                                title: `${runner.fullName} (#${runner.bibNumber}) - Start Photo`,
                                photo: proof.startPhoto!,
                              })
                            }
                            className="group relative block w-full overflow-hidden rounded-lg bg-black aspect-[4/3]"
                          >
                            <img
                              src={proof.startPhoto.url}
                              alt={`${runner.fullName} start proof`}
                              className="w-full h-full object-cover"
                            />
                            <span className="absolute top-2 right-2 rounded-full bg-black/70 p-1.5 text-white">
                              <Maximize2 className="w-3.5 h-3.5" aria-hidden="true" />
                            </span>
                          </button>
                          <p className="text-[11px] font-mono font-semibold text-[var(--text-primary)] tabular-nums">
                            {proof.startPhoto.stampedText}
                          </p>
                          <PhotoLocationBadge status={review.startLocation.status} distanceM={review.startLocation.distanceM} pointLabel="Start" />
                        </>
                      ) : (
                        <p className="text-xs text-[var(--text-secondary)] py-6 text-center">Not uploaded yet</p>
                      )}
                    </div>

                    {/* Finish photo preview */}
                    <div className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] p-2.5 space-y-2">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-semibold uppercase tracking-wider text-red-700 dark:text-red-400 flex items-center gap-1">
                          <Flag className="w-3.5 h-3.5" aria-hidden="true" /> Finish Photo
                        </span>
                        {proof.finishPhoto && (
                          <span className="text-[11px] text-[var(--text-secondary)]">
                            {proof.finishPhoto.captureSource === 'camera' ? 'Camera' : 'Upload'}
                          </span>
                        )}
                      </div>
                      {proof.finishPhoto ? (
                        <>
                          <button
                            type="button"
                            onClick={() =>
                              setLightbox({
                                title: `${runner.fullName} (#${runner.bibNumber}) - Finish Photo`,
                                photo: proof.finishPhoto!,
                              })
                            }
                            className="group relative block w-full overflow-hidden rounded-lg bg-black aspect-[4/3]"
                          >
                            <img
                              src={proof.finishPhoto.url}
                              alt={`${runner.fullName} finish proof`}
                              className="w-full h-full object-cover"
                            />
                            <span className="absolute top-2 right-2 rounded-full bg-black/70 p-1.5 text-white">
                              <Maximize2 className="w-3.5 h-3.5" aria-hidden="true" />
                            </span>
                          </button>
                          <p className="text-[11px] font-mono font-semibold text-[var(--text-primary)] tabular-nums">
                            {proof.finishPhoto.stampedText}
                          </p>
                          <PhotoLocationBadge status={review.finishLocation.status} distanceM={review.finishLocation.distanceM} pointLabel="Finish" />
                        </>
                      ) : (
                        <p className="text-xs text-[var(--text-secondary)] py-6 text-center">Not uploaded yet</p>
                      )}
                    </div>
                  </div>
                )}

                {proof?.startPhoto && review.checkpoints.length > 0 && (
                  <div className="pt-2 border-t border-[var(--border-subtle)] space-y-2">
                    <p className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)] flex items-center gap-1.5">
                      <Navigation className="w-3.5 h-3.5 text-red-700 dark:text-red-400" aria-hidden="true" />
                      GPS checkpoints {review.checkpoints.filter((cp) => cp.passedAt).length}/{review.checkpoints.length}
                    </p>
                    <div className="flex flex-wrap gap-1.5">
                      {review.checkpoints.map((cp) => (
                        <span
                          key={cp.checkpointId}
                          className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-semibold ${
                            cp.passedAt
                              ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                              : cp.mandatory
                                ? 'border-amber-500/35 bg-amber-500/10 text-amber-800 dark:text-amber-300'
                                : 'border-[var(--border-default)] bg-[var(--surface-inset)] text-[var(--text-secondary)]'
                          }`}
                        >
                          {cp.passedAt ? <CheckCircle2 className="w-3 h-3" aria-hidden="true" /> : <Circle className="w-3 h-3" aria-hidden="true" />}
                          {cp.label}
                          <span className="font-mono tabular-nums font-normal">
                            {cp.passedAt ? formatVirtualTimestampWatermark(cp.passedAt).slice(11, 19) : cp.mandatory ? 'Missed' : 'Optional'}
                          </span>
                        </span>
                      ))}
                    </div>
                  </div>
                )}

                {proof?.finishPhoto && review.needsAttention && proof.status !== 'verified' && (
                  <p className="text-xs text-amber-800 dark:text-amber-300 flex items-start gap-1.5">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" aria-hidden="true" />
                    Check before verifying:{' '}
                    {[
                      review.missedMandatory.length ? `missed ${review.missedMandatory.map((cp) => cp.label).join(', ')}` : '',
                      typeof proof.startPhoto?.latitude !== 'number' ? 'Start photo missing GPS' : '',
                      typeof proof.finishPhoto?.latitude !== 'number' ? 'Finish photo missing GPS' : '',
                    ].filter(Boolean).join('; ')}.
                  </p>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Reject modal */}
      {rejectTarget && (
        <DialogSurface
          titleId="virtual-proof-reject-title"
          onRequestClose={() => setRejectTarget(null)}
          maxWidthCss="28rem"
        >
          <div className="space-y-4">
            <div className="flex items-center justify-between gap-2">
              <h3 id="virtual-proof-reject-title" className="text-sm font-semibold uppercase tracking-wide text-[var(--text-primary)]">
                Request Proof Resubmission
              </h3>
              <button
                type="button"
                onClick={() => setRejectTarget(null)}
                aria-label="Close"
                className="min-h-10 min-w-10 rounded-xl border border-[var(--border-default)] flex items-center justify-center text-[var(--text-secondary)]"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>
            <p className="text-xs text-[var(--text-secondary)]">
              Explain what {rejectTarget.runnerName} (#{rejectTarget.bibNumber}) needs to fix before resubmitting.
            </p>
            <textarea
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              rows={3}
              maxLength={300}
              placeholder="Example: Start photo is blurry or race bib is not visible."
              className="w-full rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] p-3 text-xs text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-red-500/50"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setRejectTarget(null)}
                className="min-h-11 rounded-xl border border-[var(--border-default)] px-4 text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busyId === rejectTarget.id}
                onClick={handleConfirmReject}
                className="min-h-11 rounded-xl bg-red-600 hover:bg-red-700 px-4 text-xs font-semibold uppercase tracking-wider text-white disabled:opacity-50"
              >
                Send Note
              </button>
            </div>
          </div>
        </DialogSurface>
      )}

      {/* Photo lightbox */}
      {lightbox && (
        <DialogSurface
          titleId="virtual-review-lightbox-title"
          onRequestClose={() => setLightbox(null)}
          maxWidthCss="42rem"
        >
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h3 id="virtual-review-lightbox-title" className="text-sm font-semibold text-[var(--text-primary)]">
                  {lightbox.title}
                </h3>
                <p className="text-xs font-mono text-[var(--text-secondary)]">{lightbox.photo.stampedText}</p>
              </div>
              <button
                type="button"
                onClick={() => setLightbox(null)}
                aria-label="Close photo"
                className="min-h-10 min-w-10 rounded-xl border border-[var(--border-default)] flex items-center justify-center text-[var(--text-secondary)]"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>
            <img
              src={lightbox.photo.url}
              alt={lightbox.title}
              className="w-full max-h-[70vh] object-contain rounded-xl border border-[var(--border-default)] bg-black"
            />
          </div>
        </DialogSurface>
      )}
    </div>
  );
}
