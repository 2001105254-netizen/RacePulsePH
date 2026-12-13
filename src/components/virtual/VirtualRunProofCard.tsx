import React, { useEffect, useMemo, useState } from 'react';
import { collection, doc, onSnapshot, query, setDoc, where } from 'firebase/firestore';
import { getDownloadURL, ref as storageRef, uploadBytes } from 'firebase/storage';
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  Circle,
  Clock,
  Flag,
  MapPin,
  Maximize2,
  Navigation,
  RefreshCw,
  Send,
  ShieldCheck,
  X,
} from 'lucide-react';
import { auth, db } from '../../firebase';
import { storage } from '../../firebaseStorage';
import { ChipRead, Race, RunnerProfile, VirtualProofPhoto, VirtualProofSubmission } from '../../types';
import {
  buildVirtualReviewFlags,
  computeVirtualOfficialTime,
  formatVirtualTimestampWatermark,
  getVirtualRaceDayState,
  resolveVirtualRouteEnds,
  virtualProofDocId,
  type VirtualPhotoLocationStatus,
} from '../../lib/virtualRace';
import { subscribeRacePublishedCourses } from '../../lib/routes/routeStore';
import type { PublishedRaceRoute } from '../../lib/routes/types';
import { runnerEntryCategory } from '../../lib/raceEntry';
import DialogSurface from '../ui/DialogSurface';
import VirtualProofCameraModal, { type VirtualCameraCaptureResult } from './VirtualProofCameraModal';

interface VirtualRunProofCardProps {
  race: Race;
  runnerProfile: RunnerProfile;
  onProofChange?: (proof: VirtualProofSubmission | null) => void;
}

export default function VirtualRunProofCard({
  race,
  runnerProfile,
  onProofChange,
}: VirtualRunProofCardProps) {
  const actorUid = auth.currentUser?.uid || runnerProfile.uid;
  const proofId = virtualProofDocId(actorUid, race.id);

  const [proof, setProof] = useState<VirtualProofSubmission | null>(null);
  const [loading, setLoading] = useState(true);
  const [activeCameraStage, setActiveCameraStage] = useState<'start' | 'finish' | null>(null);
  const [lightboxPhoto, setLightboxPhoto] = useState<{ label: string; photo: VirtualProofPhoto } | null>(null);
  const [busyAction, setBusyAction] = useState<'saving' | 'submitting' | null>(null);
  const [error, setError] = useState('');
  const [course, setCourse] = useState<PublishedRaceRoute | null>(null);
  const [gpsReads, setGpsReads] = useState<ChipRead[]>([]);

  // The organizer's published course for this runner's distance (route,
  // Start/Finish points and GPS checkpoint markers).
  useEffect(() => {
    return subscribeRacePublishedCourses(race.id, (courses) => {
      setCourse(courses.find((c) => c.distanceLabel === runnerProfile.distance) || null);
    });
  }, [race.id, runnerProfile.distance]);

  // GPS checkpoint pings the server accepted for this runner's bib.
  useEffect(() => {
    const q = query(
      collection(db, 'chipReads'),
      where('raceId', '==', race.id),
      where('bibNumber', '==', runnerProfile.bibNumber),
    );
    return onSnapshot(
      q,
      (snap) => setGpsReads(snap.docs.map((d) => ({ ...(d.data() as ChipRead), id: d.id }))),
      (err) => console.warn('Virtual checkpoint listener failed:', err.message),
    );
  }, [race.id, runnerProfile.bibNumber]);

  useEffect(() => {
    setLoading(true);
    const ref = doc(db, 'virtualProofs', proofId);
    const unsub = onSnapshot(
      ref,
      (snap) => {
        const next = snap.exists() ? ({ ...(snap.data() as VirtualProofSubmission), id: snap.id }) : null;
        setProof(next);
        onProofChange?.(next);
        setLoading(false);
      },
      (err) => {
        console.warn('Virtual proof listener failed:', err.message);
        setLoading(false);
      },
    );
    return () => unsub();
  }, [proofId]);

  const computedTime = useMemo(
    () => computeVirtualOfficialTime(proof?.startPhoto?.capturedAt, proof?.finishPhoto?.capturedAt, race.date),
    [proof?.startPhoto?.capturedAt, proof?.finishPhoto?.capturedAt, race.date],
  );

  const dayState = useMemo(() => getVirtualRaceDayState(race.date), [race.date]);
  const isLocked = proof?.status === 'verified' || Boolean(race.completedAt) || dayState !== 'active';

  const routeEnds = useMemo(() => resolveVirtualRouteEnds(course), [course]);
  const review = useMemo(
    () => buildVirtualReviewFlags(race, runnerProfile.distance, proof || undefined, gpsReads, routeEnds),
    [race, runnerProfile.distance, proof, gpsReads, routeEnds],
  );

  const handleStartGpsTracking = () => {
    if (!course) return;
    window.dispatchEvent(new CustomEvent('racepulse:start-course-run', {
      detail: {
        raceId: race.id,
        distanceId: course.distanceId,
        label: `${race.name} · ${course.distanceLabel}`,
        publicationId: course.id,
      },
    }));
  };

  const handlePhotoCaptured = async (
    stage: 'start' | 'finish',
    capture: VirtualCameraCaptureResult,
  ) => {
    setBusyAction('saving');
    setError('');
    try {
      const fileName = `${stage}-${Date.now()}.jpg`;
      const path = `virtual-proofs/${actorUid}/${race.id}/${fileName}`;
      const fileRef = storageRef(storage, path);
      await uploadBytes(fileRef, capture.blob, {
        contentType: 'image/jpeg',
        cacheControl: 'public, max-age=31536000',
      });
      const url = await getDownloadURL(fileRef);

      const nextPhoto: VirtualProofPhoto = {
        url,
        capturedAt: capture.capturedAt,
        captureSource: capture.captureSource,
        stampedText: capture.stampedText,
        ...(typeof capture.latitude === 'number' && typeof capture.longitude === 'number'
          ? { latitude: capture.latitude, longitude: capture.longitude }
          : {}),
      };

      const nextStartPhoto = stage === 'start' ? nextPhoto : proof?.startPhoto;
      const nextFinishPhoto = stage === 'finish' ? nextPhoto : proof?.finishPhoto;
      const calc = computeVirtualOfficialTime(
        nextStartPhoto?.capturedAt,
        nextFinishPhoto?.capturedAt,
        race.date,
      );
      const now = new Date().toISOString();

      const nextDoc: VirtualProofSubmission = {
        id: proofId,
        raceId: race.id,
        uid: actorUid,
        bibNumber: runnerProfile.bibNumber,
        runnerName: runnerProfile.fullName,
        distance: runnerProfile.distance,
        entryCategory: runnerEntryCategory(runnerProfile),
        ...(nextStartPhoto ? { startPhoto: nextStartPhoto, startTimestamp: nextStartPhoto.capturedAt } : {}),
        ...(nextFinishPhoto ? { finishPhoto: nextFinishPhoto, finishTimestamp: nextFinishPhoto.capturedAt } : {}),
        ...(calc.ok && calc.officialSeconds !== undefined && calc.officialTime
          ? {
              officialSeconds: calc.officialSeconds,
              officialTime: calc.officialTime,
            }
          : {}),
        // Automatically mark as submitted once both Start and Finish photos have a valid elapsed time,
        // or keep as draft while waiting for the second photo.
        status: calc.ok ? 'submitted' : 'draft',
        ...(calc.ok ? { submittedAt: now } : {}),
        createdAt: proof?.createdAt || now,
        updatedAt: now,
      };

      await setDoc(doc(db, 'virtualProofs', proofId), nextDoc);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to upload virtual proof photo.');
      throw err;
    } finally {
      setBusyAction(null);
    }
  };

  const handleResubmitOfficialProof = async () => {
    if (!proof || !computedTime.ok || !computedTime.officialTime || computedTime.officialSeconds === undefined) {
      setError(computedTime.error || 'Capture valid Start and Finish photos first.');
      return;
    }
    setBusyAction('submitting');
    setError('');
    try {
      const now = new Date().toISOString();
      const nextDoc: VirtualProofSubmission = {
        ...proof,
        id: proofId,
        startTimestamp: computedTime.startTimestamp,
        finishTimestamp: computedTime.finishTimestamp,
        officialSeconds: computedTime.officialSeconds,
        officialTime: computedTime.officialTime,
        status: 'submitted',
        submittedAt: now,
        updatedAt: now,
      };
      await setDoc(doc(db, 'virtualProofs', proofId), nextDoc);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to submit official run proof.');
    } finally {
      setBusyAction(null);
    }
  };

  const statusPill = useMemo(() => {
    if (!proof) {
      return {
        label: 'Proof Required',
        className: 'border-amber-500/35 bg-amber-500/10 text-amber-700 dark:text-amber-300',
      };
    }
    if (proof.status === 'verified') {
      return {
        label: 'Verified Official Time',
        className: 'border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
      };
    }
    if (proof.status === 'rejected') {
      return {
        label: 'Resubmission Requested',
        className: 'border-red-500/35 bg-red-500/10 text-red-700 dark:text-red-300',
      };
    }
    if (proof.status === 'submitted') {
      return {
        label: 'Official Time Recorded',
        className: 'border-sky-500/35 bg-sky-500/10 text-sky-700 dark:text-sky-300',
      };
    }
    return {
      label: 'In Progress',
      className: 'border-amber-500/35 bg-amber-500/10 text-amber-700 dark:text-amber-300',
    };
  }, [proof]);

  return (
    <div className="rounded-2xl border border-[var(--border-default)] bg-[var(--surface-card)] p-4 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <Camera className="w-4 h-4 text-red-600 dark:text-red-400 shrink-0" aria-hidden="true" />
            <h4 className="text-sm font-semibold font-display uppercase tracking-tight text-[var(--text-primary)]">
              Virtual Run Proof
            </h4>
          </div>
          <p className="text-xs text-[var(--text-secondary)] mt-1 leading-relaxed">
            Valid on <strong className="text-[var(--text-primary)]">{race.date}</strong> only. No gun start or finish line: turn on GPS and use the in-app camera for your Start and Finish photos anytime today.
          </p>
        </div>
        <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wide shrink-0 ${statusPill.className}`}>
          {proof?.status === 'verified' ? (
            <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />
          ) : (
            <Clock className="w-3.5 h-3.5" aria-hidden="true" />
          )}
          {statusPill.label}
        </span>
      </div>

      <div className={`rounded-xl border px-3 py-2 text-xs flex items-center justify-between gap-2 ${
        dayState === 'active'
          ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
          : dayState === 'before'
            ? 'border-amber-500/30 bg-amber-500/10 text-amber-800 dark:text-amber-300'
            : 'border-red-500/30 bg-red-500/10 text-red-700 dark:text-red-300'
      }`}>
        <span className="font-semibold uppercase tracking-wide">
          {dayState === 'active'
            ? 'Virtual Race Day Open'
            : dayState === 'before'
              ? 'Opens on Race Day'
              : 'Race Day Ended'}
        </span>
        <span className="font-mono font-semibold tabular-nums">
          {race.date} (PHT)
        </span>
      </div>

      {proof?.status === 'rejected' && proof.reviewNote && (
        <div className="rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2.5 text-xs text-red-700 dark:text-red-300 flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
          <div>
            <p className="font-semibold uppercase tracking-wide">Organizer Note</p>
            <p className="mt-0.5">{proof.reviewNote}</p>
          </div>
        </div>
      )}

      {loading ? (
        <div className="flex items-center gap-2 py-4 text-xs text-[var(--text-secondary)]">
          <RefreshCw className="w-4 h-4 animate-spin" aria-hidden="true" />
          <span>Loading your virtual proof...</span>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {/* Step 1: Start Photo */}
            <div className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] p-3 flex flex-col justify-between gap-3">
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold uppercase tracking-wider text-emerald-700 dark:text-emerald-400 flex items-center gap-1.5">
                    <Flag className="w-3.5 h-3.5" aria-hidden="true" />
                    1. Start Photo
                  </span>
                  {proof?.startPhoto && (
                    <span className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-400 flex items-center gap-1">
                      <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                      Captured
                    </span>
                  )}
                </div>

                {proof?.startPhoto ? (
                  <div className="space-y-2">
                    <button
                      type="button"
                      onClick={() => setLightboxPhoto({ label: 'Start Proof Photo', photo: proof.startPhoto! })}
                      className="group relative block w-full overflow-hidden rounded-lg border border-[var(--border-default)] bg-black aspect-[4/3]"
                    >
                      <img
                        src={proof.startPhoto.url}
                        alt="Start run proof"
                        className="w-full h-full object-cover"
                      />
                      <span className="absolute top-2 right-2 rounded-full bg-black/70 p-1.5 text-white opacity-90 group-hover:opacity-100">
                        <Maximize2 className="w-3.5 h-3.5" aria-hidden="true" />
                      </span>
                    </button>
                    <p className="text-[11px] font-mono font-semibold text-[var(--text-primary)] tabular-nums">
                      {proof.startPhoto.stampedText || formatVirtualTimestampWatermark(proof.startPhoto.capturedAt)}
                    </p>
                    <p className="text-[11px] text-[var(--text-secondary)]">
                      {proof.startPhoto.captureSource === 'camera' ? 'Captured with RacePulse Camera' : 'Uploaded photo'}
                    </p>
                    <PhotoLocationBadge status={review.startLocation.status} distanceM={review.startLocation.distanceM} pointLabel="Start" />
                  </div>
                ) : (
                  <p className="text-xs text-[var(--text-secondary)] py-4">
                    Take a photo at your starting point with your bib or running gear to stamp your Start Time.
                  </p>
                )}
              </div>

              {!isLocked && (
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => setActiveCameraStage('start')}
                  className="w-full min-h-11 rounded-xl bg-emerald-600 hover:bg-emerald-700 px-3 py-2 text-xs font-semibold uppercase tracking-wider text-white transition flex items-center justify-center gap-2 disabled:opacity-50"
                >
                  <Camera className="w-4 h-4" aria-hidden="true" />
                  {proof?.startPhoto ? 'Retake Start Photo' : 'Take Start Photo'}
                </button>
              )}
            </div>

            {/* Step 2: Finish Photo */}
            <div className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] p-3 flex flex-col justify-between gap-3">
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold uppercase tracking-wider text-red-700 dark:text-red-400 flex items-center gap-1.5">
                    <Flag className="w-3.5 h-3.5" aria-hidden="true" />
                    2. Finish Photo
                  </span>
                  {proof?.finishPhoto && (
                    <span className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-400 flex items-center gap-1">
                      <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                      Captured
                    </span>
                  )}
                </div>

                {proof?.finishPhoto ? (
                  <div className="space-y-2">
                    <button
                      type="button"
                      onClick={() => setLightboxPhoto({ label: 'Finish Proof Photo', photo: proof.finishPhoto! })}
                      className="group relative block w-full overflow-hidden rounded-lg border border-[var(--border-default)] bg-black aspect-[4/3]"
                    >
                      <img
                        src={proof.finishPhoto.url}
                        alt="Finish run proof"
                        className="w-full h-full object-cover"
                      />
                      <span className="absolute top-2 right-2 rounded-full bg-black/70 p-1.5 text-white opacity-90 group-hover:opacity-100">
                        <Maximize2 className="w-3.5 h-3.5" aria-hidden="true" />
                      </span>
                    </button>
                    <p className="text-[11px] font-mono font-semibold text-[var(--text-primary)] tabular-nums">
                      {proof.finishPhoto.stampedText || formatVirtualTimestampWatermark(proof.finishPhoto.capturedAt)}
                    </p>
                    <p className="text-[11px] text-[var(--text-secondary)]">
                      {proof.finishPhoto.captureSource === 'camera' ? 'Captured with RacePulse Camera' : 'Uploaded photo'}
                    </p>
                    <PhotoLocationBadge status={review.finishLocation.status} distanceM={review.finishLocation.distanceM} pointLabel="Finish" />
                  </div>
                ) : (
                  <p className="text-xs text-[var(--text-secondary)] py-4">
                    When you finish your distance, take your Finish photo so RacePulse can stamp your Finish Time.
                  </p>
                )}
              </div>

              {!isLocked && (
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => setActiveCameraStage('finish')}
                  className="w-full min-h-11 rounded-xl bg-red-600 hover:bg-red-700 px-3 py-2 text-xs font-semibold uppercase tracking-wider text-white transition flex items-center justify-center gap-2 disabled:opacity-50"
                >
                  <Camera className="w-4 h-4" aria-hidden="true" />
                  {proof?.finishPhoto ? 'Retake Finish Photo' : 'Take Finish Photo'}
                </button>
              )}
            </div>
          </div>

          {/* GPS course tracking and checkpoint pings */}
          <div className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] p-3.5 space-y-3">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <span className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)] flex items-center gap-1.5">
                  <Navigation className="w-3.5 h-3.5 text-red-700 dark:text-red-400" aria-hidden="true" />
                  GPS Course Tracking
                </span>
                <p className="text-xs text-[var(--text-secondary)] mt-1">
                  {course
                    ? `Run the ${course.distanceLabel} course. Your phone pings each checkpoint you pass after your Start photo.`
                    : 'The organizer has not published a course for your distance yet.'}
                </p>
              </div>
              {course && !isLocked && (
                <button
                  type="button"
                  onClick={handleStartGpsTracking}
                  className="min-h-11 rounded-xl border border-red-600/40 bg-red-600/10 hover:bg-red-600/20 px-3 py-2 text-xs font-semibold uppercase tracking-wider text-red-700 dark:text-red-300 transition flex items-center gap-2 shrink-0"
                >
                  <Navigation className="w-4 h-4" aria-hidden="true" />
                  Start GPS Tracking
                </button>
              )}
            </div>
            {course && !proof?.startPhoto && !isLocked && (
              <p className="text-xs text-amber-800 dark:text-amber-300 flex items-start gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" aria-hidden="true" />
                Take your Start photo at the course Start. Checkpoints only count after it.
              </p>
            )}
            {review.checkpoints.length > 0 ? (
              <ul className="divide-y divide-[var(--border-subtle)] rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-card)]" aria-label="Course checkpoints">
                {review.checkpoints.map((cp) => (
                  <li key={cp.checkpointId} className="flex items-center justify-between gap-2 px-3 py-2">
                    <span className="flex items-center gap-2 min-w-0">
                      {cp.passedAt ? (
                        <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" aria-hidden="true" />
                      ) : (
                        <Circle className="w-4 h-4 text-[var(--text-secondary)] shrink-0" aria-hidden="true" />
                      )}
                      <span className="text-xs font-semibold text-[var(--text-primary)] truncate">{cp.label}</span>
                      {!cp.mandatory && <span className="text-[11px] text-[var(--text-secondary)]">Optional</span>}
                    </span>
                    <span className="font-mono text-[11px] tabular-nums text-[var(--text-secondary)] shrink-0">
                      {cp.passedAt ? formatVirtualTimestampWatermark(cp.passedAt).slice(11) : 'Not yet'}
                    </span>
                  </li>
                ))}
              </ul>
            ) : course ? (
              <p className="text-xs text-[var(--text-secondary)]">No GPS checkpoints on this course. Your route is still recorded.</p>
            ) : null}
            {proof?.finishPhoto && review.missedMandatory.length > 0 && (
              <p className="text-xs text-amber-800 dark:text-amber-300 flex items-start gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" aria-hidden="true" />
                Missed {review.missedMandatory.map((cp) => cp.label).join(', ')}. Your time is recorded, but the organizer will review it.
              </p>
            )}
          </div>

          {/* System-Identified Official Time Summary */}
          <div className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] p-3.5 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                System-Identified Official Time
              </span>
              {computedTime.ok && computedTime.officialTime ? (
                <span className="font-mono text-lg font-semibold text-red-700 dark:text-red-400 tabular-nums">
                  {computedTime.officialTime}
                </span>
              ) : (
                <span className="text-xs font-mono text-[var(--text-secondary)]">Pending both photos</span>
              )}
            </div>

            {proof?.startPhoto && proof?.finishPhoto && !computedTime.ok && (
              <div className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-700 dark:text-red-300 flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                <span>{computedTime.error}</span>
              </div>
            )}

            {computedTime.ok && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs border-t border-[var(--border-subtle)] pt-2.5">
                <div className="flex items-center justify-between sm:block">
                  <span className="text-[var(--text-secondary)]">Start Time</span>
                  <p className="font-mono font-semibold text-[var(--text-primary)] tabular-nums">
                    {formatVirtualTimestampWatermark(computedTime.startTimestamp!)}
                  </p>
                </div>
                <div className="flex items-center justify-between sm:block">
                  <span className="text-[var(--text-secondary)]">Finish Time</span>
                  <p className="font-mono font-semibold text-[var(--text-primary)] tabular-nums">
                    {formatVirtualTimestampWatermark(computedTime.finishTimestamp!)}
                  </p>
                </div>
              </div>
            )}

            {!isLocked && computedTime.ok && proof?.status !== 'submitted' && (
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={handleResubmitOfficialProof}
                className="w-full min-h-11 rounded-xl bg-red-600 hover:bg-red-700 px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-white transition flex items-center justify-center gap-2 disabled:opacity-50"
              >
                {busyAction === 'submitting' ? (
                  <>
                    <RefreshCw className="w-4 h-4 animate-spin" aria-hidden="true" />
                    Submitting...
                  </>
                ) : (
                  <>
                    <Send className="w-4 h-4" aria-hidden="true" />
                    Submit Official Run Proof
                  </>
                )}
              </button>
            )}
          </div>

          {error && (
            <div className="rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-700 dark:text-red-300 flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>{error}</span>
            </div>
          )}
        </>
      )}

      {activeCameraStage && (
        <VirtualProofCameraModal
          stage={activeCameraStage}
          raceName={race.name}
          bibNumber={runnerProfile.bibNumber}
          runnerName={runnerProfile.fullName}
          onCapture={(capture) => handlePhotoCaptured(activeCameraStage, capture)}
          onClose={() => setActiveCameraStage(null)}
        />
      )}

      {lightboxPhoto && (
        <DialogSurface
          titleId="virtual-proof-lightbox-title"
          onRequestClose={() => setLightboxPhoto(null)}
          maxWidthCss="42rem"
        >
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h3 id="virtual-proof-lightbox-title" className="text-sm font-semibold uppercase tracking-wide text-[var(--text-primary)]">
                  {lightboxPhoto.label}
                </h3>
                <p className="text-xs font-mono text-[var(--text-secondary)]">
                  {lightboxPhoto.photo.stampedText}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setLightboxPhoto(null)}
                aria-label="Close photo preview"
                className="min-h-11 min-w-11 rounded-xl border border-[var(--border-default)] flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>
            <img
              src={lightboxPhoto.photo.url}
              alt={lightboxPhoto.label}
              className="w-full max-h-[70vh] object-contain rounded-xl border border-[var(--border-default)] bg-black"
            />
          </div>
        </DialogSurface>
      )}
    </div>
  );
}

export function PhotoLocationBadge({
  status,
  distanceM,
  pointLabel,
}: {
  status: VirtualPhotoLocationStatus;
  distanceM?: number;
  pointLabel: 'Start' | 'Finish';
}) {
  if (status === 'no-route') return null;
  const tone =
    status === 'no-gps'
      ? 'border-amber-500/35 bg-amber-500/10 text-amber-800 dark:text-amber-300'
      : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300';
  const text =
    status === 'no-gps'
      ? 'No GPS location on this photo'
      : `${distanceM} m from course ${pointLabel}`;
  return (
    <span className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-semibold ${tone}`}>
      <MapPin className="w-3 h-3 shrink-0" aria-hidden="true" />
      {text}
    </span>
  );
}
