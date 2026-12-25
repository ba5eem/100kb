/// A part of a photo, in pixels. All four numbers are even, because the colour planes of a camera frame have half its size.
public struct PhotoArea: Equatable, Sendable {
    public let x: Int
    public let y: Int
    public let width: Int
    public let height: Int

    /// Odd numbers are rounded down.
    public init(x: Int, y: Int, width: Int, height: Int) {
        self.x = x / 2 * 2
        self.y = y / 2 * 2
        self.width = width / 2 * 2
        self.height = height / 2 * 2
    }

    /// The largest square in the middle of a photo: what the finder shows.
    public static func middleSquare(width: Int, height: Int) -> PhotoArea {
        let side = min(width, height) / 2 * 2
        return PhotoArea(x: (width - side) / 2, y: (height - side) / 2, width: side, height: side)
    }

    /// The part around a picture that was found, with a tenth of its size on every side. nil when that is no part of the photo.
    public static func around(_ corners: [PhotoPoint], width: Int, height: Int) -> PhotoArea? {
        guard corners.count == 4, corners.allSatisfy({ abs($0.x) < 1e6 && abs($0.y) < 1e6 }) else { return nil }
        let xs = corners.map { $0.x }, ys = corners.map { $0.y }
        guard let left = xs.min(), let right = xs.max(), let top = ys.min(), let bottom = ys.max() else { return nil }
        let margin = 0.1 * max(right - left, bottom - top)
        let x = max(0, Int(left - margin) / 2 * 2), y = max(0, Int(top - margin) / 2 * 2)
        let area = PhotoArea(
            x: x, y: y,
            width: min(width, Int(right + margin)) - x, height: min(height, Int(bottom + margin)) - y
        )
        return area.width > 0 && area.height > 0 ? area : nil
    }

    func fits(width: Int, height: Int) -> Bool {
        x >= 0 && y >= 0 && self.width > 0 && self.height > 0 && x + self.width <= width && y + self.height <= height
    }

    /// Where to look for the picture in a photo of which nothing is known, in this order.
    ///
    /// First in all of it at once, or in parts if it is too long for the core. The core searches a large photo in a reduced view, and is sure
    /// to find a picture whose modules take 1.2 pixels there. Smaller ones may have been missed, so parts follow that are reduced less: by 2
    /// at most in any photo, and not at all in one that may be a screenshot. Only there is a picture of use with less than 2.4 pixels per module.
    public static func searches(width: Int, height: Int) -> [PhotoArea] {
        let short = min(width, height) / 2 * 2, long = max(width, height) / 2 * 2
        guard short >= smallestSide else { return [PhotoArea(x: 0, y: 0, width: width, height: height)] }
        var length = long
        while length > short, !isSearchable(width: length, height: short) { length -= 2 }
        // No picture is larger than the short side, so with this overlap each of them lies whole in one of the parts.
        var areas = starts(of: length, in: long, overlap: short).map { start in
            width >= height
                ? PhotoArea(x: start, y: 0, width: length, height: short)
                : PhotoArea(x: 0, y: start, width: short, height: length)
        }
        // The parts overlap by as much as the largest picture takes that may have been missed. A photo may show it turned by 45 degrees.
        let sure = 1.2, side = 380.0, anyAngle = 1.45, upright = 1.1, largestScreenshot = 24_000_000
        if let reduction = reduction(width: length, height: short), reduction > 2 {
            areas += parts(of: 4096, overlap: Int(anyAngle * side * sure * Double(reduction)), width: width, height: height)
        }
        if width * height > 2048 * 2048, width * height <= largestScreenshot {
            areas += parts(of: 2048, overlap: Int(upright * side * sure * 2), width: width, height: height)
        }
        return areas
    }

    private static func parts(of side: Int, overlap: Int, width: Int, height: Int) -> [PhotoArea] {
        starts(of: side, in: height, overlap: overlap).flatMap { y in
            starts(of: side, in: width, overlap: overlap).map { x in
                PhotoArea(x: x, y: y, width: min(side, width - x / 2 * 2), height: min(side, height - y / 2 * 2))
            }
        }
    }

    private static func starts(of part: Int, in length: Int, overlap: Int) -> [Int] {
        guard length > part else { return [0] }
        return Array(stride(from: 0, to: length - part, by: max(2, part - overlap))) + [length - part]
    }

    private static let smallestSide = 40

    /// By how much the core reduces a photo of this size to look for the corner marks. It begins with the shorter side divided by 1400, and
    /// leaves out views that do not fit into its tables (`find` and `shrink` in core/read.h). nil when the first two do not fit: it would go on
    /// with a coarser one, but parts of the photo show more.
    static func reduction(width: Int, height: Int) -> Int? {
        let short = min(width, height), long = max(width, height)
        let first = max(1, short / 1400)
        return [first, first + 1].first {
            short / $0 >= smallestSide && long / $0 <= 8400 && (long / $0) * (short / $0) <= 2100 * 2100
        }
    }

    /// Whether one of the core's first two views fits a photo of this size.
    static func isSearchable(width: Int, height: Int) -> Bool {
        reduction(width: width, height: height) != nil
    }
}

/// Decides which part of the next camera frame to read: the middle square, which is what the finder shows, and once the picture has been
/// found only the part around it. That is quicker, and nothing beside the picture can be mistaken for its corners.
public struct FrameTracker: Sendable {
    /// Frames in a row without the picture before the whole square is searched again.
    static let patience = 2

    private var found: PhotoArea?
    private var misses = 0

    public init() {}

    public func area(width: Int, height: Int) -> PhotoArea {
        if let found, found.fits(width: width, height: height) { return found }
        return .middleSquare(width: width, height: height)
    }

    /// `corners`: where the picture was in the last frame; empty when it was not there.
    public mutating func note(corners: [PhotoPoint], width: Int, height: Int) {
        if let area = PhotoArea.around(corners, width: width, height: height) {
            found = area
            misses = 0
            return
        }
        misses += 1
        if misses >= FrameTracker.patience { found = nil }
    }
}

/// Where a picture that was found lies in the finder.
public enum Finder {
    /// The four corners of the picture as fractions of the finder's width and height, from its upper left.
    ///
    /// A camera frame arrives as the sensor sees it, on its side; a phone held upright shows it turned clockwise by 90 degrees. The finder
    /// shows the middle square of that. The corner marks' middles lie 9 modules inside the picture, so the outline is drawn a little larger.
    public static func outline(corners: [PhotoPoint], width: Int, height: Int) -> [PhotoPoint] {
        let side = Double(min(width, height))
        guard corners.count == 4, side > 0 else { return [] }
        let upright = corners.map {
            PhotoPoint(x: 0.5 - ($0.y - Double(height) / 2) / side, y: 0.5 + ($0.x - Double(width) / 2) / side)
        }
        let middle = PhotoPoint(x: upright.reduce(0) { $0 + $1.x } / 4, y: upright.reduce(0) { $0 + $1.y } / 4)
        let grown = 380.0 / 362
        return upright.map {
            PhotoPoint(x: middle.x + ($0.x - middle.x) * grown, y: middle.y + ($0.y - middle.y) * grown)
        }
    }
}
