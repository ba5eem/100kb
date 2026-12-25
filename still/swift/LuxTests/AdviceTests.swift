import XCTest
@testable import Lux

final class AdviceTests: XCTestCase {
    private func photo(_ outcome: PhotoOutcome, scale: Double = 5, sharpness: Double? = 0.8, blue: Double? = nil, count: Int = 1, signal: Double = 0) -> LuxInfo {
        var info = LuxInfo()
        info.outcome = outcome
        info.scale = scale
        info.sharpness = sharpness.map { Sharpness(red: $0, green: $0, blue: blue ?? $0) }
        info.count = count
        info.bits = signal * 4
        info.need = signal > 0 ? 4 : 0
        return info
    }

    private func advice(_ info: LuxInfo, _ view: ScanCoach.View? = nil) -> ScanCoach.Advice {
        var coach = ScanCoach()
        coach.note(info, view ?? .init(detail: info.scale), at: 0)
        return coach.advice
    }

    func testEachPhotoAsksForWhatItLacks() {
        XCTAssertEqual(advice(photo(.nothing)), .aim)
        XCTAssertEqual(advice(photo(.added)), .holdStill)
        XCTAssertEqual(advice(photo(.added, sharpness: nil)), .holdStill)
        XCTAssertEqual(advice(photo(.seen, scale: 2, sharpness: nil)), .goCloser)
        XCTAssertEqual(advice(photo(.added, scale: 2.9)), .goCloser)
        XCTAssertEqual(advice(photo(.added, scale: 3.1)), .holdStill)
        XCTAssertEqual(advice(photo(.seen, sharpness: nil)), .sharpen)
        XCTAssertEqual(advice(photo(.poor, sharpness: nil)), .sharpen)
        XCTAssertEqual(advice(photo(.added, sharpness: 0.3)), .sharpen)
        XCTAssertEqual(advice(photo(.added, blue: 0.3)), .nightMode)
        XCTAssertEqual(advice(photo(.added), .init(detail: 5, blue: 95)), .nightMode)
        XCTAssertEqual(advice(photo(.added), .init(detail: 5, blue: 125)), .holdStill)
        // A picture that fills the finder cannot come closer, unless the finder shows more.
        XCTAssertEqual(advice(photo(.added, scale: 5.8), .init(detail: 2.9, fill: 0.9, isEnlarged: true)), .useWideView)
        XCTAssertEqual(advice(photo(.added, scale: 5), .init(detail: 2.5, fill: 0.6, isEnlarged: true)), .goCloser)
    }

    func testAfterAWhileWithoutAPictureItSaysWhatUsuallyHelps() {
        var coach = ScanCoach()
        for step in 0..<29 { coach.note(photo(.nothing), .init(detail: 0), at: 100 + Double(step) * 0.1) }
        XCTAssertEqual(coach.advice, .aim)
        coach.note(photo(.nothing), .init(detail: 0), at: 103)
        XCTAssertEqual(coach.advice, .showCorners)
        coach.note(photo(.added), .init(detail: 5), at: 103.1)
        XCTAssertEqual(coach.advice, .holdStill, "the picture has been found: said at once")
        coach.note(photo(.nothing), .init(detail: 0), at: 105)
        XCTAssertEqual(coach.advice, .holdStill, "one photo without it changes nothing")
    }

    func testTheAdviceDoesNotFlicker() {
        var coach = ScanCoach()
        coach.note(photo(.added), .init(detail: 5), at: 0)
        // Every other photo is blurred: nothing to say.
        for step in 1..<19 {
            coach.note(photo(.added, sharpness: step % 2 == 0 ? 0.8 : 0.2), .init(detail: 5), at: Double(step))
            XCTAssertEqual(coach.advice, .holdStill)
        }
        // Two in a row are.
        coach.note(photo(.added, sharpness: 0.2), .init(detail: 5), at: 20)
        coach.note(photo(.added, sharpness: 0.2), .init(detail: 5), at: 20.4)
        XCTAssertEqual(coach.advice, .sharpen)
        // It stays long enough to be read.
        for now in [20.8, 21.2, 21.6] { coach.note(photo(.added), .init(detail: 5), at: now) }
        XCTAssertEqual(coach.advice, .sharpen)
        coach.note(photo(.added), .init(detail: 5), at: 22)
        XCTAssertEqual(coach.advice, .holdStill)
    }

    func testTheSignalRisesAndGetsStuck() {
        var coach = ScanCoach()
        func add(_ count: Int, _ signal: Double) {
            let info = photo(.added, count: count, signal: signal)
            coach.note(info, .init(detail: 2.9), at: Double(count))
            coach.noteSignal(info)
        }
        add(1, 0.5)
        XCTAssertEqual(coach.signal, 0.5)
        XCTAssertEqual(coach.advice, .goCloser)
        add(2, 0.92)
        add(3, 0.8)
        XCTAssertEqual(coach.signal, 0.92, accuracy: 1e-9, "the best so far")
        add(4, 0.92)
        XCTAssertEqual(coach.advice, .holdStill, "nearly there: nobody should move now")
        for count in 5...11 { add(count, 0.925) }
        XCTAssertFalse(coach.isStuck)
        add(12, 0.925)
        XCTAssertTrue(coach.isStuck)
        add(13, 0.925)
        add(14, 0.925)
        XCTAssertEqual(coach.advice, .goCloser, "holding still has not helped")
        add(15, 0.95)
        XCTAssertFalse(coach.isStuck)
        // Another picture.
        add(1, 0.3)
        XCTAssertEqual(coach.signal, 0.3, accuracy: 1e-9)
    }

    func testAMiddlingSizeIsLeftAloneUntilItHasFailed() {
        var coach = ScanCoach()
        func add(_ count: Int, _ signal: Double) -> ScanCoach.Advice {
            let info = photo(.added, count: count, signal: signal)
            coach.note(info, .init(detail: 3.6), at: 2 * Double(count))
            coach.noteSignal(info)
            return coach.advice
        }
        XCTAssertEqual(add(1, 0.3), .holdStill)
        XCTAssertEqual(add(2, 0.3), .holdStill, "asked for once")
        XCTAssertEqual(add(3, 0.35), .goCloser)
        XCTAssertEqual(add(4, 0.55), .goCloser)
        XCTAssertEqual(add(5, 0.55), .goCloser)
        XCTAssertEqual(add(6, 0.55), .holdStill, "it is on its way, more photos will do")
        for count in 7...13 { XCTAssertEqual(add(count, 0.55), .holdStill) }
        XCTAssertEqual(add(14, 0.55), .holdStill, "asked for once")
        XCTAssertEqual(add(15, 0.55), .goCloser, "it does not get any better")
    }

    func testTheLensIsHeldWhileThePictureIsInView() {
        var lens = LensLock()
        lens.note(photo(.added))
        XCTAssertFalse(lens.isWanted)
        lens.note(photo(.added))
        XCTAssertTrue(lens.isWanted)
        lens.note(photo(.nothing))
        XCTAssertTrue(lens.isWanted, "one photo without the picture is no loss")
        lens.note(photo(.poor))
        XCTAssertFalse(lens.isWanted)

        lens.note(photo(.added))
        lens.note(photo(.added))
        XCTAssertTrue(lens.isWanted)
        lens.note(photo(.added, scale: 5.1))
        XCTAssertTrue(lens.isWanted)
        lens.note(photo(.added, scale: 5.2))
        XCTAssertFalse(lens.isWanted, "the phone has moved")

        lens.note(photo(.added))
        lens.note(photo(.added))
        lens.note(photo(.added, sharpness: 0.5))
        XCTAssertFalse(lens.isWanted, "out of focus")
        for _ in 0..<5 { lens.note(photo(.added, sharpness: 0.2)) }
        XCTAssertFalse(lens.isWanted, "never held while it is blurred")
        for _ in 0..<2 { lens.note(photo(.added, sharpness: nil)) }
        XCTAssertTrue(lens.isWanted, "a reader that does not measure sharpness")
    }

    func testWhenToSolve() {
        var plan = SolvePlan()
        XCTAssertFalse(plan.isTime(count: 0, bits: 0, need: 0))
        plan.added(count: 1)
        XCTAssertTrue(plan.isTime(count: 1, bits: 0, need: 0))
        plan.tried(count: 1)
        XCTAssertFalse(plan.isTime(count: 1, bits: 5, need: 6))
        XCTAssertTrue(plan.hasUntriedPhotos(count: 1), "that was a quick try")
        plan.tried(count: 1, thoroughly: true)
        XCTAssertFalse(plan.isTime(count: 1, bits: 5, need: 6))
        XCTAssertFalse(plan.hasUntriedPhotos(count: 1))
        // One bit is missing: 2 dB, that is 1.58 times the photos.
        plan.added(count: 2)
        XCTAssertTrue(plan.hasUntriedPhotos(count: 2))
        XCTAssertTrue(plan.isTime(count: 2, bits: 5, need: 6))
        XCTAssertFalse(plan.isTime(count: 2, bits: 3, need: 6))
        for count in 3...5 { plan.added(count: count) }
        XCTAssertTrue(plan.isTime(count: 5, bits: 0, need: 6), "never more than four photos later")
        plan.tried(count: 5)
        // Another picture has come into view, and the reader has begun again with it.
        plan.added(count: 1)
        XCTAssertTrue(plan.isTime(count: 1, bits: 0, need: 0))
        plan.tried(count: 1)
        plan.added(count: 1)
        XCTAssertTrue(plan.isTime(count: 1, bits: 0, need: 0), "and again")
    }
}
