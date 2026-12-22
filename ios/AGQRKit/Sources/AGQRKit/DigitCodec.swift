/// Bytes <-> decimal digits.
///
/// Every AGQR frame is one numeric-mode QR segment, so what the camera pipeline hands over is a plain
/// string of ASCII digits. Each full group of 7 bytes is written as 17 digits (the big-endian value,
/// left padded with zeros); a final group of 1...6 bytes uses 3, 5, 8, 10, 13 or 15 digits. Those tail
/// lengths are all different and all shorter than 17, so the digit count alone fixes the byte count.
public enum DigitCodec {
    public static let groupBytes = 7
    public static let groupDigits = 17
    /// Digits used by a tail of r bytes, indexed by r.
    public static let tailDigits = [0, 3, 5, 8, 10, 13, 15]
    /// The longest numeric string one QR code can hold (version 40, level L).
    public static let maxDigits = 7089

    /// Number of digits that encode `byteCount` bytes.
    public static func digitCount(forByteCount byteCount: Int) -> Int {
        (byteCount / groupBytes) * groupDigits + tailDigits[byteCount % groupBytes]
    }

    /// Largest byte count whose encoding fits in `digitCapacity` digits.
    public static func byteCount(forDigitCapacity digitCapacity: Int) -> Int {
        guard digitCapacity > 0 else { return 0 }
        let groups = digitCapacity / groupDigits
        let spare = digitCapacity - groups * groupDigits
        var tail = 0
        for r in 1..<tailDigits.count where tailDigits[r] <= spare {
            tail = r
        }
        return groups * groupBytes + tail
    }

    public static func encode(_ bytes: [UInt8]) -> String {
        var out = [UInt8]()
        out.reserveCapacity(digitCount(forByteCount: bytes.count))
        var index = 0
        while index < bytes.count {
            let size = min(groupBytes, bytes.count - index)
            var value: UInt64 = 0
            for i in 0..<size {
                value = value << 8 | UInt64(bytes[index + i])
            }
            let width = size == groupBytes ? groupDigits : tailDigits[size]
            var group = [UInt8](repeating: 0x30, count: width)
            var position = width - 1
            while value > 0 {
                group[position] = 0x30 + UInt8(value % 10)
                value /= 10
                position -= 1
            }
            out.append(contentsOf: group)
            index += size
        }
        return String(decoding: out, as: UTF8.self)
    }

    /// Returns nil when `digits` is not something `encode` could have produced. Never traps.
    public static func decode(_ digits: String) -> [UInt8]? {
        let length = digits.utf8.count
        guard length >= 1, length <= maxDigits else { return nil }
        let ascii = Array(digits.utf8)
        let full = ascii.count / groupDigits
        let spare = ascii.count - full * groupDigits
        guard let tail = tailDigits.firstIndex(of: spare) else { return nil }

        var out = [UInt8]()
        out.reserveCapacity(full * groupBytes + tail)
        var index = 0
        while index < ascii.count {
            let isFull = index < full * groupDigits
            let width = isFull ? groupDigits : spare
            let size = isFull ? groupBytes : tail
            var value: UInt64 = 0 // 17 digits stay below 10^17 < 2^64, so this cannot overflow
            for i in 0..<width {
                let c = ascii[index + i]
                guard c >= 0x30, c <= 0x39 else { return nil }
                value = value * 10 + UInt64(c - 0x30)
            }
            guard value >> UInt64(8 * size) == 0 else { return nil }
            for i in stride(from: size - 1, through: 0, by: -1) {
                out.append(UInt8(truncatingIfNeeded: value >> UInt64(8 * i)))
            }
            index += width
        }
        return out
    }
}
