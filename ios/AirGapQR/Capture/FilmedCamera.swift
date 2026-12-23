#if targetEnvironment(simulator)
import AVFoundation
import UIKit

/// The Simulator has no camera. When the app is started with AIRGAPQR_FILM set to a folder of recorded camera
/// frames, they are played in the camera's place, over and over, so everything behind the lens can be tried
/// without a phone. tools/sim/simulator-check.sh does that. None of this is part of a build for a device.
///
/// The frames are 8-bit binary PGM files of one size, named so that sorting gives the order
/// (tools/sim/camera.py --record writes them).
final class FilmedCamera: @unchecked Sendable {
    /// nil when the app was started without a film.
    static let shared: FilmedCamera? = {
        guard let path = ProcessInfo.processInfo.environment["AIRGAPQR_FILM"], !path.isEmpty else { return nil }
        return FilmedCamera(folder: URL(fileURLWithPath: path, isDirectory: true))
    }()

    static let framesPerSecond = 30

    /// Shows the film where the live preview would be. Set and called on the main thread.
    @MainActor static var showPicture: ((UIImage) -> Void)?

    let info: CaptureInfo
    private let frames: [URL]
    private let queue = DispatchQueue(label: "airgapqr.capture.film", qos: .userInitiated)
    // Only touched on `queue`.
    private var timer: DispatchSourceTimer?
    private var position = 0

    private struct Picture {
        let width: Int
        let height: Int
        let luma: Data
    }

    private init?(folder: URL) {
        let found = (try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)) ?? []
        frames = found
            .filter { $0.pathExtension == "pgm" }
            .sorted { $0.lastPathComponent < $1.lastPathComponent }
        guard let first = frames.first, let picture = FilmedCamera.picture(at: first) else { return nil }
        var info = CaptureInfo()
        info.width = picture.width
        info.height = picture.height
        info.fps = Double(FilmedCamera.framesPerSecond)
        info.lens = "Film (\(frames.count) frames)"
        self.info = info
    }

    /// `report` is called every two seconds, for the log.
    func play(_ deliver: @escaping @Sendable (CVPixelBuffer) -> Void, report: @escaping @Sendable () -> Void) {
        queue.async { [self] in
            guard timer == nil else { return }
            let timer = DispatchSource.makeTimerSource(queue: queue)
            timer.schedule(deadline: .now(), repeating: 1 / Double(FilmedCamera.framesPerSecond))
            timer.setEventHandler { [weak self] in
                guard let self else { return }
                self.showNext(deliver)
                if self.position % (2 * FilmedCamera.framesPerSecond) == 0 {
                    report()
                }
            }
            self.timer = timer
            timer.resume()
        }
    }

    func stop() {
        queue.async { [self] in
            timer?.cancel()
            timer = nil
        }
    }

    private func showNext(_ deliver: (CVPixelBuffer) -> Void) {
        let url = frames[position % frames.count]
        position += 1
        guard let picture = FilmedCamera.picture(at: url), let pixelBuffer = FilmedCamera.pixelBuffer(picture) else { return }
        deliver(pixelBuffer)
        if let image = FilmedCamera.image(picture) {
            DispatchQueue.main.async {
                FilmedCamera.showPicture?(image)
            }
        }
    }

    /// "P5", width, height, 255, each followed by one white-space byte, then the pixels.
    private static func picture(at url: URL) -> Picture? {
        guard let file = try? Data(contentsOf: url) else { return nil }
        var fields: [String] = []
        var field = ""
        var index = file.startIndex
        while index < file.endIndex, fields.count < 4 {
            let byte = file[index]
            if byte == 0x20 || byte == 0x0A {
                fields.append(field)
                field = ""
            } else {
                field.append(Character(UnicodeScalar(byte)))
            }
            index += 1
        }
        guard fields.count == 4, fields[0] == "P5", fields[3] == "255",
              let width = Int(fields[1]), let height = Int(fields[2]),
              width > 0, height > 0, width % 2 == 0, height % 2 == 0,
              file.endIndex - index == width * height else { return nil }
        return Picture(width: width, height: height, luma: Data(file[index...]))
    }

    /// What the camera would deliver: full-range luma in the first plane, no colour in the second.
    private static func pixelBuffer(_ picture: Picture) -> CVPixelBuffer? {
        var created: CVPixelBuffer?
        let attributes = [kCVPixelBufferIOSurfacePropertiesKey as String: [String: Any]()] as CFDictionary
        guard CVPixelBufferCreate(
            kCFAllocatorDefault, picture.width, picture.height,
            kCVPixelFormatType_420YpCbCr8BiPlanarFullRange, attributes, &created
        ) == kCVReturnSuccess, let buffer = created else { return nil }

        CVPixelBufferLockBaseAddress(buffer, [])
        defer { CVPixelBufferUnlockBaseAddress(buffer, []) }
        guard let luma = CVPixelBufferGetBaseAddressOfPlane(buffer, 0),
              let chroma = CVPixelBufferGetBaseAddressOfPlane(buffer, 1) else { return nil }
        let stride = CVPixelBufferGetBytesPerRowOfPlane(buffer, 0)
        picture.luma.withUnsafeBytes { source in
            guard let base = source.baseAddress else { return }
            for row in 0..<picture.height {
                memcpy(luma + row * stride, base + row * picture.width, picture.width)
            }
        }
        memset(chroma, 128, CVPixelBufferGetBytesPerRowOfPlane(buffer, 1) * CVPixelBufferGetHeightOfPlane(buffer, 1))
        return buffer
    }

    /// The same picture for the screen, turned upright like the live preview.
    private static func image(_ picture: Picture) -> UIImage? {
        guard let provider = CGDataProvider(data: picture.luma as CFData),
              let image = CGImage(
                  width: picture.width, height: picture.height, bitsPerComponent: 8, bitsPerPixel: 8,
                  bytesPerRow: picture.width, space: CGColorSpaceCreateDeviceGray(),
                  bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.none.rawValue),
                  provider: provider, decode: nil, shouldInterpolate: true, intent: .defaultIntent
              ) else { return nil }
        return UIImage(cgImage: image, scale: 1, orientation: .right)
    }
}
#endif
