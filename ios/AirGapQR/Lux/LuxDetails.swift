import Foundation
import Lux

/// Everything that is known about a scan in numbers: as text for the read-out, and as JSON for the test pictures.
struct LuxDetails {
    var capture: CaptureInfo
    var counters: LuxScanner.Counters
    var report: ScanReport
    var settings: TestPictures.Settings

    /// One line for each subject, short enough for the screen of an iPhone. For people who know what the numbers mean.
    var text: String {
        let info = report.info
        let figures = report.figures
        var lines: [String] = []
        lines.append("camera  \(capture.width) x \(capture.height), \(number(capture.fps, 0)) frames a second")
        lines.append("format  \(capture.tuning)")
        lines.append("lens    \(capture.lens.isEmpty ? "unknown" : capture.lens), \(focusLimit)")
        lines.append("zoom    \(number(capture.zoom, 2)), real pixels at \(capture.nativeZooms.map { number($0, 0) }.joined(separator: " and "))")
        lines.append("set to  \(setting("iso", 0)) ISO, \(setting("exposureMS", 1)) ms, lens \(setting("lensPosition", 2))\(settings["focusHeld"] == 1 ? ", held" : "")")
        let unreadable = counters.unreadable == 0 ? "" : ", \(counters.unreadable) unreadable"
        lines.append("frames  \(counters.delivered) in, \(counters.skipped) skipped, \(counters.droppedByCapture) dropped\(unreadable)")
        lines.append("photos  \(figures.added) added, \(figures.poor) odd, \(figures.seen) unclear, \(figures.nothing) empty")
        if info.outcome == .nothing {
            lines.append("picture not in view")
        } else {
            lines.append("picture \(number(info.scale, 2)) px per module, \(number(report.detail, 2)) of them real")
        }
        lines.append("sharp   \(three(info.sharpness.map { [$0.red, $0.green, $0.blue] }, 2))")
        lines.append("light   \(three(report.look.map { [$0.brightness, $0.cb, $0.cr] }, 0)), \(number((report.look?.burnt ?? 0) * 100, 1))% burnt")
        lines.append("match   \(number(info.match, 2)), class \(info.classIndex), turn \(info.turn), \(info.marks) marks")
        lines.append("shape   bend \(number(info.drift, 2)), scatter \(number(info.scatter, 3))")
        lines.append("signal  \(number(info.bits, 2)) of \(number(info.need, 2)) bits, \(figures.solves) tries, \(info.rounds) rounds")
        lines.append("times   \(number(figures.adding.value, 0)) ms to add, \(number(figures.solving.value, 0)) ms to solve")
        lines.append("app     \(LuxDetails.version)")
        return lines.joined(separator: "\n")
    }

    /// "0.91 / 0.88 / 0.86": red, green and blue, or brightness, Cb and Cr.
    private func three(_ values: [Double]?, _ places: Int) -> String {
        values.map { $0.map { number($0, places) }.joined(separator: " / ") } ?? "?"
    }

    private var focusLimit: String {
        capture.minimumFocusDistanceMM > 0 ? "from \(capture.minimumFocusDistanceMM) mm" : "limit unknown"
    }

    private func setting(_ name: String, _ places: Int) -> String {
        settings[name].map { number($0, places) } ?? "?"
    }

    private func number(_ value: Double, _ places: Int = 1) -> String {
        DisplayFormat.decimal(value, places: places, trimmed: false)
    }

    /// "1.0 (12)".
    static var version: String {
        let info = Bundle.main.infoDictionary ?? [:]
        let version = info["CFBundleShortVersionString"] as? String ?? "?"
        let build = info["CFBundleVersion"] as? String ?? "?"
        return "\(version) (\(build))"
    }

    // MARK: JSON

    private struct Report: Encodable {
        struct Camera: Encodable {
            var width: Int, height: Int
            var fps: Double, zoom: Double, nativeZooms: [Double], maxZoom: Double
            var minimumFocusDistanceMM: Int
            var horizontalFOVDegrees: Double
            var lens: String, tuning: String
        }

        struct Photos: Encodable {
            var delivered: Int, skipped: Int, dropped: Int, unreadable: Int
            var added: Int, poor: Int, seen: Int, nothing: Int
            var solves: Int
            var addMS: Double, solveMS: Double
        }

        struct Picture: Encodable {
            var count: Int, classIndex: Int, turn: Int
            var scale: Double, detail: Double, match: Double
            var bits: Double, need: Double, signal: Double
            var sharpness: [Double]?
        }

        var app: String
        var device: String
        var system: String
        var camera: Camera
        var photos: Photos
        var picture: Picture
        var details: [String]
    }

    /// - Parameters:
    ///   - device: the model, such as "iPhone16,1".
    ///   - system: such as "iOS 18.2".
    func json(device: String, system: String) throws -> Data {
        let info = report.info, figures = report.figures
        func finite(_ value: Double) -> Double { value.isFinite ? value : 0 }
        let report = Report(
            app: LuxDetails.version, device: device, system: system,
            camera: .init(
                width: capture.width, height: capture.height, fps: finite(capture.fps), zoom: finite(capture.zoom),
                nativeZooms: capture.nativeZooms.filter(\.isFinite), maxZoom: finite(capture.maxZoom),
                minimumFocusDistanceMM: capture.minimumFocusDistanceMM, horizontalFOVDegrees: finite(capture.horizontalFOVDegrees),
                lens: capture.lens, tuning: capture.tuning
            ),
            photos: .init(
                delivered: counters.delivered, skipped: counters.skipped, dropped: counters.droppedByCapture, unreadable: counters.unreadable,
                added: figures.added, poor: figures.poor, seen: figures.seen, nothing: figures.nothing, solves: figures.solves,
                addMS: finite(figures.adding.value), solveMS: finite(figures.solving.value)
            ),
            picture: .init(
                count: info.count, classIndex: info.classIndex, turn: info.turn, scale: finite(info.scale), detail: finite(self.report.detail),
                match: finite(info.match), bits: finite(info.bits), need: finite(info.need), signal: finite(self.report.signal),
                sharpness: info.sharpness.map { [$0.red, $0.green, $0.blue] }
            ),
            details: text.components(separatedBy: "\n")
        )
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        return try encoder.encode(report)
    }
}
