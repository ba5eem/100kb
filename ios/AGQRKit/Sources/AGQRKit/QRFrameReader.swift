#if canImport(Vision)
import CoreGraphics
import CoreImage
import CoreML
import CoreVideo
import Foundation
import ImageIO
import Vision

/// Reads the QR codes in a picture with Apple's Vision framework: the reader the iPhone app scans with.
///
/// A reader serves one thread at a time (a Vision request keeps its results), so every worker gets
/// its own. When the detector in use keeps failing, or finds nothing where another one sees a code, the
/// reader changes to another one from `QRFrameReader.detectors` (see `DetectorSelection`).
public final class QRFrameReader {
    /// One way of asking Vision for barcodes.
    public struct Detector: Hashable, Sendable, CustomStringConvertible {
        /// `VNDetectBarcodesRequest` revision.
        public let revision: Int
        /// Keep every stage on the CPU (the workaround for devices whose Neural Engine refuses the detector).
        public let cpuOnly: Bool

        public var description: String { "revision \(revision)" + (cpuOnly ? ", CPU only" : "") }
    }

    /// One QR code found in a picture.
    public struct Symbol: Equatable, Sendable {
        /// The text Vision decoded, when it produced one.
        public let text: String?
        /// The digits read from the symbol's data codewords, when the symbol is purely numeric.
        public let digitsFromCodewords: String?
        /// QR version (1...40), when Vision reports it.
        public let version: Int?
        /// Where the code is: Vision's normalised rectangle (origin bottom-left, 0...1).
        public let boundingBox: CGRect

        /// What a receiver should try to parse.
        public var payload: String? { text ?? digitsFromCodewords }
    }

    /// Every detector this system offers, best first: the newest revision, then the same on the CPU
    /// only, then older revisions.
    public static let detectors: [Detector] = VNDetectBarcodesRequest.supportedRevisions
        .sorted(by: >)
        .flatMap { [Detector(revision: $0, cpuOnly: false), Detector(revision: $0, cpuOnly: true)] }

    /// The detector in use.
    public var detector: Detector { selection.current }
    private var selection: DetectorSelection<Detector>
    private var requests: [Detector: VNDetectBarcodesRequest] = [:]

    /// - Parameter detectors: the detectors to choose from, best first (for tests); by default all there are.
    public init(detectors: [Detector] = QRFrameReader.detectors) {
        let fallback = Detector(revision: VNDetectBarcodesRequest.currentRevision, cpuOnly: false)
        selection = DetectorSelection(detectors.isEmpty ? [fallback] : detectors)
    }

    /// Every QR payload in a camera frame. Blocks until Vision has finished.
    public func read(_ pixelBuffer: CVPixelBuffer, orientation: CGImagePropertyOrientation = .up) throws -> [String] {
        try symbols(in: pixelBuffer, orientation: orientation).compactMap(\.payload)
    }

    /// Every QR payload in an image. Blocks until Vision has finished.
    public func read(_ image: CGImage, orientation: CGImagePropertyOrientation = .up) throws -> [String] {
        try symbols(in: image, orientation: orientation).compactMap(\.payload)
    }

    public func symbols(in pixelBuffer: CVPixelBuffer, orientation: CGImagePropertyOrientation = .up) throws -> [Symbol] {
        try perform(VNImageRequestHandler(cvPixelBuffer: pixelBuffer, orientation: orientation, options: [:]))
    }

    public func symbols(in image: CGImage, orientation: CGImagePropertyOrientation = .up) throws -> [Symbol] {
        try perform(VNImageRequestHandler(cgImage: image, orientation: orientation, options: [:]))
    }

    private func perform(_ handler: VNImageRequestHandler) throws -> [Symbol] {
        let symbols: [Symbol]
        do {
            symbols = try look(handler, with: selection.current)
        } catch {
            selection.failed()
            throw error
        }
        guard symbols.isEmpty else {
            selection.found()
            return symbols
        }
        guard let other = selection.foundNothing() else { return [] }
        // The current detector works, so a failure of the other one is not the caller's concern.
        let second = (try? look(handler, with: other)) ?? []
        selection.secondOpinion(other, found: !second.isEmpty)
        return second
    }

    private func look(_ handler: VNImageRequestHandler, with detector: Detector) throws -> [Symbol] {
        let request = requests[detector] ?? QRFrameReader.makeRequest(detector)
        requests[detector] = request
        try handler.perform([request])
        return (request.results ?? []).compactMap { observation in
            guard observation.symbology == .qr else { return nil }
            let descriptor = observation.barcodeDescriptor as? CIQRCodeDescriptor
            let digits = descriptor.flatMap {
                QRNumericSegment.digits(codewords: [UInt8]($0.errorCorrectedPayload), version: $0.symbolVersion)
            }
            return Symbol(
                text: observation.payloadStringValue,
                digitsFromCodewords: digits,
                version: descriptor?.symbolVersion,
                boundingBox: observation.boundingBox
            )
        }
    }

    private static func makeRequest(_ detector: Detector) -> VNDetectBarcodesRequest {
        let request = VNDetectBarcodesRequest()
        // The revision first: setting it resets `symbologies` to everything that revision knows.
        request.revision = detector.revision
        request.symbologies = [.qr]
        if detector.cpuOnly, let stages = try? request.supportedComputeStageDevices {
            for (stage, devices) in stages {
                let cpu = devices.first { device in
                    if case .cpu = device { return true }
                    return false
                }
                if let cpu { request.setComputeDevice(cpu, for: stage) }
            }
        }
        return request
    }
}
#endif
