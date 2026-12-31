import { ChartConflictError, overlayEdits, PendingEdit } from '../services/cloudSync/edits';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { captureImportTarget, initializeAppStore, useCycleStore } from '../store';
import { firestoreCycleRepository } from '../services/cloudSync/firestoreRepository';
import { SessionReadError } from '../services/cloudSync/repository';
import { CloudUser, CloudWorkspaceData, Cycle } from '../types';

jest.mock('../appVariant', () => ({ isDogfoodInstall: () => true, isDogfoodBuild: () => true }));
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('../services/cloudSync/firestoreRepository', () => ({
  firestoreCycleRepository: {
    isConfigured: jest.fn(() => true),
    isGoogleSignInConfigured: jest.fn(() => true),
    subscribeToAuth: jest.fn(),
    subscribeToWorkspace: jest.fn(),
    commitEdit: jest.fn(() => Promise.resolve()),
    uploadMigration: jest.fn(() => Promise.resolve()),
    replaceTestCycle: jest.fn(() => Promise.resolve(true)),
    signOut: jest.fn(() => Promise.resolve()),
  },
}));

const repository = jest.mocked(firestoreCycleRepository);
const initialState = useCycleStore.getState();
const user: CloudUser = { uid: 'owner', activeCoupleId: 'family' };
const cycle: Cycle = { id: 'test-cycle', startDate: '2026-01-01', days: [], isComplete: false };
const workspace: CloudWorkspaceData = {
  couple: { id: 'family', createdBy: 'owner' },
  members: [{ uid: 'owner', role: 'owner' }],
  cycles: [cycle],
  settings: { conservativeMode: false, intention: 'TTA' },
};
let authChanged: (user: CloudUser | null) => void;
let authFailed: (error: Error) => void;
let authRestoring: (uid: string) => void;
let workspaceChanged: (value: CloudWorkspaceData) => void;
let workspaceFailed: (error: Error) => void;

function ready(cycles = [cycle]) {
  authChanged(user);
  workspaceChanged({ ...workspace, cycles });
}

describe('cloud lifecycle regression tests', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    useCycleStore.setState(initialState, true);
    repository.subscribeToAuth.mockImplementation((change, error, restoring) => {
      authChanged = change;
      authFailed = error!;
      authRestoring = restoring!;
      return jest.fn();
    });
    repository.subscribeToWorkspace.mockImplementation((_id, change, error) => {
      workspaceChanged = change;
      workspaceFailed = error;
      return jest.fn();
    });
    useCycleStore.getState().retryCloudSync();
  });

  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  const review = {
    uid: 'owner', coupleId: 'family', previous: cycle,
    backup: {
      currentCycleId: 'import', settings: initialState.settings,
      cycles: [{ ...cycle, id: 'import', days: [{ date: cycle.startDate, cycleDay: 1, reading: 'low' as const }] }],
    },
  };

  it('does not turn an ordinary conflict, cancelled review or sign-out into a replacement', async () => {
    ready();
    const state = useCycleStore.getState();
    expect(() => state.restoreBackupData(review.backup)).toThrow('differs');
    state.stageFreshStart(review);
    state.cancelFreshStart();
    expect(await state.confirmFreshStart()).toBeNull();
    state.stageFreshStart(review);
    authChanged(null);
    expect(useCycleStore.getState().freshStartReview).toBeNull();
    expect(repository.replaceTestCycle).not.toHaveBeenCalled();
  });

  it('blocks replacement while offline, with pending changes, or after another member joins', async () => {
    ready();
    const state = useCycleStore.getState();
    useCycleStore.setState({ cloudMode: 'cached' });
    expect(() => state.stageFreshStart(review)).toThrow('online owner');
    useCycleStore.setState({ cloudMode: 'ready', pendingEdits: [{
      uid: 'owner', coupleId: 'family', deviceId: 'phone', id: 'queued', edit: { kind: 'add', cycle },
    }] });
    expect(() => state.stageFreshStart(review)).toThrow('pending');
    useCycleStore.setState({ pendingEdits: [] });
    state.stageFreshStart(review);
    workspaceChanged({ ...workspace, members: [...workspace.members, { uid: 'spouse', role: 'member' }] });
    await expect(state.confirmFreshStart()).rejects.toThrow('active members');
    expect(repository.replaceTestCycle).not.toHaveBeenCalled();
  });

  it('requires explicit confirmation and submits only once', async () => {
    ready();
    const state = useCycleStore.getState();
    state.stageFreshStart(review);
    expect(repository.replaceTestCycle).not.toHaveBeenCalled();
    const commit = state.confirmFreshStart();
    expect(await state.confirmFreshStart()).toBeNull();
    expect(await commit).toBe(true);
    expect(repository.replaceTestCycle).toHaveBeenCalledTimes(1);
    expect(useCycleStore.getState().freshStartReview).toBeNull();
    expect(useCycleStore.getState().settings).toEqual(state.settings);
  });

  it('keeps auth failures on a retryable screen, not a false signed-out screen', () => {
    authFailed(new Error('Unavailable'));
    expect(useCycleStore.getState().cloudMode).toBe('error');
    expect(repository.signOut).not.toHaveBeenCalled();
    useCycleStore.getState().retryCloudSync();
    ready();
    expect(useCycleStore.getState().cloudMode).toBe('ready');
  });

  it('makes auth and workspace timeouts retryable', () => {
    jest.advanceTimersByTime(15000);
    expect(useCycleStore.getState().cloudMode).toBe('error');
    useCycleStore.getState().retryCloudSync();
    authChanged(user);
    jest.advanceTimersByTime(20000);
    expect(useCycleStore.getState().cloudMode).toBe('error');
    workspaceChanged(workspace);
    expect(useCycleStore.getState().cloudMode).toBe('error');
  });

  it('starts a restore watchdog after a new sign-in, not just at startup', () => {
    authChanged(null);
    authRestoring(user.uid);
    expect(useCycleStore.getState().cloudMode).toBe('restoring-auth');
    jest.advanceTimersByTime(15000);
    expect(useCycleStore.getState().cloudMode).toBe('error');
    expect(repository.signOut).not.toHaveBeenCalled();
  });

  it('ignores callbacks from old sessions after retry', () => {
    ready();
    const staleAuth = authChanged;
    const staleWorkspace = workspaceChanged;
    useCycleStore.getState().retryCloudSync();
    authChanged(null);
    staleAuth(user);
    staleWorkspace(workspace);
    expect(useCycleStore.getState().cloudMode).toBe('signed-out');
    expect(useCycleStore.getState().cycles).toEqual([]);
  });

  it('blocks every chart mutation while sync is in error', () => {
    ready();
    workspaceFailed(new Error('Unavailable'));
    const before = useCycleStore.getState();
    before.logDayForDate('2026-01-02', 'low');
    before.toggleIntercourse('2026-01-02');
    before.markMonitorReset('2026-01-02');
    before.startNewCycle('2026-02-01');
    before.addCompletedCycle({ ...cycle, id: 'older', isComplete: true });
    before.deleteCompletedCycle('older');
    before.updateSettings({ intention: 'TTC' });
    expect(useCycleStore.getState().cycles).toEqual(before.cycles);
    expect(useCycleStore.getState().settings).toEqual(before.settings);
    expect(repository.commitEdit).not.toHaveBeenCalled();
    before.updateSettings({ appLockEnabled: true });
    expect(useCycleStore.getState().settings.appLockEnabled).toBe(true);
  });

  it('stops the chart on write failure, even if an old snapshot arrives later', async () => {
    ready();
    repository.commitEdit.mockRejectedValueOnce(new Error('Permission denied'));
    useCycleStore.getState().logDayForDate('2026-01-02', 'low');
    await jest.advanceTimersByTimeAsync(0);
    expect(useCycleStore.getState().cloudMode).toBe('error');
    workspaceChanged(workspace);
    expect(useCycleStore.getState().cloudMode).toBe('error');
    expect(useCycleStore.getState().cloudError).toContain('could not be saved');
  });

  it('does not interpret cloud cache as new migration data on retry', () => {
    ready();
    useCycleStore.getState().retryCloudSync();
    expect(useCycleStore.getState().pendingLocalMigration).toBeNull();
  });

  const offline = Object.assign(new Error('No connection'), { code: 'unavailable' });
  it('rechecks automatic eligibility locally and preserves a remote log after reconnect', async () => {
    jest.setSystemTime(new Date(2026, 0, 2, 12));
    const source: Cycle = { ...cycle, days: [{ date: cycle.startDate, cycleDay: 1, reading: 'peak' }] };
    ready([source]);
    workspaceFailed(offline);
    const state = useCycleStore.getState();
    expect(state.recordAutoPeak()).toBe(true);
    expect(state.recordAutoPeak()).toBe(false);
    expect(useCycleStore.getState().pendingEdits).toHaveLength(1);
    expect(useCycleStore.getState().pendingEdits[0].edit).toMatchObject({ source: 'automatic' });
    await jest.advanceTimersByTimeAsync(0);
    state.retryCloudSync();
    const manual = { date: '2026-01-02', cycleDay: 2, reading: 'low' as const, notes: 'Example' };
    ready([{ ...source, days: [...source.days, manual] }]);
    expect(state.getTodaysLog()).toEqual(manual);
    await jest.advanceTimersByTimeAsync(0);
    expect(state.getTodaysLog()).toEqual(manual);
    expect(useCycleStore.getState().pendingEdits).toEqual([]);
    expect(state.getRecoveryEdits()).toEqual([]);
    expect(state.recordAutoPeak()).toBe(false);
  });

  it('keeps a manual entry visible when a 2C automatic entry is still pending', () => {
    const manual = { date: '2026-01-02', cycleDay: 2, reading: 'low' as const, notes: 'Manual', intercourse: true };
    const remote: Cycle = { ...cycle, days: [
      { date: cycle.startDate, cycleDay: 1, reading: 'peak' }, manual,
    ] };
    const pending: PendingEdit = {
      id: 'auto', uid: user.uid, deviceId: 'phone', coupleId: 'family',
      edit: { kind: 'day', field: 'log', cycleId: cycle.id, day: {
        date: manual.date, cycleDay: 2, reading: 'peak', notes: 'Auto-recorded 2nd Peak', isAutoPeak: true,
      } },
    };
    const overlay = overlayEdits([remote], workspace.settings, [pending]);
    expect(overlay.cycles).toEqual([remote]);
  });

  it('splits a pending rollover only once, retaining later edits on the new cycle', () => {
    const source: Cycle = { ...cycle, days: [{ date: '2026-01-04', cycleDay: 4, reading: 'high' }] };
    const pending: PendingEdit = { uid: 'owner', coupleId: 'family', id: 'change', deviceId: 'device',
      edit: { kind: 'add', cycle: { ...cycle, id: 'next', startDate: '2026-01-03' },
        closing: { id: cycle.id, endDate: '2026-01-02' } } };
    const applied = overlayEdits([source], workspace.settings, [pending]);
    expect(applied.cycles[0].days).toEqual([]);
    expect(applied.cycles[1].days).toEqual([{ ...source.days[0], cycleDay: 2 }]);
    const newer: Cycle = { ...applied.cycles[1], days: [{ ...applied.cycles[1].days[0], notes: 'Newer' }] };
    const replayed = overlayEdits([applied.cycles[0], newer], workspace.settings, [pending]);
    expect(replayed.cycles).toEqual([applied.cycles[0], newer]);
  });

  it('keeps dependent offline changes for review and resumes unrelated uploads', async () => {
    ready();
    workspaceFailed(offline);
    const state = useCycleStore.getState();
    state.startNewCycle('2026-01-02');
    state.logDayForDate('2026-01-03', 'low', undefined, 'Example');
    state.startNewCycle('2026-01-04');
    state.toggleIntercourse('2026-01-05');
    state.updateSettings({ intention: 'TTC' });
    await jest.advanceTimersByTimeAsync(0);
    repository.commitEdit.mockRejectedValueOnce(new ChartConflictError());
    state.retryCloudSync();
    const remote = [{ ...cycle, id: 'remote' }];
    ready(remote);
    await jest.advanceTimersByTimeAsync(0);
    expect(repository.commitEdit.mock.calls.map(([change]) => change.edit.kind)).toEqual(['add', 'settings']);
    expect(useCycleStore.getState()).toMatchObject({ cloudMode: 'ready', cycles: remote, pendingEdits: [] });
    expect(state.getRecoveryEdits().map(item => item.edit.kind)).toEqual(['add', 'day', 'add', 'day']);
    expect(state.getRecoveryEdits()[1].edit).toMatchObject({ day: { notes: 'Example' } });
    state.retryCloudSync();
    ready(remote);
    await jest.advanceTimersByTimeAsync(0);
    expect(repository.commitEdit).toHaveBeenCalledTimes(2);
  });

  it('persists conflicts privately and dismisses only reviewed edits for the verified account and family', async () => {
    ready();
    repository.commitEdit.mockRejectedValueOnce(new ChartConflictError());
    const state = useCycleStore.getState();
    state.logDayForDate('2026-01-02', 'high');
    await jest.advanceTimersByTimeAsync(0);
    const [copy] = state.getRecoveryEdits();
    expect(copy.edit.kind).toBe('day');
    expect(useCycleStore.getState().cycles).toEqual([cycle]);
    const saved = await AsyncStorage.getItem('marquette-storage');
    useCycleStore.setState(initialState, true);
    await AsyncStorage.setItem('marquette-storage', saved!);
    await useCycleStore.persist.rehydrate();
    state.retryCloudSync();
    expect(state.getRecoveryEdits()).toEqual([]);
    authChanged({ ...user, uid: 'other' });
    workspaceChanged({ ...workspace, members: [{ uid: 'other', role: 'member' }] });
    expect(state.getRecoveryEdits()).toEqual([]);
    state.dismissRecovery([copy.id]);
    authChanged({ ...user, activeCoupleId: 'another' });
    workspaceChanged({ ...workspace, couple: { id: 'another', createdBy: 'owner' } });
    expect(state.getRecoveryEdits()).toEqual([]);
    authChanged(null);
    expect(state.getRecoveryEdits()).toEqual([]);
    ready();
    expect(state.getRecoveryEdits()).toEqual([copy]);
    state.dismissRecovery(['unrelated']);
    expect(state.getRecoveryEdits()).toEqual([copy]);
    state.dismissRecovery([copy.id]);
    expect(state.getRecoveryEdits()).toEqual([]);
    expect(repository.commitEdit).toHaveBeenCalledTimes(1);
  });

  it('locks on a failed identity recheck, retaining the chart for a verified retry only', () => {
    ready();
    workspaceFailed(offline);
    useCycleStore.getState().retryCloudSync();
    authFailed(new SessionReadError('Retry'));
    const locked = useCycleStore.getState();
    expect(locked.cloudMode).toBe('error');
    expect(locked.cloudUser).toBeNull();
    expect(locked.activeCoupleId).toBeNull();
    locked.toggleIntercourse('2026-01-02');
    expect(useCycleStore.getState().pendingEdits).toEqual([]);
    locked.retryCloudSync();
    expect(useCycleStore.getState().cloudMode).toBe('restoring-auth');
    authRestoring(user.uid);
    expect(useCycleStore.getState().cloudMode).toBe('cached');
    expect(useCycleStore.getState().cycles).toEqual([cycle]);
    authChanged(null);
    expect(useCycleStore.getState().cachedScope).toBeNull();
    expect(useCycleStore.getState().cloudMode).toBe('signed-out');
  });

  it('recovers the queue after restart and overlays both phones before sending in order', async () => {
    ready();
    workspaceFailed(offline);
    const state = useCycleStore.getState();
    expect(state.cloudMode).toBe('cached');
    state.logDayForDate('2026-01-02', 'low');
    state.updateSettings({ intention: 'TTC', reminderTime: '07:00' });
    await jest.advanceTimersByTimeAsync(0);
    expect(repository.commitEdit).not.toHaveBeenCalled();
    const saved = await AsyncStorage.getItem('marquette-storage');
    useCycleStore.setState(initialState, true);
    await AsyncStorage.setItem('marquette-storage', saved!);
    await useCycleStore.persist.rehydrate();
    useCycleStore.getState().retryCloudSync();
    expect(useCycleStore.getState().cloudMode).toBe('restoring-auth');
    expect(repository.subscribeToAuth.mock.calls.at(-1)?.[3]).toBe(user.uid);
    authRestoring(user.uid);
    expect(useCycleStore.getState().cloudMode).toBe('cached');
    expect(useCycleStore.getState().cycles[0].days[0].reading).toBe('low');
    authFailed(offline);
    await jest.advanceTimersByTimeAsync(15000);
    expect(repository.commitEdit).not.toHaveBeenCalled();
    authRestoring(user.uid);
    authChanged(user);
    expect(repository.commitEdit).not.toHaveBeenCalled();
    const remote: Cycle = { ...cycle, days: [{ date: '2026-01-01', cycleDay: 1, reading: 'high' }] };
    workspaceChanged({ ...workspace, cycles: [remote] });
    expect(useCycleStore.getState().cycles[0].days.map(day => day.cycleDay)).toEqual([1, 2]);
    expect(useCycleStore.getState().settings.intention).toBe('TTC');
    await jest.advanceTimersByTimeAsync(0);
    expect(repository.commitEdit.mock.calls.map(([item]) => item.edit.kind)).toEqual(['day', 'settings']);
    expect(repository.commitEdit.mock.calls[1][0].edit).toEqual({ kind: 'settings', values: { intention: 'TTC' } });
    expect(useCycleStore.getState().pendingEdits).toEqual([]);
  });

  it('resumes a transiently rejected write only after renewed membership verification', async () => {
    ready();
    repository.commitEdit.mockRejectedValueOnce(offline);
    useCycleStore.getState().toggleIntercourse('2026-01-03');
    await jest.advanceTimersByTimeAsync(0);
    const queued = useCycleStore.getState().pendingEdits[0];
    expect(queued.edit.kind).toBe('day');
    expect(useCycleStore.getState().cloudMode).toBe('cached');
    await jest.advanceTimersByTimeAsync(15000);
    expect(repository.commitEdit).toHaveBeenCalledTimes(1);
    ready();
    await jest.advanceTimersByTimeAsync(0);
    expect(repository.commitEdit).toHaveBeenLastCalledWith(queued);
    expect(useCycleStore.getState().pendingEdits).toHaveLength(0);
  });

  it('does not expose or flush another account or family queue', async () => {
    ready();
    workspaceFailed(offline);
    useCycleStore.getState().logDayForDate('2026-01-02', 'low');
    await jest.advanceTimersByTimeAsync(0);
    authRestoring('different');
    expect(useCycleStore.getState().cloudMode).toBe('restoring-auth');
    authChanged({ uid: 'different', activeCoupleId: 'family' });
    workspaceChanged({ ...workspace, members: [{ uid: 'different', role: 'member' }] });
    expect(useCycleStore.getState().cycles[0].days).toHaveLength(0);
    authChanged({ uid: 'owner', activeCoupleId: 'other' });
    workspaceChanged({ ...workspace, couple: { id: 'other', createdBy: 'owner' } });
    expect(useCycleStore.getState().cycles[0].days).toHaveLength(0);
    expect(repository.commitEdit).not.toHaveBeenCalled();
  });

  it('invalidates offline access on denial rather than treating it as a network failure', () => {
    ready();
    workspaceFailed(Object.assign(new Error('Access denied'), { code: 'permission-denied' }));
    expect(useCycleStore.getState().cachedScope).toBeNull();
    useCycleStore.getState().retryCloudSync();
    expect(repository.subscribeToAuth.mock.calls.at(-1)?.[3]).toBeUndefined();
    authRestoring(user.uid);
    authFailed(offline);
    expect(useCycleStore.getState().cloudMode).toBe('error');
  });

  it('captures the latest local chart instead of a stale migration snapshot', () => {
    useCycleStore.setState({
      cycleDataSource: 'local',
      cycles: [cycle],
      currentCycleId: cycle.id,
      pendingLocalMigration: { cycles: [], currentCycleId: null, settings: initialState.settings },
    });
    useCycleStore.getState().retryCloudSync();
    expect(useCycleStore.getState().pendingLocalMigration?.cycles).toEqual([cycle]);
  });

  it('does not let an old account write failure interrupt a different account', async () => {
    ready();
    let reject!: (error: Error) => void;
    repository.commitEdit.mockImplementationOnce(() => new Promise((_resolve, fail) => { reject = fail; }));
    useCycleStore.getState().logDayForDate('2026-01-02', 'low');
    await jest.advanceTimersByTimeAsync(0);
    authChanged({ uid: 'member', activeCoupleId: 'family' });
    workspaceChanged({ ...workspace, members: [{ uid: 'member', role: 'member' }] });
    reject(new Error('Unavailable'));
    await Promise.resolve();
    expect(useCycleStore.getState().cloudMode).toBe('ready');
    expect(useCycleStore.getState().cloudUser?.uid).toBe('member');
  });

  it('stages imports separately and reopens confirmation after earlier dismissal', async () => {
    ready([]);
    useCycleStore.getState().dismissLocalMigration();
    const settings = { ...initialState.settings, appLockEnabled: true, reminderTime: '08:15' };
    useCycleStore.setState({ settings });
    useCycleStore.getState().restoreBackupData({ cycles: [cycle], currentCycleId: cycle.id, settings: initialState.settings });
    expect(useCycleStore.getState().cycles).toEqual([]);
    expect(useCycleStore.getState().settings).toEqual(settings);
    expect(useCycleStore.getState().migrationDismissedCoupleIds).toEqual([]);
    expect(useCycleStore.getState().pendingLocalMigration?.cycles).toHaveLength(1);
    expect(repository.uploadMigration).not.toHaveBeenCalled();
    await useCycleStore.getState().uploadLocalDataToCloud();
    expect(repository.uploadMigration).toHaveBeenCalledTimes(1);
    expect(useCycleStore.getState().migrationCompletedCoupleIds).toEqual(['family']);
    expect(useCycleStore.getState().pendingLocalMigration).toBeNull();
    expect(useCycleStore.getState().cycles).toEqual([]);
    workspaceChanged(workspace);
    expect(useCycleStore.getState().cycles).toEqual([cycle]);
  });

  it('rejects importing over cloud data without changing the chart', () => {
    ready();
    const before = useCycleStore.getState();
    expect(() => before.restoreBackupData({ cycles: [], currentCycleId: null, settings: initialState.settings })).toThrow('already has data');
    expect(useCycleStore.getState().cycles).toBe(before.cycles);
    expect(useCycleStore.getState().settings).toBe(before.settings);
  });

  it('requires explicit owner approval to extend existing history', async () => {
    ready();
    const backup = {
      cycles: [{ ...cycle, days: [{ date: cycle.startDate, cycleDay: 1, reading: 'low' as const }] }],
      currentCycleId: cycle.id, settings: initialState.settings,
    };
    useCycleStore.getState().restoreBackupData(backup);
    expect(repository.uploadMigration).not.toHaveBeenCalled();
    expect(useCycleStore.getState().cycles).toEqual([cycle]);
    expect(useCycleStore.getState().extensionOwnerUid).toBe(user.uid);
    await useCycleStore.getState().uploadLocalDataToCloud();
    expect(repository.uploadMigration).toHaveBeenCalledWith('family', user, expect.any(Object), [cycle]);
    workspaceChanged({ ...workspace, members: [{ uid: user.uid, role: 'member' }] });
    expect(() => useCycleStore.getState().restoreBackupData(backup)).toThrow('Only the owner');
  });

  it('keeps a failed import staged and does not mark it completed', async () => {
    ready([]);
    useCycleStore.getState().restoreBackupData({ cycles: [cycle], currentCycleId: cycle.id, settings: initialState.settings });
    repository.uploadMigration.mockRejectedValueOnce(new Error('Unavailable'));
    await useCycleStore.getState().uploadLocalDataToCloud();
    expect(useCycleStore.getState().pendingLocalMigration?.cycles).toHaveLength(1);
    expect(useCycleStore.getState().migrationCompletedCoupleIds).toEqual([]);
  });

  it('never uploads an import staged for another family', async () => {
    ready([]);
    useCycleStore.getState().restoreBackupData({ cycles: [cycle], currentCycleId: cycle.id, settings: initialState.settings });
    useCycleStore.setState({ activeCoupleId: 'another-family' });
    await useCycleStore.getState().uploadLocalDataToCloud();
    expect(repository.uploadMigration).not.toHaveBeenCalled();
  });

  it('does not let another account in the same empty family confirm a staged backup', async () => {
    ready([]);
    const state = useCycleStore.getState();
    state.restoreBackupData(review.backup);
    await state.signOutUser();
    expect(state.getPendingMigration()).toBeNull();
    authChanged({ uid: 'other', activeCoupleId: 'family' });
    workspaceChanged({ ...workspace, cycles: [], members: [{ uid: 'other', role: 'member' }] });
    expect(state.getPendingMigration()).toBeNull();
    state.dismissLocalMigration();
    await state.uploadLocalDataToCloud();
    expect(repository.uploadMigration).not.toHaveBeenCalled();
    ready([]);
    expect(state.getPendingMigration()?.currentCycleId).toBe(review.backup.currentCycleId);
    await state.uploadLocalDataToCloud();
    expect(repository.uploadMigration).toHaveBeenCalledWith('family', user, expect.any(Object), []);
  });

  it('rejects a file picker result after the account changes', () => {
    ready([]);
    const target = captureImportTarget();
    authChanged({ uid: 'other', activeCoupleId: 'family' });
    workspaceChanged({ ...workspace, cycles: [], members: [{ uid: 'other', role: 'member' }] });
    expect(() => target().restoreBackupData(review.backup)).toThrow('account or family changed');
    expect(useCycleStore.getState().pendingLocalMigration).toBeNull();
  });

  it('binds pre-sign-in local history at the first verified family snapshot only', async () => {
    const state = useCycleStore.getState();
    useCycleStore.setState({ cycles: [cycle], currentCycleId: cycle.id, cycleDataSource: 'local' });
    state.retryCloudSync();
    expect(state.getPendingMigration()).toBeNull();
    ready([]);
    expect(state.getPendingMigration()?.cycles).toEqual([cycle]);
    authChanged({ uid: user.uid, activeCoupleId: 'another' });
    workspaceChanged({ ...workspace, couple: { id: 'another', createdBy: user.uid }, cycles: [] });
    expect(state.getPendingMigration()).toBeNull();
    await state.uploadLocalDataToCloud();
    expect(repository.uploadMigration).not.toHaveBeenCalled();
  });

  it('does not assign an unowned 2C import to the person who next opens the app', async () => {
    const state = useCycleStore.getState();
    await AsyncStorage.setItem('marquette-storage', JSON.stringify({ version: 0, state: {
      cycleDataSource: 'cloud', pendingLocalMigration: review.backup, pendingMigrationCoupleId: 'family',
      extensionOwnerUid: null,
    } }));
    await useCycleStore.persist.rehydrate();
    ready([]);
    expect(state.getPendingMigration()).toBeNull();
    await state.uploadLocalDataToCloud();
    expect(repository.uploadMigration).not.toHaveBeenCalled();
    state.restoreBackupData(review.backup);
    expect(state.getPendingMigration()).not.toBeNull();
  });

  it('persists pending imports and dismissal decisions across hydration', async () => {
    ready([]);
    useCycleStore.getState().restoreBackupData({ cycles: [cycle], currentCycleId: cycle.id, settings: initialState.settings });
    const stored = await AsyncStorage.getItem('marquette-storage');
    useCycleStore.setState(initialState, true);
    await AsyncStorage.setItem('marquette-storage', stored!);
    await useCycleStore.persist.rehydrate();
    expect(useCycleStore.getState().getPendingMigration()).toBeNull();
    ready([]);
    expect(useCycleStore.getState().getPendingMigration()?.currentCycleId).toBe(cycle.id);
    expect(useCycleStore.getState().pendingMigrationUid).toBe(user.uid);
    expect(useCycleStore.getState().pendingLocalMigration?.cycles).toHaveLength(1);
    expect(useCycleStore.getState().pendingMigrationCoupleId).toBe('family');
    useCycleStore.getState().dismissLocalMigration();
    await useCycleStore.persist.rehydrate();
    expect(useCycleStore.getState().pendingLocalMigration).toBeNull();
    expect(useCycleStore.getState().migrationDismissedCoupleIds).toEqual(['family']);
    expect(useCycleStore.getState().cycleDataSource).toBe('cloud');
  });

  it('disables local reset and mock data in cloud mode', () => {
    ready();
    const before = useCycleStore.getState().cycles;
    useCycleStore.getState().resetAllData();
    useCycleStore.getState().loadMockCycles();
    expect(useCycleStore.getState().cycles).toBe(before);
  });

  it('blocks cloud initialization when storage hydration fails', async () => {
    const hydrated = jest.spyOn(useCycleStore.persist, 'hasHydrated').mockReturnValue(false);
    (AsyncStorage.getItem as jest.Mock).mockRejectedValueOnce(new Error('Storage unavailable'));
    repository.subscribeToAuth.mockClear();
    await expect(initializeAppStore()).rejects.toThrow('Saved data could not be opened');
    expect(repository.subscribeToAuth).not.toHaveBeenCalled();
    hydrated.mockRestore();
  });

  it('times out a hung storage read and ignores its late result after retry', async () => {
    let finish!: (value: string) => void;
    jest.mocked(AsyncStorage.getItem).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const first = useCycleStore.persist.rehydrate();
    await jest.advanceTimersByTimeAsync(10000);
    await first;
    expect(useCycleStore.persist.hasHydrated()).toBe(false);
    const saved = (id: string) => JSON.stringify({ state: { syncDeviceId: id }, version: 0 });
    jest.mocked(AsyncStorage.getItem).mockResolvedValueOnce(saved('retry'));
    await useCycleStore.persist.rehydrate();
    expect(useCycleStore.persist.hasHydrated()).toBe(true);
    finish(saved('stale'));
    await jest.advanceTimersByTimeAsync(0);
    expect(useCycleStore.getState().syncDeviceId).toBe('retry');
  });

  it('waits for storage completion even when it takes more than half a second', async () => {
    let finish!: () => void;
    let complete = false;
    const hydrated = jest.spyOn(useCycleStore.persist, 'hasHydrated').mockImplementation(() => complete);
    const rehydrate = jest.spyOn(useCycleStore.persist, 'rehydrate').mockImplementation(() => new Promise<void>(resolve => {
      finish = () => { complete = true; resolve(); };
    }));
    const initialize = jest.spyOn(useCycleStore.getState(), 'initializeCloudSync');
    const pending = initializeAppStore();
    jest.advanceTimersByTime(1000);
    expect(initialize).not.toHaveBeenCalled();
    finish();
    await pending;
    expect(initialize).toHaveBeenCalledTimes(1);
    initialize.mockRestore();
    rehydrate.mockRestore();
    hydrated.mockRestore();
  });

  it('does not turn a cloud cache into an editable local chart if configuration is missing', () => {
    ready();
    repository.isConfigured.mockReturnValueOnce(false);
    useCycleStore.getState().retryCloudSync();
    expect(useCycleStore.getState().cloudMode).toBe('error');
    const before = useCycleStore.getState().cycles;
    useCycleStore.getState().logDayForDate('2026-01-02', 'low');
    expect(useCycleStore.getState().cycles).toBe(before);
  });
});
