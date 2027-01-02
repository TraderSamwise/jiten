import ExpoModulesCore
import UIKit

public final class CrashReportsSubscriber: ExpoAppDelegateSubscriber {
  /// Not `didFinish`, which Expo passes on only once it has started React Native.
  public func application(
    _ application: UIApplication,
    willFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    CrashKeeper.shared.listen()
    // As without this. With `false`, iOS would not open the address that the app was started for.
    return true
  }
}
