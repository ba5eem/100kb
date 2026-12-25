import Foundation
import XCTest

@testable import AGQRKit

final class ReceiverTests: XCTestCase {
    private func transmission(seed: UInt32, length: Int, version: Int = 10, name: String = "x.bin") -> Transmission {
        Transmission(blob: Envelope.build(content: lcgBytes(seed: seed, length: length), name: name), version: version)!
    }

    func testSnapshotFollowsATransferFromSearchToCompletion() {
        let tx = transmission(seed: 1, length: 2000) // 9 blocks at version 10
        let receiver = Receiver()
        var snapshot = receiver.snapshot(at: 100)
        XCTAssertEqual(snapshot.phase, .searching)
        XCTAssertNil(snapshot.progress)
        XCTAssertNil(snapshot.elapsed)
        XCTAssertNil(snapshot.secondsRemaining)

        XCTAssertFalse(receiver.ingest(["https://example.com", "not a frame"], at: 100))
        XCTAssertEqual(receiver.snapshot(at: 100).phase, .searching)
        XCTAssertEqual(receiver.snapshot(at: 100).statistics.ignored, 2)

        XCTAssertFalse(receiver.ingest([tx.digits(sequence: 0)], at: 101))
        XCTAssertFalse(receiver.ingest([tx.digits(sequence: 0)], at: 101.1)) // the same code, seen again
        XCTAssertFalse(receiver.ingest([tx.digits(sequence: 1), tx.digits(sequence: 2)], at: 101.5))
        snapshot = receiver.snapshot(at: 101.6)
        XCTAssertEqual(snapshot.phase, .receiving)
        XCTAssertEqual(snapshot.progress?.rank, 3)
        XCTAssertEqual(snapshot.progress?.blockCount, tx.blockCount)
        XCTAssertEqual(snapshot.readsPerSecond, 4)
        XCTAssertEqual(snapshot.newPerSecond, 3)
        XCTAssertEqual(snapshot.elapsed ?? -1, 0.6, accuracy: 1e-9)
        XCTAssertEqual(snapshot.sinceLastRead ?? -1, 0.1, accuracy: 1e-9)
        XCTAssertEqual(snapshot.sinceLastProgress ?? -1, 0.1, accuracy: 1e-9)
        XCTAssertEqual(snapshot.secondsRemaining ?? -1, Double(tx.blockCount - 3) / 3, accuracy: 1e-9)

        // nothing read for a while: the rates fall to zero and the stall is visible
        snapshot = receiver.snapshot(at: 110)
        XCTAssertEqual(snapshot.readsPerSecond, 0)
        XCTAssertEqual(snapshot.newPerSecond, 0)
        XCTAssertNil(snapshot.secondsRemaining)
        XCTAssertEqual(snapshot.sinceLastProgress ?? -1, 8.5, accuracy: 1e-9)

        var ended = false
        var time = 110.0
        for sequence in 3..<UInt32(tx.blockCount) {
            time += 0.1
            ended = receiver.ingest([tx.digits(sequence: sequence)], at: time)
        }
        XCTAssertTrue(ended)
        snapshot = receiver.snapshot(at: time + 50)
        guard case .completed(let file) = snapshot.phase else { return XCTFail("expected completion, got \(snapshot.phase)") }
        XCTAssertEqual(file.content, lcgBytes(seed: 1, length: 2000))
        XCTAssertEqual(snapshot.progress?.fraction, 1)
        XCTAssertEqual(snapshot.elapsed ?? -1, time - 101, accuracy: 1e-9) // the clock stopped at completion
        XCTAssertEqual(snapshot.readsPerSecond, 0)
        XCTAssertFalse(receiver.ingest([tx.digits(sequence: 40)], at: time + 60)) // more frames change nothing
        XCTAssertEqual(receiver.snapshot(at: time + 61), snapshot)

        receiver.reset()
        XCTAssertEqual(receiver.snapshot(at: time + 62), Receiver.Snapshot())
        XCTAssertFalse(receiver.ingest([tx.digits(sequence: 5)], at: time + 63))
        XCTAssertEqual(receiver.snapshot(at: time + 63).progress?.rank, 1)
    }

    func testAFailedTransferIsReported() {
        var blob = Envelope.build(content: lcgBytes(seed: 2, length: 500), name: "f")
        blob[10] ^= 0xFF // the digest inside the envelope no longer matches the content
        let tx = Transmission(blob: blob, version: 10)!
        let receiver = Receiver()
        var ended = false
        for sequence in 0..<UInt32(tx.blockCount) {
            ended = receiver.ingest([tx.digits(sequence: sequence)], at: Double(sequence))
        }
        XCTAssertTrue(ended)
        XCTAssertEqual(receiver.snapshot(at: 99).phase, .failed(.contentChecksumMismatch))
    }

    // MARK: "Scan another" while the sender still shows the last file

    private func complete(_ tx: Transmission, on receiver: Receiver, at time: TimeInterval) {
        for sequence in 0..<UInt32(tx.blockCount) {
            receiver.ingest([tx.digits(sequence: sequence)], at: time)
        }
        guard case .completed = receiver.snapshot(at: time).phase else { return XCTFail("the transfer did not complete") }
    }

    func testTheFileJustReceivedIsNotReceivedAgainWhileItsCodeStaysInView() {
        let tx = transmission(seed: 1, length: 100)
        let receiver = Receiver()
        complete(tx, on: receiver, at: 10)
        receiver.resetForAnother(at: 100)
        XCTAssertEqual(receiver.snapshot(at: 100), Receiver.Snapshot())

        // the camera needs a moment to start; then the old code is in view for a minute
        for tick in 0..<600 {
            let time = 102 + Double(tick) / 10
            XCTAssertFalse(receiver.ingest([tx.digits(sequence: UInt32(tick))], at: time))
            let snapshot = receiver.snapshot(at: time)
            XCTAssertEqual(snapshot.phase, .searching)
            XCTAssertTrue(snapshot.showsFinishedTransfer)
        }
        // the sender slows down (another preset, the same file): still the same transfer
        let steady = Transmission(blob: Envelope.build(content: lcgBytes(seed: 1, length: 100), name: "x.bin"), version: 7)!
        XCTAssertFalse(receiver.ingest([steady.digits(sequence: 0)], at: 162))
        XCTAssertTrue(receiver.snapshot(at: 162).showsFinishedTransfer)
        XCTAssertFalse(receiver.snapshot(at: 162 + Receiver.finishedTransferHold + 0.1).showsFinishedTransfer)
    }

    func testTheNextFileStartsAtOnce() {
        let receiver = Receiver()
        let first = transmission(seed: 1, length: 100)
        complete(first, on: receiver, at: 10)
        receiver.resetForAnother(at: 11)
        receiver.ingest([first.digits(sequence: 0)], at: 11.5)
        let second = transmission(seed: 2, length: 3000)
        receiver.ingest([second.digits(sequence: 0)], at: 11.6)
        XCTAssertEqual(receiver.snapshot(at: 11.6).phase, .receiving)
        XCTAssertFalse(receiver.snapshot(at: 11.6).showsFinishedTransfer)
        // and going back to the first file afterwards is a new transfer like any other
        receiver.reset()
        receiver.ingest([first.digits(sequence: 0)], at: 11.7)
        XCTAssertNotEqual(receiver.snapshot(at: 11.7).phase, .searching)
    }

    func testLookingAwayForAMomentAllowsTheSameFileAgain() {
        let tx = transmission(seed: 1, length: 100)
        let receiver = Receiver()
        complete(tx, on: receiver, at: 10)
        receiver.resetForAnother(at: 11)
        receiver.ingest([tx.digits(sequence: 0)], at: 12)
        XCTAssertTrue(receiver.snapshot(at: 12).showsFinishedTransfer)
        complete(tx, on: receiver, at: 12 + Receiver.finishedTransferHold + 0.1)
    }

    /// Time with the camera off says nothing about what is in view.
    func testTheFileJustReceivedStaysHeldBackThroughACameraPause() {
        let tx = transmission(seed: 1, length: 100)
        let receiver = Receiver()
        complete(tx, on: receiver, at: 10)
        receiver.resetForAnother(at: 11)
        receiver.viewResumed(at: 11)
        receiver.ingest([tx.digits(sequence: 0)], at: 12)
        receiver.viewPaused(at: 13)
        receiver.ingest([tx.digits(sequence: 1)], at: 13.1) // a picture that was still being read
        // the camera is back and reads before anyone has told the receiver
        receiver.ingest([tx.digits(sequence: 2)], at: 60)
        receiver.viewResumed(at: 60.1)
        receiver.ingest([tx.digits(sequence: 3)], at: 64)
        XCTAssertEqual(receiver.snapshot(at: 64).phase, .searching)
        XCTAssertTrue(receiver.snapshot(at: 64).showsFinishedTransfer)
        complete(tx, on: receiver, at: 64 + Receiver.finishedTransferHold + 0.1)
    }

    func testAPauseDoesNotBringTheRuleBackAfterLookingAway() {
        let tx = transmission(seed: 1, length: 100)
        let receiver = Receiver()
        complete(tx, on: receiver, at: 10)
        receiver.resetForAnother(at: 11)
        receiver.ingest([tx.digits(sequence: 0)], at: 12)
        receiver.viewPaused(at: 12 + Receiver.finishedTransferHold + 0.1)
        receiver.viewResumed(at: 30)
        complete(tx, on: receiver, at: 31)

        receiver.resetForAnother(at: 40)
        receiver.ingest([tx.digits(sequence: 0)], at: 41)
        receiver.viewResumed(at: 41 + Receiver.finishedTransferHold + 0.1) // the camera restarted without a pause
        complete(tx, on: receiver, at: 44)
    }

    func testAfterAFailedTransferTheSameCodeIsReadAgain() {
        var blob = Envelope.build(content: lcgBytes(seed: 2, length: 100), name: "f")
        blob[10] ^= 0xFF
        let tx = Transmission(blob: blob, version: 10)!
        let receiver = Receiver()
        for sequence in 0..<UInt32(tx.blockCount) { receiver.ingest([tx.digits(sequence: sequence)], at: 1) }
        receiver.resetForAnother(at: 2)
        receiver.ingest([tx.digits(sequence: 0)], at: 2.5)
        XCTAssertNotEqual(receiver.snapshot(at: 2.5).phase, .searching)
    }

    /// Rebuilding and checking a big file takes a while; the screen must not wait for it.
    func testSnapshotsDoNotWaitForTheFileToBeRebuilt() {
        let tx = Transmission(blob: Envelope.build(content: lcgBytes(seed: 3, length: 3_000_000), name: "big.bin"), version: 40)!
        let receiver = Receiver()
        for sequence in 0..<UInt32(tx.blockCount - 1) { receiver.ingest([tx.digits(sequence: sequence)], at: 1) }
        let last = tx.digits(sequence: UInt32(tx.blockCount - 1))
        let started = Date()
        let finished = expectation(description: "the last piece")
        let took = Locked(0.0)
        Thread.detachNewThread {
            let ended = receiver.ingest([last], at: 2)
            took.value = Date().timeIntervalSince(started)
            XCTAssertTrue(ended)
            finished.fulfill()
        }
        var longest = 0.0
        while took.value == 0, Date().timeIntervalSince(started) < 60 {
            let before = Date()
            _ = receiver.snapshot(at: 2)
            longest = max(longest, Date().timeIntervalSince(before))
            Thread.sleep(forTimeInterval: 0.001)
        }
        wait(for: [finished], timeout: 60)
        guard case .completed = receiver.snapshot(at: 3).phase else { return XCTFail("not completed") }
        XCTAssertLessThan(longest, max(0.02, took.value / 4), "a snapshot waited \(longest) s while the last piece took \(took.value) s")
    }

    private final class Locked<Value>: @unchecked Sendable {
        private let lock = NSLock()
        private var stored: Value
        init(_ value: Value) { stored = value }
        var value: Value {
            get { lock.lock(); defer { lock.unlock() }; return stored }
            set { lock.lock(); stored = newValue; lock.unlock() }
        }
    }

    func testNewerProtocolSightingFades() {
        let tx = transmission(seed: 3, length: 300)
        var bytes = tx.frame(sequence: 0).bytes
        bytes[1] = 7
        var resealed = Array(bytes[0..<(bytes.count - Frame.trailerLength)])
        Frame.appendU32(&resealed, CRC32.checksum(resealed))
        let receiver = Receiver()
        receiver.ingest([DigitCodec.encode(resealed)], at: 10)
        XCTAssertEqual(receiver.snapshot(at: 10.5).newerProtocolVersion, 7)
        XCTAssertEqual(receiver.snapshot(at: 10.5).phase, .searching)
        XCTAssertNil(receiver.snapshot(at: 10 + Receiver.newerProtocolHold + 0.1).newerProtocolVersion)
    }

    func testFollowingTheSenderToAnotherFileRestartsTheClock() {
        let a = transmission(seed: 4, length: 3000, name: "a")
        let b = transmission(seed: 5, length: 3000, name: "b")
        let receiver = Receiver()
        receiver.ingest([a.digits(sequence: 0), a.digits(sequence: 1)], at: 0)
        for (index, sequence) in [UInt32(0), 1, 2, 3].enumerated() {
            receiver.ingest([b.digits(sequence: sequence)], at: 20 + Double(index))
        }
        let snapshot = receiver.snapshot(at: 23.5)
        XCTAssertEqual(snapshot.progress?.sessionID, b.sessionID)
        XCTAssertEqual(snapshot.progress?.rank, 1)
        XCTAssertEqual(snapshot.elapsed ?? -1, 0.5, accuracy: 1e-9)
        XCTAssertEqual(snapshot.statistics.foreign, 4)
    }

    func testAnotherPresetOfTheSameFileRestartsTheClock() {
        let blob = Envelope.build(content: lcgBytes(seed: 4, length: 9000), name: "a")
        let dense = Transmission(blob: blob, version: 25)!
        let steady = Transmission(blob: blob, version: 17)!
        XCTAssertEqual(dense.sessionID, steady.sessionID)
        let receiver = Receiver()
        receiver.ingest([dense.digits(sequence: 0), dense.digits(sequence: 1)], at: 0)
        for sequence in UInt32(0)..<4 { receiver.ingest([steady.digits(sequence: sequence)], at: 100) }
        let snapshot = receiver.snapshot(at: 100.5)
        XCTAssertEqual(snapshot.progress?.rank, 1)
        XCTAssertEqual(snapshot.elapsed ?? -1, 0.5, accuracy: 1e-9)
    }

    func testManyThreadsCanFeedOneReceiver() {
        let content = lcgBytes(seed: 6, length: 40_000)
        let tx = Transmission(blob: Envelope.build(content: content, name: "threads.bin"), version: 12)!
        let receiver = Receiver()
        let texts = (0..<UInt32(tx.blockCount + 40)).map { tx.digits(sequence: $0) }
        let group = DispatchGroup()
        for worker in 0..<4 {
            DispatchQueue.global().async(group: group) {
                // every worker walks all frames from a different starting point, so each frame arrives four times
                for step in 0..<texts.count {
                    receiver.ingest([texts[(step + worker * 17) % texts.count]], at: Double(step) * 0.001)
                    _ = receiver.snapshot(at: Double(step) * 0.001)
                }
            }
        }
        group.wait()
        guard case .completed(let file) = receiver.snapshot(at: 1).phase else { return XCTFail("expected completion") }
        XCTAssertEqual(file.content, content)
        XCTAssertEqual(file.name, "threads.bin")
    }
}

final class ReceivedFileStoreTests: XCTestCase {
    private var directory: URL!

    override func setUpWithError() throws {
        directory = FileManager.default.temporaryDirectory.appendingPathComponent("agqr-store-\(UUID().uuidString)")
    }

    override func tearDownWithError() throws {
        try? FileManager.default.removeItem(at: directory)
    }

    private func file(_ name: String, _ content: [UInt8]) -> ReceivedFile {
        ReceivedFile(name: name, mediaType: "", content: content, sha256: SHA256.hash(content), wasCompressed: false)
    }

    func testSavesUnderTheSafeNameAndNumbersClashes() throws {
        let store = ReceivedFileStore(directory: directory.appendingPathComponent("nested"))
        let first = try store.save(file("../../report.pdf", [1, 2, 3]))
        XCTAssertEqual(first.lastPathComponent, "report.pdf")
        XCTAssertEqual(first.deletingLastPathComponent().standardizedFileURL.path, store.directory.standardizedFileURL.path)
        XCTAssertEqual([UInt8](try Data(contentsOf: first)), [1, 2, 3])

        // the same file again: no second copy, but it counts as the latest arrival
        try FileManager.default.setAttributes([.modificationDate: Date(timeIntervalSince1970: 1_000_000)], ofItemAtPath: first.path)
        XCTAssertEqual(try store.save(file("report.pdf", [1, 2, 3])), first)
        let date = try XCTUnwrap(FileManager.default.attributesOfItem(atPath: first.path)[.modificationDate] as? Date)
        XCTAssertLessThan(abs(date.timeIntervalSinceNow), 60)
        // another file with the same name
        let second = try store.save(file("report.pdf", [9]))
        XCTAssertEqual(second.lastPathComponent, "report 2.pdf")
        let third = try store.save(file("report.pdf", [9, 9]))
        XCTAssertEqual(third.lastPathComponent, "report 3.pdf")
        XCTAssertEqual(try store.save(file("report.pdf", [9])), second)
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: store.directory.path).sorted(), ["report 2.pdf", "report 3.pdf", "report.pdf"])
    }

    func testNamesWithoutExtensionEmptyNamesAndEmptyFiles() throws {
        let store = ReceivedFileStore(directory: directory)
        XCTAssertEqual(try store.save(file("Makefile", [1])).lastPathComponent, "Makefile")
        XCTAssertEqual(try store.save(file("Makefile", [2])).lastPathComponent, "Makefile 2")
        XCTAssertEqual(try store.save(file("archive.tar.gz", [1])).lastPathComponent, "archive.tar.gz")
        XCTAssertEqual(try store.save(file("archive.tar.gz", [2])).lastPathComponent, "archive.tar 2.gz")
        let unnamed = try store.save(file("", []))
        XCTAssertEqual(unnamed.lastPathComponent, "agqr-e3b0c442.bin")
        XCTAssertEqual(try Data(contentsOf: unnamed).count, 0)
        XCTAssertEqual(try store.save(file("///", [])), unnamed)
    }

    func testVeryLongNamesStillFitTheFileSystem() throws {
        let store = ReceivedFileStore(directory: directory)
        // 100 four-byte characters: allowed by the name rules, too long for a file name
        let name = String(repeating: "🔑", count: 96) + ".key"
        XCTAssertEqual(FileName.sanitized(name), name)
        let first = try store.save(file(name, [1]))
        XCTAssertLessThanOrEqual(first.lastPathComponent.utf8.count, ReceivedFileStore.maxNameBytes)
        XCTAssertTrue(first.lastPathComponent.hasSuffix(".key"))
        let second = try store.save(file(name, [2]))
        XCTAssertLessThanOrEqual(second.lastPathComponent.utf8.count, ReceivedFileStore.maxNameBytes)
        XCTAssertTrue(second.lastPathComponent.hasSuffix(" 2.key"))
        XCTAssertNotEqual(first, second)
        XCTAssertEqual([UInt8](try Data(contentsOf: second)), [2])
    }

    /// iPhones refuse names with characters their file system does not know, such as an emoji newer than the
    /// iOS version. The file must not be lost over that.
    func testANameTheFileSystemRefusesIsReplaced() throws {
        struct Refused: Error {}
        let store = ReceivedFileStore(directory: directory) { data, url in
            if url.lastPathComponent.unicodeScalars.contains("\u{1FAE9}") { throw Refused() }
            try data.write(to: url, options: .atomic)
        }
        let photo = file("tired \u{1FAE9}.jpeg", [1, 2, 3])
        let base = "agqr-" + Array(photo.sha256.prefix(4)).hexString
        let first = try store.save(photo)
        XCTAssertEqual(first.lastPathComponent, base + ".jpeg")
        XCTAssertEqual(try store.save(photo), first)
        // never in place of another file that happens to have that name
        try Data([9]).write(to: first)
        XCTAssertEqual(try store.save(photo).lastPathComponent, base + " 2.jpeg")
        XCTAssertEqual([UInt8](try Data(contentsOf: first)), [9])
        // an extension that may be the problem itself is not kept
        XCTAssertEqual(try store.save(file("a.\u{1FAE9}", [1, 2, 3])).lastPathComponent, base + ".bin")
    }

    func testWhenNothingCanBeWrittenTheFirstErrorIsReported() {
        struct Failure: Error { let name: String }
        let store = ReceivedFileStore(directory: directory) { _, url in throw Failure(name: url.lastPathComponent) }
        XCTAssertThrowsError(try store.save(file("report.pdf", [1]))) { XCTAssertEqual(($0 as? Failure)?.name, "report.pdf") }
    }

    /// On a Mac this meets the real file system rule; elsewhere such names are simply accepted.
    func testOddNamesAreSavedOneWayOrAnother() throws {
        let store = ReceivedFileStore(directory: directory)
        for name in ["non\u{FFFE}character.txt", "un\u{0378}assigned.txt", "a" + String(repeating: "\u{0301}", count: 60) + ".txt"] {
            let content = Array(name.utf8)
            XCTAssertEqual([UInt8](try Data(contentsOf: try store.save(file(name, content)))), content)
        }
    }

    func testSplitAndFit() {
        XCTAssertEqual(ReceivedFileStore.split("a.b").stem, "a")
        XCTAssertEqual(ReceivedFileStore.split("a.b").suffix, ".b")
        XCTAssertEqual(ReceivedFileStore.split("noext").suffix, "")
        XCTAssertEqual(ReceivedFileStore.split("x." + String(repeating: "e", count: 30)).suffix, "")
        XCTAssertEqual(ReceivedFileStore.fitted(stem: "a", counter: " 2", suffix: ".b"), "a 2.b")
        XCTAssertEqual(ReceivedFileStore.fitted(stem: String(repeating: "é", count: 200), counter: "", suffix: ".txt").utf8.count, 254)
    }
}
