/// How brightness, Cb and Cr of a camera frame were made from red, green and blue.
public struct ColourCoding: Equatable, Sendable {
    /// With the matrix of BT.601; otherwise the one of BT.709.
    public var bt601: Bool
    /// Brightness from 16 to 235; otherwise from 0 to 255.
    public var limited: Bool

    public init(bt601: Bool, limited: Bool) {
        self.bt601 = bt601
        self.limited = limited
    }
}

/// The planes of a camera frame where they lie in memory, 4:2:0: brightness, and Cb and Cr at half the width and height. Only good as long
/// as that memory is.
public struct FramePlanes {
    public var y: UnsafePointer<UInt8>
    public var cb: UnsafePointer<UInt8>
    public var cr: UnsafePointer<UInt8>
    public var width: Int
    public var height: Int
    /// Bytes from one row to the next, of the brightness and of the colour planes.
    public var stride: Int
    public var chromaStride: Int
    /// Bytes from one Cb to the next: 2 where Cb and Cr take turns (NV12), 1 where each has a plane of its own (I420).
    public var chromaStep: Int
    public var coding: ColourCoding

    public init(y: UnsafePointer<UInt8>, cb: UnsafePointer<UInt8>, cr: UnsafePointer<UInt8>, width: Int, height: Int,
                stride: Int, chromaStride: Int, chromaStep: Int, coding: ColourCoding) {
        self.y = y
        self.cb = cb
        self.cr = cr
        self.width = width
        self.height = height
        self.stride = stride
        self.chromaStride = chromaStride
        self.chromaStep = chromaStep
        self.coding = coding
    }

    /// The rows are where the numbers say.
    var isSound: Bool {
        width > 0 && height > 0 && stride >= width && (chromaStep == 1 || chromaStep == 2) && chromaStride >= width / 2 * chromaStep
    }

    /// The same memory, limited to one part of the frame. nil when that is not inside.
    public func limited(to area: PhotoArea) -> FramePlanes? {
        guard isSound, area.fits(width: width, height: height) else { return nil }
        var part = self
        let chroma = area.y / 2 * chromaStride + area.x / 2 * chromaStep
        part.y += area.y * stride + area.x
        part.cb += chroma
        part.cr += chroma
        part.width = area.width
        part.height = area.height
        return part
    }

    /// A copy of one part of the frame, untouched, without gaps between the rows.
    public func copy(of area: PhotoArea) -> StoredFrame? {
        guard let part = limited(to: area) else { return nil }
        let luma = part.width * part.height
        let bytes = [UInt8](unsafeUninitializedCapacity: luma + luma / 2) { room, count in
            guard let start = room.baseAddress else { return }
            for row in 0..<part.height {
                (start + row * part.width).update(from: part.y + row * part.stride, count: part.width)
            }
            for row in 0..<(part.height / 2) {
                let to = start + luma + row * part.width
                let cb = part.cb + row * part.chromaStride, cr = part.cr + row * part.chromaStride
                if part.chromaStep == 2, cr == cb + 1 {
                    to.update(from: cb, count: part.width)
                } else {
                    for i in 0..<(part.width / 2) {
                        to[2 * i] = cb[i * part.chromaStep]
                        to[2 * i + 1] = cr[i * part.chromaStep]
                    }
                }
            }
            count = luma + luma / 2
        }
        return StoredFrame(bytes: bytes, width: part.width, height: part.height, coding: coding)
    }
}

/// A camera frame, or a part of one, as bytes: brightness row by row, then Cb and Cr in turns at half the width and height (NV12), without
/// gaps between the rows. `sim/shoot.py` writes such files and `sim/read-shots.mjs` reads them.
public struct StoredFrame: Equatable, Sendable {
    public let bytes: [UInt8]
    public let width: Int
    public let height: Int
    public let coding: ColourCoding

    /// nil when the bytes are not a frame of this size.
    public init?(bytes: [UInt8], width: Int, height: Int, coding: ColourCoding) {
        guard width > 0, height > 0, width <= 1 << 15, height <= 1 << 15, width % 2 == 0, height % 2 == 0,
              bytes.count == width * height * 3 / 2 else { return nil }
        self.bytes = bytes
        self.width = width
        self.height = height
        self.coding = coding
    }

    /// Lends the planes to `body`.
    public func withPlanes<Result>(_ body: (FramePlanes) throws -> Result) rethrows -> Result? {
        try bytes.withUnsafeBufferPointer { buffer in
            guard let start = buffer.baseAddress else { return nil }
            let chroma = start + width * height
            return try body(FramePlanes(
                y: start, cb: chroma, cr: chroma + 1, width: width, height: height,
                stride: width, chromaStride: width, chromaStep: 2, coding: coding
            ))
        }
    }
}
