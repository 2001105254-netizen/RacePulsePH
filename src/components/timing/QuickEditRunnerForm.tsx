import React, { useEffect, useMemo, useRef, useState } from 'react';
import { deleteField, doc, runTransaction, updateDoc, type DocumentData, type UpdateData } from 'firebase/firestore';
import { Check, Lock, Pencil, Plus, RefreshCw, Trash2, X } from 'lucide-react';
import { db } from '../../firebase';
import { entryCategoryLabels, raceEntryCategories } from '../../lib/raceEntry';
import {
  buildRunnerEditDraft,
  buildRunnerEditUpdate,
  getRunnerBibLockReason,
  resizeTeamMembersForCategory,
  type RunnerEditDraft,
  type RunnerEditPersistPayload,
} from '../../lib/runnerEdit';
import type { Race, RaceEntryCategory, RunnerProfile } from '../../types';
import { Select } from '../ui/Select';

interface QuickEditRunnerFormProps {
  race: Race;
  runner: RunnerProfile;
  runnerProfiles: RunnerProfile[];
  hasTimingReads: boolean;
  canEditProfile: boolean;
  canEditBib: boolean;
  canAdvanceBibCounter: boolean;
  titleId?: string;
  descriptionId?: string;
  onPersistUpdate?: (payload: RunnerEditPersistPayload) => Promise<void>;
  onSaved: (result: {
    nextBib: string;
    summary: string;
    payload?: RunnerEditPersistPayload;
  }) => void | Promise<void>;
  onCancel: () => void;
}

const MAX_GROUP_MEMBERS = 12;
const MIN_GROUP_MEMBERS = 2;

export function QuickEditRunnerForm({
  race,
  runner,
  runnerProfiles,
  hasTimingReads,
  canEditProfile,
  canEditBib,
  canAdvanceBibCounter,
  titleId,
  descriptionId,
  onPersistUpdate,
  onSaved,
  onCancel,
}: QuickEditRunnerFormProps) {
  const [draft, setDraft] = useState<RunnerEditDraft>(() => buildRunnerEditDraft(runner, race));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const primaryInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    primaryInputRef.current?.focus();
  }, []);

  const bibLockReason = useMemo(
    () => getRunnerBibLockReason(runner, runnerProfiles, hasTimingReads, canEditBib),
    [runner, runnerProfiles, hasTimingReads, canEditBib],
  );

  const distanceOptions = useMemo(() => {
    const base = race.distances.map((d) => ({ value: d.label, label: d.label }));
    if (runner.distance && !base.some((opt) => opt.value === runner.distance)) {
      base.push({ value: runner.distance, label: runner.distance });
    }
    return base;
  }, [race.distances, runner.distance]);

  const categoryOptions = useMemo(() => {
    const base = raceEntryCategories(race);
    const list = base.includes(draft.entryCategory) ? base : [...base, draft.entryCategory];
    return list.map((cat) => ({ value: cat, label: entryCategoryLabels[cat] }));
  }, [race, draft.entryCategory]);

  const handleCategoryChange = (value: string) => {
    const nextCategory = value as RaceEntryCategory;
    setError('');
    setDraft((current) => {
      if (nextCategory === 'solo') {
        const fallbackSoloName =
          current.entryCategory !== 'solo'
            ? current.teamMembers[0]?.trim() || current.fullName
            : current.fullName;
        return {
          ...current,
          entryCategory: 'solo',
          fullName: fallbackSoloName,
          teamMembers: [],
        };
      }
      return {
        ...current,
        entryCategory: nextCategory,
        teamMembers: resizeTeamMembersForCategory(
          current.teamMembers,
          nextCategory,
          current.fullName,
        ),
      };
    });
  };

  const updateTeamMember = (index: number, value: string) => {
    setError('');
    setDraft((current) => ({
      ...current,
      teamMembers: current.teamMembers.map((member, memberIdx) =>
        memberIdx === index ? value : member,
      ),
    }));
  };

  const addGroupMember = () => {
    setError('');
    setDraft((current) => {
      if (current.teamMembers.length >= MAX_GROUP_MEMBERS) return current;
      return { ...current, teamMembers: [...current.teamMembers, ''] };
    });
  };

  const removeGroupMember = (index: number) => {
    setError('');
    setDraft((current) => {
      if (current.teamMembers.length <= MIN_GROUP_MEMBERS) return current;
      return {
        ...current,
        teamMembers: current.teamMembers.filter((_, memberIdx) => memberIdx !== index),
      };
    });
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (saving) return;

    const built = buildRunnerEditUpdate({
      runner,
      race,
      runnerProfiles,
      hasTimingReads,
      canEditProfile,
      canEditBib,
      draft,
    });

    if (!built.ok) {
      setError(built.error);
      return;
    }
    if (!built.hasChanges) {
      onSaved({ nextBib: runner.bibNumber, summary: 'No changes to save.' });
      return;
    }

    const persistPayload: RunnerEditPersistPayload = {
      runner,
      setFields: built.setFields,
      clearFields: built.clearFields,
      nextBib: built.nextBib,
      bibChanged: built.bibChanged,
      bibCounterBump: built.bibCounterBump,
      summary: built.summary,
    };

    setSaving(true);
    setError('');
    try {
      if (onPersistUpdate) {
        await onPersistUpdate(persistPayload);
      } else {
        const payload: UpdateData<DocumentData> = { ...built.setFields };
        for (const field of built.clearFields) {
          payload[field] = deleteField();
        }
        const runnerRef = doc(db, 'runners', `${runner.uid}_${race.id}`);

        if (built.bibChanged && built.bibCounterBump && canAdvanceBibCounter) {
          const { counterId, sequence } = built.bibCounterBump;
          const counterRef = doc(db, 'bibCounters', counterId);
          await runTransaction(db, async (transaction) => {
            const counterSnap = await transaction.get(counterRef);
            const currentCount = counterSnap.exists() ? Number(counterSnap.data().count || 0) : 0;
            transaction.update(runnerRef, payload);
            if (sequence > currentCount && sequence <= currentCount + 5000) {
              transaction.set(counterRef, { raceId: race.id, count: sequence }, { merge: true });
            }
          });
        } else {
          await updateDoc(runnerRef, payload);
        }
      }

      await onSaved({ nextBib: built.nextBib, summary: built.summary, payload: persistPayload });
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not update runner details.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="space-y-4"
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !event.defaultPrevented && !saving) {
          event.stopPropagation();
          onCancel();
        }
      }}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          {titleId ? (
            <h2
              id={titleId}
              className="text-xs font-semibold uppercase tracking-wider text-[var(--text-primary)] flex items-center gap-2"
            >
              <Pencil className="w-4 h-4 text-red-700 dark:text-red-400 shrink-0" aria-hidden="true" />
              <span>{canEditProfile ? 'Edit Runner' : 'Edit Race Bib'}</span>
            </h2>
          ) : (
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-primary)] flex items-center gap-2">
              <Pencil className="w-4 h-4 text-red-700 dark:text-red-400 shrink-0" aria-hidden="true" />
              <span>{canEditProfile ? 'Edit Runner' : 'Edit Race Bib'}</span>
            </h3>
          )}
          <p id={descriptionId} className="text-xs text-[var(--text-secondary)] mt-1 leading-relaxed">
            #{runner.bibNumber} &bull; {runner.distance}. Chip, kit, and payment records stay intact.
          </p>
        </div>
        <button
          type="button"
          onClick={onCancel}
          disabled={saving}
          aria-label="Cancel editing runner"
          className="min-w-11 min-h-11 shrink-0 rounded-xl glass-inset border border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center transition-colors disabled:opacity-50"
        >
          <X className="w-4 h-4" aria-hidden="true" />
        </button>
      </div>

      <form onSubmit={handleSubmit} noValidate className="space-y-3">
        {canEditProfile ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {draft.entryCategory === 'solo' ? (
              <div className="sm:col-span-2">
                <label
                  htmlFor="quick-edit-runner-name"
                  className="block text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)] mb-1"
                >
                  Runner name
                </label>
                <input
                  id="quick-edit-runner-name"
                  name="fullName"
                  ref={primaryInputRef}
                  type="text"
                  value={draft.fullName}
                  onChange={(event) => {
                    setError('');
                    setDraft((current) => ({ ...current, fullName: event.target.value.toUpperCase() }));
                  }}
                  placeholder="FULL NAME"
                  className="w-full min-h-11 glass-inset px-3 py-2 text-xs font-semibold text-[var(--text-primary)] placeholder-[var(--text-secondary)] focus:outline-none focus:ring-2 focus:ring-red-600/50"
                />
              </div>
            ) : (
              <div className="sm:col-span-2">
                <label
                  htmlFor="quick-edit-team-name"
                  className="block text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)] mb-1"
                >
                  Team name
                </label>
                <input
                  id="quick-edit-team-name"
                  name="teamName"
                  ref={primaryInputRef}
                  type="text"
                  value={draft.teamName}
                  onChange={(event) => {
                    setError('');
                    setDraft((current) => ({ ...current, teamName: event.target.value.toUpperCase() }));
                  }}
                  placeholder="TEAM NAME"
                  className="w-full min-h-11 glass-inset px-3 py-2 text-xs font-semibold text-[var(--text-primary)] placeholder-[var(--text-secondary)] focus:outline-none focus:ring-2 focus:ring-red-600/50"
                />
              </div>
            )}

            <div>
              <label
                htmlFor="quick-edit-bib"
                className="block text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)] mb-1"
              >
                Race bib number
              </label>
              <input
                id="quick-edit-bib"
                name="bibNumber"
                type="text"
                value={draft.bibNumber}
                disabled={Boolean(bibLockReason) || saving}
                onChange={(event) => {
                  setError('');
                  setDraft((current) => ({ ...current, bibNumber: event.target.value.toUpperCase() }));
                }}
                placeholder="EX: 10-001"
                className="w-full min-h-11 glass-inset px-3 py-2 text-xs font-semibold font-mono text-[var(--text-primary)] placeholder-[var(--text-secondary)] focus:outline-none focus:ring-2 focus:ring-red-600/50 disabled:opacity-60"
              />
              {bibLockReason && (
                <p className="mt-1 text-xs text-amber-800 dark:text-amber-300 flex items-center gap-1">
                  <Lock className="w-3 h-3 shrink-0" aria-hidden="true" />
                  <span>{bibLockReason}</span>
                </p>
              )}
            </div>

            <div>
              <label
                htmlFor="quick-edit-distance"
                className="block text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)] mb-1"
              >
                Distance
              </label>
              <Select
                id="quick-edit-distance"
                value={draft.distance}
                onChange={(value) => {
                  setError('');
                  setDraft((current) => ({ ...current, distance: value }));
                }}
                disabled={saving}
                surface="inset"
                size="md"
                triggerClassName="text-xs"
                options={distanceOptions}
              />
            </div>

            {(categoryOptions.length > 1 || draft.entryCategory !== 'solo') && (
              <div>
                <label
                  htmlFor="quick-edit-category"
                  className="block text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)] mb-1"
                >
                  Entry category
                </label>
                <Select
                  id="quick-edit-category"
                  value={draft.entryCategory}
                  onChange={handleCategoryChange}
                  disabled={saving}
                  surface="inset"
                  size="md"
                  triggerClassName="text-xs"
                  options={categoryOptions}
                />
              </div>
            )}

            <div>
              <label
                htmlFor="quick-edit-gender"
                className="block text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)] mb-1"
              >
                Gender
              </label>
              <Select
                id="quick-edit-gender"
                value={draft.gender}
                onChange={(value) => {
                  setError('');
                  setDraft((current) => ({ ...current, gender: value as RunnerProfile['gender'] }));
                }}
                disabled={saving}
                surface="inset"
                size="md"
                triggerClassName="text-xs"
                options={[
                  { value: 'male', label: 'Male' },
                  { value: 'female', label: 'Female' },
                ]}
              />
            </div>

            <div>
              <label
                htmlFor="quick-edit-age"
                className="block text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)] mb-1"
              >
                Age
              </label>
              <input
                id="quick-edit-age"
                name="age"
                type="number"
                inputMode="numeric"
                min="1"
                max="120"
                value={draft.age}
                disabled={saving}
                onChange={(event) => {
                  setError('');
                  setDraft((current) => ({ ...current, age: event.target.value }));
                }}
                placeholder={runner.ageNotProvided ? 'NOT SET' : 'AGE'}
                className="w-full min-h-11 glass-inset px-3 py-2 text-xs font-semibold text-[var(--text-primary)] placeholder-[var(--text-secondary)] focus:outline-none focus:ring-2 focus:ring-red-600/50"
              />
            </div>

            <div>
              <label
                htmlFor="quick-edit-shirt"
                className="block text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)] mb-1"
              >
                Shirt size
              </label>
              <input
                id="quick-edit-shirt"
                name="shirtSize"
                type="text"
                value={draft.shirtSize}
                disabled={saving}
                onChange={(event) => {
                  setError('');
                  setDraft((current) => ({ ...current, shirtSize: event.target.value.toUpperCase() }));
                }}
                placeholder="EX: M, 2XL"
                className="w-full min-h-11 glass-inset px-3 py-2 text-xs font-semibold text-[var(--text-primary)] placeholder-[var(--text-secondary)] focus:outline-none focus:ring-2 focus:ring-red-600/50"
              />
            </div>

            <div>
              <label
                htmlFor="quick-edit-ec-name"
                className="block text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)] mb-1"
              >
                Emergency contact
              </label>
              <input
                id="quick-edit-ec-name"
                name="emergencyContactName"
                type="text"
                value={draft.emergencyContactName}
                disabled={saving}
                onChange={(event) => {
                  setError('');
                  setDraft((current) => ({
                    ...current,
                    emergencyContactName: event.target.value.toUpperCase(),
                  }));
                }}
                placeholder="OPTIONAL"
                className="w-full min-h-11 glass-inset px-3 py-2 text-xs font-semibold text-[var(--text-primary)] placeholder-[var(--text-secondary)] focus:outline-none focus:ring-2 focus:ring-red-600/50"
              />
            </div>

            <div>
              <label
                htmlFor="quick-edit-ec-phone"
                className="block text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)] mb-1"
              >
                Emergency phone
              </label>
              <input
                id="quick-edit-ec-phone"
                name="emergencyContactPhone"
                type="tel"
                value={draft.emergencyContactPhone}
                disabled={saving}
                onChange={(event) => {
                  setError('');
                  setDraft((current) => ({ ...current, emergencyContactPhone: event.target.value }));
                }}
                placeholder="OPTIONAL"
                className="w-full min-h-11 glass-inset px-3 py-2 text-xs font-semibold text-[var(--text-primary)] placeholder-[var(--text-secondary)] focus:outline-none focus:ring-2 focus:ring-red-600/50"
              />
            </div>

            {draft.entryCategory !== 'solo' && (
              <div className="sm:col-span-2 grid grid-cols-1 sm:grid-cols-2 gap-3 rounded-xl border border-red-600/25 bg-red-600/5 p-3">
                <div className="sm:col-span-2 flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold uppercase tracking-wider text-red-700 dark:text-red-400">
                    {entryCategoryLabels[draft.entryCategory]} Members ({draft.teamMembers.length})
                  </span>
                  {draft.entryCategory === 'group' && draft.teamMembers.length < MAX_GROUP_MEMBERS && (
                    <button
                      type="button"
                      onClick={addGroupMember}
                      disabled={saving}
                      className="min-h-11 px-3 rounded-xl glass-inset border border-[var(--border-default)] text-xs font-semibold uppercase tracking-wider text-[var(--text-primary)] hover:border-red-600/50 inline-flex items-center gap-1.5"
                    >
                      <Plus className="w-3.5 h-3.5" aria-hidden="true" /> Add member
                    </button>
                  )}
                </div>

                {draft.teamMembers.map((member, index) => (
                  <div key={index} className="flex items-end gap-2">
                    <div className="min-w-0 flex-1">
                      <label
                        htmlFor={`quick-edit-member-${index}`}
                        className="block text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)] mb-1"
                      >
                        Member {index + 1}
                      </label>
                      <input
                        id={`quick-edit-member-${index}`}
                        type="text"
                        value={member}
                        disabled={saving}
                        onChange={(event) => updateTeamMember(index, event.target.value.toUpperCase())}
                        placeholder={`MEMBER ${index + 1} NAME`}
                        className="w-full min-h-11 glass-inset px-3 py-2 text-xs font-semibold text-[var(--text-primary)] placeholder-[var(--text-secondary)] focus:outline-none focus:ring-2 focus:ring-red-600/50"
                      />
                    </div>
                    {draft.entryCategory === 'group' && draft.teamMembers.length > MIN_GROUP_MEMBERS && (
                      <button
                        type="button"
                        onClick={() => removeGroupMember(index)}
                        disabled={saving}
                        aria-label={`Remove member ${index + 1}`}
                        className="min-w-11 min-h-11 shrink-0 rounded-xl glass-inset border border-[var(--border-default)] text-[var(--text-secondary)] hover:text-red-700 dark:hover:text-red-400 flex items-center justify-center transition-colors"
                      >
                        <Trash2 className="w-4 h-4" aria-hidden="true" />
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-3">
            <div className="glass-inset px-3 py-2.5">
              <p className="text-sm font-semibold text-[var(--text-primary)] truncate">{runner.fullName}</p>
              <p className="text-xs text-[var(--text-secondary)] mt-0.5">{runner.distance}</p>
            </div>
            <div>
              <label
                htmlFor="quick-edit-bib"
                className="block text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)] mb-1"
              >
                Race bib number
              </label>
              <input
                id="quick-edit-bib"
                name="bibNumber"
                ref={primaryInputRef}
                type="text"
                value={draft.bibNumber}
                disabled={Boolean(bibLockReason) || saving}
                onChange={(event) => {
                  setError('');
                  setDraft((current) => ({ ...current, bibNumber: event.target.value.toUpperCase() }));
                }}
                placeholder="EX: 10-001"
                className="w-full min-h-11 glass-inset px-3 py-2 text-sm font-semibold font-mono text-[var(--text-primary)] placeholder-[var(--text-secondary)] focus:outline-none focus:ring-2 focus:ring-red-600/50 disabled:opacity-60"
              />
              {bibLockReason && (
                <p className="mt-1 text-xs text-amber-800 dark:text-amber-300 flex items-center gap-1">
                  <Lock className="w-3 h-3 shrink-0" aria-hidden="true" />
                  <span>{bibLockReason}</span>
                </p>
              )}
            </div>
          </div>
        )}

        {error && (
          <p id="quick-edit-runner-error" role="alert" className="text-xs font-semibold text-red-700 dark:text-red-400">
            {error}
          </p>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
          <button
            type="submit"
            disabled={saving || (!canEditProfile && Boolean(bibLockReason))}
            className="min-h-11 px-3 rounded-xl bg-red-700 hover:bg-red-600 text-white text-xs font-semibold uppercase tracking-wider whitespace-nowrap flex items-center justify-center gap-2 transition-colors disabled:opacity-60"
          >
            {saving ? <RefreshCw className="w-4 h-4 animate-spin shrink-0" aria-hidden="true" /> : <Check className="w-4 h-4 shrink-0" aria-hidden="true" />}
            <span>{saving ? 'Saving...' : 'Save changes'}</span>
          </button>
          <button
            type="button"
            onClick={onCancel}
            disabled={saving}
            className="min-h-11 px-3 rounded-xl glass-inset border border-[var(--border-default)] text-xs font-semibold uppercase tracking-wider whitespace-nowrap text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors disabled:opacity-50"
          >
            Cancel
          </button>
        </div>
      </form>
    </div>
  );
}
