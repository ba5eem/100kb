import AVFoundation

/// What the camera ended up with. Shown in the diagnostics read-out.
struct CaptureInfo: Equatable, Sendable {
    var width: Int = 0, height: Int = 0     // capture buffer size in pixels, e.g. 1920 x 1080
    var fps: Double = 0
    var zoom: Double = 1                    // current videoZoomFactor
    var minZoom: Double = 1                 // lowest zoom the slider may offer
    var maxUsefulZoom: Double = 1           // highest zoom without upscaling
    var maxZoom: Double = 1                 // highest zoom there is
    var nativeZooms: [Double] = [1]         // zoom factors at which each pixel is one the sensor has seen
    var minimumFocusDistanceMM: Int = -1    // -1 = unknown
    var horizontalFOVDegrees: Double = 0
    var lens: String = ""                   // AVCaptureDevice.localizedName
    var tuning: String = ""                 // colour space and the like, in words

    /// How much the zoom only enlarges: 1 when every pixel comes from the sensor.
    var enlargement: Double {
        let native = nativeZooms.filter { $0 <= zoom }.max() ?? 1
        return native > 0 ? max(1, zoom / native) : 1
    }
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
            return "The camera does not offer a video mode the scanner can use."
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

/// What the app's two scanners share: there is one camera, and its settings are those of the scanner that used it last.
private final class SharedCamera: @unchecked Sendable {
    static let shared = SharedCamera()

    /// Every change to a session or the camera is made on this one serial queue: a session is not thread-safe, `startRunning()` and
    /// `stopRunning()` block for a while, and one scanner's session has to stop before the other one's starts.
    let queue = DispatchQueue(label: "airgapqr.capture.session")
    /// Only touched on `queue`.
    weak var user: CaptureController?
}

/// Owns a capture session: starts and stops it, and brings it back when it stops by itself. What the camera is set to, and where its
/// frames go, is up to the subclass.
class CaptureController: NSObject, @unchecked Sendable {
    /// The live picture, for `CameraPreview`. There is one for the lifetime of the session, attached before
    /// anything else happens to it: attaching a preview layer reconfigures the session, and when that falls
    /// together with `startRunning()` on the session queue, AVFoundation raises an exception.
    let preview: AVCaptureVideoPreviewLayer

    let session: AVCaptureSession
    let output = AVCaptureVideoDataOutput()
    /// The delegate queue. It has to be serial; the delegate returns at once, so it never backs up.
    let videoQueue = DispatchQueue(label: "airgapqr.capture.frames", qos: .userInitiated)
    var sessionQueue: DispatchQueue { SharedCamera.shared.queue }

    // Only touched on `sessionQueue`.
    var device: AVCaptureDevice?
    var info = CaptureInfo()
    private(set) var wantsRunning = false
    private var isConfigured = false
    /// When a session that had stopped by itself was last restarted.
    private var lastRestart: UInt64?

    private let onEvent: @Sendable (CameraEvent) -> Void
    /// Set once in `init`, removed in `deinit`.
    private var observers: [NSObjectProtocol] = []

    /// A session that stops again within this time after a restart is given up.
    private static let restartInterval: UInt64 = 10_000_000_000

    /// `onEvent` hears about interruptions and failures of a camera that `start` has started, on a background queue.
    init(onEvent: @escaping @Sendable (CameraEvent) -> Void) {
        session = AVCaptureSession()
        preview = AVCaptureVideoPreviewLayer(session: session)
        preview.videoGravity = .resizeAspectFill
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

    private func observe(_ name: NSNotification.Name, _ react: @escaping @Sendable (CaptureController, Notification) -> Void) {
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

    // MARK: - For the subclass (session queue)

    /// Puts the camera and the output into the session, and sets `device` and `info`. Called before the first start, after a failure, and
    /// whenever the other scanner has used the camera in between, so it has to begin by emptying the session.
    func configure() throws {
        throw CameraError.noCamera
    }

    /// The camera is about to run after a stop.
    func willStart() {}

    #if targetEnvironment(simulator)
    /// Takes a recorded frame in the camera's place.
    func take(_ pixelBuffer: CVPixelBuffer) {}
    /// For the log, every now and then while a film is running.
    func filmReport() -> String { "" }
    #endif

    // MARK: - Starting and stopping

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
                if !isConfigured || SharedCamera.shared.user !== self {
                    isConfigured = false
                    SharedCamera.shared.user = self
                    try configure()
                    isConfigured = true
                }
            } catch {
                completion(.failure(error))
                return
            }
            if !wantsRunning {
                wantsRunning = true
                willStart()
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
        willStart()
        film.play { [weak self] pixelBuffer in
            self?.take(pixelBuffer)
        } report: { [weak self] in
            print("Film:", self?.filmReport() ?? "")
        }
    }
    #endif

    // MARK: - Steps that both scanners need (session queue)

    /// Begins with an empty session: an earlier attempt may have failed half-way. Called inside a configuration.
    func fillSession(with input: AVCaptureDeviceInput, delegate: AVCaptureVideoDataOutputSampleBufferDelegate) throws {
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
        // Buffers of the format's full size, never the screen-sized ones the output may otherwise choose.
        output.automaticallyConfiguresOutputBufferDimensions = false
        output.deliversPreviewSizedOutputBuffers = false
        output.setSampleBufferDelegate(delegate, queue: videoQueue)
        // The buffers stay as the sensor delivers them: rotating them costs time, and both scanners read at any
        // angle. Zero is the default for a back camera; this only acts on a device with another default.
        if let connection = output.connection(with: .video),
           connection.videoRotationAngle != 0,
           connection.isVideoRotationAngleSupported(0) {
            connection.videoRotationAngle = 0
        }
    }

    /// Asks the output for 8-bit 4:2:0 with full range. The list of pixel formats depends on the camera's active format, so this comes
    /// after choosing that. Without it the output keeps the format's own 4:2:0 layout, which both scanners read just as well.
    func requestFullRange() {
        let pixelFormat = kCVPixelFormatType_420YpCbCr8BiPlanarFullRange
        if output.availableVideoPixelFormatTypes.contains(pixelFormat) {
            output.videoSettings = [kCVPixelBufferPixelFormatTypeKey as String: Int(pixelFormat)]
        }
    }

    /// Video HDR merges exposures taken at different moments, which smears what is on a screen. Called with the
    /// device locked. Each assignment is guarded by the condition its header gives: outside of it the setter
    /// raises an Objective-C exception.
    static func turnOffVideoHDR(on device: AVCaptureDevice) {
        if device.automaticallyAdjustsVideoHDREnabled {
            device.automaticallyAdjustsVideoHDREnabled = false
        }
        if device.activeFormat.isVideoHDRSupported, device.isVideoHDREnabled {
            device.isVideoHDREnabled = false
        }
    }

    /// 1/`framesPerSecond` when one of the format's frame-rate ranges contains it. Assigning a frame duration
    /// the active format does not support raises an Objective-C exception, hence the check.
    static func supportedFrameDuration(framesPerSecond: Int32, in format: AVCaptureDevice.Format) -> CMTime? {
        let wanted = CMTime(value: 1, timescale: framesPerSecond)
        for range in format.videoSupportedFrameRateRanges {
            if CMTimeCompare(range.minFrameDuration, wanted) <= 0, CMTimeCompare(wanted, range.maxFrameDuration) <= 0 {
                return wanted
            }
        }
        return nil
    }

    /// The zoom range in which a picture is made of real sensor pixels: beyond the format's upscale threshold the
    /// camera only enlarges, which does not help a decoder.
    static func zoomRange(of device: AVCaptureDevice) -> (lowest: CGFloat, highest: CGFloat) {
        let lowest = device.minAvailableVideoZoomFactor
        let withoutUpscaling = min(device.maxAvailableVideoZoomFactor, device.activeFormat.videoZoomFactorUpscaleThreshold)
        return (lowest, max(lowest, withoutUpscaling))
    }

    static func describe(_ device: AVCaptureDevice, fallbackFPS: Int) -> CaptureInfo {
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
        info.maxZoom = Double(device.maxAvailableVideoZoomFactor)
        info.nativeZooms = [1] + format.secondaryNativeResolutionZoomFactors.map { Double($0) }
        info.minimumFocusDistanceMM = device.minimumFocusDistance
        info.horizontalFOVDegrees = Double(format.videoFieldOfView)
        info.lens = device.localizedName
        return info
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
