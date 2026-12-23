import QuickLook
import SwiftUI

/// A finished transfer: the file, the hash to compare with the sender's screen, and what to do next.
@MainActor
struct ResultScreen: View {
    @ObservedObject var model: ScannerModel
    let result: TransferResult
    let openFiles: () -> Void
    @State private var previewURL: URL?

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
            .navigationTitle(result.isStored ? "File received" : "File not saved")
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button(action: openFiles) {
                        Label("Received files", systemImage: "folder")
                    }
                }
            }
            .safeAreaInset(edge: .bottom) {
                Button {
                    model.scanAnother()
                } label: {
                    Label("Scan another file", systemImage: "qrcode.viewfinder")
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
                model.copyHash()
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
                model.copyReceivedText()
            } label: {
                Label(model.didCopyText ? "Copied" : "Copy text", systemImage: model.didCopyText ? "checkmark" : "doc.on.doc")
            }
        } header: {
            Text("Text")
        } footer: {
            if result.previewIsPartial {
                Text("Only the beginning is shown. Copy text copies all of it.")
            }
        }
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
