import { Cycle, DayLog, SharedAppSettings } from '../../types';
import { containsDate, normalizeCycleData, overlaps, splitCycle } from '../../utils/cycleData';
import { sameCycle } from './migration';
import { getCycleDay, shouldAutoRecordPeak } from '../../utils/marquetteAlgorithm';

export class ChartConflictError extends Error {
  constructor() {
    super('The family chart changed. Review your saved edits.');
  }
}

export interface ChartScope {
  uid: string;
  coupleId: string;
}

export const AUTO_PEAK_NOTE = 'Auto-recorded 2nd Peak';

export type ChartEdit =
  | { kind: 'day'; cycleId: string; day: DayLog; field: 'log' | 'intercourse'; source?: 'manual' | 'automatic' }
  | { kind: 'add'; cycle: Cycle; closing?: { id: string; endDate: string } }
  | { kind: 'delete'; cycleId: string; startDate?: string; expected?: Cycle }
  | { kind: 'settings'; values: Partial<SharedAppSettings> };

export interface PendingEdit extends ChartScope {
  id: string;
  deviceId: string;
  edit: ChartEdit;
}

export function matchesScope(scope: ChartScope | null, uid?: string, coupleId?: string | null) {
  return !!scope && scope.uid === uid && scope.coupleId === coupleId;
}

// A rejected rollover invalidates later edits to the proposed cycle, including
// further rollovers. Never direct those edits at a different cycle by date.
export function separateConflict(queue: PendingEdit[], failed: PendingEdit) {
  const blocked = new Set<string>();
  const pending: PendingEdit[] = [];
  const recovery: PendingEdit[] = [];
  for (const item of queue) {
    const { edit } = item;
    const source = edit.kind === 'add' ? edit.closing?.id :
      edit.kind === 'settings' ? undefined : edit.cycleId;
    if (matchesScope(item, failed.uid, failed.coupleId) &&
        (item.id === failed.id || (source && blocked.has(source)))) {
      // A deletion only needs its date for review, not a copy of the full history.
      recovery.push(edit.kind === 'delete' ? {
        ...item, edit: { kind: 'delete', cycleId: edit.cycleId, startDate: edit.expected?.startDate },
      } : item);
      if (edit.kind === 'add') blocked.add(edit.cycle.id);
    } else {
      pending.push(item);
    }
  }
  return { pending, recovery };
}

export function isTransient(error: unknown) {
  const code = (error as { code?: string })?.code;
  return code === 'unavailable' || code === 'deadline-exceeded' ||
    code === 'aborted' || code === 'auth/network-request-failed';
}

export function isAutomaticEntry(edit: Extract<ChartEdit, { kind: 'day' }>) {
  if (edit.field !== 'log') return false;
  if (edit.source) return edit.source === 'automatic';
  // Before 2D, manual second peaks could also carry isAutoPeak. Only the
  // generated entry had this fixed note and no bleeding selection.
  return edit.day.isAutoPeak === true && edit.day.notes === AUTO_PEAK_NOTE && !edit.day.bleeding;
}

// Persist the intended value, never a toggle. Replay against the latest remote
// day so a log and a separate checkmark (or edits to other dates) can coexist.
export function applyDay(cycle: Cycle, edit: Extract<ChartEdit, { kind: 'day' }>): Cycle {
  const previous = cycle.days.find(day => day.date === edit.day.date);
  if (isAutomaticEntry(edit) && (previous || cycle.isComplete ||
      !shouldAutoRecordPeak(cycle, edit.day.cycleDay))) return cycle;
  const day = edit.field === 'intercourse'
    ? { ...(previous || { date: edit.day.date, cycleDay: edit.day.cycleDay, reading: 'none' as const }), intercourse: edit.day.intercourse }
    : { ...edit.day, intercourse: previous?.intercourse };
  return normalizeCycleData({ ...cycle, days: [...cycle.days.filter(item => item.date !== day.date), day] });
}

export function overlayEdits(cycles: Cycle[], settings: SharedAppSettings, pending: PendingEdit[]) {
  const byId = new Map(cycles.map(cycle => [cycle.id, cycle]));
  const shared = { ...settings };
  for (const { edit } of pending) {
    switch (edit.kind) {
      case 'settings':
        Object.assign(shared, edit.values);
        break;
      case 'delete': {
        const current = byId.get(edit.cycleId);
        if (current?.isComplete && edit.expected && sameCycle(current, edit.expected)) byId.delete(edit.cycleId);
        break;
      }
      case 'day': {
        const cycle = byId.get(edit.cycleId);
        if (cycle && containsDate(cycle, edit.day.date) && getCycleDay(cycle, edit.day.date) === edit.day.cycleDay) {
          byId.set(cycle.id, applyDay(cycle, edit));
        }
        break;
      }
      case 'add': {
        if (byId.has(edit.cycle.id)) break;
        if (edit.closing) {
          const previous = byId.get(edit.closing.id);
          if (!previous || previous.isComplete || previous.startDate >= edit.cycle.startDate) break;
          const { closed, opened } = splitCycle(previous, edit.cycle);
          byId.set(previous.id, closed);
          byId.set(opened.id, opened);
        } else if (![...byId.values()].some(item => overlaps(item, edit.cycle))) {
          byId.set(edit.cycle.id, edit.cycle);
        }
        break;
      }
    }
  }
  return {
    cycles: [...byId.values()].sort((a, b) => a.startDate.localeCompare(b.startDate)),
    settings: shared,
  };
}
