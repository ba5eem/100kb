import QuickLook
import SwiftUI

/// A file that has arrived: the hash to compare with the sender's screen, and what to do next.
@MainActor
struct ResultScreen: View {
    let result: TransferResult
    /// Stands beside "Scan another file".
    let symbol: String
    let scanAnother: () -> Void
    let openFiles: () -> Void
    /// Back to the scanner the app opens with; nil when this is that one.
    var goBack: (() -> Void)?
    @State private var previewURL: URL?
    @State private var didCopyText = false

    var body: some View {
        NavigationStack {
            List {
                fileSection
                hashSection
                if !result.textPreview.isEmpty {
                    textSection
                }
                detailSection
            }
            .navigationTitle(result.wasSaved ? "File received" : "File not saved")
            .toolbar {
                if let goBack {
                    ToolbarItem(placement: .topBarLeading) {
                        Button(action: goBack) {
                            Label("Back", systemImage: "chevron.backward")
                        }
                    }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button(action: openFiles) {
                        Label("Received files", systemImage: "folder")
                    }
                }
            }
            .safeAreaInset(edge: .bottom) {
                Button(action: scanAnother) {
                    Label("Scan another file", systemImage: symbol)
                        .frame(maxWidth: .infinity)
                        // The accent colour is light in dark mode, where the button's usual white would not show.
                        .foregroundStyle(Color(uiColor: .systemBackground))
                }
                .buttonStyle(.borderedProminent)
                .controlSize(.large)
                .padding(.horizontal, 20)
                .padding(.vertical, 12)
                .background(.bar)
            }
            .quickLookPreview($previewURL)
        }
        .task(id: didCopyText) {
            guard didCopyText else { return }
            do {
                try await Task.sleep(nanoseconds: 2_000_000_000)
            } catch {
                return
            }
            didCopyText = false
        }
    }

    private var fileSection: some View {
        Section {
            VStack(alignment: .leading, spacing: 4) {
                Text(result.fileName)
                    .font(.headline)
                    .textSelection(.enabled)
                Text(result.storageNote)
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            }
            .padding(.vertical, 4)
            if let url = result.fileURL {
                ShareLink(item: url) {
                    Label("Share", systemImage: "square.and.arrow.up")
                }
                Button {
                    previewURL = url
                } label: {
                    Label("Preview", systemImage: "eye")
                }
            }
        }
    }

    private var hashSection: some View {
        Section {
            Text(hashText)
                .textSelection(.enabled)
                .accessibilityLabel("SHA-256")
                .accessibilityValue(result.hashSpoken)
            Button {
                Clipboard.copy(result.hashHex)
                VoiceOver.announce("SHA-256 copied")
            } label: {
                Label("Copy SHA-256", systemImage: "doc.on.doc")
            }
        } header: {
            Text("SHA-256")
        } footer: {
            Text("The content matches this hash. If the sender page shows the same one, this is the same file.")
        }
    }

    /// Groups of eight digits, the first in bold like on the sender page. The spaces let the line wrap
    /// between groups at any text size.
    private var hashText: AttributedString {
        var text = AttributedString()
        for (index, group) in result.hashGroups.enumerated() {
            var part = AttributedString(index == 0 ? group : " " + group)
            let font: Font = index == 0 ? Font.footnote.monospaced().bold() : Font.footnote.monospaced()
            part.font = font
            text.append(part)
        }
        return text
    }

    private var textSection: some View {
        Section {
            Text(verbatim: result.textPreview)
                .font(.callout)
                .textSelection(.enabled)
            Button {
                copyText()
            } label: {
                Label(didCopyText ? "Copied" : "Copy text", systemImage: didCopyText ? "checkmark" : "doc.on.doc")
            }
        } header: {
            Text("Text")
        } footer: {
            if result.previewIsPartial {
                Text("Only the beginning is shown. Copy text copies all of it.")
            }
        }
    }

    private func copyText() {
        guard let text = result.fullText else { return }
        Clipboard.copy(text)
        didCopyText = true
        VoiceOver.announce("Text copied")
    }

    private var detailSection: some View {
        Section("Transfer") {
            LabeledContent("Size", value: result.sizeText)
            LabeledContent("Type", value: result.mediaTypeText)
            LabeledContent("Time", value: result.durationText)
            if !result.speedText.isEmpty {
                LabeledContent("Speed", value: result.speedText)
            }
        }
    }
}
