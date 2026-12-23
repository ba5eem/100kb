import AGQRKit
import AVFoundation
import Combine
import Foundation
import UIKit
import UniformTypeIdentifiers

/// The one monotonic clock behind every `at:` argument of the receiver.
enum ScanClock {
    /// Seconds since boot, not counting sleep.
    static func now() -> TimeInterval {
        TimeInterval(DispatchTime.now().uptimeNanoseconds) / 1_000_000_000
    }
}

/// Owns the camera, the receiver and everything the screens show.
///
/// Camera frames are decoded and fed to the receiver on the camera's own queues. This object only
/// looks at the receiver's snapshot, ten times a second and whenever a transfer ends, and turns it
/// into the plain values the views lay out.
@MainActor
final class ScannerModel: ObservableObject {
    enum Stage: Equatable {
        /// Waiting for the camera permission or for the camera to start.
        case preparing
        /// The camera is in use (or paused while the scanner is covered or in the background).
        case scanning
        /// Every piece has arrived; the file is being written.
        case saving
        case completed(TransferResult)
        /// The transfer collected enough pieces and then failed a check.
        case failed(String)
        /// Camera access is denied or restricted.
        case cameraDenied
        /// No camera, or it would not start.
        case cameraUnavailable(String)
    }

    /// Which screen is up, without the values it shows.
    enum Screen: Equatable {
        case camera, result, failure, cameraDenied, cameraUnavailable
    }

    // MARK: What the views read

    @Published private(set) var stage: Stage = .preparing
    @Published private(set) var status = ScanStatus()
    /// Flips to true each time the camera has started, which is also what the preview waits for.
    @Published private(set) var isCameraRunning = false
    @Published private(set) var captureInfo = CaptureInfo()
    /// The slider's value. Setting it moves the camera's zoom.
    @Published var zoom: Double = 1 {
        didSet {
            if zoom != oldValue, !isAdoptingCameraZoom {
                applyZoom()
            }
        }
    }
    /// The text of the latest Vision failure, while failures keep coming.
    @Published private(set) var visionWarning: String?
    @Published private(set) var showsDiagnostics = false
    @Published private(set) var diagnostics = ""
    @Published private(set) var didCopyText = false
    /// Counts finished and failed transfers; the screen plays a haptic when either changes.
    @Published private(set) var completedTransfers = 0
    @Published private(set) var failedTransfers = 0

    let library: ReceivedFilesModel

    var screen: Screen {
        switch stage {
        case .preparing, .scanning, .saving: return .camera
        case .completed: return .result
        case .failed: return .failure
        case .cameraDenied: return .cameraDenied
        case .cameraUnavailable: return .cameraUnavailable
        }
    }

    /// For `CameraPreview` only.
    var preview: AVCaptureVideoPreviewLayer { camera.preview }

    var zoomRange: ClosedRange<Double> {
        let lower = captureInfo.minZoom
        let upper = captureInfo.maxUsefulZoom
        guard lower.isFinite, upper.isFinite, lower < upper else { return 1...2 }
        return lower...upper
    }

    /// The slider is pointless when the lens has next to no room to zoom.
    var showsZoom: Bool {
        let lower = captureInfo.minZoom
        let upper = captureInfo.maxUsefulZoom
        return isCameraRunning && lower.isFinite && upper.isFinite && upper - lower >= 0.1
    }

    var zoomText: String { DisplayFormat.zoom(zoom) }

    var spokenZoom: String { "\(DisplayFormat.decimal(zoom, places: 1)) times" }

    // MARK: Private state

    /// Seconds a Vision warning stays up after the last failure (failures are reported once a second).
    private static let warningHold: TimeInterval = 3
    private static let tickNanoseconds: UInt64 = 100_000_000
    private static let diagnosticsInterval: TimeInterval = 0.25

    private let receiver = Receiver()
    private let store: ReceivedFileStore
    private lazy var camera: CameraController = makeCamera()

    private var hasAppeared = false
    private var isInBackground = false
    private var isCovered = false
    /// What the camera was last told: true after `start`, false after `stop`.
    private var cameraWanted = false
    private var isAskingForAccess = false
    /// Something else has the camera for the moment.
    private var isInterrupted = false
    private var startToken = 0
    private var isAdoptingCameraZoom = false

    private var ticker: Task<Void, Never>?
    private var copyReset: Task<Void, Never>?
    private var searchingSince: TimeInterval?
    private var visionWarningAt: TimeInterval?
    private var nextDiagnosticsAt: TimeInterval = 0
    private var currentTransfer: TransferSession.Progress?
    private var smoothedRate: Double?
    private var announcedQuarter = 0

    init() {
        let documents = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first
            ?? FileManager.default.temporaryDirectory
        let directory = documents.appendingPathComponent("Received", isDirectory: true)
        store = ReceivedFileStore(directory: directory)
        library = ReceivedFilesModel(directory: directory)
    }

    // MARK: What the views tell

    func scannerAppeared() {
        hasAppeared = true
        reconcile()
    }

    func sceneBecameActive() {
        isInBackground = false
        if stage == .cameraDenied, CameraController.authorizationStatus == .authorized {
            stage = .preparing
        }
        let wasRunning = cameraWanted && isCameraRunning
        reconcile()
        if wasRunning, cameraWanted {
            // Back from an interruption that never reached the background (a call, Control Centre):
            // asking again is harmless when the camera still runs and restarts it when it does not.
            startCamera()
        }
    }

    func sceneEnteredBackground() {
        isInBackground = true
        reconcile()
    }

    /// A sheet covers the scanner: the camera pauses and the transfer keeps what it has.
    func setScannerCovered(_ covered: Bool) {
        isCovered = covered
        if !covered {
            forgetDeletedResult()
        }
        reconcile()
    }

    func scanAnother() {
        switch stage {
        case .completed(let result) where !result.wasSaved:
            receiver.reset() // the iPhone does not have the file, so it is wanted again
        case .completed, .failed:
            receiver.resetForAnother(at: ScanClock.now())
        case .preparing, .scanning, .saving, .cameraDenied, .cameraUnavailable:
            return // the second tap of a double tap
        }
        copyReset?.cancel()
        copyReset = nil
        didCopyText = false
        currentTransfer = nil
        smoothedRate = nil
        announcedQuarter = 0
        status = ScanStatus()
        stage = .preparing
        reconcile()
    }

    func retryCamera() {
        guard case .cameraUnavailable = stage else { return }
        stage = .preparing
        reconcile()
    }

    func toggleDiagnostics() {
        showsDiagnostics.toggle()
        if showsDiagnostics {
            let now = ScanClock.now()
            nextDiagnosticsAt = 0
            refreshDiagnostics(snapshot: receiver.snapshot(at: now), now: now)
        }
    }

    /// Copies the received text. It stays on this iPhone: the pasteboard is told not to hand it to
    /// the owner's other devices.
    func copyReceivedText() {
        guard case .completed(let result) = stage, let text = result.fullText else { return }
        copyLocally(text)
        didCopyText = true
        announce("Text copied")
        copyReset?.cancel()
        copyReset = Task { [weak self] in
            do {
                try await Task.sleep(nanoseconds: 2_000_000_000)
            } catch {
                return
            }
            self?.didCopyText = false
        }
    }

    func copyHash() {
        guard case .completed(let result) = stage else { return }
        copyLocally(result.hashHex)
        announce("SHA-256 copied")
    }

    // MARK: Camera

    private func makeCamera() -> CameraController {
        let receiver = self.receiver
        return CameraController(
            onPayloads: { [weak self] payloads in
                // On a camera queue. Feeding the receiver is cheap and thread-safe, so it happens
                // here; the main actor hears about it only when this frame ended the transfer.
                guard receiver.ingest(payloads, at: ScanClock.now()) else { return }
                Task { @MainActor [weak self] in
                    self?.refresh()
                }
            },
            onError: { [weak self] error in
                let text = error.localizedDescription
                Task { @MainActor [weak self] in
                    self?.visionFailed(text)
                }
            },
            onEvent: { [weak self] event in
                Task { @MainActor [weak self] in
                    self?.cameraChanged(event)
                }
            }
        )
    }

    /// Brings the camera, the screen lock and the ticker in line with the current state. Every input
    /// ends here, so calling it twice, or in any order, is harmless.
    private func reconcile() {
        var want = false
        switch stage {
        case .preparing, .scanning:
            want = hasAppeared && !isInBackground && !isCovered
        case .saving, .completed, .failed, .cameraDenied, .cameraUnavailable:
            want = false
        }

        if want, !cameraWanted {
            switch CameraController.authorizationStatus {
            case .authorized:
                break
            case .notDetermined:
                askForAccess()
                want = false
            case .denied, .restricted:
                stage = .cameraDenied
                want = false
            @unknown default:
                stage = .cameraDenied
                want = false
            }
        }

        if want != cameraWanted {
            cameraWanted = want
            if want {
                receiver.viewResumed(at: ScanClock.now())
                startCamera()
            } else {
                stopCamera()
                receiver.viewPaused(at: ScanClock.now())
            }
        }

        // The screen stays awake only while the camera is meant to run.
        if UIApplication.shared.isIdleTimerDisabled != want {
            UIApplication.shared.isIdleTimerDisabled = want
        }
        if want {
            startTicker()
        } else {
            stopTicker()
        }
    }

    private func askForAccess() {
        guard !isAskingForAccess else { return }
        isAskingForAccess = true
        CameraController.requestAccess { [weak self] granted in
            Task { @MainActor [weak self] in
                self?.accessAnswered(granted)
            }
        }
    }

    private func accessAnswered(_ granted: Bool) {
        isAskingForAccess = false
        if !granted, stage == .preparing || stage == .scanning {
            stage = .cameraDenied
        }
        reconcile()
    }

    private func startCamera() {
        startToken += 1
        let token = startToken
        camera.start { [weak self] result in
            Task { @MainActor [weak self] in
                self?.cameraStarted(result, token: token)
            }
        }
    }

    private func cameraStarted(_ result: Result<CaptureInfo, Error>, token: Int) {
        // An answer to a start that has since been stopped or repeated says nothing about now.
        guard cameraWanted, token == startToken else { return }
        switch result {
        case .success(let info):
            captureInfo = info
            isInterrupted = false
            if zoom != info.zoom {
                isAdoptingCameraZoom = true
                zoom = info.zoom
                isAdoptingCameraZoom = false
            }
            if !isCameraRunning {
                isCameraRunning = true
                searchingSince = ScanClock.now()
            }
            if stage == .preparing {
                stage = .scanning
            }
            refresh()
        case .failure(let error):
            stage = .cameraUnavailable(error.localizedDescription)
            reconcile()
        }
    }

    private func cameraChanged(_ event: CameraEvent) {
        guard cameraWanted else { return }
        switch event {
        case .interrupted:
            isInterrupted = true
            receiver.viewPaused(at: ScanClock.now())
        case .resumed:
            isInterrupted = false
            receiver.viewResumed(at: ScanClock.now())
            searchingSince = ScanClock.now()
        case .stopped(let error):
            // What the transfer has collected stays: "Try again" goes on where it stopped.
            stage = .cameraUnavailable(error.localizedDescription)
            reconcile()
            return
        }
        refresh()
    }

    private func stopCamera() {
        camera.stop()
        isCameraRunning = false
        isInterrupted = false
        searchingSince = nil
        visionWarningAt = nil
        visionWarning = nil
        if status.kind != .starting, stage == .preparing || stage == .scanning {
            status.kind = .starting
        }
    }

    private func applyZoom() {
        guard isCameraRunning else { return }
        camera.setZoom(zoom) { [weak self] info in
            Task { @MainActor [weak self] in
                self?.cameraReported(info)
            }
        }
    }

    private func cameraReported(_ info: CaptureInfo) {
        if info != captureInfo {
            captureInfo = info
        }
    }

    private func visionFailed(_ text: String) {
        guard isCameraRunning else { return }
        visionWarningAt = ScanClock.now()
        if visionWarning != text {
            visionWarning = text
        }
    }

    // MARK: Following the transfer

    private func startTicker() {
        guard ticker == nil else { return }
        ticker = Task { [weak self] in
            while !Task.isCancelled {
                self?.refresh()
                do {
                    try await Task.sleep(nanoseconds: ScannerModel.tickNanoseconds)
                } catch {
                    return
                }
            }
        }
    }

    private func stopTicker() {
        ticker?.cancel()
        ticker = nil
    }

    /// Looks at the receiver and publishes whatever changed.
    private func refresh() {
        let now = ScanClock.now()
        let snapshot = receiver.snapshot(at: now)
        switch snapshot.phase {
        case .completed(let file):
            complete(file, snapshot: snapshot)
        case .failed(let error):
            fail(error)
        case .searching, .receiving:
            follow(snapshot, now: now)
        }
    }

    private func follow(_ snapshot: Receiver.Snapshot, now: TimeInterval) {
        guard stage == .preparing || stage == .scanning else { return }

        if let shownAt = visionWarningAt, now - shownAt > ScannerModel.warningHold {
            visionWarningAt = nil
            visionWarning = nil
        }

        if let progress = snapshot.progress, !progress.isSameTransfer(as: currentTransfer) {
            // A new transfer, or the sender moved on to another file or preset: start the figures afresh.
            currentTransfer = progress
            smoothedRate = nil
            announcedQuarter = 0
        }
        if snapshot.phase == .receiving {
            let latest = snapshot.newPerSecond
            if let previous = smoothedRate {
                smoothedRate = previous + (latest - previous) * 0.2
            } else {
                smoothedRate = latest
            }
        }

        if snapshot.showsFinishedTransfer {
            searchingSince = now
        }
        var searchingFor: TimeInterval = 0
        if let since = searchingSince {
            searchingFor = now - since
        }
        let next = ScanStatus(
            snapshot: snapshot,
            isCameraRunning: isCameraRunning,
            isInterrupted: isInterrupted,
            searchingFor: searchingFor,
            newPiecesPerSecond: smoothedRate ?? 0
        )
        if next != status {
            announceChange(from: status, to: next)
            status = next
        }
        refreshDiagnostics(snapshot: snapshot, now: now)
    }

    private func complete(_ file: ReceivedFile, snapshot: Receiver.Snapshot) {
        guard stage == .preparing || stage == .scanning else { return }
        stage = .saving
        var finished = ScanStatus(
            snapshot: snapshot, isCameraRunning: true, isInterrupted: false, searchingFor: 0, newPiecesPerSecond: 0
        )
        finished.kind = .saving
        status = finished
        reconcile()
        completedTransfers += 1

        let elapsed = snapshot.elapsed ?? 0
        let store = self.store
        Task { [weak self] in
            // Writing the file and walking its content stay off the main thread.
            let result = await Task.detached(priority: .userInitiated) {
                TransferResult(file: file, elapsed: elapsed, store: store)
            }.value
            self?.show(result)
        }
    }

    private func show(_ result: TransferResult) {
        guard stage == .saving else { return }
        stage = .completed(result)
        library.reload()
        let text = result.announcement
        Task { [weak self] in
            // VoiceOver drops an announcement that collides with a change of screen, so this one
            // waits until the result screen is up.
            do {
                try await Task.sleep(nanoseconds: 700_000_000)
            } catch {
                return
            }
            guard let self, self.screen == .result else { return }
            self.announce(text)
        }
    }

    private func fail(_ error: TransferError) {
        guard stage == .preparing || stage == .scanning else { return }
        stage = .failed(error.description)
        reconcile()
        failedTransfers += 1
        announce("The transfer failed. \(error.description)")
    }

    /// The user may have deleted the file just received from the list of received files.
    private func forgetDeletedResult() {
        guard case .completed(var result) = stage, let url = result.fileURL else { return }
        if !FileManager.default.fileExists(atPath: url.path) {
            result.markDeleted()
            stage = .completed(result)
        }
    }

    // MARK: Diagnostics

    private func refreshDiagnostics(snapshot: Receiver.Snapshot, now: TimeInterval) {
        guard showsDiagnostics, now >= nextDiagnosticsAt else { return }
        // Four times a second on average, whatever the ticker's phase.
        nextDiagnosticsAt = max(nextDiagnosticsAt + ScannerModel.diagnosticsInterval, now)
        let text = DiagnosticsReport.text(capture: captureInfo, scan: camera.statistics(), snapshot: snapshot)
        if text != diagnostics {
            diagnostics = text
        }
    }

    // MARK: VoiceOver and the pasteboard

    private func announceChange(from old: ScanStatus, to new: ScanStatus) {
        guard UIAccessibility.isVoiceOverRunning else { return }
        if new.kind != old.kind {
            switch new.kind {
            case .receiving:
                announce(old.kind == .lostSight ? "Reading the code again" : "Code found. Receiving.")
            case .lostSight:
                announce("Lost sight of the code. Progress is kept.")
            case .newerSender:
                announce("This code comes from a newer version of the sender. Update this app to receive it.")
            case .tips:
                announce("No code found yet. Tips are on the screen.")
            case .alreadyReceived:
                announce("This file has already arrived. Start the next transfer on the sender page.")
            case .paused:
                announce("The camera is paused.")
            case .starting, .searching, .saving:
                break
            }
            return
        }
        guard new.kind == .receiving else { return }
        let quarter = Int(new.fraction * 4)
        if quarter > announcedQuarter, quarter < 4 {
            announcedQuarter = quarter
            announce("\(quarter * 25) percent")
        }
    }

    private func announce(_ text: String) {
        guard UIAccessibility.isVoiceOverRunning else { return }
        UIAccessibility.post(notification: .announcement, argument: text)
    }

    private func copyLocally(_ text: String) {
        UIPasteboard.general.setItems(
            [[UTType.utf8PlainText.identifier: text]],
            options: [.localOnly: true]
        )
    }
}
