import AGQRKit
import CLux
import Foundation
@testable import Lux

/// The sizes of pictures, largest first, as the core states them.
let classSizes = (0..<Int(lux_class_count())).map { Int(lux_class_bytes(Int32($0))) }

/// Bytes from the generator that FORMAT.md describes, the same on every machine and in every language.
func testBytes(_ length: Int, seed: UInt32) -> [UInt8] {
    var x = seed
    return (0..<length).map { _ in
        x = x &* 1_664_525 &+ 1_013_904_223
        return UInt8(truncatingIfNeeded: x >> 24)
    }
}

func testPayload(_ classIndex: Int) -> [UInt8] {
    testBytes(classSizes[classIndex], seed: 2026 + UInt32(classIndex))
}

/// Content as a sender packs it.
func packed(_ envelope: [UInt8], classIndex: Int) -> [UInt8] {
    let mask = SHA256.hash(envelope).prefix(2).reduce(UInt32(0)) { $0 << 8 | UInt32($1) } >> 1
    let number = mask << 17 | UInt32(envelope.count)
    let header = [24, 16, 8, 0].map { UInt8(truncatingIfNeeded: number >> UInt32($0)) }
    let rest = envelope + [UInt8](repeating: 0, count: classSizes[classIndex] - header.count - envelope.count)
    return header + LuxPayload.masked(rest[...], with: mask)
}

/// Red, green and blue of each module, row by row.
func drawPicture(_ classIndex: Int, _ payload: [UInt8]) -> [UInt8] {
    let side = LuxReader.side
    var rgb = [UInt8](repeating: 0, count: side * side * 3)
    precondition(payload.count == classSizes[classIndex])
    // The encoder shares tables with the reader, so it takes its turn on the same queue.
    let drawn = LuxReader.shared.queue.sync { lux_encode(Int32(classIndex), payload, &rgb) }
    precondition(drawn == 1)
    return rgb
}

/// A photo without any fault.
struct TestPhoto {
    var rgba: [UInt8]
    var width: Int
    var height: Int

    /// The picture, `scale` times as large, on a background of one colour. The margin is odd because no camera lines the modules up with the
    /// pixels of its colour planes.
    init(_ classIndex: Int, payload: [UInt8]? = nil, scale: Int = 2, margin: Int = 25, background: [UInt8] = [30, 30, 34]) {
        let side = LuxReader.side
        self.init(empty: side * scale + 2 * margin, side * scale + 2 * margin, background: background)
        place(drawPicture(classIndex, payload ?? testPayload(classIndex)), x: margin, y: margin, scale: scale)
    }

    init(empty width: Int, _ height: Int, background: [UInt8] = [30, 30, 34]) {
        self.width = width
        self.height = height
        let pixel = background + [255]
        rgba = [UInt8](unsafeUninitializedCapacity: width * height * 4) { room, count in
            for i in 0..<4 { room[i] = pixel[i] }
            // Copies what there is behind itself, twice as much each time: loops over every pixel take long without optimisation.
            count = 4
            while count < room.count {
                let more = min(count, room.count - count)
                room.baseAddress!.advanced(by: count).update(from: room.baseAddress!, count: more)
                count += more
            }
        }
    }

    mutating func place(_ picture: [UInt8], x: Int, y: Int, scale: Int) {
        let side = LuxReader.side
        var row = [UInt8](repeating: 255, count: side * scale * 4)
        for j in 0..<side {
            for i in 0..<side {
                for k in 0..<scale {
                    for c in 0..<3 { row[4 * (i * scale + k) + c] = picture[3 * (j * side + i) + c] }
                }
            }
            for k in 0..<scale {
                let at = 4 * ((y + j * scale + k) * width + x)
                rgba.replaceSubrange(at..<(at + row.count), with: row)
            }
        }
    }

    /// The same from farther away: four fifths of its size, every pixel a mean of those around its place.
    func fromFartherAway() -> TestPhoto {
        var out = TestPhoto(empty: width * 4 / 5, height * 4 / 5)
        for y in 0..<out.height {
            for x in 0..<out.width {
                let fx = (Double(x) + 0.5) * 1.25 - 0.5, fy = (Double(y) + 0.5) * 1.25 - 0.5
                let x0 = max(0, min(width - 2, Int(fx))), y0 = max(0, min(height - 2, Int(fy)))
                let u = max(0, min(1, fx - Double(x0))), v = max(0, min(1, fy - Double(y0)))
                for c in 0..<3 {
                    func pixel(_ i: Int, _ j: Int) -> Double { Double(rgba[4 * ((y0 + j) * width + x0 + i) + c]) }
                    let value = (1 - u) * (1 - v) * pixel(0, 0) + u * (1 - v) * pixel(1, 0) + (1 - u) * v * pixel(0, 1) + u * v * pixel(1, 1)
                    out.rgba[4 * (y * out.width + x) + c] = UInt8(value.rounded())
                }
            }
        }
        return out
    }

    /// Something in front of the picture: a grey field around the middle that takes this share of its width.
    mutating func cover(_ share: Double) {
        let w = Int(Double(width) * share), h = Int(Double(height) * share)
        let row = [UInt8](repeating: 128, count: 4 * w)
        for y in (height - h) / 2 ..< (height + h) / 2 {
            let at = 4 * (y * width + (width - w) / 2)
            rgba.replaceSubrange(at..<(at + row.count), with: row)
        }
    }

    enum Layout { case nv12, i420 }

    /// The same photo as a camera delivers it: 4:2:0. `padding`: bytes at the end of each row that belong to no pixel.
    func withPlanes<Result>(_ layout: Layout, bt601: Bool = false, limited: Bool = false, padding: Int = 0, _ body: (FramePlanes) -> Result) -> Result {
        let (kr, kb) = bt601 ? (0.299, 0.114) : (0.2126, 0.0722)
        let (black, gain, chroma) = limited ? (16.0, 219.0 / 255, 224.0 / 255) : (0, 1, 1)
        let w2 = width / 2, h2 = height / 2
        let stride = width + padding, step = layout == .nv12 ? 2 : 1, chromaStride = w2 * step + padding
        let planeSize = chromaStride * h2, crAt = layout == .nv12 ? 1 : planeSize
        var luma = [UInt8](repeating: 1, count: stride * height)
        var colour = [UInt8](repeating: 1, count: layout == .nv12 ? planeSize : 2 * planeSize)
        func byte(_ value: Double) -> UInt8 { UInt8(max(0, min(255, value.rounded()))) }
        rgba.withUnsafeBufferPointer { rgba in
            for y in 0..<h2 {
                for x in 0..<w2 {
                    // Four pixels have one colour between them.
                    var sum = (r: 0.0, g: 0.0, b: 0.0)
                    for (i, j) in [(0, 0), (1, 0), (0, 1), (1, 1)] {
                        let at = 4 * ((2 * y + j) * width + 2 * x + i)
                        let r = Double(rgba[at]), g = Double(rgba[at + 1]), b = Double(rgba[at + 2])
                        luma[(2 * y + j) * stride + 2 * x + i] = byte(black + gain * (kr * r + (1 - kr - kb) * g + kb * b))
                        sum.r += r / 4
                        sum.g += g / 4
                        sum.b += b / 4
                    }
                    let brightness = kr * sum.r + (1 - kr - kb) * sum.g + kb * sum.b
                    colour[y * chromaStride + x * step] = byte(128 + chroma * (sum.b - brightness) / (2 * (1 - kb)))
                    colour[crAt + y * chromaStride + x * step] = byte(128 + chroma * (sum.r - brightness) / (2 * (1 - kr)))
                }
            }
        }
        return luma.withUnsafeBufferPointer { luma in
            colour.withUnsafeBufferPointer { colour in
                body(FramePlanes(
                    y: luma.baseAddress!, cb: colour.baseAddress!, cr: colour.baseAddress! + crAt, width: width, height: height,
                    stride: stride, chromaStride: chromaStride, chromaStep: step, coding: ColourCoding(bt601: bt601, limited: limited)
                ))
            }
        }
    }
}
