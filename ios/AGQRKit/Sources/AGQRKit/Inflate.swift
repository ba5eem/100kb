/// A small raw-DEFLATE (RFC 1951) decoder, after Mark Adler's `puff`.
///
/// The sender compresses with the browser's `CompressionStream("deflate-raw")` when that makes the
/// transfer shorter. Decoding here in plain Swift keeps the whole receive path inside code that the
/// Linux test suite exercises, and gives a hard output limit (no decompression bombs).
public enum Inflate {
    public enum Failure: Error, Equatable {
        case truncated
        case invalidBlockType
        case invalidStoredBlock
        case invalidCodeLengths
        case invalidSymbol
        case invalidDistance
        case outputLimitExceeded
        case trailingData
    }

    /// Decodes `input`, which must be exactly one DEFLATE stream, and returns the uncompressed bytes.
    /// Bytes after the end of the stream are an error (`.trailingData`).
    /// - Parameter maxOutput: decoding stops with `.outputLimitExceeded` rather than produce more than this.
    public static func inflate(_ input: [UInt8], maxOutput: Int) throws -> [UInt8] {
        var state = State(input: input, maxOutput: max(0, maxOutput))
        var isLast = false
        repeat {
            isLast = try state.bits(1) == 1
            switch try state.bits(2) {
            case 0: try state.storedBlock()
            case 1: try state.codedBlock(lengthCode: Tables.fixedLength, distanceCode: Tables.fixedDistance)
            case 2: try state.dynamicBlock()
            default: throw Failure.invalidBlockType
            }
        } while !isLast
        // bytes are fetched one at a time and only when needed, so `position` is exactly what the stream used
        guard state.position == input.count else { throw Failure.trailingData }
        return state.output
    }

    // MARK: - Canonical Huffman code

    struct Huffman {
        /// count[n] = number of symbols whose code is n bits long.
        var count = [Int](repeating: 0, count: 16)
        /// Symbols ordered by code.
        var symbol: [Int] = []
        /// 0 for a complete code, positive when some bit patterns are unused, negative when over-subscribed.
        var remaining = 0

        init(lengths: ArraySlice<Int>) {
            for length in lengths {
                count[length] += 1
            }
            var left = 1
            for n in 1...15 {
                left <<= 1
                left -= count[n]
                if left < 0 { break }
            }
            remaining = left
            guard left >= 0 else { return }
            var offsets = [Int](repeating: 0, count: 16)
            for n in 1..<15 {
                offsets[n + 1] = offsets[n] + count[n]
            }
            symbol = [Int](repeating: 0, count: lengths.count)
            for (index, length) in lengths.enumerated() where length != 0 {
                symbol[offsets[length]] = index
                offsets[length] += 1
            }
        }
    }

    enum Tables {
        static let lengthBase = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258]
        static let lengthExtra = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0]
        static let distanceBase = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577]
        static let distanceExtra = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13]
        static let codeLengthOrder = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15]

        static let fixedLength: Huffman = {
            var lengths = [Int](repeating: 8, count: 288)
            for i in 144..<256 { lengths[i] = 9 }
            for i in 256..<280 { lengths[i] = 7 }
            return Huffman(lengths: lengths[...])
        }()

        static let fixedDistance = Huffman(lengths: [Int](repeating: 5, count: 30)[...])
    }

    // MARK: - Decoder state

    struct State {
        let input: [UInt8]
        let maxOutput: Int
        var position = 0
        var bitBuffer: UInt32 = 0
        var bitCount = 0
        var output: [UInt8] = []

        init(input: [UInt8], maxOutput: Int) {
            self.input = input
            self.maxOutput = maxOutput
        }

        /// Reads `need` bits (0...16), least significant bit first.
        mutating func bits(_ need: Int) throws -> Int {
            var value = bitBuffer
            while bitCount < need {
                guard position < input.count else { throw Failure.truncated }
                value |= UInt32(input[position]) << UInt32(bitCount)
                position += 1
                bitCount += 8
            }
            bitBuffer = value >> UInt32(need)
            bitCount -= need
            return Int(value & ((UInt32(1) << UInt32(need)) - 1))
        }

        mutating func decode(_ code: Huffman) throws -> Int {
            var bitsSoFar = 0
            var first = 0
            var index = 0
            for length in 1...15 {
                bitsSoFar |= try bits(1)
                let count = code.count[length]
                if bitsSoFar - count < first {
                    return code.symbol[index + (bitsSoFar - first)]
                }
                index += count
                first += count
                first <<= 1
                bitsSoFar <<= 1
            }
            throw Failure.invalidSymbol
        }

        mutating func emit(_ byte: UInt8) throws {
            guard output.count < maxOutput else { throw Failure.outputLimitExceeded }
            output.append(byte)
        }

        mutating func storedBlock() throws {
            bitBuffer = 0
            bitCount = 0
            guard input.count - position >= 4 else { throw Failure.truncated }
            let length = Int(input[position]) | Int(input[position + 1]) << 8
            let check = Int(input[position + 2]) | Int(input[position + 3]) << 8
            guard length == (~check & 0xFFFF) else { throw Failure.invalidStoredBlock }
            position += 4
            guard input.count - position >= length else { throw Failure.truncated }
            guard maxOutput - output.count >= length else { throw Failure.outputLimitExceeded }
            output.append(contentsOf: input[position..<(position + length)])
            position += length
        }

        mutating func codedBlock(lengthCode: Huffman, distanceCode: Huffman) throws {
            while true {
                let symbol = try decode(lengthCode)
                if symbol < 256 {
                    try emit(UInt8(symbol))
                    continue
                }
                if symbol == 256 { return }
                let lengthIndex = symbol - 257
                guard lengthIndex < Tables.lengthBase.count else { throw Failure.invalidSymbol }
                let length = Tables.lengthBase[lengthIndex] + (try bits(Tables.lengthExtra[lengthIndex]))
                let distanceIndex = try decode(distanceCode)
                guard distanceIndex < Tables.distanceBase.count else { throw Failure.invalidSymbol }
                let distance = Tables.distanceBase[distanceIndex] + (try bits(Tables.distanceExtra[distanceIndex]))
                guard distance <= output.count else { throw Failure.invalidDistance }
                guard maxOutput - output.count >= length else { throw Failure.outputLimitExceeded }
                var source = output.count - distance
                for _ in 0..<length {
                    output.append(output[source])
                    source += 1
                }
            }
        }

        mutating func dynamicBlock() throws {
            let literalCount = try bits(5) + 257
            let distanceCount = try bits(5) + 1
            let codeLengthCount = try bits(4) + 4
            guard literalCount <= 286, distanceCount <= 30 else { throw Failure.invalidCodeLengths }

            var codeLengthLengths = [Int](repeating: 0, count: 19)
            for i in 0..<codeLengthCount {
                codeLengthLengths[Tables.codeLengthOrder[i]] = try bits(3)
            }
            let codeLengthCode = Huffman(lengths: codeLengthLengths[...])
            guard codeLengthCode.remaining == 0 else { throw Failure.invalidCodeLengths }

            var lengths = [Int](repeating: 0, count: literalCount + distanceCount)
            var index = 0
            while index < lengths.count {
                let symbol = try decode(codeLengthCode)
                if symbol < 16 {
                    lengths[index] = symbol
                    index += 1
                    continue
                }
                var previous = 0
                var repeatCount = 0
                switch symbol {
                case 16:
                    guard index > 0 else { throw Failure.invalidCodeLengths }
                    previous = lengths[index - 1]
                    repeatCount = 3 + (try bits(2))
                case 17:
                    repeatCount = 3 + (try bits(3))
                default:
                    repeatCount = 11 + (try bits(7))
                }
                guard index + repeatCount <= lengths.count else { throw Failure.invalidCodeLengths }
                for _ in 0..<repeatCount {
                    lengths[index] = previous
                    index += 1
                }
            }
            guard lengths[256] != 0 else { throw Failure.invalidCodeLengths } // no end-of-block code

            // An incomplete code is only legal when it consists of a single one-bit code.
            let lengthCode = Huffman(lengths: lengths[0..<literalCount])
            guard lengthCode.remaining == 0 || (lengthCode.remaining > 0 && literalCount == lengthCode.count[0] + lengthCode.count[1]) else {
                throw Failure.invalidCodeLengths
            }
            let distanceCode = Huffman(lengths: lengths[literalCount...])
            guard distanceCode.remaining == 0 || (distanceCode.remaining > 0 && distanceCount == distanceCode.count[0] + distanceCode.count[1]) else {
                throw Failure.invalidCodeLengths
            }
            try codedBlock(lengthCode: lengthCode, distanceCode: distanceCode)
        }
    }
}
