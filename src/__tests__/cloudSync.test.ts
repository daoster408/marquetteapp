import {
  createMigrationSnapshot,
  canUploadMigration,
  reviewExtension,
  shouldPromptForMigration,
  toSharedSettings,
} from '../services/cloudSync/migration';
import { isEmailInDogfoodAllowlist, normalizeDogfoodAccessEmail, parseDogfoodAllowedEmails } from '../services/cloudSync/access';
import { formatInviteCode, hashInviteSecret, parseInviteCode } from '../services/cloudSync/inviteCodes';
import { getActiveMember, isOwner } from '../services/cloudSync/repository';
import { dayLogToFirestore } from '../services/cloudSync/serialization';
import { AppSettings, CoupleMember, Cycle } from '../types';

const settings: AppSettings = {
  conservativeMode: true,
  notificationsEnabled: true,
  reminderTime: '08:30',
  intention: 'TTC',
  appLockEnabled: true,
};

const localCycle: Cycle = {
  id: 'cycle-1',
  startDate: '2026-05-01',
  isComplete: false,
  days: [
    {
      date: '2026-05-14',
      cycleDay: 14,
      reading: 'peak',
    },
  ],
};

describe('cloud sync migration', () => {
  it('previews a matching history with additional days and a later cycle', () => {
    const extended: Cycle = { ...localCycle, days: [
      ...localCycle.days, { date: '2026-05-15', cycleDay: 15, reading: 'low' },
    ], endDate: '2026-05-31', isComplete: true };
    const next = { ...localCycle, id: 'next', startDate: '2026-06-01', days: [] };
    expect(reviewExtension([extended, next], [localCycle])).toEqual({
      addedCycles: 1, addedDays: 1, closesCycle: true, writes: [extended, next],
    });
    expect(reviewExtension([localCycle], [localCycle]).writes).toEqual([]);
  });

  it('blocks conflicting or missing cloud days, unrelated IDs and duplicate IDs', () => {
    const changed = { ...localCycle, days: [{ ...localCycle.days[0], notes: 'different' }] };
    expect(() => reviewExtension([changed], [localCycle])).toThrow('differs');
    expect(() => reviewExtension([{ ...localCycle, days: [] }], [localCycle])).toThrow('differs');
    expect(() => reviewExtension([{ ...localCycle, id: 'other' }], [localCycle])).toThrow('differs');
    expect(() => reviewExtension([localCycle, localCycle], [])).toThrow('cycle IDs');
  });

  it('distinguishes backup integrity failures from a cloud conflict without disclosing entries', () => {
    const next = { ...localCycle, id: 'next', startDate: '2026-06-01', days: [] };
    const complete = { ...localCycle, isComplete: true, endDate: '2026-06-01' };
    expect(() => reviewExtension([{ ...localCycle, id: 'bad/id' }], [])).toThrow('unsupported cycle ID');
    expect(() => reviewExtension([{ ...localCycle, endDate: '2026-05-31' }], [])).toThrow('open cycle has an end date');
    expect(() => reviewExtension([{ ...complete, endDate: '2026-04-30' }], [])).toThrow('ends before');
    expect(() => reviewExtension([localCycle, next], [])).toThrow('still marked as open');
    expect(() => reviewExtension([complete, { ...localCycle, id: 'second' }], [])).toThrow('same start date');
    expect(() => reviewExtension([next, complete], [localCycle])).toThrow('overlapping cycles');
    expect(() => reviewExtension([{ ...localCycle, days: [...localCycle.days, ...localCycle.days] }], []))
      .toThrow('multiple entries for the same day');
  });

  it('creates a migration snapshot from local cycle data', () => {
    const snapshot = createMigrationSnapshot([localCycle], 'cycle-1', settings);

    expect(snapshot?.cycles).toHaveLength(1);
    expect(snapshot?.currentCycleId).toBe('cycle-1');
    expect(snapshot?.cycles[0].peakDay).toBe(14);
  });

  it('does not create a migration snapshot without local cycles', () => {
    expect(createMigrationSnapshot([], null, settings)).toBeNull();
  });

  it('blocks migration when the cloud family chart already has cycles', () => {
    const snapshot = createMigrationSnapshot([localCycle], 'cycle-1', settings);

    expect(canUploadMigration(snapshot, [localCycle])).toEqual({
      allowed: false,
      reason: 'This family chart already has cloud cycle data. Export a backup before choosing a deliberate merge path.',
    });
  });

  it('does not prompt again after keeping the cloud family chart', () => {
    const snapshot = createMigrationSnapshot([localCycle], 'cycle-1', settings);

    expect(shouldPromptForMigration(snapshot, 'couple-1', ['couple-1'], [])).toBe(false);
  });

  it('does not prompt again after local data was uploaded', () => {
    const snapshot = createMigrationSnapshot([localCycle], 'cycle-1', settings);

    expect(shouldPromptForMigration(snapshot, 'couple-1', [], ['couple-1'])).toBe(false);
  });

  it('keeps device-only settings local when creating shared settings', () => {
    expect(toSharedSettings(settings)).toEqual({
      conservativeMode: true,
      intention: 'TTC',
    });
  });
});

describe('cloud sync roles', () => {
  const members: CoupleMember[] = [
    { uid: 'owner-1', role: 'owner', removedAt: null },
    { uid: 'member-1', role: 'member', removedAt: null },
    { uid: 'removed-1', role: 'member', removedAt: '2026-05-15T12:00:00.000Z' },
  ];

  it('identifies active owners only', () => {
    expect(isOwner(members, 'owner-1')).toBe(true);
    expect(isOwner(members, 'member-1')).toBe(false);
    expect(isOwner(members, 'removed-1')).toBe(false);
  });

  it('ignores removed member records', () => {
    expect(getActiveMember(members, 'removed-1')).toBeNull();
  });
});

describe('cloud sync invite codes', () => {
  const family = 'aB12Il34mnOP56QrST78';
  const secret = 'ABCDEFGHJKLMNPQR';

  it('formats and parses invite codes without changing the couple id case', () => {
    const code = formatInviteCode(family, secret);
    expect(parseInviteCode(code)).toEqual({ coupleId: family, secret });
    expect(parseInviteCode(' ' + family + '\u200b.\n' + secret.toLowerCase() + '\u200e'))
      .toEqual({ coupleId: family, secret });
  });

  it('rejects partial selections, extra text and characters outside the invite alphabet', () => {
    for (const code of [family, secret, family + '.' + secret.slice(1), family + '.' + secret + '.extra',
      family + '.' + secret.replace('B', '0'), family.replace('1', '/') + '.' + secret]) {
      expect(() => parseInviteCode(code)).toThrow('Copy the full invite');
    }
  });

  it('hashes invite secrets deterministically', async () => {
    await expect(hashInviteSecret('couple-1', 'SECRET')).resolves.toBe(
      await hashInviteSecret('couple-1', 'secret')
    );
  });
});

describe('cloud sync dogfood access', () => {
  it('normalizes tester emails for auth and allowlist checks', () => {
    expect(normalizeDogfoodAccessEmail('  Brian.Dao1@GMAIL.com  ')).toBe('brian.dao1@gmail.com');
  });

  it('parses comma-separated dogfood allowlists without duplicates', () => {
    expect(parseDogfoodAllowedEmails('one@example.com, TWO@example.com,one@example.com')).toEqual([
      'one@example.com',
      'two@example.com',
    ]);
  });

  it('checks allowlisted emails case-insensitively', () => {
    expect(isEmailInDogfoodAllowlist('TWO@example.com', ['one@example.com', 'two@example.com'])).toBe(true);
    expect(isEmailInDogfoodAllowlist('crawlerrobo@gmail.com', ['one@example.com'])).toBe(false);
  });
});

describe('cloud sync firestore serialization', () => {
  it('does not leave undefined values in day logs before upload', () => {
    const day = {
      date: '2026-05-16',
      cycleDay: 1,
      reading: 'none' as const,
      bleeding: undefined,
      notes: undefined,
      isAutoPeak: false,
    };

    expect(dayLogToFirestore(day)).toEqual({
      date: '2026-05-16',
      cycleDay: 1,
      reading: 'none',
      isAutoPeak: false,
    });
  });
});
