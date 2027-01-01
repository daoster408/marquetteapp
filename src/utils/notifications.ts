import * as Notifications from 'expo-notifications';
import * as Device from 'expo-device';
import { Platform } from 'react-native';

// Configure how notifications behave when the app is in foreground
Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowAlert: true,
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: true,
    shouldSetBadge: false,
  }),
});

/**
 * Register for push notifications (Permissions)
 */
export async function registerForPushNotificationsAsync() {
  let token;

  if (Platform.OS === 'android') {
    await Notifications.setNotificationChannelAsync('daily-reminders', {
      name: 'Daily Reminders',
      importance: Notifications.AndroidImportance.HIGH,
      vibrationPattern: [0, 250, 250, 250],
      lightColor: '#FF231F7C',
    });
  }

  if (Device.isDevice) {
    const { status: existingStatus } = await Notifications.getPermissionsAsync();
    let finalStatus = existingStatus;
    
    if (existingStatus !== 'granted') {
      const { status } = await Notifications.requestPermissionsAsync();
      finalStatus = status;
    }
    
    if (finalStatus !== 'granted') {
      return false;
    }
  } else {
    return false;
  }

  return true;
}

function dailyReminder(hour: number, minute: number): Notifications.NotificationRequestInput {
  return {
    content: {
      title: 'Fidelis',
      body: 'Time to log today.',
      sound: true,
    },
    trigger: {
      hour,
      minute,
      type: Notifications.SchedulableTriggerInputTypes.DAILY,
    },
  };
}

// Explicit changes from Settings take precedence over a pending startup read.
let reminderRevision = 0;

export async function refreshLegacyDailyReminder(enabled: boolean) {
  const revision = reminderRevision;
  try {
    const requests = await Notifications.getAllScheduledNotificationsAsync();
    for (const { identifier, content, trigger } of requests) {
      if (revision !== reminderRevision) return;
      if (!trigger || !('type' in trigger) || trigger.type !== 'daily' ||
          !content.title?.startsWith('Time to Log!') ||
          content.body !== "Don't forget to record your monitor reading today.") continue;

      if (!enabled) {
        await Notifications.cancelScheduledNotificationAsync(identifier);
        continue;
      }
      // Android replaces the alarm by ID. Keep the actual local schedule
      // rather than a default or a time imported from another device.
      await Notifications.scheduleNotificationAsync({
        ...dailyReminder(trigger.hour, trigger.minute),
        identifier,
      });
    }
  } catch {
    // Never block startup or log notification contents. Retry on next launch.
  }
}

export async function scheduleDailyReminder(hour: number, minute: number) {
  await cancelAllNotifications();
  return Notifications.scheduleNotificationAsync(dailyReminder(hour, minute));
}

/**
 * Cancel all scheduled notifications
 */
export async function cancelAllNotifications() {
  reminderRevision++;
  await Notifications.cancelAllScheduledNotificationsAsync();
}

/**
 * Check if permissions are granted
 */
export async function checkPermissions() {
  const settings = await Notifications.getPermissionsAsync();
  return settings.granted || settings.ios?.status === Notifications.IosAuthorizationStatus.PROVISIONAL;
}
