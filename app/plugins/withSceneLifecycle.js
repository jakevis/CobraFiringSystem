/**
 * Adopts the UIScene lifecycle.
 *
 * An app linked against the iOS 27 SDK that still drives its UI from
 * UIApplicationDelegate is killed at launch on iOS 27 (SIGTRAP in
 * _UIApplicationEvaluateRuntimeIssueForNoSceneLifecycleAdoption, "UIScene
 * life cycle is required for apps built with this SDK"). Expo adds its own
 * scene delegate from SDK 57; this app is on SDK 56, so the plugin supplies
 * the three pieces itself:
 *
 *   1. a UIApplicationSceneManifest in Info.plist pointing at SceneDelegate,
 *   2. ios/CobraBridge/SceneDelegate.swift, which creates the window from the
 *      connecting scene and starts React Native in it (AppDelegate still
 *      builds the factory, so every Expo app-delegate subscriber still runs),
 *      and forwards scene-delivered deep links to RCTLinkingManager,
 *   3. a patch to the generated AppDelegate.swift so it no longer creates the
 *      window itself and keeps launchOptions for the scene to use.
 *
 * Every edit is guarded: if the Expo template changes, prebuild fails loudly
 * instead of shipping a launch crash. Ported from the WoofTracks app.
 */
const fs = require("fs");
const path = require("path");
const { withInfoPlist, withDangerousMod, withXcodeProject, IOSConfig } = require("expo/config-plugins");

const SCENE_DELEGATE = `import UIKit
import React

/// Window + React Native start live here under the UIScene lifecycle; see
/// app/plugins/withSceneLifecycle.js for why. AppDelegate still owns the
/// ExpoReactNativeFactory so Expo's app-delegate subscribers keep working.
class SceneDelegate: UIResponder, UIWindowSceneDelegate {
  var window: UIWindow?

  func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
    guard let windowScene = scene as? UIWindowScene else { return }
    guard let appDelegate = UIApplication.shared.delegate as? AppDelegate,
          let factory = appDelegate.reactNativeFactory else {
      fatalError("SceneDelegate connected before AppDelegate built the React Native factory")
    }
    let window = UIWindow(windowScene: windowScene)
    self.window = window
    // Libraries that read UIApplication.shared.delegate.window expect it set.
    appDelegate.window = window
    factory.startReactNative(withModuleName: "main", in: window, launchOptions: appDelegate.launchOptions)

    // Cold-start deep links and universal links arrive on the scene, not on
    // application(_:open:options:).
    for context in connectionOptions.urlContexts {
      _ = RCTLinkingManager.application(UIApplication.shared, open: context.url, options: [:])
    }
    for activity in connectionOptions.userActivities {
      _ = RCTLinkingManager.application(UIApplication.shared, continue: activity, restorationHandler: { _ in })
    }
  }

  func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
    for context in URLContexts {
      _ = RCTLinkingManager.application(UIApplication.shared, open: context.url, options: [:])
    }
  }

  func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
    _ = RCTLinkingManager.application(UIApplication.shared, continue: userActivity, restorationHandler: { _ in })
  }
}
`;

const WINDOW_BLOCK = `#if os(iOS) || os(tvOS)
    window = UIWindow(frame: UIScreen.main.bounds)
    factory.startReactNative(
      withModuleName: "main",
      in: window,
      launchOptions: launchOptions)
#endif
`;

const SCENE_MARKER = "// [withSceneLifecycle]";

function replaceOnce(source, from, to, what) {
  const first = source.indexOf(from);
  if (first < 0 || source.indexOf(from, first + 1) >= 0) {
    throw new Error(`withSceneLifecycle: expected exactly one occurrence of ${what} in AppDelegate.swift — the Expo template changed; update the plugin`);
  }
  return source.slice(0, first) + to + source.slice(first + from.length);
}

function patchAppDelegate(source) {
  if (source.includes(SCENE_MARKER)) return source;
  let out = replaceOnce(
    source,
    "  var window: UIWindow?\n",
    `  var window: UIWindow?\n  ${SCENE_MARKER} kept for SceneDelegate, which starts React Native once the scene connects.\n  var launchOptions: [UIApplication.LaunchOptionsKey: Any]?\n`,
    "the window property",
  );
  out = replaceOnce(
    out,
    WINDOW_BLOCK,
    `    // UIScene lifecycle (required by the iOS 27 SDK): SceneDelegate creates\n    // the window and starts React Native when the scene connects.\n    self.launchOptions = launchOptions\n`,
    "the window/startReactNative block",
  );
  return out;
}

function withSceneManifest(config) {
  return withInfoPlist(config, (cfg) => {
    cfg.modResults.UIApplicationSceneManifest = {
      UIApplicationSupportsMultipleScenes: false,
      UISceneConfigurations: {
        UIWindowSceneSessionRoleApplication: [
          {
            UISceneConfigurationName: "Default Configuration",
            UISceneDelegateClassName: "$(PRODUCT_MODULE_NAME).SceneDelegate",
          },
        ],
      },
    };
    return cfg;
  });
}

function withSceneSources(config) {
  return withDangerousMod(config, [
    "ios",
    (cfg) => {
      const projectName = IOSConfig.XcodeUtils.getProjectName(cfg.modRequest.projectRoot);
      const dir = path.join(cfg.modRequest.platformProjectRoot, projectName);
      fs.writeFileSync(path.join(dir, "SceneDelegate.swift"), SCENE_DELEGATE);
      const appDelegatePath = path.join(dir, "AppDelegate.swift");
      fs.writeFileSync(appDelegatePath, patchAppDelegate(fs.readFileSync(appDelegatePath, "utf8")));
      return cfg;
    },
  ]);
}

function withSceneDelegateInProject(config) {
  return withXcodeProject(config, (cfg) => {
    const projectName = IOSConfig.XcodeUtils.getProjectName(cfg.modRequest.projectRoot);
    const filepath = `${projectName}/SceneDelegate.swift`;
    if (!cfg.modResults.hasFile(filepath)) {
      IOSConfig.XcodeUtils.addBuildSourceFileToGroup({ filepath, groupName: projectName, project: cfg.modResults });
    }
    return cfg;
  });
}

module.exports = function withSceneLifecycle(config) {
  return withSceneDelegateInProject(withSceneSources(withSceneManifest(config)));
};

module.exports.patchAppDelegate = patchAppDelegate;
