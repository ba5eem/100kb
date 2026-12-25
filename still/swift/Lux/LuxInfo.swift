import CLux

/// What became of a photo.
public enum PhotoOutcome: Int, Sendable {
    /// No picture found.
    case nothing = 0
    /// The corner marks are there, but the rest cannot be made out: too small or too blurred.
    case seen = 1
    /// Added to the photos before it.
    case added = 2
    /// The picture is there, but this photo is too poor to help. It was not added.
    case poor = 3
}

/// A place in a photo, in pixels from its upper left corner.
public struct PhotoPoint: Equatable, Sendable {
    public var x: Double
    public var y: Double

    public init(x: Double, y: Double) {
        self.x = x
        self.y = y
    }
}

/// How much of the contrast between neighbouring modules has arrived, 0...1. Low in all three: out of focus or shaken. Low in blue only:
/// a night mode takes the blue light out of the screen.
public struct Sharpness: Equatable, Sendable {
    public var red: Double
    public var green: Double
    public var blue: Double

    public init(red: Double, green: Double, blue: Double) {
        self.red = red
        self.green = green
        self.blue = blue
    }
}

/// What the reader has seen so far.
public struct LuxInfo: Equatable, Sendable {
    /// Of the last photo.
    public var outcome = PhotoOutcome.nothing
    /// Pixels of the last photo per module of the picture: 4 and more are wanted, below 2.5 there is little hope.
    public var scale = 0.0
    /// 0...1, how well the last photo fits.
    public var match = 0.0
    /// The middles of the four corner marks in the last photo, clockwise from its upper left. Empty when there was no picture in it.
    public var corners: [PhotoPoint] = []
    /// Of the last photo that was added; nil when the reader does not say.
    public var sharpness: Sharpness?

    /// Photos added. It goes back to 1 when another picture has come into view, or a photo that shows more than those so far but cannot be put
    /// together with them: the reader starts over by itself.
    public var count = 0
    /// Bits per module that got through at the last try to solve, and how many the content takes. `need` is 0 before the first try.
    public var bits = 0.0
    public var need = 0.0

    /// The size of the picture's content, 0 (the most) to 5.
    public var classIndex = 0
    /// Quarter turns between the picture and the photo.
    public var turn = 0
    // For whoever looks into a scan that fails.
    public var marks = 0
    public var drift = 0.0
    public var scatter = 0.0
    public var rounds = 0
    public var failing = 0

    public init() {}

    /// `origin`: where the part of the photo that was read begins; the corners are given for the whole photo.
    init(core numbers: UnsafePointer<Float>, origin: PhotoPoint) {
        func number(_ index: Int) -> Double {
            let value = Double(numbers[index])
            return value.isFinite ? value : 0
        }
        func whole(_ index: Int) -> Int { Int(max(-1e9, min(1e9, number(index)))) }

        outcome = PhotoOutcome(rawValue: whole(LUX_STATE)) ?? .nothing
        scale = number(LUX_SCALE)
        match = number(LUX_MATCH)
        bits = number(LUX_BITS)
        need = number(LUX_NEED)
        count = whole(LUX_COUNT)
        classIndex = whole(LUX_CLASS)
        turn = whole(LUX_TURN)
        marks = whole(LUX_MARKS)
        drift = number(LUX_DRIFT)
        scatter = number(LUX_SCATTER)
        rounds = whole(LUX_ROUNDS)
        failing = whole(LUX_FAILING)
        if outcome != .nothing {
            corners = (0..<4).map {
                PhotoPoint(x: number(LUX_CORNERS + 2 * $0) + origin.x, y: number(LUX_CORNERS + 2 * $0 + 1) + origin.y)
            }
        }
        let found = Sharpness(red: number(LuxInfo.sharpnessAt), green: number(LuxInfo.sharpnessAt + 1), blue: number(LuxInfo.sharpnessAt + 2))
        sharpness = found.red > 0 || found.green > 0 || found.blue > 0 ? found : nil
    }

    /// Red, green and blue follow each other here. An older core leaves the three numbers at 0.
    private static let sharpnessAt = 21
}
