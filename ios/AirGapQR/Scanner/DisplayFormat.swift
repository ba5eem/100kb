import Foundation

/// Numbers as text. Sizes, speeds and durations are written the way the sender page writes them, so
/// that the figures on the two screens can be compared one to one.
enum DisplayFormat {
    /// "512 B", "97.66 KiB", "1.5 MiB".
    static func bytes(_ count: Int) -> String {
        let value = max(0, count)
        if value < 1024 {
            return "\(value) B"
        }
        if value < 1024 * 1024 {
            return "\(decimal(Double(value) / 1024)) KiB"
        }
        return "\(decimal(Double(value) / (1024 * 1024))) MiB"
    }

    /// "102,400 bytes".
    static func exactBytes(_ count: Int) -> String {
        count == 1 ? "1 byte" : "\(grouped(count)) bytes"
    }

    /// "7.21 kB/s"; empty when the time is unknown.
    static func speed(bytes: Int, seconds: TimeInterval) -> String {
        guard seconds.isFinite, seconds > 0 else { return "" }
        return "\(decimal(Double(max(0, bytes)) / seconds / 1000)) kB/s"
    }

    /// "8.4 s", "42 s", "2 min 5 s".
    static func duration(_ seconds: TimeInterval) -> String {
        guard seconds.isFinite, seconds > 0 else { return "0 s" }
        if seconds < 9.95 {
            return "\(decimal(seconds, places: 1)) s"
        }
        let whole = wholeSeconds(seconds)
        if whole < 60 {
            return "\(whole) s"
        }
        return "\(whole / 60) min \(whole % 60) s"
    }

    /// "Almost done", "About 12 seconds left", "About 3 minutes left". Coarse on purpose: the estimate
    /// moves with every piece, and a figure that changes ten times a second cannot be read.
    static func timeLeft(_ seconds: TimeInterval) -> String {
        guard seconds.isFinite, seconds >= 1.5 else { return "Almost done" }
        if seconds < 20 {
            return "About \(wholeSeconds(seconds)) seconds left"
        }
        if seconds < 90 {
            return "About \(wholeSeconds(seconds / 5) * 5) seconds left"
        }
        return "About \(wholeSeconds(seconds / 60)) minutes left"
    }

    /// "1.6x".
    static func zoom(_ factor: Double) -> String {
        "\(decimal(factor, places: 1, trimmed: false))x"
    }

    /// 1234567 -> "1,234,567".
    static func grouped(_ value: Int) -> String {
        let digits = String(value.magnitude)
        var text = ""
        for (offset, digit) in digits.enumerated() {
            if offset > 0, (digits.count - offset) % 3 == 0 {
                text.append(",")
            }
            text.append(digit)
        }
        return value < 0 ? "-" + text : text
    }

    /// A number with at most `places` decimals; trailing zeros are dropped unless `trimmed` is false.
    static func decimal(_ value: Double, places: Int = 2, trimmed: Bool = true) -> String {
        guard value.isFinite else { return "0" }
        var text = String(format: "%.\(max(0, places))f", value)
        if trimmed, text.contains(".") {
            while text.hasSuffix("0") {
                text.removeLast()
            }
            if text.hasSuffix(".") {
                text.removeLast()
            }
        }
        return text == "-0" ? "0" : text
    }

    /// Rounds to whole seconds without trapping on values no transfer can produce.
    private static func wholeSeconds(_ seconds: TimeInterval) -> Int {
        Int(min(max(seconds, 0), 8_640_000).rounded())
    }
}
