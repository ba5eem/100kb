import SwiftUI

@main
@MainActor
struct AirGapQRApp: App {
    @StateObject private var model = AppModel()

    var body: some Scene {
        WindowGroup {
            RootScreen(app: model)
        }
    }
}
