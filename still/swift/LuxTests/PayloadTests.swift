import AGQRKit
import XCTest
@testable import Lux

final class PayloadTests: XCTestCase {
    /// What a sender makes of some content. test/payload.test.mjs writes the file and checks the same.
    private struct Vector: Decodable {
        let content: Content
        let name: String
        let mime: String
        let `class`: Int
        let begins: String
        let payload: String
        let picture: String

        struct Content: Decodable {
            let bytes: Int
            let seed: UInt32
        }
    }

    func testContentIsPackedAsAgreed() throws {
        let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../test/payload.json")
        let vectors = try JSONDecoder().decode([Vector].self, from: Data(contentsOf: file))
        XCTAssertGreaterThan(vectors.count, 2)
        for vector in vectors {
            let content = testBytes(vector.content.bytes, seed: vector.content.seed)
            let payload = packed(Envelope.build(content: content, name: vector.name, mediaType: vector.mime), classIndex: vector.class)
            XCTAssertEqual(Array(payload.prefix(vector.begins.count / 2)).hexString, vector.begins)
            XCTAssertEqual(SHA256.hash(payload).hexString, vector.payload)
            XCTAssertEqual(SHA256.hash(drawPicture(vector.class, payload)).hexString, vector.picture)
            let arrived = try LuxPayload.unpack(payload)
            XCTAssertEqual(arrived.content, content)
            XCTAssertEqual(arrived.name, vector.name)
        }
    }

    func testWhatHoldsNoEnvelopeIsRefused() {
        for header in [[], [0, 0, 0], [0, 0, 0, 39], [0, 1, 255, 255], [255, 254, 0, 0]] as [[UInt8]] {
            let payload = header + [UInt8](repeating: 7, count: header.count < 4 ? 0 : 17_096)
            XCTAssertThrowsError(try LuxPayload.unpack(payload), "\(header)") { XCTAssertEqual($0 as? TransferError, .envelopeMalformed) }
        }
    }
}
