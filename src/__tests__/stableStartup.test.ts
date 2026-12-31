import AsyncStorage from '@react-native-async-storage/async-storage';
import { initializeAppStore, useCycleStore } from '../store';
import { createBackupContent, parseBackupContent } from '../utils/backupData';
import { exportCyclesToCSV } from '../utils/exportData';
import { exportMarquetteChartPdf } from '../utils/exportChartPdf';
import { scheduleDailyReminder } from '../utils/notifications';
import { writeAsStringAsync } from 'expo-file-system/legacy';
import { shareAsync } from 'expo-sharing';
import { scheduleNotificationAsync } from 'expo-notifications';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('@expo/vector-icons/MaterialCommunityIcons', () => 'Icon');
jest.mock('expo-file-system/legacy', () => ({
  cacheDirectory: 'cache/', EncodingType: { UTF8: 'utf8', Base64: 'base64' }, writeAsStringAsync: jest.fn(),
}));
jest.mock('expo-sharing', () => ({ isAvailableAsync: async () => true, shareAsync: jest.fn() }));
jest.mock('expo-notifications', () => ({
  SchedulableTriggerInputTypes: { DAILY: 'daily' },
  setNotificationHandler: jest.fn(), cancelAllScheduledNotificationsAsync: jest.fn(),
  scheduleNotificationAsync: jest.fn(),
}));
jest.mock('../appVariant', () => ({
  isDogfoodBuild: () => false,
  isDogfoodInstall: jest.fn(() => false),
}));
// Older stable binaries lack the Dogfood modules. Importing any of these
// during startup would fail before the local chart could open.
jest.mock('@react-native-google-signin/google-signin', () => { throw new Error('No native Google sign-in'); });
jest.mock('expo-crypto', () => { throw new Error('No native crypto'); });
jest.mock('expo-local-authentication', () => { throw new Error('No native app lock'); });
jest.mock('firebase/app', () => { throw new Error('Unexpected Firebase import'); });
jest.mock('../services/cloudSync/firestoreRepository', () => { throw new Error('Unexpected repository import'); });

const key = 'marquette-storage';
const cycle = { id: 'local', startDate: '2026-01-01', days: [], isComplete: false };
const original = {
  cycles: [cycle], currentCycleId: cycle.id,
  settings: { conservativeMode: true, intention: 'TTA' as const, notificationsEnabled: true, reminderTime: '08:15' },
};
const initial = useCycleStore.getState();

beforeEach(async () => {
  useCycleStore.setState(initial, true);
  await AsyncStorage.clear();
});

it('loads the stable app without requiring Dogfood native modules', () => {
  expect(require('../../App').default).toBeInstanceOf(Function);
});

it('opens a main-branch chart, saves locally and round-trips a backup without staging migration', async () => {
  const raw = JSON.stringify({ state: original, version: 0 });
  await AsyncStorage.setItem(key, raw);
  await useCycleStore.persist.rehydrate();
  await initializeAppStore();
  expect(await AsyncStorage.getItem(key)).toBe(raw);
  const state = useCycleStore.getState();
  expect(state).toMatchObject({ ...original, cloudMode: 'local', cloudConfigured: false, pendingLocalMigration: null });
  state.retryCloudSync();
  expect(state.logDayForDate('2026-01-02', 'low')).toBe(true);
  const saved = JSON.parse((await AsyncStorage.getItem(key))!);
  expect(Object.keys(saved.state).sort()).toEqual(['currentCycleId', 'cycles', 'settings']);
  expect(saved.state.cycles[0].days).toHaveLength(1);
  expect(saved.state.settings).toMatchObject(original.settings);
  const backup = parseBackupContent(createBackupContent());
  state.resetAllData();
  state.restoreBackupData(backup);
  expect(useCycleStore.getState()).toMatchObject({
    cycles: backup.cycles, currentCycleId: cycle.id, cloudMode: 'local',
    pendingLocalMigration: null, pendingEdits: [], recoveryEdits: [],
  });
});

it.each([{ cycleDataSource: 'cloud' }, { cachedScope: { uid: 'test', coupleId: 'family' } },
  { pendingEdits: [{}] }, { recoveryEdits: [{}] }])('refuses to expose or overwrite a family cache (%#)', async extra => {
  const raw = JSON.stringify({ state: { ...original, ...extra }, version: 0 });
  await AsyncStorage.setItem(key, raw);
  await useCycleStore.persist.rehydrate();
  await expect(initializeAppStore()).rejects.toThrow('Saved data could not be opened');
  expect(useCycleStore.getState().cycles).toEqual([]);
  expect(await AsyncStorage.getItem(key)).toBe(raw);
});

it('does not open a mismatched Dogfood install in local mode', async () => {
  require('../appVariant').isDogfoodInstall.mockReturnValueOnce(true);
  await expect(initializeAppStore()).rejects.toThrow('Incompatible Dogfood');
});

it('exports a local chart as CSV and PDF without cloud modules', async () => {
  useCycleStore.setState(original);
  useCycleStore.getState().logDayForDate('2026-01-02', 'low');
  expect(useCycleStore.getState().startNewCycle('2026-01-29')).toBe(true);
  await exportCyclesToCSV();
  await exportMarquetteChartPdf(useCycleStore.getState().cycles);
  const files = jest.mocked(writeAsStringAsync).mock.calls;
  expect(files.length).toBe(2);
  expect(files[0][1]).toContain('Cycle Num,Start Date');
  expect(files[1][1].startsWith('JVBER')).toBe(true);
  expect(shareAsync).toHaveBeenCalledTimes(2);
});

it('schedules a neutral local reminder without any chart payload', async () => {
  await scheduleDailyReminder(8, 15);
  expect(scheduleNotificationAsync).toHaveBeenCalledWith({
    content: { title: 'Fidelis', body: 'Time to log today.', sound: true },
    trigger: { type: 'daily', hour: 8, minute: 15 },
  });
});
