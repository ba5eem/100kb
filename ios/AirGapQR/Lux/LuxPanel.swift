import SwiftUI

/// One line that says what to do now, how much of the picture has arrived, and the two buttons.
@MainActor
struct LuxPanel: View {
    let status: LuxStatus
    /// What became of chosen photos.
    let notice: String?
    /// The camera is out of it for the moment.
    let isBusy: Bool
    let isStopped: Bool
    let stop: () -> Void
    let start: () -> Void
    let choosePhotos: () -> Void
    let openTestPictures: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            if let notice {
                Label {
                    Text(notice)
                } icon: {
                    Image(systemName: "photo")
                }
                .font(.subheadline)
            }
            VStack(alignment: .leading, spacing: 4) {
                Text(status.title)
                    .font(.headline)
                    .accessibilityAddTraits(.isHeader)
                // Room for three lines, so that the panel does not grow and shrink with every advice.
                Text(status.detail)
                    .font(.subheadline)
                    .foregroundStyle(OverlayStyle.secondaryText)
                    .lineLimit(3...)
            }
            signal
            if status.offersTestPictures {
                Button(action: openTestPictures) {
                    Label("Save test pictures", systemImage: "square.and.arrow.up")
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(PanelButtonStyle())
            }
            buttons
        }
        .foregroundStyle(Color.white)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(16)
        .background(
            OverlayStyle.background,
            in: RoundedRectangle(cornerRadius: OverlayStyle.cornerRadius, style: .continuous)
        )
    }

    private var signal: some View {
        VStack(alignment: .leading, spacing: 8) {
            ProgressView(value: status.signal)
                .tint(Color.accentColor)
            HStack(spacing: 12) {
                Text("Signal \(status.signalText)")
                Spacer(minLength: 0)
                Text(status.photosText)
            }
            .font(.footnote.monospacedDigit())
            .foregroundStyle(OverlayStyle.secondaryText)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Signal")
        .accessibilityValue("\(status.signalText), \(status.photosText)")
        .accessibilityAddTraits(.updatesFrequently)
    }

    /// Side by side, or one above the other when the text is large.
    private var buttons: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 10) {
                photoButton
                // Only as wide as its label, so that the other one gets the rest: half of the panel is too little for that on most iPhones,
                // and ViewThatFits only looks at the two together.
                cameraButton
                    .fixedSize(horizontal: true, vertical: false)
            }
            VStack(spacing: 10) {
                photoButton
                cameraButton
            }
        }
        .buttonStyle(PanelButtonStyle())
        .disabled(isBusy)
        .opacity(isBusy ? 0.4 : 1)
    }

    private var photoButton: some View {
        Button(action: choosePhotos) {
            Label("Choose a photo", systemImage: "photo.on.rectangle")
                .frame(maxWidth: .infinity)
        }
    }

    private var cameraButton: some View {
        Button(action: isStopped ? start : stop) {
            Label(isStopped ? "Start" : "Stop", systemImage: isStopped ? "play.fill" : "stop.fill")
                .lineLimit(1)
                .frame(maxWidth: .infinity)
        }
    }
}

private struct PanelButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.subheadline.weight(.semibold))
            .padding(.horizontal, 14)
            .frame(minHeight: OverlayStyle.touchTarget)
            .background(Color.white.opacity(configuration.isPressed ? 0.3 : 0.18), in: Capsule())
            .contentShape(Capsule())
    }
}
