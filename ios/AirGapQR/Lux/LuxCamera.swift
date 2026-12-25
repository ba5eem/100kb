import AVFoundation

/// The camera for a Lux picture: 12 megapixels at 30 frames a second, as sharp and as untouched as it gets.
final class LuxCamera: CaptureController, @unchecked Sendable {
    /// The two steps of the switch on the finder. At 2x, phones with a 48-megapixel sensor use its middle pixel by pixel. That only happens
    /// at exactly 2. Other phones enlarge, which does no harm.
    static let zoomSteps: [Double] = [1, 2]
    static let firstZoom = 2.0

    private let scanner: LuxScanner

    // Only touched on `sessionQueue`.
    private var wantedZoom = LuxCamera.firstZoom
    private var isHeld = false

    /// `onEvent` hears about interruptions and failures of a camera that `start` has started, on a background queue.
    init(scanner: LuxScanner, onEvent: @escaping @Sendable (CameraEvent) -> Void) {
        self.scanner = scanner
        super.init(onEvent: onEvent)
    }

    override func willStart() {
        scanner.resetCounters()
        if isHeld {
            adjust(held: false)
        }
    }

    #if targetEnvironment(simulator)
    override func take(_ pixelBuffer: CVPixelBuffer) {
        scanner.take(pixelBuffer)
    }

    override func filmReport() -> String {
        "\(scanner.counters())"
    }
    #endif

    /// The completion handler runs on an arbitrary queue.
    func setZoom(_ factor: Double, completion: @escaping @Sendable (CaptureInfo) -> Void) {
        sessionQueue.async { [self] in
            wantedZoom = factor
            applyZoom()
            completion(info)
        }
    }

    /// Keeps focus, exposure and white balance as they are, or lets the camera adjust them again. Cheap when nothing changes, so it can be
    /// called after every photo.
    func hold(_ held: Bool) {
        sessionQueue.async { [self] in
            guard let device, wantsRunning, held != isHeld else { return }
            // Held in the middle of a search the lens would stay out of focus. The next photo asks again.
            if held, device.isAdjustingFocus || device.isAdjustingExposure { return }
            adjust(held: held)
        }
    }

    // MARK: - Configuration (session queue)

    private struct FormatChoice {
        let format: AVCaptureDevice.Format
        let frameDuration: CMTime
        let fps: Int
    }

    override func configure() throws {
        // The plain wide camera. The virtual ones change to another lens by themselves when the phone comes close to the screen.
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
        info.tuning = Self.describeTuning(of: device)
        applyZoom()
        adjust(held: false)
    }

    private func configureSession(device: AVCaptureDevice, input: AVCaptureDeviceInput, choice: FormatChoice) throws {
        session.beginConfiguration()
        // Everything below is applied together here. It must be committed before `startRunning()`.
        defer { session.commitConfiguration() }
        // Otherwise the session sets the colour space itself.
        session.automaticallyConfiguresCaptureDeviceForWideColor = false
        try fillSession(with: input, delegate: scanner)
        // Stabilisation moves and enlarges the picture. Off is the default, stated because the reading depends on it.
        if let connection = output.connection(with: .video), connection.isVideoStabilizationSupported {
            connection.preferredVideoStabilizationMode = .off
        }

        // In the order AVCaptureDevice.h gives: after the input is in the session, with the device locked, the format first, because it
        // resets everything else.
        try device.lockForConfiguration()
        device.activeFormat = choice.format
        Self.turnOffVideoHDR(on: device)
        // P3 holds all colours of a screen. HLG does too, but spreads its steps over light that no screen has.
        if choice.format.supportedColorSpaces.contains(.P3_D65) {
            device.activeColorSpace = .P3_D65
        } else if choice.format.supportedColorSpaces.contains(.sRGB) {
            device.activeColorSpace = .sRGB
        }
        // One tone curve for the whole frame. Otherwise each region gets its own, and equal levels do not look equal any more.
        if choice.format.isGlobalToneMappingSupported {
            device.isGlobalToneMappingEnabled = true
        }
        requestFullRange()
        // Minimum and maximum the same: a fixed frame rate, which also bounds the exposure time.
        // `isAutoVideoFrameRateEnabled` (iOS 18) stays off; with it on these two setters raise an exception.
        device.activeVideoMinFrameDuration = choice.frameDuration
        device.activeVideoMaxFrameDuration = choice.frameDuration
        device.unlockForConfiguration()
    }

    /// 4032 x 3024 in 8-bit 4:2:0 at 30 frames a second. Among several: one that reaches real sensor pixels at 2x too, then one that does
    /// not bin pixels, then global tone mapping, wide colour and full range. A camera without that size gives the most rows it has.
    private static func chooseFormat(of device: AVCaptureDevice) -> FormatChoice? {
        var best: FormatChoice?
        var bestRank: [Int] = []
        for format in device.formats {
            let description = format.formatDescription
            let size = CMVideoFormatDescriptionGetDimensions(description)
            let subType = CMFormatDescriptionGetMediaSubType(description)
            let isFullRange = subType == kCVPixelFormatType_420YpCbCr8BiPlanarFullRange
            guard isFullRange || subType == kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange else { continue }
            guard let (fps, frameDuration) = frameRate(of: format) else { continue }

            // The finder is a square, so only the rows count. More than 3024 would only take longer.
            let rank = [
                min(Int(size.height), 3024),
                size.width == 4032 && size.height == 3024 ? 1 : 0,
                format.secondaryNativeResolutionZoomFactors.contains(2) ? 1 : 0,
                fps,
                format.isVideoBinned ? 0 : 1,
                format.isGlobalToneMappingSupported ? 1 : 0,
                format.supportedColorSpaces.contains(.P3_D65) ? 1 : 0,
                isFullRange ? 1 : 0
            ]
            if best == nil || bestRank.lexicographicallyPrecedes(rank) {
                best = FormatChoice(format: format, frameDuration: frameDuration, fps: fps)
                bestRank = rank
            }
        }
        return best
    }

    private static func frameRate(of format: AVCaptureDevice.Format) -> (fps: Int, duration: CMTime)? {
        for fps in [30, 24, 15] {
            if let duration = supportedFrameDuration(framesPerSecond: Int32(fps), in: format) {
                return (fps, duration)
            }
        }
        return nil
    }

    private static func describeTuning(of device: AVCaptureDevice) -> String {
        let colours: String
        switch device.activeColorSpace {
        case .sRGB: colours = "sRGB"
        case .P3_D65: colours = "P3"
        default: colours = "other colours"
        }
        let format = device.activeFormat
        let subType = CMFormatDescriptionGetMediaSubType(format.formatDescription)
        return [
            subType == kCVPixelFormatType_420YpCbCr8BiPlanarFullRange ? "420f" : "420v",
            colours,
            device.isGlobalToneMappingEnabled ? "one tone curve" : "local tone curves",
            format.isVideoBinned ? "binned" : "",
            format.isVideoHDRSupported && device.isVideoHDREnabled ? "HDR" : ""
        ].filter { !$0.isEmpty }.joined(separator: ", ")
    }

    // The session works without what follows, so a camera that something else has locked for a moment does not fail the start.

    /// A zoom factor outside the device's range raises an Objective-C exception.
    private func applyZoom() {
        guard let device, wantedZoom.isFinite else { return }
        defer { scanner.follow(device, enlargement: info.enlargement) }
        do {
            try device.lockForConfiguration()
        } catch {
            return
        }
        let factor = min(max(CGFloat(wantedZoom), device.minAvailableVideoZoomFactor), device.maxAvailableVideoZoomFactor)
        device.videoZoomFactor = factor
        device.unlockForConfiguration()
        info.zoom = Double(factor)
    }

    private func adjust(held: Bool) {
        guard let device else { return }
        do {
            try device.lockForConfiguration()
        } catch {
            return
        }
        defer { device.unlockForConfiguration() }
        isHeld = held

        // Each of these takes effect with the mode that is assigned after it.
        if !held {
            // A screen is close: search the near range only, without the slow "smooth" focus meant for filming.
            if device.isAutoFocusRangeRestrictionSupported {
                device.autoFocusRangeRestriction = .near
            }
            if device.isSmoothAutoFocusSupported {
                device.isSmoothAutoFocusEnabled = false
            }
            // Measured in the middle of the frame, where the picture is.
            let middle = CGPoint(x: 0.5, y: 0.5)
            if device.isFocusPointOfInterestSupported {
                device.focusPointOfInterest = middle
            }
            if device.isExposurePointOfInterestSupported {
                device.exposurePointOfInterest = middle
            }
            // One step darker than the camera would choose: too much light cuts off the lightest levels for good, and the reader can do
            // with a third of the usual light.
            device.setExposureTargetBias(min(max(-1, device.minExposureTargetBias), device.maxExposureTargetBias))
        }
        let focus: AVCaptureDevice.FocusMode = held ? .locked : .continuousAutoFocus
        if device.isFocusModeSupported(focus) {
            device.focusMode = focus
        }
        let exposure: AVCaptureDevice.ExposureMode = held ? .locked : .continuousAutoExposure
        if device.isExposureModeSupported(exposure) {
            device.exposureMode = exposure
        }
        let whiteBalance: AVCaptureDevice.WhiteBalanceMode = held ? .locked : .continuousAutoWhiteBalance
        if device.isWhiteBalanceModeSupported(whiteBalance) {
            device.whiteBalanceMode = whiteBalance
        }
    }
}
