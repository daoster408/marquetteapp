const { isDogfoodBuild } = require('./buildVariant');

module.exports = {
  dependencies: isDogfoodBuild() ? {} : {
    '@react-native-google-signin/google-signin': { platforms: { android: null, ios: null } },
  },
};
