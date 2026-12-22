/// Which source blocks are XORed into a coded frame.
///
/// For frame number `sequence >= blockCount` the sender picks a pseudo-random half of the blocks. The
/// generator is deliberately NOT linear over GF(2): with an xorshift / LFSR style generator every
/// output bit is an XOR of seed bits, so the vectors of all frames together would span at most 32
/// dimensions and a transfer with more than 32 blocks could never complete. Multiplication breaks
/// that, so every word comes out of a multiply-based mixer, and it is counter based: each word is a
/// hash of (sequence, blockCount, word index) with no state carried from frame to frame.
///
/// All arithmetic is wrapping unsigned 32-bit, bit-for-bit identical to sender/src/core/coefficients.js.
public enum Coefficients {
    /// Number of 32-bit words needed for `blockCount` bits.
    @inline(__always)
    public static func wordCount(forBlockCount blockCount: Int) -> Int {
        (blockCount + 31) >> 5
    }

    /// murmur3's 32-bit finalizer. `mix32(1) == 0x514E28B7`.
    @inline(__always)
    static func mix32(_ value: UInt32) -> UInt32 {
        var h = value
        h ^= h >> 16
        h = h &* 0x85EB_CA6B
        h ^= h >> 13
        h = h &* 0xC2B2_AE35
        h ^= h >> 16
        return h
    }

    /// Coefficient vector of a coded frame: bit i (word i / 32, bit i % 32, least significant first) is
    /// set when source block i is part of the XOR. Never all-zero; bits at or above `blockCount` are zero.
    public static func coded(sequence: UInt32, blockCount: Int) -> [UInt32] {
        precondition(blockCount >= 1)
        let count = wordCount(forBlockCount: blockCount)
        var words = [UInt32](repeating: 0, count: count)
        let seed = mix32(mix32(sequence ^ 0xA7C1_5EED) ^ UInt32(truncatingIfNeeded: blockCount))
        var any: UInt32 = 0
        for j in 0..<count {
            var word = mix32(seed &+ (UInt32(truncatingIfNeeded: j + 1) &* 0x9E37_79B9))
            if j == count - 1, blockCount & 31 != 0 {
                word &= (UInt32(1) << UInt32(blockCount & 31)) - 1
            }
            words[j] = word
            any |= word
        }
        if any == 0 {
            let only = Int(sequence % UInt32(blockCount))
            words[only >> 5] = UInt32(1) << UInt32(only & 31)
        }
        return words
    }

    /// Coefficient vector of any frame: the first `blockCount` frames are the source blocks themselves.
    public static func frame(sequence: UInt32, blockCount: Int) -> [UInt32] {
        if UInt64(sequence) < UInt64(blockCount) {
            var words = [UInt32](repeating: 0, count: wordCount(forBlockCount: blockCount))
            let index = Int(sequence)
            words[index >> 5] = UInt32(1) << UInt32(index & 31)
            return words
        }
        return coded(sequence: sequence, blockCount: blockCount)
    }
}
