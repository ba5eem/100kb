import AGQRKit
import XCTest
@testable import Lux

/// Where the picture is, and what is kept of it.
final class PlaceTests: XCTestCase {
    private func square(_ x: Double, _ y: Double, _ side: Double) -> [PhotoPoint] {
        [(x, y), (x + side, y), (x + side, y + side), (x, y + side)].map { PhotoPoint(x: $0.0, y: $0.1) }
    }

    func testTheMiddleSquareIsReadUntilThePictureIsFound() {
        let middle = PhotoArea(x: 504, y: 0, width: 3024, height: 3024)
        XCTAssertEqual(PhotoArea.middleSquare(width: 4032, height: 3024), middle)
        XCTAssertEqual(PhotoArea.middleSquare(width: 3024, height: 4032), PhotoArea(x: 0, y: 504, width: 3024, height: 3024))
        XCTAssertEqual(PhotoArea.middleSquare(width: 1921, height: 1081), PhotoArea(x: 420, y: 0, width: 1080, height: 1080))

        var tracker = FrameTracker()
        XCTAssertEqual(tracker.area(width: 4032, height: 3024), middle)
        tracker.note(corners: square(1001, 700, 1500), width: 4032, height: 3024)
        let found = PhotoArea(x: 850, y: 550, width: 1800, height: 1800)
        XCTAssertEqual(tracker.area(width: 4032, height: 3024), found)
        tracker.note(corners: [], width: 4032, height: 3024)
        XCTAssertEqual(tracker.area(width: 4032, height: 3024), found, "one photo without it")
        tracker.note(corners: [], width: 4032, height: 3024)
        XCTAssertEqual(tracker.area(width: 4032, height: 3024), middle)
        // At the edge of the frame, and in frames of another size.
        tracker.note(corners: square(-3, 1530, 1490), width: 4032, height: 3024)
        XCTAssertEqual(tracker.area(width: 4032, height: 3024), PhotoArea(x: 0, y: 1380, width: 1636, height: 1644))
        XCTAssertEqual(tracker.area(width: 1920, height: 1080), PhotoArea(x: 420, y: 0, width: 1080, height: 1080))
        XCTAssertNil(PhotoArea.around([PhotoPoint(x: .nan, y: 0)] + square(0, 0, 9).dropFirst(), width: 100, height: 100))
        XCTAssertNil(PhotoArea.around(square(500, 500, 90), width: 100, height: 100))
    }

    /// The finder shows the frame turned clockwise by 90 degrees: what the sensor has on its left is at the top.
    func testTheOutlineLiesWhereThePreviewShowsThePicture() {
        // The middle square of such a frame begins at x = 504.
        let outline = Finder.outline(corners: square(504 + 100, 200, 1000), width: 4032, height: 3024)
        XCTAssertEqual(outline.count, 4)
        let grown: Double = 500 * (380.0 / 362 - 1)
        let left: Double = (100 - grown) / 3024, right: Double = (1100 + grown) / 3024
        let top: Double = (200 - grown) / 3024, bottom: Double = (1200 + grown) / 3024
        // Upper left in the frame: upper right in the finder.
        XCTAssertEqual(outline[0].x, 1 - top, accuracy: 1e-9)
        XCTAssertEqual(outline[0].y, left, accuracy: 1e-9)
        XCTAssertEqual(outline[2].x, 1 - bottom, accuracy: 1e-9)
        XCTAssertEqual(outline[2].y, right, accuracy: 1e-9)
        XCTAssertEqual(Finder.outline(corners: [], width: 4032, height: 3024), [])
    }

    private struct Unpacked {
        var files: [String: [UInt8]] = [:]
        var order: [String] = []
    }

    /// Reads the archive by its directory, as every ZIP reader does, and compares what each entry says about itself.
    private func unpack(_ archive: Data) throws -> Unpacked {
        let bytes = [UInt8](archive)
        func number(_ at: Int, _ size: Int) -> Int { (0..<size).reduce(0) { $0 | Int(bytes[at + $1]) << (8 * $1) } }
        let end = bytes.count - 22
        XCTAssertEqual(number(end, 4), 0x0605_4B50)
        var at = number(end + 16, 4)
        XCTAssertEqual(at + number(end + 12, 4), end)
        var result = Unpacked()
        for _ in 0..<number(end + 10, 2) {
            XCTAssertEqual(number(at, 4), 0x0201_4B50)
            let nameLength = number(at + 28, 2), size = number(at + 24, 4), start = number(at + 42, 4)
            let name = String(decoding: bytes[(at + 46)..<(at + 46 + nameLength)], as: UTF8.self)
            XCTAssertEqual(number(start, 4), 0x0403_4B50)
            XCTAssertEqual(Array(bytes[(start + 4)..<(start + 28)]), Array(bytes[(at + 6)..<(at + 30)]), "the two headers of \(name)")
            let content = Array(bytes[(start + 30 + nameLength)..<(start + 30 + nameLength + size)])
            XCTAssertEqual(CRC32.checksum(content), UInt32(number(at + 16, 4)))
            result.files[name] = content
            result.order.append(name)
            at += 46 + nameLength
        }
        XCTAssertEqual(at, end)
        return result
    }

    func testTestPicturesAreTheLastOnesTheCameraDelivered() throws {
        let scan = PictureScan(), reader = LuxReader.shared
        XCTAssertNil(try reader.queue.sync { try scan.testPictures(report: Data()) })
        let picture = TestPhoto(5, scale: 2, margin: 61), nothing = TestPhoto(empty: 300, 400)
        reader.queue.sync {
            scan.begin()
            for now in [0.0, 0.5, 1.2] { _ = nothing.withPlanes(.nv12, bt601: true) { scan.add($0, at: now) } }
        }
        var archive = try unpack(XCTUnwrap(reader.queue.sync { try scan.testPictures(report: Data("{}".utf8)) }))
        XCTAssertEqual(archive.order, ["shots.json", "shot-1.nv12", "shot-2.nv12", "report.json"], "at most one of these a second")
        XCTAssertEqual(archive.files["shot-1.nv12"]?.count, 300 * 300 * 3 / 2)

        reader.queue.sync {
            for step in 0..<5 { _ = picture.withPlanes(.nv12, bt601: true) { scan.add($0, settings: ["iso": Double(step), "bad": .nan], at: 2 + Double(step)) } }
        }
        XCTAssertEqual(reader.info.count, 5)
        archive = try unpack(XCTUnwrap(reader.queue.sync { try scan.testPictures(report: Data("{\"a\": 1}".utf8)) }))
        XCTAssertEqual(archive.order, ["shots.json", "shot-1.nv12", "shot-2.nv12", "shot-3.nv12", "shot-4.nv12", "report.json"])
        XCTAssertEqual(archive.files["report.json"], Array("{\"a\": 1}".utf8))

        struct Shots: Decodable {
            struct Shot: Decodable { let file: String, width: Int, height: Int, outcome: String, camera: [String: Double], left: Int, corners: [[Double]] }
            let format: String, bt601: Bool, limited: Bool, shots: [Shot]
        }
        let list = try JSONDecoder().decode(Shots.self, from: Data(XCTUnwrap(archive.files["shots.json"])))
        XCTAssertEqual(list.format, "NV12")
        XCTAssertTrue(list.bt601)
        XCTAssertFalse(list.limited)
        XCTAssertEqual(list.shots.map(\.camera), [["iso": 1], ["iso": 2], ["iso": 3], ["iso": 4]])
        let shot = try XCTUnwrap(list.shots.last), bytes = try XCTUnwrap(archive.files[shot.file])
        XCTAssertEqual(shot.outcome, "added")
        XCTAssertEqual(shot.corners.first?.first ?? 0, 61 + 18 - Double(shot.left), accuracy: 1)
        // What was kept can be read by itself.
        let frame = try XCTUnwrap(StoredFrame(bytes: bytes, width: shot.width, height: shot.height, coding: ColourCoding(bt601: true, limited: false)))
        reader.reset()
        XCTAssertEqual(reader.add(frame), .added)
        XCTAssertTrue(reader.solve())
        XCTAssertTrue(reader.payload == testPayload(5))
    }

    /// What they contain can be read from them, so they must not hold the file that came before.
    func testTestPicturesShowNothingOfThePictureBefore() throws {
        let scan = PictureScan(), reader = LuxReader.shared
        let content = testBytes(3000, seed: 7), nothing = TestPhoto(empty: 300, 400)
        let picture = TestPhoto(5, payload: packed(Envelope.build(content: content, name: "a", mediaType: ""), classIndex: 5))
        func film(_ photo: TestPhoto, at now: Double) -> ScanReport {
            reader.queue.sync {
                let report = photo.withPlanes(.nv12, bt601: true) { scan.add($0, at: now) }
                return scan.solve() ?? report
            }
        }
        func outcomes() throws -> [String] {
            struct Shots: Decodable { struct Shot: Decodable { let outcome: String }; let shots: [Shot] }
            guard let archive = try reader.queue.sync(execute: { try scan.testPictures(report: Data()) }) else { return [] }
            return try JSONDecoder().decode(Shots.self, from: Data(XCTUnwrap(unpack(archive).files["shots.json"]))).shots.map(\.outcome)
        }
        XCTAssertNotNil(film(picture, at: 0).ending)
        reader.queue.sync { scan.begin(after: SHA256.hash(content)) }
        XCTAssertEqual(try outcomes(), [])
        // It is still in view for a while, and then it is not.
        for now in [1.0, 1.5, 2] { XCTAssertTrue(film(picture, at: now).isRepeat) }
        for now in [2.5, 3.5, 4.5, 5.5, 6.5] { _ = film(nothing, at: now) }
        XCTAssertEqual(try outcomes(), ["nothing", "nothing"])

        let next = TestPhoto(5)
        var hidden = next
        hidden.cover(0.8)
        func showTheFirstOneAgain() {
            reader.queue.sync { scan.begin(after: SHA256.hash(content)) }
            for now in [10.0, 10.5] { XCTAssertTrue(film(picture, at: now).isRepeat) }
        }
        // Another one follows at once.
        showTheFirstOneAgain()
        _ = film(next, at: 11)
        XCTAssertEqual(try outcomes(), ["added"])
        // The first one is given up unread, because what is in view now cannot be made out.
        reader.queue.sync {
            scan.begin()
            for step in 0..<3 { _ = picture.withPlanes(.nv12, bt601: true) { scan.add($0, at: 0.3 * Double(step)) } }
            for step in 3..<20 { _ = hidden.withPlanes(.nv12, bt601: true) { scan.add($0, at: 0.3 * Double(step)) } }
        }
        XCTAssertEqual(try outcomes(), ["poor", "poor"])
        // The next one is in a photo that somebody has chosen.
        reader.queue.sync {
            scan.begin()
            for step in 0..<3 { _ = picture.withPlanes(.nv12, bt601: true) { scan.add($0, at: 0.3 * Double(step)) } }
            _ = next.rgba.withUnsafeBytes { scan.add(rgba: $0, width: next.width, height: next.height, stride: 4 * next.width, isFirst: true, at: 1) }
        }
        XCTAssertEqual(try outcomes(), [])
        // And when the last photos of the first one were of no use, with a hand in front of it: they show it all the same.
        var behindAHand = picture
        behindAHand.cover(0.8)
        reader.queue.sync {
            scan.begin()
            for step in 0..<3 { _ = picture.withPlanes(.nv12, bt601: true) { scan.add($0, at: 0.3 * Double(step)) } }
            for step in 3..<8 { _ = behindAHand.withPlanes(.nv12, bt601: true) { scan.add($0, at: 0.3 * Double(step)) } }
        }
        XCTAssertEqual(try outcomes(), ["added", "added", "added", "poor"])
        reader.queue.sync {
            _ = next.rgba.withUnsafeBytes { scan.add(rgba: $0, width: next.width, height: next.height, stride: 4 * next.width, isFirst: true, at: 3) }
        }
        XCTAssertEqual(try outcomes(), [])
    }

    /// A file that is too large to be sent on is of no use to anybody.
    func testTheNewestTestPicturesArePackedAsLongAsTheyFit() throws {
        var pictures = TestPictures()
        for time in 1...4 {
            let frame = try XCTUnwrap(StoredFrame(bytes: [UInt8](repeating: UInt8(time), count: 96), width: 8, height: 8, coding: ColourCoding(bt601: true, limited: false)))
            var info = LuxInfo()
            info.outcome = .added
            pictures.keep(.init(frame: frame, info: info, area: PhotoArea(x: 0, y: 0, width: 8, height: 8), look: nil, settings: [:], time: Double(time)))
        }
        for (largest, times) in [(4 * 96, [1, 2, 3, 4]), (4 * 96 - 1, [2, 3, 4]), (2 * 96, [3, 4]), (10, [4])] {
            pictures.largest = largest
            let archive = try unpack(XCTUnwrap(pictures.archive(report: Data())))
            XCTAssertEqual(archive.order.filter { $0.hasPrefix("shot-") }.compactMap { archive.files[$0]?.first }, times.map(UInt8.init))
        }
    }

    func testTheLookOfAPicture() {
        let reader = LuxReader.shared
        reader.reset()
        for limited in [false, true] {
            TestPhoto(4, scale: 3).withPlanes(.nv12, bt601: true, limited: limited) { planes in
                XCTAssertEqual(reader.add(planes), .added)
                guard let look = PictureLook(planes, corners: reader.info.corners) else { return XCTFail("no look") }
                // Half of the light in every colour, whatever the content is.
                XCTAssertEqual(look.brightness, limited ? 126 : 128, accuracy: 6)
                XCTAssertEqual(look.cb, 128, accuracy: 5)
                XCTAssertEqual(look.cr, 128, accuracy: 5)
                XCTAssertEqual(look.burnt, 0.125, accuracy: 0.03, "one module in eight is white")
                XCTAssertNil(PictureLook(planes, corners: []))
                XCTAssertNil(PictureLook(planes, corners: reader.info.corners.map { PhotoPoint(x: $0.x + 900, y: $0.y) }))
            }
        }
    }
}
