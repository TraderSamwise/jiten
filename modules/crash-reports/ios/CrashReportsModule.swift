import ExpoModulesCore

/// See `lib/native-crashes.ts`.
public final class CrashReportsModule: Module {
  public func definition() -> ModuleDefinition {
    Name("CrashReports")

    Function("noteStart") { (running: String, isWanted: Bool) in
      CrashKeeper.shared.noteStart(running: running, isWanted: isWanted)
    }

    AsyncFunction("readAsync") { () -> [String: String] in
      CrashKeeper.shared.read()
    }

    Function("forget") { (name: String) in
      CrashKeeper.shared.forget(name)
    }
  }
}
