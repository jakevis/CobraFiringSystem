/**
 * Builds the Expo modules from source instead of using Expo's precompiled
 * XCFrameworks.
 *
 * The precompiled ExpoModulesCore and ExpoModulesJSI are tied to the Swift
 * compiler they were built with (6.3.1 for SDK 56). A newer Xcode (27.1,
 * Swift 6.4) refuses them: "this SDK is not supported by the compiler".
 * Building from source works with any Xcode, at the cost of a longer first
 * build. The generated ios/Podfile reads this key from
 * ios/Podfile.properties.json.
 */
const { withPodfileProperties } = require("expo/config-plugins");

module.exports = function withExpoModulesFromSource(config) {
  return withPodfileProperties(config, (cfg) => {
    cfg.modResults.EXPO_USE_PRECOMPILED_MODULES = "false";
    return cfg;
  });
};
