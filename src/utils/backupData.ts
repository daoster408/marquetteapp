import { Alert } from 'react-native';
import * as DocumentPicker from 'expo-document-picker';
import * as FileSystem from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';
import type { ChartEdit } from '../services/cloudSync/edits';
import { captureImportTarget, useCycleStore } from '../store';
import { AppSettings, Cycle, DayLog, MonitorReading } from '../types';
import { containsDate, normalizeCycleData, validDate, validateHistory } from './cycleData';
import { addDaysToISO, getCycleDay, getLocalDateISO } from './marquetteAlgorithm';

const BACKUP_FORMAT = 'fidelis.app.backup';
const BACKUP_VERSION = 1;

interface AppBackup {
  format: typeof BACKUP_FORMAT;
  version: typeof BACKUP_VERSION;
  exportedAt: string;
  cycles: Cycle[];
  currentCycleId: string | null;
  settings: AppSettings;
}

const defaultSettings: AppSettings = {
  conservativeMode: false,
  notificationsEnabled: true,
  intention: 'TTA',
};

const monitorReadings: MonitorReading[] = ['low', 'high', 'peak', 'none'];

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isISODate(value: unknown): value is string {
  return typeof value === 'string' && validDate(value);
}

function assertValidCycle(value: unknown): asserts value is Cycle {
  if (!isObject(value)) {
    throw new Error('Backup contains an invalid cycle.');
  }

  if (typeof value.id !== 'string' || !isISODate(value.startDate) || !Array.isArray(value.days)) {
    throw new Error('Backup contains a cycle with missing required fields.');
  }

  if (value.endDate !== undefined && !isISODate(value.endDate)) {
    throw new Error('Backup contains a cycle with an invalid end date.');
  }

  value.days.forEach(day => {
    if (!isObject(day) || !isISODate(day.date) || typeof day.cycleDay !== 'number') {
      throw new Error('Backup contains an invalid day log.');
    }

    if (!monitorReadings.includes(day.reading as MonitorReading)) {
      throw new Error('Backup contains an invalid monitor reading.');
    }
    if ((day.notes !== undefined && typeof day.notes !== 'string') ||
        (day.bleeding !== undefined && (typeof day.bleeding !== 'string' || !['none', 'light', 'medium', 'heavy', 'spotting'].includes(day.bleeding))) ||
        ['intercourse', 'isAutoPeak', 'isMonitorReset'].some(key => day[key] !== undefined && typeof day[key] !== 'boolean')) {
      throw new Error('Backup contains invalid daily fields.');
    }
  });
}

function normalizeSettings(value: unknown): AppSettings {
  if (!isObject(value)) return defaultSettings;

  return {
    conservativeMode: typeof value.conservativeMode === 'boolean'
      ? value.conservativeMode
      : defaultSettings.conservativeMode,
    notificationsEnabled: typeof value.notificationsEnabled === 'boolean'
      ? value.notificationsEnabled
      : defaultSettings.notificationsEnabled,
    reminderTime: typeof value.reminderTime === 'string' ? value.reminderTime : undefined,
    intention: value.intention === 'TTC' || value.intention === 'TTA'
      ? value.intention
      : defaultSettings.intention,
  };
}

export function createBackupContent(): string {
  const { cycles, currentCycleId, settings } = useCycleStore.getState();
  const backup: AppBackup = {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    exportedAt: new Date().toISOString(),
    cycles,
    currentCycleId,
    settings,
  };

  return JSON.stringify(backup, null, 2);
}

function sameEntry(a: DayLog, b: DayLog) {
  const fields = (day: DayLog) => Object.entries(day)
    .filter(([key]) => key !== 'cycleDay').sort(([x], [y]) => x.localeCompare(y));
  return JSON.stringify(fields(a)) === JSON.stringify(fields(b));
}

// Operates only on a newly parsed copy. No date inference across multiple cycles.
function repairBoundaries(cycles: Cycle[]) {
  const ordered = [...cycles].sort((a, b) => a.startDate.localeCompare(b.startDate));
  for (const [index, cycle] of ordered.entries()) {
    const next = ordered[index + 1];
    if (!cycle.isComplete || !cycle.endDate || !next) continue;
    const last = addDaysToISO(next.startDate, -1);
    if (cycle.endDate === next.startDate && cycle.cycleLength === getCycleDay(cycle, last)) {
      cycle.endDate = last;
    }
    if (new Set(cycle.days.map(day => day.date)).size !== cycle.days.length) {
      throw new Error('Duplicate entries within a cycle need manual review.');
    }
    const kept: DayLog[] = [];
    for (const day of cycle.days) {
      if (day.date > cycle.endDate && day.cycleDay === getCycleDay(cycle, day.date)) {
        if (day.date === last && addDaysToISO(cycle.endDate, 1) === last) {
          cycle.endDate = last;
        } else if (containsDate(next, day.date)) {
          const duplicate = next.days.find(item => item.date === day.date);
          if (duplicate && !sameEntry(day, duplicate)) {
            throw new Error('Two entries for the same date disagree. Review the original backup.');
          }
          if (!duplicate) next.days.push({ ...day, cycleDay: getCycleDay(next, day.date) });
          continue;
        }
      }
      kept.push(day);
    }
    if (cycle.days.length && !kept.length) cycle.peakDay = undefined;
    cycle.days = kept;
  }
}

export function parseBackupContent(content: string, repair = false): Pick<AppBackup, 'cycles' | 'currentCycleId' | 'settings'> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    throw new Error('The backup is not valid JSON.');
  }

  if (!isObject(parsed) || parsed.format !== BACKUP_FORMAT || parsed.version !== BACKUP_VERSION) {
    throw new Error('This does not look like a Fidelis backup file.');
  }

  if (!Array.isArray(parsed.cycles)) {
    throw new Error('Backup is missing cycle data.');
  }

  const input = parsed.cycles.map(cycle => {
    assertValidCycle(cycle);
    return cycle;
  });
  if (repair) repairBoundaries(input);
  const currentCycleId = parsed.currentCycleId === undefined
    ? input.find(cycle => !cycle.isComplete)?.id ?? null : parsed.currentCycleId;
  if (currentCycleId !== null && typeof currentCycleId !== 'string') {
    throw new Error('Backup current cycle does not match the cycle list.');
  }
  validateHistory(input, currentCycleId);
  const cycles = input.map(normalizeCycleData);

  return {
    cycles,
    currentCycleId,
    settings: normalizeSettings(parsed.settings),
  };
}

export async function exportSavedEdits(edits: ChartEdit[]) {
  try {
    if (!edits.length || !FileSystem.cacheDirectory || !await Sharing.isAvailableAsync()) {
      Alert.alert('Cannot share saved edits on this device.');
      return;
    }
    const uri = FileSystem.cacheDirectory + `Fidelis_Saved_Edits_${Date.now()}.json`;
    const data = { format: 'fidelis.recovery', version: 1, edits };
    await FileSystem.writeAsStringAsync(uri, JSON.stringify(data, null, 2));
    await Sharing.shareAsync(uri, { mimeType: 'application/json', dialogTitle: 'Export saved edits' });
  } catch {
    Alert.alert('Export failed', 'Your edits are still saved on this phone.');
  }
}

export async function exportBackupData() {
  try {
    const cycles = useCycleStore.getState().cycles;

    if (cycles.length === 0) {
      Alert.alert('No Data', 'There is no cycle data to back up.');
      return;
    }

    const filename = `Fidelis_Backup_${getLocalDateISO()}.json`;
    const fileUri = FileSystem.cacheDirectory + filename;

    await FileSystem.writeAsStringAsync(fileUri, createBackupContent(), {
      encoding: FileSystem.EncodingType.UTF8,
    });

    const isAvailable = await Sharing.isAvailableAsync();
    if (!isAvailable) {
      Alert.alert('Error', 'Sharing is not available on this device.');
      return;
    }

    await Sharing.shareAsync(fileUri, {
      mimeType: 'application/json',
      UTI: 'public.json',
      dialogTitle: 'Export Fidelis Backup',
    });
  } catch (error: any) {
    Alert.alert('Backup Failed', `An error occurred: ${error.message || 'Unknown error'}`);
  }
}

export async function pickBackup() {
  const result = await DocumentPicker.getDocumentAsync({
    type: 'application/json',
    copyToCacheDirectory: true,
  });
  if (result.canceled) return null;
  const uri = result.assets?.[0]?.uri;
  if (!uri) throw new Error('No document URI found.');
  const content = await FileSystem.readAsStringAsync(uri);
  try {
    return parseBackupContent(content);
  } catch {
    const repaired = parseBackupContent(content, true);
    const accepted = await new Promise<boolean>(resolve => {
      Alert.alert('Repair cycle boundaries?',
        'An older backup has inconsistent dates. Adjust affected end dates, move misplaced entries and keep one copy of identical entries? The original file will not change.',
        [{ text: 'Cancel', style: 'cancel', onPress: () => resolve(false) },
          { text: 'Use repaired copy', onPress: () => resolve(true) }]);
    });
    return accepted ? repaired : null;
  }
}

export async function importBackupFromUserFile() {
  const target = captureImportTarget();
  try {
    const backup = await pickBackup();
    if (!backup) return;
    target().restoreBackupData(backup);
    Alert.alert('Backup', useCycleStore.getState().cloudMode === 'ready'
      ? 'Backup ready for upload confirmation. Nothing has been uploaded yet.'
      : 'Backup data imported.');
  } catch (error: any) {
    Alert.alert('Import Failed', `Could not import backup. Details: ${error.message || error}`);
  }
}
