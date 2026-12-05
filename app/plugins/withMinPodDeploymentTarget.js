/**
 * Raises every CocoaPods target's iOS deployment target to at least MIN.
 *
 * Xcode 27 refuses deployment targets below 15.0, and some pods (the
 * AsyncStorage resource bundle) still declare 13.4, which fails the build.
 * This edits the generated ios/Podfile's post_install hook at prebuild time.
 */
const { withDangerousMod } = require("expo/config-plugins");
const fs = require("fs");
const path = require("path");

const MIN = "15.1";
const MARK = "# cobra-bridge: min pod deployment target";

const SNIPPET = `
    ${MARK}
    ([installer.pods_project] + installer.pods_project.targets).each do |t|
      t.build_configurations.each do |c|
        cur = c.build_settings['IPHONEOS_DEPLOYMENT_TARGET']
        c.build_settings['IPHONEOS_DEPLOYMENT_TARGET'] = '${MIN}' if cur.nil? || cur.to_f < ${MIN}
      end
    end
`;

module.exports = function withMinPodDeploymentTarget(config) {
  return withDangerousMod(config, [
    "ios",
    async (cfg) => {
      const podfile = path.join(cfg.modRequest.platformProjectRoot, "Podfile");
      let text = fs.readFileSync(podfile, "utf8");
      if (!text.includes(MARK)) {
        // After react_native_post_install(...), so nothing resets it afterwards.
        const after = /(post_install do \|installer\|[\s\S]*?react_native_post_install\([\s\S]*?\n {4}\)\n)/;
        text = after.test(text)
          ? text.replace(after, (m) => m + SNIPPET)
          : text.replace(/post_install do \|installer\|\n/, (m) => m + SNIPPET);
        fs.writeFileSync(podfile, text);
      }
      return cfg;
    },
  ]);
};
