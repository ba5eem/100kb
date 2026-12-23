/// The receive-side state machine. Feed it the text of every QR code the camera decodes, in any
/// order, with any repeats or gaps; it reports progress and, once enough frames arrived, the file.
///
/// Not thread-safe: call it from one serial queue.
public final class TransferSession {
    /// Bounds that protect the app from a hostile or broken sender.
    public struct Limits: Equatable, Sendable {
        /// Largest blob (envelope + possibly compressed content) the session will start collecting.
        public var maxBlobLength: Int
        /// Largest decompressed file the session will produce.
        public var maxContentLength: Int

        public init(maxBlobLength: Int = Frame.maxBlobLength, maxContentLength: Int = Envelope.maxContentLength) {
            self.maxBlobLength = maxBlobLength
            self.maxContentLength = maxContentLength
        }
    }

    /// What one scanned code did.
    public enum Event: Equatable, Sendable {
        /// Not an AGQR frame (some other QR code, or a damaged read caught by the CRC), or too large to accept.
        case ignored
        /// An intact AGQR frame of a protocol version this app does not speak: the sender is newer.
        case unsupportedVersion(UInt8)
        /// A valid frame that belongs to a different transfer than the one in progress.
        case foreign
        /// A frame number that was already processed.
        case duplicate
        /// A new frame that added no information (linearly dependent on what we have).
        case redundant
        /// A new frame that brought the transfer one block closer to done.
        case accepted
        /// The last missing piece arrived and the file passed all checks.
        case completed(ReceivedFile)
        /// Enough frames arrived but the result is unusable.
        case failed(TransferError)
        /// The session already completed or failed; call `reset()` to receive again.
        case finished
    }

    public struct Progress: Equatable, Sendable {
        public let sessionID: UInt32
        /// Bytes being transferred (envelope included).
        public let blobLength: Int
        /// Payload bytes per frame.
        public let blockSize: Int
        /// Frames needed in the best case (K).
        public let blockCount: Int
        /// Independent frames collected so far (0...blockCount).
        public let rank: Int

        /// The same file at another code size is another transfer.
        public func isSameTransfer(as other: Progress?) -> Bool {
            sessionID == other?.sessionID && blobLength == other?.blobLength && blockSize == other?.blockSize
        }

        public var fraction: Double { blockCount == 0 ? 0 : Double(rank) / Double(blockCount) }
    }

    public struct Statistics: Equatable, Sendable {
        public var accepted = 0
        public var redundant = 0
        public var duplicate = 0
        public var foreign = 0
        public var unsupported = 0
        public var ignored = 0
    }

    /// The session abandons the transfer in progress once it has seen this many DIFFERENT frames of one
    /// other transfer without a single NEW frame of its own in between (the sender moved on to another
    /// file or density). Matches SWITCH_AFTER_FOREIGN_FRAMES in the JavaScript reference.
    public static let switchAfterForeignFrames = 4
    /// For how many other transfers those frames are counted at the same time; the oldest makes room.
    static let foreignTransfersRemembered = 4
    /// How many frame numbers the session remembers for telling repeats from new frames.
    public static let seenLimit = 65536

    public let limits: Limits
    public private(set) var statistics = Statistics()
    public private(set) var isFinished = false

    struct Key: Equatable {
        let sessionID: UInt32
        let blobLength: Int
        let blockSize: Int
    }

    private var key: Key?
    private var decoder: FountainDecoder?
    private var finalProgress: Progress?
    private var seen = Set<UInt32>()
    /// The frame numbers seen of other transfers, oldest transfer first.
    private(set) var foreignTransfers: [(key: Key, sequences: Set<UInt32>)] = []

    public init(limits: Limits = Limits()) {
        self.limits = limits
    }

    /// Nil until the first valid frame has been seen.
    public var progress: Progress? {
        if let finalProgress { return finalProgress }
        guard let key, let decoder else { return nil }
        return Progress(sessionID: key.sessionID, blobLength: key.blobLength, blockSize: key.blockSize, blockCount: decoder.blockCount, rank: decoder.rank)
    }

    /// Forgets everything; the next valid frame starts a new transfer.
    public func reset() {
        key = nil
        decoder = nil
        seen.removeAll()
        foreignTransfers.removeAll()
        finalProgress = nil
        statistics = Statistics()
        isFinished = false
    }

    /// Returns how many different frames of that other transfer have been seen.
    private func countForeign(_ sequence: UInt32, of key: Key) -> Int {
        if let index = foreignTransfers.firstIndex(where: { $0.key == key }) {
            foreignTransfers[index].sequences.insert(sequence)
            return foreignTransfers[index].sequences.count
        }
        if foreignTransfers.count >= TransferSession.foreignTransfersRemembered {
            foreignTransfers.removeFirst()
        }
        foreignTransfers.append((key, [sequence]))
        return 1
    }

    /// Processes the text of one scanned QR code.
    @discardableResult
    public func ingest(_ text: String) -> Event {
        if isFinished { return .finished }
        let frame: Frame
        switch Frame.inspect(digits: text) {
        case .frame(let parsed) where parsed.blobLength <= limits.maxBlobLength:
            frame = parsed
        case .unsupportedVersion(let version):
            statistics.unsupported += 1
            return .unsupportedVersion(version)
        default:
            statistics.ignored += 1
            return .ignored
        }
        let frameKey = Key(sessionID: frame.sessionID, blobLength: frame.blobLength, blockSize: frame.blockSize)
        if let current = key, current != frameKey {
            statistics.foreign += 1
            if countForeign(frame.sequence, of: frameKey) < TransferSession.switchAfterForeignFrames { return .foreign }
            key = nil // the sender moved on to another transfer: follow it
        }
        if key == nil {
            key = frameKey
            decoder = FountainDecoder(blockCount: frame.blockCount, blockSize: frame.blockSize)
            seen.removeAll()
        }
        guard !seen.contains(frame.sequence) else {
            statistics.duplicate += 1
            return .duplicate
        }
        // Only a new frame shows that the sender is still on this transfer: a still code that was read first
        // repeats for ever, and must not hold up the one running next to it.
        foreignTransfers.removeAll(keepingCapacity: true)
        if seen.count >= TransferSession.seenLimit {
            seen.removeAll(keepingCapacity: true) // a forgotten repeat is still harmless: it adds no rank
        }
        seen.insert(frame.sequence)
        guard decoder?.add(sequence: frame.sequence, payload: frame.payload) == true else {
            statistics.redundant += 1
            return .redundant
        }
        statistics.accepted += 1
        guard decoder?.isComplete == true else { return .accepted }

        isFinished = true
        finalProgress = progress
        guard let blob = decoder?.solve(byteCount: frame.blobLength) else {
            return .failed(.blobChecksumMismatch)
        }
        decoder = nil // release the working rows; the result owns the data now
        guard Frame.readU32(SHA256.hash(blob), 0) == frame.sessionID else {
            return .failed(.blobChecksumMismatch)
        }
        do {
            return .completed(try Envelope.parse(blob, maxContentLength: limits.maxContentLength))
        } catch let error as TransferError {
            return .failed(error)
        } catch {
            return .failed(.envelopeMalformed)
        }
    }
}
