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

    private let lock = NSLock()
    private let session: TransferSession
    private var phase = Phase.searching
    private var sessionID: UInt32?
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
        lock.lock()
        defer { lock.unlock() }
        var ended = false
        for text in payloads {
            let event = session.ingest(text)
            switch event {
            case .ignored, .foreign, .finished:
                continue
            case .unsupportedVersion(let version):
                newerVersion = (version, now)
                continue
            case .duplicate, .redundant, .accepted, .completed, .failed:
                break
            }
            // a frame of the transfer in progress
            if session.progress?.sessionID != sessionID || startedAt == nil {
                // first frame, or the session followed the sender to another transfer
                sessionID = session.progress?.sessionID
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
            case .completed(let file):
                lastProgressAt = now
                newTimes.append(now)
                phase = .completed(file)
                endedAt = now
                ended = true
            case .failed(let error):
                phase = .failed(error)
                endedAt = now
                ended = true
            default:
                break
            }
        }
        trim(&readTimes, now: now)
        trim(&newTimes, now: now)
        return ended
    }

    /// The state to show right now. Safe to call from any thread.
    public func snapshot(at now: TimeInterval) -> Snapshot {
        lock.lock()
        defer { lock.unlock() }
        var result = Snapshot()
        result.phase = phase
        result.progress = session.progress
        result.statistics = session.statistics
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
        return result
    }

    /// Forgets the transfer; the next valid frame starts a new one.
    public func reset() {
        lock.lock()
        defer { lock.unlock() }
        session.reset()
        phase = .searching
        sessionID = nil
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
