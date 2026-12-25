import AVFoundation
import Lux

/// Reads camera frames and photos, one at a time, on the reader's own queue. A camera frame that arrives while that is busy is dropped, never
/// queued: the next one is newer.
final class LuxScanner: NSObject, AVCaptureVideoDataOutputSampleBufferDelegate, @unchecked Sendable {
    /// Of camera frames, all since the camera last started.
    struct Counters: Equatable, Sendable {
        var delivered = 0          // frames the camera delivered
        var skipped = 0            // frames that came while the reader was busy or resting
        var droppedByCapture = 0   // frames the capture pipeline dropped before us
        var unreadable = 0         // frames whose memory could not be read, or in an unknown pixel format
    }

    /// While there is no picture in view, reading takes a hundredth of a second. More than ten times a second only makes the phone warm.
    private static let shortestInterval = 0.1

    private let reader = LuxReader.shared
    /// Only touched on the reader's queue.
    private let scan = PictureScan()
    private let onReport: @Sendable (ScanReport) -> Void

    private let lock = NSLock()
    // Everything below is guarded by `lock`.
    private var counts = Counters()
    private var isBusy = false
    /// False once a file has arrived, until the next scan begins.
    private var isOpen = true
    private var lastStart = -Double.infinity
    private var device: AVCaptureDevice?
    private var enlargement = 1.0
    private var lastSettings: TestPictures.Settings = [:]

    /// `onReport` is called on the reader's queue after each photo, and once more when solving has taken place.
    init(onReport: @escaping @Sendable (ScanReport) -> Void) {
        self.onReport = onReport
        super.init()
    }

    private func locked<Result>(_ work: () -> Result) -> Result {
        lock.lock()
        defer { lock.unlock() }
        return work()
    }

    // MARK: Camera frames

    func counters() -> Counters {
        locked { counts }
    }

    func resetCounters() {
        locked { counts = Counters() }
    }

    /// Whose frames these are, and how much of them is only enlarged.
    func follow(_ device: AVCaptureDevice, enlargement: Double) {
        locked {
            self.device = device
            self.enlargement = enlargement
        }
    }

    // Called on the serial delegate queue.
    func captureOutput(_ output: AVCaptureOutput, didOutput sampleBuffer: CMSampleBuffer, from connection: AVCaptureConnection) {
        guard let pixelBuffer = CMSampleBufferGetImageBuffer(sampleBuffer) else { return }
        take(pixelBuffer)
    }

    // Frames the capture pipeline discarded itself (late, or it ran out of buffers).
    func captureOutput(_ output: AVCaptureOutput, didDrop sampleBuffer: CMSampleBuffer, from connection: AVCaptureConnection) {
        locked { counts.droppedByCapture += 1 }
    }

    /// Hands the frame to the reader if that is idle, or drops it. Returns at once.
    func take(_ pixelBuffer: CVPixelBuffer) {
        let now = ScanClock.now()
        let isWanted = locked {
            counts.delivered += 1
            guard isOpen, !isBusy, now - lastStart >= LuxScanner.shortestInterval else {
                counts.skipped += 1
                return false
            }
            isBusy = true
            lastStart = now
            return true
        }
        guard isWanted else { return }

        let box = PixelBufferBox(pixelBuffer)
        let settings = readSettings()
        reader.queue.async { [self] in
            // The camera gets its buffer back before the slow part begins.
            let report = autoreleasepool { () -> ScanReport? in
                guard let pixelBuffer = box.take() else { return nil }
                let enlargement = locked { self.enlargement }
                return FramePlanes.lend(pixelBuffer) { scan.add($0, enlargement: enlargement, settings: settings, at: now) }
            }
            if let report {
                onReport(report)
                if let result = scan.solve() {
                    send(result)
                }
            } else {
                locked { counts.unreadable += 1 }
            }
            locked { isBusy = false }
        }
    }

    private func send(_ report: ScanReport) {
        if case .file? = report.ending {
            locked { isOpen = false }
        }
        onReport(report)
    }

    /// What the camera was set to at the last frame that was read.
    func settings() -> TestPictures.Settings {
        locked { lastSettings }
    }

    private func readSettings() -> TestPictures.Settings {
        guard let device = locked({ self.device }) else { return [:] }
        let gains = device.deviceWhiteBalanceGains
        let settings: TestPictures.Settings = [
            "zoom": Double(device.videoZoomFactor),
            "lensPosition": Double(device.lensPosition),
            "iso": Double(device.iso),
            "exposureMS": CMTimeGetSeconds(device.exposureDuration) * 1000,
            "exposureOffset": Double(device.exposureTargetOffset),
            "redGain": Double(gains.redGain),
            "greenGain": Double(gains.greenGain),
            "blueGain": Double(gains.blueGain),
            "focusHeld": device.focusMode == .locked ? 1 : 0,
            "focusing": device.isAdjustingFocus ? 1 : 0
        ]
        locked { lastSettings = settings }
        return settings
    }

    // MARK: Scans

    /// Forgets all photos and reads again.
    /// - Parameter arrived: the SHA-256 of the file that came last. While its picture stays in view it does not come again.
    func begin(after arrived: [UInt8]?) {
        reader.queue.async { [self] in
            scan.begin(after: arrived)
            locked { isOpen = true }
        }
    }

    /// The view has changed all at once, by the zoom for example.
    func viewChanged() {
        reader.queue.async { [self] in
            scan.returnToCamera()
        }
    }

    // MARK: Photos

    /// Adds a photo from the library and, unless it is the last one, tries to read what there is so far. nil when the file is no picture, or
    /// when the camera's last try has brought the content before the photo had its turn.
    /// - Parameter isLast: no other photo follows. Then it is only added here, so that it counts on the screen at once: `finishPhotos`
    ///   tries next, with all patience, and a quick try before that would be the same work twice.
    func read(photo file: Data, isFirst: Bool, isLast: Bool) async -> ScanReport? {
        await onReaderQueue { [self] scan in
            guard locked({ isOpen }) else { return nil } // reading it would only hold up the next scan
            return autoreleasepool { () -> ScanReport? in
                guard let photo = PhotoPixels(file) else { return nil }
                return photo.withBytes {
                    scan.add(rgba: $0, width: photo.width, height: photo.height, stride: photo.stride, isFirst: isFirst, at: ScanClock.now())
                }
            }.map { isLast ? $0 : scan.solve() ?? $0 }
        }
    }

    /// No more photos will follow, and the camera is next. What they have added is tried with all patience, also when the last ones could
    /// not be opened. nil when none of the photos was added. See `PictureScan.solve`.
    func finishPhotos() async -> ScanReport? {
        await onReaderQueue { scan in
            let report = scan.solve(isLast: true)
            scan.returnToCamera()
            return report
        }
    }

    // MARK: Test pictures

    /// The last photos in one ZIP file, together with `report`. nil when there are none.
    func testPictures(report: Data) async throws -> Data? {
        try await onReaderQueue { scan in
            Result { try scan.testPictures(report: report) }
        }.get()
    }

    private func onReaderQueue<Value: Sendable>(_ work: @escaping @Sendable (PictureScan) -> Value) async -> Value {
        await withCheckedContinuation { continuation in
            reader.queue.async { [self] in
                continuation.resume(returning: work(scan))
            }
        }
    }
}
