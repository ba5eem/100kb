import Combine
import Foundation

/// One file in the Received folder, ready to show in a list or to preview.
struct StoredFile: Identifiable, Equatable {
    let url: URL
    let name: String
    /// "97.66 KiB, Today at 14:02"; empty when not known.
    let detail: String

    var id: URL { url }
}

/// The contents of Documents/Received.
@MainActor
final class ReceivedFilesModel: ObservableObject {
    /// Newest first.
    @Published private(set) var files: [StoredFile] = []
    @Published var showsDeleteError = false
    @Published private(set) var deleteErrorText = ""

    let directory: URL
    private let dateFormatter: DateFormatter

    init(directory: URL) {
        self.directory = directory
        let formatter = DateFormatter()
        formatter.dateStyle = .medium
        formatter.timeStyle = .short
        formatter.doesRelativeDateFormatting = true
        dateFormatter = formatter
    }

    /// Reads the folder again. A folder that does not exist yet is an empty list, not an error.
    func reload() {
        let keys: [URLResourceKey] = [.isRegularFileKey, .fileSizeKey, .contentModificationDateKey]
        let found: [URL]
        do {
            found = try FileManager.default.contentsOfDirectory(
                at: directory,
                includingPropertiesForKeys: keys,
                options: [.skipsHiddenFiles]
            )
        } catch {
            found = []
        }

        var dated: [(file: StoredFile, date: Date)] = []
        for url in found {
            guard let values = try? url.resourceValues(forKeys: Set(keys)), values.isRegularFile == true else {
                continue
            }
            let size = DisplayFormat.bytes(values.fileSize ?? 0)
            let detail: String
            if let modified = values.contentModificationDate {
                detail = "\(size), \(dateFormatter.string(from: modified))"
            } else {
                detail = size
            }
            let file = StoredFile(url: url, name: url.lastPathComponent, detail: detail)
            dated.append((file: file, date: values.contentModificationDate ?? Date.distantPast))
        }
        dated.sort { left, right in
            if left.date != right.date {
                return left.date > right.date
            }
            return left.file.name < right.file.name
        }

        let sorted = dated.map { $0.file }
        if sorted != files {
            files = sorted
        }
    }

    func delete(_ file: StoredFile) {
        do {
            try FileManager.default.removeItem(at: file.url)
        } catch {
            deleteErrorText = error.localizedDescription
            showsDeleteError = true
        }
        reload()
    }
}
