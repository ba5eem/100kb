import CLux
import Dispatch
import Foundation

/// Reads one still picture at a time: photos of it are added up until its content comes out.
///
/// The core in C has one state for the whole process, about 170 MB. So there is one reader, `shared`, and whatever touches the core runs on
/// one serial queue. The methods may be called from any thread. They wait for their turn and then for the work, which takes from a tenth of
/// a second to some seconds: never call them on the main thread.
public final class LuxReader: @unchecked Sendable {
    public static let shared = LuxReader()

    /// Width and height of a picture, in modules.
    public static let side = Int(LUX_SIDE)

    /// Where the core is called. Work that takes several calls belongs here in one piece, so that nobody else's call comes in between;
    /// the methods notice that they are on this queue already.
    public let queue = DispatchQueue(label: "lux.reader", qos: .userInitiated)
    private let marker = DispatchSpecificKey<Bool>()

    // Only touched on `queue`.
    private var origin = PhotoPoint(x: 0, y: 0)
    private var plan = SolvePlan()
    private var isSolved = false
    /// The last photo has not been given to the core, so what that says about the last photo is about one before it.
    private var isRefused = false
    /// The effort of the last try, 0 before the first one.
    private var triedWith = 0

    private init() {
        queue.setSpecific(key: marker, value: true)
        queue.sync { lux_reset() }
    }

    private func inTurn<Result>(_ work: () -> Result) -> Result {
        DispatchQueue.getSpecific(key: marker) == nil ? queue.sync(execute: work) : work()
    }

    /// Forgets everything that has been added.
    public func reset() {
        inTurn {
            lux_reset()
            origin = PhotoPoint(x: 0, y: 0)
            plan = SolvePlan()
            isSolved = false
            isRefused = false
        }
    }

    // MARK: Adding

    /// Adds a camera frame as the camera delivers it, or one part of it. That reads better than the same frame converted to RGB.
    @discardableResult
    public func add(_ planes: FramePlanes, area: PhotoArea? = nil) -> PhotoOutcome {
        inTurn {
            let area = area ?? PhotoArea(x: 0, y: 0, width: planes.width, height: planes.height)
            guard let part = planes.limited(to: area), LuxReader.takes(part.width, part.height, stride: part.stride) else { return refused() }
            let flags = (part.coding.bt601 ? LUX_BT601 : 0) | (part.coding.limited ? LUX_LIMITED : 0)
            return noted(area) {
                lux_add_planes(part.y, Int32(part.width), Int32(part.height), Int32(part.stride), part.cb, part.cr,
                               Int32(part.chromaStride), Int32(part.chromaStep), Int32(flags))
            }
        }
    }

    @discardableResult
    public func add(_ frame: StoredFrame, area: PhotoArea? = nil) -> PhotoOutcome {
        frame.withPlanes { add($0, area: area) } ?? .nothing
    }

    /// Adds a photo or a screenshot, 8 bits each of red, green, blue and one more byte that is not looked at.
    /// - Parameter stride: bytes from one row to the next.
    @discardableResult
    public func add(rgba bytes: UnsafeRawBufferPointer, width: Int, height: Int, stride: Int, area: PhotoArea? = nil) -> PhotoOutcome {
        inTurn {
            let area = area ?? PhotoArea(x: 0, y: 0, width: width, height: height)
            guard area.fits(width: width, height: height), stride >= 4 * width, bytes.count >= stride * (height - 1) + 4 * width,
                  LuxReader.takes(area.width, area.height, stride: stride),
                  let start = bytes.baseAddress?.assumingMemoryBound(to: UInt8.self) else { return refused() }
            return noted(area) {
                lux_add(start + area.y * stride + 4 * area.x, Int32(area.width), Int32(area.height), Int32(stride))
            }
        }
    }

    @discardableResult
    public func add(rgba bytes: [UInt8], width: Int, height: Int, area: PhotoArea? = nil) -> PhotoOutcome {
        bytes.withUnsafeBytes { add(rgba: $0, width: width, height: height, stride: 4 * width, area: area) }
    }

    /// The core reckons with 32-bit numbers, and its tables have a fixed size.
    private static func takes(_ width: Int, _ height: Int, stride: Int) -> Bool {
        PhotoArea.isSearchable(width: width, height: height) && max(width, height) <= 16_000 && stride <= Int(Int32.max) / height
    }

    private func refused() -> PhotoOutcome {
        isRefused = true
        return .nothing
    }

    private func noted(_ area: PhotoArea, _ add: () -> Int32) -> PhotoOutcome {
        isRefused = false
        origin = PhotoPoint(x: Double(area.x), y: Double(area.y))
        let outcome = PhotoOutcome(rawValue: Int(add())) ?? .nothing
        if outcome == .added {
            plan.added(count: info.count)
            isSolved = false
        }
        return outcome
    }

    // MARK: Solving

    /// Whether `solve` has a chance now. See `SolvePlan`.
    public var isTimeToSolve: Bool {
        inTurn {
            let info = self.info
            return plan.isTime(count: info.count, bits: info.bits, need: info.need)
        }
    }

    /// Whether a thorough try has yet to be made with the photos there are. It pays once no more will follow.
    public var hasUntriedPhotos: Bool {
        inTurn { plan.hasUntriedPhotos(count: info.count) }
    }

    /// Tries to get the content out of what has been added. Returns false soon when that is hopeless. A sharp photo takes a few seconds,
    /// a blurred one that can just be read several times as long.
    /// - Parameter effort: 3: more photos will follow, so a try that is not getting there fast is given up. 4: nothing else will come, so
    ///   it goes on for as long as it gets anywhere at all. 1 and 2 are 3 with at most 3 and 7 turns.
    public func solve(effort: Int = 3) -> Bool {
        inTurn {
            plan.tried(count: info.count, thoroughly: effort >= 4)
            triedWith = min(max(effort, 1), 4)
            isSolved = lux_solve(Int32(triedWith)) == 1
            return isSolved
        }
    }

    /// Nothing else tells a test which kind of try was made.
    var lastEffort: Int {
        inTurn { triedWith }
    }

    /// What a picture of this class holds, as a share of what the fullest one holds: 1 for class 0, a sixth for class 5. Also 1 for a class
    /// that there is not.
    func fullness(ofClass index: Int) -> Double {
        inTurn {
            guard index >= 0, index < Int(lux_class_count()) else { return 1 }
            return Double(lux_class_bytes(Int32(index))) / Double(lux_class_bytes(0))
        }
    }

    public var info: LuxInfo {
        inTurn {
            guard let numbers = lux_info() else { return LuxInfo() }
            var info = LuxInfo(core: numbers, origin: origin)
            if isRefused {
                info.outcome = .nothing
                info.corners = []
            }
            return info
        }
    }

    /// The content of the picture. nil until `solve` has returned true.
    public var payload: [UInt8]? {
        inTurn {
            let classIndex = info.classIndex
            guard isSolved, classIndex >= 0, classIndex < Int(lux_class_count()), let bytes = lux_payload() else { return nil }
            return Array(UnsafeBufferPointer(start: bytes, count: Int(lux_class_bytes(Int32(classIndex)))))
        }
    }
}

#if canImport(CoreVideo)
import CoreVideo

extension LuxReader {
    /// Adds a camera frame straight from its memory, or one part of it.
    @discardableResult
    public func add(_ pixelBuffer: CVPixelBuffer, area: PhotoArea? = nil) -> PhotoOutcome {
        FramePlanes.lend(pixelBuffer) { add($0, area: area) } ?? inTurn(refused)
    }
}
#endif

/// When trying to solve pays. It takes longer than adding a photo, so it pays to add several first when the last try was far from enough:
/// twice the photos are worth 3 dB at best, and 2 dB are one bit per module. The scanner page has the same rule (js/reader.js).
struct SolvePlan {
    /// How many photos there were at the last try.
    private var triedAt = 0
    private var wasThorough = false
    private var count = 0

    mutating func added(count now: Int) {
        // As many photos as before, or fewer: the reader has begun a new picture, and the last try says nothing about that.
        if now <= count { triedAt = 0 }
        count = now
    }

    mutating func tried(count now: Int, thoroughly: Bool = false) {
        triedAt = now
        wasThorough = thoroughly
    }

    func hasUntriedPhotos(count now: Int) -> Bool {
        now > 0 && (now != triedAt || !wasThorough)
    }

    func isTime(count now: Int, bits: Double, need: Double) -> Bool {
        guard now > 0, now != triedAt else { return false }
        guard triedAt > 0, now > triedAt else { return true }
        let missing = max(0, need - bits)
        return now >= min(triedAt + 4, Int((Double(triedAt) * pow(10, 0.2 * missing)).rounded(.up)))
    }
}
