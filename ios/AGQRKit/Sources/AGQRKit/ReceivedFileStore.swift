import Foundation

/// Keeps received files in one directory the app owns.
///
/// A file is stored under the cleaned-up name from the transfer (`ReceivedFile.safeFileName`). Scanning
/// the same file twice does not make a second copy, only its date moves on; a different file with the same
/// name gets a number ("report 2.pdf").
public struct ReceivedFileStore: Sendable {
    /// Longest file name the file system accepts, in UTF-8 bytes (APFS, ext4 and most others).
    public static let maxNameBytes = 255

    public let directory: URL

    public init(directory: URL) {
        self.directory = directory
    }

    /// Writes the file and returns where it is.
    public func save(_ file: ReceivedFile) throws -> URL {
        let manager = FileManager.default
        try manager.createDirectory(at: directory, withIntermediateDirectories: true)
        let data = Data(file.content)
        let (stem, suffix) = ReceivedFileStore.split(file.safeFileName)
        for number in 1...999 {
            let name = ReceivedFileStore.fitted(stem: stem, counter: number == 1 ? "" : " \(number)", suffix: suffix)
            let url = directory.appendingPathComponent(name, isDirectory: false)
            guard manager.fileExists(atPath: url.path) else {
                try data.write(to: url, options: .atomic)
                return url
            }
            if let existing = try? Data(contentsOf: url), existing == data {
                // The same file was received before. Lists show the latest arrival first, so it counts as new.
                try? manager.setAttributes([.modificationDate: Date()], ofItemAtPath: url.path)
                return url
            }
        }
        let name = ReceivedFileStore.fitted(stem: stem, counter: " " + Array(file.sha256.prefix(8)).hexString, suffix: suffix)
        let url = directory.appendingPathComponent(name, isDirectory: false)
        try data.write(to: url, options: .atomic)
        return url
    }

    /// "archive.tar.gz" -> ("archive.tar", ".gz"); a name without an extension has an empty suffix.
    static func split(_ name: String) -> (stem: String, suffix: String) {
        guard let dot = name.lastIndex(of: "."), dot != name.startIndex else { return (name, "") }
        let suffix = String(name[dot...])
        guard suffix.unicodeScalars.count <= 17 else { return (name, "") }
        return (String(name[..<dot]), suffix)
    }

    /// Joins the parts, shortening the stem (never in the middle of a character) so that the name fits.
    static func fitted(stem: String, counter: String, suffix: String) -> String {
        var stem = stem
        while (stem + counter + suffix).utf8.count > maxNameBytes, !stem.isEmpty {
            stem.removeLast()
        }
        while stem.hasSuffix(" ") || stem.hasSuffix(".") {
            stem.removeLast()
        }
        let name = stem + counter + suffix
        return name.utf8.count <= maxNameBytes && !stem.isEmpty ? name : "file" + counter
    }
}
