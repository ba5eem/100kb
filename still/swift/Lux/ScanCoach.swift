import Foundation

/// The numbers behind the advice, all in one place. They come from simulated photos; real ones will move them.
public enum ScanLimits {
    /// Sensor pixels per module that are wanted. Below it, going closer helps more than anything else.
    public static let wantedDetail = 4.0
    /// This is enough to begin with: a phone with 12 megapixels gets hardly more, and often it does. Only a try to solve can tell.
    public static let fairDetail = 3.0
    /// And it stays enough when that try has given this share of the signal: more photos will do the rest.
    public static let halfway = 0.5
    /// The share of the finder that a picture can fill without the hand losing it over the edge again and again.
    public static let full = 0.8
    /// Below this in all three colours a photo is blurred: a soft but readable one has 0.45, a sharp one 0.8 and more.
    public static let blurred = 0.4
    /// Blue is weak when it has less than this share of the sharpness that red and green have.
    public static let weakBlue = 0.55
    /// The picture is grey on average, whatever it holds. With less blue than this (128 is grey) the screen is in a night mode.
    public static let yellowish = 112.0
    /// With this share of the signal a few more photos are enough, and nobody should move for better ones.
    public static let almostThere = 0.75
    /// The signal has risen when it has grown by this much.
    public static let rise = 0.01
    /// Photos added without a rise before waiting longer is given up as useless.
    public static let photosWithoutRise = 10
    /// Seconds without the picture before the advice says what usually helps.
    public static let searchTime = 3.0
    /// Seconds an advice stays at least, so that it can be read.
    public static let adviceTime = 1.5
}

/// Says what to do next, from what the reader has seen: one advice at a time, and calmly.
public struct ScanCoach: Sendable {
    public enum Advice: Equatable, Sendable {
        /// Nothing has been seen yet: point the camera at the picture.
        case aim
        /// Still nothing after a while: all four corners in the square, brightness up, no reflections.
        case showCorners
        /// The picture is too small in the photo.
        case goCloser
        /// It fills the finder and is still too small, because the camera only enlarges at this zoom: without zoom the phone can go closer.
        case useWideView
        /// Large enough, but not sharp.
        case sharpen
        /// The blue light is missing: a night mode is on.
        case nightMode
        /// All is well.
        case holdStill
        /// All looks well, and yet the signal does not rise.
        case moreLight
    }

    public private(set) var advice = Advice.aim
    /// The best share so far of the signal that the content takes, 0...1.
    public private(set) var signal = 0.0
    /// So many photos have been added without a rise of the signal that more of the same will not help.
    public private(set) var isStuck = false

    private var adviceSince = -Double.infinity
    private var candidate = Advice.aim
    private var searchingSince: Double?
    private var count = 0
    /// The signal when it last rose, and the photos there were then.
    private var level = 0.0
    private var countAtRise = 0

    public init() {}

    /// What is known about a photo besides what the reader says.
    public struct View: Equatable, Sendable {
        /// Sensor pixels per module: `LuxInfo.scale` without what the camera has only enlarged.
        public var detail: Double
        /// How much of the finder's width the picture fills.
        public var fill: Double
        /// The camera enlarges what the sensor sees.
        public var isEnlarged: Bool
        /// Mean of Cb over the picture, where it is known. See `ScanLimits.yellowish`.
        public var blue: Double?

        public init(detail: Double, fill: Double = 0, isEnlarged: Bool = false, blue: Double? = nil) {
            self.detail = detail
            self.fill = fill
            self.isEnlarged = isEnlarged
            self.blue = blue
        }
    }

    /// To be called for each photo that has been read.
    /// - Parameter now: seconds on any clock that does not jump.
    public mutating func note(_ info: LuxInfo, _ view: View, at now: Double) {
        guard info.outcome != .nothing else {
            let since = searchingSince ?? now
            searchingSince = since
            if now - since >= ScanLimits.searchTime { offer(.showCorners, at: now) }
            return
        }
        let wasSearching = searchingSince != nil || advice == .aim
        searchingSince = nil

        if info.outcome == .added, info.count <= count { // the reader has begun with another picture
            signal = 0
            level = 0
            countAtRise = 0
        }
        count = info.count
        isStuck = count - countAtRise >= ScanLimits.photosWithoutRise

        let next = judge(info, view)
        if wasSearching {
            show(next, at: now) // the picture has come into view: that is worth saying at once
        } else {
            offer(next, at: now)
        }
    }

    /// To be called after each try to solve.
    public mutating func noteSignal(_ info: LuxInfo) {
        guard info.need > 0, info.count > 0 else { return }
        let share = min(1, max(0, info.bits / info.need))
        if share >= level + ScanLimits.rise {
            level = share
            countAtRise = info.count
        }
        signal = max(signal, share)
        isStuck = info.count - countAtRise >= ScanLimits.photosWithoutRise
    }

    /// What would have made this photo a better one.
    func judge(_ info: LuxInfo, _ view: View) -> Advice {
        let isAlmostThere = signal >= ScanLimits.almostThere && !isStuck
        let isHelping = signal == 0 || signal >= ScanLimits.halfway && !isStuck
        let enough = isHelping ? ScanLimits.fairDetail : ScanLimits.wantedDetail
        if view.detail < enough, !isAlmostThere {
            return view.isEnlarged && view.fill >= ScanLimits.full ? .useWideView : .goCloser
        }
        // The reader measures the sharpness of a photo only when it adds it.
        guard info.outcome == .added else { return .sharpen }
        if let blue = view.blue, blue < ScanLimits.yellowish { return .nightMode }
        if let sharpness = info.sharpness {
            let others = (sharpness.red + sharpness.green) / 2
            if max(others, sharpness.blue) < ScanLimits.blurred { return .sharpen }
            if sharpness.blue < ScanLimits.weakBlue * others { return .nightMode }
        }
        return isStuck ? .moreLight : .holdStill
    }

    /// Two photos in a row have to ask for the same change: one shaken photo is no reason to tell a person anything.
    private mutating func offer(_ next: Advice, at now: Double) {
        let isAskedTwice = next == candidate || next == .showCorners
        candidate = next
        if next != advice, isAskedTwice, now - adviceSince >= ScanLimits.adviceTime { show(next, at: now) }
    }

    private mutating func show(_ next: Advice, at now: Double) {
        candidate = next
        if next != advice {
            advice = next
            adviceSince = now
        }
    }
}

/// When the camera should keep its focus, exposure and white balance. A lens that goes on searching blurs photo after photo, so it stays where
/// it is once the picture has been added twice in a row, until the picture is lost or the phone has moved.
public struct LensLock: Sendable {
    /// Photos in a row that have to be added before the lock, or refused before its end.
    static let photos = 2
    /// The lens is sharp only for a few per cent of the distance, and the size of the picture says how far the phone has moved.
    static let movement = 0.03
    /// A photo with less than this share of the sharpness at the lock is out of focus.
    static let softening = 0.75

    public private(set) var isWanted = false
    private var good = 0
    private var bad = 0
    private var scale = 0.0
    private var sharpness = 0.0

    public init() {}

    public mutating func note(_ info: LuxInfo) {
        guard info.outcome == .added else {
            good = 0
            bad += 1
            if bad >= LensLock.photos { isWanted = false }
            return
        }
        bad = 0
        good += 1
        let current = info.sharpness.map { ($0.red + $0.green + $0.blue) / 3 } ?? 0
        if !isWanted {
            // Locked while everything is blurred, the lens would never get sharp.
            let isBlurred = info.sharpness != nil && current < ScanLimits.blurred
            guard good >= LensLock.photos, !isBlurred else { return }
            isWanted = true
            scale = info.scale
            sharpness = current
        } else if abs(info.scale - scale) > LensLock.movement * scale || current < LensLock.softening * sharpness {
            isWanted = false
            good = 0
        }
    }
}
