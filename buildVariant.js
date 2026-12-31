// The EAS preview environment is shared and may itself set APP_VARIANT.
// A named native build must never inherit another profile's application ID.
function isDogfoodBuild(env = process.env) {
  if (env.EAS_BUILD_PROFILE) {
    return ['dogfood', 'dogfoodPlay'].includes(env.EAS_BUILD_PROFILE);
  }
  return env.APP_VARIANT === 'dogfood';
}

module.exports = { isDogfoodBuild };
