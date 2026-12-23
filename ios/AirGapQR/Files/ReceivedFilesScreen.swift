import QuickLook
import SwiftUI

/// Everything in the Received folder, newest first. The same folder shows up in the Files app.
@MainActor
struct ReceivedFilesScreen: View {
    @ObservedObject var library: ReceivedFilesModel
    @Environment(\.dismiss) private var dismiss
    @State private var previewURL: URL?

    var body: some View {
        NavigationStack {
            Group {
                if library.files.isEmpty {
                    ContentUnavailableView(
                        "No files yet",
                        systemImage: "tray",
                        description: Text("Files you scan are kept here. The Files app shows them too, in On My iPhone, AirGap QR.")
                    )
                } else {
                    fileList
                }
            }
            .navigationTitle("Received files")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") {
                        dismiss()
                    }
                }
            }
            .quickLookPreview($previewURL)
            .alert("The file could not be deleted", isPresented: $library.showsDeleteError) {
                Button("OK", role: .cancel) {}
            } message: {
                Text(library.deleteErrorText)
            }
        }
        .onAppear {
            library.reload()
        }
    }

    private var fileList: some View {
        List {
            ForEach(library.files) { file in
                HStack(spacing: 12) {
                    Button {
                        previewURL = file.url
                    } label: {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(file.name)
                                .foregroundStyle(.primary)
                            Text(file.detail)
                                .font(.footnote)
                                .foregroundStyle(.secondary)
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityHint("Opens a preview")
                    ShareLink(item: file.url) {
                        Label("Share \(file.name)", systemImage: "square.and.arrow.up")
                            .labelStyle(.iconOnly)
                            .frame(minWidth: 44, minHeight: 44)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.borderless)
                }
                // Two steps, not one long swipe: this may be the only copy on this side of the air gap.
                .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                    Button("Delete", role: .destructive) {
                        library.delete(file)
                    }
                }
            }
        }
    }
}
