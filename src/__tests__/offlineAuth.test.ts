import AsyncStorage from '@react-native-async-storage/async-storage';
import { deleteApp, initializeApp } from 'firebase/app';
import { deferOfflineRestore, getFirebaseServices } from '../services/cloudSync/firebase';
import { SessionReadError } from '../services/cloudSync/repository';

jest.mock('../appVariant', () => ({ isDogfoodBuild: () => true }));
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('expo-constants', () => ({
  expoConfig: { extra: {
    appVariant: 'dogfood',
    firebase: { apiKey: 'demo', projectId: 'demo-offline', appId: 'demo' },
  } },
}));
jest.mock('firebase/firestore', () => ({ getFirestore: jest.fn() }));
// Use the CommonJS builds with the installed React Native persistence adapter.
jest.mock('@firebase/util', () => require('../../node_modules/@firebase/util/dist/index.cjs.js'));
jest.mock('firebase/app', () => require('@firebase/app'));
jest.mock('firebase/auth', () => require('../../node_modules/@firebase/auth/dist/rn/index.js'));

const sdk = require('firebase/auth');
const originalFetch = global.fetch;
const request = jest.fn();
const key = 'firebase:authUser:demo:[DEFAULT]';

beforeEach(async () => {
  await AsyncStorage.clear();
  global.fetch = request.mockReset().mockRejectedValue(new TypeError('Network request failed'));
});

afterEach(() => {
  global.fetch = originalFetch;
});

it('locks without starting Auth for absent, corrupt, or partial offline credentials', async () => {
  const matched = jest.fn();
  for (const raw of [null, '{', JSON.stringify({ uid: 'owner' })]) {
    if (raw) await AsyncStorage.setItem(key, raw);
    await expect(deferOfflineRestore('owner', matched)).rejects.toBeInstanceOf(SessionReadError);
  }
  expect(matched).not.toHaveBeenCalled();
  request.mockResolvedValueOnce({ status: 404 });
  expect(await deferOfflineRestore('owner', matched)).toBe(false);
  expect(matched).not.toHaveBeenCalled();
});

it('does not turn a local storage failure into a sign-out', async () => {
  jest.mocked(AsyncStorage.getItem).mockRejectedValueOnce(new Error('Busy'));
  await expect(deferOfflineRestore('owner')).rejects.toBeInstanceOf(SessionReadError);
  expect(request).not.toHaveBeenCalled();
});

it('protects the actual native Firebase session through offline launch and reconnect', async () => {
  const app = initializeApp({ apiKey: 'demo', projectId: 'demo-offline', appId: 'demo' });
  const auth = sdk.initializeAuth(app, { persistence: sdk.getReactNativePersistence(AsyncStorage) });
  const account = { localId: 'owner', email: 'test@example.invalid', emailVerified: true };
  const reply = (body: object) => ({ ok: true, json: async () => body });
  request.mockResolvedValueOnce(reply({
    ...account, idToken: 'synthetic', refreshToken: 'synthetic', expiresIn: '3600',
  })).mockResolvedValueOnce(reply({ users: [account] }));
  await sdk.signInWithEmailAndPassword(auth, account.email, 'synthetic');
  await deleteApp(app);
  const before = await AsyncStorage.getItem(key);
  expect(before).toBeTruthy();
  request.mockClear();
  const incomplete = JSON.parse(before!);
  delete incomplete.stsTokenManager.refreshToken;
  await AsyncStorage.setItem(key, JSON.stringify(incomplete));
  const matched = jest.fn();
  await expect(deferOfflineRestore('owner', matched)).rejects.toBeInstanceOf(SessionReadError);
  await AsyncStorage.setItem(key, before!);
  await expect(deferOfflineRestore('other', matched)).rejects.toBeInstanceOf(SessionReadError);
  expect(matched).not.toHaveBeenCalled();
  request.mockResolvedValueOnce({ status: 0 });
  expect(await deferOfflineRestore('owner', matched)).toBe(true);
  expect(matched).toHaveBeenCalledTimes(1);
  expect(request).toHaveBeenCalledWith('https://identitytoolkit.googleapis.com/', {
    method: 'HEAD', credentials: 'omit', signal: expect.anything(),
    headers: { 'Cache-Control': 'no-cache, no-store' },
  });
  expect(await AsyncStorage.getItem(key)).toBe(before);

  jest.useFakeTimers();
  try {
    request.mockReturnValueOnce(new Promise(() => {}));
    const stalled = deferOfflineRestore('owner', matched);
    await jest.advanceTimersByTimeAsync(0);
    expect(matched).toHaveBeenCalledTimes(2);
    await jest.advanceTimersByTimeAsync(4000);
    expect(await stalled).toBe(true);
  } finally {
    jest.useRealTimers();
  }

  request.mockResolvedValueOnce({ status: 403 });
  expect(await deferOfflineRestore('owner')).toBe(false);
  request.mockResolvedValueOnce(reply({ users: [account] }));
  const services = getFirebaseServices();
  await services.auth.authStateReady();
  expect(services.auth.currentUser?.uid).toBe('owner');
  await services.auth.signOut();
  expect(await AsyncStorage.getItem(key)).toBeNull();
  expect(await deferOfflineRestore('owner')).toBe(false);
  await deleteApp(services.app);
});
