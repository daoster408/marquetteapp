import { useCycleStore } from '../store';
import { AppSettings, Cycle } from '../types';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

const defaultSettings: AppSettings = {
  conservativeMode: false,
  notificationsEnabled: true,
  intention: 'TTA',
};

function resetStore(cycles: Cycle[] = [], currentCycleId: string | null = null) {
  useCycleStore.setState({
    cycles,
    currentCycleId,
    settings: defaultSettings,
  });
}

describe('cycle store data integrity', () => {
  beforeEach(() => {
    resetStore();
  });

  it('splits backdated cycles without dropping or duplicating existing entries', () => {
    const state = useCycleStore.getState();
    expect(state.startNewCycle('2026-01-01')).toBe(true);
    state.logDayForDate('2026-01-01', 'low');
    state.logDayForDate('2026-01-03', 'peak', 'light', 'Example');
    state.toggleIntercourse('2026-01-03');
    state.markMonitorReset('2026-01-04');
    expect(state.startNewCycle('2026-01-01')).toBe(false);
    expect(state.startNewCycle('2026-01-03')).toBe(true);
    const [closed, opened] = useCycleStore.getState().cycles;
    expect(closed).toMatchObject({ endDate: '2026-01-02', cycleLength: 2, isComplete: true });
    expect(closed.peakDay).toBeUndefined();
    expect(closed.days).toHaveLength(1);
    expect(opened.days).toEqual([
      expect.objectContaining({ cycleDay: 1, reading: 'peak', bleeding: 'light', notes: 'Example', intercourse: true }),
      expect.objectContaining({ cycleDay: 2, isMonitorReset: true }),
    ]);
    expect(opened.peakDay).toBe(1);
    expect(useCycleStore.getState().currentCycleId).toBe(opened.id);
  });

  it('rejects invalid days, overlapping cycles and empty restores without changing the chart', () => {
    const state = useCycleStore.getState();
    state.startNewCycle('2026-01-02');
    const original = useCycleStore.getState().cycles;
    for (const date of ['2026-01-01', '2026-02-30', '2999-01-01']) {
      expect(state.logDayForDate(date, 'low')).toBe(false);
      expect(state.toggleIntercourse(date)).toBe(false);
      expect(state.markMonitorReset(date)).toBe(false);
    }
    expect(state.addCompletedCycle({ id: 'past', days: [], isComplete: true,
      startDate: '2026-01-01', endDate: '2026-01-02' })).toBe(false);
    expect(() => state.restoreBackupData({ cycles: [], currentCycleId: null, settings: defaultSettings })).toThrow();
    expect(useCycleStore.getState().cycles).toBe(original);
  });

  it('clears stale peakDay when a Peak log is edited away', () => {
    resetStore([
      {
        id: 'current-cycle',
        startDate: '2026-05-01',
        isComplete: false,
        peakDay: 14,
        days: [
          {
            date: '2026-05-14',
            cycleDay: 14,
            reading: 'peak',
          },
        ],
      },
    ], 'current-cycle');

    useCycleStore.getState().logDayForDate('2026-05-14', 'low');

    const cycle = useCycleStore.getState().cycles[0];
    expect(cycle.peakDay).toBeUndefined();
    expect(cycle.days[0].reading).toBe('low');
  });

  it('records monitor reset on the selected date', () => {
    resetStore([
      {
        id: 'current-cycle',
        startDate: '2026-04-01',
        isComplete: false,
        days: [],
      },
    ], 'current-cycle');

    useCycleStore.getState().markMonitorReset('2026-04-25');

    const resetLog = useCycleStore.getState().cycles[0].days[0];
    expect(resetLog.date).toBe('2026-04-25');
    expect(resetLog.cycleDay).toBe(25);
    expect(resetLog.isMonitorReset).toBe(true);
  });

  it('refuses to start a new cycle on or before the current cycle start', () => {
    resetStore([
      {
        id: 'current-cycle',
        startDate: '2026-05-01',
        isComplete: false,
        days: [],
      },
    ], 'current-cycle');

    useCycleStore.getState().startNewCycle('2026-05-01');
    useCycleStore.getState().startNewCycle('2026-04-30');

    expect(useCycleStore.getState().cycles).toHaveLength(1);
    expect(useCycleStore.getState().currentCycleId).toBe('current-cycle');
  });

  it('refuses to start a future cycle', () => {
    resetStore();

    useCycleStore.getState().startNewCycle('2999-01-01');

    expect(useCycleStore.getState().cycles).toHaveLength(0);
    expect(useCycleStore.getState().currentCycleId).toBeNull();
  });
});
