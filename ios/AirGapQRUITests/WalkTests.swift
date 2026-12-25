import XCTest

/// Taps its way through the app in the iOS Simulator like a person, and leaves a screenshot of every place it comes to.
///
/// `tools/sim/walk.sh` starts this and prepares what it needs: a film that takes the camera's place, and pictures in the photo library. The names
/// in here are the ones that VoiceOver reads out, so a button without a name is noticed as well.
final class WalkTests: XCTestCase {
    override func setUpWithError() throws {
        continueAfterFailure = false
    }

    /// The camera sees the picture of a file. Then everything is tried that can be done with the file and with the scanner.
    @MainActor
    func testWithTheCamera() throws {
        let person = Person(walk: "camera")
        person.app.launchEnvironment["AIRGAPQR_FILM"] = try person.prepared("FILM")
        person.app.launch()

        try person.waitForFile("FILM_FILE", atMost: 300)
        person.shoot("received")
        person.tap("Preview", toSee: person.previewButton)
        person.leavePreview()

        person.tap("Received files", toSee: person.app.navigationBars["Received files"])
        person.wait(for: try person.row(of: "FILM_FILE"))
        person.shoot("received-files")
        try person.row(of: "FILM_FILE").tap()
        person.leavePreview()
        person.tapUntilGone(person.button("Done"))

        // The picture is still in view, and its file is there already.
        person.tap("Scan another file", toSee: person.button("Stop"))
        person.wait(for: person.text("This file has already arrived"), atMost: 300)
        person.shoot("already-arrived")

        person.tap("Stop", toSee: person.text("The camera is off"))
        person.shoot("stopped")
        person.tap("Start", toSee: person.button("Stop"))
        for zoom in ["1x zoom", "2x zoom"] {
            person.tap(zoom)
            person.wait(until: person.button(zoom).isSelected, "\(zoom) is not chosen")
        }

        person.tap("More", toSee: person.button("Read a moving code"))
        person.shoot("menu")
        person.tap("Show details", toSee: person.text("Diagnostics"))
        person.shoot("details")
        person.tap("More", toSee: person.button("Hide details"))
        person.tap("Hide details", toSee: person.button("More"))

        person.tap("More", toSee: person.button("Save test pictures"))
        person.tap("Save test pictures", toSee: person.button("Share test pictures"), atMost: 180)
        person.shoot("test-pictures")
        person.tapUntilGone(person.button("Done"))

        person.tap("More", toSee: person.button("Read a moving code"))
        person.tap("Read a moving code", toSee: person.button("Back"))
        person.shoot("moving-code")
        person.tap("Back", toSee: person.button("Choose a photo"))
        person.shoot("end")
    }

    /// The person does not let the app use the camera. The pictures come from the photo library.
    @MainActor
    func testWithPhotos() throws {
        let person = Person(walk: "photos")
        person.launchForTheFirstTime(allowingTheCamera: false)
        person.wait(for: person.text("Camera access is off"))
        person.shoot("camera-access-off")

        person.choosePhotos(from: "2023", count: 1)
        person.wait(for: person.text(containing: "did not show the whole picture"), atMost: 180)
        person.shoot("photo-of-something-else")

        person.choosePhotos(from: "2021", count: 1)
        try person.waitForFile("NOTES", atMost: 180)
        person.shoot("received-notes")
        person.scrollToTheEnd()
        person.shoot("received-notes-text")
        person.tap("Copy text")
        person.shoot("copied")

        person.tap("Scan another file", toSee: person.text("Camera access is off"))
        person.choosePhotos(from: "2022", count: 3)
        try person.waitForFile("FILM_FILE", atMost: 300)

        // A file that is deleted from the list is gone from the screen behind it as well.
        person.tap("Received files", toSee: person.app.navigationBars["Received files"])
        person.wait(for: try person.row(of: "NOTES"))
        person.delete(try person.row(of: "FILM_FILE"))
        person.tapUntilGone(person.button("Done"))
        person.wait(for: person.text("This file was deleted from Received files."))
        person.wait(for: person.app.navigationBars["File received"])
        person.shoot("end")
    }

    /// The Simulator has no camera. An iPhone says the same when its camera does not start.
    @MainActor
    func testWithoutACamera() throws {
        let person = Person(walk: "no-camera")
        person.launchForTheFirstTime(allowingTheCamera: true)
        person.wait(for: person.text("The camera is not available"))
        person.shoot("not-available")
        // It ends the same way, so all this shows is that the app is still there.
        person.tap("Try again", toSee: person.text("The camera is not available"))
        person.tap("Received files", toSee: person.app.navigationBars["Received files"])
        person.tapUntilGone(person.button("Done"))
        person.wait(for: person.text("The camera is not available"))
        person.shoot("end")
    }
}

/// Somebody with the iPhone in hand.
@MainActor
private final class Person {
    let app = XCUIApplication()
    private let walk: String
    private var screenshots = 0

    init(walk: String) {
        self.walk = walk
    }

    // MARK: Prepared by tools/sim/walk.sh

    func prepared(_ name: String) throws -> String {
        try XCTUnwrap(ProcessInfo.processInfo.environment["WALK_" + name], "WALK_\(name) is missing: start this with tools/sim/walk.sh")
    }

    /// A file that is to arrive: its name and the SHA-256 of its content.
    private func file(_ name: String) throws -> (name: String, hash: String) {
        let parts = try prepared(name).split(separator: " ").map(String.init)
        XCTAssertEqual(parts.count, 2, "WALK_\(name) has to be a name and a SHA-256")
        return (parts[0], parts[1])
    }

    // MARK: Looking

    /// Looks again and again, and says whether it has come true in time.
    private func comesTrue(within seconds: TimeInterval, _ condition: () -> Bool) -> Bool {
        let end = Date(timeIntervalSinceNow: seconds)
        while !condition() {
            if Date() > end { return false }
            Thread.sleep(forTimeInterval: 0.5)
        }
        return true
    }

    /// Every step builds on the one before, so what does not come ends the test, with a last screenshot.
    func wait(
        until condition: @autoclosure () -> Bool, _ complaint: @autoclosure () -> String, atMost seconds: TimeInterval = 60,
        file: StaticString = #filePath, line: UInt = #line
    ) {
        if comesTrue(within: seconds, condition) { return }
        shoot("stuck")
        XCTFail("After \(Int(seconds)) s: \(complaint()). On the screen:\n\(app.debugDescription)", file: file, line: line)
    }

    @discardableResult
    func wait(
        for element: XCUIElement, atMost seconds: TimeInterval = 60, file: StaticString = #filePath, line: UInt = #line
    ) -> XCUIElement {
        wait(until: element.exists, "there is no \(element)", atMost: seconds, file: file, line: line)
        return element
    }

    private func waitUntilGone(_ element: XCUIElement, file: StaticString = #filePath, line: UInt = #line) {
        wait(until: !element.exists, "\(element) is still there", file: file, line: line)
    }

    /// A text on the screen, word for word.
    func text(_ whole: String) -> XCUIElement {
        app.descendants(matching: .any)[whole].firstMatch
    }

    func text(containing part: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", part)).firstMatch
    }

    /// Where the app offers two arrangements for large and small screens, SwiftUI may list the buttons of both. Only one of them can be tapped.
    func button(_ name: String) -> XCUIElement {
        let buttons = app.buttons.matching(identifier: name)
        return buttons.allElementsBoundByIndex.first { $0.isHittable } ?? buttons.firstMatch
    }

    /// The screen with the file that has arrived: its name, and the hash of its content.
    func waitForFile(_ expected: String, atMost seconds: TimeInterval, file: StaticString = #filePath, line: UInt = #line) throws {
        let (name, hash) = try self.file(expected)
        wait(for: app.navigationBars["File received"], atMost: seconds, file: file, line: line)
        wait(for: text(name), file: file, line: line)
        // It is written in groups, and read out digit by digit.
        let digits = words(in: try app.snapshot()).map { $0.filter(\.isHexDigit) }
        XCTAssertTrue(digits.contains { $0.contains(hash) }, "the hash \(hash) is not on the screen", file: file, line: line)
    }

    /// Everything that is written there or read out by VoiceOver.
    private func words(in element: XCUIElementSnapshot) -> [String] {
        [element.label, element.value as? String ?? ""] + element.children.flatMap { words(in: $0) }
    }

    /// The line of the list of received files. It begins with the name, then come size and date.
    func row(of expected: String) throws -> XCUIElement {
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", try file(expected).name)).firstMatch
    }

    func shoot(_ name: String) {
        screenshots += 1
        let picture = XCUIScreen.main.screenshot().pngRepresentation
        guard let folder = try? prepared("SCREENSHOTS"), let phone = try? prepared("PHONE") else { return }
        let file = URL(fileURLWithPath: folder, isDirectory: true).appendingPathComponent("\(phone)-\(walk)-\(screenshots)-\(name).png")
        do {
            try picture.write(to: file)
        } catch {
            print("no screenshot \(name): \(error)")
        }
    }

    // MARK: Touching

    func tap(_ name: String, file: StaticString = #filePath, line: UInt = #line) {
        wait(for: button(name), file: file, line: line)
        button(name).tap()
    }

    /// Taps a button, and sees what comes of it. A slow Simulator misses a tap now and then.
    func tap(
        _ name: String, toSee element: XCUIElement, atMost seconds: TimeInterval = 60, file: StaticString = #filePath, line: UInt = #line
    ) {
        tap(name, file: file, line: line)
        for _ in 0..<2 where !comesTrue(within: 20, { element.exists }) && app.buttons[name].firstMatch.exists {
            print("nothing came of the tap on \(name), so there is another one")
            button(name).tap()
        }
        wait(for: element, atMost: seconds, file: file, line: line)
    }

    /// Taps a button that closes what it is on. Some of Apple's say that nobody can tap them, so the finger goes to where they are.
    func tapUntilGone(_ button: XCUIElement, file: StaticString = #filePath, line: UInt = #line) {
        wait(for: button, file: file, line: line)
        for _ in 0..<5 where button.exists {
            button.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
            if comesTrue(within: 15, { !button.exists }) { return }
        }
        waitUntilGone(button, file: file, line: line)
    }

    func scrollToTheEnd() {
        for _ in 0..<4 { app.swipeUp() }
    }

    /// Deletes a line of a list. A second swipe does no harm.
    func delete(_ row: XCUIElement, file: StaticString = #filePath, line: UInt = #line) {
        let delete = app.buttons["Delete"].firstMatch
        wait(for: row, file: file, line: line)
        for _ in 0..<3 where !delete.exists {
            row.swipeLeft()
            _ = delete.waitForExistence(timeout: 5)
        }
        wait(until: delete.exists, "a swipe does not uncover the button that deletes", file: file, line: line)
        shoot("delete")
        tapUntilGone(delete, file: file, line: line)
        waitUntilGone(row, file: file, line: line)
    }

    // MARK: Apple's own screens

    /// As if the app had just been installed: it has to ask whether it may use the camera.
    func launchForTheFirstTime(allowingTheCamera isAllowed: Bool) {
        app.terminate()
        app.resetAuthorizationStatus(for: .camera)
        app.launch()
        let question = XCUIApplication(bundleIdentifier: "com.apple.springboard").alerts.firstMatch
        wait(for: question)
        shoot("camera-question")
        // "Don't Allow" is written with a curly apostrophe.
        let answer = NSPredicate(format: isAllowed ? "NOT label BEGINSWITH 'Don'" : "label BEGINSWITH 'Don'")
        question.buttons.matching(answer).firstMatch.tap()
        waitUntilGone(question)
    }

    /// The one that closes a preview.
    var previewButton: XCUIElement { app.buttons["QLOverlayDoneButtonAccessibilityIdentifier"].firstMatch }

    func leavePreview() {
        wait(for: previewButton)
        Thread.sleep(forTimeInterval: 2) // it is there before the preview is
        shoot("preview")
        tapUntilGone(previewButton)
    }

    /// Chooses the photos that were taken in this year.
    ///
    /// Apple's picker is an app of its own that shows itself inside ours. Its photos say that nobody can tap them, so the finger goes to where they
    /// are. They come and go while the library is read, and whoever asks one for its place that has just gone ends the test, hence the snapshots.
    func choosePhotos(from year: String, count: Int, file: StaticString = #filePath, line: UInt = #line) {
        let allPhotos = app.images.matching(identifier: "PXGGridLayout-Info")
        tap("Choose a photo", toSee: allPhotos.firstMatch, atMost: 180, file: file, line: line)
        let wanted = allPhotos.matching(NSPredicate(format: "label CONTAINS %@", year))
        let photos = { (0..<count).compactMap { try? wanted.element(boundBy: $0).snapshot() } }
        wait(until: photos().count == count, "the library does not show \(count) photos from \(year)", atMost: 180, file: file, line: line)
        Thread.sleep(forTimeInterval: 10) // a photo that is tapped before it is drawn can make the picker hang
        let aboutPrivacy = app.buttons["Close"].firstMatch // on a banner above the photos when the picker opens for the first time
        if aboutPrivacy.exists { tapUntilGone(aboutPrivacy, file: file, line: line) }

        // It says "Add" up to iOS 18; since then it is a tick by the name of "Done".
        let add = app.buttons.matching(NSPredicate(format: "identifier IN {'Add', 'Done'} OR label IN {'Add', 'Done'}")).firstMatch
        let isReady = { add.exists && add.isEnabled }
        for _ in 0..<5 {
            for photo in photos() where !photo.isSelected {
                app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: photo.frame.midX, dy: photo.frame.midY)).tap()
            }
            // The picker misses a tap while it is busy. But a second one takes the choice back, so the first has some time to show.
            let chosen = { photos().filter { $0.isSelected }.count }
            if comesTrue(within: 10, { chosen() == count }) { break }
            if chosen() == 0 && isReady() { break } // an iOS that does not tell which photos are chosen
        }
        wait(until: isReady(), "the photos from \(year) are not chosen", file: file, line: line)
        shoot("photos-from-\(year)")
        tapUntilGone(add, file: file, line: line)
    }
}
