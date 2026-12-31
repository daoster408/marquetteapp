import { applicationId } from 'expo-application';
import Constants from 'expo-constants';
import { Platform } from 'react-native';

const DOGFOOD_ID = 'com.daoster.app.dogfood';

// The OTA manifest alone cannot identify the native app that installed it.
export function isDogfoodInstall() {
  return Platform.OS === 'android' && applicationId === DOGFOOD_ID;
}

export function isDogfoodBuild() {
  const config = Constants.expoConfig;
  return isDogfoodInstall() && config?.android?.package === DOGFOOD_ID &&
    config.extra?.appVariant === 'dogfood';
}
