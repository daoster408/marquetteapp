import { execFileSync } from 'child_process';
import Constants from 'expo-constants';
import { Platform } from 'react-native';
import { isDogfoodBuild } from '../appVariant';
import { getFirebaseServices, isFirebaseConfigured, isGoogleConfigured } from '../services/cloudSync/firebase';

jest.mock('expo-application', () => ({ applicationId: 'com.daoster.app' }));
jest.mock('expo-constants', () => ({
  expoConfig: {
    android: { package: 'com.daoster.app.dogfood' },
    extra: { appVariant: 'dogfood', firebase: {
      apiKey: 'test', appId: 'test', projectId: 'demo-test', androidClientId: 'android', webClientId: 'web',
    } },
  },
}));
jest.mock('firebase/app', () => ({}));
jest.mock('firebase/auth', () => ({}));
jest.mock('firebase/firestore', () => ({}));
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

// Evaluate the config like EAS, outside Jest's EXPO_PUBLIC_* Babel inlining.
function configure(env: Record<string, string>) {
  return JSON.parse(execFileSync(process.execPath, ['-e', `
    const config = require('./app.json').expo;
    const result = require('./app.config.js')({ config });
    process.stdout.write(JSON.stringify({
      name: result.name, version: result.version, scheme: result.scheme,
      android: result.android, plugins: result.plugins,
      variant: result.extra.appVariant, firebase: !!result.extra.firebase,
      usesEnv: result.extra.firebase?.apiKey === 'test'
    }));
  `], { encoding: 'utf8', env: { ...process.env, APP_VARIANT: '', EAS_BUILD_PROFILE: '',
    EXPO_PUBLIC_FIREBASE_API_KEY: 'test', ...env } }));
}
const profiles = require('../../eas.json').build;
const stable = 'com.daoster.app';
const dogfood = 'com.daoster.app.dogfood';

describe('Android build isolation', () => {
  it.each(['default', 'development', 'preview', 'production'])('keeps %s local under inherited Firebase settings', profile => {
    if (profile !== 'default') {
      expect(profiles[profile].env.APP_VARIANT).toBe('stable');
      expect(profiles[profile].channel).not.toBe('dogfood');
    }
    const result = configure(profile === 'default' ? {} : { APP_VARIANT: 'dogfood', EAS_BUILD_PROFILE: profile });
    expect(result).toMatchObject({ name: 'Fidelis', version: '0.9.0', scheme: stable,
      android: { package: stable }, variant: 'stable', firebase: false });
    expect(result.android).not.toHaveProperty('googleServicesFile');
    expect(result.plugins || []).not.toContain('@react-native-google-signin/google-signin');
  });

  it.each(['dogfood', 'dogfoodPlay'])('resolves %s with its own package, runtime and channel', profile => {
    expect(profiles[profile]).toMatchObject({ channel: 'dogfood', env: { APP_VARIANT: 'dogfood' } });
    const result = configure({ EAS_BUILD_PROFILE: profile, APP_VARIANT: 'stable' });
    expect(result).toMatchObject({ name: 'Fidelis Dogfood', version: '0.9.1', scheme: dogfood,
      android: { package: dogfood, googleServicesFile: './google-services.dogfood.json' },
      variant: 'dogfood', firebase: true, usesEnv: true });
    expect(result.plugins).toContain('@react-native-google-signin/google-signin');
  });

  it.each([
    [stable, dogfood, 'dogfood', false],
    [null, dogfood, 'dogfood', false],
    [dogfood, stable, 'dogfood', false],
    [dogfood, dogfood, 'stable', false],
    [dogfood, dogfood, 'dogfood', true],
  ] as const)('checks installed ID %s, manifest package %s and variant %s', (installed, manifest, variant, allowed) => {
    const os = Platform.OS;
    try {
      Object.assign(Platform, { OS: 'android' });
      require('expo-application').applicationId = installed;
      Constants.expoConfig!.android!.package = manifest;
      Constants.expoConfig!.extra!.appVariant = variant;
      expect(isDogfoodBuild()).toBe(allowed);
      expect(isFirebaseConfigured()).toBe(allowed);
      expect(isGoogleConfigured()).toBe(allowed);
      if (!allowed) expect(() => getFirebaseServices()).toThrow('not configured');
    } finally {
      Object.assign(Platform, { OS: os });
    }
  });
});
