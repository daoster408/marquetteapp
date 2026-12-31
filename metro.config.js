const { getDefaultConfig } = require('expo/metro-config');
const { isDogfoodBuild } = require('./buildVariant');

const config = getDefaultConfig(__dirname);

// Lazy requires protect startup, but Metro still follows them into the bundle.
// Stable ships neither the Firebase JS SDK nor the Google sign-in bridge.
if (!isDogfoodBuild()) {
  config.resolver.resolveRequest = (context, name, platform) => {
    if (name.startsWith('firebase/') || name.startsWith('@firebase/') ||
        name === '@react-native-google-signin/google-signin') {
      return { type: 'empty' };
    }
    return context.resolveRequest(context, name, platform);
  };
}

module.exports = config;
