import Capacitor
import Foundation
import MetricKit

/// Hands the web app what ended an earlier run, as `crash` events it reports
/// with its own telemetry (src/lib/native.ts).
///
/// iOS keeps the crash itself, of Swift, Objective-C and the libraries alike,
/// and hands it over after the next start (iOS 14: within a day). Never in the
/// simulator; there, Xcode has Debug > Simulate MetricKit Payloads.
@objc(CrashReportsPlugin)
class CrashReportsPlugin: CAPPlugin, CAPBridgedPlugin, MXMetricManagerSubscriber {
    let identifier = "CrashReportsPlugin"
    let jsName = "CrashReports"
    let pluginMethods: [CAPPluginMethod] = []

    /// More say nothing about where it happened.
    private static let maxFrames = 100

    override func load() {
        MXMetricManager.shared.add(self)
    }

    func didReceive(_ payloads: [MXDiagnosticPayload]) {
        let crashes = payloads.flatMap { payload in
            (payload.crashDiagnostics ?? []).map { crash -> [String: Any] in
                [
                    "type": "signal \(crash.signal?.stringValue ?? "unknown")",
                    "stack": Self.stack(of: crash.callStackTree.jsonRepresentation()),
                    "at": Int(payload.timeStampEnd.timeIntervalSince1970 * 1000)
                ]
            }
        }
        // MetricKit calls on a queue of its own.
        DispatchQueue.main.async {
            for crash in crashes {
                // Kept until the web app has loaded and listens.
                self.notifyListeners("crash", data: crash, retainUntilConsumed: true)
            }
        }
    }

    /// The thread that crashed, as `binary uuid +offset` lines in the order iOS
    /// gives them. `atos -offset` turns them into names with that build's dSYM.
    static func stack(of json: Data) -> String {
        guard let tree = try? JSONDecoder().decode(CallStackTree.self, from: json) else { return "" }
        let crashed = tree.callStacks.first { $0.threadAttributed == true } ?? tree.callStacks.first
        var lines: [String] = []
        var frame = crashed?.callStackRootFrames.first
        while let current = frame, lines.count < maxFrames {
            let offset = String(current.offsetIntoBinaryTextSegment ?? 0, radix: 16)
            lines.append("\(current.binaryName ?? "?") \(current.binaryUUID ?? "?") +0x\(offset)")
            frame = current.subFrames?.first
        }
        return lines.joined(separator: "\n")
    }
}

/// What is read of `MXCallStackTree.jsonRepresentation()`.
private struct CallStackTree: Decodable {
    struct CallStack: Decodable {
        let threadAttributed: Bool?
        let callStackRootFrames: [Frame]
    }
    struct Frame: Decodable {
        let binaryName: String?
        let binaryUUID: String?
        let offsetIntoBinaryTextSegment: UInt64?
        let subFrames: [Frame]?
    }
    let callStacks: [CallStack]
}
