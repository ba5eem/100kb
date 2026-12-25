import AGQRKit
import CLux
import XCTest
@testable import Lux

final class ReaderTests: XCTestCase {
    private let reader = LuxReader.shared

    override func setUp() {
        reader.reset()
    }

    private struct Vector: Decodable {
        let `class`: Int
        let bytes: Int
        let payload: String
        let picture: String
    }

    func testThePicturesAreTheOnesThatWereAgreedOn() throws {
        let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../test/vectors.json")
        let vectors = try JSONDecoder().decode([Vector].self, from: Data(contentsOf: file))
        XCTAssertEqual(vectors.map(\.bytes), classSizes)
        for vector in vectors {
            let payload = testPayload(vector.class)
            XCTAssertEqual(SHA256.hash(payload).hexString, vector.payload, "payload of class \(vector.class)")
            XCTAssertEqual(SHA256.hash(drawPicture(vector.class, payload)).hexString, vector.picture, "picture of class \(vector.class)")
        }
    }

    private func assertRead(_ classIndex: Int, _ what: String, line: UInt = #line) {
        XCTAssertTrue(reader.isTimeToSolve, what, line: line)
        XCTAssertNil(reader.payload, what, line: line)
        XCTAssertTrue(reader.solve(), what, line: line)
        XCTAssertEqual(reader.info.classIndex, classIndex, what, line: line)
        XCTAssertTrue(reader.payload == testPayload(classIndex), what, line: line)
    }

    /// Every class, as a screenshot in two sizes and as a camera frame in each of the ways they are coded.
    func testEveryClassComesBackOutOfAPerfectPhoto() {
        let variants: [(TestPhoto.Layout, bt601: Bool, limited: Bool)] = [
            (.nv12, false, false), (.i420, false, false), (.nv12, true, false), (.i420, false, true), (.nv12, true, true), (.i420, true, false),
        ]
        for classIndex in classSizes.indices {
            for (scale, background) in [(1, [30, 30, 34]), (3, [255, 255, 255])] as [(Int, [UInt8])] {
                let photo = TestPhoto(classIndex, scale: scale, background: background)
                reader.reset()
                XCTAssertEqual(reader.add(rgba: photo.rgba, width: photo.width, height: photo.height), .added)
                assertRead(classIndex, "class \(classIndex), \(scale) pixels per module")
                XCTAssertEqual(reader.info.scale, Double(scale), accuracy: 0.02)
            }
            let (layout, bt601, limited) = variants[classIndex]
            let photo = TestPhoto(classIndex, scale: 3)
            reader.reset()
            XCTAssertEqual(photo.withPlanes(layout, bt601: bt601, limited: limited, padding: 20) { reader.add($0) }, .added)
            assertRead(classIndex, "class \(classIndex), \(layout), BT.601 \(bt601), limited \(limited)")
        }
    }

    func testOnlyAPartOfAFrameIsReadAndItsCornersAreGivenForTheWholeFrame() throws {
        let photo = TestPhoto(5, scale: 3, margin: 200)
        let area = PhotoArea(x: 180, y: 160, width: 1200, height: 1220)
        photo.withPlanes(.nv12) { planes in
            XCTAssertEqual(reader.add(planes, area: area), .added)
            assertRead(5, "from a part")
            // The middles of the corner marks lie 9 modules inside the picture.
            let first = 200 + 9 * 3.0, last = 200 + 371 * 3.0
            let expected = [(first, first), (last, first), (last, last), (first, last)]
            for (corner, place) in zip(reader.info.corners, expected) {
                XCTAssertEqual(corner.x, place.0, accuracy: 1)
                XCTAssertEqual(corner.y, place.1, accuracy: 1)
            }
            XCTAssertEqual(reader.info.corners.count, 4)

            reader.reset()
            let copy = planes.copy(of: area)
            XCTAssertEqual(copy.map { [$0.width, $0.height, $0.bytes.count] }, [1200, 1220, 1200 * 1220 * 3 / 2])
            XCTAssertEqual(copy.map { reader.add($0) }, .added)
            assertRead(5, "from a copy of a part")
        }
        // I420 is copied as NV12, so both give the same bytes.
        let copies = [TestPhoto.Layout.nv12, .i420].map { photo.withPlanes($0, padding: 6) { $0.copy(of: area) } }
        XCTAssertNotNil(copies[0])
        XCTAssertEqual(copies[0], copies[1])

        reader.reset()
        XCTAssertEqual(reader.add(rgba: photo.rgba, width: photo.width, height: photo.height, area: area), .added)
        assertRead(5, "from a part of a screenshot")
        XCTAssertEqual(reader.info.corners.first.map(\.x) ?? 0, 227, accuracy: 1)
    }

    func testNothingIsFoundWhereThereIsNothing() {
        for value in [0, 128, 255] as [UInt8] {
            XCTAssertEqual(reader.add(rgba: [UInt8](repeating: value, count: 800 * 600 * 4), width: 800, height: 600), .nothing)
        }
        XCTAssertEqual(reader.info.corners, [])
        XCTAssertFalse(reader.isTimeToSolve)
        XCTAssertFalse(reader.solve())
        XCTAssertNil(reader.payload)
    }

    /// A wrong size must not make the core read memory that is not there.
    func testPhotosWithImpossibleSizesAreRefused() {
        let bytes = [UInt8](repeating: 0, count: 100 * 100 * 4)
        for (width, height) in [(100, 101), (101, 100), (0, 100), (100, 0), (-100, 100), (39, 39), (2500, 4)] {
            XCTAssertEqual(reader.add(rgba: bytes, width: width, height: height), .nothing, "\(width) x \(height)")
        }
        XCTAssertEqual(reader.add(rgba: bytes, width: 100, height: 100, area: PhotoArea(x: 20, y: 0, width: 90, height: 90)), .nothing)
        let coding = ColourCoding(bt601: true, limited: false)
        XCTAssertNil(StoredFrame(bytes: [UInt8](repeating: 0, count: 5999), width: 100, height: 40, coding: coding))
        XCTAssertNil(StoredFrame(bytes: [], width: 0, height: 0, coding: coding))
        XCTAssertNil(StoredFrame(bytes: [UInt8](repeating: 0, count: 6060), width: 101, height: 40, coding: coding))
        XCTAssertNotNil(StoredFrame(bytes: [UInt8](repeating: 0, count: 6000), width: 100, height: 40, coding: coding))
    }

    /// The core's tables do not hold every shape. What it says about the last photo is then about an earlier one.
    func testAPhotoTooLongForTheCoreCountsAsOneWithoutAPicture() {
        let photo = TestPhoto(5, scale: 1), long = TestPhoto(empty: 17_000, 60)
        XCTAssertEqual(reader.add(rgba: photo.rgba, width: photo.width, height: photo.height), .added)
        XCTAssertEqual(reader.info.corners.count, 4)
        XCTAssertEqual(reader.add(rgba: long.rgba, width: long.width, height: long.height), .nothing)
        XCTAssertEqual(reader.info.outcome, .nothing)
        XCTAssertEqual(reader.info.corners, [])
        assertRead(5, "after it")
    }

    /// Photos of a second picture never mix with the first: the reader starts over with them.
    func testAnotherPictureIsNotMixedIn() {
        let first = TestPhoto(4), other = TestPhoto(4, payload: testPayload(4).reversed())
        for _ in 0..<2 { XCTAssertEqual(reader.add(rgba: first.rgba, width: first.width, height: first.height), .added) }
        XCTAssertEqual(reader.info.count, 2)
        XCTAssertEqual(reader.add(rgba: other.rgba, width: other.width, height: other.height), .added)
        XCTAssertEqual(reader.info.count, 1)
        XCTAssertTrue(reader.solve())
        XCTAssertTrue(reader.payload == testPayload(4).reversed())
    }

    func testThreadsTakeTurns() {
        let photo = TestPhoto(5, scale: 1)
        DispatchQueue.concurrentPerform(iterations: 6) { index in
            if index % 3 == 0 {
                _ = reader.info
            } else {
                // Several calls in one piece: nobody else's photo gets in between.
                reader.queue.sync {
                    reader.reset()
                    XCTAssertEqual(reader.add(rgba: photo.rgba, width: photo.width, height: photo.height), .added)
                    XCTAssertTrue(reader.solve())
                    XCTAssertTrue(reader.payload == testPayload(5))
                }
            }
        }
    }
}
