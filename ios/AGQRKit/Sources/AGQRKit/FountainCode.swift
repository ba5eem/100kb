/// The fountain code: a dense random linear code over GF(2) with a systematic first pass.
///
/// The blob is cut into K source blocks of B bytes. Frame number `sequence` carries
///   * sequence <  K : source block `sequence` itself
///   * sequence >= K : the XOR of a pseudo-random half of the source blocks (see `Coefficients`)
/// Any K linearly independent frames, in any order, are enough to solve for the blocks.

/// Receiving side: Gaussian elimination over GF(2), one frame at a time.
public struct FountainDecoder {
    public let blockCount: Int
    public let blockSize: Int
    public private(set) var rank = 0

    private let coefficientWordCount: Int
    private let dataWordCount: Int
    /// rows[p] is a stored equation whose lowest set coefficient bit is p.
    private var rows: [Row?]

    private struct Row {
        var coefficients: [UInt32]
        var data: [UInt64] // the payload, zero padded to whole 64-bit words so rows XOR quickly
    }

    public var isComplete: Bool { rank == blockCount }

    public init(blockCount: Int, blockSize: Int) {
        precondition(blockCount >= 1 && blockCount <= Frame.maxBlockCount, "block count out of range")
        precondition(blockSize >= 1, "block size out of range")
        self.blockCount = blockCount
        self.blockSize = blockSize
        coefficientWordCount = Coefficients.wordCount(forBlockCount: blockCount)
        dataWordCount = (blockSize + 7) / 8
        rows = [Row?](repeating: nil, count: blockCount)
    }

    /// Adds one frame. Returns true when it increased the rank, false when it carried nothing new
    /// (or when its payload has the wrong length, or decoding is already complete).
    @discardableResult
    public mutating func add(sequence: UInt32, payload: [UInt8]) -> Bool {
        guard payload.count == blockSize, !isComplete else { return false }
        var coefficients = Coefficients.frame(sequence: sequence, blockCount: blockCount)
        var data = [UInt64](repeating: 0, count: dataWordCount)
        data.withUnsafeMutableBytes { $0.copyBytes(from: payload) }

        for word in 0..<coefficientWordCount {
            while coefficients[word] != 0 {
                let pivot = word * 32 + coefficients[word].trailingZeroBitCount
                guard let row = rows[pivot] else {
                    rows[pivot] = Row(coefficients: coefficients, data: data)
                    rank += 1
                    return true
                }
                for j in word..<coefficientWordCount {
                    coefficients[j] ^= row.coefficients[j]
                }
                for j in 0..<dataWordCount {
                    data[j] ^= row.data[j]
                }
            }
        }
        return false
    }

    /// Back-substitutes and returns the first `byteCount` recovered bytes, or nil until `isComplete`.
    public mutating func solve(byteCount: Int) -> [UInt8]? {
        guard isComplete, byteCount >= 0, byteCount <= blockCount * blockSize else { return nil }
        for pivot in stride(from: blockCount - 1, through: 0, by: -1) {
            guard var row = rows[pivot] else { return nil }
            let pivotWord = pivot >> 5
            let pivotBit = UInt32(1) << UInt32(pivot & 31)
            for word in pivotWord..<coefficientWordCount {
                var bits = row.coefficients[word]
                if word == pivotWord { bits &= ~pivotBit }
                while bits != 0 {
                    let other = word * 32 + bits.trailingZeroBitCount
                    bits &= bits &- 1
                    // rows above `pivot` were finished earlier in this loop: each is exactly one source block
                    guard let solved = rows[other] else { return nil }
                    for j in 0..<dataWordCount {
                        row.data[j] ^= solved.data[j]
                    }
                }
                row.coefficients[word] = word == pivotWord ? pivotBit : 0
            }
            rows[pivot] = row
        }

        var out = [UInt8]()
        out.reserveCapacity(blockCount * blockSize)
        for pivot in 0..<blockCount {
            guard let row = rows[pivot] else { return nil }
            row.data.withUnsafeBytes { out.append(contentsOf: $0.prefix(blockSize)) }
        }
        out.removeLast(out.count - byteCount)
        return out
    }
}

/// Sending side. The iOS app only receives; this exists so the Swift implementation can be checked
/// against the JavaScript sender frame for frame, and for the `agqr` command-line tool.
public struct FountainEncoder {
    public let blobLength: Int
    public let blockSize: Int
    public let blockCount: Int
    private let blocks: [[UInt8]]

    /// Returns nil when the blob is empty or would need more than `Frame.maxBlockCount` blocks.
    public init?(blob: [UInt8], blockSize: Int) {
        guard !blob.isEmpty, blockSize >= 1 else { return nil }
        let count = Frame.blockCount(blobLength: blob.count, blockSize: blockSize)
        guard count <= Frame.maxBlockCount else { return nil }
        blobLength = blob.count
        self.blockSize = blockSize
        blockCount = count
        var built = [[UInt8]]()
        built.reserveCapacity(count)
        for index in 0..<count {
            var block = Array(blob[(index * blockSize)..<min(blob.count, (index + 1) * blockSize)])
            block.append(contentsOf: [UInt8](repeating: 0, count: blockSize - block.count))
            built.append(block)
        }
        blocks = built
    }

    public func payload(sequence: UInt32) -> [UInt8] {
        if UInt64(sequence) < UInt64(blockCount) { return blocks[Int(sequence)] }
        let coefficients = Coefficients.coded(sequence: sequence, blockCount: blockCount)
        var out = [UInt8](repeating: 0, count: blockSize)
        for index in 0..<blockCount where coefficients[index >> 5] >> UInt32(index & 31) & 1 == 1 {
            let block = blocks[index]
            for j in 0..<blockSize {
                out[j] ^= block[j]
            }
        }
        return out
    }
}
