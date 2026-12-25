/// One AGQR frame = the content of one QR code.
///
///     offset  size  field
///     0       1     magic            0xA7
///     1       1     version          0x01
///     2       4     session id       first 4 bytes of SHA-256(blob)
///     6       4     blob length L    total bytes being transferred (envelope included), 40 ... 16 MiB
///     10      4     sequence number  selects which blocks are XORed into the payload
///     14      B     payload          B = frame length - 18
///     14+B    4     CRC-32           of bytes [0, 14+B)
///
/// All integers are big-endian. The receiver learns B from the frame length and K = ceil(L / B).
public struct Frame: Equatable, Sendable {
    public static let magic: UInt8 = 0xA7
    public static let version: UInt8 = 0x01
    public static let headerLength = 14
    public static let trailerLength = 4
    public static let overhead = headerLength + trailerLength
    /// The blob is always an envelope, and an envelope is at least 40 bytes.
    public static let minBlobLength = 40
    /// Protocol limit on the blob: 16 MiB.
    public static let maxBlobLength = 16 * 1024 * 1024
    /// Protocol limit on the number of source blocks; bounds decoder memory and CPU.
    public static let maxBlockCount = 4096

    public let sessionID: UInt32
    public let blobLength: Int
    public let sequence: UInt32
    public let payload: [UInt8]

    public var blockSize: Int { payload.count }
    public var blockCount: Int { Frame.blockCount(blobLength: blobLength, blockSize: payload.count) }

    public static func blockCount(blobLength: Int, blockSize: Int) -> Int {
        (blobLength + blockSize - 1) / blockSize
    }

    /// What a piece of scanned data turned out to be.
    public enum Inspection: Equatable, Sendable {
        /// A valid frame of this protocol version.
        case frame(Frame)
        /// An intact AGQR frame (magic and CRC are right) of a protocol version this code does not speak.
        case unsupportedVersion(UInt8)
        /// Anything else: another QR code, a damaged read, or header values no sender may produce.
        case invalid
    }

    public init(sessionID: UInt32, blobLength: Int, sequence: UInt32, payload: [UInt8]) {
        self.sessionID = sessionID
        self.blobLength = blobLength
        self.sequence = sequence
        self.payload = payload
    }

    /// Classifies raw frame bytes. Never traps, whatever the input.
    public static func inspect(bytes: [UInt8]) -> Inspection {
        guard bytes.count >= overhead + 1, bytes[0] == magic else { return .invalid }
        let bodyEnd = bytes.count - trailerLength
        guard readU32(bytes, bodyEnd) == CRC32.checksum(bytes[0..<bodyEnd]) else { return .invalid }
        guard bytes[1] == version else { return .unsupportedVersion(bytes[1]) }
        let length = Int(readU32(bytes, 6))
        guard length >= minBlobLength, length <= maxBlobLength else { return .invalid }
        let blockSize = bodyEnd - headerLength
        guard blockCount(blobLength: length, blockSize: blockSize) <= maxBlockCount else { return .invalid }
        return .frame(
            Frame(
                sessionID: readU32(bytes, 2),
                blobLength: length,
                sequence: readU32(bytes, 10),
                payload: Array(bytes[headerLength..<bodyEnd])
            )
        )
    }

    /// Classifies the text of a scanned QR code. Never traps, whatever the input.
    public static func inspect(digits: String) -> Inspection {
        guard let bytes = DigitCodec.decode(digits) else { return .invalid }
        return inspect(bytes: bytes)
    }

    /// Parses raw frame bytes. Returns nil for anything that is not a valid AGQR v1 frame. Never traps.
    public init?(bytes: [UInt8]) {
        guard case .frame(let frame) = Frame.inspect(bytes: bytes) else { return nil }
        self = frame
    }

    /// Parses the text of a scanned QR code. Returns nil when it is not one of ours.
    public init?(digits: String) {
        guard case .frame(let frame) = Frame.inspect(digits: digits) else { return nil }
        self = frame
    }

    /// Serialises the frame (header, payload, CRC).
    public var bytes: [UInt8] {
        var out = [UInt8]()
        out.reserveCapacity(Frame.overhead + payload.count)
        out.append(Frame.magic)
        out.append(Frame.version)
        Frame.appendU32(&out, sessionID)
        Frame.appendU32(&out, UInt32(truncatingIfNeeded: blobLength))
        Frame.appendU32(&out, sequence)
        out.append(contentsOf: payload)
        Frame.appendU32(&out, CRC32.checksum(out))
        return out
    }

    /// The decimal-digit text that goes into the QR code.
    public var digits: String { DigitCodec.encode(bytes) }

    @inline(__always)
    static func readU32(_ bytes: [UInt8], _ offset: Int) -> UInt32 {
        UInt32(bytes[offset]) << 24 | UInt32(bytes[offset + 1]) << 16 | UInt32(bytes[offset + 2]) << 8 | UInt32(bytes[offset + 3])
    }

    @inline(__always)
    static func appendU32(_ bytes: inout [UInt8], _ value: UInt32) {
        bytes.append(UInt8(truncatingIfNeeded: value >> 24))
        bytes.append(UInt8(truncatingIfNeeded: value >> 16))
        bytes.append(UInt8(truncatingIfNeeded: value >> 8))
        bytes.append(UInt8(truncatingIfNeeded: value))
    }
}
