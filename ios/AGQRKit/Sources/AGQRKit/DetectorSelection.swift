/// Decides which of several detectors reads the next picture. `Detector` is anything that names one;
/// `QRFrameReader` uses it for the revisions of Apple's barcode request.
///
/// A detector can go wrong in two ways. It can throw, which is easy to notice. Or it can report success and
/// never find anything, which looks exactly like a camera that is not pointed at a code (revisions 3 and 4 do
/// this in the iOS Simulator). So when the current detector has found nothing for a while, another one now and
/// then looks at the same picture. If that one sees the code and the current one still does not, it takes over.
struct DetectorSelection<Detector: Equatable> {
    /// Failures in a row after which a detector is dropped for good.
    static var failureLimit: Int { 3 }
    /// Pictures in a row without a code before another detector is asked. Single misses are normal: the
    /// camera often catches the screen between two codes.
    static var patience: Int { 5 }
    /// After that, every this many pictures: searching costs a third more, not twice as much.
    static var interval: Int { 3 }
    /// Pictures the other detector has to read, without the current one reading any, before it takes over.
    static var winsNeeded: Int { 2 }

    /// The detector in use.
    private(set) var current: Detector
    /// The rest, in the order in which they are asked.
    private var others: [Detector]
    private var failures = 0
    private var misses = 0
    private var wins = 0

    /// - Parameter detectors: best first; not empty.
    init(_ detectors: [Detector]) {
        current = detectors[0]
        others = Array(detectors.dropFirst())
    }

    /// The current detector threw.
    mutating func failed() {
        failures += 1
        guard failures >= DetectorSelection.failureLimit, !others.isEmpty else { return }
        current = others.removeFirst()
        startOver()
    }

    /// The current detector found a code.
    mutating func found() {
        startOver()
    }

    /// The current detector looked at a picture and found nothing. Returns the detector that should look at
    /// the same picture, if any; tell `secondOpinion` how that went.
    mutating func foundNothing() -> Detector? {
        failures = 0
        misses += 1
        guard misses >= DetectorSelection.patience,
              (misses - DetectorSelection.patience) % DetectorSelection.interval == 0 else { return nil }
        return others.first
    }

    /// What the detector returned by `foundNothing` made of the picture.
    mutating func secondOpinion(_ detector: Detector, found: Bool) {
        guard let index = others.firstIndex(of: detector) else { return }
        guard found else {
            // Next time it is another one's turn.
            wins = 0
            others.append(others.remove(at: index))
            return
        }
        wins += 1
        if wins >= DetectorSelection.winsNeeded {
            others.remove(at: index)
            others.append(current)
            current = detector
            startOver()
        }
    }

    private mutating func startOver() {
        failures = 0
        misses = 0
        wins = 0
    }
}
