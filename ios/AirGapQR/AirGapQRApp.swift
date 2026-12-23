import SwiftUI

@main
@MainActor
struct AirGapQRApp: App {
    @StateObject private var model = ScannerModel()

    var body: some Scene {
        WindowGroup {
            ScannerScreen(model: model)
        }
    }
}
