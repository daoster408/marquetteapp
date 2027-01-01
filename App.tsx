import React, { useCallback, useEffect, useState } from 'react';
import { AppState, View, ActivityIndicator, StyleSheet } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { NavigationContainer, useNavigation } from '@react-navigation/native';
import { createNativeStackNavigator, NativeStackNavigationProp } from '@react-navigation/native-stack';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { Button, PaperProvider, MD3LightTheme, Text } from 'react-native-paper';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';

import RecoveryScreen from './src/screens/RecoveryScreen';
import AppErrorBoundary from './src/components/AppErrorBoundary';
import { DogfoodVersion } from './src/components/DogfoodVersion';
import {
  DashboardScreen,
  LogScreen,
  CalendarScreen,
  HistoryScreen,
  MigrationScreen,
  SettingsScreen,
  WorkspaceScreen,
} from './src/screens';
import { COLORS, STRINGS } from './src/constants';
import { shouldPromptForMigration } from './src/services/cloudSync/migration';
import { matchesScope } from './src/services/cloudSync/edits';
import { initializeAppStore, useCycleStore } from './src/store';
import { refreshLegacyDailyReminder } from './src/utils/notifications';

// Custom theme
const theme = {
  ...MD3LightTheme,
  colors: {
    ...MD3LightTheme.colors,
    primary: COLORS.primary,
    secondary: COLORS.secondary,
    background: COLORS.background,
    surface: COLORS.surface,
  },
};

// Navigation types
export type RootStackParamList = {
  Main: undefined;
  Log: undefined;
  Recovery: undefined;
};

export type TabParamList = {
  Dashboard: undefined;
  Calendar: undefined;
  History: undefined;
  Settings: undefined;
};

const Stack = createNativeStackNavigator<RootStackParamList>();

// The stable 0.9.0 binary does not ship Google Sign-In.
function AuthScreen() {
  const SignIn = require('./src/screens/AuthScreen').default as typeof import('./src/screens/AuthScreen').default;
  return <SignIn />;
}
const Tab = createBottomTabNavigator<TabParamList>();

// Loading Screen
function LoadingScreen() {
  return (
    <View style={styles.loadingContainer}>
      <Text variant="headlineMedium" style={styles.loadingTitle}>
        {STRINGS.appName}
      </Text>
      <ActivityIndicator size="large" color={COLORS.primary} style={styles.spinner} />
      <Text variant="bodyMedium" style={styles.loadingText}>
        Loading...
      </Text>
    </View>
  );
}

function AppLockScreen({
  error,
  isUnlocking,
  onUnlock,
}: {
  error: string | null;
  isUnlocking: boolean;
  onUnlock: () => void;
}) {
  return (
    <View style={styles.loadingContainer}>
      <MaterialCommunityIcons name="lock" size={44} color={COLORS.primary} />
      <Text variant="headlineSmall" style={styles.loadingTitle}>
        Unlock Fidelis
      </Text>
      <Text variant="bodyMedium" style={styles.loadingText}>
        Use your device lock to open your family chart.
      </Text>
      <Button
        mode="contained"
        onPress={onUnlock}
        loading={isUnlocking}
        disabled={isUnlocking}
        style={styles.unlockButton}
      >
        Unlock
      </Button>
      {!!error && (
        <Text variant="bodySmall" style={styles.lockError}>
          {error}
        </Text>
      )}
    </View>
  );
}

function SyncStatus() {
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const { cloudMode, cloudUser, activeCoupleId, pendingEdits, retryCloudSync, getRecoveryEdits } = useCycleStore();
  const pending = pendingEdits.some(item => matchesScope(item, cloudUser?.uid, activeCoupleId));
  if (!pending && getRecoveryEdits().length) {
    return (
      <Button compact icon="alert-circle-outline" textColor="#fff"
        accessibilityLabel="Review edits that did not sync" onPress={() => navigation.navigate('Recovery')}>
        Review
      </Button>
    );
  }
  if (cloudMode !== 'cached' && !pending) return null;
  return (
    <Button
      compact
      icon={cloudMode === 'cached' ? 'cloud-off-outline' : 'cloud-upload-outline'}
      onPress={cloudMode === 'cached' ? retryCloudSync : undefined}
      textColor="#fff"
      accessibilityLabel={cloudMode === 'cached' ? 'Using saved chart. Retry sync' : 'Changes pending upload'}
    >
      {pending ? 'Pending' : 'Reconnecting'}
    </Button>
  );
}

// Tab Navigator
function TabNavigator() {
  return (
    <Tab.Navigator
      screenOptions={{
        tabBarActiveTintColor: COLORS.primary,
        tabBarInactiveTintColor: COLORS.textSecondary,
        tabBarStyle: {
          backgroundColor: COLORS.surface,
          borderTopColor: COLORS.border,
        },
        headerStyle: {
          backgroundColor: COLORS.primary,
        },
        headerTintColor: '#FFF',
        headerRight: () => <SyncStatus />,
        headerTitleStyle: {
          fontWeight: 'bold',
        },
      }}
    >
      <Tab.Screen
        name="Dashboard"
        component={DashboardScreen}
        options={{
          title: 'Today',
          tabBarLabel: 'Today',
          headerTitle: STRINGS.appName,
          tabBarIcon: ({ color, size }) => (
            <MaterialCommunityIcons name="home-heart" color={color} size={size} />
          ),
        }}
      />
      <Tab.Screen
        name="Calendar"
        component={CalendarScreen}
        options={{
          title: 'Calendar',
          tabBarLabel: 'Calendar',
          tabBarIcon: ({ color, size }) => (
            <MaterialCommunityIcons name="calendar-month" color={color} size={size} />
          ),
        }}
      />
      <Tab.Screen
        name="History"
        component={HistoryScreen}
        options={{
          title: 'History',
          tabBarLabel: 'History',
          tabBarIcon: ({ color, size }) => (
            <MaterialCommunityIcons name="chart-timeline-variant" color={color} size={size} />
          ),
        }}
      />
      <Tab.Screen
        name="Settings"
        component={SettingsScreen}
        options={{
          title: 'Settings',
          tabBarLabel: 'Settings',
          tabBarIcon: ({ color, size }) => (
            <MaterialCommunityIcons name="cog" color={color} size={size} />
          ),
        }}
      />
    </Tab.Navigator>
  );
}

// Main App
export default function App() {
  const [isReady, setIsReady] = useState(false);
  const [storageError, setStorageError] = useState<string | null>(null);
  const {
    activeCoupleId,
    cloudMode,
    cloudError,
    retryCloudSync,
    signOutUser,
    migrationCompletedCoupleIds,
    migrationDismissedCoupleIds,
    getPendingMigration,
    freshStartReview,
    cloudUser,
    settings,
  } = useCycleStore();
  const [isAppUnlocked, setIsAppUnlocked] = useState(false);
  const [isAppUnlocking, setIsAppUnlocking] = useState(false);
  const [appLockError, setAppLockError] = useState<string | null>(null);

  const startApp = useCallback(async () => {
    setStorageError(null);
    try {
      await initializeAppStore();
      void refreshLegacyDailyReminder(useCycleStore.getState().settings.notificationsEnabled);
      setIsReady(true);
    } catch {
      setStorageError('Saved data could not be opened. Retry without clearing app storage.');
    }
  }, []);

  useEffect(() => {
    void startApp();
  }, [startApp]);

  useEffect(() => {
    // A default (not yet hydrated) preference must never unlock a cached chart.
    setIsAppUnlocked(false);
    setAppLockError(null);
  }, [settings.appLockEnabled]);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', status => {
      if (settings.appLockEnabled && status !== 'active') {
        setIsAppUnlocked(false);
      }
    });

    return () => subscription.remove();
  }, [settings.appLockEnabled]);

  const unlockApp = useCallback(async () => {
    if (isAppUnlocking) return;

    setIsAppUnlocking(true);
    setAppLockError(null);
    try {
      const LocalAuthentication = require('expo-local-authentication') as typeof import('expo-local-authentication');
      const result = await LocalAuthentication.authenticateAsync({
        promptMessage: 'Unlock Fidelis',
        cancelLabel: 'Cancel',
        fallbackLabel: 'Use device passcode',
        disableDeviceFallback: false,
      });

      if (result.success) {
        setIsAppUnlocked(true);
        return;
      }

      setAppLockError('Fidelis is locked until your device verifies it is you.');
    } catch {
      setAppLockError('Device unlock is not available right now.');
    } finally {
      setIsAppUnlocking(false);
    }
  }, [isAppUnlocking]);

  if (!isReady) {
    return (
      <SafeAreaProvider>
        <PaperProvider theme={theme}>
          {storageError ? (
            <View style={styles.loadingContainer}>
              <Text style={styles.loadingText}>{storageError}</Text>
              <Button icon="refresh" mode="contained" onPress={startApp}>Retry</Button>
            </View>
          ) : <LoadingScreen />}
          <StatusBar style="dark" />
        </PaperProvider>
      </SafeAreaProvider>
    );
  }

  const showFreshStart = cloudMode === 'ready' && !!freshStartReview &&
    freshStartReview.uid === cloudUser?.uid && freshStartReview.coupleId === activeCoupleId;
  const shouldShowMigration = showFreshStart || (cloudMode === 'ready' &&
    shouldPromptForMigration(
      getPendingMigration(),
      activeCoupleId,
      migrationDismissedCoupleIds,
      migrationCompletedCoupleIds
    ));
  const shouldShowAppLock = Boolean(settings.appLockEnabled) &&
    !isAppUnlocked &&
    (cloudMode === 'local' || cloudMode === 'cached' || cloudMode === 'ready' || cloudMode === 'error');

  return (
    <SafeAreaProvider>
      <PaperProvider theme={theme}>
        <AppErrorBoundary>
          {shouldShowAppLock && (
            <AppLockScreen
              error={appLockError}
              isUnlocking={isAppUnlocking}
              onUnlock={unlockApp}
            />
          )}
          {cloudMode === 'signed-out' && <AuthScreen />}
          {!shouldShowAppLock && cloudMode === 'workspace-required' && <WorkspaceScreen />}
          {!shouldShowAppLock && (cloudMode === 'restoring-auth' || cloudMode === 'syncing') && <LoadingScreen />}
          {!shouldShowAppLock && shouldShowMigration && <MigrationScreen freshStart={showFreshStart} />}
          {!shouldShowAppLock && cloudMode === 'error' && (
            <View style={styles.loadingContainer}>
              <Text variant="headlineSmall" style={styles.loadingTitle}>Family chart unavailable</Text>
              <Text style={styles.loadingText}>{cloudError || 'Check your connection and retry.'}</Text>
              <Button icon="refresh" mode="contained" onPress={retryCloudSync}>Retry</Button>
              <Button icon="logout" onPress={signOutUser}>Sign out</Button>
              <DogfoodVersion />
            </View>
          )}
          {!shouldShowAppLock && (cloudMode === 'local' || cloudMode === 'cached' || (cloudMode === 'ready' && !shouldShowMigration)) && (
            <NavigationContainer>
              <Stack.Navigator
                screenOptions={{
                  headerStyle: {
                    backgroundColor: COLORS.primary,
                  },
                  headerTintColor: '#FFF',
                  headerTitleStyle: {
                    fontWeight: 'bold',
                  },
                }}
              >
                <Stack.Screen
                  name="Main"
                  component={TabNavigator}
                  options={{ headerShown: false }}
                />
                <Stack.Screen
                  name="Log"
                  component={LogScreen}
                  options={{
                    title: 'Log Reading',
                    presentation: 'modal',
                  }}
                />
                <Stack.Screen name="Recovery" component={RecoveryScreen} options={{ title: 'Saved edits' }} />
              </Stack.Navigator>
            </NavigationContainer>
          )}
          <StatusBar style="light" />
        </AppErrorBoundary>
      </PaperProvider>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  loadingContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: COLORS.background,
  },
  loadingTitle: {
    color: COLORS.primary,
    marginBottom: 24,
  },
  spinner: {
    marginBottom: 16,
  },
  loadingText: {
    color: COLORS.textSecondary,
  },
  unlockButton: {
    marginTop: 18,
  },
  lockError: {
    color: COLORS.warning,
    marginTop: 12,
    paddingHorizontal: 28,
    textAlign: 'center',
  },
});
