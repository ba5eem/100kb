import XCTest

@testable import AGQRKit

final class InflateTests: XCTestCase {
    let cases = Vectors.shared.inflate

    func testDecodesEveryReferenceStream() throws {
        XCTAssertGreaterThanOrEqual(cases.count, 12)
        for item in cases {
            let output = try Inflate.inflate(hexBytes(item.deflatedHex), maxOutput: item.length)
            XCTAssertEqual(output.count, item.length, item.name)
            XCTAssertEqual(SHA256.hash(output).hexString, item.sha256, item.name)
        }
    }

    func testOutputLimitIsEnforced() {
        for item in cases where item.length > 0 {
            XCTAssertThrowsError(try Inflate.inflate(hexBytes(item.deflatedHex), maxOutput: item.length - 1), item.name) { error in
                XCTAssertEqual(error as? Inflate.Failure, .outputLimitExceeded, item.name)
            }
            XCTAssertThrowsError(try Inflate.inflate(hexBytes(item.deflatedHex), maxOutput: 0), item.name)
        }
    }

    func testTruncatedStreamsThrowInsteadOfTrapping() {
        for item in cases {
            let stream = hexBytes(item.deflatedHex)
            let step = max(1, stream.count / 97)
            for length in stride(from: 0, to: stream.count, by: step) {
                XCTAssertThrowsError(try Inflate.inflate(Array(stream.prefix(length)), maxOutput: item.length), "\(item.name) cut at \(length)")
            }
        }
    }

    func testCorruptedStreamsNeverTrap() {
        var random = TestRandom(seed: 3)
        var decoded = 0
        var rejected = 0
        for item in cases {
            let stream = hexBytes(item.deflatedHex)
            guard !stream.isEmpty else { continue }
            for _ in 0..<150 {
                var damaged = stream
                for _ in 0...random.below(3) {
                    damaged[random.below(damaged.count)] ^= UInt8(1) << UInt8(random.below(8))
                }
                if (try? Inflate.inflate(damaged, maxOutput: item.length + 1000)) != nil {
                    decoded += 1
                } else {
                    rejected += 1
                }
            }
        }
        XCTAssertGreaterThan(rejected, 0)
        XCTAssertGreaterThan(decoded + rejected, 1000)
    }

    func testRandomGarbageNeverTraps() {
        var random = TestRandom(seed: 4)
        for _ in 0..<5000 {
            let garbage = random.bytes(random.below(64))
            _ = try? Inflate.inflate(garbage, maxOutput: 100_000)
        }
        // Streams that start like a dynamic block exercise the code-length tables hardest.
        for _ in 0..<5000 {
            var garbage = random.bytes(8 + random.below(120))
            garbage[0] = (garbage[0] & 0xF8) | 0x05 // final block, dynamic Huffman
            _ = try? Inflate.inflate(garbage, maxOutput: 100_000)
        }
    }

    func testRejectsReservedBlockType() {
        XCTAssertThrowsError(try Inflate.inflate([0x07], maxOutput: 10)) { error in
            XCTAssertEqual(error as? Inflate.Failure, .invalidBlockType)
        }
        XCTAssertThrowsError(try Inflate.inflate([], maxOutput: 10)) { error in
            XCTAssertEqual(error as? Inflate.Failure, .truncated)
        }
    }

    func testRejectsStoredBlockWithBadLengthCheck() {
        // final stored block, LEN = 1, NLEN should be 0xFFFE
        XCTAssertEqual(try Inflate.inflate([0x01, 0x01, 0x00, 0xFE, 0xFF, 0x41], maxOutput: 10), [0x41])
        XCTAssertThrowsError(try Inflate.inflate([0x01, 0x01, 0x00, 0xFF, 0xFF, 0x41], maxOutput: 10)) { error in
            XCTAssertEqual(error as? Inflate.Failure, .invalidStoredBlock)
        }
    }

    func testRejectsDistanceBeforeStartOfOutput() {
        // Fixed-code block: literal 'a' is missing, first symbol is a length/distance pair -> nothing to copy from.
        // bits: BFINAL=1, BTYPE=01, then length symbol 257 (0000001), distance symbol 0 (00000), end of block.
        XCTAssertThrowsError(try Inflate.inflate([0x03, 0x02, 0x00, 0x00], maxOutput: 100)) { error in
            XCTAssertEqual(error as? Inflate.Failure, .invalidDistance)
        }
    }
}
