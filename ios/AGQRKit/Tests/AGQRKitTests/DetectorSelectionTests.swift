import XCTest

@testable import AGQRKit

final class DetectorSelectionTests: XCTestCase {
    /// Shows `count` pictures of a code to a phone on which only `working` detectors see it, and `broken` ones throw.
    /// Returns for each picture whether the code was read.
    private func show(_ count: Int, to selection: inout DetectorSelection<Int>, working: Set<Int>, broken: Set<Int> = []) -> [Bool] {
        (0..<count).map { _ in
            let current = selection.current
            if broken.contains(current) {
                selection.failed()
                return false
            }
            if working.contains(current) {
                selection.found()
                return true
            }
            guard let other = selection.foundNothing() else { return false }
            let found = working.contains(other)
            selection.secondOpinion(other, found: found)
            return found
        }
    }

    func testTheBestDetectorStaysWhileItReads() {
        var selection = DetectorSelection([4, 3, 2, 1])
        XCTAssertEqual(show(500, to: &selection, working: [4, 3, 2, 1]), [Bool](repeating: true, count: 500))
        XCTAssertEqual(selection.current, 4)
    }

    /// Vision's revisions 3 and 4 do this in the iOS Simulator: no error, and no code either.
    func testADetectorThatSilentlySeesNothingIsReplacedByOneThatReads() {
        var selection = DetectorSelection([4, 3, 2, 1])
        let read = show(100, to: &selection, working: [2, 1])
        XCTAssertEqual(selection.current, 2)
        let firstRead = read.firstIndex(of: true) ?? 100
        XCTAssertLessThan(firstRead, 15, "the first code has to come quickly")
        XCTAssertEqual(read.suffix(80), ArraySlice([Bool](repeating: true, count: 80)), "from then on every picture is read")
    }

    func testAnEmptyViewChangesNothing() {
        var selection = DetectorSelection([4, 3, 2, 1])
        XCTAssertFalse(show(1000, to: &selection, working: []).contains(true))
        XCTAssertEqual(selection.current, 4)
        XCTAssertEqual(show(3, to: &selection, working: [4]), [true, true, true])
    }

    func testSecondOpinionsAreRareAndNeverAskedWhileCodesAreRead() {
        var selection = DetectorSelection([2, 1])
        for _ in 0..<50 {
            for _ in 0..<DetectorSelection<Int>.patience - 1 {
                XCTAssertNil(selection.foundNothing(), "a few pictures without a code are normal")
            }
            selection.found()
        }
        var asked = 0
        for _ in 0..<300 {
            if let other = selection.foundNothing() {
                asked += 1
                selection.secondOpinion(other, found: false)
            }
        }
        XCTAssertGreaterThan(asked, 50)
        XCTAssertLessThanOrEqual(asked, 100, "searching costs at most a third more")
    }

    /// One lucky picture is no reason to leave the better detector.
    func testOneLuckyReadingDoesNotReplaceTheCurrentDetector() {
        var selection = DetectorSelection([2, 1])
        var asked = 0
        while asked < 1 {
            if let other = selection.foundNothing() {
                selection.secondOpinion(other, found: true)
                asked += 1
            }
        }
        XCTAssertEqual(selection.current, 2)
        selection.found() // it does read after all
        while asked < 2 {
            if let other = selection.foundNothing() {
                selection.secondOpinion(other, found: true)
                asked += 1
            }
        }
        XCTAssertEqual(selection.current, 2, "readings before the current detector's success do not count")
    }

    func testADetectorThatKeepsFailingIsDropped() {
        var selection = DetectorSelection([4, 3, 2])
        for _ in 0..<DetectorSelection<Int>.failureLimit - 1 { selection.failed() }
        XCTAssertEqual(selection.current, 4)
        selection.found() // a single hiccup is forgotten
        for _ in 0..<DetectorSelection<Int>.failureLimit - 1 { selection.failed() }
        XCTAssertEqual(selection.current, 4)
        selection.failed()
        XCTAssertEqual(selection.current, 3)
        _ = show(200, to: &selection, working: [2], broken: [4])
        XCTAssertEqual(selection.current, 2, "3 sees nothing, 4 is gone for good")
    }

    func testTheLastDetectorIsNeverDropped() {
        var selection = DetectorSelection([4, 3])
        for _ in 0..<50 { selection.failed() }
        XCTAssertEqual(selection.current, 3)
        XCTAssertNil(selection.foundNothing())
        for _ in 0..<50 { XCTAssertNil(selection.foundNothing(), "nobody left to ask") }
    }
}
