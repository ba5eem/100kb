// Apple's own QR reader (Vision, through QRFrameReader: the reader the iPhone app scans with) on AGQR codes.
//
// Runs on macOS only; on Linux this file compiles to nothing. It needs pictures that are too big to commit:
//
//     node tools/sim/vision-fixtures.mjs --out DIR
//     AGQR_VISION_FIXTURES=DIR swift test --package-path ios/AGQRKit --filter VisionReaderTests
//
// Without AGQR_VISION_FIXTURES the tests are skipped. Every picture reaches Vision the way a camera frame
// does in the app: as a 1920 x 1080 bi-planar 4:2:0 pixel buffer.

#if canImport(Vision)
import CoreVideo
import Foundation
import ImageIO
import XCTest

@testable import AGQRKit

final class VisionReaderTests: XCTestCase {
    // MARK: the plan written by tools/sim/vision-fixtures.mjs

    struct Plan: Decodable {
        struct Code: Decodable {
            let file: String
            let digits: String
        }

        struct ScreenSet: Decodable {
            let name: String
            let version: Int
            let modules: Int
            let pxPerModule: Int
            let scales: [Int]
            let required: [Int]
            let codes: [Code]
        }

        struct Frame: Decodable {
            let file: String
            let kind: String
            let time: Double
            let codes: [Int]
            let zxing: Int?
        }

        struct Filmed: Decodable {
            let name: String
            let preset: String
            let required: Bool?
            let directory: String
            let contentSha256: String
            let contentLength: Int
            let blockCount: Int
            let version: Int
            let cameraFps: Double
            let codesPerSecond: Double
            let pxPerModule: Double
            let blur: Double
            let readByZxing: Bool
            let frames: [Frame]
            let digits: [String: String]
        }

        let sensor: [Int]
        let screens: [ScreenSet]
        let transfers: [Filmed]
        let sweep: [Filmed]
    }

    struct FixtureError: Error, CustomStringConvertible {
        let description: String
    }

    struct Gray {
        let width: Int
        let height: Int
        var pixels: [UInt8]
    }

    static let fixtures: URL? = ProcessInfo.processInfo.environment["AGQR_VISION_FIXTURES"]
        .flatMap { $0.isEmpty ? nil : URL(fileURLWithPath: $0, isDirectory: true) }

    func loadPlan() throws -> (directory: URL, plan: Plan) {
        guard let directory = VisionReaderTests.fixtures else {
            throw XCTSkip("AGQR_VISION_FIXTURES is not set; see the top of this file")
        }
        let data = try Data(contentsOf: directory.appendingPathComponent("plan.json"))
        return (directory, try JSONDecoder().decode(Plan.self, from: data))
    }

    // MARK: pictures

    /// Binary PGM: "P5", width, height and "255" separated by white space, one white-space byte, then the pixels.
    static func loadPGM(_ url: URL) throws -> Gray {
        let bytes = [UInt8](try Data(contentsOf: url))
        var index = 0
        func token() -> String {
            while index < bytes.count, bytes[index] == 0x20 || bytes[index] == 0x0A || bytes[index] == 0x0D || bytes[index] == 0x09 {
                index += 1
            }
            let start = index
            while index < bytes.count, bytes[index] > 0x20 {
                index += 1
            }
            return String(decoding: bytes[start..<index], as: UTF8.self)
        }
        guard token() == "P5", let width = Int(token()), let height = Int(token()), token() == "255" else {
            throw FixtureError(description: "\(url.lastPathComponent) is not an 8-bit binary PGM")
        }
        index += 1
        guard width > 0, height > 0, bytes.count - index == width * height else {
            throw FixtureError(description: "\(url.lastPathComponent): \(bytes.count - index) pixel bytes for \(width) x \(height)")
        }
        return Gray(width: width, height: height, pixels: Array(bytes[index...]))
    }

    /// The picture enlarged `scale` times without smoothing, centred on a white camera frame; nil when it does not fit.
    static func placed(_ picture: Gray, scale: Int, sensor: [Int]) -> Gray? {
        let width = sensor[0]
        let height = sensor[1]
        guard picture.width * scale <= width, picture.height * scale <= height else { return nil }
        var frame = Gray(width: width, height: height, pixels: [UInt8](repeating: 255, count: width * height))
        let left = (width - picture.width * scale) / 2
        let top = (height - picture.height * scale) / 2
        for y in 0..<(picture.height * scale) {
            let sourceRow = (y / scale) * picture.width
            let targetRow = (top + y) * width + left
            for x in 0..<(picture.width * scale) {
                frame.pixels[targetRow + x] = picture.pixels[sourceRow + x / scale]
            }
        }
        return frame
    }

    /// What the camera delivers: full-range luma in the first plane, flat chroma in the second.
    static func pixelBuffer(_ picture: Gray) throws -> CVPixelBuffer {
        guard picture.width % 2 == 0, picture.height % 2 == 0 else {
            throw FixtureError(description: "a 4:2:0 buffer needs even dimensions, got \(picture.width) x \(picture.height)")
        }
        var created: CVPixelBuffer?
        let attributes = [kCVPixelBufferIOSurfacePropertiesKey as String: [String: Any]()] as CFDictionary
        let status = CVPixelBufferCreate(
            kCFAllocatorDefault, picture.width, picture.height, kCVPixelFormatType_420YpCbCr8BiPlanarFullRange, attributes, &created)
        guard status == kCVReturnSuccess, let buffer = created else {
            throw FixtureError(description: "CVPixelBufferCreate failed with \(status)")
        }
        CVPixelBufferLockBaseAddress(buffer, [])
        defer { CVPixelBufferUnlockBaseAddress(buffer, []) }
        guard let luma = CVPixelBufferGetBaseAddressOfPlane(buffer, 0), let chroma = CVPixelBufferGetBaseAddressOfPlane(buffer, 1) else {
            throw FixtureError(description: "the pixel buffer has no planes")
        }
        let lumaStride = CVPixelBufferGetBytesPerRowOfPlane(buffer, 0)
        picture.pixels.withUnsafeBytes { source in
            guard let base = source.baseAddress else { return }
            for row in 0..<picture.height {
                memcpy(luma + row * lumaStride, base + row * picture.width, picture.width)
            }
        }
        memset(chroma, 128, CVPixelBufferGetBytesPerRowOfPlane(buffer, 1) * CVPixelBufferGetHeightOfPlane(buffer, 1))
        return buffer
    }

    // MARK: measuring

    static func seconds() -> Double {
        Double(DispatchTime.now().uptimeNanoseconds) / 1_000_000_000
    }

    static func median(_ values: [Double]) -> Double {
        guard !values.isEmpty else { return 0 }
        return values.sorted()[values.count / 2]
    }

    /// Where two digit strings part ways: enough to tell a truncated read from a reformatted one.
    static func difference(expected: String, got: String) -> String {
        let a = Array(expected.utf8)
        let b = Array(got.utf8)
        var same = 0
        while same < a.count, same < b.count, a[same] == b[same] {
            same += 1
        }
        let tail = String(decoding: b[same..<min(b.count, same + 24)], as: UTF8.self)
        return "expected \(a.count) characters, got \(b.count); the first \(same) agree, then got \"\(tail)\""
    }

    /// Prints the lines and, on GitHub Actions, attaches them to the run as one notice.
    func report(_ title: String, _ lines: [String]) {
        for line in lines {
            print("[vision] \(line)")
        }
        if ProcessInfo.processInfo.environment["GITHUB_ACTIONS"] == "true" {
            print("::notice title=\(title)::" + lines.joined(separator: "%0A"))
        }
        if let path = ProcessInfo.processInfo.environment["AGQR_VISION_REPORT"], !path.isEmpty {
            let text = (["## \(title)", ""] + lines.map { "- \($0)" } + [""]).joined(separator: "\n") + "\n"
            if let handle = FileHandle(forWritingAtPath: path) {
                handle.seekToEndOfFile()
                handle.write(Data(text.utf8))
                handle.closeFile()
            } else {
                _ = FileManager.default.createFile(atPath: path, contents: Data(text.utf8))
            }
        }
    }

    struct Reading {
        var symbols: [QRFrameReader.Symbol] = []
        var milliseconds = 0.0
        var error: String?
    }

    func read(_ picture: Gray, with reader: QRFrameReader, orientation: CGImagePropertyOrientation) throws -> Reading {
        let buffer = try VisionReaderTests.pixelBuffer(picture)
        var reading = Reading()
        let started = VisionReaderTests.seconds()
        do {
            reading.symbols = try reader.symbols(in: buffer, orientation: orientation)
        } catch {
            reading.error = "\(error)"
        }
        reading.milliseconds = (VisionReaderTests.seconds() - started) * 1000
        return reading
    }

    // MARK: tests (numbered: they run in this order)

    /// Sharp codes, exactly as the sender draws them, enlarged by whole factors.
    func test1VisionReadsTheCodesTheSenderDraws() throws {
        let (directory, plan) = try loadPlan()
        var lines = ["detectors offered here, best first: " + QRFrameReader.detectors.map(\.description).joined(separator: "; ")]
        for set in plan.screens {
            for scale in set.scales {
                let reader = QRFrameReader()
                var total = 0
                var read = 0
                var asText = 0
                var fromCodewords = 0
                var other = 0
                var disagreements = 0
                var failures = 0
                var times: [Double] = []
                var firstProblem: String?
                for code in set.codes {
                    let picture = try VisionReaderTests.loadPGM(directory.appendingPathComponent(code.file))
                    guard let frame = VisionReaderTests.placed(picture, scale: scale, sensor: plan.sensor) else { continue }
                    let reading = try autoreleasepool { try self.read(frame, with: reader, orientation: .up) }
                    total += 1
                    times.append(reading.milliseconds)
                    if let error = reading.error {
                        failures += 1
                        firstProblem = firstProblem ?? "Vision failed: \(error)"
                        continue
                    }
                    let texts = reading.symbols.compactMap(\.text)
                    let digits = reading.symbols.compactMap(\.digitsFromCodewords)
                    if texts.contains(code.digits) { asText += 1 }
                    if digits.contains(code.digits) { fromCodewords += 1 }
                    if texts.contains(code.digits) || digits.contains(code.digits) {
                        read += 1
                    } else if let got = texts.first ?? digits.first {
                        firstProblem = firstProblem ?? VisionReaderTests.difference(expected: code.digits, got: got)
                    } else {
                        firstProblem = firstProblem ?? "no code found in \(code.file)"
                    }
                    other += reading.symbols.filter { $0.payload != nil && $0.payload != code.digits }.count
                    disagreements += reading.symbols.filter { $0.text != nil && $0.digitsFromCodewords != nil && $0.text != $0.digitsFromCodewords }.count
                }
                guard total > 0 else {
                    lines.append("sharp \(set.name) (version \(set.version)) at \(set.pxPerModule * scale) px per module: does not fit a camera frame")
                    continue
                }
                var line = "sharp \(set.name) (version \(set.version), \(set.codes.first?.digits.count ?? 0) digits) at \(set.pxPerModule * scale) px per module: "
                    + "read \(read) of \(total) (as text \(asText), from codewords \(fromCodewords)), "
                    + "\(String(format: "%.0f", VisionReaderTests.median(times))) ms, \(reader.detector)"
                if other > 0 { line += ", \(other) other payloads" }
                if failures > 0 { line += ", \(failures) Vision failures" }
                if let firstProblem, read < total { line += " [first problem: \(firstProblem)]" }
                lines.append(line)
                XCTAssertEqual(disagreements, 0, "\(set.name) x\(scale): text and codewords of one symbol disagree")
                if set.required.contains(scale) {
                    XCTAssertEqual(read, total, "\(set.name) at \(set.pxPerModule * scale) px per module: \(firstProblem ?? "")")
                }
            }
        }
        report("Vision on sharp codes", lines)
    }

    /// What a phone camera films while the page plays: does the file come back, and from how many frames?
    func test2FilmedTransfersRebuildTheFile() throws {
        let (directory, plan) = try loadPlan()
        var lines: [String] = []
        for run in plan.transfers {
            let outcome = try film(run, in: directory)
            lines.append(outcome.line)
            if run.required == true {
                XCTAssertTrue(outcome.completed, "\(run.name): the transfer did not complete. \(outcome.line)")
            }
        }
        report("Vision on filmed transfers", lines)
    }

    /// Single camera frames at several sizes and amounts of blur: where does Vision stop reading?
    func test3ReadingLimits() throws {
        let (directory, plan) = try loadPlan()
        var lines: [String] = []
        for cell in plan.sweep {
            lines.append(try film(cell, in: directory).line)
        }
        report("Vision reading limits", lines)
    }

    /// Every revision of Apple's detector on the same frames, each on its own: how good are the ones the reader
    /// falls back to?
    func test4EveryRevisionOnTheSameFrames() throws {
        let (directory, plan) = try loadPlan()
        let detectors = QRFrameReader.detectors.filter { !$0.cpuOnly }
        var totals = [String: Int]()
        var lines: [String] = []
        for cell in plan.sweep {
            let frames = cell.frames.filter { $0.kind == "clean" }
            guard !frames.isEmpty else { continue }
            var results: [String] = []
            for detector in detectors {
                let reader = QRFrameReader(detectors: [detector])
                var read = 0
                var times: [Double] = []
                for frame in frames {
                    let url = directory.appendingPathComponent(cell.directory).appendingPathComponent(frame.file)
                    let reading = try autoreleasepool { try self.read(try VisionReaderTests.loadPGM(url), with: reader, orientation: .right) }
                    let expected = frame.codes.compactMap { cell.digits[String($0)] }
                    if reading.symbols.compactMap(\.payload).contains(where: { expected.contains($0) }) { read += 1 }
                    times.append(reading.milliseconds)
                }
                XCTAssertEqual(reader.detector, detector, "there is nothing to change to")
                totals[detector.description, default: 0] += read
                results.append("\(detector) \(read) of \(frames.count) in \(String(format: "%.0f", VisionReaderTests.median(times))) ms")
            }
            lines.append("\(cell.name): " + results.joined(separator: ", "))
        }
        lines.append("read altogether: " + detectors.map { "\($0) \(totals[$0.description] ?? 0)" }.joined(separator: ", "))
        report("Vision revisions side by side", lines)
    }

    struct Outcome {
        var completed = false
        var line = ""
    }

    func film(_ run: Plan.Filmed, in directory: URL) throws -> Outcome {
        let reader = QRFrameReader()
        let receiver = Receiver()
        var clean = (total: 0, read: 0, zxing: 0)
        var mixed = (total: 0, read: 0, zxing: 0)
        var failures = 0
        var lastError = ""
        var strangers = 0
        var disagreements = 0
        var times: [Double] = []
        var completedAt: Double?
        var received: ReceivedFile?
        for frame in run.frames {
            let url = directory.appendingPathComponent(run.directory).appendingPathComponent(frame.file)
            // `.right`: a phone held upright delivers the scene turned by a quarter, and the app says so to Vision
            let reading = try autoreleasepool { try self.read(try VisionReaderTests.loadPGM(url), with: reader, orientation: .right) }
            times.append(reading.milliseconds)
            if let error = reading.error {
                failures += 1
                lastError = error
            }
            let expected = frame.codes.compactMap { run.digits[String($0)] }
            let payloads = reading.symbols.compactMap(\.payload)
            let known = payloads.filter { expected.contains($0) }
            disagreements += reading.symbols.filter { $0.text != nil && $0.digitsFromCodewords != nil && $0.text != $0.digitsFromCodewords }.count
            for payload in payloads where !expected.contains(payload) {
                // a misread: the frame check must stop it
                strangers += 1
                if case .frame = Frame.inspect(digits: payload) {
                    XCTFail("\(run.name) \(frame.file): a payload that is not on screen passed the frame check")
                }
            }
            if frame.kind == "clean" {
                clean.total += 1
                if !known.isEmpty { clean.read += 1 }
                if (frame.zxing ?? 0) > 0 { clean.zxing += 1 }
            } else {
                mixed.total += 1
                if !known.isEmpty { mixed.read += 1 }
                if (frame.zxing ?? 0) > 0 { mixed.zxing += 1 }
            }
            if completedAt == nil, receiver.ingest(payloads, at: frame.time) {
                completedAt = frame.time
                if case .completed(let file) = receiver.snapshot(at: frame.time).phase {
                    received = file
                }
            }
        }
        XCTAssertEqual(disagreements, 0, "\(run.name): text and codewords of one symbol disagree")
        if let received {
            XCTAssertEqual(SHA256.hash(received.content).hexString, run.contentSha256, "\(run.name): the rebuilt file is not the file that was sent")
            XCTAssertEqual(received.content.count, run.contentLength)
        } else if completedAt != nil {
            XCTFail("\(run.name): the transfer ended in an error: \(receiver.snapshot(at: completedAt ?? 0).phase)")
        }

        func share(_ part: Int, _ whole: Int) -> String {
            whole == 0 ? "none" : "\(part) of \(whole)"
        }
        var line = "\(run.name) (version \(run.version), \(String(format: "%g", run.pxPerModule)) px per module, blur \(String(format: "%g", run.blur))): "
            + "clean frames read \(share(clean.read, clean.total))"
        if mixed.total > 0 { line += ", frames between two codes \(share(mixed.read, mixed.total))" }
        if run.readByZxing {
            line += " (zxing-cpp: \(share(clean.zxing, clean.total))" + (mixed.total > 0 ? ", \(share(mixed.zxing, mixed.total))" : "") + ")"
        }
        if run.frames.count > 20 {
            let filmed = run.frames.last?.time ?? 0
            if let completedAt, received != nil {
                let ideal = Double(run.blockCount) / run.codesPerSecond
                line += "; file complete after \(String(format: "%.1f", completedAt)) s (ideal \(String(format: "%.1f", ideal)) s)"
            } else {
                let progress = receiver.snapshot(at: filmed).progress
                line += "; NOT complete after \(String(format: "%.1f", filmed)) s: \(progress?.rank ?? 0) of \(run.blockCount) pieces"
            }
        }
        line += "; \(String(format: "%.0f", VisionReaderTests.median(times))) ms per frame, \(reader.detector)"
        if strangers > 0 { line += "; \(strangers) misreads, all stopped by the frame check" }
        if failures > 0 { line += "; Vision failed on \(failures) frames (\(lastError))" }
        return Outcome(completed: received != nil, line: line)
    }
}
#endif
