import { ChartConflictError } from '../services/cloudSync/edits';
import { onAuthStateChanged, signInWithEmailAndPassword, signOut } from 'firebase/auth';
import { getDocFromServer as getDoc, getDocsFromServer, runTransaction, setDoc } from 'firebase/firestore';
import { firestoreCycleRepository as repository } from '../services/cloudSync/firestoreRepository';
import { deferOfflineRestore } from '../services/cloudSync/firebase';

jest.mock('firebase/auth', () => ({
  onAuthStateChanged: jest.fn(),
  signInWithEmailAndPassword: jest.fn(() => Promise.resolve()),
  signOut: jest.fn(),
}));
jest.mock('firebase/firestore', () => ({
  doc: jest.fn((_db, ...parts) => parts.join('/')),
  collection: jest.fn((_db, ...parts) => parts.join('/')),
  getDocFromServer: jest.fn(),
  getDocsFromServer: jest.fn(),
  setDoc: jest.fn(() => Promise.resolve()),
  runTransaction: jest.fn(),
  serverTimestamp: jest.fn(() => 'server-time'),
  Timestamp: class {},
}));
jest.mock('../services/cloudSync/firebase', () => ({
  deferOfflineRestore: jest.fn(),
  isFirebaseConfigured: () => true,
  isGoogleConfigured: () => true,
  isDogfoodBuild: () => true,
  getDogfoodAllowedEmails: () => [],
  getFirebaseServices: () => ({ auth: { currentUser: { uid: 'owner' } }, db: {} }),
}));
jest.mock('expo-crypto', () => ({
  CryptoDigestAlgorithm: { SHA256: 'sha256' },
  digestStringAsync: async (algorithm: string, value: string) =>
    require('crypto').createHash(algorithm).update(value).digest('hex'),
  getRandomBytesAsync: async (size: number) => new Uint8Array(size).fill(77),
}));

const authUser = { uid: 'owner', email: 'tester@example.com' };
const snapshot = {
  cycles: [{ id: 'cycle', startDate: '2026-01-01', days: [], isComplete: false }],
  currentCycleId: 'cycle',
  settings: { conservativeMode: false, intention: 'TTA' as const, notificationsEnabled: false },
};
const missing = { exists: (): boolean => false };
const present = (data: object) => ({ exists: () => true, data: () => data });
let authChanged: (user: unknown) => Promise<void>;

beforeEach(() => {
  jest.clearAllMocks();
  (onAuthStateChanged as jest.Mock).mockImplementation((_auth, callback) => {
    authChanged = callback;
    return jest.fn();
  });
});

describe('repository auth lifecycle', () => {
  it('defers Auth only for a matching offline session, then respects the live account on retry', async () => {
    const changed = jest.fn();
    const failed = jest.fn();
    const restoring = jest.fn();
    jest.mocked(deferOfflineRestore).mockImplementationOnce(async (_uid, matched) => {
      matched?.();
      return true;
    }).mockResolvedValueOnce(false);
    const stop = repository.subscribeToAuth(changed, failed, restoring, 'owner');
    await Promise.resolve();
    expect(deferOfflineRestore).toHaveBeenCalledWith('owner', expect.any(Function));
    expect(restoring).toHaveBeenCalledWith('owner');
    expect(failed).toHaveBeenCalledWith(expect.objectContaining({ code: 'unavailable' }));
    expect(changed).not.toHaveBeenCalled();
    expect(onAuthStateChanged).not.toHaveBeenCalled();
    expect(getDoc).not.toHaveBeenCalled();
    stop();

    const unsubscribe = repository.subscribeToAuth(changed, failed, restoring, 'owner');
    await Promise.resolve();
    expect(onAuthStateChanged).toHaveBeenCalledTimes(1);
    await authChanged(null);
    expect(changed).toHaveBeenCalledWith(null);
    unsubscribe();
  });

  it('ignores an offline check that finishes after a session was cancelled', async () => {
    jest.mocked(deferOfflineRestore).mockResolvedValueOnce(true);
    const callback = jest.fn();
    const unsubscribe = repository.subscribeToAuth(callback, callback, callback, 'owner');
    unsubscribe();
    await Promise.resolve();
    expect(callback).not.toHaveBeenCalled();
    expect(onAuthStateChanged).not.toHaveBeenCalled();
  });

  it('does not sign out or emit null on a network failure', async () => {
    const changed = jest.fn();
    const failed = jest.fn();
    (getDoc as jest.Mock).mockRejectedValueOnce(new Error('Unavailable'));
    const unsubscribe = repository.subscribeToAuth(changed, failed);
    await authChanged(authUser);
    expect(changed).not.toHaveBeenCalled();
    expect(failed).toHaveBeenCalledTimes(1);
    expect(signOut).not.toHaveBeenCalled();
    unsubscribe();
  });

  it('denies an unapproved account without destroying its auth session', async () => {
    (getDoc as jest.Mock).mockResolvedValue(missing);
    const changed = jest.fn();
    const failed = jest.fn();
    const unsubscribe = repository.subscribeToAuth(changed, failed);
    await authChanged(authUser);
    expect(changed).not.toHaveBeenCalled();
    expect(failed).toHaveBeenCalledTimes(1);
    expect(setDoc).not.toHaveBeenCalled();
    expect(signOut).not.toHaveBeenCalled();
    unsubscribe();
  });

  it('requires boolean true for allowlist access', async () => {
    (getDoc as jest.Mock).mockResolvedValue({ exists: () => true, data: () => ({ enabled: 'true' }) });
    const changed = jest.fn();
    const failed = jest.fn();
    const unsubscribe = repository.subscribeToAuth(changed, failed);
    await authChanged(authUser);
    expect(failed).toHaveBeenCalledTimes(1);
    expect(changed).not.toHaveBeenCalled();
    unsubscribe();
  });

  it('does not fall through to email approval for an explicitly disabled UID', async () => {
    (getDoc as jest.Mock).mockResolvedValueOnce(present({ enabled: false }));
    const failed = jest.fn();
    const stop = repository.subscribeToAuth(jest.fn(), failed);
    await authChanged({ ...authUser, emailVerified: true });
    expect(failed).toHaveBeenCalledTimes(1);
    expect(getDoc).toHaveBeenCalledTimes(1);
    expect(setDoc).not.toHaveBeenCalled();
    stop();
  });

  it('requires verification for email fallback but not for an approved UID', async () => {
    (getDoc as jest.Mock).mockResolvedValueOnce(missing)
      .mockResolvedValueOnce(missing).mockResolvedValueOnce(present({ enabled: true })).mockResolvedValueOnce(missing)
      .mockResolvedValueOnce(present({ enabled: true })).mockResolvedValueOnce(missing);
    const changed = jest.fn();
    const failed = jest.fn();
    const stop = repository.subscribeToAuth(changed, failed);
    await authChanged({ ...authUser, emailVerified: false });
    expect(getDoc).toHaveBeenCalledTimes(1);
    expect(failed).toHaveBeenCalledTimes(1);
    await authChanged({ ...authUser, emailVerified: true });
    expect(getDoc).toHaveBeenCalledWith('dogfoodAllowedEmails/' + authUser.email);
    expect(changed).toHaveBeenCalledTimes(1);
    await authChanged({ ...authUser, emailVerified: false });
    expect(changed).toHaveBeenCalledTimes(2);
    stop();
  });

  it.each([missing, present({ removedAt: new Date() })])('returns a former member to family selection without rewriting their profile', async member => {
    (getDoc as jest.Mock).mockResolvedValueOnce(present({ enabled: true }))
      .mockResolvedValueOnce(present({ activeCoupleId: 'family' })).mockResolvedValueOnce(member);
    const changed = jest.fn();
    const stop = repository.subscribeToAuth(changed, jest.fn());
    await authChanged(authUser);
    expect(getDoc).toHaveBeenCalledWith('couples/family/members/owner');
    expect(changed).toHaveBeenCalledWith(expect.objectContaining({ activeCoupleId: null }));
    expect((setDoc as jest.Mock).mock.calls[0][1]).not.toHaveProperty('activeCoupleId');
    stop();
  });

  it('does not repeat database checks inside email sign-in', async () => {
    await repository.signInWithEmail({ email: 'tester@example.com', password: 'test-only' });
    expect(signInWithEmailAndPassword).toHaveBeenCalledTimes(1);
    expect(getDoc).not.toHaveBeenCalled();
  });

  it('does not rewrite family selection when refreshing an existing profile', async () => {
    (getDoc as jest.Mock)
      .mockResolvedValueOnce({ exists: () => true, data: () => ({ enabled: true }) })
      .mockResolvedValueOnce(present({ activeCoupleId: 'family' }))
      .mockResolvedValueOnce(present({ removedAt: null }));
    const changed = jest.fn();
    const restoring = jest.fn();
    const unsubscribe = repository.subscribeToAuth(changed, jest.fn(), restoring);
    await authChanged(authUser);
    expect(restoring).toHaveBeenCalledTimes(1);
    expect(changed).toHaveBeenCalledWith(expect.objectContaining({ activeCoupleId: 'family' }));
    expect((setDoc as jest.Mock).mock.calls[0][1]).not.toHaveProperty('activeCoupleId');
    unsubscribe();
  });

  it('ignores a profile response after the account signs out', async () => {
    let resolveProfile!: (value: unknown) => void;
    (getDoc as jest.Mock)
      .mockResolvedValueOnce({ exists: () => true, data: () => ({ enabled: true }) })
      .mockImplementationOnce(() => new Promise(resolve => { resolveProfile = resolve; }));
    const changed = jest.fn();
    const unsubscribe = repository.subscribeToAuth(changed, jest.fn());
    const pending = authChanged(authUser);
    await Promise.resolve();
    await Promise.resolve();
    await authChanged(null);
    resolveProfile(missing);
    await pending;
    expect(changed.mock.calls).toEqual([[null]]);
    unsubscribe();
  });

  it('ignores an async error after unsubscribing', async () => {
    let reject!: (error: Error) => void;
    (getDoc as jest.Mock).mockImplementationOnce(() => new Promise((_resolve, fail) => { reject = fail; }));
    const failed = jest.fn();
    const unsubscribe = repository.subscribeToAuth(jest.fn(), failed);
    const pending = authChanged(authUser);
    unsubscribe();
    reject(new Error('Unavailable'));
    await pending;
    expect(failed).not.toHaveBeenCalled();
  });
});

describe('repository invite transfer', () => {
  it('gives an actionable message for a denied invitation without exposing the code', async () => {
    (runTransaction as jest.Mock).mockRejectedValueOnce({ code: 'permission-denied' });
    const code = await repository.createInviteCode('aB12Il34mnOP56QrST78', authUser);
    await expect(repository.joinWorkspaceWithInvite({ uid: 'guest' }, code)).rejects.toThrow('fresh code');
  });

  it('matches the original text but not a misread family ID, and consumes the invite once', async () => {
    const family = 'aB12Il34mnOP56QrST78';
    const code = await repository.createInviteCode(family, authUser);
    const [path, invite] = (setDoc as jest.Mock).mock.calls[0];
    const transaction = {
      get: jest.fn(async (ref: string) => ref === path ? { exists: (): boolean => true, data: () => invite } : missing),
      set: jest.fn(),
      update: jest.fn((_ref, fields) => Object.assign(invite, fields)),
    };
    (runTransaction as jest.Mock).mockImplementation((_db, action) => action(transaction));
    const guest = { uid: 'guest' };
    await expect(repository.joinWorkspaceWithInvite(guest, code.replace('I', 'l'))).rejects.toThrow('Invite not found');
    await expect(repository.joinWorkspaceWithInvite(guest, code.toUpperCase())).rejects.toThrow('Invite not found');
    expect(transaction.update).not.toHaveBeenCalled();
    expect(transaction.set).not.toHaveBeenCalled();
    await expect(repository.joinWorkspaceWithInvite(guest, code)).resolves.toBe(family);
    expect(transaction.set).toHaveBeenCalledWith('couples/' + family + '/members/guest',
      expect.objectContaining({ uid: 'guest', role: 'member' }));
    expect(invite.usedBy).toBe('guest');
    await expect(repository.joinWorkspaceWithInvite({ uid: 'another' }, code)).rejects.toThrow('invalid or expired');
    expect(transaction.update).toHaveBeenCalledTimes(1);
  });
});

describe('owner test cycle replacement', () => {
  const previous = { ...snapshot.cycles[0], id: 'old' };
  const day = { date: previous.startDate, cycleDay: 1, reading: 'low' as const };
  const imported = { ...snapshot.cycles[0], days: [day] };
  const review = {
    uid: 'owner', coupleId: 'family', previous, backup: { ...snapshot, cycles: [imported] },
  };
  const tx = { get: jest.fn(), set: jest.fn(), update: jest.fn(), delete: jest.fn() };
  let records: Record<string, object>;
  beforeEach(() => {
    records = {
      'couples/family': { createdBy: 'owner' },
      'couples/family/members/owner': { role: 'owner' },
      'users/owner': { activeCoupleId: 'family' },
      'couples/family/cycles/old': previous,
    };
    (runTransaction as jest.Mock).mockImplementation((_db, action) => action(tx));
    tx.get.mockImplementation(async (path: string) => ({
      exists: () => !!records[path], data: () => records[path],
    }));
    (getDocsFromServer as jest.Mock).mockImplementation(async (path: string) => ({
      docs: Object.keys(records).filter(k => k.startsWith(path + '/'))
        .map(k => ({ id: k.slice(path.length + 1), data: () => records[k] })),
    }));
  });

  it('commits only the reviewed replacement and verifies the saved days', async () => {
    tx.set.mockImplementationOnce((path: string, values: object) => { records[path] = values; });
    tx.delete.mockImplementationOnce((path: string) => { delete records[path]; });
    expect(await repository.replaceTestCycle(review)).toBe(true);
    expect(tx.delete).toHaveBeenCalledWith('couples/family/cycles/old');
    expect(tx.set).toHaveBeenCalledTimes(1);
    expect(tx.update).toHaveBeenCalledTimes(1);
    expect(tx.update).toHaveBeenCalledWith('couples/family', expect.any(Object));
  });

  it('reports a mismatched readback without repeating a commit', async () => {
    expect(await repository.replaceTestCycle(review)).toBe(false);
    expect(runTransaction).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['members/owner', { role: 'member' }],
    ['members/other', { role: 'member' }],
    ['cycles/old', { ...previous, days: [day] }],
    ['cycles/extra', imported],
    ['inviteCodes/live', { expiresAt: new Date(Date.now() + 60000) }],
  ] as const)('aborts on a server change at %s', async (key, value) => {
    records['couples/family/' + key] = value;
    await expect(repository.replaceTestCycle(review)).rejects.toThrow();
    expect(tx.set).not.toHaveBeenCalled();
    expect(tx.delete).not.toHaveBeenCalled();
  });

  it('rejects impossible dates, incorrect day numbers and a mismatched open cycle before contacting Firebase', async () => {
    for (const invalid of [{ ...day, date: '2026-02-30' }, { ...day, cycleDay: 2 }]) {
      await expect(repository.replaceTestCycle({ ...review, backup: {
        ...review.backup, cycles: [{ ...imported, days: [invalid] }],
      } })).rejects.toThrow('daily entry');
    }
    await expect(repository.replaceTestCycle({ ...review, backup: { ...review.backup, currentCycleId: null } }))
      .rejects.toThrow('open cycle');
    expect(runTransaction).not.toHaveBeenCalled();
  });
});

describe('repository migration safety', () => {
  const transaction = { get: jest.fn(), set: jest.fn(), update: jest.fn(), delete: jest.fn() };

  beforeEach(() => {
    (runTransaction as jest.Mock).mockImplementation((_db, action) => action(transaction));
    transaction.get.mockImplementation(async (path: string) => {
      if (path === 'users/owner') return present({ activeCoupleId: 'family' });
      return path === 'couples/family' ? present({ deletedAt: null }) : missing;
    });
    (getDocsFromServer as jest.Mock).mockResolvedValue({ empty: true });
  });

  it('requires the same signed-in account and active family at commit', async () => {
    await expect(repository.uploadMigration('family', { uid: 'other' }, snapshot)).rejects.toThrow('account');
    expect(transaction.get).not.toHaveBeenCalled();
    transaction.get.mockResolvedValueOnce(present({ activeCoupleId: 'elsewhere' }));
    await expect(repository.uploadMigration('family', authUser, snapshot)).rejects.toThrow('family');
    expect(transaction.get).toHaveBeenCalledWith('users/owner');
    expect(transaction.set).not.toHaveBeenCalled();
    expect(transaction.update).not.toHaveBeenCalled();
  });

  it('checks server data before uploading, even if the local chart is empty', async () => {
    (getDocsFromServer as jest.Mock).mockResolvedValue({ empty: false });
    await expect(repository.uploadMigration('family', authUser, snapshot)).rejects.toThrow('already has cloud data');
    expect(transaction.set).not.toHaveBeenCalled();
    expect(transaction.update).not.toHaveBeenCalled();
  });

  it('never overwrites a conflicting cycle ID', async () => {
    transaction.get.mockResolvedValue(present({ deletedAt: null, activeCoupleId: 'family' }));
    await expect(repository.uploadMigration('family', authUser, snapshot)).rejects.toThrow('cycle already exists');
    expect(transaction.set).not.toHaveBeenCalled();
  });

  it('extends an owner-reviewed chart without replacing settings or creator metadata', async () => {
    const old = snapshot.cycles[0];
    const extended = { ...old, days: [{ date: old.startDate, cycleDay: 1, reading: 'low' as const }] };
    (getDocsFromServer as jest.Mock).mockResolvedValue({ empty: false, docs: [{ id: old.id }] });
    transaction.get.mockImplementation(async (path: string) => ({
      exists: () => true, data: () => path === 'users/owner' ? { activeCoupleId: 'family' } :
        path.includes('members/') ? { role: 'owner' } : old,
    }));
    await repository.uploadMigration('family', authUser, { ...snapshot, cycles: [extended] }, [old]);
    expect(transaction.set).not.toHaveBeenCalled();
    expect(transaction.update.mock.calls[0][1]).not.toHaveProperty('createdBy');
    expect(transaction.update.mock.calls[0][1].days).toEqual(extended.days);
  });

  it('rejects a second phone edit between import preview and transaction', async () => {
    const old = snapshot.cycles[0];
    const extended = { ...old, days: [{ date: old.startDate, cycleDay: 1, reading: 'low' as const }] };
    (getDocsFromServer as jest.Mock).mockResolvedValue({ empty: false, docs: [{ id: old.id }] });
    transaction.get.mockImplementation(async (path: string) => ({
      exists: () => true, data: () => path === 'users/owner' ? { activeCoupleId: 'family' } :
        path.includes('members/') ? { role: 'owner' } : extended,
    }));
    await expect(repository.uploadMigration('family', authUser, { ...snapshot, cycles: [extended] }, [old]))
      .rejects.toThrow('chart changed');
    expect(transaction.update).not.toHaveBeenCalled();
    expect(transaction.set).not.toHaveBeenCalled();
  });

  it('writes cycles, shared settings and family metadata in one transaction', async () => {
    await repository.uploadMigration('family', authUser, snapshot);
    expect(transaction.get).toHaveBeenCalledWith('couples/family/cycles/cycle');
    expect(transaction.set).toHaveBeenCalledTimes(2);
    expect(transaction.update).toHaveBeenCalledWith('couples/family', expect.any(Object));
    const settingsWrite = transaction.set.mock.calls.find(([path]) => path.endsWith('/settings/app'));
    expect(settingsWrite?.[1]).not.toHaveProperty('notificationsEnabled');
  });

  const change = { uid: 'owner', coupleId: 'family', deviceId: 'pixel', id: 'first' };
  const automatic = {
    kind: 'day' as const, field: 'log' as const, cycleId: 'cycle',
    day: { date: '2026-01-02', cycleDay: 2, reading: 'peak' as const, isAutoPeak: true, notes: 'Auto-recorded 2nd Peak' },
  };
  const firstPeak = { date: '2026-01-01', cycleDay: 1, reading: 'peak' };
  it('applies a valid automatic entry to an empty date only', async () => {
    transaction.get.mockResolvedValue(present({ ...snapshot.cycles[0], days: [firstPeak] }));
    await repository.commitEdit({ ...change, edit: { ...automatic, source: 'automatic' } });
    expect(transaction.update).toHaveBeenCalledWith('couples/family/cycles/cycle',
      expect.objectContaining({ days: [firstPeak, automatic.day] }));
  });

  it('does not treat a deliberately edited second peak as an automatic write', async () => {
    const manual = { ...automatic.day, notes: 'Manual edit' };
    transaction.get.mockResolvedValue(present({ ...snapshot.cycles[0], days: [firstPeak, automatic.day] }));
    await repository.commitEdit({ ...change, edit: { ...automatic, day: manual, source: 'manual' } });
    expect(transaction.update).toHaveBeenCalledWith('couples/family/cycles/cycle',
      expect.objectContaining({ days: [firstPeak, manual] }));
  });

  it('retires a queued automatic entry for a deleted cycle without recreating it', async () => {
    await repository.commitEdit({ ...change, edit: { ...automatic, source: 'automatic' } });
    expect(transaction.update).toHaveBeenCalledTimes(1);
    expect(transaction.update).toHaveBeenCalledWith('couples/family', expect.objectContaining({ 'syncReceipts.pixel': 'first' }));
    expect(transaction.set).not.toHaveBeenCalled();
  });
  it.each([
    [firstPeak, { date: '2026-01-02', cycleDay: 2, reading: 'low', notes: 'Manual', bleeding: 'light' }],
    [firstPeak, { date: '2026-01-02', cycleDay: 2, reading: 'none', intercourse: true }],
    [{ ...firstPeak, reading: 'low' }],
  ])('acknowledges a stale automatic entry without rewriting server logs (%#)', async (...days) => {
    transaction.get.mockResolvedValue(present({ ...snapshot.cycles[0], days }));
    await repository.commitEdit({ ...change, edit: automatic });
    expect(transaction.update).toHaveBeenCalledTimes(1);
    expect(transaction.update).toHaveBeenCalledWith('couples/family', expect.objectContaining({ 'syncReceipts.pixel': 'first' }));
    expect(transaction.set).not.toHaveBeenCalled();
  });

  it('saves a cycle and its family receipt atomically', async () => {
    (getDocsFromServer as jest.Mock).mockResolvedValue({ docs: [] });
    await repository.commitEdit({ ...change, edit: { kind: 'add', cycle: snapshot.cycles[0] } });
    expect(transaction.set).toHaveBeenCalledWith('couples/family/cycles/cycle', expect.any(Object));
    expect(transaction.update).toHaveBeenCalledWith('couples/family', expect.objectContaining({ 'syncReceipts.pixel': 'first' }));
    expect(setDoc).not.toHaveBeenCalled();
  });

  it('skips replay after the server committed but the phone restarted before acknowledgement', async () => {
    transaction.get.mockResolvedValue({ exists: () => true, data: () => ({ syncReceipts: { pixel: 'first' } }) });
    await repository.commitEdit({ ...change, edit: { kind: 'add', cycle: snapshot.cycles[0] } });
    expect(transaction.set).not.toHaveBeenCalled();
    expect(transaction.update).not.toHaveBeenCalled();
  });

  it("keeps the other phone's day and checkmark when applying an offline log", async () => {
    const remote = { ...snapshot.cycles[0], days: [
      { date: '2026-01-01', reading: 'low', cycleDay: 1 },
      { date: '2026-01-02', reading: 'none', cycleDay: 2, intercourse: true },
    ] };
    transaction.get.mockResolvedValue({ exists: () => true, data: () => remote });
    await repository.commitEdit({ ...change, edit: {
      kind: 'day', field: 'log', cycleId: 'cycle',
      day: { date: '2026-01-02', cycleDay: 2, reading: 'high' },
    } });
    expect(transaction.update.mock.calls[0][1].days).toEqual([
      remote.days[0], { ...remote.days[1], reading: 'high' },
    ]);
  });

  it('will not replay an edit after Firebase switches accounts', async () => {
    await expect(repository.commitEdit({ ...change, uid: 'other', edit: { kind: 'delete', cycleId: 'cycle' } }))
      .rejects.toThrow('access changed');
    expect(transaction.update).not.toHaveBeenCalled();
  });

  it('deletes only a completed cycle matching the reviewed history', async () => {
    const expected = { ...snapshot.cycles[0], isComplete: true, endDate: '2026-01-31', cycleLength: 31 };
    const edit = { kind: 'delete' as const, cycleId: 'cycle', expected };
    const modified = { ...expected, days: [{ date: '2026-01-01', cycleDay: 1, reading: 'none' }] };
    transaction.get.mockResolvedValue(present(modified));
    await expect(repository.commitEdit({ ...change, edit })).rejects.toBeInstanceOf(ChartConflictError);
    await expect(repository.commitEdit({ ...change, edit: { ...edit, expected: undefined } }))
      .rejects.toBeInstanceOf(ChartConflictError);
    expect(transaction.delete).not.toHaveBeenCalled();
    expect(transaction.update).not.toHaveBeenCalled();
    transaction.get.mockResolvedValue(present(expected));
    await repository.commitEdit({ ...change, edit });
    expect(transaction.delete).toHaveBeenCalledWith('couples/family/cycles/cycle');
  });

  it('blocks a past cycle overlapping a new server cycle', async () => {
    (getDocsFromServer as jest.Mock).mockResolvedValue({ docs: [{ id: 'cycle', data: () => snapshot.cycles[0] }] });
    await expect(repository.commitEdit({ ...change, edit: { kind: 'add', cycle: {
      id: 'past', isComplete: true, startDate: '2025-12-15', endDate: '2026-01-01', days: [],
    } } })).rejects.toBeInstanceOf(ChartConflictError);
    expect(transaction.set).not.toHaveBeenCalled();
    expect(transaction.update).not.toHaveBeenCalled();
  });

  it('rejects stale day edits and competing rollovers without writing a receipt', async () => {
    const closed = { ...snapshot.cycles[0], isComplete: true, endDate: '2026-01-31' };
    transaction.get.mockImplementation(async (path: string) => path.endsWith('/next')
      ? missing : { exists: () => true, data: () => closed });
    await expect(repository.commitEdit({ ...change, edit: {
      kind: 'day', field: 'log', cycleId: 'cycle', day: { date: '2026-02-01', cycleDay: 32, reading: 'low' },
    } })).rejects.toBeInstanceOf(ChartConflictError);
    await expect(repository.commitEdit({ ...change, edit: {
      kind: 'add', cycle: { ...snapshot.cycles[0], id: 'next', startDate: '2026-02-01' },
      closing: { id: 'cycle', endDate: '2026-01-31' },
    } })).rejects.toBeInstanceOf(ChartConflictError);
    expect(transaction.update).not.toHaveBeenCalled();
    expect(transaction.set).not.toHaveBeenCalled();
  });

  it('splits the latest server logs in the same transaction as opening the next cycle', async () => {
    const remoteDay = { date: '2026-02-02', cycleDay: 33, reading: 'high', notes: 'Remote' };
    transaction.get.mockImplementation(async (path: string) => path.endsWith('/next')
      ? missing : { exists: () => true, data: () => ({ ...snapshot.cycles[0], days: [remoteDay] }) });
    await repository.commitEdit({ ...change, edit: {
      kind: 'add', cycle: { ...snapshot.cycles[0], id: 'next', startDate: '2026-02-01' },
      closing: { id: 'cycle', endDate: '2026-01-31' },
    } });
    expect(transaction.update).toHaveBeenCalledWith('couples/family/cycles/cycle', expect.objectContaining({ isComplete: true, days: [] }));
    expect(transaction.set).toHaveBeenCalledWith('couples/family/cycles/next', expect.objectContaining({
      isComplete: false, days: [{ ...remoteDay, cycleDay: 2 }],
    }));
  });
});
