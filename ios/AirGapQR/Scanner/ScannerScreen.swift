import SwiftUI

/// The scanner for a moving code. It shows the camera while scanning and the result once a transfer is done;
/// the received files open as a sheet on top of either.
@MainActor
struct ScannerScreen: View {
    @ObservedObject var model: ScannerModel
    /// Back to the scanner the app opens with.
    let goBack: () -> Void
    @Environment(\.scenePhase) private var scenePhase
    @State private var showsFiles = false

    var body: some View {
        stageContent
            .animation(.easeInOut(duration: 0.25), value: model.screen)
            // Over the camera the status bar has to be light, whatever the system appearance.
            .preferredColorScheme(model.screen == .camera ? .dark : nil)
            .onAppear {
                model.scannerAppeared()
            }
            .onChange(of: scenePhase, initial: true) { _, phase in
                if phase == .active {
                    model.sceneBecameActive()
                } else if phase == .background {
                    model.sceneEnteredBackground()
                }
            }
            .sheet(isPresented: $showsFiles, onDismiss: { model.setScannerCovered(false) }) {
                ReceivedFilesScreen(library: model.library)
            }
            .sensoryFeedback(.success, trigger: model.completedTransfers)
            .sensoryFeedback(.error, trigger: model.failedTransfers)
    }

    @ViewBuilder
    private var stageContent: some View {
        switch model.stage {
        case .preparing, .scanning, .saving:
            CameraStage(model: model, goBack: goBack, openFiles: { openFiles() })
        case .completed(let result):
            ResultScreen(
                result: result,
                symbol: "qrcode.viewfinder",
                scanAnother: { model.scanAnother() },
                openFiles: { openFiles() },
                goBack: goBack
            )
        case .failed(let reason):
            ScannerNotice(
                symbol: "exclamationmark.triangle",
                title: "The transfer did not pass its check",
                message: reason,
                advice: "Nothing was saved. Scan the code again.",
                actionTitle: "Try again",
                action: { model.scanAnother() },
                openFiles: { openFiles() },
                others: [wayBack]
            )
        case .cameraDenied:
            CameraAccessNotice(openFiles: { openFiles() }, others: [wayBack])
        case .cameraUnavailable(let reason):
            ScannerNotice(
                symbol: "video.slash",
                title: "The camera is not available",
                message: reason,
                advice: "Files you received earlier are still here.",
                actionTitle: "Try again",
                action: { model.retryCamera() },
                openFiles: { openFiles() },
                others: [wayBack]
            )
        }
    }

    private var wayBack: ScannerNotice.Other {
        ScannerNotice.Other(title: "Back", action: goBack)
    }

    private func openFiles() {
        // The camera pauses under the sheet; what the transfer has collected stays.
        model.setScannerCovered(true)
        showsFiles = true
    }
}

/// The live preview with the framing guide and, over it, the panels that say what is happening.
@MainActor
struct CameraStage: View {
    @ObservedObject var model: ScannerModel
    let goBack: () -> Void
    let openFiles: () -> Void

    var body: some View {
        ZStack {
            Color.black
                .ignoresSafeArea()
            CameraPreview(preview: model.preview, isRunning: model.isCameraRunning)
                .ignoresSafeArea()
                .accessibilityHidden(true)
            // Keeps the status bar and the top buttons readable over a bright screen.
            LinearGradient(
                colors: [Color.black.opacity(0.55), Color.black.opacity(0)],
                startPoint: .top,
                endPoint: .bottom
            )
            .frame(height: 140)
            .frame(maxHeight: .infinity, alignment: .top)
            .ignoresSafeArea()
            .allowsHitTesting(false)
            .accessibilityHidden(true)

            VStack(spacing: 0) {
                ScannerTopBar(
                    diagnosticsOn: model.showsDiagnostics,
                    goBack: goBack,
                    openFiles: { openFiles() },
                    toggleDiagnostics: { model.toggleDiagnostics() }
                )
                ZStack(alignment: .bottom) {
                    // The guide keeps its place and its size whatever the panels below it say, so
                    // the user never has to chase it. With very large text the panels may cover it.
                    ScanGuide(isReading: model.status.kind == .receiving)
                        .aspectRatio(1, contentMode: .fit)
                        .padding(.horizontal, 28)
                        .padding(.top, 8)
                        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
                    panels
                }
            }
        }
        .environment(\.colorScheme, .dark)
    }

    private var panels: some View {
        ViewThatFits(in: .vertical) {
            panelStack
            ScrollView {
                panelStack
            }
            .scrollBounceBehavior(.basedOnSize)
        }
        .padding(.horizontal, 12)
        .padding(.bottom, 8)
    }

    private var panelStack: some View {
        VStack(spacing: 10) {
            if model.showsDiagnostics {
                DiagnosticsPanel(text: model.diagnostics)
            }
            ScanPanel(status: model.status, warning: model.visionWarning)
            if model.showsZoom {
                ZoomControl(
                    zoom: $model.zoom,
                    range: model.zoomRange,
                    valueText: model.zoomText,
                    spokenValue: model.spokenZoom
                )
            }
        }
    }
}
