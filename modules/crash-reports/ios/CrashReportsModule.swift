import ExpoModulesCore

/// See `lib/native-crashes.ts`.
public final class CrashReportsModule: Module {
  public func definition() -> ModuleDefinition {
    Name("CrashReports")

    Function("noteStart") { (running: String, isWanted: Bool) in
      CrashKeeper.shared.noteStart(running: running, isWanted: isWanted)
    }

    AsyncFunction("takeAsync") { () -> [String] in
      CrashKeeper.shared.take()
    }
  }
}
