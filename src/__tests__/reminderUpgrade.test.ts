import * as Notifications from 'expo-notifications';
import { cancelAllNotifications, refreshLegacyDailyReminder } from '../utils/notifications';

jest.mock('expo-notifications', () => ({
  SchedulableTriggerInputTypes: { DAILY: 'daily' },
  setNotificationHandler: jest.fn(),
  getAllScheduledNotificationsAsync: jest.fn(),
  scheduleNotificationAsync: jest.fn(),
  cancelScheduledNotificationAsync: jest.fn(),
  cancelAllScheduledNotificationsAsync: jest.fn(),
}));

const read = jest.mocked(Notifications.getAllScheduledNotificationsAsync);
const schedule = jest.mocked(Notifications.scheduleNotificationAsync);
const cancel = jest.mocked(Notifications.cancelScheduledNotificationAsync);
const cancelAll = jest.mocked(Notifications.cancelAllScheduledNotificationsAsync);
const legacy: Notifications.NotificationRequest = {
  identifier: 'old-daily',
  content: {
    title: 'Time to Log! \uD83D\uDCDD',
    body: "Don't forget to record your monitor reading today.",
    data: { previous: true },
    sound: 'default',
    subtitle: null,
    categoryIdentifier: null,
  },
  trigger: { type: Notifications.SchedulableTriggerInputTypes.DAILY, hour: 0, minute: 15 },
};

beforeEach(() => {
  jest.clearAllMocks();
  read.mockResolvedValue([legacy]);
  schedule.mockResolvedValue(legacy.identifier);
});

it('replaces only the legacy daily request in place and does not repeat the upgrade', async () => {
  const neutral = { title: 'Fidelis', body: 'Time to log today.', sound: true };
  await refreshLegacyDailyReminder(true);
  expect(schedule).toHaveBeenCalledWith({
    identifier: legacy.identifier, content: neutral, trigger: legacy.trigger,
  });
  read.mockResolvedValue([{ ...legacy, content: { ...legacy.content, title: neutral.title, body: neutral.body } }]);
  await refreshLegacyDailyReminder(true);
  expect(schedule).toHaveBeenCalledTimes(1);
  expect(cancel).not.toHaveBeenCalled();
  expect(cancelAll).not.toHaveBeenCalled();
});

it('never creates a reminder from a preference or changes unrelated requests', async () => {
  read.mockResolvedValueOnce([]).mockResolvedValueOnce([
    { ...legacy, identifier: 'other', content: { ...legacy.content, body: 'Another reminder' } },
    { ...legacy, identifier: 'once', trigger: null },
  ]);
  await refreshLegacyDailyReminder(true);
  await refreshLegacyDailyReminder(true);
  expect(schedule).not.toHaveBeenCalled();
  expect(cancel).not.toHaveBeenCalled();
  expect(cancelAll).not.toHaveBeenCalled();
});

it('removes a stale legacy request instead of re-enabling disabled reminders', async () => {
  await refreshLegacyDailyReminder(false);
  expect(schedule).not.toHaveBeenCalled();
  expect(cancel).toHaveBeenCalledWith(legacy.identifier);
  expect(cancelAll).not.toHaveBeenCalled();
});

it('does not clear schedules on a native failure and retries on the next launch', async () => {
  read.mockRejectedValueOnce(new Error('unavailable'));
  schedule.mockRejectedValueOnce(new Error('unavailable'));
  await refreshLegacyDailyReminder(true);
  await refreshLegacyDailyReminder(true);
  await refreshLegacyDailyReminder(true);
  expect(schedule).toHaveBeenCalledTimes(2);
  expect(cancelAll).not.toHaveBeenCalled();
  expect(cancel).not.toHaveBeenCalled();
});

it('a user switching reminders off wins over a delayed startup read', async () => {
  let finish!: (requests: Notifications.NotificationRequest[]) => void;
  read.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  const upgrade = refreshLegacyDailyReminder(true);
  const disable = cancelAllNotifications();
  finish([legacy]);
  await Promise.all([upgrade, disable]);
  expect(cancelAll).toHaveBeenCalledTimes(1);
  expect(schedule).not.toHaveBeenCalled();
});
