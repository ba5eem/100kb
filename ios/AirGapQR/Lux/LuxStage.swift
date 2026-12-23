import AVFoundation
import Lux
import SwiftUI

/// The square that is read with the live picture behind it and, below, what is happening and what to do.
@MainActor
struct LuxStage: View {
    @ObservedObject var model: LuxModel
    let openFiles: () -> Void
    let choosePhotos: () -> Void
    let openTestPictures: () -> Void
    let readMovingCode: () -> Void

    var body: some View {
        ZStack {
            Color.black
                .ignoresSafeArea()
            VStack(spacing: 0) {
                LuxTopBar(
                    showsDetails: model.showsDetails,
                    hasTestPictures: model.hasTestPictures,
                    openFiles: openFiles,
                    toggleDetails: { model.toggleDetails() },
                    copyDetails: { model.copyDetails() },
                    openTestPictures: openTestPictures,
                    readMovingCode: readMovingCode
                )
                .equatable()
                .background {
                    // The live picture reaches up to here, and may be a bright screen.
                    LinearGradient(
                        colors: [Color.black.opacity(0.55), Color.black.opacity(0)],
                        startPoint: .top,
                        endPoint: .bottom
                    )
                    .ignoresSafeArea(edges: .top)
                    .allowsHitTesting(false)
                }
                .zIndex(1)
                ZStack(alignment: .bottom) {
                    // The square keeps its place and its size whatever the panels below it say, so nobody has to
                    // chase it. With very large text the panels may cover it.
                    LuxFinder(
                        preview: model.preview,
                        isRunning: model.isCameraRunning,
                        isReading: model.status.isReading,
                        outline: model.outline
                    )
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
            if model.canZoom, model.isCameraRunning {
                ZoomSwitch(zoom: model.zoom, choose: { model.chooseZoom($0) })
            }
            if model.showsDetails {
                DiagnosticsPanel(text: model.details)
            }
            LuxPanel(
                status: model.status,
                notice: model.notice,
                isBusy: model.stage == .reading || model.stage == .saving,
                isStopped: model.stage == .stopped,
                stop: { model.stop() },
                start: { model.start() },
                choosePhotos: choosePhotos,
                openTestPictures: openTestPictures
            )
        }
    }
}

/// The received files on the left; on the right, in a menu, what is needed only now and then.
///
/// Compared by its two values: the screen changes several times a second while a picture is being read, and a menu that is built again
/// while it is open jumps.
@MainActor
private struct LuxTopBar: View, Equatable {
    let showsDetails: Bool
    let hasTestPictures: Bool
    let openFiles: () -> Void
    let toggleDetails: () -> Void
    let copyDetails: () -> Void
    let openTestPictures: () -> Void
    let readMovingCode: () -> Void

    nonisolated static func == (left: LuxTopBar, right: LuxTopBar) -> Bool {
        left.showsDetails == right.showsDetails && left.hasTestPictures == right.hasTestPictures
    }

    var body: some View {
        HStack(spacing: 12) {
            ReceivedFilesButton(openFiles: openFiles)
            Spacer(minLength: 0)
            Menu {
                Button(action: toggleDetails) {
                    Label(showsDetails ? "Hide details" : "Show details", systemImage: "info.circle")
                }
                if showsDetails {
                    Button(action: copyDetails) {
                        Label("Copy details", systemImage: "doc.on.doc")
                    }
                }
                Button(action: openTestPictures) {
                    Label("Save test pictures", systemImage: "square.and.arrow.up")
                }
                .disabled(!hasTestPictures)
                Divider()
                Button(action: readMovingCode) {
                    Label("Read a moving code", systemImage: "qrcode.viewfinder")
                }
            } label: {
                TopBarSymbol(name: "ellipsis")
            }
            .accessibilityLabel("More")
        }
        .buttonStyle(.plain)
        .foregroundStyle(Color.white)
        .padding(.horizontal, 12)
        .padding(.top, 4)
    }
}

/// What is inside this square gets read, and nothing else.
@MainActor
private struct LuxFinder: View {
    let preview: AVCaptureVideoPreviewLayer
    let isRunning: Bool
    let isReading: Bool
    let outline: [PhotoPoint]

    var body: some View {
        Color.clear
            .aspectRatio(1, contentMode: .fit)
            .overlay {
                FoundPicture(corners: outline)
                    .stroke(Color.accentColor, style: StrokeStyle(lineWidth: 3, lineJoin: .round))
                    .allowsHitTesting(false)
                    .accessibilityHidden(true)
            }
            .overlay {
                ScanGuide(isReading: isReading)
                    .padding(4)
            }
            .background {
                // The camera's picture is 3 to 4 when the phone is held upright. As wide as the square, it reaches a little further up
                // and down, and the square is exactly the part of it that gets read.
                CameraPreview(preview: preview, isRunning: isRunning)
                    .aspectRatio(3.0 / 4, contentMode: .fill)
                    .allowsHitTesting(false)
                    .accessibilityHidden(true)
            }
    }
}

/// The outline of the picture that was found.
private struct FoundPicture: Shape {
    /// As fractions of the width and height.
    let corners: [PhotoPoint]

    func path(in rect: CGRect) -> Path {
        var path = Path()
        guard corners.count == 4 else { return path }
        path.addLines(corners.map { CGPoint(x: rect.minX + $0.x * rect.width, y: rect.minY + $0.y * rect.height) })
        path.closeSubpath()
        return path
    }
}

/// 1x and 2x, like in the Camera app.
@MainActor
private struct ZoomSwitch: View {
    let zoom: Double
    let choose: (Double) -> Void

    var body: some View {
        HStack(spacing: 2) {
            ForEach(LuxCamera.zoomSteps, id: \.self) { step in
                let isChosen = abs(zoom - step) < 0.01
                Button {
                    choose(step)
                } label: {
                    Text(verbatim: "\(Int(step))x")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(isChosen ? Color.black : Color.white)
                        .frame(minWidth: OverlayStyle.touchTarget, minHeight: OverlayStyle.touchTarget)
                        .background(isChosen ? Color.white : Color.clear, in: Circle())
                        .contentShape(Circle())
                }
                .accessibilityLabel("\(Int(step))x zoom")
                .accessibilityAddTraits(isChosen ? .isSelected : [])
            }
        }
        .buttonStyle(.plain)
        .padding(2)
        .background(OverlayStyle.background, in: Capsule())
    }
}
