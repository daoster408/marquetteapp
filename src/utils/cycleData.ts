import { Cycle, DayLog } from '../types';
import { addDaysToISO, findPeakDay, getCycleDay } from './marquetteAlgorithm';

export function sortCycleDays(days: DayLog[]): DayLog[] {
  return [...days].sort((a, b) => a.cycleDay - b.cycleDay);
}

export function getCyclePeakDay(cycle: Pick<Cycle, 'days' | 'peakDay'>): number | undefined {
  const peakFromLogs = findPeakDay(cycle.days);
  if (peakFromLogs !== null) return peakFromLogs;

  return cycle.days.length === 0 ? cycle.peakDay : undefined;
}

export function normalizeCycleData(cycle: Cycle): Cycle {
  const days = sortCycleDays(cycle.days);
  const peakDay = getCyclePeakDay({ ...cycle, days });
  const cycleLength = cycle.isComplete && cycle.endDate
    ? getCycleDay(cycle, cycle.endDate)
    : cycle.cycleLength;
  const lutealPhaseLength = cycle.isComplete && cycleLength && peakDay && cycleLength > peakDay
    ? cycleLength - peakDay
    : undefined;

  return {
    ...cycle,
    days,
    peakDay,
    cycleLength,
    lutealPhaseLength,
  };
}

export function validDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const ms = Date.parse(value + 'T00:00:00Z');
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value;
}

export function containsDate(cycle: Cycle, date: string) {
  return validDate(date) && date >= cycle.startDate && (!cycle.endDate || date <= cycle.endDate);
}

export function overlaps(a: Cycle, b: Cycle) {
  return (!a.endDate || b.startDate <= a.endDate) && (!b.endDate || a.startDate <= b.endDate);
}

export function validateHistory(cycles: Cycle[], currentCycleId?: string | null) {
  const ordered = [...cycles].sort((a, b) => a.startDate.localeCompare(b.startDate));
  if (!cycles.length) throw new Error('The backup contains no cycles.');
  if (new Set(cycles.map(c => c.id)).size !== cycles.length) throw new Error('The backup contains duplicate cycle IDs.');
  for (const [index, cycle] of ordered.entries()) {
    const next = ordered[index + 1];
    if (!cycle.id?.trim() || /[/]|^\.{1,2}$|^__.*__$/.test(cycle.id)) throw new Error('The backup contains an empty or unsupported cycle ID.');
    if (typeof cycle.isComplete !== 'boolean') throw new Error('A cycle is missing a valid completion status.');
    if (!cycle.isComplete && cycle.endDate) throw new Error('An open cycle has an end date.');
    if (cycle.endDate && cycle.endDate < cycle.startDate) throw new Error('A cycle ends before it starts.');
    if (next && cycle.startDate === next.startDate) throw new Error('Two cycles have the same start date.');
    if (next && !cycle.isComplete) throw new Error('A previous cycle is still marked as open.');
    if (next && cycle.endDate && cycle.endDate >= next.startDate) {
      throw new Error('The backup contains overlapping cycles.');
    }
    if (!validDate(cycle.startDate) || (cycle.isComplete && (!cycle.endDate || !validDate(cycle.endDate)))) {
      throw new Error('A cycle has an invalid or missing date.');
    }
    if (new Set(cycle.days.map(day => day.date)).size !== cycle.days.length) {
      throw new Error('A cycle contains multiple entries for the same day.');
    }
    if (cycle.days.some(day => !containsDate(cycle, day.date) || getCycleDay(cycle, day.date) !== day.cycleDay)) {
      throw new Error('A daily entry falls outside its cycle or has an incorrect cycle day.');
    }
    if (cycle.days.some(day => !['low', 'high', 'peak', 'none'].includes(day.reading))) {
      throw new Error('A daily entry has an invalid reading.');
    }
  }
  if (currentCycleId !== undefined && currentCycleId !== (cycles.find(c => !c.isComplete)?.id ?? null)) {
    throw new Error('Backup current cycle does not match the cycle list.');
  }
}

// Always split the latest source, never a stale copy of its logs in a queued edit.
export function splitCycle(previous: Cycle, next: Cycle) {
  const endDate = addDaysToISO(next.startDate, -1);
  const kept = previous.days.filter(day => day.date < next.startDate);
  const moved = previous.days.filter(day => day.date >= next.startDate).map(day => ({
    ...day, cycleDay: getCycleDay(next, day.date),
  }));
  const closed = normalizeCycleData({
    ...previous, days: kept, isComplete: true, endDate,
    peakDay: previous.days.length ? undefined : previous.peakDay,
  });
  const opened = normalizeCycleData({ ...next, days: moved });
  return { closed, opened };
}
