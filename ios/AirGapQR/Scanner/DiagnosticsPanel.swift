import AGQRKit
import SwiftUI

/// The diagnostics read-out as text: what the camera settled on, what the frame scanner counted and
/// what the receiver made of it.
enum DiagnosticsReport {
    static func text(capture: CaptureInfo, scan: ScanStatistics, snapshot: Receiver.Snapshot) -> String {
        let counts = snapshot.statistics
        var lines: [String] = []
        lines.append("camera    \(capture.width) x \(capture.height), \(number(capture.fps)) fps")
        lines.append("lens      \(capture.lens.isEmpty ? "unknown" : capture.lens)")
        lines.append("zoom      \(number(capture.zoom, places: 2)), range \(number(capture.minZoom, places: 2)) to \(number(capture.maxUsefulZoom, places: 2))")
        if capture.minimumFocusDistanceMM >= 0 {
            lines.append("focus     from \(capture.minimumFocusDistanceMM) mm")
        } else {
            lines.append("focus     nearest distance unknown")
        }
        lines.append("view      \(number(capture.horizontalFOVDegrees)) degrees wide")
        lines.append("frames    \(scan.delivered) delivered, \(scan.analysed) analysed")
        lines.append("skipped   \(scan.skippedBusy) busy, \(scan.droppedByCapture) dropped by the camera")
        lines.append("vision    \(number(scan.lastVisionMS)) ms, \(scan.visionFailures) failures")
        lines.append("detector  \(scan.detector.isEmpty ? "none yet" : scan.detector)")
        lines.append("codes     \(scan.symbols) read")
        lines.append("pieces    \(counts.accepted) new, \(counts.redundant) redundant, \(counts.duplicate) repeated")
        lines.append("others    \(counts.foreign) other transfer, \(counts.unsupported) newer version, \(counts.ignored) not a transfer code")
        lines.append("rate      \(number(snapshot.readsPerSecond)) read, \(number(snapshot.newPerSecond)) new per second")
        if let progress = snapshot.progress {
            lines.append("transfer  \(progress.rank) of \(progress.blockCount), \(progress.blockSize) B each, \(progress.blobLength) B in all")
        } else {
            lines.append("transfer  none yet")
        }
        return lines.joined(separator: "\n")
    }

    private static func number(_ value: Double, places: Int = 1) -> String {
        DisplayFormat.decimal(value, places: places, trimmed: false)
    }
}

/// A plain monospaced read-out, for looking into a transfer that will not start or runs slowly.
@MainActor
struct DiagnosticsPanel: View {
    let text: String

    var body: some View {
        Text(verbatim: text)
            .font(.caption2.monospaced())
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(12)
            .foregroundStyle(Color.white)
            .background(
                OverlayStyle.background,
                in: RoundedRectangle(cornerRadius: OverlayStyle.cornerRadius, style: .continuous)
            )
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("Diagnostics")
            .accessibilityValue(text)
    }
}
