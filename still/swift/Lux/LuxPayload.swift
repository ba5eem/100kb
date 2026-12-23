import AGQRKit

/// What a picture holds: the length of an envelope in four bytes, the envelope (name, type, SHA-256 and content), and zeros up to the size
/// of the picture's class.
public enum LuxPayload {
    private static let lengthField = 4

    /// The file in a picture that has been read. Its SHA-256 has been compared with the content.
    /// - Throws: `TransferError`.
    public static func unpack(_ payload: [UInt8]) throws -> ReceivedFile {
        guard payload.count >= lengthField else { throw TransferError.envelopeMalformed }
        let length = payload[..<lengthField].reduce(0) { $0 << 8 | Int($1) }
        guard length >= Envelope.fixedLength, length <= payload.count - lengthField else { throw TransferError.envelopeMalformed }
        return try Envelope.parse(Array(payload[lengthField..<(lengthField + length)]))
    }
}
