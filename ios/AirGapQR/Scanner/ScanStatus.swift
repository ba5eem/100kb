import AGQRKit
import Foundation

/// What the scanner panel shows, as plain values: the views only lay these out.
struct ScanStatus: Equatable {
    enum Kind: Equatable {
        /// The camera is not running yet.
        case starting
        /// The camera runs and no transfer code has been read.
        case searching
        /// Still nothing after `tipsAfter` seconds: show what usually helps.
        case tips
        /// Pieces are arriving.
        case receiving
        /// A transfer is under way, but its code has not been read for `lostSightAfter` seconds.
        case lostSight
        /// The code in view is still the one of the file that arrived last.
        case alreadyReceived
        /// Something else has the camera for the moment.
        case paused
        /// The code in view comes from a sender this app is too old for.
        case newerSender
        /// Every piece has arrived and the file is being written.
        case saving
    }

    /// Seconds without any read before the tips appear.
    static let tipsAfter: TimeInterval = 4
    /// Seconds without a read of the transfer in progress before the panel says so.
    static let lostSightAfter: TimeInterval = 1.5

    var kind: Kind = .starting
    /// True once a transfer has started; the fields below are meaningful only then.
    var hasProgress = false
    /// 0...1.
    var fraction: Double = 0
    /// "73%".
    var percentText = ""
    /// "61 of 83 pieces".
    var piecesText = ""
    /// "9 new pieces per second"; empty while nothing is being read.
    var rateText = ""
    /// "About 3 seconds left"; empty when unknown.
    var timeLeftText = ""
    /// The size of the transfer, "97.66 KiB".
    var sizeText = ""
    /// The same figures as one sentence for VoiceOver.
    var spokenProgress = ""
}

extension ScanStatus {
    /// - Parameters:
    ///   - snapshot: the receiver's state.
    ///   - isCameraRunning: false while the camera is starting or paused.
    ///   - isInterrupted: true while something else has the camera.
    ///   - searchingFor: seconds the camera has been running, at most; it cannot have lost sight of a code before.
    ///   - newPiecesPerSecond: the smoothed rate of new pieces (the snapshot's own figure jumps too much to read).
    init(snapshot: Receiver.Snapshot, isCameraRunning: Bool, isInterrupted: Bool, searchingFor: TimeInterval, newPiecesPerSecond: Double) {
        let rate = newPiecesPerSecond.isFinite ? max(0, newPiecesPerSecond) : 0

        switch snapshot.phase {
        case .completed:
            kind = .saving
        case .failed:
            kind = .receiving
        case .receiving:
            if !isCameraRunning {
                kind = .starting
            } else if isInterrupted {
                kind = .paused
            } else if min(snapshot.sinceLastRead ?? 0, searchingFor) <= ScanStatus.lostSightAfter {
                kind = .receiving
            } else if snapshot.newerProtocolVersion != nil {
                kind = .newerSender
            } else {
                kind = .lostSight
            }
        case .searching:
            if !isCameraRunning {
                kind = .starting
            } else if isInterrupted {
                kind = .paused
            } else if snapshot.showsFinishedTransfer {
                kind = .alreadyReceived
            } else if snapshot.newerProtocolVersion != nil {
                kind = .newerSender
            } else if searchingFor >= ScanStatus.tipsAfter {
                kind = .tips
            } else {
                kind = .searching
            }
        }

        guard let progress = snapshot.progress else { return }
        hasProgress = true
        fraction = min(1, max(0, progress.fraction))
        // Rounded down, so that 100% appears only when every piece is in.
        let percent = Int((fraction * 100).rounded(.down))
        percentText = "\(percent)%"
        let noun = progress.blockCount == 1 ? "piece" : "pieces"
        piecesText = "\(DisplayFormat.grouped(progress.rank)) of \(DisplayFormat.grouped(progress.blockCount)) \(noun)"
        sizeText = DisplayFormat.bytes(progress.blobLength)

        var spoken = ["\(percent) percent", piecesText]
        if kind == .receiving {
            let wholeRate = Int(min(rate, 1000).rounded())
            if wholeRate == 1 {
                rateText = "1 new piece per second"
            } else if wholeRate > 1 {
                rateText = "\(wholeRate) new pieces per second"
            } else {
                rateText = "No new pieces. Is the code moving?"
            }
            spoken.append(rateText)
            if snapshot.secondsRemaining != nil, rate >= 0.5 {
                timeLeftText = DisplayFormat.timeLeft(Double(progress.blockCount - progress.rank) / rate)
                spoken.append(timeLeftText)
            }
        }
        spokenProgress = spoken.joined(separator: ", ")
    }
}
