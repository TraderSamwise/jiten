import Foundation
import MetricKit

/// Keeps what iOS tells of this app's own crashes until JavaScript has sent it. iOS tells it at a
/// later start, and a crash can come before JavaScript runs. Nothing here may throw: a start must
/// not fail over the report of another one. And as no update can mend this, it reads little.
final class CrashKeeper: NSObject, MXMetricManagerSubscriber {
  static let shared = CrashKeeper()

  /// Of a crash at every start the last ones say enough.
  private static let mostKept = 5
  private static let numberOfReason = try? NSRegularExpression(
    pattern: "code:? ?(0x[0-9a-f]{1,16}|[0-9]{1,10})\\b", options: .caseInsensitive)

  private struct State: Codable {
    /// The build and update that JavaScript last ran with.
    var running: String?
    var isOff: Bool?
  }

  private let queue = DispatchQueue(label: "tokyo.jiten.crash-reports")
  /// As it was before this start. A crash was in that one, or before any JavaScript.
  private var ranBefore: String?

  private let folder = FileManager.default
    .urls(for: .applicationSupportDirectory, in: .userDomainMask).first?
    .appendingPathComponent("crash-reports", isDirectory: true)
  private var stateFile: URL? { folder?.appendingPathComponent("state.json") }

  func listen() {
    let state = queue.sync { readState() }
    ranBefore = state.running
    // The older of Apple's two interfaces: the one that came with iOS 27 crashed by itself.
    if state.isOff != true { MXMetricManager.shared.add(self) }
  }

  func didReceive(_ payloads: [MXDiagnosticPayload]) {
    let reports = payloads.flatMap { $0.crashDiagnostics ?? [] }.compactMap(describe)
    queue.async { reports.forEach(self.keep) }
  }

  func noteStart(running: String, isWanted: Bool) {
    queue.async { self.write(State(running: running, isOff: !isWanted), to: self.stateFile) }
  }

  /// Each as JSON, by the name of its file.
  func read() -> [String: String] {
    queue.sync {
      kept().reduce(into: [:]) { reports, file in
        reports[file.lastPathComponent] = (try? String(contentsOf: file, encoding: .utf8)) ?? ""
      }
    }
  }

  func forget(_ name: String) {
    queue.async {
      self.kept().filter { $0.lastPathComponent == name }
        .forEach { try? FileManager.default.removeItem(at: $0) }
    }
  }

  /// Numbers, versions and the stack. The text of an exception and of the reason is never read on:
  /// it can hold what somebody wrote.
  private func describe(_ crash: MXCrashDiagnostic) -> Data? {
    var report: [String: Any] = [
      "app": crash.applicationVersion,
      "build": crash.metaData.applicationBuildVersion,
      "system": crash.metaData.osVersion,
    ]
    report["exception"] = crash.exceptionType
    // As text, since some fill 64 bits, which JavaScript has no number for.
    report["code"] = crash.exceptionCode?.stringValue
    report["signal"] = crash.signal
    report["reason"] = crash.terminationReason.flatMap(numberIn)
    report["ranBefore"] = ranBefore
    // Not parsed here: each call lies within the one before, and a recursion is too deep for that.
    report["stacks"] = String(data: crash.callStackTree.jsonRepresentation(), encoding: .utf8)
    guard JSONSerialization.isValidJSONObject(report) else { return nil }
    return try? JSONSerialization.data(withJSONObject: report)
  }

  /// Such as 0x8badf00d, for an app that iOS ended because it did not answer.
  private func numberIn(_ reason: String) -> String? {
    let all = NSRange(reason.startIndex..., in: reason)
    guard let match = Self.numberOfReason?.firstMatch(in: reason, range: all),
      let number = Range(match.range(at: 1), in: reason)
    else { return nil }
    return String(reason[number])
  }

  private func keep(_ report: Data) {
    guard let folder else { return }
    let files = FileManager.default
    try? files.createDirectory(at: folder, withIntermediateDirectories: true)
    let name = "crash-\(Int(Date().timeIntervalSince1970 * 1000))-\(UUID().uuidString).json"
    try? report.write(to: folder.appendingPathComponent(name), options: .atomic)
    kept().dropLast(Self.mostKept).forEach { try? files.removeItem(at: $0) }
  }

  /// The oldest first.
  private func kept() -> [URL] {
    guard let folder else { return [] }
    let files = try? FileManager.default.contentsOfDirectory(
      at: folder, includingPropertiesForKeys: nil)
    return (files ?? [])
      .filter { $0.lastPathComponent.hasPrefix("crash-") }
      .sorted { $0.lastPathComponent < $1.lastPathComponent }
  }

  private func readState() -> State {
    guard let stateFile, let data = try? Data(contentsOf: stateFile) else { return State() }
    return (try? JSONDecoder().decode(State.self, from: data)) ?? State()
  }

  private func write(_ state: State, to file: URL?) {
    guard let folder, let file, let data = try? JSONEncoder().encode(state) else { return }
    try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    try? data.write(to: file, options: .atomic)
  }
}
