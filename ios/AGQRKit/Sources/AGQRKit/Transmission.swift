/// QR symbol arithmetic and the sending side of the protocol. The app only receives; these exist so
/// the Swift implementation can be compared with the JavaScript sender frame for frame.

public enum QRGeometry {
    /// Data codewords per version at error-correction level L (ISO/IEC 18004:2015, table 7). Index = version.
    private static let dataCodewordsL = [
        0, 19, 34, 55, 80, 108, 136, 156, 194, 232, 274, 324, 370, 428, 461, 523, 589, 647, 721, 795, 861,
        932, 1006, 1094, 1174, 1276, 1370, 1468, 1531, 1631, 1735, 1843, 1955, 2071, 2191, 2306, 2434, 2566,
        2702, 2812, 2956,
    ]

    public static let versions = 1...40
    public static let quietZoneModules = 4

    /// Modules along one side, without the quiet zone.
    public static func modulesPerSide(version: Int) -> Int {
        17 + 4 * version
    }

    /// Decimal digits one numeric-mode segment holds at level L. Nil for a version outside 1...40.
    public static func numericCapacity(version: Int) -> Int? {
        guard versions.contains(version) else { return nil }
        let countBits = version <= 9 ? 10 : version <= 26 ? 12 : 14
        let bits = dataCodewordsL[version] * 8 - 4 - countBits
        let spare = bits % 10
        return bits / 10 * 3 + (spare >= 7 ? 2 : spare >= 4 ? 1 : 0)
    }

    /// Bytes of one AGQR frame at this QR version (header, payload and CRC).
    public static func frameLength(version: Int) -> Int? {
        numericCapacity(version: version).map(DigitCodec.byteCount(forDigitCapacity:))
    }

    /// Payload bytes per frame (B) at this QR version; nil when the version is too small to carry a frame.
    public static func blockSize(version: Int) -> Int? {
        guard let length = frameLength(version: version), length > Frame.overhead else { return nil }
        return length - Frame.overhead
    }
}

/// Turns a blob into the endless stream of digit strings that become QR codes.
public struct Transmission {
    public let sessionID: UInt32
    public let blobLength: Int
    public let blockSize: Int
    public let blockCount: Int
    private let encoder: FountainEncoder

    /// Returns nil when the version cannot carry a frame, the blob is not envelope-sized (40 bytes to
    /// 16 MiB) or it needs more than `Frame.maxBlockCount` blocks.
    public init?(blob: [UInt8], version: Int) {
        guard let blockSize = QRGeometry.blockSize(version: version) else { return nil }
        self.init(blob: blob, blockSize: blockSize)
    }

    public init?(blob: [UInt8], blockSize: Int) {
        guard blob.count >= Frame.minBlobLength, blob.count <= Frame.maxBlobLength else { return nil }
        guard let encoder = FountainEncoder(blob: blob, blockSize: blockSize) else { return nil }
        self.encoder = encoder
        sessionID = Frame.readU32(SHA256.hash(blob), 0)
        blobLength = blob.count
        self.blockSize = blockSize
        blockCount = encoder.blockCount
    }

    public func frame(sequence: UInt32) -> Frame {
        Frame(sessionID: sessionID, blobLength: blobLength, sequence: sequence, payload: encoder.payload(sequence: sequence))
    }

    /// The text of QR code number `sequence`: decimal digits only.
    public func digits(sequence: UInt32) -> String {
        frame(sequence: sequence).digits
    }
}
