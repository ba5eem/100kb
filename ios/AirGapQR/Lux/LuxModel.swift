import AGQRKit
import AVFoundation
import Combine
import Foundation
import Lux
import UIKit

/// The scanner for a Lux picture: owns the camera and the reader, and everything the screens show about them.
///
/// Camera frames are read on the reader's own queue. This object hears about each photo that has been read and turns that into the plain
/// values the views lay out.
@MainActor
final class LuxModel: ObservableObject {
    enum Stage: Equatable {
        /// Waiting for the camera permission or for the camera to start.
        case preparing
        /// The camera is in use (or paused while the scanner is covered or in the background).
        case scanning
        /// The person has stopped the camera.
        case stopped
        /// Photos from the library are being read; the camera rests.
        case reading
        /// The content is there; the file is being written.
        case saving
        case completed(TransferResult)
        /// Camera access is denied or restricted.
        case cameraDenied
        /// No camera, or it would not start.
        case cameraUnavailable(String)
    }

    /// Which screen is up, without the values it shows.
    enum Screen: Equatable {
        case camera, result, cameraDenied, cameraUnavailable
    }

    /// Loads the file of a photo that was chosen; nil when that fails.
    typealias PhotoLoader = @Sendable () async -> Data?

    // MARK: What the views read

    @Published private(set) var stage: Stage = .preparing
    @Published private(set) var status = LuxStatus()
    /// Where the picture is, as fractions of the finder's width and height. Empty when it is not in view.
    @Published private(set) var outline: [PhotoPoint] = []
    /// What became of chosen photos, or of a picture that could not be used. For a few seconds.
    @Published private(set) var notice: String?
    /// Flips to true each time the camera has started, which is also what the preview waits for.
    @Published private(set) var isCameraRunning = false
    @Published private(set) var zoom = LuxCamera.firstZoom
    @Published private(set) var canZoom = false
    @Published private(set) var hasTestPictures = false
    @Published private(set) var showsDetails = false
    @Published private(set) var details = ""
    /// Counts files that have arrived; the screen plays a haptic when it changes.
    @Published private(set) var completedScans = 0

    let library: ReceivedFilesModel

    var screen: Screen {
        switch stage {
        case .preparing, .scanning, .stopped, .reading, .saving: return .camera
        case .completed: return .result
        case .cameraDenied: return .cameraDenied
        case .cameraUnavailable: return .cameraUnavailable
        }
    }

    /// For `CameraPreview` only.
    var preview: AVCaptureVideoPreviewLayer { camera.preview }

    // MARK: Private state

    /// Seconds. A photo that has not come out of the library after this time counts as one that cannot be opened.
    private static let loadingTime: TimeInterval = 60
    /// The same for the photos after one that did not come: they hardly will either, and nobody should wait a minute for each.
    private static let shortLoadingTime: TimeInterval = 10
    /// Seconds between two things that VoiceOver says by itself, so that it can finish the first.
    private static let speechInterval: TimeInterval = 4

    private let store: ReceivedFileStore
    private lazy var scanner: LuxScanner = makeScanner()
    private lazy var camera: LuxCamera = makeCamera()

    private var hasAppeared = false
    private var isInBackground = false
    private var isCovered = false
    /// What the camera was last told: true after `start`, false after `stop`.
    private var cameraWanted = false
    private var isAskingForAccess = false
    /// Something else has the camera for the moment.
    private var isInterrupted = false
    private var startToken = 0

    private var captureInfo = CaptureInfo()
    private var report = ScanReport()
    /// When the picture that is being read came into view.
    private var firstSeen: TimeInterval?
    private var arrivedHash: [UInt8]?
    /// Reads the chosen photos.
    private var reading: Task<Void, Never>?
    private var noticeTimer: Task<Void, Never>?
    private var lastSpoken: (text: String, time: TimeInterval) = ("", -.infinity)

    init(library: ReceivedFilesModel) {
        self.library = library
        store = ReceivedFileStore(directory: library.directory)
    }

    private func makeScanner() -> LuxScanner {
        LuxScanner { [weak self] report in
            // The main queue keeps the order: a report never overtakes a newer one.
            DispatchQueue.main.async { [weak self] in
                self?.reported(report)
            }
        }
    }

    private func makeCamera() -> LuxCamera {
        LuxCamera(scanner: scanner) { [weak self] event in
            Task { @MainActor [weak self] in
                self?.cameraChanged(event)
            }
        }
    }

    // MARK: What the views tell

    func scannerAppeared() {
        hasAppeared = true
        reconcile()
    }

    func sceneBecameActive() {
        isInBackground = false
        if stage == .cameraDenied, LuxCamera.authorizationStatus == .authorized {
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

    /// Something else is on the screen: the camera pauses, and what has been read so far stays.
    func setCovered(_ covered: Bool) {
        isCovered = covered
        if !covered {
            forgetDeletedResult()
        }
        reconcile()
    }

    func stop() {
        guard stage == .preparing || stage == .scanning else { return }
        clearNotice()
        stage = .stopped
        status = status.stopped
        reconcile()
    }

    func start() {
        guard stage == .stopped else { return }
        clearNotice()
        stage = .preparing
        status = status.starting
        reconcile()
    }

    func retryCamera() {
        guard case .cameraUnavailable = stage else { return }
        clearNotice()
        stage = .preparing
        status = status.starting
        reconcile()
    }

    func scanAnother() {
        guard case .completed(let result) = stage else { return } // the second tap of a double tap
        clearNotice()
        // A file that the iPhone does not have is wanted again.
        scanner.begin(after: result.wasSaved ? arrivedHash : nil)
        report = ScanReport()
        firstSeen = nil
        status = LuxStatus()
        stage = .preparing
        reconcile()
    }

    func chooseZoom(_ factor: Double) {
        guard isCameraRunning, factor != zoom else { return }
        zoom = factor
        camera.setZoom(factor) { [weak self] info in
            Task { @MainActor [weak self] in
                self?.captureInfo = info
            }
        }
        scanner.viewChanged()
        outline = []
    }

    func toggleDetails() {
        showsDetails.toggle()
        refreshDetails()
    }

    func copyDetails() {
        Clipboard.copy(currentDetails.text)
        VoiceOver.announce("Details copied")
    }

    // MARK: Photos

    /// Reads photos of a picture, or screenshots. They add up with what the camera has seen of the same picture.
    func read(_ photos: [PhotoLoader]) {
        let before = stage
        switch before {
        case .preparing, .scanning, .stopped, .cameraDenied, .cameraUnavailable: break
        case .reading, .saving, .completed: return
        }
        guard !photos.isEmpty else { return }
        clearNotice()
        stage = .reading
        reconcile()
        reading = Task { [weak self] in
            await self?.read(photos, before: before)
        }
    }

    private func read(_ photos: [PhotoLoader], before: Stage) async {
        var best: ScanReport?
        var unopened = 0
        var patience = LuxModel.loadingTime
        let started = ScanClock.now()
        for (index, load) in photos.enumerated() {
            status = status.reading(photo: index + 1, of: photos.count)
            speak(status.title)
            let isLast = index + 1 == photos.count
            let asked = ScanClock.now()
            let file = await LuxModel.file(from: load, within: patience)
            guard isStillReading else { return }
            if file == nil, ScanClock.now() - asked > LuxModel.shortLoadingTime { patience = LuxModel.shortLoadingTime }
            guard let file, let report = await scanner.read(photo: file, isFirst: best == nil, isLast: isLast) else {
                guard isStillReading else { return }
                unopened += 1
                continue
            }
            guard take(report, since: started) else { return }
            if LuxModel.usefulness(of: report) >= LuxModel.usefulness(of: best) { best = report }
        }
        // The try with all patience, for what the photos have added: none of them was tried that way before. Asked for after every batch,
        // because it also turns the scan back to the camera. It tries nothing when none of the photos was added.
        if let report = await scanner.finishPhotos() {
            guard take(report, since: started) else { return }
        }
        guard isStillReading else { return }

        if notice == nil {
            show(LuxStatus.verdict(on: best, of: photos.count, unopened: unopened, nearestFocusMM: captureInfo.minimumFocusDistanceMM))
        }
        switch before {
        case .scanning: stage = .preparing
        default: stage = before
        }
        status = stage == .stopped ? waitingStatus.stopped : status.starting
        reconcile()
    }

    /// What the loader gives, or nil when it takes too long: without a network, the library may never answer for a photo that is only in
    /// iCloud. A group of tasks would not do here, because it waits for all of them.
    private static func file(from load: @escaping PhotoLoader, within time: TimeInterval) async -> Data? {
        let (answers, end) = AsyncStream<Data?>.makeStream()
        let loading = Task { _ = end.yield(await load()) }
        let limit = Task {
            try? await Task.sleep(nanoseconds: UInt64(time * 1_000_000_000))
            _ = end.yield(nil)
        }
        defer {
            loading.cancel()
            limit.cancel()
        }
        for await answer in answers {
            return answer
        }
        return nil
    }

    private static func usefulness(of report: ScanReport?) -> Int {
        switch report?.info.outcome {
        case .added?: return 4
        case .poor?: return 3
        case .seen?: return 2
        case .nothing?: return 1
        case nil: return 0
        }
    }

    /// False when a file has arrived while the chosen photos were read: the last try with the camera's photos may have brought it. Then there
    /// is nothing left to do for them, also when others have been chosen since. Only for the task that reads them.
    private var isStillReading: Bool {
        stage == .reading && !Task.isCancelled
    }

    /// False when there is nothing left to read for: a file has arrived.
    private func take(_ report: ScanReport, since started: TimeInterval) -> Bool {
        guard isStillReading else { return false }
        note(report)
        status.count(report)
        switch report.ending {
        case .file(let file)?:
            complete(file, elapsed: ScanClock.now() - started)
            return false
        case .refused(let error)?:
            show(refusal(error, isFromCamera: false))
            return true
        case nil:
            return true
        }
    }

    // MARK: Test pictures

    /// Writes the last photos into one file for sharing. nil when there are none.
    func writeTestPictures() async throws -> URL? {
        let device = UIDevice.current
        let json = try currentDetails.json(device: LuxModel.deviceModel, system: "\(device.systemName) \(device.systemVersion)")
        guard let archive = try await scanner.testPictures(report: json) else { return nil }
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("Lux test pictures.zip")
        try await Task.detached(priority: .userInitiated) {
            try archive.write(to: url, options: .atomic)
        }.value
        return url
    }

    /// "iPhone16,1".
    private static var deviceModel: String {
        var system = utsname()
        uname(&system)
        return withUnsafeBytes(of: &system.machine) { bytes in
            String(decoding: bytes.prefix { $0 != 0 }, as: UTF8.self)
        }
    }

    // MARK: Camera

    /// Brings the camera and the screen lock in line with the current state. Every input
    /// ends here, so calling it twice, or in any order, is harmless.
    private func reconcile() {
        var want = false
        switch stage {
        case .preparing, .scanning:
            want = hasAppeared && !isInBackground && !isCovered
        case .stopped, .reading, .saving, .completed, .cameraDenied, .cameraUnavailable:
            want = false
        }

        if want, !cameraWanted {
            switch LuxCamera.authorizationStatus {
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
                startCamera()
            } else {
                stopCamera()
            }
        }

        // The screen stays awake while the camera is meant to run, and while chosen photos are read: a blurred one takes up to a minute, nobody
        // touches the screen in that time, and an iPhone that locks itself stops the reading in the middle.
        ScreenLock.keepAwake(want || stage == .reading, for: .pictures)
    }

    private func askForAccess() {
        guard !isAskingForAccess else { return }
        isAskingForAccess = true
        LuxCamera.requestAccess { [weak self] granted in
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
            zoom = info.zoom
            canZoom = LuxCamera.zoomSteps.allSatisfy { $0 >= info.minZoom && $0 <= info.maxZoom }
            if !isCameraRunning {
                isCameraRunning = true
                // The phone may have moved while the camera was off.
                scanner.viewChanged()
            }
            if stage == .preparing {
                stage = .scanning
                status = waitingStatus
            }
            if notice != nil {
                expireNotice()
            }
            refreshDetails()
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
            outline = []
            change(to: status.paused)
        case .resumed:
            isInterrupted = false
            scanner.viewChanged()
            change(to: waitingStatus)
        case .stopped(let error):
            // What has been read stays: "Try again" goes on where it stopped.
            stage = .cameraUnavailable(error.localizedDescription)
            reconcile()
        }
    }

    /// The camera runs, and nothing has been read since.
    private var waitingStatus: LuxStatus {
        var report = ScanReport()
        if !self.report.isRepeat { // what has arrived does not count for the next picture
            report.info.count = self.report.info.count
            report.signal = self.report.signal
        }
        return LuxStatus(report, nearestFocusMM: captureInfo.minimumFocusDistanceMM)
    }

    private func stopCamera() {
        camera.stop()
        isCameraRunning = false
        isInterrupted = false
        outline = []
    }

    // MARK: Following the scan

    private func reported(_ report: ScanReport) {
        switch report.ending {
        case .file(let file)?:
            // Also when the camera has just been stopped or covered: the file is what everybody was waiting for.
            switch stage {
            case .saving, .completed: return
            default: break
            }
            note(report)
            complete(file, elapsed: ScanClock.now() - (firstSeen ?? ScanClock.now()))
            return
        case .refused(let error)?:
            if isCameraRunning { show(refusal(error, isFromCamera: true)) }
        case nil:
            break
        }
        guard stage == .scanning, isCameraRunning, !isInterrupted else { return }
        note(report)
        camera.hold(report.holdsLens)
        outline = Finder.outline(corners: report.info.corners, width: captureInfo.width, height: captureInfo.height)
        change(to: LuxStatus(report, nearestFocusMM: captureInfo.minimumFocusDistanceMM))
    }

    private func note(_ report: ScanReport) {
        let isNewPicture = report.info.outcome == .added && report.info.count == 1 && self.report.info.count != 1
        if isNewPicture || (firstSeen == nil && report.info.outcome != .nothing) {
            firstSeen = ScanClock.now()
        }
        self.report = report
        if hasTestPictures != report.hasTestPictures {
            hasTestPictures = report.hasTestPictures
        }
        refreshDetails()
    }

    private func change(to next: LuxStatus) {
        guard next != status else { return }
        if next.title != status.title {
            speak([next.title, next.detail].filter { !$0.isEmpty }.joined(separator: ". "))
        }
        status = next
    }

    /// - Parameter isFromCamera: the camera goes on reading by itself. After chosen photos, the person has to do something.
    private func refusal(_ error: TransferError, isFromCamera: Bool) -> String {
        if case .envelopeVersionUnsupported = error {
            return "This picture was made by a newer version of the sender. Update this app, or use the page that came with it."
        }
        // From a photo at the very limit, the error correction can end at a neighbour of the right picture: see still/FORMAT.md. Another
        // photo settles that, so the picture is not called damaged at the first time. The camera takes the next one by itself. A chosen
        // file that is read again ends the same way, so there the person is asked for another one.
        var next = "Reading it again."
        if !isFromCamera {
            next = "Take another photo or screenshot of the picture and choose that one."
            next += " If it ends the same way, make the picture again with the Lux sender."
        }
        return "The picture was read, but its content did not pass the check. Nothing was saved. \(next)"
    }

    private func complete(_ file: ReceivedFile, elapsed: TimeInterval) {
        reading?.cancel()
        clearNotice()
        stage = .saving
        status = status.saving
        reconcile()
        completedScans += 1
        arrivedHash = file.sha256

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
            guard self?.screen == .result else { return }
            VoiceOver.announce(text)
        }
    }

    /// The user may have deleted the file just received from the list of received files.
    private func forgetDeletedResult() {
        guard case .completed(var result) = stage, let url = result.fileURL else { return }
        if !FileManager.default.fileExists(atPath: url.path) {
            result.markDeleted()
            stage = .completed(result)
        }
    }

    // MARK: Notices, details and VoiceOver

    private func show(_ text: String) {
        if notice != text {
            notice = text
            VoiceOver.announce(text)
        }
        expireNotice()
    }

    /// Without the camera there is nothing newer to say, so then the notice stays, and its time begins with the camera.
    private func expireNotice() {
        let time = LuxModel.nanoseconds(toRead: notice ?? "")
        noticeTimer?.cancel()
        noticeTimer = Task { [weak self] in
            try? await Task.sleep(nanoseconds: time)
            guard !Task.isCancelled else { return }
            self?.noticeExpired()
        }
    }

    /// Half a second for each word, and ten seconds at least.
    private static func nanoseconds(toRead text: String) -> UInt64 {
        max(10_000_000_000, UInt64(text.split(separator: " ").count) * 500_000_000)
    }

    private func noticeExpired() {
        if isCameraRunning {
            notice = nil
        }
    }

    private func clearNotice() {
        noticeTimer?.cancel()
        noticeTimer = nil
        if notice != nil {
            notice = nil
        }
    }

    private func refreshDetails() {
        guard showsDetails else { return }
        let text = currentDetails.text
        if text != details {
            details = text
        }
    }

    private var currentDetails: LuxDetails {
        LuxDetails(capture: captureInfo, counters: scanner.counters(), report: report, settings: scanner.settings())
    }

    /// For what changes by itself while the camera is held over the picture.
    private func speak(_ text: String) {
        let now = ScanClock.now()
        guard text != lastSpoken.text, now - lastSpoken.time >= LuxModel.speechInterval else { return }
        lastSpoken = (text, now)
        VoiceOver.announce(text)
    }
}
