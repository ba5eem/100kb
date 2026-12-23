import AVFoundation

/// The camera for a moving code: 1080p at 60 frames a second, handed to Vision.
final class CameraController: CaptureController, @unchecked Sendable {
    private let scanner: FrameScanner

    /// `onPayloads` and `onError` are called on background queues, possibly concurrently.
    /// `onPayloads` receives every QR payload string found in one camera frame (never an empty array).
    /// `onError` receives Vision failures, at most one per second.
    /// `onEvent` hears about interruptions and failures of a camera that `start` has started.
    /// A frame that is being analysed when `stop()` is called still reports its result.
    init(workerCount: Int = 2,
         onPayloads: @escaping @Sendable ([String]) -> Void,
         onError: @escaping @Sendable (Error) -> Void,
         onEvent: @escaping @Sendable (CameraEvent) -> Void) {
        scanner = FrameScanner(workerCount: workerCount, onPayloads: onPayloads, onError: onError)
        super.init(onEvent: onEvent)
    }

    override func willStart() {
        scanner.resetStatistics()
    }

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

    #if targetEnvironment(simulator)
    override func take(_ pixelBuffer: CVPixelBuffer) {
        scanner.scan(pixelBuffer)
    }

    override func filmReport() -> String {
        "\(scanner.statistics())"
    }
    #endif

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

    override func configure() throws {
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
        try fillSession(with: input, delegate: scanner)

        // Format and frame rate, in the order AVCaptureDevice.h gives for them: after the input is in the
        // session (adding it resets the frame durations), inside the configuration, with the device locked,
        // format before durations.
        try device.lockForConfiguration()
        device.activeFormat = choice.format
        Self.turnOffVideoHDR(on: device)
        requestFullRange()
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
}
