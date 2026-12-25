/// What comes out of a finished transfer.
public struct ReceivedFile: Equatable, Sendable {
    /// File name as the sender wrote it; empty when it was missing or not valid UTF-8. Untrusted:
    /// show and use `safeFileName` instead.
    public let name: String
    /// Media type as the sender wrote it, e.g. "text/plain" (may be empty; a hint only, untrusted).
    public let mediaType: String
    /// The original bytes, already decompressed and verified against `sha256`.
    public let content: [UInt8]
    /// SHA-256 of `content`.
    public let sha256: [UInt8]
    /// True when the content travelled DEFLATE-compressed.
    public let wasCompressed: Bool

    public init(name: String, mediaType: String, content: [UInt8], sha256: [UInt8], wasCompressed: Bool) {
        self.name = name
        self.mediaType = mediaType
        self.content = content
        self.sha256 = sha256
        self.wasCompressed = wasCompressed
    }

    /// A name that is safe to show and to use for a file in a directory the app controls. Falls back
    /// to "agqr-<first 8 hex digits of the SHA-256>.bin" when the sender's name has nothing usable.
    public var safeFileName: String {
        FileName.sanitized(name) ?? "agqr-\(Array(sha256.prefix(4)).hexString).bin"
    }

    /// The content as text when it is valid UTF-8, otherwise nil.
    public var text: String? {
        String(validatingUTF8Bytes: content)
    }
}

/// Cleaning of the untrusted file name that arrives in an envelope. Same rule as `sanitizeFileName`
/// in sender/src/core/envelope.js; the shared test vectors hold both implementations to it.
public enum FileName {
    /// Longest name kept, in Unicode scalar values.
    public static let maxScalars = 100

    /// Returns nil when nothing usable is left.
    ///
    /// Keeps only the part after the last `/` or `\`; removes control characters, `:`, line and
    /// paragraph separators and the invisible formatting characters that can reorder or hide text
    /// (bidirectional controls, zero-width space, word joiner, byte-order mark, interlinear
    /// annotation, tag characters); trims leading and trailing spaces and dots; cuts to
    /// `maxScalars`, keeping a short extension. A name of nothing but characters that show nothing
    /// counts as no name. ZERO WIDTH JOINER and NON-JOINER stay: Persian,
    /// Indic scripts and emoji sequences need them.
    public static func sanitized(_ name: String) -> String? {
        var scalars = Array(name.unicodeScalars)
        if let separator = scalars.lastIndex(where: { $0 == "/" || $0 == "\\" }) {
            scalars.removeSubrange(...separator)
        }
        scalars.removeAll(where: isUnsafe)
        trim(&scalars)
        guard !scalars.isEmpty else { return nil }
        if scalars.count > maxScalars {
            var suffix = [Unicode.Scalar]()
            if let dot = scalars.lastIndex(of: "."), dot > 0, scalars.count - dot <= 16 {
                suffix = Array(scalars[dot...])
            }
            scalars = Array(scalars.prefix(maxScalars - suffix.count)) + suffix
            trim(&scalars)
        }
        guard !scalars.allSatisfy(isBlank) else { return nil }
        var view = String.UnicodeScalarView()
        view.append(contentsOf: scalars)
        return String(view)
    }

    /// Shows nothing: white space, characters meant to be ignored, and the empty Braille pattern.
    private static func isBlank(_ scalar: Unicode.Scalar) -> Bool {
        scalar.properties.isWhitespace || scalar.properties.isDefaultIgnorableCodePoint || scalar.value == 0x2800
    }

    static func isUnsafe(_ scalar: Unicode.Scalar) -> Bool {
        switch scalar.value {
        case 0x00...0x1F, 0x7F...0x9F, 0x3A, 0x061C, 0x200B, 0x200E, 0x200F, 0x2028...0x202E, 0x2060...0x206F,
            0xFEFF, 0xFFF9...0xFFFB, 0xE0000...0xE007F:
            return true
        default:
            return false
        }
    }

    private static func trim(_ scalars: inout [Unicode.Scalar]) {
        while let last = scalars.last, last == " " || last == "." {
            scalars.removeLast()
        }
        let lead = scalars.prefix(while: { $0 == " " || $0 == "." }).count
        scalars.removeFirst(lead)
    }
}

extension String {
    /// Strict UTF-8 decoding (no replacement characters). Nil when the bytes are not valid UTF-8.
    init?(validatingUTF8Bytes bytes: [UInt8]) {
        var decoder = UTF8()
        var iterator = bytes.makeIterator()
        var scalars = String.UnicodeScalarView()
        decoding: while true {
            switch decoder.decode(&iterator) {
            case .scalarValue(let scalar): scalars.append(scalar)
            case .emptyInput: break decoding
            case .error: return nil
            }
        }
        self = String(scalars)
    }
}

/// Why a transfer that collected enough frames still could not be turned into a file.
public enum TransferError: Error, Equatable, Sendable {
    case blobChecksumMismatch
    case envelopeMalformed
    case envelopeVersionUnsupported(UInt8)
    case contentTooLarge(declared: Int, limit: Int)
    case decompressionFailed
    case contentLengthMismatch
    case contentChecksumMismatch
}

extension TransferError: CustomStringConvertible {
    public var description: String {
        switch self {
        case .blobChecksumMismatch: return "The received data failed its checksum."
        case .envelopeMalformed: return "The received data is not a valid AGQR transfer."
        case .envelopeVersionUnsupported(let version): return "This transfer uses a newer format (envelope version \(version))."
        case .contentTooLarge(let declared, let limit): return "The file is \(declared) bytes; this app accepts at most \(limit)."
        case .decompressionFailed: return "The received data could not be decompressed."
        case .contentLengthMismatch: return "The received file has the wrong length."
        case .contentChecksumMismatch: return "The received file failed its SHA-256 check."
        }
    }
}

/// The envelope wraps the user's content with what the receiver needs to rebuild a file and to prove
/// it arrived intact. The envelope bytes ("the blob") are what the fountain code transfers.
///
///     offset  size  field
///     0       1     envelope version   1
///     1       1     flags              bit 0: content is raw DEFLATE (RFC 1951); other bits MUST be 0
///     2       4     original length    of the content before compression, big-endian, at most 64 MiB
///     6       32    SHA-256            of the ORIGINAL content
///     38      1     n                  file-name length in bytes (0...255)
///     39      n     file name          UTF-8, no path
///     39+n    1     m                  media-type length in bytes (0...255)
///     40+n    m     media type         printable ASCII; a hint only
///     40+n+m  ...   content            to the end of the blob (compressed if flag bit 0 is set)
public enum Envelope {
    public static let version: UInt8 = 1
    public static let flagDeflate: UInt8 = 0x01
    public static let fixedLength = 40
    /// Protocol limit on the original (decompressed) content: 64 MiB.
    public static let maxContentLength = 64 * 1024 * 1024

    /// Parses and verifies a blob. `maxContentLength` bounds the decompressed size (the protocol
    /// limit applies as well).
    public static func parse(_ blob: [UInt8], maxContentLength: Int = Envelope.maxContentLength) throws -> ReceivedFile {
        guard blob.count >= fixedLength else { throw TransferError.envelopeMalformed }
        guard blob[0] == version else { throw TransferError.envelopeVersionUnsupported(blob[0]) }
        let flags = blob[1]
        guard flags & ~flagDeflate == 0 else { throw TransferError.envelopeMalformed }
        let originalLength = Int(Frame.readU32(blob, 2))
        let limit = min(maxContentLength, Envelope.maxContentLength)
        guard originalLength <= limit else {
            throw TransferError.contentTooLarge(declared: originalLength, limit: limit)
        }
        let digest = Array(blob[6..<38])

        var offset = 38
        let nameLength = Int(blob[offset])
        offset += 1
        guard blob.count - offset >= nameLength + 1 else { throw TransferError.envelopeMalformed }
        let name = String(validatingUTF8Bytes: Array(blob[offset..<(offset + nameLength)])) ?? ""
        offset += nameLength
        let mediaTypeLength = Int(blob[offset])
        offset += 1
        guard blob.count - offset >= mediaTypeLength else { throw TransferError.envelopeMalformed }
        let mediaTypeBytes = blob[offset..<(offset + mediaTypeLength)]
        let mediaType = mediaTypeBytes.allSatisfy({ $0 >= 0x20 && $0 <= 0x7E }) ? String(decoding: mediaTypeBytes, as: UTF8.self) : ""
        offset += mediaTypeLength

        let isCompressed = flags & flagDeflate != 0
        let content: [UInt8]
        if isCompressed {
            // a compressed body is only legal when it is shorter than what it expands to
            guard blob.count - offset < originalLength else { throw TransferError.envelopeMalformed }
            do {
                content = try Inflate.inflate(Array(blob[offset...]), maxOutput: originalLength)
            } catch {
                throw TransferError.decompressionFailed
            }
        } else {
            content = Array(blob[offset...])
        }
        guard content.count == originalLength else { throw TransferError.contentLengthMismatch }
        guard SHA256.hash(content) == digest else { throw TransferError.contentChecksumMismatch }
        return ReceivedFile(name: name, mediaType: mediaType, content: content, sha256: digest, wasCompressed: isCompressed)
    }

    /// Builds a blob. `deflated` (the raw-DEFLATE form of `content`) is used only when it is shorter.
    public static func build(content: [UInt8], name: String = "", mediaType: String = "", deflated: [UInt8]? = nil) -> [UInt8] {
        let nameBytes = Array(name.utf8.prefix(255))
        let mediaTypeBytes = Array(mediaType.utf8.prefix(255))
        var useDeflated = false
        if let deflated, deflated.count < content.count { useDeflated = true }
        var blob = [UInt8]()
        blob.append(version)
        blob.append(useDeflated ? flagDeflate : 0)
        Frame.appendU32(&blob, UInt32(truncatingIfNeeded: content.count))
        blob.append(contentsOf: SHA256.hash(content))
        blob.append(UInt8(nameBytes.count))
        blob.append(contentsOf: nameBytes)
        blob.append(UInt8(mediaTypeBytes.count))
        blob.append(contentsOf: mediaTypeBytes)
        blob.append(contentsOf: useDeflated ? (deflated ?? []) : content)
        return blob
    }
}
