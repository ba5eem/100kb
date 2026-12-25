import Combine
import Foundation
import SwiftUI

/// The scanner for a Lux picture, which the app opens with, and the one for a moving code behind it. There is one camera, so only one of
/// them is in use; the other keeps what it has read so far.
@MainActor
final class AppModel: ObservableObject {
    @Published private(set) var readsMovingCode = false
    let pictures: LuxModel
    private(set) lazy var movingCode = ScannerModel(library: pictures.library)

    init() {
        let documents = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first
            ?? FileManager.default.temporaryDirectory
        pictures = LuxModel(library: ReceivedFilesModel(directory: documents.appendingPathComponent("Received", isDirectory: true)))
        #if targetEnvironment(simulator)
        readsMovingCode = FilmedCamera.shared?.showsMovingCode ?? false
        if ProcessInfo.processInfo.environment["AIRGAPQR_DETAILS"] != nil { pictures.toggleDetails() }
        #endif
    }

    func readMovingCode() {
        pictures.setCovered(true)
        movingCode.setScannerCovered(false)
        readsMovingCode = true
    }

    func readPictures() {
        movingCode.setScannerCovered(true)
        pictures.setCovered(false)
        readsMovingCode = false
    }
}

@MainActor
struct RootScreen: View {
    @ObservedObject var app: AppModel

    var body: some View {
        Group {
            if app.readsMovingCode {
                ScannerScreen(model: app.movingCode, goBack: { app.readPictures() })
            } else {
                LuxScreen(model: app.pictures, readMovingCode: { app.readMovingCode() })
            }
        }
        .animation(.easeInOut(duration: 0.25), value: app.readsMovingCode)
    }
}
