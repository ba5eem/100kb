import AVFoundation

/// What the camera ended up with. Shown in the diagnostics read-out.
struct CaptureInfo: Equatable, Sendable {
    var width: Int = 0, height: Int = 0     // capture buffer size in pixels, e.g. 1920 x 1080
    var fps: Double = 0
    var zoom: Double = 1                    // current videoZoomFactor
    var minZoom: Double = 1                 // lowest zoom the slider may offer
    var maxUsefulZoom: Double = 1           // highest zoom without upscaling
    var minimumFocusDistanceMM: Int = -1    // -1 = unknown
    var horizontalFOVDegrees: Double = 0
    var lens: String = ""                   // AVCaptureDevice.localizedName
}

enum CameraError: Error, LocalizedError {
    case noCamera, cannotAddInput, cannotAddOutput, noSuitableFormat
    /// The session does not run, or stopped by itself and could not be restarted. With the system's reason, if it gave one.
    case stopped(String?)

    var errorDescription: String? {
        switch self {
        case .noCamera:
            return "This device has no back camera the scanner can use."
        case .cannotAddInput:
            return "The camera could not be opened. Close other apps that use the camera, then try again."
        case .cannotAddOutput:
            return "The camera could not be set up for scanning. Try again."
        case .noSuitableFormat:
            return "The camera does not offer the 1080p video mode the scanner needs."
        case .stopped(let reason):
            return ["The camera stopped working.", reason].compactMap { $0 }.joined(separator: " ")
        }
    }
}

/// What happens to a running camera without the app having asked for it.
enum CameraEvent: Sendable {
    /// Something else has the camera (a call, another app), or the phone is too warm. The system gives it back by itself.
    case interrupted
    /// Frames arrive again.
    case resumed
    /// The camera stopped for good. It takes a new `start` to run it again.
    case stopped(CameraError)
}

/// Owns the capture session. Every change to the session or the camera is made on one private serial
/// queue: the session is not thread-safe, and `startRunning()` and `stopRunning()` block for a while.
final class CameraController: NSObject, @unchecked Sendable {
    /// The live picture, for `CameraPreview`. There is one for the lifetime of the session, attached before
    /// anything else happens to it: attaching a preview layer reconfigures the session, and when that falls
    /// together with `startRunning()` on the session queue, AVFoundation raises an exception.
    let preview: AVCaptureVideoPreviewLayer

    private let session: AVCaptureSession
    private let scanner: FrameScanner
    private let sessionQueue = DispatchQueue(label: "airgapqr.capture.session")
    /// The delegate queue. It has to be serial; the delegate returns at once, so it never backs up.
    private let videoQueue = DispatchQueue(label: "airgapqr.capture.frames", qos: .userInitiated)
    private let output = AVCaptureVideoDataOutput()

    // Only touched on `sessionQueue`.
    private var device: AVCaptureDevice?
    private var info = CaptureInfo()
    private var isConfigured = false
    private var wantsRunning = false
    /// When a session that had stopped by itself was last restarted.
    private var lastRestart: UInt64?

    private let onEvent: @Sendable (CameraEvent) -> Void
    /// Set once in `init`, removed in `deinit`.
    private var observers: [NSObjectProtocol] = []

    /// A session that stops again within this time after a restart is given up.
    private static let restartInterval: UInt64 = 10_000_000_000

    /// `onPayloads` and `onError` are called on background queues, possibly concurrently.
    /// `onPayloads` receives every QR payload string found in one camera frame (never an empty array).
    /// `onError` receives Vision failures, at most one per second.
    /// `onEvent` hears about interruptions and failures of a camera that `start` has started.
    /// A frame that is being analysed when `stop()` is called still reports its result.
    init(workerCount: Int = 2,
         onPayloads: @escaping @Sendable ([String]) -> Void,
         onError: @escaping @Sendable (Error) -> Void,
         onEvent: @escaping @Sendable (CameraEvent) -> Void) {
        session = AVCaptureSession()
        preview = AVCaptureVideoPreviewLayer(session: session)
        preview.videoGravity = .resizeAspectFill
        scanner = FrameScanner(workerCount: workerCount, onPayloads: onPayloads, onError: onError)
        self.onEvent = onEvent
        super.init()

        // These spellings of the three names are the ones every SDK from iOS 17.0 on accepts; the ones under
        // `AVCaptureSession` only exist from the iOS 18 SDK.
        // A block runs on whichever thread posts the notification, so it only passes the work on.
        observe(.AVCaptureSessionRuntimeError) { controller, notification in
            controller.recover(from: notification.userInfo?[AVCaptureSessionErrorKey] as? Error)
        }
        observe(.AVCaptureSessionWasInterrupted) { controller, _ in
            controller.report(.interrupted)
        }
        observe(.AVCaptureSessionInterruptionEnded) { controller, _ in
            controller.report(.resumed)
        }
    }

    deinit {
        for observer in observers {
            NotificationCenter.default.removeObserver(observer)
        }
    }

    private func observe(_ name: NSNotification.Name, _ react: @escaping @Sendable (CameraController, Notification) -> Void) {
        observers.append(NotificationCenter.default.addObserver(forName: name, object: session, queue: nil) { [weak self] notification in
            guard let self else { return }
            react(self, notification)
        })
    }

    static var authorizationStatus: AVAuthorizationStatus {
        #if targetEnvironment(simulator)
        if FilmedCamera.shared != nil { return .authorized }
        #endif
        return AVCaptureDevice.authorizationStatus(for: .video)
    }

    /// Asks the user when the status is undetermined. The completion handler runs on an arbitrary queue,
    /// never before this method has returned.
    static func requestAccess(_ completion: @escaping @Sendable (Bool) -> Void) {
        switch AVCaptureDevice.authorizationStatus(for: .video) {
        case .authorized:
            DispatchQueue.global(qos: .userInitiated).async { completion(true) }
        case .notDetermined:
            AVCaptureDevice.requestAccess(for: .video, completionHandler: completion)
        default:
            DispatchQueue.global(qos: .userInitiated).async { completion(false) }
        }
    }

    /// Configures the session on first use, then starts it. Safe to call when already running.
    /// The completion handler runs on an arbitrary queue.
    ///
    /// Success means the session runs, or will as soon as whatever else has the camera (a call, for example)
    /// gives it back: the system resumes an interrupted session by itself.
    func start(completion: @escaping @Sendable (Result<CaptureInfo, Error>) -> Void) {
        sessionQueue.async { [self] in
            #if targetEnvironment(simulator)
            if let film = FilmedCamera.shared {
                startFilm(film)
                completion(.success(info))
                return
            }
            #endif
            do {
                if !isConfigured {
                    try configure()
                    isConfigured = true
                }
            } catch {
                completion(.failure(error))
                return
            }
            if !wantsRunning {
                wantsRunning = true
                scanner.resetStatistics()
            }
            // A start can fail for a passing reason, such as another app that is just letting go of the camera.
            guard run() || run() else {
                wantsRunning = false
                completion(.failure(CameraError.stopped(nil)))
                return
            }
            completion(.success(info))
            if session.isInterrupted, !session.isRunning {
                // The interruption may have begun before this start, and is then not announced again.
                onEvent(.interrupted)
            }
        }
    }

    /// Stops the session. Safe to call when not running.
    func stop() {
        sessionQueue.async { [self] in
            wantsRunning = false
            #if targetEnvironment(simulator)
            if let film = FilmedCamera.shared {
                film.stop()
            }
            #endif
            // Also when the session is interrupted and therefore not running: an interrupted session that
            // was not told to stop starts again by itself when the interruption ends.
            if isConfigured {
                session.stopRunning()
            }
        }
    }

    #if targetEnvironment(simulator)
    private func startFilm(_ film: FilmedCamera) {
        info = film.info
        guard !wantsRunning else { return }
        wantsRunning = true
        scanner.resetStatistics()
        film.play { [scanner] pixelBuffer in
            scanner.scan(pixelBuffer)
        } report: { [scanner] in
            print("AirGapQR film:", scanner.statistics())
        }
    }
    #endif

    /// Clamped to minZoom...maxUsefulZoom. The completion handler runs on an arbitrary queue.
    func setZoom(_ factor: Double, completion: (@Sendable (CaptureInfo) -> Void)? = nil) {
        sessionQueue.async { [self] in
            if let device, factor.isFinite {
                do {
                    try device.lockForConfiguration()
                    applyZoom(factor, to: device)
                    device.unlockForConfiguration()
                } catch {
                    // Something else holds the camera for a moment. The zoom stays where it is and the
                    // completion handler reports that value.
                }
            }
            completion?(info)
        }
    }

    /// Thread-safe.
    func statistics() -> ScanStatistics {
        scanner.statistics()
    }

    // MARK: - Configuration (session queue)

    private struct FormatChoice {
        let format: AVCaptureDevice.Format
        let frameDuration: CMTime
        let fps: Int
    }

    /// The code is assumed to be this wide on the sender's screen when the first zoom is chosen. A code that
    /// is really larger only moves the phone further away, where focus is easy.
    private static let assumedCodeWidthMM = 60.0
    /// The share of the picture's short side the code should fill at the closest distance.
    private static let codeFill = 0.8
    /// Stay this much beyond the lens's minimum focus distance.
    private static let focusMargin = 1.15

    private func configure() throws {
        // The plain wide camera: fixed optics, no switching between lenses in the middle of a transfer.
        guard let device = AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: .back) else {
            throw CameraError.noCamera
        }
        let input = try AVCaptureDeviceInput(device: device)
        guard let choice = Self.chooseFormat(of: device) else {
            throw CameraError.noSuitableFormat
        }

        try configureSession(device: device, input: input, choice: choice)

        self.device = device
        info = Self.describe(device, fallbackFPS: choice.fps)
        tune(device)
    }

    private func configureSession(device: AVCaptureDevice, input: AVCaptureDeviceInput, choice: FormatChoice) throws {
        session.beginConfiguration()
        // Everything below is applied together here. It must be committed before `startRunning()`.
        defer { session.commitConfiguration() }

        // An earlier attempt may have failed half-way; start from an empty session.
        for existing in session.inputs {
            session.removeInput(existing)
        }
        for existing in session.outputs {
            session.removeOutput(existing)
        }

        guard session.canAddInput(input) else { throw CameraError.cannotAddInput }
        session.addInput(input)
        guard session.canAddOutput(output) else { throw CameraError.cannotAddOutput }
        session.addOutput(output)

        // The default, stated because the design depends on it: a frame that arrives while the delegate
        // queue is busy is discarded by the capture pipeline instead of piling up.
        output.alwaysDiscardsLateVideoFrames = true
        // Full 1920 x 1080 buffers, never the screen-sized ones the output may otherwise choose.
        output.automaticallyConfiguresOutputBufferDimensions = false
        output.deliversPreviewSizedOutputBuffers = false
        output.setSampleBufferDelegate(scanner, queue: videoQueue)
        // The buffers stay as the sensor delivers them: rotating them costs time and a QR code reads at any
        // angle. Zero is the default for a back camera; this only acts on a device with another default.
        if let connection = output.connection(with: .video),
           connection.videoRotationAngle != 0,
           connection.isVideoRotationAngleSupported(0) {
            connection.videoRotationAngle = 0
        }

        // Format and frame rate, in the order AVCaptureDevice.h gives for them: after the input is in the
        // session (adding it resets the frame durations), inside the configuration, with the device locked,
        // format before durations.
        try device.lockForConfiguration()
        device.activeFormat = choice.format
        Self.turnOffVideoHDR(on: device)
        // The list of pixel formats depends on the active format, so the output's format is chosen here.
        // Without this the output keeps the format's own 4:2:0 layout, which Vision reads just as well.
        let pixelFormat = kCVPixelFormatType_420YpCbCr8BiPlanarFullRange
        if output.availableVideoPixelFormatTypes.contains(pixelFormat) {
            output.videoSettings = [kCVPixelBufferPixelFormatTypeKey as String: Int(pixelFormat)]
        }
        // Minimum and maximum the same: a fixed frame rate, which also bounds the exposure time.
        // `isAutoVideoFrameRateEnabled` (iOS 18) stays off; with it on these two setters raise an exception.
        device.activeVideoMinFrameDuration = choice.frameDuration
        device.activeVideoMaxFrameDuration = choice.frameDuration
        device.unlockForConfiguration()
    }

    /// Focus, exposure and the first zoom. The session works without them, so a camera that cannot be locked
    /// right now does not fail the start.
    private func tune(_ device: AVCaptureDevice) {
        do {
            try device.lockForConfiguration()
        } catch {
            return
        }
        defer { device.unlockForConfiguration() }

        Self.turnOffVideoHDR(on: device)

        // A screen is close: search the near range only, without the slow "smooth" focus meant for filming.
        // The focus mode is assigned last because the range restriction takes effect with that assignment.
        if device.isAutoFocusRangeRestrictionSupported {
            device.autoFocusRangeRestriction = .near
        }
        if device.isSmoothAutoFocusSupported {
            device.isSmoothAutoFocusEnabled = false
        }
        if device.isFocusModeSupported(.continuousAutoFocus) {
            device.focusMode = .continuousAutoFocus
        }
        if device.isExposureModeSupported(.continuousAutoExposure) {
            device.exposureMode = .continuousAutoExposure
        }

        applyZoom(Self.recommendedZoom(for: info), to: device)
    }

    /// Video HDR merges exposures taken at different moments, which smears a code that changes many times a
    /// second. Called with the device locked. Each assignment is guarded by the condition its header gives:
    /// outside of it the setter raises an Objective-C exception.
    private static func turnOffVideoHDR(on device: AVCaptureDevice) {
        if device.automaticallyAdjustsVideoHDREnabled {
            device.automaticallyAdjustsVideoHDREnabled = false
        }
        if device.activeFormat.isVideoHDRSupported, device.isVideoHDREnabled {
            device.isVideoHDREnabled = false
        }
    }

    /// Exactly 1920 x 1080 in 8-bit 4:2:0, at 60 frames a second when the format offers that and at 30
    /// otherwise. Among equals: the format that zooms furthest on real sensor pixels, then one that does not
    /// bin pixels, then full-range luma.
    private static func chooseFormat(of device: AVCaptureDevice) -> FormatChoice? {
        var best: FormatChoice?
        var bestScore = 0.0
        for format in device.formats {
            let description = format.formatDescription
            let size = CMVideoFormatDescriptionGetDimensions(description)
            guard size.width == 1920, size.height == 1080 else { continue }
            let subType = CMFormatDescriptionGetMediaSubType(description)
            let isFullRange = subType == kCVPixelFormatType_420YpCbCr8BiPlanarFullRange
            guard isFullRange || subType == kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange else { continue }

            let fps: Int
            let frameDuration: CMTime
            if let duration = supportedFrameDuration(framesPerSecond: 60, in: format) {
                fps = 60
                frameDuration = duration
            } else if let duration = supportedFrameDuration(framesPerSecond: 30, in: format) {
                fps = 30
                frameDuration = duration
            } else {
                continue
            }

            var score = Double(fps) * 100
            score += Double(min(format.videoZoomFactorUpscaleThreshold, 8)) * 10
            score += format.isVideoBinned ? 0 : 1
            score += isFullRange ? 0.5 : 0
            if best == nil || score > bestScore {
                best = FormatChoice(format: format, frameDuration: frameDuration, fps: fps)
                bestScore = score
            }
        }
        return best
    }

    /// 1/`framesPerSecond` when one of the format's frame-rate ranges contains it. Assigning a frame duration
    /// the active format does not support raises an Objective-C exception, hence the check.
    private static func supportedFrameDuration(framesPerSecond: Int32, in format: AVCaptureDevice.Format) -> CMTime? {
        let wanted = CMTime(value: 1, timescale: framesPerSecond)
        for range in format.videoSupportedFrameRateRanges {
            if CMTimeCompare(range.minFrameDuration, wanted) <= 0, CMTimeCompare(wanted, range.maxFrameDuration) <= 0 {
                return wanted
            }
        }
        return nil
    }

    /// The zoom range offered to the user. Up to the format's upscale threshold a zoomed picture is still
    /// made of real sensor pixels; beyond it the camera only enlarges, which does not help a decoder.
    private static func zoomRange(of device: AVCaptureDevice) -> (lowest: CGFloat, highest: CGFloat) {
        let lowest = device.minAvailableVideoZoomFactor
        let withoutUpscaling = min(device.maxAvailableVideoZoomFactor, device.activeFormat.videoZoomFactorUpscaleThreshold)
        return (lowest, max(lowest, withoutUpscaling))
    }

    private static func describe(_ device: AVCaptureDevice, fallbackFPS: Int) -> CaptureInfo {
        let format = device.activeFormat
        let size = CMVideoFormatDescriptionGetDimensions(format.formatDescription)
        let frameDuration = device.activeVideoMinFrameDuration
        let zoom = zoomRange(of: device)

        var info = CaptureInfo()
        info.width = Int(size.width)
        info.height = Int(size.height)
        if frameDuration.value > 0, frameDuration.timescale > 0 {
            info.fps = Double(frameDuration.timescale) / Double(frameDuration.value)
        } else {
            info.fps = Double(fallbackFPS)
        }
        info.zoom = Double(device.videoZoomFactor)
        info.minZoom = Double(zoom.lowest)
        info.maxUsefulZoom = Double(zoom.highest)
        info.minimumFocusDistanceMM = device.minimumFocusDistance
        info.horizontalFOVDegrees = Double(format.videoFieldOfView)
        info.lens = device.localizedName
        return info
    }

    /// The zoom at which a code of the assumed width fills `codeFill` of the picture's short side (its width
    /// in a portrait interface) while the phone is still far enough away to focus.
    private static func recommendedZoom(for info: CaptureInfo) -> Double {
        let fallback = min(2, info.maxUsefulZoom)
        guard info.minimumFocusDistanceMM > 0,
              info.horizontalFOVDegrees > 0, info.horizontalFOVDegrees < 180,
              info.width > 0, info.height > 0 else { return fallback }
        // The field of view is given for the long side. Pinhole geometry: visible width = 2 * distance * tan(angle / 2).
        let tanHalfLongSide = tan(info.horizontalFOVDegrees * .pi / 360)
        let tanHalfShortSide = tanHalfLongSide * Double(info.height) / Double(info.width)
        let fillingDistanceMM = assumedCodeWidthMM / codeFill / (2 * tanHalfShortSide)
        guard fillingDistanceMM.isFinite, fillingDistanceMM > 0 else { return fallback }
        return max(1, Double(info.minimumFocusDistanceMM) * focusMargin / fillingDistanceMM)
    }

    /// Called with the device locked. A zoom factor outside the device's range raises an Objective-C exception.
    private func applyZoom(_ factor: Double, to device: AVCaptureDevice) {
        guard factor.isFinite else { return }
        let range = Self.zoomRange(of: device)
        let clamped = min(max(CGFloat(factor), range.lowest), range.highest)
        device.videoZoomFactor = clamped
        info.zoom = Double(clamped)
    }

    // MARK: - Running, stopping by itself, and recovery

    /// On the session queue. `startRunning()` blocks until the session runs or has failed to start.
    private func run() -> Bool {
        if !session.isRunning {
            session.startRunning()
        }
        return session.isRunning || session.isInterrupted
    }

    /// The session has stopped with an error. It is still valid, so it is started again, unless that has just
    /// been done: then something is wrong that a restart does not cure.
    private func recover(from error: Error?) {
        sessionQueue.async { [self] in
            if session.isRunning {
                // Nothing says that the error arrives after the session has stopped, so look once more.
                sessionQueue.asyncAfter(deadline: .now() + 0.5) { [self] in restart(after: error) }
            } else {
                restart(after: error)
            }
        }
    }

    /// On the session queue. Does nothing when the session runs after all.
    private func restart(after error: Error?) {
        guard wantsRunning, !session.isRunning, !session.isInterrupted else { return }
        let now = DispatchTime.now().uptimeNanoseconds
        let isFirst = lastRestart.map { now - $0 > Self.restartInterval } ?? true
        lastRestart = now
        if isFirst, run() {
            onEvent(.resumed)
        } else {
            wantsRunning = false
            onEvent(.stopped(.stopped(error?.localizedDescription)))
        }
    }

    private func report(_ event: CameraEvent) {
        sessionQueue.async { [self] in
            if wantsRunning {
                onEvent(event)
            }
        }
    }
}
