import AGQRKit

/// What a picture holds: a header, an envelope (name, type, SHA-256 and content), and zeros up to the size of the picture's class. A mask
/// lies over all but the header, a different one for each content, so that two pictures never look alike.
public enum LuxPayload {
    /// Four bytes, big-endian: the number of the mask, then the length of the envelope in the lower 17 bits.
    private static let header = 4
    private static let lengthBits = 17
    private static let maskSeed: UInt32 = 0x5EA1_ED00

    /// The file in a picture that has been read. Its SHA-256 has been compared with the content.
    /// - Throws: `TransferError`.
    public static func unpack(_ payload: [UInt8]) throws -> ReceivedFile {
        guard payload.count >= header else { throw TransferError.envelopeMalformed }
        let number = payload[..<header].reduce(UInt32(0)) { $0 << 8 | UInt32($1) }
        let length = Int(number & (1 << lengthBits - 1))
        guard length >= Envelope.fixedLength, length <= payload.count - header else { throw TransferError.envelopeMalformed }
        return try Envelope.parse(masked(payload[header..<(header + length)], with: number >> lengthBits))
    }

    /// Lays a mask over `bytes`, or takes it off again.
    static func masked(_ bytes: ArraySlice<UInt8>, with mask: UInt32) -> [UInt8] {
        var state = maskSeed &+ mask
        return bytes.map { byte in
            // SplitMix32, the pseudo-random numbers of the format
            state &+= 0x9E37_79B9
            var z = state
            z = (z ^ z >> 16) &* 0x21F0_AAAD
            z = (z ^ z >> 15) &* 0x735A_2D97
            return byte ^ UInt8((z ^ z >> 15) >> 24)
        }
    }
}
