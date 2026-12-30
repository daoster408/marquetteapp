import { AppSettings, Cycle, MigrationSnapshot, SharedAppSettings } from '../../types';
import { normalizeCycleData } from '../../utils/cycleData';
import { getCycleDay } from '../../utils/marquetteAlgorithm';
import { dayLogToFirestore } from './serialization';

// Only extend a previously imported history. Never infer identity from dates,
// remove a cloud-only cycle, or choose between conflicting versions of a log.
export function reviewExtension(local: Cycle[], remote: Cycle[]) {
  const byId = new Map(local.map(cycle => [cycle.id, cycle]));
  const changed = new Set<string>();
  const conflict = 'This backup differs from your family chart. Nothing was changed.';
  const ordered = [...local].sort((a, b) => a.startDate.localeCompare(b.startDate));
  if (!local.length) throw new Error('The backup contains no cycles.');
  if (byId.size !== local.length) throw new Error('The backup contains duplicate cycle IDs.');
  for (const [index, cycle] of ordered.entries()) {
    const next = ordered[index + 1];
    if (!cycle.id || cycle.id.includes('/')) throw new Error('The backup contains an empty or unsupported cycle ID.');
    if (typeof cycle.isComplete !== 'boolean') throw new Error('A cycle is missing a valid completion status.');
    if (!cycle.isComplete && cycle.endDate) throw new Error('An open cycle has an end date.');
    if (cycle.endDate && cycle.endDate < cycle.startDate) throw new Error('A cycle ends before it starts.');
    if (next && cycle.startDate === next.startDate) throw new Error('Two cycles have the same start date.');
    if (next && !cycle.isComplete) throw new Error('A previous cycle is still marked as open.');
    if (next && cycle.endDate && cycle.endDate >= next.startDate) {
      throw new Error('The backup contains overlapping cycles.');
    }
    if (new Set(cycle.days.map(day => day.date)).size !== cycle.days.length) {
      throw new Error('A cycle contains multiple entries for the same day.');
    }
  }

  let addedDays = local.reduce((sum, cycle) => sum + cycle.days.length, 0);
  let closesCycle = false;
  for (const old of remote) {
    const candidate = byId.get(old.id);
    if (!candidate || candidate.startDate !== old.startDate ||
        (old.isComplete && (!candidate.isComplete || old.endDate !== candidate.endDate)) ||
        (old.endDate && old.endDate !== candidate.endDate) ||
        (old.days.length === 0 && old.peakDay != null && candidate.peakDay !== old.peakDay)) {
      throw new Error(conflict);
    }
    for (const day of old.days) {
      const match = candidate.days.find(item => item.date === day.date);
      if (!match || JSON.stringify(dayLogToFirestore(match)) !== JSON.stringify(dayLogToFirestore(day))) {
        throw new Error(conflict);
      }
    }
    addedDays -= old.days.length;
    if (!old.isComplete && candidate.isComplete) {
      const end = candidate.endDate;
      if (!end || candidate.days.some(day => day.date > end)) throw new Error(conflict);
      closesCycle = true;
    }
    if (candidate.days.length !== old.days.length || old.isComplete !== candidate.isComplete) changed.add(old.id);
  }
  const existing = new Set(remote.map(cycle => cycle.id));
  const writes = local.filter(cycle => !existing.has(cycle.id) || changed.has(cycle.id));
  return { addedCycles: local.length - remote.length, addedDays, closesCycle, writes };
}

// Compare known chart fields in fixed order, not Firestore's map key order.
export function sameCycle(a: Cycle, b: Cycle) {
  const fields = (c: Cycle) => [
    c.id, c.startDate, c.endDate, c.isComplete, c.peakDay, c.cycleLength,
    c.lutealPhaseLength, c.days.map(dayLogToFirestore),
  ];
  return JSON.stringify(fields(a)) === JSON.stringify(fields(b));
}

export interface FreshStartReview {
  uid: string;
  coupleId: string;
  previous: Cycle;
  backup: MigrationSnapshot;
}

function validDate(value: string) {
  const ms = Date.parse(value + 'T00:00:00Z');
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value;
}

// Never fall back to replacement when an additive import detects a conflict.
export function validateFreshStart(backup: MigrationSnapshot, previous: Cycle) {
  const { cycles, currentCycleId } = backup;
  if (previous.isComplete || cycles.some(c => c.id === previous.id)) {
    throw new Error('Start Fresh requires a separate open test cycle. Use Import Backup for matching history.');
  }
  if (!cycles.length || cycles.length > 450 || !cycles.some(c => c.days.length)) {
    throw new Error('Select a backup with 1 to 450 cycles and at least one daily entry.');
  }
  reviewExtension(cycles, []);
  if (!currentCycleId || !cycles.some(c => !c.isComplete && c.id === currentCycleId)) {
    throw new Error('The backup must identify its open cycle.');
  }
  for (const cycle of cycles) {
    if (!validDate(cycle.startDate) || (cycle.isComplete && (!cycle.endDate || !validDate(cycle.endDate)))) {
      throw new Error('A cycle has an invalid or missing date.');
    }
    if (cycle.days.some(day => !validDate(day.date) || day.date < cycle.startDate ||
        (cycle.endDate && day.date > cycle.endDate) || getCycleDay(cycle, day.date) !== day.cycleDay)) {
      throw new Error('A daily entry falls outside its cycle or has an incorrect cycle day.');
    }
  }
}

export function createMigrationSnapshot(
  cycles: Cycle[],
  currentCycleId: string | null,
  settings: AppSettings
): MigrationSnapshot | null {
  if (cycles.length === 0) return null;

  return {
    cycles: cycles.map(normalizeCycleData),
    currentCycleId,
    settings: { ...settings },
  };
}

export function toSharedSettings(settings: AppSettings): SharedAppSettings {
  return {
    conservativeMode: settings.conservativeMode,
    intention: settings.intention,
  };
}

export function canUploadMigration(
  snapshot: MigrationSnapshot | null,
  cloudCycles: Cycle[]
): { allowed: boolean; reason?: string } {
  if (!snapshot || snapshot.cycles.length === 0) {
    return { allowed: false, reason: 'No local cycle data is available to upload.' };
  }

  if (cloudCycles.length > 0) {
    return {
      allowed: false,
      reason: 'This family chart already has cloud cycle data. Export a backup before choosing a deliberate merge path.',
    };
  }

  return { allowed: true };
}

export function shouldPromptForMigration(
  snapshot: MigrationSnapshot | null,
  coupleId: string | null | undefined,
  dismissedCoupleIds: string[],
  completedCoupleIds: string[]
): boolean {
  if (!snapshot || snapshot.cycles.length === 0 || !coupleId) return false;
  if (dismissedCoupleIds.includes(coupleId)) return false;
  if (completedCoupleIds.includes(coupleId)) return false;

  return true;
}
