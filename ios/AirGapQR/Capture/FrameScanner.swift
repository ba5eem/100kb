import AGQRKit
import AVFoundation
import ImageIO

/// Counters for the diagnostics read-out. All since the last `start`.
struct ScanStatistics: Equatable, Sendable {
    var delivered = 0          // frames the camera delivered
    var analysed = 0           // frames a Vision worker looked at
    var skippedBusy = 0        // frames dropped because every worker was busy
    var droppedByCapture = 0   // frames the capture pipeline dropped before us
    var visionFailures = 0     // frames on which Vision threw
    var symbols = 0            // QR payloads Vision returned
    var lastVisionMS = 0.0
    var detector = ""          // QRFrameReader.detector.description of the worker that ran last
}

/// Hands one pixel buffer to one worker. `CVPixelBuffer` is not `Sendable`; this is safe because only that
/// worker takes the buffer out again. Taking it empties the box, so the worker decides when the buffer goes.
private final class PixelBufferBox: @unchecked Sendable {
    private var pixelBuffer: CVPixelBuffer?

    init(_ pixelBuffer: CVPixelBuffer) {
        self.pixelBuffer = pixelBuffer
    }

    func take() -> CVPixelBuffer? {
        let taken = pixelBuffer
        pixelBuffer = nil
        return taken
    }
}

/// One Vision worker: a serial queue and the reader that lives on it.
private final class ScanWorker: @unchecked Sendable {
    struct Reading {
        var payloads: [String] = []
        var failure: Error?
        var detector = ""
    }

    let queue: DispatchQueue
    /// `QRFrameReader` serves one thread at a time. It is created on `queue` and never leaves it.
    private var reader: QRFrameReader?

    init(index: Int) {
        queue = DispatchQueue(label: "airgapqr.capture.vision.\(index)", qos: .userInitiated)
    }

    /// Call on `queue` only. Blocks until Vision has finished with the frame.
    func read(_ pixelBuffer: CVPixelBuffer) -> Reading {
        let reader = self.reader ?? QRFrameReader()
        self.reader = reader
        var reading = Reading()
        do {
            // QR decoding does not depend on the orientation. `.right` is how a portrait phone holds the
            // landscape sensor image, which keeps Vision's coordinates the right way up.
            reading.payloads = try reader.read(pixelBuffer, orientation: .right)
        } catch {
            reading.failure = error
        }
        // Read after the frame: a reader that keeps failing steps down to its next detector.
        reading.detector = reader.detector.description
        return reading
    }
}

/// The sample-buffer delegate. Each camera frame goes to an idle Vision worker or is dropped; frames are
/// never queued, so at most one pixel buffer per worker is held at any time. (The capture pipeline stalls
/// when an app keeps too many of its buffers.)
final class FrameScanner: NSObject, AVCaptureVideoDataOutputSampleBufferDelegate, @unchecked Sendable {
    private let workers: [ScanWorker]
    private let onPayloads: @Sendable ([String]) -> Void
    private let onError: @Sendable (Error) -> Void

    private let lock = NSLock()
    // Everything below is guarded by `lock`.
    private var busy: [Bool]
    private var counters = ScanStatistics()
    private var run = 0
    private var lastErrorReport: UInt64?

    /// `workerCount` is limited to 1...3. Both closures are called on a worker queue.
    init(workerCount: Int,
         onPayloads: @escaping @Sendable ([String]) -> Void,
         onError: @escaping @Sendable (Error) -> Void) {
        let count = min(max(workerCount, 1), 3)
        workers = (0..<count).map { ScanWorker(index: $0) }
        busy = Array(repeating: false, count: count)
        self.onPayloads = onPayloads
        self.onError = onError
        super.init()
    }

    func statistics() -> ScanStatistics {
        lock.lock()
        defer { lock.unlock() }
        return counters
    }

    /// Starts the counters again from zero. A frame that is still with a worker belongs to the run before
    /// and is left out, so `delivered == analysed + skippedBusy` holds again as soon as the workers are idle.
    func resetStatistics() {
        lock.lock()
        run += 1
        counters = ScanStatistics()
        lock.unlock()
    }

    // Called on the serial delegate queue.
    func captureOutput(_ output: AVCaptureOutput, didOutput sampleBuffer: CMSampleBuffer, from connection: AVCaptureConnection) {
        guard let pixelBuffer = CMSampleBufferGetImageBuffer(sampleBuffer) else { return }
        scan(pixelBuffer)
    }

    /// Hands the frame to an idle worker, or drops it when there is none. Returns at once.
    func scan(_ pixelBuffer: CVPixelBuffer) {
        lock.lock()
        counters.delivered += 1
        let frameRun = run
        let slot = busy.firstIndex(of: false)
        if let slot {
            busy[slot] = true
        } else {
            counters.skippedBusy += 1
        }
        lock.unlock()
        guard let slot else { return }

        let worker = workers[slot]
        let box = PixelBufferBox(pixelBuffer)
        worker.queue.async { [self] in
            let started = DispatchTime.now().uptimeNanoseconds
            var reading = ScanWorker.Reading()
            // The pool ends before the worker is marked idle: the pixel buffer and Vision's temporary objects
            // are gone by the time this worker can be given its next frame.
            autoreleasepool {
                guard let pixelBuffer = box.take() else { return }
                reading = worker.read(pixelBuffer)
            }
            let finished = DispatchTime.now().uptimeNanoseconds
            finish(reading, slot: slot, frameRun: frameRun, started: started, finished: finished)
        }
    }

    // Frames the capture pipeline discarded itself (late, or it ran out of buffers).
    func captureOutput(_ output: AVCaptureOutput, didDrop sampleBuffer: CMSampleBuffer, from connection: AVCaptureConnection) {
        lock.lock()
        counters.droppedByCapture += 1
        lock.unlock()
    }

    /// Runs on the worker's queue once its frame has been released.
    private func finish(_ reading: ScanWorker.Reading, slot: Int, frameRun: Int, started: UInt64, finished: UInt64) {
        var reportFailure = false

        lock.lock()
        if frameRun == run {
            counters.analysed += 1
            counters.symbols += reading.payloads.count
            counters.lastVisionMS = finished > started ? Double(finished - started) / 1_000_000 : 0
            if !reading.detector.isEmpty { counters.detector = reading.detector }
            if reading.failure != nil { counters.visionFailures += 1 }
        }
        if reading.failure != nil {
            // A detector that fails does so on every frame; one report a second is enough.
            let quietUntil = lastErrorReport.map { $0 + 1_000_000_000 } ?? 0
            if finished >= quietUntil {
                lastErrorReport = finished
                reportFailure = true
            }
        }
        lock.unlock()

        if reportFailure, let failure = reading.failure {
            onError(failure)
        }
        if !reading.payloads.isEmpty {
            onPayloads(reading.payloads)
        }

        // Only now is the worker idle. Marking it idle before the callbacks would let the next frame wait
        // behind them in this worker's queue.
        lock.lock()
        busy[slot] = false
        lock.unlock()
    }
}
