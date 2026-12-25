import SwiftUI

/// Says what the scanner is doing and what to do next, and shows the progress of a transfer.
@MainActor
struct ScanPanel: View {
    let status: ScanStatus
    /// The latest failure of the QR reader, if failures keep coming.
    let warning: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            heading
            if status.kind == .tips {
                tips
            }
            if status.hasProgress {
                progress
            }
            if let warning {
                Label {
                    Text("The QR reader reported a problem. \(warning)")
                } icon: {
                    Image(systemName: "exclamationmark.triangle.fill")
                }
                .font(.footnote)
            }
        }
        .foregroundStyle(Color.white)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(16)
        .background(
            OverlayStyle.background,
            in: RoundedRectangle(cornerRadius: OverlayStyle.cornerRadius, style: .continuous)
        )
    }

    // MARK: Heading

    private var heading: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title)
                .font(.headline)
                .accessibilityAddTraits(.isHeader)
            if !detail.isEmpty {
                Text(detail)
                    .font(.subheadline)
                    .foregroundStyle(OverlayStyle.secondaryText)
            }
        }
    }

    private var title: String {
        switch status.kind {
        case .starting: return "Starting the camera"
        case .searching: return "Point the camera at the code"
        case .tips: return "No code found yet"
        case .receiving: return "Receiving"
        case .lostSight: return "Lost sight of the code"
        case .alreadyReceived: return "This file has already arrived"
        case .paused: return "The camera is paused"
        case .newerSender: return "This app is too old for that code"
        case .saving: return "Saving the file"
        }
    }

    private var detail: String {
        switch status.kind {
        case .searching: return "Fit the whole code between the marks."
        case .lostSight: return "Point the camera at it again. The pieces you have are kept."
        case .alreadyReceived:
            return "Start the next transfer on the sender page. To receive this file again, point the camera away for a moment."
        case .paused: return "Something else is using it, or the iPhone is too warm. Scanning goes on by itself."
        case .newerSender: return "The sender page uses a newer format. Update this app, or use the page that came with it."
        case .starting, .tips, .receiving, .saving: return ""
        }
    }

    // MARK: Tips

    /// One line each: on a small iPhone longer ones make the panel cover the marks they talk about.
    private var tips: some View {
        VStack(alignment: .leading, spacing: 8) {
            tip("play.circle", "Check that the code is moving.")
            tip("arrow.up.left.and.arrow.down.right", "Fill the marks, then hold still.")
            tip("sun.max", "Brighten the screen, avoid reflections.")
            tip("tortoise", "Choose Steady on the sender page.")
        }
    }

    private func tip(_ symbol: String, _ text: String) -> some View {
        Label {
            Text(text)
        } icon: {
            Image(systemName: symbol)
        }
        .font(.subheadline)
        .foregroundStyle(OverlayStyle.secondaryText)
    }

    // MARK: Progress

    private var progress: some View {
        VStack(alignment: .leading, spacing: 8) {
            ProgressView(value: status.fraction)
                .tint(Color.accentColor)
            pair(status.piecesText, status.percentText)
                .font(.subheadline.weight(.semibold).monospacedDigit())
            pair(status.rateText, status.timeLeftText)
                .font(.footnote.monospacedDigit())
                .foregroundStyle(OverlayStyle.secondaryText)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Transfer progress")
        .accessibilityValue(status.spokenProgress)
        .accessibilityAddTraits(.updatesFrequently)
    }

    /// Two figures side by side, or one above the other when the text is large.
    private func pair(_ leading: String, _ trailing: String) -> some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 12) {
                Text(leading)
                Spacer(minLength: 0)
                Text(trailing)
            }
            .lineLimit(1)
            VStack(alignment: .leading, spacing: 2) {
                Text(leading)
                if !trailing.isEmpty {
                    Text(trailing)
                }
            }
        }
    }
}
