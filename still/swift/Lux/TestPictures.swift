import AGQRKit
import Foundation

/// The last photos as the camera delivered them, for whoever improves the reader. Only the part around the picture is kept.
///
/// `archive` packs them the way sim/shoot.py writes its simulated ones, so sim/read-shots.mjs reads a real scan as well.
public struct TestPictures: Sendable {
    /// What a camera was set to when it took a photo, such as "iso": 64. The names are up to the camera.
    public typealias Settings = [String: Double]

    struct Shot: Sendable {
        let frame: StoredFrame
        let info: LuxInfo
        let area: PhotoArea
        let look: PictureLook?
        let settings: Settings
        let time: Double
    }

    /// Photos that were added, and photos that were not: when nothing at all can be read, those are what matters.
    static let mostAdded = 4
    static let mostOthers = 2
    /// Photos that were not added are only kept this many seconds apart. Otherwise they would show the last instant twice.
    static let othersApart = 1.0
    /// So many bytes of photos are packed at most. The file has to get from the phone to whoever improves the reader, and GitHub takes no more
    /// than 25 MB.
    var largest = 24_000_000

    private(set) var added: [Shot] = []
    private(set) var others: [Shot] = []

    public init() {}

    public var isEmpty: Bool { added.isEmpty && others.isEmpty }

    func wants(_ outcome: PhotoOutcome, at now: Double) -> Bool {
        outcome == .added || others.last.map { now - $0.time >= TestPictures.othersApart } ?? true
    }

    mutating func keep(_ shot: Shot) {
        if shot.info.outcome == .added {
            added.append(shot)
            if added.count > TestPictures.mostAdded { added.removeFirst() }
        } else {
            others.append(shot)
            if others.count > TestPictures.mostOthers { others.removeFirst() }
        }
    }

    /// The reader has started over, so the photos that it had added may show another picture.
    mutating func forgetAdded() {
        added = []
    }

    /// Up to four photos, the added ones first, in the order they were taken: the newest that fit, and at least one.
    private var chosen: [Shot] {
        let rest = max(0, TestPictures.mostAdded - added.count)
        let shots = (added + others.suffix(rest)).sorted { $0.time < $1.time }
        // One line in shots.json says for all of them how the colours are coded.
        let alike = shots.filter { $0.frame.coding == shots.last?.frame.coding }
        var size = 0
        let fitting = alike.reversed().prefix { shot in
            let isFirst = size == 0
            size += shot.frame.bytes.count
            return isFirst || size <= largest
        }
        return fitting.reversed()
    }

    private struct List: Encodable {
        struct Entry: Encodable {
            var file: String
            var width: Int
            var height: Int
            // What follows is more than read-shots.mjs looks at.
            var outcome: String
            var time: Double
            var left: Int
            var top: Int
            var scale: Double
            var match: Double
            var corners: [[Double]]
            var sharpness: [Double]?
            var look: PictureLook?
            var camera: Settings
        }

        var format = "NV12"
        var bt601: Bool
        var limited: Bool
        var preset = "iphone"
        var scale: Double
        var shots: [Entry]
    }

    /// A ZIP file with shots.json, the photos and report.json. nil when there are no photos.
    /// - Parameter report: what else is known, as JSON.
    public func archive(report: Data) throws -> Data? {
        let shots = chosen
        guard let last = shots.last else { return nil }
        var list = List(bt601: last.frame.coding.bt601, limited: last.frame.coding.limited, scale: last.info.scale, shots: [])
        for (index, shot) in shots.enumerated() {
            let info = shot.info
            list.shots.append(List.Entry(
                file: "shot-\(index + 1).nv12", width: shot.frame.width, height: shot.frame.height,
                outcome: "\(info.outcome)", time: shot.time, left: shot.area.x, top: shot.area.y, scale: info.scale, match: info.match,
                corners: info.corners.map { [$0.x - Double(shot.area.x), $0.y - Double(shot.area.y)] },
                sharpness: info.sharpness.map { [$0.red, $0.green, $0.blue] }, look: shot.look, camera: shot.settings.filter(\.value.isFinite)
            ))
        }
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        var archive = ZipArchive()
        archive.add([UInt8](try encoder.encode(list)), as: "shots.json")
        for (shot, entry) in zip(shots, list.shots) { archive.add(shot.frame.bytes, as: entry.file) }
        archive.add([UInt8](report), as: "report.json")
        return archive.finished()
    }
}

/// How bright and how coloured the picture has arrived: numbers from 0 to 255, over the picture and nothing around it.
public struct PictureLook: Equatable, Sendable, Encodable {
    public var brightness = 0.0
    /// How blue and how red. 128 is grey, and the picture is grey on average.
    public var cb = 0.0
    public var cr = 0.0
    /// The share of pixels at the very top of the scale: there the levels run into each other.
    public var burnt = 0.0

    /// Looks at one pixel in about a hundred. nil when the corners are not inside the photo.
    init?(_ planes: FramePlanes, corners: [PhotoPoint]) {
        guard planes.isSound, corners.count == 4 else { return nil }
        // Well inside the picture, whichever way it is turned.
        let middle = PhotoPoint(x: corners.reduce(0) { $0 + $1.x } / 4, y: corners.reduce(0) { $0 + $1.y } / 4)
        let reach = corners.map { min(abs($0.x - middle.x) + abs($0.y - middle.y), 1e5) }.min() ?? 0
        let half = Int(reach * 0.4)
        guard half >= 20, middle.x.isFinite, middle.y.isFinite, abs(middle.x) < 1e5, abs(middle.y) < 1e5 else { return nil }
        let x0 = Int(middle.x) - half, x1 = Int(middle.x) + half, y0 = Int(middle.y) - half, y1 = Int(middle.y) + half
        guard x0 >= 0, y0 >= 0, x1 < planes.width / 2 * 2, y1 < planes.height / 2 * 2 else { return nil }
        let top = planes.coding.limited ? 234 : 254
        var count = 0.0, light = 0, blue = 0, red = 0, burnt = 0
        // Steps that have nothing in common with the modules or with the sensor's mosaic.
        for y in stride(from: y0, to: y1, by: 11) {
            for x in stride(from: x0, to: x1, by: 13) {
                let value = Int(planes.y[y * planes.stride + x])
                let at = y / 2 * planes.chromaStride + x / 2 * planes.chromaStep
                light += value
                blue += Int(planes.cb[at])
                red += Int(planes.cr[at])
                if value >= top { burnt += 1 }
                count += 1
            }
        }
        guard count > 0 else { return nil }
        brightness = Double(light) / count
        cb = Double(blue) / count
        cr = Double(red) / count
        self.burnt = Double(burnt) / count
    }
}

/// A ZIP file whose entries are not compressed: camera frames would not get much smaller.
struct ZipArchive {
    private struct Entry {
        let name: [UInt8]
        let size: UInt32
        let checksum: UInt32
        let offset: UInt32
    }

    private var bytes = Data()
    private var entries: [Entry] = []

    /// `name`: letters, digits, "-" and "." only.
    mutating func add(_ content: [UInt8], as name: String) {
        let entry = Entry(name: Array(name.utf8), size: UInt32(content.count), checksum: CRC32.checksum(content), offset: UInt32(bytes.count))
        entries.append(entry)
        bytes.append(contentsOf: [0x50, 0x4B, 3, 4])
        appendShared(entry)
        bytes.append(contentsOf: entry.name)
        bytes.append(contentsOf: content)
    }

    func finished() -> Data {
        var archive = self
        let start = UInt32(bytes.count)
        for entry in entries {
            archive.bytes.append(contentsOf: [0x50, 0x4B, 1, 2])
            archive.append(UInt16(20))
            archive.appendShared(entry)
            archive.append(UInt16(0)) // comment
            archive.append(UInt16(0)) // disk
            archive.append(UInt16(0)) // inner attributes
            archive.append(UInt32(0)) // outer attributes
            archive.append(entry.offset)
            archive.bytes.append(contentsOf: entry.name)
        }
        let length = UInt32(archive.bytes.count) - start
        archive.bytes.append(contentsOf: [0x50, 0x4B, 5, 6])
        archive.append(UInt16(0))
        archive.append(UInt16(0))
        archive.append(UInt16(entries.count))
        archive.append(UInt16(entries.count))
        archive.append(length)
        archive.append(start)
        archive.append(UInt16(0)) // comment
        return archive.bytes
    }

    /// The fields that an entry's own header and its line in the directory have in common.
    private mutating func appendShared(_ entry: Entry) {
        append(UInt16(20)) // version 2.0
        append(UInt16(0))
        append(UInt16(0)) // not compressed
        append(UInt16(0))
        append(UInt16(0x5C21)) // always 1 January 2026, midnight: the file does not say when the photos were taken
        append(entry.checksum)
        append(entry.size)
        append(entry.size)
        append(UInt16(entry.name.count))
        append(UInt16(0))
    }

    private mutating func append<Number: FixedWidthInteger>(_ number: Number) {
        withUnsafeBytes(of: number.littleEndian) { bytes.append(contentsOf: $0) }
    }
}
