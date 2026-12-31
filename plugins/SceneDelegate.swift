import Expo
import React

/// After `ExpoAppSceneDelegate` of Expo SDK 58 (MIT, 650 Industries), for an SDK without it.
/// UIKit tells the scene what it told the app delegate before, so that is passed on.
@objc(SceneDelegate)
class SceneDelegate: UIResponder, UIWindowSceneDelegate {
  var window: UIWindow?

  private let application = UIApplication.shared
  private var appDelegate: AppDelegate? { application.delegate as? AppDelegate }

  func scene(
    _ scene: UIScene,
    willConnectTo session: UISceneSession,
    options connectionOptions: UIScene.ConnectionOptions
  ) {
    guard let windowScene = scene as? UIWindowScene else { return }
    guard let appDelegate, let factory = appDelegate.reactNativeFactory else {
      fatalError("SceneDelegate: the app delegate has no React Native factory")
    }

    if let running = appDelegate.window {
      // iOS had taken the scene from the app in the background. Starting React Native again
      // would put a second app into the same process (expo/expo#55145).
      running.windowScene = windowScene
      window = running
      running.makeKeyAndVisible()
    } else {
      let started = UIWindow(windowScene: windowScene)
      window = started
      appDelegate.window = started
      factory.startReactNative(
        withModuleName: "main",
        in: started,
        launchOptions: launchOptions(from: connectionOptions))
    }

    self.scene(scene, openURLContexts: connectionOptions.urlContexts)
    connectionOptions.userActivities.forEach { self.scene(scene, continue: $0) }
  }

  func sceneDidDisconnect(_ scene: UIScene) {
    // The app delegate keeps the window, and React Native in it, for the next scene. That one
    // may have taken it already.
    if window?.windowScene === scene { window?.windowScene = nil }
    window = nil
  }

  func scene(_ scene: UIScene, openURLContexts contexts: Set<UIOpenURLContext>) {
    for context in contexts {
      var options: [UIApplication.OpenURLOptionsKey: Any] = [
        .openInPlace: context.options.openInPlace
      ]
      options[.sourceApplication] = context.options.sourceApplication
      options[.annotation] = context.options.annotation
      _ = appDelegate?.application(application, open: context.url, options: options)
    }
  }

  func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
    _ = appDelegate?.application(
      application, continue: userActivity, restorationHandler: { _ in })
  }

  func sceneDidBecomeActive(_ scene: UIScene) {
    appDelegate?.applicationDidBecomeActive(application)
  }

  func sceneWillResignActive(_ scene: UIScene) {
    appDelegate?.applicationWillResignActive(application)
  }

  func sceneWillEnterForeground(_ scene: UIScene) {
    appDelegate?.applicationWillEnterForeground(application)
  }

  func sceneDidEnterBackground(_ scene: UIScene) {
    appDelegate?.applicationDidEnterBackground(application)
  }

  /// `Linking.getInitialURL()` reads the link that opened the app from the launch options, where
  /// UIKit no longer puts it. The keys are spelled out as iOS 26 deprecates their constants.
  private func launchOptions(
    from connectionOptions: UIScene.ConnectionOptions
  ) -> [UIApplication.LaunchOptionsKey: Any]? {
    if let url = connectionOptions.urlContexts.first?.url {
      return [UIApplication.LaunchOptionsKey(rawValue: "UIApplicationLaunchOptionsURLKey"): url]
    }
    let browsing = connectionOptions.userActivities.first {
      $0.activityType == NSUserActivityTypeBrowsingWeb
    }
    guard let browsing else { return nil }
    let key = "UIApplicationLaunchOptionsUserActivityDictionaryKey"
    return [
      UIApplication.LaunchOptionsKey(rawValue: key): [
        "UIApplicationLaunchOptionsUserActivityTypeKey": browsing.activityType,
        "UIApplicationLaunchOptionsUserActivityKey": browsing,
      ]
    ]
  }
}
