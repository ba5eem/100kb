// Turns the pictures of the simulated camera (camera.py --record) into a video like those of an iPhone's Camera
// app: a QuickTime file, HEVC or H.264, 30 pictures a second, lying on its side with a note to turn it upright.
// Needs macOS.
//
//   swiftc -O -o film-to-mov tools/sim/film-to-mov.swift
//   ./film-to-mov FILM_DIR OUT.mov hevc|h264

import AVFoundation
import CoreVideo
import Foundation

struct Failure: Error, CustomStringConvertible {
    let description: String
}

struct Picture {
    let width: Int
    let height: Int
    let pixels: Data

    /// A binary PGM file: "P5", the size and "255" on a line each, then one byte per pixel.
    init(pgm url: URL) throws {
        let data = try Data(contentsOf: url)
        var lines: [String] = []
        var position = data.startIndex
        while lines.count < 3, let end = data[position...].firstIndex(of: 0x0A) {
            lines.append(String(decoding: data[position..<end], as: UTF8.self))
            position = end + 1
        }
        let size = lines.count == 3 ? lines[1].split(separator: " ").compactMap { Int($0) } : []
        guard lines.first == "P5", size.count == 2, data.endIndex - position == size[0] * size[1] else {
            throw Failure(description: "\(url.lastPathComponent) is not a picture of camera.py")
        }
        (width, height) = (size[0], size[1])
        pixels = Data(data[position...])
    }

    /// Fills the buffer: brightness from the picture, no colour.
    func draw(into buffer: CVPixelBuffer) {
        CVPixelBufferLockBaseAddress(buffer, [])
        defer { CVPixelBufferUnlockBaseAddress(buffer, []) }
        let bright = CVPixelBufferGetBaseAddressOfPlane(buffer, 0)!
        let stride = CVPixelBufferGetBytesPerRowOfPlane(buffer, 0)
        pixels.withUnsafeBytes { source in
            for row in 0..<height {
                memcpy(bright + row * stride, source.baseAddress! + row * width, width)
            }
        }
        let colour = CVPixelBufferGetBaseAddressOfPlane(buffer, 1)!
        memset(colour, 128, CVPixelBufferGetBytesPerRowOfPlane(buffer, 1) * CVPixelBufferGetHeightOfPlane(buffer, 1))
    }
}

func convert(_ folder: URL, to out: URL, codec: AVVideoCodecType) throws -> Int {
    let files = try FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)
        .filter { $0.pathExtension == "pgm" }
        .sorted { $0.lastPathComponent < $1.lastPathComponent }
    guard let first = files.first else { throw Failure(description: "no pictures in \(folder.path)") }
    let size = try Picture(pgm: first)

    try? FileManager.default.removeItem(at: out)
    let writer = try AVAssetWriter(outputURL: out, fileType: .mov)
    let input = AVAssetWriterInput(mediaType: .video, outputSettings: [
        AVVideoCodecKey: codec,
        AVVideoWidthKey: size.width,
        AVVideoHeightKey: size.height,
        // About what the Camera app uses for 1080p at 30 pictures a second.
        AVVideoCompressionPropertiesKey: [AVVideoAverageBitRateKey: codec == .hevc ? 8_000_000 : 16_000_000],
    ])
    input.expectsMediaDataInRealTime = false
    input.transform = CGAffineTransform(a: 0, b: 1, c: -1, d: 0, tx: CGFloat(size.height), ty: 0)
    let adaptor = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: input, sourcePixelBufferAttributes: [
        kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_420YpCbCr8BiPlanarFullRange,
        kCVPixelBufferWidthKey as String: size.width,
        kCVPixelBufferHeightKey as String: size.height,
    ])
    writer.add(input)
    guard writer.startWriting() else { throw writer.error ?? Failure(description: "the writer did not start") }
    writer.startSession(atSourceTime: .zero)
    guard let pool = adaptor.pixelBufferPool else { throw Failure(description: "no buffers for the pictures") }

    for (index, file) in files.enumerated() {
        while !input.isReadyForMoreMediaData {
            guard writer.status == .writing else { throw writer.error ?? Failure(description: "the writer stopped") }
            Thread.sleep(forTimeInterval: 0.002)
        }
        var buffer: CVPixelBuffer?
        CVPixelBufferPoolCreatePixelBuffer(nil, pool, &buffer)
        guard let buffer else { throw Failure(description: "no buffer for picture \(index)") }
        try Picture(pgm: file).draw(into: buffer)
        guard adaptor.append(buffer, withPresentationTime: CMTime(value: CMTimeValue(index), timescale: 30)) else {
            throw writer.error ?? Failure(description: "picture \(index) was not taken")
        }
    }
    input.markAsFinished()
    let finished = DispatchSemaphore(value: 0)
    writer.finishWriting { finished.signal() }
    finished.wait()
    guard writer.status == .completed else { throw writer.error ?? Failure(description: "the file was not finished") }
    return files.count
}

let arguments = CommandLine.arguments
guard arguments.count == 4, let codec = ["hevc": AVVideoCodecType.hevc, "h264": .h264][arguments[3]] else {
    print("usage: film-to-mov FILM_DIR OUT.mov hevc|h264")
    exit(2)
}
do {
    let out = URL(fileURLWithPath: arguments[2])
    let count = try convert(URL(fileURLWithPath: arguments[1]), to: out, codec: codec)
    let bytes = try FileManager.default.attributesOfItem(atPath: out.path)[.size] as? Int ?? 0
    print("\(out.lastPathComponent): \(count) pictures, \(bytes / 1000) kB")
} catch {
    print("film-to-mov failed: \(error)")
    exit(1)
}
