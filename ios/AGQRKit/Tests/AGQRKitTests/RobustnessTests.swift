import XCTest

@testable import AGQRKit

/// The app feeds this code whatever any QR code in front of the camera says. Nothing here may trap,
/// hang or allocate without bound, whatever the input.
final class RobustnessTests: XCTestCase {
    func testRandomTextIsIgnored() {
        var random = TestRandom(seed: 7)
        let session = TransferSession()
        let alphabet = Array("0123456789abcXYZ:/. \n-+%\u{1F511}é")
        for _ in 0..<20_000 {
            let length = random.below(200)
            let text = String((0..<length).map { _ in alphabet[random.below(alphabet.count)] })
            XCTAssertEqual(session.ingest(text), .ignored)
        }
        for length in [1, 16, 17, 18, 20, 100, 3056, 3057, 7089, 20_000] {
            for digit in ["0", "9", "5"] {
                XCTAssertEqual(session.ingest(String(repeating: digit, count: length)), .ignored)
            }
            let digits = String((0..<length).map { _ in Character(String(random.below(10))) })
            XCTAssertEqual(session.ingest(digits), .ignored)
        }
        XCTAssertNil(session.progress)
    }

    func testEverySingleDigitErrorIsCaught() {
        let tx = Transmission(blob: Envelope.build(content: lcgBytes(seed: 8, length: 500)), version: 8)!
        let digits = Array(tx.digits(sequence: 3).utf8)
        XCTAssertNotNil(Frame(digits: String(decoding: digits, as: UTF8.self)))
        for index in digits.indices {
            var damaged = digits
            damaged[index] = 0x30 + (damaged[index] - 0x30 + 1) % 10
            XCTAssertNil(Frame(digits: String(decoding: damaged, as: UTF8.self)), "digit \(index)")
        }
    }

    /// Frames with a correct CRC but arbitrary header fields: the worst a hostile sender can show.
    func testWellFormedFramesWithHostileHeadersAreBounded() {
        var random = TestRandom(seed: 9)
        let lengths: [UInt32] = [0, 1, 2, 255, 4096, 65_535, 1 << 20, 16 * 1024 * 1024, 16 * 1024 * 1024 + 1, 0x7FFF_FFFF, 0x8000_0000, 0xFFFF_FFFF]
        let session = TransferSession()
        for _ in 0..<4000 {
            let blobLength = random.chance(0.5) ? lengths[random.below(lengths.count)] : UInt32(truncatingIfNeeded: random.next())
            let payload = random.bytes(1 + random.below(random.chance(0.9) ? 64 : 3000))
            let frame = Frame(
                sessionID: UInt32(truncatingIfNeeded: random.next()),
                blobLength: Int(blobLength),
                sequence: UInt32(truncatingIfNeeded: random.next()),
                payload: payload
            )
            let text = frame.digits
            if let parsed = Frame(digits: text) {
                XCTAssertGreaterThanOrEqual(parsed.blobLength, Frame.minBlobLength)
                XCTAssertLessThanOrEqual(parsed.blobLength, Frame.maxBlobLength)
                XCTAssertLessThanOrEqual(parsed.blockCount, Frame.maxBlockCount)
                XCTAssertEqual(parsed.payload, payload)
            }
            let event = session.ingest(text)
            if case .completed = event { session.reset() }
            if case .failed = event { session.reset() }
        }
        // a zero-length blob and an over-long block count are never accepted
        XCTAssertNil(Frame(bytes: Frame(sessionID: 1, blobLength: 0, sequence: 0, payload: [1, 2, 3]).bytes))
        XCTAssertNil(Frame(bytes: Frame(sessionID: 1, blobLength: Frame.maxBlockCount * 3 + 1, sequence: 0, payload: [1, 2, 3]).bytes))
        XCTAssertNotNil(Frame(bytes: Frame(sessionID: 1, blobLength: Frame.maxBlockCount * 3, sequence: 0, payload: [1, 2, 3]).bytes))
    }

    func testFrameParserRejectsShortAndMismatchedInput() {
        XCTAssertNil(Frame(bytes: []))
        XCTAssertNil(Frame(bytes: [UInt8](repeating: 0, count: 18)))
        let good = Frame(sessionID: 7, blobLength: 100, sequence: 2, payload: [9, 8, 7]).bytes
        XCTAssertNotNil(Frame(bytes: good))
        XCTAssertNil(Frame(bytes: Array(good.dropLast())))
        XCTAssertNil(Frame(bytes: good + [0]))
        var wrongMagic = good
        wrongMagic[0] = 0xA6
        XCTAssertNil(Frame(bytes: wrongMagic))
        var wrongVersion = good
        wrongVersion[1] = 0x20
        XCTAssertNil(Frame(bytes: wrongVersion))
        XCTAssertEqual(Frame.inspect(bytes: wrongVersion), .invalid) // the CRC no longer matches
        XCTAssertNil(Frame(bytes: Frame(sessionID: 7, blobLength: 39, sequence: 2, payload: [9, 8, 7]).bytes))
        XCTAssertNotNil(Frame(bytes: Frame(sessionID: 7, blobLength: 40, sequence: 2, payload: [9, 8, 7]).bytes))
    }

    func testFrameClassificationMatchesReference() {
        let cases = Vectors.shared.frameInspection
        XCTAssertGreaterThan(cases.count, 20)
        for item in cases {
            switch Frame.inspect(digits: item.digits) {
            case .frame(let frame):
                XCTAssertEqual(item.kind, "frame", item.name)
                XCTAssertEqual(frame.blobLength, item.blobLength, item.name)
                XCTAssertEqual(frame.blockSize, item.blockSize, item.name)
                XCTAssertEqual(frame.blockCount, item.blockCount, item.name)
                XCTAssertEqual(frame.sequence, item.seq, item.name)
                XCTAssertEqual(frame.digits, item.digits, item.name)
            case .unsupportedVersion(let version):
                XCTAssertEqual(item.kind, "unsupported", item.name)
                XCTAssertEqual(version, item.version, item.name)
            case .invalid:
                XCTAssertEqual(item.kind, "invalid", item.name)
            }
            XCTAssertEqual(Frame(digits: item.digits) != nil, item.kind == "frame", item.name)
        }
    }

    func testRejectedEnvelopesMatchReference() {
        let cases = Vectors.shared.rejectedEnvelopes
        XCTAssertGreaterThan(cases.count, 15)
        for item in cases {
            XCTAssertThrowsError(try Envelope.parse(hexBytes(item.blobHex)), item.name) { error in
                let code: String
                switch error as? TransferError {
                case .envelopeMalformed: code = "malformed"
                case .envelopeVersionUnsupported: code = "version"
                case .contentTooLarge: code = "too-large"
                case .decompressionFailed: code = "decompression"
                case .contentLengthMismatch: code = "length"
                case .contentChecksumMismatch: code = "checksum"
                default: code = "other: \(error)"
                }
                if item.error == "corrupt" {
                    XCTAssertTrue(["decompression", "length", "checksum"].contains(code), "\(item.name): \(code)")
                } else {
                    XCTAssertEqual(code, item.error, item.name)
                }
            }
        }
    }

    func testHostileEnvelopesNeverTrap() {
        var random = TestRandom(seed: 10)
        for _ in 0..<20_000 {
            var blob = random.bytes(random.below(120))
            if blob.count >= 2, random.chance(0.8) {
                blob[0] = Envelope.version
                blob[1] = random.chance(0.5) ? Envelope.flagDeflate : 0
            }
            if blob.count >= 6, random.chance(0.5) {
                blob[2] = 0
                blob[3] = 0
            }
            _ = try? Envelope.parse(blob, maxContentLength: 1 << 20)
        }
    }

    func testDecoderHandlesTheLargestBlockCount() {
        // 4096 blocks of 4 bytes: the biggest matrix the protocol allows.
        let blob = lcgBytes(seed: 11, length: Frame.maxBlockCount * 4)
        let encoder = FountainEncoder(blob: blob, blockSize: 4)!
        XCTAssertEqual(encoder.blockCount, Frame.maxBlockCount)
        XCTAssertNil(FountainEncoder(blob: blob + [0], blockSize: 4))
        var decoder = FountainDecoder(blockCount: encoder.blockCount, blockSize: 4)
        var sequence: UInt32 = 1_000_000 // coded frames only
        var used = 0
        while !decoder.isComplete {
            decoder.add(sequence: sequence, payload: encoder.payload(sequence: sequence))
            sequence += 1
            used += 1
            XCTAssertLessThan(used, Frame.maxBlockCount + 64)
            if used >= Frame.maxBlockCount + 64 { break }
        }
        XCTAssertNil(decoder.solve(byteCount: blob.count + 1))
        XCTAssertEqual(decoder.solve(byteCount: blob.count), blob)
        XCTAssertLessThanOrEqual(used, Frame.maxBlockCount + 30)
    }

    func testDecoderIgnoresWrongPayloadLength() {
        var decoder = FountainDecoder(blockCount: 3, blockSize: 5)
        XCTAssertFalse(decoder.add(sequence: 0, payload: [1, 2, 3]))
        XCTAssertEqual(decoder.rank, 0)
        XCTAssertNil(decoder.solve(byteCount: 15))
        XCTAssertTrue(decoder.add(sequence: 0, payload: [1, 2, 3, 4, 5]))
        XCTAssertEqual(decoder.rank, 1)
    }

    /// Overhead of the code itself: frames needed beyond K when nothing is lost but the receiver
    /// joins mid-stream. An ideal random binary code needs about 1.6 extra on average.
    func testCodedOverheadIsCloseToIdeal() {
        var random = TestRandom(seed: 12)
        for blockCount in [1, 2, 3, 10, 83, 300] {
            var total = 0
            var worst = 0
            let trials = 200
            for _ in 0..<trials {
                var decoder = FountainDecoder(blockCount: blockCount, blockSize: 1)
                var sequence = UInt32(truncatingIfNeeded: random.next()) | 0x1000_0000
                var used = 0
                while !decoder.isComplete {
                    decoder.add(sequence: sequence, payload: [0])
                    sequence &+= 1
                    used += 1
                }
                total += used - blockCount
                worst = max(worst, used - blockCount)
            }
            let mean = Double(total) / Double(trials)
            XCTAssertLessThan(mean, 2.6, "K=\(blockCount): mean overhead \(mean)")
            XCTAssertLessThan(worst, 30, "K=\(blockCount): worst overhead \(worst)")
        }
    }
}
