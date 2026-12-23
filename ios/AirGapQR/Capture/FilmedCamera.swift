#if targetEnvironment(simulator)
import AVFoundation
import UIKit

/// The Simulator has no camera. When the app is started with AIRGAPQR_FILM set to a folder of recorded camera
/// frames, they are played in the camera's place, over and over, so everything behind the lens can be tried
/// without a phone. tools/sim/simulator-check.sh does that. With AIRGAPQR_DETAILS set as well, the details are open
/// from the start. None of this is part of a build for a device.
///
/// There are two kinds of film:
/// - a moving code: 8-bit binary PGM files of one size, named so that sorting gives the order
///   (tools/sim/camera.py --record writes them);
/// - a Lux picture: a few large frames with colour, and shots.json, which lists them (still/sim/shoot.py writes them).
final class FilmedCamera: @unchecked Sendable {
    /// nil when the app was started without a film.
    static let shared: FilmedCamera? = {
        guard let path = ProcessInfo.processInfo.environment["AIRGAPQR_FILM"], !path.isEmpty else { return nil }
        return FilmedCamera(folder: URL(fileURLWithPath: path, isDirectory: true))
    }()

    /// Shows the film where the live preview would be. Set and called on the main thread.
    @MainActor static var showPicture: ((UIImage) -> Void)?

    let info: CaptureInfo
    /// False for a film of a Lux picture.
    let showsMovingCode: Bool

    /// One frame: for the scanner and for the screen.
    private struct Frame {
        let pixelBuffer: CVPixelBuffer
        let picture: UIImage?
    }

    private struct ShotList: Decodable {
        struct Shot: Decodable {
            let file: String
            let width: Int
            let height: Int
        }

        let bt601: Bool
        let limited: Bool
        let shots: [Shot]
    }

    private let framesPerSecond: Int
    /// Reads one frame of the film from its files.
    private let load: (Int) -> Frame?
    private let frameCount: Int
    /// A film of a Lux picture begins with this many frames without it, like a phone that is still being raised.
    private let blankFrames: Int
    /// The frames stay in memory: there are only a few.
    private let keepsFrames: Bool

    private let queue = DispatchQueue(label: "airgapqr.capture.film", qos: .userInitiated)
    // Only touched on `queue`.
    private var timer: DispatchSourceTimer?
    private var position = 0
    private var kept: [Int: Frame] = [:]

    private init?(folder: URL) {
        var info = CaptureInfo()
        let list = folder.appendingPathComponent("shots.json")
        if let data = try? Data(contentsOf: list), let film = try? JSONDecoder().decode(ShotList.self, from: data) {
            guard let first = film.shots.first else { return nil }
            showsMovingCode = false
            framesPerSecond = 10
            blankFrames = 2 * framesPerSecond
            keepsFrames = true
            frameCount = film.shots.count
            load = { FilmedCamera.colourFrame(film.shots[$0], of: film, in: folder) }
            info.width = first.width
            info.height = first.height
            // As on a phone whose sensor has more pixels in its middle.
            info.zoom = LuxCamera.firstZoom
            info.maxZoom = LuxCamera.firstZoom
            info.nativeZooms = LuxCamera.zoomSteps
            info.tuning = film.limited ? "420v" : "420f"
        } else {
            let files = ((try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)) ?? [])
                .filter { $0.pathExtension == "pgm" }
                .sorted { $0.lastPathComponent < $1.lastPathComponent }
            guard let first = files.first, let grey = FilmedCamera.greyPicture(at: first) else { return nil }
            showsMovingCode = true
            framesPerSecond = 30
            blankFrames = 0
            keepsFrames = false
            frameCount = files.count
            load = { FilmedCamera.greyFrame(files[$0]) }
            info.width = grey.width
            info.height = grey.height
        }
        info.fps = Double(framesPerSecond)
        info.lens = "Film (\(frameCount) frames)"
        self.info = info
    }

    /// `report` is called every two seconds, for the log.
    func play(_ deliver: @escaping @Sendable (CVPixelBuffer) -> Void, report: @escaping @Sendable () -> Void) {
        queue.async { [self] in
            guard timer == nil else { return }
            let timer = DispatchSource.makeTimerSource(queue: queue)
            timer.schedule(deadline: .now(), repeating: 1 / Double(framesPerSecond))
            timer.setEventHandler { [weak self] in
                guard let self else { return }
                self.showNext(deliver)
                if self.position % (2 * self.framesPerSecond) == 0 {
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
        let index = position < blankFrames ? FilmedCamera.blank : (position - blankFrames) % frameCount
        position += 1
        guard let frame = frame(at: index) else { return }
        deliver(frame.pixelBuffer)
        if let picture = frame.picture {
            DispatchQueue.main.async {
                FilmedCamera.showPicture?(picture)
            }
        }
    }

    private static let blank = -1

    private func frame(at index: Int) -> Frame? {
        if let frame = kept[index] { return frame }
        let frame = index == FilmedCamera.blank ? blankFrame() : load(index)
        if keepsFrames { kept[index] = frame }
        return frame
    }

    /// Grey all over.
    private func blankFrame() -> Frame? {
        let grey = Data(repeating: 128, count: info.width * info.height)
        guard let pixelBuffer = FilmedCamera.pixelBuffer(width: info.width, height: info.height, luma: grey, chroma: nil) else { return nil }
        return Frame(pixelBuffer: pixelBuffer, picture: nil)
    }

    // MARK: Files

    private struct GreyPicture {
        let width: Int
        let height: Int
        let luma: Data
    }

    private static func greyFrame(_ file: URL) -> Frame? {
        guard let grey = greyPicture(at: file),
              let pixelBuffer = pixelBuffer(width: grey.width, height: grey.height, luma: grey.luma, chroma: nil) else { return nil }
        let picture = image(grey.luma, width: grey.width, height: grey.height, bytesPerPixel: 1, in: CGColorSpaceCreateDeviceGray())
        return Frame(pixelBuffer: pixelBuffer, picture: picture)
    }

    /// "P5", width, height, 255, each followed by one white-space byte, then the pixels.
    private static func greyPicture(at url: URL) -> GreyPicture? {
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
        return GreyPicture(width: width, height: height, luma: Data(file[index...]))
    }

    /// The brightness row by row, then Cb and Cr in turns at half the width and height.
    private static func colourFrame(_ shot: ShotList.Shot, of film: ShotList, in folder: URL) -> Frame? {
        let width = shot.width, height = shot.height
        guard let file = try? Data(contentsOf: folder.appendingPathComponent(shot.file)),
              width > 0, height > 0, width % 2 == 0, height % 2 == 0, file.count == width * height * 3 / 2,
              let pixelBuffer = pixelBuffer(
                  width: width, height: height, luma: file.prefix(width * height), chroma: file.suffix(width * height / 2),
                  isLimited: film.limited, usesBT601: film.bt601
              ) else { return nil }
        return Frame(pixelBuffer: pixelBuffer, picture: smallPicture(of: file, width: width, height: height))
    }

    // MARK: For the scanner

    /// What the camera would deliver. Without `chroma` the frame is grey.
    private static func pixelBuffer(
        width: Int, height: Int, luma: Data, chroma: Data?, isLimited: Bool = false, usesBT601: Bool = true
    ) -> CVPixelBuffer? {
        var created: CVPixelBuffer?
        let attributes = [kCVPixelBufferIOSurfacePropertiesKey as String: [String: Any]()] as CFDictionary
        guard CVPixelBufferCreate(
            kCFAllocatorDefault, width, height,
            isLimited ? kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange : kCVPixelFormatType_420YpCbCr8BiPlanarFullRange,
            attributes, &created
        ) == kCVReturnSuccess, let buffer = created else { return nil }
        CVBufferSetAttachment(
            buffer, kCVImageBufferYCbCrMatrixKey,
            usesBT601 ? kCVImageBufferYCbCrMatrix_ITU_R_601_4 : kCVImageBufferYCbCrMatrix_ITU_R_709_2, .shouldPropagate
        )

        CVPixelBufferLockBaseAddress(buffer, [])
        defer { CVPixelBufferUnlockBaseAddress(buffer, []) }
        guard let lumaPlane = CVPixelBufferGetBaseAddressOfPlane(buffer, 0),
              let chromaPlane = CVPixelBufferGetBaseAddressOfPlane(buffer, 1) else { return nil }
        let chromaStride = CVPixelBufferGetBytesPerRowOfPlane(buffer, 1)
        copy(luma, rows: height, of: width, to: lumaPlane, stride: CVPixelBufferGetBytesPerRowOfPlane(buffer, 0))
        if let chroma {
            copy(chroma, rows: height / 2, of: width, to: chromaPlane, stride: chromaStride)
        } else {
            memset(chromaPlane, 128, chromaStride * CVPixelBufferGetHeightOfPlane(buffer, 1))
        }
        return buffer
    }

    private static func copy(_ plane: Data, rows: Int, of width: Int, to target: UnsafeMutableRawPointer, stride: Int) {
        plane.withUnsafeBytes { (source: UnsafeRawBufferPointer) in
            guard let base = source.baseAddress, source.count >= rows * width else { return }
            for row in 0..<rows {
                memcpy(target + row * stride, base + row * width, width)
            }
        }
    }

    // MARK: For the screen

    /// Turned upright like the live preview.
    private static func image(_ pixels: Data, width: Int, height: Int, bytesPerPixel: Int, in space: CGColorSpace) -> UIImage? {
        let alpha: CGImageAlphaInfo = bytesPerPixel == 1 ? .none : .noneSkipLast
        guard let provider = CGDataProvider(data: pixels as CFData),
              let image = CGImage(
                  width: width, height: height, bitsPerComponent: 8, bitsPerPixel: 8 * bytesPerPixel,
                  bytesPerRow: width * bytesPerPixel, space: space,
                  bitmapInfo: CGBitmapInfo(rawValue: alpha.rawValue),
                  provider: provider, decode: nil, shouldInterpolate: true, intent: .defaultIntent
              ) else { return nil }
        return UIImage(cgImage: image, scale: 1, orientation: .right)
    }

    /// One pixel in sixteen, which is enough for the screen. The colours are those of full-range BT.601.
    private static func smallPicture(of frame: Data, width: Int, height: Int) -> UIImage? {
        let step = 4, columns = width / step, rows = height / step
        var small = Data(count: 4 * columns * rows)
        func byte(_ value: Double) -> UInt8 { UInt8(min(255, max(0, value))) }
        small.withUnsafeMutableBytes { (target: UnsafeMutableRawBufferPointer) in
            frame.withUnsafeBytes { (source: UnsafeRawBufferPointer) in
                for row in 0..<rows {
                    for column in 0..<columns {
                        let x = column * step, y = row * step
                        let chroma = width * height + y / 2 * width + x
                        let light = Double(source[y * width + x])
                        let blue = Double(source[chroma]) - 128
                        let red = Double(source[chroma + 1]) - 128
                        let at = 4 * (row * columns + column)
                        target[at] = byte(light + 1.402 * red)
                        target[at + 1] = byte(light - 0.344 * blue - 0.714 * red)
                        target[at + 2] = byte(light + 1.772 * blue)
                    }
                }
            }
        }
        return image(small, width: columns, height: rows, bytesPerPixel: 4, in: CGColorSpaceCreateDeviceRGB())
    }
}
#endif
