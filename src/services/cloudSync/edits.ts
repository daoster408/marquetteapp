import { Cycle, DayLog, SharedAppSettings } from '../../types';
import { normalizeCycleData } from '../../utils/cycleData';

export interface ChartScope {
  uid: string;
  coupleId: string;
}

export type ChartEdit =
  | { kind: 'day'; cycleId: string; day: DayLog; field: 'log' | 'intercourse' }
  | { kind: 'add'; cycle: Cycle; closing?: { id: string; endDate: string } }
  | { kind: 'delete'; cycleId: string }
  | { kind: 'settings'; values: Partial<SharedAppSettings> };

export interface PendingEdit extends ChartScope {
  id: string;
  deviceId: string;
  edit: ChartEdit;
}

export function matchesScope(scope: ChartScope | null, uid?: string, coupleId?: string | null) {
  return !!scope && scope.uid === uid && scope.coupleId === coupleId;
}

export function isTransient(error: unknown) {
  const code = (error as { code?: string })?.code;
  return code === 'unavailable' || code === 'deadline-exceeded' ||
    code === 'aborted' || code === 'auth/network-request-failed';
}

// Persist the intended value, never a toggle. Replay against the latest remote
// day so a log and a separate checkmark (or edits to other dates) can coexist.
export function applyDay(cycle: Cycle, edit: Extract<ChartEdit, { kind: 'day' }>): Cycle {
  const previous = cycle.days.find(day => day.date === edit.day.date);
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
      case 'delete':
        byId.delete(edit.cycleId);
        break;
      case 'day': {
        const cycle = byId.get(edit.cycleId);
        if (cycle) byId.set(cycle.id, applyDay(cycle, edit));
        break;
      }
      case 'add': {
        const previous = edit.closing && byId.get(edit.closing.id);
        if (previous && edit.closing) {
          byId.set(previous.id, normalizeCycleData({ ...previous, isComplete: true, endDate: edit.closing.endDate }));
        }
        if (!byId.has(edit.cycle.id)) byId.set(edit.cycle.id, edit.cycle);
        break;
      }
    }
  }
  return {
    cycles: [...byId.values()].sort((a, b) => a.startDate.localeCompare(b.startDate)),
    settings: shared,
  };
}
