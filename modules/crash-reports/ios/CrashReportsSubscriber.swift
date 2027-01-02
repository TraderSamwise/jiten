import ExpoModulesCore
import UIKit

public final class CrashReportsSubscriber: ExpoAppDelegateSubscriber {
  /// Before React Native, so that a crash while that starts is heard of as well.
  public func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    CrashKeeper.shared.listen()
    return false
  }
}
