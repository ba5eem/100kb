import AGQRKit
import Foundation

/// A finished transfer as plain values for the result screen.
struct TransferResult: Equatable, Sendable {
    /// Characters of a text file shown on the result screen.
    static let previewCharacters = 600
    /// One character can consist of any number of code points, so those are limited too: a text of one letter
    /// and a million accents must not reach the screen.
    static let previewScalars = 2400

    /// The cleaned-up name from the transfer.
    var fileName: String
    /// "102,400 bytes", the figure the sender page shows as Size.
    var sizeText: String
    var mediaTypeText: String
    /// "14.2 s".
    var durationText: String
    /// "7.21 kB/s"; empty when the duration is unknown.
    var speedText: String
    /// The SHA-256 as 64 lower-case hex digits.
    var hashHex: String
    /// The same digits in eight groups of eight.
    var hashGroups: [String]
    /// The digits one by one, for VoiceOver.
    var hashSpoken: String
    /// The beginning of the content when it is text, otherwise empty.
    var textPreview: String
    var previewIsPartial: Bool
    /// The whole content when it is text.
    var fullText: String?
    /// Where the file was saved; nil when saving failed or the file has since been deleted.
    var fileURL: URL?
    /// Stays true when the file is deleted later.
    var wasSaved: Bool
    /// One sentence on where the file is, or why it is not there.
    var storageNote: String

    var isStored: Bool { fileURL != nil }

    /// What VoiceOver says when the result appears.
    var announcement: String {
        "File received. \(fileName), \(sizeText). \(storageNote)"
    }
}

extension TransferResult {
    /// Saves the file and describes the outcome. Writes to disk and walks the whole content: call it
    /// off the main thread.
    init(file: ReceivedFile, elapsed: TimeInterval, store: ReceivedFileStore) {
        fileName = file.safeFileName
        sizeText = DisplayFormat.exactBytes(file.content.count)
        mediaTypeText = file.mediaType.isEmpty ? "Not stated" : file.mediaType
        durationText = DisplayFormat.duration(elapsed)
        speedText = DisplayFormat.speed(bytes: file.content.count, seconds: elapsed)

        let hex = file.sha256.hexString
        let groups = TransferResult.groups(of: hex, size: 8)
        hashHex = hex
        hashGroups = groups
        hashSpoken = groups
            .map { group in group.map { String($0) }.joined(separator: " ") }
            .joined(separator: ", ")

        if let text = file.text, !text.isEmpty {
            var scalars = String.UnicodeScalarView()
            scalars.append(contentsOf: text.unicodeScalars.prefix(TransferResult.previewScalars))
            let beginning = String(String(scalars).prefix(TransferResult.previewCharacters))
            textPreview = beginning
            previewIsPartial = beginning.utf8.count < text.utf8.count
            fullText = text
        } else {
            textPreview = ""
            previewIsPartial = false
            fullText = nil
        }

        do {
            let url = try store.save(file)
            fileURL = url
            wasSaved = true
            let storedName = url.lastPathComponent
            if storedName == file.safeFileName {
                storageNote = "Saved in Received files."
            } else {
                // Another file already had this name, or the iPhone does not accept it as a file name.
                storageNote = "Saved in Received files as \(storedName)."
            }
        } catch {
            fileURL = nil
            wasSaved = false
            storageNote = "The file could not be saved. \(error.localizedDescription)"
        }
    }

    /// Call when the saved file is no longer on disk, so the screen stops offering it.
    mutating func markDeleted() {
        fileURL = nil
        storageNote = "This file was deleted from Received files."
    }

    /// "abcdefgh12345678" in groups of 8 -> ["abcdefgh", "12345678"].
    static func groups(of text: String, size: Int) -> [String] {
        var result: [String] = []
        var current = ""
        for character in text {
            current.append(character)
            if current.count >= max(1, size) {
                result.append(current)
                current = ""
            }
        }
        if !current.isEmpty {
            result.append(current)
        }
        return result
    }
}
