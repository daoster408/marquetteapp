import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  AppSettings,
  BleedingLevel,
  CloudMode,
  CloudUser,
  CoupleMember,
  Cycle,
  DayLog,
  MigrationSnapshot,
  MonitorReading,
  SharedAppSettings,
} from '../types';
import {
  addDaysToISO,
  findPeakDay,
  generateId,
  getCycleDay,
  getTodayISO,
} from '../utils/marquetteAlgorithm';
import { getCyclePeakDay, normalizeCycleData, sortCycleDays } from '../utils/cycleData';
import { generateMockCycles } from '../utils/mockData';
import { parseCSVData } from '../utils/importData';
import { canUploadMigration, createMigrationSnapshot, FreshStartReview, reviewExtension, sameCycle, validateFreshStart } from '../services/cloudSync/migration';
import { CloudRepository, getActiveMember, GoogleCredentials, isOwner, SessionReadError } from '../services/cloudSync/repository';
import { ChartEdit, ChartScope, isTransient, matchesScope, overlayEdits, PendingEdit } from '../services/cloudSync/edits';

const defaultSettings: AppSettings = {
  conservativeMode: false,
  notificationsEnabled: true,
  intention: 'TTA',
  appLockEnabled: false,
};

let authUnsubscribe: (() => void) | null = null;
let workspaceUnsubscribe: (() => void) | null = null;
let cloudRepository: CloudRepository | null = null;
let authRestoreTimeout: ReturnType<typeof setTimeout> | null = null;
let workspaceSyncTimeout: ReturnType<typeof setTimeout> | null = null;
let sessionGeneration = 0;
let workspaceGeneration = 0;

function stopWorkspaceSubscription() {
  workspaceGeneration++;
  workspaceUnsubscribe?.();
  workspaceUnsubscribe = null;
  if (workspaceSyncTimeout) clearTimeout(workspaceSyncTimeout);
}

function getCloudRepository(): CloudRepository {
  if (!cloudRepository) {
    cloudRepository = require('../services/cloudSync/firestoreRepository').firestoreCycleRepository;
  }

  return cloudRepository as CloudRepository;
}

function getCurrentCycleId(cycles: Cycle[]): string | null {
  const current = [...cycles]
    .filter(cycle => !cycle.isComplete)
    .sort((a, b) => b.startDate.localeCompare(a.startDate))[0];

  return current?.id || null;
}

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    const code = (error as { code?: string }).code;
    if (code === 'auth/account-exists-with-different-credential') {
      return 'That Google email already has a password account. Sign in with email/password for now; Google account linking still needs one more app update.';
    }
    if (code === 'auth/invalid-credential') {
      return 'Google sign-in returned an invalid credential for Firebase. Try again after reopening the app.';
    }
    return error.message;
  }

  return 'Something went wrong.';
}

interface CycleState {
  // Local/screen-facing data
  cycles: Cycle[];
  currentCycleId: string | null;
  settings: AppSettings;

  // Cloud session/workspace state
  cloudMode: CloudMode;
  cloudConfigured: boolean;
  googleSignInConfigured: boolean;
  cloudUser: CloudUser | null;
  activeCoupleId: string | null;
  members: CoupleMember[];
  cloudError: string | null;
  latestInviteCode: string | null;
  pendingLocalMigration: MigrationSnapshot | null;
  pendingMigrationCoupleId: string | null;
  extensionOwnerUid: string | null;
  cycleDataSource: 'local' | 'cloud';
  cachedScope: ChartScope | null;
  pendingEdits: PendingEdit[];
  syncDeviceId: string;
  migrationDismissedCoupleIds: string[];
  migrationCompletedCoupleIds: string[];

  // Cloud actions
  initializeCloudSync: () => void;
  retryCloudSync: () => void;
  signInWithEmail: (email: string, password: string) => Promise<void>;
  signUpWithEmail: (email: string, password: string, displayName?: string) => Promise<void>;
  signInWithGoogle: (credentials: GoogleCredentials) => Promise<void>;
  signOutUser: () => Promise<void>;
  createCloudWorkspace: () => Promise<void>;
  uploadLocalDataToCloud: () => Promise<void>;
  dismissLocalMigration: () => void;
  createSpouseInviteCode: () => Promise<void>;
  joinWorkspaceWithInvite: (inviteCode: string) => Promise<void>;
  removeWorkspaceMember: (memberUid: string) => Promise<void>;
  deleteCloudWorkspace: () => Promise<void>;
  clearCloudError: () => void;
  isCurrentUserOwner: () => boolean;

  // Cycle actions
  startNewCycle: (startDate?: string) => void;
  logDay: (reading: MonitorReading, bleeding?: BleedingLevel, notes?: string) => void;
  logDayForDate: (date: string, reading: MonitorReading, bleeding?: BleedingLevel, notes?: string) => void;
  updateSettings: (settings: Partial<AppSettings>) => void;
  markMonitorReset: (date?: string) => void;
  toggleIntercourse: (date: string) => void;
  deleteCompletedCycle: (cycleId: string) => void;
  addCompletedCycle: (cycle: Cycle) => void;

  // Getters
  getCurrentCycle: () => Cycle | null;
  getCompletedCycles: () => Cycle[];
  getTodaysCycleDay: () => number | null;
  getTodaysLog: () => DayLog | null;

  // Reset/import
  freshStartReview: FreshStartReview | null;
  freshStartBusy: boolean;
  stageFreshStart: (review: FreshStartReview) => void;
  cancelFreshStart: () => void;
  confirmFreshStart: () => Promise<boolean | null>;
  resetAllData: () => void;
  restoreBackupData: (backup: Pick<CycleState, 'cycles' | 'currentCycleId' | 'settings'>) => void;

  // Developer actions
  loadMockCycles: () => void;
  importCyclesFromCSV: (csvContent: string) => void;
}

function checkFreshStart(state: CycleState, { uid, coupleId, previous }: FreshStartReview) {
  if (state.cloudMode !== 'ready' || state.cloudUser?.uid !== uid || state.activeCoupleId !== coupleId ||
      !matchesScope(state.cachedScope, uid, coupleId) || !isOwner(state.members, uid) ||
      state.members.some(member => !member.removedAt && member.uid !== uid) ||
      state.cycles.length !== 1 || !sameCycle(previous, state.cycles[0])) {
    throw new Error('Start Fresh requires an online owner, no other active members and one unchanged test cycle.');
  }
  if (state.pendingEdits.some(item => matchesScope(item, uid, coupleId))) {
    throw new Error('Wait for pending changes to sync before starting fresh.');
  }
}

// Bound the read itself, not rehydrate(): a late native result must never
// hydrate stale data over a successful retry.
async function readSavedState(key: string): Promise<string | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      AsyncStorage.getItem(key),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Device storage timed out.')), 10000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export const useCycleStore = create<CycleState>()(
  persist(
    (set, get) => {
      const setCloudError = (error: unknown) => {
        set({ cloudError: getErrorMessage(error) });
      };

      const canEditChart = () => {
        const state = get();
        if (state.freshStartBusy) return false;
        if (state.cloudMode === 'local' && !state.cloudConfigured) return true;
        if ((state.cloudMode === 'ready' || state.cloudMode === 'cached') &&
            matchesScope(state.cachedScope, state.cloudUser?.uid, state.activeCoupleId)) return true;
        set({ cloudError: 'Your chart is not ready to save changes. Retry the connection first.' });
        return false;
      };

      let retryTimer: ReturnType<typeof setTimeout> | undefined;
      let inFlight: PendingEdit | null = null;
      const saving = new Set<string>();

      const reconnect = () => {
        stopWorkspaceSubscription();
        clearTimeout(retryTimer);
        set({ cloudMode: 'cached', cloudError: null });
        retryTimer = setTimeout(() => get().retryCloudSync(), 15000);
      };

      const connectionFailed = (error: Error) => {
        const state = get();
        if (isTransient(error) && matchesScope(state.cachedScope, state.cloudUser?.uid, state.activeCoupleId)) {
          reconnect();
          return;
        }
        stopWorkspaceSubscription();
        clearTimeout(retryTimer);
        set({
          cloudMode: 'error',
          cloudError: getErrorMessage(error),
          ...(error instanceof SessionReadError
            ? { cloudUser: null, activeCoupleId: null, members: [], latestInviteCode: null }
            : { cachedScope: null }),
        });
      };

      const flush = async (): Promise<void> => {
        const { cloudMode, cloudUser, activeCoupleId, pendingEdits } = get();
        if (inFlight || cloudMode !== 'ready') return;
        const next = pendingEdits.find(item => matchesScope(item, cloudUser?.uid, activeCoupleId));
        if (!next || saving.has(next.id)) return;
        const generation = workspaceGeneration;
        inFlight = next;
        try {
          await getCloudRepository().commitEdit(next);
          set(state => ({ pendingEdits: state.pendingEdits.filter(item => item.id !== next.id) }));
        } catch (error) {
          if (generation === workspaceGeneration) {
            connectionFailed(isTransient(error) ? error as Error :
              new Error('A change could not be saved. It remains on this device. Check family access and retry.'));
          }
        } finally {
          inFlight = null;
          void flush();
        }
      };

      const record = (patch: Partial<CycleState>, edit: ChartEdit) => {
        const { cachedScope, cloudMode, syncDeviceId, pendingEdits } = get();
        if (cloudMode === 'local' || !cachedScope) {
          set(patch);
          return;
        }
        const change = { ...cachedScope, deviceId: syncDeviceId, id: generateId(), edit };
        // Keep the optimistic chart and its replay operation in one storage write.
        saving.add(change.id);
        const persisted = set({ ...patch, pendingEdits: [...pendingEdits, change] });
        void Promise.resolve(persisted).then(() => {
          saving.delete(change.id);
          void flush();
        }, () => {
          saving.delete(change.id);
          connectionFailed(new Error('Device storage failed. Do not close the app. Free space and retry.'));
        });
      };

      const subscribeToWorkspace = (coupleId: string) => {
        stopWorkspaceSubscription();
        const generation = workspaceGeneration;

        workspaceUnsubscribe = getCloudRepository().subscribeToWorkspace(
          coupleId,
          data => {
            if (generation !== workspaceGeneration) return;
            workspaceSyncTimeout && clearTimeout(workspaceSyncTimeout);
            const activeMember = getActiveMember(data.members, get().cloudUser?.uid);
            const localSettings = get().settings;

            if (!data.couple || data.couple.id !== coupleId || data.couple.deletedAt || !activeMember) {
              stopWorkspaceSubscription();
              set({
                cloudMode: 'workspace-required',
                freshStartReview: null,
                cachedScope: null,
                activeCoupleId: null,
                members: data.members,
                cycles: [],
                currentCycleId: null,
              });
              return;
            }

            const uid = activeMember.uid;
            const pending = get().pendingEdits.filter(item => matchesScope(item, uid, coupleId));
            const chart = overlayEdits(data.cycles, data.settings, pending);
            clearTimeout(retryTimer);
            set({
              cloudMode: 'ready',
              cachedScope: { uid, coupleId },
              activeCoupleId: coupleId,
              members: data.members,
              cycles: chart.cycles,
              cycleDataSource: 'cloud',
              currentCycleId: getCurrentCycleId(chart.cycles),
              settings: {
                ...localSettings,
                ...chart.settings,
              },
              pendingLocalMigration:
                (!get().pendingMigrationCoupleId || get().pendingMigrationCoupleId === coupleId) &&
                (get().migrationDismissedCoupleIds.includes(coupleId) ||
                get().migrationCompletedCoupleIds.includes(coupleId))
                  ? null
                  : get().pendingLocalMigration,
              cloudError: null,
            });
            void flush();
          },
          error => {
            if (generation !== workspaceGeneration) return;
            connectionFailed(error);
          }
        );

        workspaceSyncTimeout = setTimeout(() => {
          const state = get();
          if (generation === workspaceGeneration && state.cloudMode === 'cached' && state.activeCoupleId === coupleId) {
            reconnect();
          } else if (generation === workspaceGeneration && state.cloudMode === 'syncing' && state.activeCoupleId === coupleId) {
            stopWorkspaceSubscription();
            set({
              cloudMode: 'error',
              cloudError: 'Cloud sync is taking too long. Check your connection and retry.',
            });
          }
        }, 20000);
      };

      return {
        cycles: [],
        currentCycleId: null,
        settings: defaultSettings,
        cloudMode: 'local',
        cloudConfigured: false,
        googleSignInConfigured: false,
        cloudUser: null,
        activeCoupleId: null,
        members: [],
        cloudError: null,
        latestInviteCode: null,
        freshStartReview: null,
        freshStartBusy: false,
        pendingLocalMigration: null,
        pendingMigrationCoupleId: null,
        extensionOwnerUid: null,
        cycleDataSource: 'local',
        cachedScope: null,
        pendingEdits: [],
        syncDeviceId: generateId(),
        migrationDismissedCoupleIds: [],
        migrationCompletedCoupleIds: [],

        initializeCloudSync: () => {
          if (authUnsubscribe) return;
          clearTimeout(retryTimer);
          const generation = ++sessionGeneration;
          let repository: CloudRepository;
          try {
            repository = getCloudRepository();
          } catch (error) {
            set({
              cloudConfigured: false,
              googleSignInConfigured: false,
              cloudMode: 'error',
              cloudError: getErrorMessage(error),
            });
            return;
          }

          const cloudConfigured = repository.isConfigured();
          const googleSignInConfigured = repository.isGoogleSignInConfigured();
          const migrationSnapshot = get().cycleDataSource === 'local' ? createMigrationSnapshot(
            get().cycles,
            get().currentCycleId,
            get().settings
          ) : get().pendingLocalMigration;

          set({
            cloudConfigured,
            googleSignInConfigured,
            pendingLocalMigration: migrationSnapshot,
            cloudMode: cloudConfigured ? (get().cloudMode === 'cached' ? 'cached' : 'restoring-auth') : 'local',
          });

          if (!cloudConfigured) {
            if (get().cycleDataSource === 'cloud') {
              set({ cloudMode: 'error', cloudError: 'Cloud configuration is missing. Your saved chart has not been changed.' });
            }
            return;
          }
          const startAuthRestoreTimer = () => {
            if (authRestoreTimeout) clearTimeout(authRestoreTimeout);
            authRestoreTimeout = setTimeout(() => {
              if (generation !== sessionGeneration) return;
              if (get().cloudMode === 'cached') {
                reconnect();
              } else if (get().cloudMode === 'restoring-auth') {
                set({
                  cloudMode: 'error',
                  cloudError: 'Your session could not be restored yet. Check your connection and retry.',
                });
              }
            }, 15000);
          };
          startAuthRestoreTimer();

          try {
            authUnsubscribe = repository.subscribeToAuth(
              user => {
                if (generation !== sessionGeneration) return;
                authRestoreTimeout && clearTimeout(authRestoreTimeout);
                clearTimeout(retryTimer);
                stopWorkspaceSubscription();

                if (!user) {
                  const lostSession = !!get().cachedScope;
                  set({
                    cloudUser: null,
                    cachedScope: null,
                    activeCoupleId: null,
                    members: [],
                    cloudMode: 'signed-out',
                    freshStartReview: null,
                    cloudError: lostSession ? 'Firebase could not restore your session. Sign in again while connected.' : null,
                    latestInviteCode: null,
                    ...(get().cycleDataSource === 'cloud' ? { cycles: [], currentCycleId: null } : {}),
                  });
                  return;
                }

                const cached = matchesScope(get().cachedScope, user.uid, user.activeCoupleId);
                set({
                  cloudUser: user,
                  freshStartReview: cached ? get().freshStartReview : null,
                  cachedScope: cached ? get().cachedScope : null,
                  members: [],
                  latestInviteCode: null,
                  activeCoupleId: user.activeCoupleId || null,
                  cloudMode: cached ? 'cached' : user.activeCoupleId ? 'syncing' : 'workspace-required',
                  cloudError: null,
                  ...(!cached && get().cycleDataSource === 'cloud' ? { cycles: [], currentCycleId: null } : {}),
                });

                if (user.activeCoupleId) {
                  subscribeToWorkspace(user.activeCoupleId);
                }
              },
              error => {
                if (generation !== sessionGeneration) return;
                authRestoreTimeout && clearTimeout(authRestoreTimeout);
                connectionFailed(error);
              },
              uid => {
                if (generation !== sessionGeneration) return;
                stopWorkspaceSubscription();
                const scope = get().cachedScope;
                if (scope && scope.uid === uid && get().cycleDataSource === 'cloud') {
                  set({ cloudMode: 'cached', cloudUser: { uid }, activeCoupleId: scope.coupleId, cloudError: null });
                } else {
                  set({ cloudMode: 'restoring-auth', cachedScope: null, cloudUser: null, activeCoupleId: null, cloudError: null });
                }
                startAuthRestoreTimer();
              },
              get().cycleDataSource === 'cloud' ? get().cachedScope?.uid : undefined
            );
          } catch (error) {
            authRestoreTimeout && clearTimeout(authRestoreTimeout);
            set({
              cloudMode: 'error',
              cloudError: getErrorMessage(error),
            });
          }
        },

        retryCloudSync: () => {
          sessionGeneration++;
          authUnsubscribe?.();
          authUnsubscribe = null;
          if (authRestoreTimeout) clearTimeout(authRestoreTimeout);
          stopWorkspaceSubscription();
          get().initializeCloudSync();
        },

        signInWithEmail: async (email, password) => {
          try {
            await getCloudRepository().signInWithEmail({ email, password });
          } catch (error) {
            setCloudError(error);
            throw error;
          }
        },

        signUpWithEmail: async (email, password, displayName) => {
          try {
            await getCloudRepository().signUpWithEmail({ email, password, displayName });
          } catch (error) {
            setCloudError(error);
            throw error;
          }
        },

        signInWithGoogle: async credentials => {
          try {
            await getCloudRepository().signInWithGoogle(credentials);
          } catch (error) {
            setCloudError(error);
            throw error;
          }
        },

        signOutUser: async () => {
          try {
            await getCloudRepository().signOut();
            sessionGeneration++;
            authUnsubscribe?.();
            authUnsubscribe = null;
            if (authRestoreTimeout) clearTimeout(authRestoreTimeout);
            stopWorkspaceSubscription();
            set({
              cloudUser: null,
              cachedScope: null,
              activeCoupleId: null,
              members: [],
              cloudMode: get().cloudConfigured ? 'signed-out' : 'local',
              freshStartReview: null,
              latestInviteCode: null,
              ...(get().cycleDataSource === 'cloud' ? { cycles: [], currentCycleId: null } : {}),
            });
            get().initializeCloudSync();
          } catch (error) {
            setCloudError(error);
          }
        },

        createCloudWorkspace: async () => {
          const user = get().cloudUser;
          if (!user) return;

          try {
            const coupleId = await getCloudRepository().createWorkspace(user, get().settings);
            const updatedUser = { ...user, activeCoupleId: coupleId };
            set({
              cloudUser: updatedUser,
              activeCoupleId: coupleId,
              cloudMode: 'syncing',
              cloudError: null,
            });
            subscribeToWorkspace(coupleId);
          } catch (error) {
            setCloudError(error);
          }
        },

        uploadLocalDataToCloud: async () => {
          const { activeCoupleId, cloudUser, pendingLocalMigration, cycles, migrationCompletedCoupleIds } = get();
          if (!activeCoupleId || !cloudUser || get().cloudMode !== 'ready') return;
          if (get().pendingMigrationCoupleId && get().pendingMigrationCoupleId !== activeCoupleId) return;
          const generation = sessionGeneration;

          if (get().pendingEdits.some(item => matchesScope(item, cloudUser.uid, activeCoupleId))) {
            set({ cloudError: 'Wait for pending changes to sync before uploading.' });
            return;
          }
          const extension = get().extensionOwnerUid !== null;
          if (extension && (get().extensionOwnerUid !== cloudUser.uid || !get().isCurrentUserOwner() || !cycles.length)) {
            set({ cloudError: 'Only the original owner can confirm this import into the existing chart.' });
            return;
          }
          const permission = canUploadMigration(pendingLocalMigration, extension ? [] : cycles);
          if (!permission.allowed || !pendingLocalMigration) {
            set({ cloudError: permission.reason || 'Migration is not available.' });
            return;
          }

          try {
            await getCloudRepository().uploadMigration(activeCoupleId, cloudUser, pendingLocalMigration, extension ? cycles : []);
            if (generation !== sessionGeneration) return;
            set({
              pendingLocalMigration: null,
              pendingMigrationCoupleId: null,
              extensionOwnerUid: null,
              migrationCompletedCoupleIds: [...new Set([...migrationCompletedCoupleIds, activeCoupleId])],
              cloudError: null,
            });
          } catch (error) {
            setCloudError(error);
          }
        },

        dismissLocalMigration: () => {
          const { activeCoupleId, migrationDismissedCoupleIds } = get();
          set({
            pendingLocalMigration: null,
            pendingMigrationCoupleId: null,
            extensionOwnerUid: null,
            migrationDismissedCoupleIds: activeCoupleId
              ? [...new Set([...migrationDismissedCoupleIds, activeCoupleId])]
              : migrationDismissedCoupleIds,
          });
        },

        createSpouseInviteCode: async () => {
          if (get().cloudMode !== 'ready') return;
          const { activeCoupleId, cloudUser, members } = get();
          if (!activeCoupleId || !cloudUser || !isOwner(members, cloudUser.uid)) {
            set({ cloudError: 'Only family chart owners can create invite codes.' });
            return;
          }

          try {
            const code = await getCloudRepository().createInviteCode(activeCoupleId, cloudUser);
            set({ latestInviteCode: code, cloudError: null });
          } catch (error) {
            setCloudError(error);
          }
        },

        joinWorkspaceWithInvite: async inviteCode => {
          const user = get().cloudUser;
          if (!user) return;

          try {
            const coupleId = await getCloudRepository().joinWorkspaceWithInvite(user, inviteCode);
            const updatedUser = { ...user, activeCoupleId: coupleId };
            set({
              cloudUser: updatedUser,
              activeCoupleId: coupleId,
              cloudMode: 'syncing',
              cloudError: null,
            });
            subscribeToWorkspace(coupleId);
          } catch (error) {
            setCloudError(error);
          }
        },

        removeWorkspaceMember: async memberUid => {
          if (get().cloudMode !== 'ready') return;
          const { activeCoupleId, cloudUser, members } = get();
          if (!activeCoupleId || !cloudUser || !isOwner(members, cloudUser.uid)) {
            set({ cloudError: 'Only family chart owners can remove members.' });
            return;
          }

          try {
            await getCloudRepository().removeMember(activeCoupleId, cloudUser, memberUid);
          } catch (error) {
            setCloudError(error);
          }
        },

        deleteCloudWorkspace: async () => {
          if (get().cloudMode !== 'ready') return;
          const { activeCoupleId, cloudUser, members } = get();
          if (!activeCoupleId || !cloudUser || !isOwner(members, cloudUser.uid)) {
            set({ cloudError: 'Only family chart owners can delete the family chart.' });
            return;
          }

          try {
            await getCloudRepository().deleteWorkspace(activeCoupleId, cloudUser);
            stopWorkspaceSubscription();
            set({
              activeCoupleId: null,
              cachedScope: null,
              members: [],
              cycles: [],
              currentCycleId: null,
              cloudMode: 'workspace-required',
            });
          } catch (error) {
            setCloudError(error);
          }
        },

        clearCloudError: () => set({ cloudError: null }),

        isCurrentUserOwner: () => {
          const { cloudUser, members } = get();
          return isOwner(members, cloudUser?.uid);
        },

        startNewCycle: (startDate?: string) => {
          if (!canEditChart()) return;
          const today = startDate || getTodayISO();
          const state = get();
          const currentCycle = state.currentCycleId
            ? state.cycles.find(c => c.id === state.currentCycleId)
            : null;

          if (today > getTodayISO() || (currentCycle && today <= currentCycle.startDate)) {
            return;
          }

          let updatedCycles = [...state.cycles];

          if (state.currentCycleId) {
            updatedCycles = updatedCycles.map(cycle => {
              if (cycle.id !== state.currentCycleId) return cycle;

              const prevEndDate = addDaysToISO(today, -1);
              const cycleLength = getCycleDay(cycle, prevEndDate);
              const days = sortCycleDays(cycle.days);
              const peakDay = getCyclePeakDay({ ...cycle, days });
              const lutealPhaseLength = peakDay && cycleLength > peakDay
                ? cycleLength - peakDay
                : undefined;
              const completedCycle = {
                ...cycle,
                days,
                peakDay,
                endDate: prevEndDate,
                cycleLength,
                lutealPhaseLength,
                isComplete: true,
              };
              return completedCycle;
            });
          }

          const newCycle: Cycle = {
            id: generateId(),
            startDate: today,
            days: [],
            isComplete: false,
          };
          record({
            cycles: [...updatedCycles, newCycle],
            currentCycleId: newCycle.id,
          }, {
            kind: 'add', cycle: newCycle,
            closing: currentCycle ? { id: currentCycle.id, endDate: addDaysToISO(today, -1) } : undefined,
          });
        },

        logDay: (reading, bleeding, notes) => {
          get().logDayForDate(getTodayISO(), reading, bleeding, notes);
        },

        logDayForDate: (date, reading, bleeding, notes) => {
          if (!canEditChart()) return;
          const state = get();
          if (!state.currentCycleId) return;

          const currentCycle = state.cycles.find(c => c.id === state.currentCycleId);
          if (!currentCycle) return;

          const cycleDay = getCycleDay(currentCycle, date);
          const existingPeakDay = findPeakDay(currentCycle.days);
          const isAutoPeak = existingPeakDay !== null &&
            cycleDay === existingPeakDay + 1 &&
            reading === 'peak';

          const newLog: DayLog = {
            date,
            cycleDay,
            reading,
            bleeding,
            notes,
            isAutoPeak,
          };

          const existingIndex = currentCycle.days.findIndex(d => d.date === date);
          let updatedDays: DayLog[];

          if (existingIndex >= 0) {
            updatedDays = [...currentCycle.days];
            updatedDays[existingIndex] = {
              ...updatedDays[existingIndex],
              ...newLog,
              intercourse: updatedDays[existingIndex].intercourse,
            };
          } else {
            updatedDays = sortCycleDays([...currentCycle.days, newLog]);
          }

          const peakDay = findPeakDay(updatedDays) ?? undefined;
          const updatedCycles = state.cycles.map(cycle => {
            if (cycle.id !== state.currentCycleId) return cycle;
            return { ...cycle, days: updatedDays, peakDay };
          });

          record({ cycles: updatedCycles }, {
            kind: 'day', field: 'log', cycleId: currentCycle.id, day: updatedDays.find(day => day.date === date)!,
          });
        },

        updateSettings: newSettings => {
          const changesShared = 'conservativeMode' in newSettings || 'intention' in newSettings;
          if (changesShared && !canEditChart()) return;
          const settings = { ...get().settings, ...newSettings };
          const sharedSettings: Partial<SharedAppSettings> = {};
          if ('conservativeMode' in newSettings) sharedSettings.conservativeMode = newSettings.conservativeMode;
          if ('intention' in newSettings) sharedSettings.intention = newSettings.intention;

          if (changesShared) record({ settings }, { kind: 'settings', values: sharedSettings });
          else set({ settings });
        },

        markMonitorReset: (date?: string) => {
          if (!canEditChart()) return;
          const state = get();
          if (!state.currentCycleId) return;

          const resetDate = date || getTodayISO();
          const currentCycle = state.cycles.find(c => c.id === state.currentCycleId);
          if (!currentCycle) return;

          const cycleDay = getCycleDay(currentCycle, resetDate);
          const resetLog: DayLog = {
            date: resetDate,
            cycleDay,
            reading: 'none',
            isMonitorReset: true,
            notes: 'Monitor reset - set to CD4',
          };

          const existingIndex = currentCycle.days.findIndex(d => d.date === resetDate);
          const updatedDays = existingIndex >= 0
            ? currentCycle.days.map((day, index) => index === existingIndex
              ? { ...day, ...resetLog, intercourse: day.intercourse }
              : day)
            : sortCycleDays([...currentCycle.days, resetLog]);

          const peakDay = findPeakDay(updatedDays) ?? undefined;
          const updatedCycle = { ...currentCycle, days: updatedDays, peakDay };
          record({
            cycles: state.cycles.map(cycle => cycle.id === state.currentCycleId ? updatedCycle : cycle),
          }, {
            kind: 'day', field: 'log', cycleId: currentCycle.id, day: updatedDays.find(day => day.date === resetDate)!,
          });
        },

        toggleIntercourse: date => {
          if (!canEditChart()) return;
          const state = get();
          if (!state.currentCycleId) return;

          const currentCycle = state.cycles.find(c => c.id === state.currentCycleId);
          if (!currentCycle) return;

          const existingIndex = currentCycle.days.findIndex(d => d.date === date);
          const updatedDays = existingIndex >= 0
            ? currentCycle.days.map((day, index) => index === existingIndex
              ? { ...day, intercourse: !day.intercourse }
              : day)
            : sortCycleDays([
                ...currentCycle.days,
                {
                  date,
                  cycleDay: getCycleDay(currentCycle, date),
                  reading: 'none',
                  intercourse: true,
                },
              ]);

          const updatedCycle = { ...currentCycle, days: updatedDays };
          record({
            cycles: state.cycles.map(cycle => cycle.id === state.currentCycleId ? updatedCycle : cycle),
          }, {
            kind: 'day', field: 'intercourse', cycleId: currentCycle.id, day: updatedDays.find(day => day.date === date)!,
          });
        },

        deleteCompletedCycle: cycleId => {
          if (!canEditChart()) return;
          const state = get();
          const cycleToDelete = state.cycles.find(cycle => cycle.id === cycleId);

          if (!cycleToDelete || !cycleToDelete.isComplete || cycleId === state.currentCycleId) {
            return;
          }

          record({
            cycles: state.cycles.filter(cycle => cycle.id !== cycleId),
          }, { kind: 'delete', cycleId });
        },

        addCompletedCycle: cycle => {
          if (!canEditChart()) return;
          const normalized = normalizeCycleData(cycle);
          record({
            cycles: [...get().cycles, normalized].sort((a, b) => a.startDate.localeCompare(b.startDate)),
          }, { kind: 'add', cycle: normalized });
        },

        getCurrentCycle: () => {
          const state = get();
          if (!state.currentCycleId) return null;
          return state.cycles.find(c => c.id === state.currentCycleId) || null;
        },

        getCompletedCycles: () => get().cycles.filter(c => c.isComplete),

        getTodaysCycleDay: () => {
          const currentCycle = get().getCurrentCycle();
          if (!currentCycle) return null;
          return getCycleDay(currentCycle, getTodayISO());
        },

        getTodaysLog: () => {
          const currentCycle = get().getCurrentCycle();
          if (!currentCycle) return null;
          return currentCycle.days.find(d => d.date === getTodayISO()) || null;
        },

        resetAllData: () => {
          if (get().cloudConfigured || get().cloudMode !== 'local') return;
          set({
            cycles: [],
            currentCycleId: null,
            settings: defaultSettings,
            pendingLocalMigration: null,
            pendingMigrationCoupleId: null,
            cycleDataSource: 'local',
          });
        },

        stageFreshStart: review => {
          const state = get();
          if (state.freshStartBusy || state.freshStartReview) throw new Error('An import is already in progress.');
          checkFreshStart(state, review);
          validateFreshStart(review.backup, review.previous);
          set({ freshStartReview: review });
        },

        cancelFreshStart: () => {
          if (!get().freshStartBusy) set({ freshStartReview: null });
        },

        confirmFreshStart: async () => {
          const state = get();
          const review = state.freshStartReview;
          if (state.freshStartBusy || !review) return null;
          set({ freshStartBusy: true });
          try {
            checkFreshStart(get(), review);
            const verified = await getCloudRepository().replaceTestCycle(review);
            if (get().freshStartReview !== review) return null;
            return verified;
          } finally {
            set({ freshStartBusy: false, freshStartReview: null });
          }
        },

        restoreBackupData: backup => {
          const cycles = backup.cycles.map(normalizeCycleData);
          const state = get();
          if (state.cloudConfigured || state.cloudMode !== 'local') {
            if (state.cloudMode !== 'ready' || !state.activeCoupleId) {
              throw new Error('Connect to your family chart before importing a backup.');
            }
            if (state.pendingEdits.some(item => matchesScope(item, state.cloudUser?.uid, state.activeCoupleId))) {
              throw new Error('Wait for pending changes to sync before importing.');
            }
            if (state.cycles.length && (!state.isCurrentUserOwner() || !cycles.length)) {
              throw new Error('This family chart already has data. Only the owner can add missing history from a backup.');
            }
            if (!cycles.length) throw new Error('This backup has no cycles to upload.');
            const plan = reviewExtension(cycles, state.cycles);
            if (!plan.writes.length) throw new Error('Your family chart already has this history.');
            set({
              pendingLocalMigration: createMigrationSnapshot(cycles, backup.currentCycleId, backup.settings),
              pendingMigrationCoupleId: state.activeCoupleId,
              extensionOwnerUid: state.cycles.length ? state.cloudUser!.uid : null,
              migrationDismissedCoupleIds: state.migrationDismissedCoupleIds.filter(id => id !== state.activeCoupleId),
              migrationCompletedCoupleIds: state.migrationCompletedCoupleIds.filter(id => id !== state.activeCoupleId),
              cloudError: null,
            });
            return;
          }
          set({
            cycles,
            currentCycleId: backup.currentCycleId,
            settings: { ...backup.settings, appLockEnabled: state.settings.appLockEnabled },
            pendingLocalMigration: createMigrationSnapshot(cycles, backup.currentCycleId, backup.settings),
            pendingMigrationCoupleId: null,
            cycleDataSource: 'local',
          });
        },

        loadMockCycles: () => {
          if (get().cloudConfigured || get().cloudMode !== 'local') return;
          const { cycles, currentCycleId } = generateMockCycles();
          get().restoreBackupData({ cycles, currentCycleId, settings: defaultSettings });
        },

        importCyclesFromCSV: csvContent => {
          if (get().cloudConfigured && get().cycles.length) throw new Error('CSV import requires an empty family chart.');
          const { cycles, currentCycleId } = parseCSVData(csvContent);
          get().restoreBackupData({ cycles, currentCycleId, settings: get().settings });
        },
      };
    },
    {
      name: 'marquette-storage',
      storage: createJSONStorage(() => ({
        getItem: readSavedState,
        setItem: AsyncStorage.setItem,
        removeItem: AsyncStorage.removeItem,
      })),
      skipHydration: true,
      partialize: state => ({
        cycles: state.cycles,
        currentCycleId: state.currentCycleId,
        settings: state.settings,
        cycleDataSource: state.cycleDataSource,
        cachedScope: state.cachedScope,
        syncDeviceId: state.syncDeviceId,
        pendingEdits: state.pendingEdits,
        pendingLocalMigration: state.pendingLocalMigration,
        pendingMigrationCoupleId: state.pendingMigrationCoupleId,
        extensionOwnerUid: state.extensionOwnerUid,
        migrationDismissedCoupleIds: state.migrationDismissedCoupleIds,
        migrationCompletedCoupleIds: state.migrationCompletedCoupleIds,
      }),
    }
  )
);

export async function initializeAppStore() {
  if (!useCycleStore.persist.hasHydrated()) {
    await useCycleStore.persist.rehydrate();
  }
  if (!useCycleStore.persist.hasHydrated()) {
    throw new Error('Saved data could not be opened. Retry without clearing app storage.');
  }
  useCycleStore.getState().initializeCloudSync();
}
