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

/// The screen lock belongs to the whole app, and there are two scanners: the screen stays awake while either of them wants that.
@MainActor
enum ScreenLock {
    /// A wish is kept under the name of its scanner, not for the model that made it: the next model of that scanner replaces it.
    enum Scanner: Hashable {
        case pictures, movingCode
    }

    private static var wanting: Set<Scanner> = []

    /// What this scanner wants from now on. What the other one said last still counts.
    static func keepAwake(_ wanted: Bool, for scanner: Scanner) {
        if wanted {
            wanting.insert(scanner)
        } else {
            wanting.remove(scanner)
        }
        let staysAwake = !wanting.isEmpty
        if UIApplication.shared.isIdleTimerDisabled != staysAwake {
            UIApplication.shared.isIdleTimerDisabled = staysAwake
        }
    }
}
