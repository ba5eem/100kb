import AGQRKit
import XCTest
@testable import Lux

/// The way of a file from a picture in view, or a photo that was chosen, to its content.
final class ScanTests: XCTestCase {
    private let reader = LuxReader.shared
    private let content = testBytes(3000, seed: 7)

    override func setUp() {
        reader.reset()
    }

    /// Reads a photo as a camera frame, the way the app does.
    private func film(_ photo: TestPhoto, _ scan: PictureScan, enlargement: Double = 1, at now: Double) -> ScanReport {
        reader.queue.sync {
            let report = photo.withPlanes(.nv12, bt601: true) { scan.add($0, enlargement: enlargement, at: now) }
            return scan.solve() ?? report
        }
    }

    private func choose(_ photo: TestPhoto, _ scan: PictureScan, isFirst: Bool = true, isLast: Bool = true) -> ScanReport {
        reader.queue.sync {
            let report = photo.rgba.withUnsafeBytes {
                scan.add(rgba: $0, width: photo.width, height: photo.height, stride: 4 * photo.width, isFirst: isFirst, at: 0)
            }
            return scan.solve(isLast: isLast) ?? report
        }
    }

    /// Adds a photo as a camera frame, and does not try to get the file out.
    private func look(_ photo: TestPhoto, _ scan: PictureScan, at now: Double) -> ScanReport {
        reader.queue.sync { photo.withPlanes(.nv12, bt601: true) { scan.add($0, at: now) } }
    }

    private func picture(of content: [UInt8], damage: ((inout [UInt8]) -> Void)? = nil) -> [UInt8] {
        var payload = packed(Envelope.build(content: content, name: "a b.bin", mediaType: "application/x-test"), classIndex: 5)
        damage?(&payload)
        return payload
    }

    private func file(_ report: ScanReport, line: UInt = #line) -> ReceivedFile? {
        guard case .file(let file)? = report.ending else {
            XCTFail("no file, but \(String(describing: report.ending)) after \(report.info)", line: line)
            return nil
        }
        return file
    }

    func testAFileArrivesOnceForAsLongAsItsPictureIsInView() {
        let photo = TestPhoto(5, payload: picture(of: content)), nothing = TestPhoto(empty: 400, 300)
        let scan = PictureScan()
        XCTAssertNil(film(nothing, scan, at: 0).ending)
        let first = film(photo, scan, enlargement: 2, at: 1)
        XCTAssertEqual(file(first)?.content, content)
        XCTAssertEqual(file(first)?.name, "a b.bin")
        XCTAssertEqual(first.info.scale, 2, accuracy: 0.02)
        XCTAssertEqual(first.detail, 1, accuracy: 0.01)
        XCTAssertEqual(first.signal, 1)
        XCTAssertEqual([first.figures.nothing, first.figures.added, first.figures.solves], [1, 1, 1])
        XCTAssertGreaterThan(first.figures.adding.value, 0)

        reader.queue.sync { scan.begin(after: SHA256.hash(content)) }
        for now in [10.0, 11] {
            let again = film(photo, scan, at: now)
            XCTAssertNil(again.ending)
            XCTAssertTrue(again.isRepeat)
        }
        // Another file is welcome at once.
        let other = testBytes(2000, seed: 8)
        XCTAssertEqual(file(film(TestPhoto(5, payload: picture(of: other)), scan, at: 12))?.content, other)
        // And the same one after it has been out of view for a while.
        reader.queue.sync { scan.begin(after: SHA256.hash(content)) }
        XCTAssertTrue(film(photo, scan, at: 20).isRepeat)
        XCTAssertTrue(film(nothing, scan, at: 21).isRepeat)
        let gone = film(nothing, scan, at: 23.5)
        XCTAssertFalse(gone.isRepeat)
        XCTAssertEqual(gone.info.count, 0)
        XCTAssertEqual(file(film(photo, scan, at: 24))?.content, content)
    }

    /// While the file that has arrived is still in view, there is nothing to say but that. It must not be said about another picture.
    func testThePictureAfterOneThatHasArrivedIsNotTakenForIt() {
        let photo = TestPhoto(5, payload: picture(of: content)), next = TestPhoto(5, payload: picture(of: testBytes(3000, seed: 8)))
        var covered = next
        covered.cover(0.8)
        let scan = PictureScan()
        func showTheFirstOneAgain(at now: Double) {
            reader.queue.sync { scan.begin(after: SHA256.hash(content)) }
            for step in 0..<6 { // so long that the signal seems to have stopped rising
                XCTAssertTrue(film(photo, scan, at: now + 0.1 * Double(step)).isRepeat)
                XCTAssertNil(film(photo, scan, at: now + 0.1 * Double(step)).ending)
            }
        }
        // Noticed at the first photo, before anything has come out of it.
        showTheFirstOneAgain(at: 0)
        let other = look(next, scan, at: 1)
        XCTAssertEqual(other.info.outcome, .added)
        XCTAssertFalse(other.isRepeat)
        XCTAssertEqual(other.info.count, 1)

        // And when nothing can be added, because the picture is hardly to be seen.
        showTheFirstOneAgain(at: 10)
        let reports = (0..<4).map { look(covered, scan, at: 11 + 0.1 * Double($0)) }
        for report in reports { XCTAssertTrue([.seen, .poor].contains(report.info.outcome), "\(report.info.outcome)") }
        XCTAssertEqual(reports.map(\.isRepeat), [true, true, true, false])
        XCTAssertNotEqual(reports[3].advice, .holdStill)
        // Nothing of the first one is shown from then on.
        XCTAssertEqual([reports[3].signal, Double(reports[3].info.count)], [0, 0])
        XCTAssertFalse(reports[3].isStuck)
        for step in 4..<14 { XCTAssertEqual(look(covered, scan, at: 11 + 0.1 * Double(step)).info.count, 0) }
        // It comes back, and is known again.
        XCTAssertTrue(film(photo, scan, at: 12.5).isRepeat)

        // A chosen photo that shows nothing does not bring the first one out again, neither at once nor when it is in view afterwards.
        showTheFirstOneAgain(at: 20)
        let chosen = choose(TestPhoto(empty: 500, 700), scan)
        XCTAssertNil(chosen.ending)
        XCTAssertEqual(chosen.advice, .showCorners)
        XCTAssertTrue(film(photo, scan, at: 21).isRepeat)
    }

    /// The hand may move while the reader tries, and then the next photos do not show the picture where it was before.
    func testTheTimeOfATryIsNoTimeWithoutAPicture() {
        let photo = TestPhoto(5, payload: picture(of: content)), nothing = TestPhoto(empty: 400, 300)
        let scan = PictureScan()
        reader.queue.sync { scan.begin(after: SHA256.hash(content)) }
        XCTAssertTrue(film(photo, scan, at: 0).isRepeat)
        XCTAssertTrue(film(nothing, scan, at: 3).isRepeat)
        XCTAssertTrue(film(photo, scan, at: 3.1).isRepeat)
    }

    /// Whoever goes too close for a while finds everything as it was.
    func testPhotosThatDoNotFitLeaveAGoodSum() {
        var partly = TestPhoto(5, payload: picture(of: content)), covered = partly
        partly.cover(0.75)
        covered.cover(0.8)
        let scan = PictureScan()
        let first = film(partly, scan, at: 0)
        XCTAssertNil(first.ending)
        XCTAssertGreaterThan(first.signal, ScanLimits.halfway)
        for step in 1..<15 { XCTAssertEqual(look(covered, scan, at: 0.1 * Double(step)).info.outcome, .poor) }
        XCTAssertEqual(look(partly, scan, at: 1.6).info.count, 2)
    }

    /// Nor is it lost when somebody chooses a photo of it that is of no use.
    func testAChosenPhotoThatIsOfNoUseLeavesAGoodSum() {
        var partly = TestPhoto(5, payload: picture(of: content)), covered = partly
        partly.cover(0.75)
        covered.cover(0.85)
        let scan = PictureScan()
        let signal = film(partly, scan, at: 0).signal
        XCTAssertGreaterThan(signal, ScanLimits.halfway)
        let chosen = choose(covered, scan)
        XCTAssertEqual(chosen.info.outcome, .poor)
        XCTAssertEqual(chosen.advice, .goCloser, "what this photo lacks, however far the others have come")
        XCTAssertEqual([chosen.signal, Double(chosen.info.count)], [signal, 1])
        XCTAssertEqual(look(partly, scan, at: 1).info.count, 2)
    }

    func testPhotosThatDoNotFitEndASumOfLittleUse() {
        let photo = TestPhoto(5, payload: picture(of: content))
        var covered = TestPhoto(5, payload: picture(of: testBytes(3000, seed: 8)))
        covered.cover(0.8)
        let scan = PictureScan()
        // Nobody has tried to solve, so there is no signal.
        for step in 0..<3 { XCTAssertEqual(look(photo, scan, at: 0.1 * Double(step)).info.count, step + 1) }
        for step in 3..<15 { _ = look(covered, scan, at: 0.1 * Double(step)) }
        XCTAssertEqual(look(photo, scan, at: 1.6).info.count, 1)
    }

    func testContentThatIsNotRightIsRefusedAndTheScanGoesOn() {
        let scan = PictureScan()
        func refusal(_ report: ScanReport) -> TransferError? {
            guard case .refused(let error)? = report.ending else { return nil }
            XCTAssertEqual([report.signal, Double(report.info.count)], [0, 0], "nothing of it is kept")
            return error
        }
        let damaged = picture(of: content) { $0[500] ^= 1 }
        XCTAssertEqual(refusal(film(TestPhoto(5, payload: damaged), scan, at: 0)), .contentChecksumMismatch)
        let newer = picture(of: content) { $0[4] ^= Envelope.version ^ 9 }
        XCTAssertEqual(refusal(film(TestPhoto(5, payload: newer), scan, at: 1)), .envelopeVersionUnsupported(9))
        let short = [0, 0, 0, 39] + [UInt8](repeating: 0, count: classSizes[5] - 4)
        XCTAssertEqual(refusal(film(TestPhoto(5, payload: short), scan, at: 2)), .envelopeMalformed)
        XCTAssertEqual(file(film(TestPhoto(5, payload: picture(of: content)), scan, at: 3))?.content, content)
    }

    func testAChosenPhotoCountsWhateverTheCameraHasSeen() {
        let scan = PictureScan()
        // A picture that is added but not read: solving is left out.
        let other = TestPhoto(4)
        reader.queue.sync { _ = other.withPlanes(.nv12) { scan.add($0, at: 0) } }
        reader.queue.sync { _ = other.withPlanes(.nv12) { scan.add($0, at: 1) } }
        XCTAssertEqual(reader.info.count, 2)
        XCTAssertEqual(file(choose(TestPhoto(5, payload: picture(of: content), scale: 1), scan))?.content, content)

        // Chosen again after it has arrived: it is shown again.
        reader.queue.sync { scan.begin(after: SHA256.hash(content)) }
        XCTAssertEqual(file(choose(TestPhoto(5, payload: picture(of: content), scale: 1), scan))?.content, content)
        XCTAssertNil(choose(TestPhoto(empty: 500, 700), scan).ending)
    }

    /// One pixel per module somewhere on a 4K screen: too small to be found in a reduced view.
    func testAScreenshotOfALargeScreenIsSearchedInParts() {
        var screenshot = TestPhoto(empty: 3840, 2160, background: [181, 181, 181])
        screenshot.place(drawPicture(5, picture(of: content)), x: 1700, y: 1501, scale: 1)
        XCTAssertEqual(file(choose(screenshot, PictureScan()))?.content, content)
    }

    /// As long as the one of an iPhone, with the picture at its lower edge.
    func testALongScreenshotIsSearchedToItsEnd() {
        var screenshot = TestPhoto(empty: 1179, 2556, background: [255, 255, 255])
        screenshot.place(drawPicture(5, picture(of: content)), x: 21, y: 1405, scale: 3)
        XCTAssertEqual(file(choose(screenshot, PictureScan()))?.content, content)
    }

    func testThePartsOfAPhotoOverlapEnough() {
        for (width, height) in [(4032, 3024), (8064, 6048), (1080, 1921), (0, 9), (20, 5000)] {
            XCTAssertEqual(PhotoArea.searches(width: width, height: height).first, PhotoArea(x: 0, y: 0, width: width, height: height))
        }
        for (width, height) in [
            (1179, 2556), (2560, 1440), (2200, 2001), (2101, 2105), (3840, 2160), (2732, 2048), (2049, 2561), (4624, 2084), (7001, 2790), (5312, 2988),
            (6016, 3384), (8000, 900), (900, 8000), (16_000, 1000), (8064, 6048),
        ] {
            let parts = PhotoArea.searches(width: width, height: height)
            XCTAssertLessThan(parts.count, 40)
            for part in parts {
                XCTAssertTrue(part.fits(width: width, height: height), "\(part) in \(width) x \(height)")
                XCTAssertTrue(PhotoArea.isSearchable(width: part.width, height: part.height), "\(part)")
            }
            func assertFound(size: Int, in parts: [PhotoArea]) {
                for x in stride(from: 0, through: width - size, by: 31) {
                    for y in stride(from: 0, through: height - size, by: 31) {
                        let isInside = parts.contains { $0.x <= x && $0.y <= y && $0.x + $0.width >= x + size - 1 && $0.y + $0.height >= y + size - 1 }
                        XCTAssertTrue(isInside, "\(size) at \(x), \(y) in \(width) x \(height)")
                    }
                }
            }
            // Wherever a picture is, it lies whole in one of the parts, even if it is as large as the photo is wide. With up to 2 pixels
            // per module it has to be one of those that the core searches without reducing them.
            assertFound(size: min(width, height), in: parts)
            if width * height <= 24_000_000 { assertFound(size: 760, in: parts.filter { $0.width * $0.height <= 2100 * 2100 }) }
        }
    }

    /// Frames from sim/shoot.py, or a real scan that was saved with "Save test pictures":
    /// LUX_SHOTS=folder LUX_PAYLOAD=file swift test --filter testRecordedFrames
    func testRecordedFrames() throws {
        guard let path = ProcessInfo.processInfo.environment["LUX_SHOTS"] else { throw XCTSkip("LUX_SHOTS names no folder") }
        struct Shots: Decodable {
            struct Shot: Decodable { let file: String, width: Int, height: Int }
            let bt601: Bool, limited: Bool, shots: [Shot]
        }
        let folder = URL(fileURLWithPath: path)
        let list = try JSONDecoder().decode(Shots.self, from: Data(contentsOf: folder.appendingPathComponent("shots.json")))
        var tracker = FrameTracker()
        for shot in list.shots {
            let bytes = [UInt8](try Data(contentsOf: folder.appendingPathComponent(shot.file)))
            let frame = StoredFrame(bytes: bytes, width: shot.width, height: shot.height, coding: ColourCoding(bt601: list.bt601, limited: list.limited))
            let found = try XCTUnwrap(frame, shot.file)
            let outcome = reader.add(found, area: tracker.area(width: shot.width, height: shot.height))
            tracker.note(corners: reader.info.corners, width: shot.width, height: shot.height)
            let isDone = outcome == .added && reader.isTimeToSolve && reader.solve()
            print("\(shot.file): \(reader.info)")
            if isDone { break }
        }
        let payload = try XCTUnwrap(reader.payload, "the content did not come out")
        if let expected = ProcessInfo.processInfo.environment["LUX_PAYLOAD"] {
            XCTAssertTrue(payload == [UInt8](try Data(contentsOf: URL(fileURLWithPath: expected))), "the content is wrong")
        }
    }
}
