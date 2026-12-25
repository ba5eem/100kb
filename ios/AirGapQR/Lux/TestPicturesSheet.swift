import SwiftUI

/// Hands the last photos to whoever improves the scanner, with a word on what is in them.
@MainActor
struct TestPicturesSheet: View {
    @ObservedObject var model: LuxModel
    @Environment(\.dismiss) private var dismiss
    @State private var stage = Stage.preparing

    private enum Stage {
        case preparing
        case ready(URL)
        case failed(String)
    }

    var body: some View {
        NavigationStack {
            List {
                Section {
                    switch stage {
                    case .preparing:
                        HStack(spacing: 12) {
                            ProgressView()
                            Text("Putting the file together")
                        }
                    case .ready(let url):
                        ShareLink(item: url) {
                            Label("Share test pictures", systemImage: "square.and.arrow.up")
                        }
                    case .failed(let reason):
                        Text(reason)
                    }
                } footer: {
                    Text("The file holds up to four photos, as the camera took them, the details of this scan, and the model and iOS version of this iPhone. Nothing else. It helps to improve this scanner. What the picture contains can be read from it, so do not use a secret file for a test.")
                }
            }
            .navigationTitle("Test pictures")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") {
                        dismiss()
                    }
                }
            }
        }
        .task {
            await prepare()
        }
    }

    private func prepare() async {
        do {
            if let url = try await model.writeTestPictures() {
                stage = .ready(url)
            } else {
                stage = .failed("There are no photos yet. Point the camera at a picture first.")
            }
        } catch {
            stage = .failed("The file could not be written. \(error.localizedDescription)")
        }
    }
}
