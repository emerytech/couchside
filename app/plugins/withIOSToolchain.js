const { withXcodeProject } = require('expo/config-plugins');

// EAS local builds ignore ios.image. Check Xcode's own build settings even
// when the archive is built directly with xcodebuild after Expo prebuild.
module.exports = config => withXcodeProject(config, config => {
  // Preview and self-built copies can also use the Release configuration.
  // Only distribution and simulator QA profiles need the release toolchain.
  const { EAS_BUILD_PROFILE: profile, EXPO_PUBLIC_STORE_EDITION: store,
    EXPO_PUBLIC_BETA_UNLOCK: beta } = process.env;
  if (store !== '1' && beta !== '1' &&
      !['release-candidate', 'production', 'tf-local', 'beta', 'simulator'].includes(profile)) {
    return config;
  }
  const project = config.modResults;
  const { uuid, target } = project.getTarget('com.apple.product-type.application');
  const name = 'Verify Couchside iOS toolchain';
  if (target.buildPhases.some(phase => phase.comment === name)) return config;
  project.addBuildPhase([], 'PBXShellScriptBuildPhase', name, uuid, {
    shellPath: '/bin/sh',
    shellScript: 'sh "$SRCROOT/../scripts/check-ios-toolchain.sh" target',
    inputPaths: ['"$(SRCROOT)/../scripts/check-ios-toolchain.sh"', '"$(SRCROOT)/../.xcode-version"'],
    alwaysOutOfDate: true,
  });
  return config;
});
