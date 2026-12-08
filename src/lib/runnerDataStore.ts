import { collection, doc, onSnapshot, query, where } from 'firebase/firestore';
import { db } from '../firebase';
import { registerSessionCleanup } from './sessionCleanup';
import {
  createDefaultAthleteProgression,
  fetchEligibleBadges,
  subscribeAthleteProgression,
  subscribeBadgeCatalog,
  subscribeUserBadges,
} from './badges/client';
import type { AthleteProgression, BadgeDefinition, UserBadgeAward } from './badges/types';
import { subscribeMyRecordedRuns } from './runs/communityRunsClient';
import type { RecordedRunSummary } from './runs/types';
import type {
  InboxFriendRequestItem,
  InboxRaceInviteItem,
} from '../components/runner/RunnerInboxPanel';
import type { FriendActivity, FriendProfile, RunnerProfile } from '../types';

export interface RunnerProfilesSnapshot {
  profiles: RunnerProfile[] | undefined;
  loaded: boolean;
}

export interface RecordedRunsSnapshot {
  runs: RecordedRunSummary[];
  loaded: boolean;
  error: string | null;
}

export interface BadgeCatalogSnapshot {
  badges: BadgeDefinition[];
  loaded: boolean;
  error: string | null;
}

export interface UserBadgesSnapshot {
  awards: UserBadgeAward[];
  loaded: boolean;
  error: string | null;
}

export interface AthleteProgressionSnapshot {
  progression: AthleteProgression;
  loaded: boolean;
}

export interface IncomingRequestsSnapshot {
  items: InboxFriendRequestItem[];
  loaded: boolean;
}

export interface RaceInvitesSnapshot {
  items: InboxRaceInviteItem[];
  loaded: boolean;
}

export interface FriendshipsSnapshot {
  friendUids: string[];
  count: number;
  loaded: boolean;
}

export interface FriendDetailsSnapshot {
  profilesByUid: Record<string, FriendProfile>;
  activitiesByUid: Record<string, FriendActivity>;
  loaded: boolean;
}

export interface RunnerDataStoreDeps {
  subscribeRunnerProfiles: (
    uid: string,
    onNext: (profiles: RunnerProfile[]) => void,
  ) => () => void;
  subscribeRecordedRuns: (
    uid: string,
    onNext: (runs: RecordedRunSummary[], loaded: boolean, error: string | null) => void,
  ) => () => void;
  subscribeBadgeCatalog: (
    onNext: (badges: BadgeDefinition[], loaded: boolean, error: string | null) => void,
  ) => () => void;
  subscribeUserBadges: (
    uid: string,
    onNext: (awards: UserBadgeAward[], loaded: boolean, error: string | null) => void,
  ) => () => void;
  subscribeAthleteProgression: (
    uid: string,
    onNext: (progression: AthleteProgression) => void,
  ) => () => void;
  subscribeIncomingRequests: (
    uid: string,
    onNext: (items: InboxFriendRequestItem[]) => void,
  ) => () => void;
  subscribeRaceInvites: (
    uid: string,
    onNext: (items: InboxRaceInviteItem[]) => void,
  ) => () => void;
  subscribeFriendships: (
    uid: string,
    onNext: (friendUids: string[]) => void,
  ) => () => void;
  /**
   * Attaches individual `friendProfiles/{friendUid}` and `friendActivities/{friendUid}`
   * doc listeners (compliant with `firestore.rules` `allow get` / `allow list: if false`).
   */
  subscribeFriendDoc: (
    friendUid: string,
    onProfile: (profile: FriendProfile | null) => void,
    onActivity: (activity: FriendActivity | null) => void,
  ) => () => void;
  fetchEligibleBadges: () => Promise<{ eligibleBadgeIds: string[] }>;
}

export interface RunnerDataStoreOptions {
  idleTeardownMs?: number;
  eligibleTtlMs?: number;
}

const DEFAULT_IDLE_TEARDOWN_MS = 15_000;
const DEFAULT_ELIGIBLE_TTL_MS = 60_000;

interface SliceRuntime<TSnapshot> {
  uid: string | null;
  state: TSnapshot;
  unsubscribe: (() => void) | null;
  teardownTimer: ReturnType<typeof setTimeout> | null;
  subscribers: Set<(snap: TSnapshot) => void>;
}

function createSlice<TSnapshot>(initial: () => TSnapshot) {
  const rt: SliceRuntime<TSnapshot> = {
    uid: null,
    state: initial(),
    unsubscribe: null,
    teardownTimer: null,
    subscribers: new Set(),
  };

  const clearTimer = () => {
    if (rt.teardownTimer !== null) {
      clearTimeout(rt.teardownTimer);
      rt.teardownTimer = null;
    }
  };

  const stop = (resetState = true) => {
    clearTimer();
    if (rt.unsubscribe) {
      rt.unsubscribe();
      rt.unsubscribe = null;
    }
    rt.uid = null;
    if (resetState) {
      rt.state = initial();
    }
  };

  const notify = () => {
    for (const cb of rt.subscribers) {
      cb(rt.state);
    }
  };

  return {
    rt,
    clearTimer,
    stop,
    notify,
    scheduleIdleTeardown(idleMs: number) {
      if (rt.subscribers.size > 0 || !rt.unsubscribe || rt.teardownTimer !== null) return;
      rt.teardownTimer = setTimeout(() => {
        rt.teardownTimer = null;
        if (rt.subscribers.size === 0) {
          stop(true);
        }
      }, idleMs);
    },
  };
}

/**
 * Creates a uid-isolated, warm-cached store for Participation and Socials runner
 * data so switching workspaces preserves live snapshots (zero skeleton flash),
 * per-friend document listeners attach lazily on demand, and burst snapshot events
 * coalesce into a single React state update.
 */
export function createRunnerDataStore(
  deps: RunnerDataStoreDeps,
  options: RunnerDataStoreOptions = {},
) {
  const idleMs = options.idleTeardownMs ?? DEFAULT_IDLE_TEARDOWN_MS;
  const eligibleTtlMs = options.eligibleTtlMs ?? DEFAULT_ELIGIBLE_TTL_MS;

  const runnerProfilesSlice = createSlice<RunnerProfilesSnapshot>(() => ({
    profiles: undefined,
    loaded: false,
  }));
  const recordedRunsSlice = createSlice<RecordedRunsSnapshot>(() => ({
    runs: [],
    loaded: false,
    error: null,
  }));
  const badgeCatalogSlice = createSlice<BadgeCatalogSnapshot>(() => ({
    badges: [],
    loaded: false,
    error: null,
  }));
  const userBadgesSlice = createSlice<UserBadgesSnapshot>(() => ({
    awards: [],
    loaded: false,
    error: null,
  }));
  const progressionSlice = createSlice<AthleteProgressionSnapshot>(() => ({
    progression: createDefaultAthleteProgression(''),
    loaded: false,
  }));
  const incomingRequestsSlice = createSlice<IncomingRequestsSnapshot>(() => ({
    items: [],
    loaded: false,
  }));
  const raceInvitesSlice = createSlice<RaceInvitesSnapshot>(() => ({
    items: [],
    loaded: false,
  }));
  const friendshipsSlice = createSlice<FriendshipsSnapshot>(() => ({
    friendUids: [],
    count: 0,
    loaded: false,
  }));

  // Lazy, microtask-batched per-friend detail listeners
  let detailsUid: string | null = null;
  let detailsState: FriendDetailsSnapshot = {
    profilesByUid: {},
    activitiesByUid: {},
    loaded: false,
  };
  const detailsSubscribers = new Set<(snap: FriendDetailsSnapshot) => void>();
  const perFriendUnsubs = new Map<string, () => void>();
  let detailsTeardownTimer: ReturnType<typeof setTimeout> | null = null;
  let detailsFriendshipsUnsub: (() => void) | null = null;
  let pendingProfileUpdates = new Map<string, FriendProfile | null>();
  let pendingActivityUpdates = new Map<string, FriendActivity | null>();
  let flushScheduled = false;

  // Deduped TTL cache for `/badges/eligible`
  let eligibleCache: {
    uid: string;
    fingerprint: string;
    ids: string[];
    fetchedAt: number;
  } | null = null;
  let eligibleInFlight: {
    uid: string;
    fingerprint: string;
    promise: Promise<string[]>;
  } | null = null;

  const clearDetailsTimer = () => {
    if (detailsTeardownTimer !== null) {
      clearTimeout(detailsTeardownTimer);
      detailsTeardownTimer = null;
    }
  };

  const notifyDetails = () => {
    for (const cb of detailsSubscribers) {
      cb(detailsState);
    }
  };

  const flushPendingFriendUpdates = () => {
    flushScheduled = false;
    if (pendingProfileUpdates.size === 0 && pendingActivityUpdates.size === 0) return;

    let nextProfiles = detailsState.profilesByUid;
    let profilesChanged = false;
    if (pendingProfileUpdates.size > 0) {
      const copy = { ...nextProfiles };
      for (const [fUid, value] of pendingProfileUpdates) {
        if (value === null) {
          if (fUid in copy) {
            delete copy[fUid];
            profilesChanged = true;
          }
        } else {
          copy[fUid] = value;
          profilesChanged = true;
        }
      }
      pendingProfileUpdates = new Map();
      if (profilesChanged) nextProfiles = copy;
    }

    let nextActivities = detailsState.activitiesByUid;
    let activitiesChanged = false;
    if (pendingActivityUpdates.size > 0) {
      const copy = { ...nextActivities };
      for (const [fUid, value] of pendingActivityUpdates) {
        if (value === null) {
          if (fUid in copy) {
            delete copy[fUid];
            activitiesChanged = true;
          }
        } else {
          copy[fUid] = value;
          activitiesChanged = true;
        }
      }
      pendingActivityUpdates = new Map();
      if (activitiesChanged) nextActivities = copy;
    }

    if (profilesChanged || activitiesChanged) {
      detailsState = {
        profilesByUid: nextProfiles,
        activitiesByUid: nextActivities,
        loaded: true,
      };
      notifyDetails();
    }
  };

  const scheduleFriendFlush = () => {
    if (flushScheduled) return;
    flushScheduled = true;
    queueMicrotask(flushPendingFriendUpdates);
  };

  const stopFriendDetails = () => {
    clearDetailsTimer();
    if (detailsFriendshipsUnsub) {
      detailsFriendshipsUnsub();
      detailsFriendshipsUnsub = null;
    }
    for (const unsub of perFriendUnsubs.values()) {
      unsub();
    }
    perFriendUnsubs.clear();
    pendingProfileUpdates.clear();
    pendingActivityUpdates.clear();
    flushScheduled = false;
    detailsUid = null;
    detailsState = {
      profilesByUid: {},
      activitiesByUid: {},
      loaded: false,
    };
  };

  const reconcileFriendDocListeners = (uid: string, friendUids: string[]) => {
    if (detailsUid !== uid) return;
    const activeSet = new Set(friendUids);
    let removedAny = false;

    for (const existingUid of Array.from(perFriendUnsubs.keys())) {
      if (!activeSet.has(existingUid)) {
        perFriendUnsubs.get(existingUid)?.();
        perFriendUnsubs.delete(existingUid);
        pendingProfileUpdates.set(existingUid, null);
        pendingActivityUpdates.set(existingUid, null);
        removedAny = true;
      }
    }

    for (const friendUid of activeSet) {
      if (perFriendUnsubs.has(friendUid)) continue;
      const unsub = deps.subscribeFriendDoc(
        friendUid,
        (profile) => {
          if (detailsUid !== uid) return;
          pendingProfileUpdates.set(friendUid, profile);
          scheduleFriendFlush();
        },
        (activity) => {
          if (detailsUid !== uid) return;
          pendingActivityUpdates.set(friendUid, activity);
          scheduleFriendFlush();
        },
      );
      perFriendUnsubs.set(friendUid, unsub);
    }

    if (removedAny) {
      scheduleFriendFlush();
    } else if (!detailsState.loaded && activeSet.size === 0) {
      detailsState = { ...detailsState, loaded: true };
      notifyDetails();
    }
  };

  const scheduleDetailsIdleTeardown = () => {
    if (detailsSubscribers.size > 0 || !detailsFriendshipsUnsub || detailsTeardownTimer !== null) {
      return;
    }
    detailsTeardownTimer = setTimeout(() => {
      detailsTeardownTimer = null;
      if (detailsSubscribers.size === 0) {
        stopFriendDetails();
      }
    }, idleMs);
  };

  function bindUidSlice<TSnapshot>(
    slice: ReturnType<typeof createSlice<TSnapshot>>,
    uid: string,
    listener: (snap: TSnapshot) => void,
    startFn: (cleanUid: string) => () => void,
  ): () => void {
    const cleanUid = uid.trim();
    if (!cleanUid) {
      listener(slice.rt.state);
      return () => {};
    }
    if (slice.rt.uid && slice.rt.uid !== cleanUid) {
      slice.rt.subscribers.clear();
      slice.stop(true);
    }
    slice.clearTimer();
    slice.rt.subscribers.add(listener);
    if (slice.rt.uid === cleanUid && slice.rt.unsubscribe) {
      listener(slice.rt.state);
    } else {
      slice.rt.uid = cleanUid;
      slice.rt.unsubscribe = startFn(cleanUid);
    }
    return () => {
      slice.rt.subscribers.delete(listener);
      slice.scheduleIdleTeardown(idleMs);
    };
  }

  return {
    getRunnerProfilesSnapshot(uid: string): RunnerProfilesSnapshot {
      const cleanUid = uid.trim();
      if (!cleanUid || runnerProfilesSlice.rt.uid !== cleanUid) {
        return { profiles: undefined, loaded: false };
      }
      return runnerProfilesSlice.rt.state;
    },
    subscribeRunnerProfiles(uid: string, listener: (snap: RunnerProfilesSnapshot) => void): () => void {
      return bindUidSlice(runnerProfilesSlice, uid, listener, (cleanUid) =>
        deps.subscribeRunnerProfiles(cleanUid, (profiles) => {
          if (runnerProfilesSlice.rt.uid !== cleanUid) return;
          runnerProfilesSlice.rt.state = { profiles, loaded: true };
          runnerProfilesSlice.notify();
        }),
      );
    },

    getRecordedRunsSnapshot(uid: string): RecordedRunsSnapshot {
      const cleanUid = uid.trim();
      if (!cleanUid || recordedRunsSlice.rt.uid !== cleanUid) {
        return { runs: [], loaded: false, error: null };
      }
      return recordedRunsSlice.rt.state;
    },
    subscribeRecordedRuns(uid: string, listener: (snap: RecordedRunsSnapshot) => void): () => void {
      return bindUidSlice(recordedRunsSlice, uid, listener, (cleanUid) =>
        deps.subscribeRecordedRuns(cleanUid, (runs, loaded, error) => {
          if (recordedRunsSlice.rt.uid !== cleanUid) return;
          recordedRunsSlice.rt.state = { runs, loaded, error };
          recordedRunsSlice.notify();
        }),
      );
    },
    updateRecordedRunsOptimistic(
      uid: string,
      updater: (prev: RecordedRunSummary[]) => RecordedRunSummary[],
    ): void {
      const cleanUid = uid.trim();
      if (!cleanUid || recordedRunsSlice.rt.uid !== cleanUid) return;
      recordedRunsSlice.rt.state = {
        ...recordedRunsSlice.rt.state,
        runs: updater(recordedRunsSlice.rt.state.runs),
        loaded: true,
        error: null,
      };
      recordedRunsSlice.notify();
    },

    getBadgeCatalogSnapshot(): BadgeCatalogSnapshot {
      return badgeCatalogSlice.rt.state;
    },
    subscribeBadgeCatalog(listener: (snap: BadgeCatalogSnapshot) => void): () => void {
      badgeCatalogSlice.clearTimer();
      badgeCatalogSlice.rt.subscribers.add(listener);
      if (badgeCatalogSlice.rt.unsubscribe) {
        listener(badgeCatalogSlice.rt.state);
      } else {
        badgeCatalogSlice.rt.uid = '__global__';
        badgeCatalogSlice.rt.unsubscribe = deps.subscribeBadgeCatalog((badges, loaded, error) => {
          badgeCatalogSlice.rt.state = { badges, loaded, error };
          badgeCatalogSlice.notify();
        });
      }
      return () => {
        badgeCatalogSlice.rt.subscribers.delete(listener);
        badgeCatalogSlice.scheduleIdleTeardown(idleMs);
      };
    },

    getUserBadgesSnapshot(uid: string): UserBadgesSnapshot {
      const cleanUid = uid.trim();
      if (!cleanUid || userBadgesSlice.rt.uid !== cleanUid) {
        return { awards: [], loaded: false, error: null };
      }
      return userBadgesSlice.rt.state;
    },
    subscribeUserBadges(uid: string, listener: (snap: UserBadgesSnapshot) => void): () => void {
      return bindUidSlice(userBadgesSlice, uid, listener, (cleanUid) =>
        deps.subscribeUserBadges(cleanUid, (awards, loaded, error) => {
          if (userBadgesSlice.rt.uid !== cleanUid) return;
          const prevSeen = new Map(
            userBadgesSlice.rt.state.awards.map((item) => [item.badgeId, item.seenByUser]),
          );
          const mergedAwards = awards.map((award) => ({
            ...award,
            seenByUser: award.seenByUser || Boolean(prevSeen.get(award.badgeId)),
          }));
          userBadgesSlice.rt.state = {
            awards: mergedAwards,
            loaded,
            error,
          };
          userBadgesSlice.notify();
        }),
      );
    },
    updateUserBadgesOptimistic(
      uid: string,
      updater: (prev: UserBadgeAward[]) => UserBadgeAward[],
    ): void {
      const cleanUid = uid.trim();
      if (!cleanUid || userBadgesSlice.rt.uid !== cleanUid) return;
      userBadgesSlice.rt.state = {
        ...userBadgesSlice.rt.state,
        awards: updater(userBadgesSlice.rt.state.awards),
      };
      userBadgesSlice.notify();
    },

    getAthleteProgressionState(uid: string): AthleteProgressionSnapshot {
      const cleanUid = uid.trim();
      if (!cleanUid || progressionSlice.rt.uid !== cleanUid) {
        return { progression: createDefaultAthleteProgression(cleanUid), loaded: false };
      }
      return progressionSlice.rt.state;
    },
    subscribeAthleteProgression(
      uid: string,
      listener: (snap: AthleteProgressionSnapshot) => void,
    ): () => void {
      return bindUidSlice(progressionSlice, uid, listener, (cleanUid) => {
        progressionSlice.rt.state = {
          progression: createDefaultAthleteProgression(cleanUid),
          loaded: false,
        };
        return deps.subscribeAthleteProgression(cleanUid, (progression) => {
          if (progressionSlice.rt.uid !== cleanUid) return;
          progressionSlice.rt.state = { progression, loaded: true };
          progressionSlice.notify();
        });
      });
    },
    setAthleteProgressionOptimistic(uid: string, progression: AthleteProgression): void {
      const cleanUid = uid.trim();
      if (!cleanUid || progressionSlice.rt.uid !== cleanUid) return;
      progressionSlice.rt.state = { progression, loaded: true };
      progressionSlice.notify();
    },

    getIncomingRequestsSnapshot(uid: string): IncomingRequestsSnapshot {
      const cleanUid = uid.trim();
      if (!cleanUid || incomingRequestsSlice.rt.uid !== cleanUid) {
        return { items: [], loaded: false };
      }
      return incomingRequestsSlice.rt.state;
    },
    subscribeIncomingRequests(
      uid: string,
      listener: (snap: IncomingRequestsSnapshot) => void,
    ): () => void {
      return bindUidSlice(incomingRequestsSlice, uid, listener, (cleanUid) =>
        deps.subscribeIncomingRequests(cleanUid, (items) => {
          if (incomingRequestsSlice.rt.uid !== cleanUid) return;
          incomingRequestsSlice.rt.state = { items, loaded: true };
          incomingRequestsSlice.notify();
        }),
      );
    },

    getRaceInvitesSnapshot(uid: string): RaceInvitesSnapshot {
      const cleanUid = uid.trim();
      if (!cleanUid || raceInvitesSlice.rt.uid !== cleanUid) {
        return { items: [], loaded: false };
      }
      return raceInvitesSlice.rt.state;
    },
    subscribeRaceInvites(
      uid: string,
      listener: (snap: RaceInvitesSnapshot) => void,
    ): () => void {
      return bindUidSlice(raceInvitesSlice, uid, listener, (cleanUid) =>
        deps.subscribeRaceInvites(cleanUid, (items) => {
          if (raceInvitesSlice.rt.uid !== cleanUid) return;
          raceInvitesSlice.rt.state = { items, loaded: true };
          raceInvitesSlice.notify();
        }),
      );
    },

    getFriendshipsSnapshot(uid: string): FriendshipsSnapshot {
      const cleanUid = uid.trim();
      if (!cleanUid || friendshipsSlice.rt.uid !== cleanUid) {
        return { friendUids: [], count: 0, loaded: false };
      }
      return friendshipsSlice.rt.state;
    },
    subscribeFriendships(
      uid: string,
      listener: (snap: FriendshipsSnapshot) => void,
    ): () => void {
      return bindUidSlice(friendshipsSlice, uid, listener, (cleanUid) =>
        deps.subscribeFriendships(cleanUid, (friendUids) => {
          if (friendshipsSlice.rt.uid !== cleanUid) return;
          friendshipsSlice.rt.state = {
            friendUids,
            count: friendUids.length,
            loaded: true,
          };
          friendshipsSlice.notify();
        }),
      );
    },

    getFriendDetailsSnapshot(uid: string): FriendDetailsSnapshot {
      const cleanUid = uid.trim();
      if (!cleanUid || detailsUid !== cleanUid) {
        return { profilesByUid: {}, activitiesByUid: {}, loaded: false };
      }
      return detailsState;
    },
    subscribeFriendDetails(
      uid: string,
      listener: (snap: FriendDetailsSnapshot) => void,
    ): () => void {
      const cleanUid = uid.trim();
      if (!cleanUid) {
        listener({ profilesByUid: {}, activitiesByUid: {}, loaded: true });
        return () => {};
      }
      if (detailsUid && detailsUid !== cleanUid) {
        detailsSubscribers.clear();
        stopFriendDetails();
      }
      clearDetailsTimer();
      detailsSubscribers.add(listener);

      if (detailsUid === cleanUid && detailsFriendshipsUnsub) {
        listener(detailsState);
      } else {
        detailsUid = cleanUid;
        detailsFriendshipsUnsub = this.subscribeFriendships(cleanUid, (snap) => {
          if (!snap.loaded) return;
          reconcileFriendDocListeners(cleanUid, snap.friendUids);
        });
      }

      return () => {
        detailsSubscribers.delete(listener);
        scheduleDetailsIdleTeardown();
      };
    },

    async fetchEligibleBadgesCached(uid: string, fingerprint: string): Promise<string[]> {
      const cleanUid = uid.trim();
      if (!cleanUid) return [];
      const now = Date.now();
      if (
        eligibleCache &&
        eligibleCache.uid === cleanUid &&
        eligibleCache.fingerprint === fingerprint &&
        now - eligibleCache.fetchedAt < eligibleTtlMs
      ) {
        return eligibleCache.ids;
      }
      if (
        eligibleInFlight &&
        eligibleInFlight.uid === cleanUid &&
        eligibleInFlight.fingerprint === fingerprint
      ) {
        return eligibleInFlight.promise;
      }

      const promise = deps
        .fetchEligibleBadges()
        .then((res) => {
          const ids = Array.isArray(res?.eligibleBadgeIds) ? res.eligibleBadgeIds : [];
          eligibleCache = {
            uid: cleanUid,
            fingerprint,
            ids,
            fetchedAt: Date.now(),
          };
          return ids;
        })
        .finally(() => {
          if (eligibleInFlight?.promise === promise) {
            eligibleInFlight = null;
          }
        });

      eligibleInFlight = { uid: cleanUid, fingerprint, promise };
      return promise;
    },

    invalidateEligibleBadges(uid?: string): void {
      if (!uid || eligibleCache?.uid === uid) {
        eligibleCache = null;
      }
      if (!uid || eligibleInFlight?.uid === uid) {
        eligibleInFlight = null;
      }
    },

    clearAll(): void {
      runnerProfilesSlice.rt.subscribers.clear();
      runnerProfilesSlice.stop(true);
      recordedRunsSlice.rt.subscribers.clear();
      recordedRunsSlice.stop(true);
      badgeCatalogSlice.rt.subscribers.clear();
      badgeCatalogSlice.stop(true);
      userBadgesSlice.rt.subscribers.clear();
      userBadgesSlice.stop(true);
      progressionSlice.rt.subscribers.clear();
      progressionSlice.stop(true);
      incomingRequestsSlice.rt.subscribers.clear();
      incomingRequestsSlice.stop(true);
      raceInvitesSlice.rt.subscribers.clear();
      raceInvitesSlice.stop(true);
      friendshipsSlice.rt.subscribers.clear();
      friendshipsSlice.stop(true);
      detailsSubscribers.clear();
      stopFriendDetails();
      eligibleCache = null;
      eligibleInFlight = null;
    },
  };
}

interface FriendshipDoc {
  fromUid: string;
  toUid: string;
}

function createFirebaseRunnerDataDeps(): RunnerDataStoreDeps {
  return {
    subscribeRunnerProfiles(uid, onNext) {
      let directProfiles: RunnerProfile[] = [];
      let claimedProfiles: RunnerProfile[] = [];
      let directReady = false;
      let claimsReady = false;

      const publish = () => {
        if (!directReady && !claimsReady) return;
        const directRaceIds = new Set(directProfiles.map((item) => item.raceId));
        onNext([
          ...directProfiles,
          ...claimedProfiles.filter((item) => !directRaceIds.has(item.raceId)),
        ]);
      };

      const unsubProfiles = onSnapshot(
        query(collection(db, 'runners'), where('uid', '==', uid)),
        (snapshot) => {
          directProfiles = snapshot.docs.map((docSnap) => docSnap.data() as RunnerProfile);
          directReady = true;
          publish();
        },
        (err) => {
          console.warn('Runner profiles listener failed:', err.message);
          directProfiles = [];
          directReady = true;
          publish();
        },
      );

      const unsubClaims = onSnapshot(
        query(collection(db, 'runnerClaims'), where('uid', '==', uid)),
        (snapshot) => {
          claimedProfiles = snapshot.docs
            .map((docSnap) => docSnap.data()?.runner as RunnerProfile | undefined)
            .filter((runner): runner is RunnerProfile => Boolean(runner));
          claimsReady = true;
          publish();
        },
        (err) => {
          console.warn('Runner bib claims listener failed:', err.message);
          claimedProfiles = [];
          claimsReady = true;
          publish();
        },
      );

      return () => {
        unsubProfiles();
        unsubClaims();
      };
    },

    subscribeRecordedRuns(uid, onNext) {
      return subscribeMyRecordedRuns(uid, onNext);
    },

    subscribeBadgeCatalog(onNext) {
      return subscribeBadgeCatalog(
        (snap) => onNext(snap.badges, snap.loaded, snap.error),
        { includeArchived: false },
      );
    },

    subscribeUserBadges(uid, onNext) {
      return subscribeUserBadges(uid, (snap) => {
        onNext(snap.awards, snap.loaded, snap.error);
      });
    },

    subscribeAthleteProgression(uid, onNext) {
      return subscribeAthleteProgression(uid, (snap) => {
        onNext(snap.progression);
      });
    },

    subscribeIncomingRequests(uid, onNext) {
      return onSnapshot(
        query(
          collection(db, 'friendRequests'),
          where('toUid', '==', uid),
          where('status', '==', 'pending'),
        ),
        (snapshot) => {
          const items: InboxFriendRequestItem[] = [];
          snapshot.forEach((docSnap) => {
            const data = docSnap.data() as InboxFriendRequestItem & { status?: string };
            if (data.status === 'pending') {
              items.push({
                fromUid: data.fromUid,
                toUid: data.toUid,
                fromUsername: data.fromUsername,
                fromDisplayName: data.fromDisplayName,
                createdAt: data.createdAt,
              });
            }
          });
          items.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
          onNext(items);
        },
        (error) => {
          console.warn('[runnerDataStore] friendRequests listener failed:', error);
          onNext([]);
        },
      );
    },

    subscribeRaceInvites(uid, onNext) {
      return onSnapshot(
        query(
          collection(db, 'raceInvites'),
          where('toUid', '==', uid),
          where('status', '==', 'pending'),
        ),
        (snapshot) => {
          const items: InboxRaceInviteItem[] = [];
          snapshot.forEach((docSnap) => {
            const data = docSnap.data() as InboxRaceInviteItem & { status?: string };
            if (data.status === 'pending') {
              items.push({
                fromUid: data.fromUid,
                toUid: data.toUid,
                raceId: data.raceId,
                raceName: data.raceName,
                raceDate: data.raceDate,
                fromDisplayName: data.fromDisplayName,
                createdAt: data.createdAt,
              });
            }
          });
          items.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
          onNext(items);
        },
        (error) => {
          console.warn('[runnerDataStore] raceInvites listener failed:', error);
          onNext([]);
        },
      );
    },

    subscribeFriendships(uid, onNext) {
      return onSnapshot(
        query(collection(db, 'friendships'), where('members', 'array-contains', uid)),
        (snapshot) => {
          const friendUids = new Set<string>();
          snapshot.forEach((docSnap) => {
            const data = docSnap.data() as FriendshipDoc;
            const friendUid = data.fromUid === uid ? data.toUid : data.fromUid;
            if (friendUid && friendUid !== uid) {
              friendUids.add(friendUid);
            }
          });
          onNext(Array.from(friendUids));
        },
        (error) => {
          console.warn('[runnerDataStore] friendships listener failed:', error);
          onNext([]);
        },
      );
    },

    subscribeFriendDoc(friendUid, onProfile, onActivity) {
      const unsubProfile = onSnapshot(
        doc(db, 'friendProfiles', friendUid),
        (profileSnap) => {
          onProfile(profileSnap.exists() ? (profileSnap.data() as FriendProfile) : null);
        },
        (error) => {
          console.warn('[runnerDataStore] friendProfiles listener failed:', error);
        },
      );
      const unsubActivity = onSnapshot(
        doc(db, 'friendActivities', friendUid),
        (activitySnap) => {
          onActivity(activitySnap.exists() ? (activitySnap.data() as FriendActivity) : null);
        },
        (error) => {
          console.warn('[runnerDataStore] friendActivities listener failed:', error);
        },
      );
      return () => {
        unsubProfile();
        unsubActivity();
      };
    },

    fetchEligibleBadges,
  };
}

let defaultStore: ReturnType<typeof createRunnerDataStore> | null = null;

export function getRunnerDataStore() {
  if (!defaultStore) {
    defaultStore = createRunnerDataStore(createFirebaseRunnerDataDeps());
  }
  return defaultStore;
}

export function clearRunnerDataCache(): void {
  defaultStore?.clearAll();
}

registerSessionCleanup(clearRunnerDataCache);
