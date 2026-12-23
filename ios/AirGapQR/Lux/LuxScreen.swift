import CoreTransferable
import PhotosUI
import SwiftUI

/// What the app opens with: the scanner for a Lux picture, and the file once it has arrived. The received files, the photo library and
/// the test pictures open as sheets on top.
@MainActor
struct LuxScreen: View {
    @ObservedObject var model: LuxModel
    let readMovingCode: () -> Void
    @Environment(\.scenePhase) private var scenePhase
    @State private var sheet: Sheet?
    @State private var choosesPhotos = false
    @State private var chosen: [PhotosPickerItem] = []

    private enum Sheet: Identifiable {
        case files, testPictures
        var id: Self { self }
    }

    /// More than this many photos at once are no help, and each takes a second or more.
    private static let mostPhotos = 10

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
            .sheet(item: $sheet, onDismiss: { model.setCovered(false) }) { sheet in
                switch sheet {
                case .files: ReceivedFilesScreen(library: model.library)
                case .testPictures: TestPicturesSheet(model: model)
                }
            }
            // The files as they are: a screenshot that has been converted or made smaller is lost.
            .photosPicker(
                isPresented: $choosesPhotos,
                selection: $chosen,
                maxSelectionCount: LuxScreen.mostPhotos,
                matching: .images,
                preferredItemEncoding: .current
            )
            .onChange(of: choosesPhotos) { _, isOpen in
                model.setCovered(isOpen)
            }
            .onChange(of: chosen) { _, items in
                guard !items.isEmpty else { return } // the change made below
                chosen = []
                model.read(items.map { item in
                    return { try? await item.loadTransferable(type: PhotoFile.self)?.data }
                })
            }
            .sensoryFeedback(.success, trigger: model.completedScans)
    }

    @ViewBuilder
    private var stageContent: some View {
        switch model.stage {
        case .preparing, .scanning, .stopped, .reading, .saving:
            LuxStage(
                model: model,
                openFiles: { open(.files) },
                choosePhotos: { choosesPhotos = true },
                openTestPictures: { open(.testPictures) },
                readMovingCode: readMovingCode
            )
        case .completed(let result):
            ResultScreen(
                result: result,
                symbol: "viewfinder",
                scanAnother: { model.scanAnother() },
                openFiles: { open(.files) }
            )
        case .cameraDenied:
            CameraAccessNotice(
                advice: model.notice ?? "In Settings, turn on Camera for Lux. Or make a screenshot or a photo of the picture and choose it here.",
                openFiles: { open(.files) },
                others: [photos]
            )
        case .cameraUnavailable(let reason):
            ScannerNotice(
                symbol: "video.slash",
                title: "The camera is not available",
                message: reason,
                advice: model.notice ?? "A screenshot or a photo of the picture works without it.",
                actionTitle: "Try again",
                action: { model.retryCamera() },
                openFiles: { open(.files) },
                others: [photos]
            )
        }
    }

    private var photos: ScannerNotice.Other {
        ScannerNotice.Other(title: "Choose a photo", action: { choosesPhotos = true })
    }

    private func open(_ next: Sheet) {
        // The camera pauses under the sheet; what has been read so far stays.
        model.setCovered(true)
        sheet = next
    }
}

/// The file of a photo from the library, byte for byte.
struct PhotoFile: Transferable {
    let data: Data

    static var transferRepresentation: some TransferRepresentation {
        DataRepresentation(importedContentType: .image) { data in
            PhotoFile(data: data)
        }
    }
}
