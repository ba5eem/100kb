import SwiftUI

/// What everything that lies over the live picture has in common. The picture behind it is a bright
/// screen, so the panels are nearly opaque black: white text stays readable over a white page.
enum OverlayStyle {
    static let background = Color.black.opacity(0.72)
    static let secondaryText = Color.white.opacity(0.82)
    static let cornerRadius: CGFloat = 14
    static let touchTarget: CGFloat = 44
}

/// Opens the received files.
@MainActor
struct ReceivedFilesButton: View {
    let openFiles: () -> Void

    var body: some View {
        Button(action: openFiles) {
            Label("Received files", systemImage: "folder")
                .font(.subheadline.weight(.semibold))
                .lineLimit(1)
                .padding(.horizontal, 14)
                .frame(minHeight: OverlayStyle.touchTarget)
                .background(OverlayStyle.background, in: Capsule())
                .contentShape(Capsule())
        }
    }
}

/// The symbol on one of the round buttons at the top.
@MainActor
struct TopBarSymbol: View {
    let name: String

    var body: some View {
        Image(systemName: name)
            .font(.title3)
            .frame(minWidth: OverlayStyle.touchTarget, minHeight: OverlayStyle.touchTarget)
            .background(OverlayStyle.background, in: Circle())
            .contentShape(Circle())
    }
}

/// The way back and the received files on the left, the diagnostics switch on the right.
@MainActor
struct ScannerTopBar: View {
    let diagnosticsOn: Bool
    let goBack: () -> Void
    let openFiles: () -> Void
    let toggleDiagnostics: () -> Void

    var body: some View {
        HStack(spacing: 12) {
            Button(action: goBack) {
                TopBarSymbol(name: "chevron.backward")
            }
            .accessibilityLabel("Back")
            ReceivedFilesButton(openFiles: openFiles)
            Spacer(minLength: 0)
            Button(action: toggleDiagnostics) {
                TopBarSymbol(name: diagnosticsOn ? "info.circle.fill" : "info.circle")
            }
            .accessibilityLabel("Diagnostics")
            .accessibilityValue(diagnosticsOn ? "Shown" : "Hidden")
        }
        .buttonStyle(.plain)
        .foregroundStyle(Color.white)
        .padding(.horizontal, 12)
        .padding(.top, 4)
    }
}

/// Four corner marks: where to put the code. They light up while the code is being read.
@MainActor
struct ScanGuide: View {
    let isReading: Bool

    var body: some View {
        CornerMarks(armFraction: 0.13, cornerRadius: 18)
            .stroke(
                isReading ? Color.accentColor : Color.white.opacity(0.9),
                style: StrokeStyle(lineWidth: isReading ? 6 : 4, lineCap: .round, lineJoin: .round)
            )
            .shadow(color: Color.black.opacity(0.45), radius: 3, y: 1)
            .animation(.easeOut(duration: 0.2), value: isReading)
            .allowsHitTesting(false)
            .accessibilityHidden(true)
    }
}

private struct CornerMarks: Shape {
    let armFraction: CGFloat
    let cornerRadius: CGFloat

    func path(in rect: CGRect) -> Path {
        let arm = min(rect.width, rect.height) * armFraction + cornerRadius
        let radius = min(cornerRadius, arm)
        // One mark at the top left, then the same mark mirrored into the other three corners.
        let corners: [(x: CGFloat, y: CGFloat, right: CGFloat, down: CGFloat)] = [
            (rect.minX, rect.minY, 1, 1),
            (rect.maxX, rect.minY, -1, 1),
            (rect.maxX, rect.maxY, -1, -1),
            (rect.minX, rect.maxY, 1, -1)
        ]
        var path = Path()
        for corner in corners {
            path.move(to: CGPoint(x: corner.x, y: corner.y + corner.down * arm))
            path.addLine(to: CGPoint(x: corner.x, y: corner.y + corner.down * radius))
            path.addQuadCurve(
                to: CGPoint(x: corner.x + corner.right * radius, y: corner.y),
                control: CGPoint(x: corner.x, y: corner.y)
            )
            path.addLine(to: CGPoint(x: corner.x + corner.right * arm, y: corner.y))
        }
        return path
    }
}

/// The camera's zoom, limited to the range in which it still adds real detail.
@MainActor
struct ZoomControl: View {
    @Binding var zoom: Double
    let range: ClosedRange<Double>
    let valueText: String
    let spokenValue: String

    var body: some View {
        HStack(spacing: 12) {
            Slider(value: $zoom, in: range) {
                Text("Zoom")
            } minimumValueLabel: {
                Image(systemName: "minus.magnifyingglass")
            } maximumValueLabel: {
                Image(systemName: "plus.magnifyingglass")
            }
            .accessibilityValue(spokenValue)
            Text(valueText)
                .font(.subheadline.monospacedDigit())
                .accessibilityHidden(true)
        }
        .foregroundStyle(Color.white)
        .padding(.horizontal, 16)
        .frame(minHeight: OverlayStyle.touchTarget)
        .background(
            OverlayStyle.background,
            in: RoundedRectangle(cornerRadius: OverlayStyle.cornerRadius, style: .continuous)
        )
    }
}
