import XCTest

@testable import AGQRKit

final class QRNumericSegmentTests: XCTestCase {
    func testDigitsComeBackFromTheReferenceEncodersCodewords() {
        let cases = Vectors.shared.qrNumericSegments
        XCTAssertGreaterThanOrEqual(cases.count, 16)
        for item in cases {
            XCTAssertEqual(
                QRNumericSegment.digits(codewords: hexBytes(item.codewordsHex), version: item.version), item.digits,
                "version \(item.version), \(item.digits.count) digits")
        }
    }

    func testTheStandardsWorkedExample() {
        // ISO/IEC 18004: "01234567" in a version 1 symbol
        XCTAssertEqual(QRNumericSegment.digits(codewords: [0x10, 0x20, 0x0C, 0x56, 0x61, 0x80, 0xEC, 0x11, 0xEC], version: 1), "01234567")
    }

    func testEveryAGQRFrameSurvivesTheRoundTrip() {
        // frames as the sender builds them, at the versions the presets use and at both ends of each count width
        for version in [2, 9, 10, 17, 25, 26, 27, 40] {
            let tx = Transmission(blob: Envelope.build(content: lcgBytes(seed: UInt32(version), length: 9000), name: "n"), version: version)!
            for sequence in [UInt32(0), 1, UInt32(tx.blockCount), 4_000_000_000] {
                let digits = tx.digits(sequence: sequence)
                XCTAssertEqual(QRNumericSegment.digits(codewords: encode(digits, version: version), version: version), digits)
            }
        }
    }

    func testWhatIsNotAPureNumericSymbolIsRefused() {
        let good = encode("0123456789", version: 5)
        XCTAssertEqual(QRNumericSegment.digits(codewords: good, version: 5), "0123456789")
        XCTAssertNil(QRNumericSegment.digits(codewords: good, version: 0))
        XCTAssertNil(QRNumericSegment.digits(codewords: good, version: 41))
        XCTAssertNil(QRNumericSegment.digits(codewords: [], version: 5))
        XCTAssertNil(QRNumericSegment.digits(codewords: [0x00, 0x00], version: 5), "only a terminator")
        XCTAssertNil(QRNumericSegment.digits(codewords: [0x40, 0x14, 0x10], version: 5), "byte mode")
        XCTAssertNil(QRNumericSegment.digits(codewords: [0x20, 0x08, 0x00], version: 5), "alphanumeric mode")
        XCTAssertNil(QRNumericSegment.digits(codewords: [0x10, 0x00, 0x00], version: 5), "a count of zero")
        XCTAssertNil(QRNumericSegment.digits(codewords: Array(good.prefix(3)), version: 5), "cut off inside the digits")
        XCTAssertNil(QRNumericSegment.digits(codewords: [0x10], version: 5), "cut off inside the count")
        // the count says 3 digits, the group says 1000
        XCTAssertNil(QRNumericSegment.digits(codewords: [0x10, 0x0F, 0xE8, 0x00], version: 5))
        // the count says 2 digits, the group says 100; then 1 digit with the value 10
        XCTAssertNil(QRNumericSegment.digits(codewords: [0x10, 0x0B, 0x20, 0x00], version: 5))
        XCTAssertNil(QRNumericSegment.digits(codewords: [0x10, 0x06, 0x80, 0x00], version: 5))
        // read with the wrong count width, a real symbol must not produce the same digits
        XCTAssertNotEqual(QRNumericSegment.digits(codewords: encode("0123456789", version: 10), version: 5), "0123456789")
        // a numeric segment followed by a byte segment is not ours
        var mixed = BitWriter()
        mixed.put(1, 4)
        mixed.put(3, 10)
        mixed.put(123, 10)
        mixed.put(4, 4)
        mixed.put(1, 8)
        mixed.put(65, 8)
        XCTAssertNil(QRNumericSegment.digits(codewords: mixed.bytes, version: 5))
    }

    func testTwoNumericSegmentsAreJoined() {
        var writer = BitWriter()
        for part in ["0012", "3"] {
            writer.put(1, 4)
            writer.put(part.count, 10)
            putDigits(part, into: &writer)
        }
        writer.put(0, 4)
        XCTAssertEqual(QRNumericSegment.digits(codewords: writer.bytes, version: 3), "00123")
    }

    func testRandomBytesNeverCrashTheParser() {
        var seed: UInt32 = 7
        for round in 0..<3000 {
            seed = seed &* 1_664_525 &+ 1_013_904_223
            let bytes = lcgBytes(seed: seed, length: Int(seed >> 24) % 70)
            _ = QRNumericSegment.digits(codewords: bytes, version: 1 + round % 40)
        }
    }

    // MARK: a numeric-mode writer, independent of the parser

    private struct BitWriter {
        var bytes: [UInt8] = []
        var count = 0

        mutating func put(_ value: Int, _ bits: Int) {
            for shift in stride(from: bits - 1, through: 0, by: -1) {
                if count % 8 == 0 { bytes.append(0) }
                if (value >> shift) & 1 == 1 { bytes[count / 8] |= UInt8(0x80 >> (count % 8)) }
                count += 1
            }
        }
    }

    private func putDigits(_ digits: String, into writer: inout BitWriter) {
        let values = digits.utf8.map { Int($0) - 48 }
        var index = 0
        while index < values.count {
            let group = min(3, values.count - index)
            let value = values[index..<(index + group)].reduce(0) { $0 * 10 + $1 }
            writer.put(value, group == 3 ? 10 : (group == 2 ? 7 : 4))
            index += group
        }
    }

    private func encode(_ digits: String, version: Int) -> [UInt8] {
        var writer = BitWriter()
        writer.put(1, 4)
        writer.put(digits.utf8.count, version <= 9 ? 10 : (version <= 26 ? 12 : 14))
        putDigits(digits, into: &writer)
        writer.put(0, 4)
        var bytes = writer.bytes
        for index in 0..<5 { bytes.append(index % 2 == 0 ? 0xEC : 0x11) }
        return bytes
    }
}
