const fs = require("fs");
const path = require("path");
const { IOSConfig, withAppDelegate, withInfoPlist } = require("expo/config-plugins");

// An app built with the iOS 27 SDK (Xcode 27) stops at launch unless a scene owns its window.
// Expo does that itself from SDK 58, and from 57.0.23 with `ios.enableSceneSupport`. Remove this
// plugin with that upgrade, but only to a version in which expo/expo#55145 is fixed.
const SCENE_DELEGATE = "SceneDelegate.swift";

const WINDOW_OF_THE_APP = `#if os(iOS) || os(tvOS)
    window = UIWindow(frame: UIScreen.main.bounds)
    factory.startReactNative(
      withModuleName: "main",
      in: window,
      launchOptions: launchOptions)
#endif
`;
const WINDOW_OF_THE_SCENE = `    // ${SCENE_DELEGATE} makes the window and starts React Native in it.
`;

const withSceneManifest = (config) =>
  withInfoPlist(config, (plist) => {
    plist.modResults.UIApplicationSceneManifest = {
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
    return plist;
  });

const withoutWindowInAppDelegate = (config) =>
  withAppDelegate(config, (appDelegate) => {
    const { contents } = appDelegate.modResults;
    if (contents.includes(WINDOW_OF_THE_SCENE)) return appDelegate;
    if (!contents.includes(WINDOW_OF_THE_APP)) {
      throw new Error(
        "with-ios-scene-life-cycle: AppDelegate.swift does not start React Native as in Expo SDK 54",
      );
    }
    appDelegate.modResults.contents = contents.replace(WINDOW_OF_THE_APP, WINDOW_OF_THE_SCENE);
    return appDelegate;
  });

const withSceneDelegate = (config) =>
  IOSConfig.XcodeProjectFile.withBuildSourceFile(config, {
    filePath: SCENE_DELEGATE,
    contents: fs.readFileSync(path.join(__dirname, SCENE_DELEGATE), "utf8"),
    overwrite: true,
  });

module.exports = function withIosSceneLifeCycle(config) {
  return withSceneDelegate(withoutWindowInAppDelegate(withSceneManifest(config)));
};
