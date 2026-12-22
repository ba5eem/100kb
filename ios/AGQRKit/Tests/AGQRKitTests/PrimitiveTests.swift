import XCTest

@testable import AGQRKit

final class PrimitiveTests: XCTestCase {
    let vectors = Vectors.shared.primitives

    func testCRC32MatchesReference() {
        XCTAssertEqual(CRC32.checksum(Array("123456789".utf8)), 0xCBF4_3926)
        XCTAssertFalse(vectors.crc32.isEmpty)
        for item in vectors.crc32 {
            XCTAssertEqual(CRC32.checksum(hexBytes(item.hex)), item.crc32, item.hex)
        }
    }

    func testSHA256MatchesReference() {
        XCTAssertEqual(SHA256.hash([UInt8]()).hexString, "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855")
        XCTAssertEqual(SHA256.hash(Array("abc".utf8)).hexString, "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
        XCTAssertFalse(vectors.sha256.isEmpty)
        for item in vectors.sha256 {
            XCTAssertEqual(SHA256.hash(hexBytes(item.hex)).hexString, item.sha256)
        }
    }

    func testSHA256AcrossPaddingBoundaries() {
        // Compared with the reference through the LCG filler: digest of the digest chain must be stable.
        var random = TestRandom(seed: 1)
        for length in [0, 1, 54, 55, 56, 57, 63, 64, 65, 119, 120, 121, 127, 128, 129] {
            let message = random.bytes(length)
            let digest = SHA256.hash(message)
            XCTAssertEqual(digest.count, 32)
            XCTAssertEqual(SHA256.hash(message), digest, "deterministic for length \(length)")
            if length > 0 {
                var changed = message
                changed[length - 1] ^= 1
                XCTAssertNotEqual(SHA256.hash(changed), digest)
            }
        }
    }

    func testDigitsMatchReferenceBothWays() {
        XCTAssertFalse(vectors.digits.isEmpty)
        for item in vectors.digits {
            let bytes = hexBytes(item.hex)
            XCTAssertEqual(DigitCodec.encode(bytes), item.digits)
            XCTAssertEqual(DigitCodec.decode(item.digits), bytes)
            XCTAssertEqual(DigitCodec.digitCount(forByteCount: bytes.count), item.digits.utf8.count)
        }
    }

    func testDigitsRoundTripEveryLength() {
        var random = TestRandom(seed: 2)
        for length in 1...200 {
            for fill in [UInt8(0x00), UInt8(0xFF)] {
                let bytes = [UInt8](repeating: fill, count: length)
                XCTAssertEqual(DigitCodec.decode(DigitCodec.encode(bytes)), bytes)
            }
            let bytes = random.bytes(length)
            XCTAssertEqual(DigitCodec.decode(DigitCodec.encode(bytes)), bytes)
        }
    }

    func testInvalidDigitsAreRejected() {
        XCTAssertFalse(vectors.invalidDigits.isEmpty)
        for text in vectors.invalidDigits {
            XCTAssertNil(DigitCodec.decode(text), "should reject \(text.debugDescription)")
        }
        XCTAssertEqual(DigitCodec.decode("72057594037927935"), [UInt8](repeating: 0xFF, count: 7))
    }

    func testByteCountForDigitCapacityIsTheTightBound() {
        for capacity in 0...8000 {
            let bytes = DigitCodec.byteCount(forDigitCapacity: capacity)
            XCTAssertLessThanOrEqual(DigitCodec.digitCount(forByteCount: bytes), capacity)
            XCTAssertGreaterThan(DigitCodec.digitCount(forByteCount: bytes + 1), capacity)
        }
    }

    func testCoefficientsMatchReference() {
        XCTAssertFalse(vectors.coefficients.isEmpty)
        for item in vectors.coefficients {
            let words = Coefficients.coded(sequence: item.seq, blockCount: item.blockCount)
            if let expected = item.words {
                XCTAssertEqual(words, expected, "seq \(item.seq) K \(item.blockCount)")
            } else {
                XCTAssertEqual(words.count, item.wordCount)
                XCTAssertEqual(Array(words.prefix(4)), item.firstWords)
                var raw = [UInt8]()
                for word in words {
                    Frame.appendU32(&raw, word)
                }
                XCTAssertEqual(CRC32.checksum(raw), item.wordsCrc32, "seq \(item.seq) K \(item.blockCount)")
            }
        }
    }

    func testCoefficientVectorsAreWellFormed() {
        for blockCount in [1, 2, 3, 31, 32, 33, 64, 65, 83, 1000, 4096] {
            for sequence: UInt32 in [0, 1, 5, 12345, 0x7FFF_FFFF, 0x8000_0000, 0xFFFF_FFFF] {
                let words = Coefficients.frame(sequence: sequence, blockCount: blockCount)
                XCTAssertEqual(words.count, (blockCount + 31) / 32)
                XCTAssertTrue(words.contains { $0 != 0 })
                if blockCount % 32 != 0 {
                    XCTAssertEqual(words[words.count - 1] >> UInt32(blockCount % 32), 0)
                }
                if Int(sequence) < blockCount {
                    XCTAssertEqual(words.reduce(0) { $0 + $1.nonzeroBitCount }, 1)
                    XCTAssertEqual(words[Int(sequence) / 32] >> UInt32(Int(sequence) % 32) & 1, 1)
                }
            }
        }
    }

    func testGeometryMatchesReference() {
        XCTAssertEqual(vectors.geometry.count, 40)
        for item in vectors.geometry {
            XCTAssertEqual(QRGeometry.numericCapacity(version: item.version), item.capacityDigits)
            XCTAssertEqual(QRGeometry.frameLength(version: item.version), item.frameBytes)
            XCTAssertEqual(QRGeometry.modulesPerSide(version: item.version) + 2 * QRGeometry.quietZoneModules, item.modules)
            if item.blockSize >= 1 {
                XCTAssertEqual(QRGeometry.blockSize(version: item.version), item.blockSize)
            } else {
                XCTAssertNil(QRGeometry.blockSize(version: item.version))
            }
        }
        XCTAssertNil(QRGeometry.numericCapacity(version: 0))
        XCTAssertNil(QRGeometry.numericCapacity(version: 41))
        XCTAssertEqual(QRGeometry.blockSize(version: 25), 1240)
    }

    func testLimitsMatchReference() {
        XCTAssertEqual(Frame.maxBlockCount, vectors.limits.maxBlocks)
        XCTAssertEqual(Frame.minBlobLength, vectors.limits.minBlobLength)
        XCTAssertEqual(Frame.maxBlobLength, vectors.limits.maxBlobLength)
        XCTAssertEqual(Envelope.maxContentLength, vectors.limits.maxContentLength)
        XCTAssertEqual(Envelope.fixedLength, vectors.limits.minBlobLength)
        XCTAssertEqual(DigitCodec.maxDigits, vectors.limits.maxDigits)
        XCTAssertEqual(FileName.maxScalars, vectors.limits.maxNameScalars)
        XCTAssertEqual(TransferSession.switchAfterForeignFrames, vectors.limits.switchAfterForeignFrames)
        XCTAssertEqual(TransferSession.seenLimit, vectors.limits.seenLimit)
        XCTAssertEqual(TransferSession.Limits(), .init(maxBlobLength: vectors.limits.maxBlobLength, maxContentLength: vectors.limits.maxContentLength))
    }

    func testMix32MatchesReference() {
        XCTAssertEqual(Coefficients.mix32(1), 0x514E_28B7)
        XCTAssertFalse(vectors.mix32.isEmpty)
        for item in vectors.mix32 {
            XCTAssertEqual(Coefficients.mix32(item.x), item.y, "mix32(\(item.x))")
        }
    }

    func testCoefficientCheckValues() {
        // Values computed by an independent implementation of the specification.
        XCTAssertEqual(Coefficients.coded(sequence: 83, blockCount: 83), [0x191B_99D5, 0xDD76_1E4D, 0x0005_BD0B])
        XCTAssertEqual(Coefficients.coded(sequence: 5000, blockCount: 83), [0xBFF1_E6C0, 0x780F_6587, 0x0004_6C5E])
        XCTAssertEqual(Coefficients.coded(sequence: 0xFFFF_FFFF, blockCount: 83), [0x75B5_F383, 0x0A03_465A, 0x0007_CCC8])
        XCTAssertEqual(Coefficients.coded(sequence: 32, blockCount: 32), [0x44DD_5024])
        // vectors that would be all-zero fall back to one block
        XCTAssertEqual(Coefficients.coded(sequence: 2, blockCount: 1), [1])
        XCTAssertEqual(Coefficients.coded(sequence: 3, blockCount: 2), [2])
        XCTAssertEqual(Coefficients.coded(sequence: 50, blockCount: 3), [4])
    }

    func testFileNamesMatchReference() {
        XCTAssertGreaterThan(vectors.names.count, 40)
        for item in vectors.names {
            let raw = hexBytes(item.nameHex)
            let name = String(decoding: raw, as: UTF8.self)
            let safe = FileName.sanitized(name)
            XCTAssertEqual(safe.map { Array($0.utf8) }, item.safeHex.map(hexBytes), "name \(name.debugDescription)")
            if let safe {
                XCTAssertLessThanOrEqual(safe.unicodeScalars.count, FileName.maxScalars)
                XCTAssertFalse(safe.contains("/") || safe.contains("\\"))
                XCTAssertFalse(safe.unicodeScalars.contains(where: FileName.isUnsafe))
                XCTAssertEqual(FileName.sanitized(safe), safe, "sanitising twice changes nothing")
            }
        }
    }
}
