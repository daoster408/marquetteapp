import { parseBackupContent } from '../utils/backupData';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

const validBackup = {
  format: 'fidelis.app.backup',
  version: 1,
  exportedAt: '2026-05-07T12:00:00.000Z',
  cycles: [
    {
      id: 'cycle-1',
      startDate: '2026-04-01',
      endDate: '2026-04-28',
      cycleLength: 28,
      peakDay: 14,
      isComplete: true,
      days: [
        {
          date: '2026-04-14',
          cycleDay: 14,
          reading: 'peak',
          notes: 'Peak',
          intercourse: true,
        },
      ],
    },
    {
      id: 'cycle-2',
      startDate: '2026-04-29',
      isComplete: false,
      days: [],
    },
  ],
  currentCycleId: 'cycle-2',
  settings: {
    conservativeMode: true,
    notificationsEnabled: false,
    reminderTime: '07:30',
    intention: 'TTC',
  },
};

describe('backup data', () => {
  const duplicate = { date: '2026-01-06', reading: 'low', notes: 'Example', cycleDay: 4 };
  const legacy = { ...validBackup, currentCycleId: 'c', cycles: [
    { id: 'a', startDate: '2026-01-01', endDate: '2026-01-03', cycleLength: 2, days: [], isComplete: true },
    { id: 'b', startDate: '2026-01-03', endDate: '2026-01-04', isComplete: true, days: [
      { date: '2026-01-05', cycleDay: 3, reading: 'peak' }, duplicate,
    ] },
    { id: 'c', startDate: '2026-01-06', isComplete: false, days: [{ ...duplicate, cycleDay: 1 }] },
  ] };

  it('requires explicit repair for proven boundary errors and keeps each unique log once', () => {
    const json = JSON.stringify(legacy);
    expect(() => parseBackupContent(json)).toThrow('overlapping');
    const [a, b, c] = parseBackupContent(json, true).cycles;
    expect(a.endDate).toBe('2026-01-02');
    expect(b).toMatchObject({ endDate: '2026-01-05', cycleLength: 3, peakDay: 3 });
    expect(b.days).toHaveLength(1);
    expect(c.days).toEqual([{ ...duplicate, cycleDay: 1 }]);
    expect(() => parseBackupContent(json)).toThrow('overlapping');
  });

  it('moves a misplaced log without losing fields and refuses conflicting duplicates', () => {
    const json = (days: unknown[]) => JSON.stringify({ ...legacy,
      cycles: [...legacy.cycles.slice(0, 2), { ...legacy.cycles[2], days }],
    });
    expect(parseBackupContent(json([]), true).cycles[2].days).toEqual([{ ...duplicate, cycleDay: 1 }]);
    expect(() => parseBackupContent(json([{ ...duplicate, cycleDay: 1, notes: 'Different' }]), true)).toThrow('disagree');
  });

  it('rejects invalid data even with repair enabled', () => {
    const cycle = validBackup.cycles[0];
    const day = cycle.days[0];
    for (const invalid of [
      { days: [day, day] }, { id: '../abc' }, { startDate: '2026-02-30' }, { isComplete: 'true' },
      { days: [{ ...day, cycleDay: 13 }] }, { days: [{ ...day, bleeding: ['light'] }] },
      { days: [{ ...day, date: '2026-03-31', cycleDay: 0 }] },
    ]) {
      expect(() => parseBackupContent(JSON.stringify({ ...validBackup,
        cycles: [{ ...cycle, ...invalid }, validBackup.cycles[1]],
      }), true)).toThrow();
    }
    expect(() => parseBackupContent(JSON.stringify({ ...validBackup, currentCycleId: null }), true)).toThrow();
  });

  it('parses a valid app backup without changing data', () => {
    const parsed = parseBackupContent(JSON.stringify(validBackup));

    expect(parsed.cycles).toHaveLength(2);
    expect(parsed.currentCycleId).toBe('cycle-2');
    expect(parsed.settings).toEqual(validBackup.settings);
    expect(parsed.cycles[0].days[0].reading).toBe('peak');
  });

  it('rejects a backup whose current cycle is not in the cycle list', () => {
    const invalidBackup = {
      ...validBackup,
      currentCycleId: 'missing-cycle',
    };

    expect(() => parseBackupContent(JSON.stringify(invalidBackup))).toThrow(
      'Backup current cycle does not match the cycle list.'
    );
  });

  it('never imports saved edits as a chart, even via the repair path', () => {
    const recovery = JSON.stringify({ format: 'fidelis.recovery', version: 1, edits: [] });
    expect(() => parseBackupContent(recovery, true)).toThrow('Fidelis backup');
  });

  it('rejects non-Fidelis backup content', () => {
    expect(() => parseBackupContent(JSON.stringify({ cycles: [] }))).toThrow(
      'This does not look like a Fidelis backup file.'
    );
  });

  it('normalizes stale derived cycle fields from backup content', () => {
    const backupWithStalePeak = {
      ...validBackup,
      cycles: [
        {
          id: 'cycle-1',
          startDate: '2026-04-01',
          endDate: '2026-04-28',
          cycleLength: 99,
          peakDay: 14,
          lutealPhaseLength: 85,
          isComplete: true,
          days: [
            {
              date: '2026-04-14',
              cycleDay: 14,
              reading: 'low',
            },
          ],
        },
      ],
      currentCycleId: null,
    };

    const parsed = parseBackupContent(JSON.stringify(backupWithStalePeak));

    expect(parsed.cycles[0].peakDay).toBeUndefined();
    expect(parsed.cycles[0].cycleLength).toBe(28);
    expect(parsed.cycles[0].lutealPhaseLength).toBeUndefined();
  });
});
