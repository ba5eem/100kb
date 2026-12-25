import AGQRKit
import Dispatch
import Foundation

/// What there is to say after a photo has been read.
public struct ScanReport: Sendable {
    public enum Ending: Sendable {
        /// A file has arrived. Its SHA-256 has been compared.
        case file(ReceivedFile)
        /// All of a picture was read, but its content is damaged, or it comes from a newer sender.
        case refused(TransferError)
    }

    public var info = LuxInfo()
    /// Sensor pixels per module: `info.scale` without what the camera has only enlarged.
    public var detail = 0.0
    public var advice = ScanCoach.Advice.aim
    /// The best share so far of the signal that the content takes, 0...1.
    public var signal = 0.0
    public var isStuck = false
    /// The camera should keep its focus, exposure and white balance.
    public var holdsLens = false
    /// The picture in view is the one whose file has already arrived.
    public var isRepeat = false
    public var look: PictureLook?
    public var figures = ScanFigures()
    public var hasTestPictures = false
    /// Set when a picture has been read to its end. Then the scan has begun again by itself.
    public var ending: Ending?

    public init() {}
}

/// Counts and times for the diagnostics, all since the scan began.
public struct ScanFigures: Equatable, Sendable {
    /// Photos without a picture, with one that could not be made out, with one that was added, and with one that did not fit.
    public var nothing = 0
    public var seen = 0
    public var added = 0
    public var poor = 0
    public var solves = 0
    /// Milliseconds: the median of the last times.
    public var adding = Median()
    public var solving = Median()

    public var read: Int { nothing + seen + added + poor }

    public init() {}

    public struct Median: Equatable, Sendable {
        private var last: [Double] = []

        public init() {}

        /// 0 when there is none yet.
        public var value: Double { last.isEmpty ? 0 : last.sorted()[last.count / 2] }

        mutating func note(_ value: Double) {
            last.append(value)
            if last.count > 15 { last.removeFirst() }
        }
    }
}

/// Reads camera frames and photos until the file in the picture is there. Whatever shows the same picture adds up, wherever it comes from.
/// After each photo that has been added, call `solve`: that is the slow part, and the report about the photo itself should not wait for it.
///
/// There is one reader, so there should be one scan. Not thread-safe: use it on `LuxReader.shared.queue` only.
public final class PictureScan: @unchecked Sendable {
    /// Seconds without a picture in view after which the file that has arrived may arrive again.
    static let forgetting = 2.0
    /// After so many large enough photos in a row that could not be added, what is in view may be anything.
    static let doubts = 4
    /// And after so many, the photos before them are of no use either, unless they have brought much of the signal: the reader starts over.
    /// Good ones stay, because whoever goes too close comes back in a moment.
    static let strangers = 12
    /// Trying for the content takes seconds, and no camera frame is looked at in that time. The first frames are often taken while the phone
    /// still comes closer. So after a frame from the camera it is tried only when the picture has so many pixels per module in it (the
    /// fullest picture; others need less) and this sharpness in its best colour, or when so many photos have been added: then the person
    /// cannot get closer. The scanner page has the same rule with the same numbers (scanner/src/advice.js and reading.js).
    static let tryScale = 3.0
    static let trySharpness = 0.3
    static let tryAnyway = 8

    private let reader = LuxReader.shared
    private var tracker = FrameTracker()
    private var coach = ScanCoach()
    private var lens = LensLock()
    private var pictures = TestPictures()
    private var report = ScanReport()

    private var strange = 0
    /// How many photos the reader had added after the last one.
    private var photos = 0
    private var arrived: [UInt8]?
    private var lastInView: Double?
    /// A chosen photo is in the sum: its file is wanted, also when it has arrived before.
    private var isChosen = false
    /// One of the photos that were chosen together has been added: there is something to try with all patience when they end.
    private var hasChosenToTry = false
    /// The photo that was read last is a camera frame too small or too blurred to try for the content yet: see `tryScale`.
    private var isHeldBack = false

    public init() {}

    /// Forgets all photos.
    /// - Parameter arrived: the SHA-256 of the file that came last. As long as its picture stays in view, the camera does not deliver it again.
    public func begin(after arrived: [UInt8]? = nil) {
        startOver()
        returnToCamera()
        pictures = TestPictures()
        report = ScanReport()
        self.arrived = arrived
    }

    private func startOver() {
        reader.reset()
        coach = ScanCoach()
        strange = 0
        photos = 0
        isChosen = false
        hasChosenToTry = false
    }

    /// The picture that has already arrived is not in view any more. Nothing of it may count, be shown or be handed on with the next one.
    private func leaveRepeat() {
        guard report.isRepeat else { return }
        startOver()
        pictures = TestPictures()
        report.isRepeat = false
        report.signal = 0
        report.isStuck = false
        report.info.count = 0
        report.hasTestPictures = false
    }

    // MARK: Camera

    /// Adds a camera frame: only the part where the picture is, if that is known.
    /// - Parameters:
    ///   - enlargement: how much the camera has enlarged what the sensor saw; that adds pixels, but no detail.
    ///   - settings: what the camera was set to, for the test pictures.
    ///   - now: seconds on any clock that does not jump.
    public func add(_ planes: FramePlanes, enlargement: Double = 1, settings: TestPictures.Settings = [:], at now: Double) -> ScanReport {
        let area = tracker.area(width: planes.width, height: planes.height)
        let outcome = timed(\.adding) { reader.add(planes, area: area) }
        var info = reader.info
        let look = PictureLook(planes, corners: info.corners)
        tracker.note(corners: info.corners, width: planes.width, height: planes.height)
        if outcome == .added, info.count == 1 { // those before may show another picture
            pictures = TestPictures()
            isChosen = false
            hasChosenToTry = false
        }
        if pictures.wants(outcome, at: now), let copy = planes.copy(of: area) {
            pictures.keep(.init(frame: copy, info: info, area: area, look: look, settings: settings, time: now))
        }

        let lastSeen = lastInView ?? now
        lastInView = outcome == .nothing ? lastSeen : now
        if outcome == .nothing, now - lastSeen >= PictureScan.forgetting {
            arrived = nil
            leaveRepeat()
            info = reader.info
        }
        report.look = look
        let view = ScanCoach.View(
            detail: enlargement > 0 ? info.scale / enlargement : info.scale,
            fill: Double(LuxReader.side) * info.scale / Double(max(1, min(planes.width, planes.height))),
            isEnlarged: enlargement > 1, blue: look?.cb
        )
        note(info, view, at: now)
        isHeldBack = info.outcome == .added && !PictureScan.isWorthATry(after: info)

        let isStrange = outcome == .poor || (outcome == .seen && info.scale >= ScanLimits.wantedDetail)
        strange = isStrange ? strange + 1 : 0
        if strange >= PictureScan.doubts, report.isRepeat {
            leaveRepeat()
            report.advice = ScanCoach().judge(info, view) // about what is in view now, not about the picture that has gone
        }
        if strange >= PictureScan.strangers, coach.signal < ScanLimits.halfway {
            startOver()
            pictures.forgetAdded()
        }
        return report
    }

    /// Whether a camera frame that has just been added is worth a try for the content. See `tryScale`.
    static func isWorthATry(after info: LuxInfo) -> Bool {
        let scaleWanted = 1 + (tryScale - 1) * LuxReader.shared.fullness(ofClass: info.classIndex)
        // A reader that does not say how sharp a photo is has not found it blurred.
        let sharpest = info.sharpness.map { max($0.red, $0.green, $0.blue) } ?? 1
        return info.scale >= scaleWanted && sharpest >= trySharpness || info.count >= tryAnyway
    }

    /// What the camera sees next has nothing to do with where the picture was before, in a photo for example.
    public func returnToCamera() {
        tracker = FrameTracker()
        lens = LensLock()
        lastInView = nil
    }

    // MARK: Photos

    /// Adds a photo or a screenshot that was chosen from the library: 8 bits each of red, green, blue and one more byte.
    /// - Parameter isFirst: of the photos that were chosen together.
    public func add(rgba bytes: UnsafeRawBufferPointer, width: Int, height: Int, stride: Int, isFirst: Bool, at now: Double) -> ScanReport {
        if isFirst {
            leaveRepeat()
            hasChosenToTry = false
        }
        isHeldBack = false // it is all there is: only the camera brings a better one by itself
        let before = reader.info.count
        var outcome = PhotoOutcome.nothing
        for area in PhotoArea.searches(width: width, height: height) {
            outcome = timed(\.adding) { reader.add(rgba: bytes, width: width, height: height, stride: stride, area: area) }
            if outcome != .nothing { break }
        }
        let info = reader.info, view = ScanCoach.View(detail: info.scale)
        if outcome == .added {
            isChosen = true // whoever chooses a photo wants what is in it, also when that has arrived before
            hasChosenToTry = true
            if info.count == 1 { if before > 0 { pictures = TestPictures() } else { pictures.forgetAdded() } }
        }
        report.look = nil
        note(info, view, isFromCamera: false, at: now)
        // About this one photo, and not kept calm for the eye like the advice on what the camera sees. One that was not added is judged by
        // itself: how far the others have come does not make it any better.
        switch outcome {
        case .nothing: report.advice = .showCorners
        case .added: report.advice = coach.judge(info, view)
        case .seen, .poor: report.advice = ScanCoach().judge(info, view)
        }
        return report
    }

    // MARK: Solving

    /// Tries to get the file out of the photos so far. nil when that has no chance yet, or when the last camera frame is not worth it.
    /// - Parameter isLast: none of the photos that were chosen together will follow, so what they have added is tried with all patience.
    ///   That happens once, however often it is asked for, and not at all when none of them was added: what the camera had seen before
    ///   them has had its tries, or gets them when the camera goes on.
    public func solve(isLast: Bool = false) -> ScanReport? {
        let isTime = isLast ? hasChosenToTry && reader.hasUntriedPhotos : report.info.outcome == .added && !isHeldBack && reader.isTimeToSolve
        if isLast { hasChosenToTry = false } // they have ended: photos that are chosen later are judged by themselves
        guard !report.isRepeat, isTime else { return nil }
        report.figures.solves += 1
        let isDone = timed(\.solving) { reader.solve(effort: isLast ? 4 : 3) }
        lastInView = nil // no frame was looked at in the meantime
        report.info = reader.info
        coach.noteSignal(report.info)
        report.signal = coach.signal
        report.isStuck = coach.isStuck
        guard isDone, let payload = reader.payload else { return report }

        do {
            let file = try LuxPayload.unpack(payload)
            report.isRepeat = !isChosen && file.sha256 == arrived
            // The picture that has already arrived stays in the reader, which then notices the next one at its first photo.
            if report.isRepeat { return report }
            report.ending = .file(file)
        } catch {
            report.ending = .refused(error as? TransferError ?? .envelopeMalformed)
            report.signal = 0
            report.info.count = 0
        }
        startOver()
        return report
    }

    // MARK: Test pictures

    /// The last photos in one file. See `TestPictures`.
    public func testPictures(report: Data) throws -> Data? {
        try pictures.archive(report: report)
    }

    // MARK: Steps

    private func note(_ info: LuxInfo, _ view: ScanCoach.View, isFromCamera: Bool = true, at now: Double) {
        switch info.outcome {
        case .nothing: report.figures.nothing += 1
        case .seen: report.figures.seen += 1
        case .added:
            report.figures.added += 1
            if info.count <= photos { report.isRepeat = false } // the reader has started over: this is another picture
            photos = info.count
        case .poor: report.figures.poor += 1
        }
        // A photo from the library that was not added says nothing about what the camera sees next.
        if isFromCamera || info.outcome == .added { coach.note(info, view, at: now) }
        lens.note(info)
        report.info = info
        report.detail = info.outcome == .nothing ? 0 : view.detail
        report.advice = coach.advice
        report.signal = coach.signal
        report.isStuck = coach.isStuck
        // A lens that is held while nothing gets better may be held at the wrong place.
        report.holdsLens = lens.isWanted && !coach.isStuck
        report.hasTestPictures = !pictures.isEmpty
        report.ending = nil
    }

    private func timed<Result>(_ kind: WritableKeyPath<ScanFigures, ScanFigures.Median>, _ work: () -> Result) -> Result {
        let started = DispatchTime.now().uptimeNanoseconds
        let result = work()
        report.figures[keyPath: kind].note(Double(DispatchTime.now().uptimeNanoseconds - started) / 1_000_000)
        return result
    }
}
