import Foundation

/// The scanner's thread-safe front door. Camera and Vision threads push what they read with
/// `ingest`; the user interface polls `snapshot` a few times a second.
///
/// Time is passed in (seconds on any monotonic clock, for example `ProcessInfo.systemUptime`) so
/// that the behaviour is the same in tests and on the phone.
public final class Receiver: @unchecked Sendable {
    public enum Phase: Equatable, Sendable {
        /// No AGQR frame has been read yet.
        case searching
        /// Frames of a transfer are being collected.
        case receiving
        /// The file arrived and passed every check.
        case completed(ReceivedFile)
        /// Enough frames arrived, but the result failed a check.
        case failed(TransferError)
    }

    public struct Snapshot: Equatable, Sendable {
        public var phase: Phase = .searching
        public var progress: TransferSession.Progress?
        public var statistics = TransferSession.Statistics()
        /// Frames of the current transfer read during the last second, repeats included: what the
        /// camera and the QR reader manage together.
        public var readsPerSecond = 0.0
        /// Frames during the last second that brought the transfer forward.
        public var newPerSecond = 0.0
        /// Seconds since the first frame of this transfer; stops counting when the transfer ends.
        public var elapsed: TimeInterval?
        /// Seconds since a frame of this transfer was last read (nil before the first).
        public var sinceLastRead: TimeInterval?
        /// Seconds since the transfer last moved forward (nil before the first frame).
        public var sinceLastProgress: TimeInterval?
        /// Set while frames of a protocol version newer than this app are in view.
        public var newerProtocolVersion: UInt8?
        /// True while the code in view is the one of the file received before `resetForAnother`.
        public var showsFinishedTransfer = false

        /// Estimated seconds until the transfer completes at the current pace; nil when unknown.
        public var secondsRemaining: TimeInterval? {
            guard phase == .receiving, let progress, newPerSecond > 0 else { return nil }
            return Double(progress.blockCount - progress.rank) / newPerSecond
        }

        public init() {}
    }

    /// How long a "newer protocol" sighting stays in the snapshot after the last such frame.
    public static let newerProtocolHold: TimeInterval = 3
    static let rateWindow: TimeInterval = 1
    /// After `resetForAnother`, the file received last is accepted again once its code has been out of view
    /// for this long.
    public static let finishedTransferHold: TimeInterval = 2
    /// The camera needs a moment before the first frame, so the first sighting may come this late.
    static let finishedTransferFirstSight: TimeInterval = 5

    /// Held while frames are decoded. Rebuilding and checking a big file takes a while, and `snapshot`,
    /// which the main thread calls, must not wait for that: it only ever takes `lock`.
    /// Always taken before `lock`, never after.
    private let decoding = NSLock()
    private let session: TransferSession

    private struct FinishedTransfer {
        let sessionID: UInt32
        let blobLength: Int
        /// `.infinity` while the camera is off.
        var ignoredUntil: TimeInterval
    }

    /// Guards everything below.
    private let lock = NSLock()
    private var finished: FinishedTransfer?
    /// Of the transfer the figures below belong to.
    private var transfer: TransferSession.Progress?
    private var progress: TransferSession.Progress?
    private var statistics = TransferSession.Statistics()
    private var finishedSeenAt: TimeInterval?
    private var phase = Phase.searching
    private var startedAt: TimeInterval?
    private var endedAt: TimeInterval?
    private var lastReadAt: TimeInterval?
    private var lastProgressAt: TimeInterval?
    private var readTimes: [TimeInterval] = []
    private var newTimes: [TimeInterval] = []
    private var newerVersion: (version: UInt8, at: TimeInterval)?

    public init(limits: TransferSession.Limits = TransferSession.Limits()) {
        session = TransferSession(limits: limits)
    }

    /// Hands over the text of every QR code read from one camera frame. Safe to call from any thread.
    /// Returns true when this call completed (or failed) the transfer.
    @discardableResult
    public func ingest(_ payloads: [String], at now: TimeInterval) -> Bool {
        decoding.lock()
        defer { decoding.unlock() }
        var ended = false
        for text in payloads where !belongsToFinishedTransfer(text, at: now) {
            let event = session.ingest(text)
            lock.lock()
            if record(event, at: now) { ended = true }
            lock.unlock()
        }
        lock.lock()
        trim(&readTimes, now: now)
        trim(&newTimes, now: now)
        lock.unlock()
        return ended
    }

    /// Call with `decoding` held.
    private func belongsToFinishedTransfer(_ text: String, at now: TimeInterval) -> Bool {
        lock.lock()
        let isWaiting = finished != nil
        lock.unlock()
        guard isWaiting, case .frame(let frame) = Frame.inspect(digits: text) else { return false }
        lock.lock()
        defer { lock.unlock() }
        guard let last = finished, frame.sessionID == last.sessionID, frame.blobLength == last.blobLength,
            now <= last.ignoredUntil
        else {
            // The next file, or the same one after its code was out of view: from here on nothing is held back.
            finished = nil
            return false
        }
        if last.ignoredUntil < .infinity {
            finished?.ignoredUntil = now + Receiver.finishedTransferHold
        }
        finishedSeenAt = now
        return true
    }

    /// Call with both locks held. Returns true when the event ended the transfer.
    private func record(_ event: TransferSession.Event, at now: TimeInterval) -> Bool {
        progress = session.progress
        statistics = session.statistics
        switch event {
        case .ignored, .foreign, .finished:
            return false
        case .unsupportedVersion(let version):
            newerVersion = (version, now)
            return false
        case .duplicate, .redundant, .accepted, .completed, .failed:
            break
        }
        // a frame of the transfer in progress
        finishedSeenAt = nil
        if startedAt == nil || progress?.isSameTransfer(as: transfer) != true {
            // first frame, or the session followed the sender to another transfer
            transfer = progress
            startedAt = now
            lastProgressAt = now
            readTimes.removeAll(keepingCapacity: true)
            newTimes.removeAll(keepingCapacity: true)
        }
        phase = .receiving
        lastReadAt = now
        readTimes.append(now)
        switch event {
        case .accepted:
            lastProgressAt = now
            newTimes.append(now)
            return false
        case .completed(let file):
            lastProgressAt = now
            newTimes.append(now)
            phase = .completed(file)
            endedAt = now
            return true
        case .failed(let error):
            phase = .failed(error)
            endedAt = now
            return true
        default:
            return false
        }
    }

    /// The state to show right now. Safe to call from any thread.
    public func snapshot(at now: TimeInterval) -> Snapshot {
        lock.lock()
        defer { lock.unlock() }
        var result = Snapshot()
        result.phase = phase
        result.progress = progress
        result.statistics = statistics
        let running = endedAt == nil
        if running {
            result.readsPerSecond = rate(readTimes, now: now)
            result.newPerSecond = rate(newTimes, now: now)
        }
        if let startedAt { result.elapsed = max(0, (endedAt ?? now) - startedAt) }
        if let lastReadAt { result.sinceLastRead = max(0, (endedAt ?? now) - lastReadAt) }
        if let lastProgressAt { result.sinceLastProgress = max(0, (endedAt ?? now) - lastProgressAt) }
        if let newerVersion, now - newerVersion.at <= Receiver.newerProtocolHold {
            result.newerProtocolVersion = newerVersion.version
        }
        if let finishedSeenAt, now - finishedSeenAt <= Receiver.finishedTransferHold {
            result.showsFinishedTransfer = true
        }
        return result
    }

    /// Forgets the transfer; the next valid frame starts a new one.
    public func reset() {
        decoding.lock()
        defer { decoding.unlock() }
        lock.lock()
        finished = nil
        lock.unlock()
        startOver()
    }

    /// Forgets the transfer and waits for another one. The sender usually still shows the file that has just
    /// arrived; without this it would simply arrive again, a short text before the user can point the camera
    /// elsewhere. It is accepted again after its code has been out of view for a moment. After a transfer
    /// that failed this is the same as `reset`.
    public func resetForAnother(at now: TimeInterval) {
        decoding.lock()
        defer { decoding.unlock() }
        lock.lock()
        if case .completed = phase, let progress {
            finished = FinishedTransfer(
                sessionID: progress.sessionID,
                blobLength: progress.blobLength,
                ignoredUntil: now + Receiver.finishedTransferFirstSight
            )
        } else {
            finished = nil
        }
        lock.unlock()
        startOver()
    }

    /// Call when the camera stops, whoever stopped it. A code that cannot be seen now has not gone out of view,
    /// so what `resetForAnother` holds back stays held back until `viewResumed`.
    public func viewPaused(at now: TimeInterval) {
        lock.lock()
        defer { lock.unlock() }
        guard let last = finished else { return }
        if now <= last.ignoredUntil {
            finished?.ignoredUntil = .infinity
        } else {
            finished = nil
        }
    }

    /// Call before the camera starts, or when an interruption has ended.
    public func viewResumed(at now: TimeInterval) {
        lock.lock()
        defer { lock.unlock() }
        guard let last = finished else { return }
        if now <= last.ignoredUntil {
            finished?.ignoredUntil = now + Receiver.finishedTransferFirstSight
        } else {
            finished = nil
        }
    }

    /// Call with `decoding` held.
    private func startOver() {
        session.reset()
        lock.lock()
        defer { lock.unlock() }
        progress = session.progress
        statistics = session.statistics
        finishedSeenAt = nil
        phase = .searching
        transfer = nil
        startedAt = nil
        endedAt = nil
        lastReadAt = nil
        lastProgressAt = nil
        readTimes.removeAll()
        newTimes.removeAll()
        newerVersion = nil
    }

    private func trim(_ times: inout [TimeInterval], now: TimeInterval) {
        let cutoff = now - Receiver.rateWindow
        if let first = times.first, first < cutoff {
            times.removeAll { $0 < cutoff }
        }
    }

    private func rate(_ times: [TimeInterval], now: TimeInterval) -> Double {
        let cutoff = now - Receiver.rateWindow
        return Double(times.reduce(0) { $1 >= cutoff && $1 <= now ? $0 + 1 : $0 }) / Receiver.rateWindow
    }
}
