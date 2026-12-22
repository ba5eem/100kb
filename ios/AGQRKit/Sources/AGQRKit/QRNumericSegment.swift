/// Reads the digits of a QR code straight from its data codewords.
///
/// Apple's QR reader normally hands over the text of a code. Where it does not, it still reports the
/// code's data codewords after error correction (`CIQRCodeDescriptor.errorCorrectedPayload`), and
/// for a numeric code those spell the digits out directly (ISO/IEC 18004, "numeric mode"): a 4-bit
/// mode indicator `0001`, the number of digits, then 10 bits for every three digits, 7 bits for a
/// final pair, 4 bits for a final single digit.
public enum QRNumericSegment {
    /// The digits of a symbol made of numeric segments only (what an AGQR sender draws), or nil when
    /// the codewords hold anything else or are damaged.
    ///
    /// - Parameters:
    ///   - codewords: the data codewords of the symbol, error correction already applied and removed.
    ///   - version: the QR version, 1...40 (it decides how wide the digit-count field is).
    public static func digits(codewords: [UInt8], version: Int) -> String? {
        guard (1...40).contains(version) else { return nil }
        let countBits = version <= 9 ? 10 : (version <= 26 ? 12 : 14)
        var reader = BitReader(bytes: codewords)
        var text: [UInt8] = []
        while reader.remaining >= 4 {
            let mode = reader.read(4)
            if mode == 0 { break } // terminator; padding follows
            guard mode == 1, reader.remaining >= countBits else { return nil }
            var left = reader.read(countBits)
            guard left > 0 else { return nil }
            text.reserveCapacity(text.count + left)
            while left > 0 {
                let group = min(left, 3)
                let bits = group == 3 ? 10 : (group == 2 ? 7 : 4)
                guard reader.remaining >= bits else { return nil }
                let value = reader.read(bits)
                guard value < (group == 3 ? 1000 : (group == 2 ? 100 : 10)) else { return nil }
                if group == 3 { text.append(UInt8(48 + value / 100)) }
                if group >= 2 { text.append(UInt8(48 + value / 10 % 10)) }
                text.append(UInt8(48 + value % 10))
                left -= group
            }
        }
        return text.isEmpty ? nil : String(decoding: text, as: UTF8.self)
    }

    private struct BitReader {
        let bytes: [UInt8]
        var position = 0 // in bits

        init(bytes: [UInt8]) {
            self.bytes = bytes
        }

        var remaining: Int { bytes.count * 8 - position }

        /// The next `count` bits (at most 16), most significant first. The caller checks `remaining`.
        mutating func read(_ count: Int) -> Int {
            var value = 0
            for _ in 0..<count {
                let bit = (bytes[position >> 3] >> UInt8(7 - (position & 7))) & 1
                value = (value << 1) | Int(bit)
                position += 1
            }
            return value
        }
    }
}
