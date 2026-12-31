import Constants from 'expo-constants';
import { isDogfoodBuild } from '../../appVariant';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { FirebaseApp, getApp, getApps, initializeApp } from 'firebase/app';
import { Auth, initializeAuth, Persistence } from 'firebase/auth';
import { Firestore, getFirestore } from 'firebase/firestore';
import { parseDogfoodAllowedEmails } from './access';
import { SessionReadError } from './repository';

interface FirebaseExtraConfig {
  apiKey?: string;
  authDomain?: string;
  projectId?: string;
  storageBucket?: string;
  messagingSenderId?: string;
  appId?: string;
  androidClientId?: string;
  webClientId?: string;
  dogfoodAllowedEmails?: string;
}

function getExtraConfig(): FirebaseExtraConfig {
  if (!isDogfoodBuild()) return {};
  return (Constants.expoConfig?.extra?.firebase || {}) as FirebaseExtraConfig;
}

export function getFirebaseConfig() {
  const extra = getExtraConfig();

  return {
    apiKey: extra.apiKey || '',
    authDomain: extra.authDomain || '',
    projectId: extra.projectId || '',
    storageBucket: extra.storageBucket || '',
    messagingSenderId: extra.messagingSenderId || '',
    appId: extra.appId || '',
  };
}

export function isFirebaseConfigured(): boolean {
  const config = getFirebaseConfig();
  return Boolean(config.apiKey && config.projectId && config.appId);
}

export function isGoogleConfigured(): boolean {
  const extra = getExtraConfig();
  return Boolean(extra.androidClientId && extra.webClientId);
}

export function getGoogleAuthConfig() {
  const extra = getExtraConfig();
  return {
    androidClientId: extra.androidClientId || '',
    webClientId: extra.webClientId || '',
  };
}

export { isDogfoodBuild };

export function getDogfoodAllowedEmails(): string[] {
  return parseDogfoodAllowedEmails(getExtraConfig().dogfoodAllowedEmails);
}

let appInstance: FirebaseApp | null = null;
let authInstance: Auth | null = null;
let firestoreInstance: Firestore | null = null;

// Only defer a cold start. Once Auth is running its observer is authoritative,
// including a null user after sign-out or an invalidated session.
export async function deferOfflineRestore(uid: string, onMatched?: () => void): Promise<boolean> {
  if (authInstance || !isDogfoodBuild() || !uid) return false;

  // Firebase JS 12's React Native persistence uses this key for the default
  // app. Never duplicate the credential or unlock on a failed storage read.
  const { apiKey } = getFirebaseConfig();
  let saved: string | null;
  try {
    saved = await AsyncStorage.getItem(`firebase:authUser:${apiKey}:[DEFAULT]`);
  } catch {
    throw new SessionReadError('Could not read saved sign-in. Retry without clearing app storage.');
  }
  if (authInstance) return false;
  const matches = matchesSavedAccount(saved, uid, apiKey);
  if (matches) onMatched?.();

  // Don't let a cached HTTP response, a status-zero native network failure,
  // or a stalled fetch start Auth and discard the previous session offline.
  const online = await canReachAuth();
  if (authInstance || online) return false;
  if (!matches) {
    throw new SessionReadError(saved
      ? 'Saved sign-in could not be verified. Reconnect and retry.'
      : 'No saved sign-in was found on this phone. Reconnect and retry.');
  }
  return true;
}

function matchesSavedAccount(saved: string | null, uid: string, apiKey: string) {
  if (!saved) return false;
  try {
    const user = JSON.parse(saved);
    const tokens = user.stsTokenManager;
    return user.uid === uid && user.apiKey === apiKey && user.appName === '[DEFAULT]' &&
      user.isAnonymous === false && typeof user.emailVerified === 'boolean' &&
      typeof tokens?.refreshToken === 'string' && tokens.refreshToken.length > 0 &&
      typeof tokens.accessToken === 'string' && tokens.accessToken.length > 0 &&
      Number.isFinite(tokens.expirationTime);
  } catch {
    return false;
  }
}

async function canReachAuth(): Promise<boolean> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<boolean>(resolve => {
    timer = setTimeout(() => {
      resolve(false);
      controller.abort();
    }, 4000);
  });
  try {
    const probe = fetch('https://identitytoolkit.googleapis.com/', {
      method: 'HEAD', credentials: 'omit', signal: controller.signal,
      headers: { 'Cache-Control': 'no-cache, no-store' },
    }).then(response => response.status >= 100 && response.status < 600);
    return await Promise.race([probe, timeout]);
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

function createAuth(app: FirebaseApp): Auth {
  // Metro resolves the native export, but Firebase's default TS declarations omit it.
  const { getReactNativePersistence } = require('firebase/auth') as {
    getReactNativePersistence?: (storage: typeof AsyncStorage) => Persistence;
  };
  if (!getReactNativePersistence) {
    throw new Error('This build cannot save sign-in on this device. Check for a Dogfood update.');
  }
  try {
    return initializeAuth(app, { persistence: getReactNativePersistence(AsyncStorage) });
  } catch {
    // Never silently fall back to memory-only Auth: it loses the session at process exit.
    throw new Error('Saved sign-in could not be opened. Restart Dogfood without clearing app data.');
  }
}

export function getFirebaseServices(): { app: FirebaseApp; auth: Auth; db: Firestore } {
  if (!isFirebaseConfigured()) {
    throw new Error('Firebase is not configured for this build.');
  }

  if (!appInstance) {
    appInstance = getApps().length > 0 ? getApp() : initializeApp(getFirebaseConfig());
  }

  if (!authInstance) {
    authInstance = createAuth(appInstance);
  }

  if (!firestoreInstance) {
    firestoreInstance = getFirestore(appInstance);
  }

  return {
    app: appInstance,
    auth: authInstance,
    db: firestoreInstance,
  };
}
