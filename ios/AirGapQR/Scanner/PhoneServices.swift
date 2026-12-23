import Dispatch
import Foundation
import UIKit
import UniformTypeIdentifiers

/// The one monotonic clock behind every `at:` argument of the two scanners.
enum ScanClock {
    /// Seconds since boot, not counting sleep.
    static func now() -> TimeInterval {
        TimeInterval(DispatchTime.now().uptimeNanoseconds) / 1_000_000_000
    }
}

@MainActor
enum VoiceOver {
    /// Says something that is not a reaction to a touch. Silent when VoiceOver is off.
    static func announce(_ text: String) {
        guard UIAccessibility.isVoiceOverRunning else { return }
        UIAccessibility.post(notification: .announcement, argument: text)
    }
}

@MainActor
enum Clipboard {
    /// The text stays on this iPhone: the pasteboard is told not to hand it to the owner's other devices.
    static func copy(_ text: String) {
        UIPasteboard.general.setItems(
            [[UTType.utf8PlainText.identifier: text]],
            options: [.localOnly: true]
        )
    }
}
