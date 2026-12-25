import SwiftUI
import UIKit

/// A whole screen that says why the scanner cannot go on, with one action that helps.
@MainActor
struct ScannerNotice: View {
    let symbol: String
    let title: String
    let message: String
    let advice: String
    let actionTitle: String
    let action: () -> Void
    let openFiles: () -> Void
    /// What else can be done from here.
    var others: [Other] = []

    struct Other: Identifiable {
        let title: String
        let action: () -> Void
        var id: String { title }
    }

    var body: some View {
        GeometryReader { geometry in
            ScrollView {
                VStack(spacing: 16) {
                    Image(systemName: symbol)
                        .font(.largeTitle)
                        .imageScale(.large)
                        .foregroundStyle(.secondary)
                        .accessibilityHidden(true)
                    Text(title)
                        .font(.title2.weight(.semibold))
                        .accessibilityAddTraits(.isHeader)
                    Text(message)
                    Text(advice)
                        .foregroundStyle(.secondary)
                    Button(action: action) {
                        Text(actionTitle)
                            .frame(maxWidth: .infinity)
                            // The accent colour is light in dark mode, where the button's usual white would not show.
                            .foregroundStyle(Color(uiColor: .systemBackground))
                    }
                    .buttonStyle(.borderedProminent)
                    .controlSize(.large)
                    .padding(.top, 12)
                    ForEach(others) { other in
                        Button(other.title, action: other.action)
                            .controlSize(.large)
                    }
                    Button("Received files", action: openFiles)
                        .controlSize(.large)
                }
                .multilineTextAlignment(.center)
                .padding(24)
                // Centred when it fits, scrollable when large text makes it taller than the screen.
                .frame(maxWidth: .infinity, minHeight: geometry.size.height)
            }
            .scrollBounceBehavior(.basedOnSize)
        }
        .background(Color(uiColor: .systemBackground))
    }
}

/// The user said no to the camera, or a device policy did.
@MainActor
struct CameraAccessNotice: View {
    var advice = "In Settings, turn on Camera for Lux."
    let openFiles: () -> Void
    var others: [ScannerNotice.Other] = []
    @Environment(\.openURL) private var openURL

    var body: some View {
        ScannerNotice(
            symbol: "camera.fill",
            title: "Camera access is off",
            message: "Lux reads the other screen with the camera. Nothing it sees leaves this iPhone.",
            advice: advice,
            actionTitle: "Open Settings",
            action: { openSettings() },
            openFiles: openFiles,
            others: others
        )
    }

    private func openSettings() {
        if let url = URL(string: UIApplication.openSettingsURLString) {
            openURL(url)
        }
    }
}
