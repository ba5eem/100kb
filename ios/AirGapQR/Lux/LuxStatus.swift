import Foundation
import Lux

/// What the panel under the finder says, as plain values: the views only lay these out.
struct LuxStatus: Equatable {
    var title = "Starting the camera"
    var detail = ""
    /// 0...1, for the bar.
    var signal = 0.0
    /// "63%".
    var signalText = "0%"
    /// "3 photos added".
    var photosText = "No photos added yet"
    /// The picture is in view and helps: the marks of the finder light up.
    var isReading = false
    /// Holding on does not help any more, so the person is asked for test pictures.
    var offersTestPictures = false

    /// The same figures with another message: they stay on the screen while nothing new is read.
    func saying(_ title: String, _ detail: String = "") -> LuxStatus {
        var next = self
        next.title = title
        next.detail = detail
        next.isReading = false
        next.offersTestPictures = false
        return next
    }

    var starting: LuxStatus {
        saying(LuxStatus().title)
    }

    var stopped: LuxStatus {
        saying("The camera is off", "Tap Start to go on. What has been read so far is kept.")
    }

    var paused: LuxStatus {
        saying("The camera is paused", "Something else is using it, or the iPhone is too warm. Scanning goes on by itself.")
    }

    var saving: LuxStatus {
        var next = saying("Saving the file")
        next.signal = 1
        next.signalText = "100%"
        return next
    }

    /// A photo that is not quite sharp keeps the reader busy for a long time: nobody should think that the app has stopped.
    func reading(photo: Int, of count: Int) -> LuxStatus {
        let title = count == 1 ? "Reading the photo" : "Reading photo \(photo) of \(count)"
        return saying(title, "A sharp one takes a few seconds, a blurred one up to a minute.")
    }

    /// Takes over how far the scan has come. 100% only appears when the file is there.
    mutating func count(_ report: ScanReport) {
        guard report.info.count > 0 else { return }
        let percent = min(99, max(0, Int(report.signal * 100)))
        signal = Double(percent) / 100
        signalText = "\(percent)%"
        photosText = report.info.count == 1 ? "1 photo added" : "\(report.info.count) photos added"
    }
}

extension LuxStatus {
    /// - Parameters:
    ///   - nearestFocusMM: the closest distance at which the camera gets sharp, -1 when it is not known.
    init(_ report: ScanReport, nearestFocusMM: Int) {
        let distance = LuxStatus.distance(nearestFocusMM)
        if report.isRepeat {
            title = "This file has already arrived"
            detail = "Show the next picture. To receive this one again, point the camera away for a moment."
            return
        }
        switch report.advice {
        case .aim:
            title = "Point the camera at the picture"
            detail = "Fit all of it into the square."
        case .showCorners:
            title = "No picture found yet"
            detail = "Show all four corners in the square, turn the other screen's brightness up, avoid reflections, and stay \(distance) away."
        case .goCloser:
            title = "Go closer"
            detail = "But stay \(distance) away: any closer the camera cannot focus."
        case .useWideView:
            title = "Tap 1x, then go closer"
            detail = "Stay \(distance) away: any closer the camera cannot focus."
        case .sharpen:
            title = "Hold still, or move back a little"
            detail = "The picture is not sharp yet. If it stays like this, wipe the lens."
        case .nightMode:
            title = "Turn off night mode on the other screen"
            detail = "Night Shift and the like take away the blue light that is needed here."
        case .holdStill:
            title = "Hold still"
            detail = "Reading the picture."
        case .moreLight:
            title = "Turn the other screen's brightness up"
            detail = "Turn it away from lamps and windows, or show the picture on a larger screen."
        }
        // The fullest picture asks more of the camera than some pairs of phone and screen can give.
        if report.isStuck, report.info.classIndex < LuxStatus.easyClass {
            detail += " Or show less: a file of up to 32 KB is much easier to read."
        }
        isReading = report.info.outcome == .added
        offersTestPictures = report.isStuck
        count(report)
    }

    /// Pictures of this class and those after it hold no more than 34 KB.
    private static let easyClass = 4

    /// "at least 15 cm".
    static func distance(_ nearestFocusMM: Int) -> String {
        guard nearestFocusMM > 0 else { return "15 to 20 cm" }
        return "at least \((nearestFocusMM + 9) / 10) cm"
    }

    /// Why chosen photos were not enough, and what helps.
    /// - Parameters:
    ///   - report: on the best of them; nil when none could be opened.
    ///   - unopened: how many of them could not be opened.
    static func verdict(on report: ScanReport?, of count: Int, unopened: Int, nearestFocusMM: Int) -> String {
        let howToOpen = "A photo that is only in iCloud has to be opened in Photos first."
        guard let report else {
            let photo = count == 1 ? "This photo could not be opened." : "None of these photos could be opened."
            return "\(photo) \(howToOpen)"
        }
        let why = whyNotEnough(report, isOne: count - unopened == 1, nearestFocusMM: nearestFocusMM)
        return unopened == 0 ? why : "\(why) \(unopened) of the \(count) photos could not be opened. \(howToOpen)"
    }

    private static func whyNotEnough(_ report: ScanReport, isOne: Bool, nearestFocusMM: Int) -> String {
        let photo = isOne ? "The photo" : "The photos"
        let was = isOne ? "was" : "were"
        switch report.advice {
        case .aim, .showCorners:
            return "\(photo) did not show the whole picture. All four corners must be visible, without reflections."
        case .goCloser, .useWideView:
            return "\(photo) showed the picture too small. Take one from closer, but \(distance(nearestFocusMM)) away."
        case .sharpen:
            return "\(photo) \(was) not sharp enough. Hold still, or move back a little."
        case .nightMode:
            return "\(photo) lacked blue light. Turn off night mode on the other screen."
        case .holdStill, .moreLight:
            return "\(photo) \(was) not enough. Add another one, or go on with the camera."
        }
    }
}
