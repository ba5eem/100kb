import XCTest

@testable import AGQRKit

final class TransferTests: XCTestCase {
    let transfers = Vectors.shared.transfers

    // MARK: - Swift encoder == JavaScript encoder

    func testEnvelopeAndFramesMatchReferenceBitForBit() throws {
        XCTAssertGreaterThanOrEqual(transfers.count, 6)
        for item in transfers {
            let blob = item.blob
            XCTAssertEqual(blob.count, item.blobLength, item.name)
            XCTAssertEqual(SHA256.hash(blob).hexString, item.blobSha256, item.name)
            let transmission = try XCTUnwrap(Transmission(blob: blob, version: item.version), item.name)
            XCTAssertEqual(transmission.sessionID, item.sessionId, item.name)
            XCTAssertEqual(transmission.blockSize, item.blockSize, item.name)
            XCTAssertEqual(transmission.blockCount, item.blockCount, item.name)
            XCTAssertFalse(item.frames.isEmpty)
            for frame in item.frames {
                let digits = transmission.digits(sequence: frame.seq)
                if let expected = frame.digits {
                    XCTAssertEqual(digits, expected, "\(item.name) seq \(frame.seq)")
                } else {
                    XCTAssertEqual(digits.utf8.count, frame.digitsLength, "\(item.name) seq \(frame.seq)")
                    XCTAssertEqual(String(digits.prefix(51)), frame.digitsPrefix, "\(item.name) seq \(frame.seq)")
                    XCTAssertEqual(CRC32.checksum(Array(digits.utf8)), frame.digitsCrc32, "\(item.name) seq \(frame.seq)")
                }
                XCTAssertLessThanOrEqual(digits.utf8.count, try XCTUnwrap(QRGeometry.numericCapacity(version: item.version)))
            }
        }
    }

    // MARK: - Swift decoder fed with JavaScript frames

    private func check(_ event: TransferSession.Event, against item: Vectors.Transfer, file: StaticString = #filePath, line: UInt = #line) {
        guard case .completed(let received) = event else {
            return XCTFail("\(item.name): expected completion, got \(event)", file: file, line: line)
        }
        XCTAssertEqual(received.content.count, item.contentLength, item.name, file: file, line: line)
        XCTAssertEqual(received.sha256.hexString, item.contentSha256, item.name, file: file, line: line)
        XCTAssertEqual(SHA256.hash(received.content).hexString, item.contentSha256, item.name, file: file, line: line)
        XCTAssertEqual(received.name, item.fileName, item.name, file: file, line: line)
        XCTAssertEqual(received.mediaType, item.mediaType, item.name, file: file, line: line)
        XCTAssertEqual(received.wasCompressed, item.compressed, item.name, file: file, line: line)
        XCTAssertEqual(received.content, item.contentBytes, item.name, file: file, line: line)
    }

    private func run(_ digits: [String], limits: TransferSession.Limits = .init()) -> (TransferSession.Event, TransferSession) {
        let session = TransferSession(limits: limits)
        var last = TransferSession.Event.ignored
        for text in digits {
            last = session.ingest(text)
            if session.isFinished { break }
        }
        return (last, session)
    }

    func testDecodesReferenceFramesInOrder() {
        for item in transfers where item.frames.allSatisfy({ $0.digits != nil }) {
            let (event, session) = run(item.frames.compactMap(\.digits))
            check(event, against: item)
            XCTAssertEqual(session.progress?.rank, item.blockCount)
            XCTAssertEqual(session.progress?.fraction, 1)
            XCTAssertEqual(session.statistics.accepted, item.blockCount)
        }
    }

    func testDecodesReferenceFramesBackwardsShuffledAndWithoutTheSystematicPass() {
        var random = TestRandom(seed: 5)
        for item in transfers where item.frames.count > 2 * item.blockCount && item.frames.allSatisfy({ $0.digits != nil }) {
            let all = item.frames.compactMap(\.digits)
            check(run(all.reversed()).0, against: item)
            for _ in 0..<20 {
                var shuffled = all
                for i in stride(from: shuffled.count - 1, to: 0, by: -1) {
                    shuffled.swapAt(i, random.below(i + 1))
                }
                check(run(shuffled).0, against: item)
            }
            // only coded frames (sequence >= K): the receiver joined after the first pass
            check(run(Array(all.dropFirst(item.blockCount))).0, against: item)
            // every other systematic frame lost
            let lossy = all.enumerated().filter { $0.offset >= item.blockCount || $0.offset % 2 == 0 }.map(\.element)
            check(run(lossy).0, against: item)
        }
    }

    func testRepeatsAndJunkBetweenFramesAreHarmless() {
        for item in transfers where item.frames.allSatisfy({ $0.digits != nil }) {
            var noisy = [String]()
            for text in item.frames.compactMap(\.digits) {
                noisy.append("https://example.com/not-ours")
                noisy.append(text)
                noisy.append(text)
                noisy.append(String(text.dropLast()))
                noisy.append("")
            }
            let (event, session) = run(noisy)
            check(event, against: item)
            if item.blockCount > 1 { // a one-block transfer is finished before its first repeat arrives
                XCTAssertGreaterThan(session.statistics.duplicate, 0, item.name)
            }
            XCTAssertGreaterThan(session.statistics.ignored, 0, item.name)
        }
    }

    // MARK: - 100 KiB, Swift end to end

    func testHundredKibibytesWithLossFromAnyStartingPoint() throws {
        var random = TestRandom(seed: 6)
        for item in transfers where item.contentLength == 102_400 {
            let transmission = try XCTUnwrap(Transmission(blob: item.blob, version: item.version))
            for (trial, loss) in [0.0, 0.1, 0.3, 0.5, 0.25, 0.25].enumerated() {
                let session = TransferSession()
                var sequence: UInt32 = trial % 2 == 0 ? 0 : UInt32(truncatingIfNeeded: random.next())
                var delivered = 0
                var event = TransferSession.Event.ignored
                while !session.isFinished {
                    let text = transmission.digits(sequence: sequence)
                    sequence &+= 1
                    if random.chance(loss) { continue }
                    delivered += 1
                    event = session.ingest(text)
                    XCTAssertLessThan(delivered, item.blockCount + 64, "\(item.name) is not converging")
                    if delivered >= item.blockCount + 64 { break }
                }
                check(event, against: item)
                XCTAssertLessThanOrEqual(delivered, item.blockCount + 20, "\(item.name): \(delivered) frames for \(item.blockCount) blocks")
            }
        }
    }

    // MARK: - Session behaviour

    private func transmission(seed: UInt32, length: Int, version: Int, name: String = "x.bin") -> Transmission {
        Transmission(blob: Envelope.build(content: lcgBytes(seed: seed, length: length), name: name), version: version)!
    }

    func testFollowsTheSenderToANewTransferAfterFourForeignFrames() {
        let a = transmission(seed: 1, length: 3000, version: 5, name: "a")
        let b = transmission(seed: 2, length: 3000, version: 5, name: "b")
        let session = TransferSession()
        XCTAssertNil(session.progress)
        XCTAssertEqual(session.ingest(a.digits(sequence: 0)), .accepted)
        XCTAssertEqual(session.ingest(b.digits(sequence: 0)), .foreign)
        XCTAssertEqual(session.ingest(a.digits(sequence: 1)), .accepted) // breaks the run of foreign frames
        XCTAssertEqual(session.ingest(b.digits(sequence: 1)), .foreign)
        XCTAssertEqual(session.ingest(b.digits(sequence: 2)), .foreign)
        XCTAssertEqual(session.ingest(b.digits(sequence: 3)), .foreign)
        XCTAssertEqual(session.progress?.sessionID, a.sessionID)
        XCTAssertEqual(session.ingest(b.digits(sequence: 4)), .accepted) // fourth in a row: switch
        XCTAssertEqual(session.progress?.sessionID, b.sessionID)
        XCTAssertEqual(session.progress?.rank, 1)
        var event = TransferSession.Event.ignored
        var sequence: UInt32 = 5
        while !session.isFinished, sequence < 400 {
            event = session.ingest(b.digits(sequence: sequence))
            sequence += 1
        }
        guard case .completed(let file) = event else { return XCTFail("expected completion, got \(event)") }
        XCTAssertEqual(file.name, "b")
        XCTAssertEqual(session.ingest(a.digits(sequence: 9)), .finished)
        XCTAssertEqual(session.progress?.fraction, 1)
        session.reset()
        XCTAssertNil(session.progress)
        XCTAssertFalse(session.isFinished)
        XCTAssertEqual(session.ingest(a.digits(sequence: 9)), .accepted)
    }

    func testOneRepeatedForeignFrameNeverCausesASwitch() {
        let a = transmission(seed: 1, length: 3000, version: 5, name: "a")
        let b = transmission(seed: 2, length: 3000, version: 5, name: "b")
        let session = TransferSession()
        XCTAssertEqual(session.ingest(a.digits(sequence: 0)), .accepted)
        for _ in 0..<50 {
            XCTAssertEqual(session.ingest(b.digits(sequence: 9)), .foreign) // a still code in view
        }
        XCTAssertEqual(session.ingest(b.digits(sequence: 10)), .foreign)
        XCTAssertEqual(session.ingest(b.digits(sequence: 11)), .foreign)
        XCTAssertEqual(session.progress?.sessionID, a.sessionID)
        XCTAssertEqual(session.ingest(a.digits(sequence: 1)), .accepted) // own frame: the count starts over
        for offset in 0..<UInt32(TransferSession.switchAfterForeignFrames - 1) {
            XCTAssertEqual(session.ingest(b.digits(sequence: 20 + offset)), .foreign)
        }
        XCTAssertEqual(session.progress?.sessionID, a.sessionID)
        XCTAssertEqual(session.ingest(b.digits(sequence: 30)), .accepted)
        XCTAssertEqual(session.progress?.sessionID, b.sessionID)
        XCTAssertEqual(session.statistics.foreign, 52 + TransferSession.switchAfterForeignFrames)
    }

    func testAStillCodeReadFirstDoesNotHoldUpTheTransferNextToIt() {
        let still = transmission(seed: 1, length: 3000, version: 5, name: "still")
        let running = transmission(seed: 2, length: 3000, version: 5, name: "running")
        let session = TransferSession()
        var event = TransferSession.Event.ignored
        var picture: UInt32 = 0
        while !session.isFinished, picture < 200 {
            session.ingest(still.digits(sequence: 3)) // in every picture
            event = session.ingest(running.digits(sequence: picture))
            picture += 1
        }
        guard case .completed(let file) = event else { return XCTFail("expected completion, got \(event)") }
        XCTAssertEqual(file.name, "running")
    }

    func testAThirdCodeInViewDoesNotHideThatTheSenderHasMovedOn() {
        let old = transmission(seed: 1, length: 3000, version: 5, name: "old")
        let next = transmission(seed: 2, length: 3000, version: 5, name: "next")
        let still = transmission(seed: 3, length: 3000, version: 5, name: "still")
        let session = TransferSession()
        for sequence in 0..<UInt32(5) { session.ingest(old.digits(sequence: sequence)) }
        for sequence in 0..<UInt32(TransferSession.switchAfterForeignFrames) {
            XCTAssertEqual(session.progress?.sessionID, old.sessionID)
            session.ingest(still.digits(sequence: 7))
            session.ingest(next.digits(sequence: sequence))
        }
        XCTAssertEqual(session.progress?.sessionID, next.sessionID)
    }

    func testTheNumberOfOtherTransfersRememberedIsBounded() {
        let session = TransferSession()
        session.ingest(transmission(seed: 1, length: 300, version: 5, name: "own").digits(sequence: 0))
        for seed in UInt32(2)..<52 {
            XCTAssertEqual(session.ingest(transmission(seed: seed, length: 300, version: 5, name: "other").digits(sequence: 0)), .foreign)
        }
        XCTAssertEqual(session.foreignTransfers.count, TransferSession.foreignTransfersRemembered)
    }

    func testUnknownProtocolVersionIsReportedAndChangesNothing() {
        let tx = transmission(seed: 9, length: 300, version: 6)
        var bytes = tx.frame(sequence: 0).bytes
        bytes[1] = 2
        let body = bytes.count - Frame.trailerLength
        var resealed = Array(bytes[0..<body])
        Frame.appendU32(&resealed, CRC32.checksum(resealed))
        let future = DigitCodec.encode(resealed)

        let session = TransferSession()
        XCTAssertEqual(session.ingest(future), .unsupportedVersion(2))
        XCTAssertNil(session.progress)
        XCTAssertEqual(session.ingest(tx.digits(sequence: 0)), .accepted)
        XCTAssertEqual(session.ingest(future), .unsupportedVersion(2))
        XCTAssertEqual(session.progress?.rank, 1)
        XCTAssertEqual(session.statistics.unsupported, 2)
        XCTAssertEqual(session.statistics.ignored, 0)
    }

    /// The scripted sequence of scans in the shared vectors must draw exactly the answers the
    /// JavaScript reference receiver gave.
    func testSessionScriptMatchesReference() throws {
        let script = Vectors.shared.sessionScript
        XCTAssertGreaterThan(script.count, 20)
        let sources = [transfers[2], transfers[4], transfers[5]]
        let transmissions = try sources.map { try XCTUnwrap(Transmission(blob: $0.blob, version: $0.version)) }
        let session = TransferSession()
        for (index, step) in script.enumerated() {
            if step.reset == true {
                session.reset()
                continue
            }
            let text: String
            if let literal = step.text {
                text = literal
            } else {
                text = transmissions[try XCTUnwrap(step.transfer)].digits(sequence: try XCTUnwrap(step.seq))
            }
            let kind: String
            switch session.ingest(text) {
            case .ignored: kind = "ignored"
            case .unsupportedVersion(let version):
                kind = "unsupported"
                XCTAssertEqual(version, step.version, "step \(index)")
            case .foreign: kind = "foreign"
            case .duplicate: kind = "duplicate"
            case .redundant: kind = "redundant"
            case .accepted: kind = "accepted"
            case .completed: kind = "complete"
            case .failed: kind = "failed"
            case .finished: kind = "done"
            }
            XCTAssertEqual(kind, step.expect, "step \(index)")
            XCTAssertEqual(session.progress?.rank, step.rank, "step \(index)")
            XCTAssertEqual(session.progress?.sessionID, step.sessionId, "step \(index)")
        }
    }

    func testRememberedFrameNumbersAreBounded() {
        // A stream that never completes (every frame repeats block 1 of a two-block transfer) and
        // never repeats a frame number: the set of remembered numbers must not grow without bound,
        // and a forgotten repeat must still be harmless.
        let tx = transmission(seed: 4, length: 100, version: 5)
        XCTAssertEqual(tx.blockCount, 2)
        let session = TransferSession()
        var first: UInt32?
        var fed = 0
        var sequence: UInt32 = 2
        while fed <= TransferSession.seenLimit {
            if Coefficients.frame(sequence: sequence, blockCount: 2) == [2] {
                let event = session.ingest(tx.digits(sequence: sequence))
                XCTAssertEqual(event, fed == 0 ? .accepted : .redundant)
                if first == nil { first = sequence }
                fed += 1
            }
            sequence += 1
        }
        XCTAssertEqual(session.statistics.duplicate, 0)
        XCTAssertEqual(session.ingest(tx.digits(sequence: sequence - 1)), .duplicate) // still remembered
        XCTAssertEqual(session.ingest(tx.digits(sequence: first!)), .redundant) // forgotten, and harmless
        XCTAssertEqual(session.progress?.rank, 1)
        guard case .completed = session.ingest(tx.digits(sequence: 0)) else { return XCTFail("expected completion") }
    }

    func testSameContentAtAnotherDensityIsADifferentTransfer() {
        let blob = Envelope.build(content: lcgBytes(seed: 3, length: 2000), name: "same")
        let coarse = Transmission(blob: blob, version: 5)!
        let fine = Transmission(blob: blob, version: 9)!
        XCTAssertEqual(coarse.sessionID, fine.sessionID)
        let session = TransferSession()
        XCTAssertEqual(session.ingest(coarse.digits(sequence: 0)), .accepted)
        XCTAssertEqual(session.ingest(fine.digits(sequence: 0)), .foreign)
    }

    func testDuplicateAndRedundantFramesAreCounted() {
        let tx = transmission(seed: 4, length: 100, version: 5) // two blocks
        XCTAssertEqual(tx.blockCount, 2)
        let session = TransferSession()
        XCTAssertEqual(session.ingest(tx.digits(sequence: 0)), .accepted)
        XCTAssertEqual(session.ingest(tx.digits(sequence: 0)), .duplicate)
        // find a coded frame that only repeats block 0 (coefficient vector 01)
        var redundant: UInt32?
        for sequence: UInt32 in 2..<200 where Coefficients.frame(sequence: sequence, blockCount: 2) == [1] {
            redundant = sequence
            break
        }
        XCTAssertEqual(session.ingest(tx.digits(sequence: redundant!)), .redundant)
        XCTAssertEqual(session.statistics, .init(accepted: 1, redundant: 1, duplicate: 1, foreign: 0, ignored: 0))
        guard case .completed = session.ingest(tx.digits(sequence: 1)) else { return XCTFail("expected completion") }
    }

    func testBlobLargerThanTheLimitIsIgnored() {
        let tx = transmission(seed: 5, length: 5000, version: 10)
        let session = TransferSession(limits: .init(maxBlobLength: 1000))
        XCTAssertEqual(session.ingest(tx.digits(sequence: 0)), .ignored)
        XCTAssertNil(session.progress)
    }

    func testContentLargerThanTheLimitFails() {
        let tx = transmission(seed: 6, length: 5000, version: 10)
        let session = TransferSession(limits: .init(maxContentLength: 4999))
        var event = TransferSession.Event.ignored
        var sequence: UInt32 = 0
        while !session.isFinished {
            event = session.ingest(tx.digits(sequence: sequence))
            sequence += 1
        }
        XCTAssertEqual(event, .failed(.contentTooLarge(declared: 5000, limit: 4999)))
    }

    private func finish(blob: [UInt8], version: Int = 8) -> TransferSession.Event {
        let tx = Transmission(blob: blob, version: version)!
        let session = TransferSession()
        var event = TransferSession.Event.ignored
        var sequence: UInt32 = 0
        while !session.isFinished, sequence < 10_000 {
            event = session.ingest(tx.digits(sequence: sequence))
            sequence += 1
        }
        return event
    }

    func testCorruptEnvelopesFailCleanly() {
        let content = lcgBytes(seed: 7, length: 700)
        var blob = Envelope.build(content: content, name: "f.bin", mediaType: "application/octet-stream")

        var wrongDigest = blob
        wrongDigest[10] ^= 0xFF
        XCTAssertEqual(finish(blob: wrongDigest), .failed(.contentChecksumMismatch))

        var wrongLength = blob
        wrongLength[5] ^= 0x01
        XCTAssertEqual(finish(blob: wrongLength), .failed(.contentLengthMismatch))

        var newerVersion = blob
        newerVersion[0] = 2
        XCTAssertEqual(finish(blob: newerVersion), .failed(.envelopeVersionUnsupported(2)))

        var unknownFlag = blob
        unknownFlag[1] = 0x80
        XCTAssertEqual(finish(blob: unknownFlag), .failed(.envelopeMalformed))

        XCTAssertNil(Transmission(blob: Array(blob.prefix(39)), version: 8), "39 bytes cannot be an envelope")
        XCTAssertThrowsError(try Envelope.parse(Array(blob.prefix(39)))) { XCTAssertEqual($0 as? TransferError, .envelopeMalformed) }

        var nameRunsOff = Array(blob.prefix(45))
        nameRunsOff[38] = 200
        XCTAssertEqual(finish(blob: nameRunsOff), .failed(.envelopeMalformed))

        blob[1] = Envelope.flagDeflate // claims compression although the body is as long as the original
        XCTAssertEqual(finish(blob: blob), .failed(.envelopeMalformed))

        // claims compression and a longer original: the body is not a DEFLATE stream
        var notDeflate = blob
        notDeflate[4] = 0x40 // original length 700 -> 16 444
        guard case .failed(let error) = finish(blob: notDeflate) else { return XCTFail("expected failure") }
        XCTAssertTrue([.decompressionFailed, .contentLengthMismatch, .contentChecksumMismatch].contains(error))
    }

    func testDecompressionBombIsStoppedAtTheDeclaredLength() {
        // 100 000 zero bytes deflate to ~100 bytes; the envelope claims the original is 20 000 bytes long.
        let bomb = Vectors.shared.inflate.first { $0.name.hasPrefix("single repeated byte") }!
        var blob: [UInt8] = [Envelope.version, Envelope.flagDeflate, 0, 0, 0x4E, 0x20]
        blob += [UInt8](repeating: 0, count: 32)
        blob += [0, 0]
        blob += hexBytes(bomb.deflatedHex)
        XCTAssertEqual(finish(blob: blob), .failed(.decompressionFailed))
    }

    func testSafeFileName() {
        func safe(_ name: String) -> String {
            ReceivedFile(name: name, mediaType: "", content: [], sha256: [0xAB, 0xCD, 0x01, 0x23, 0x45], wasCompressed: false).safeFileName
        }
        XCTAssertEqual(safe("notes.txt"), "notes.txt")
        XCTAssertEqual(safe(""), "agqr-abcd0123.bin")
        XCTAssertEqual(safe("..."), "agqr-abcd0123.bin")
        XCTAssertEqual(safe("../../etc/passwd"), "passwd")
        XCTAssertEqual(safe("..\\..\\boot.ini"), "boot.ini")
        XCTAssertEqual(safe("C:\\Users\\x\\evil.exe"), "evil.exe")
        XCTAssertEqual(safe(".hidden"), "hidden")
        XCTAssertEqual(safe("a\u{0}b\nc"), "abc")
        XCTAssertEqual(safe("photo\u{202E}gpj.exe"), "photogpj.exe")
        XCTAssertEqual(safe("ключ – 鍵 🔑.key"), "ключ – 鍵 🔑.key")
        XCTAssertEqual(safe(String(repeating: "x", count: 500)).unicodeScalars.count, 100)
        XCTAssertEqual(safe(String(repeating: "x", count: 500) + ".jpeg"), String(repeating: "x", count: 95) + ".jpeg")
        XCTAssertEqual(safe("/"), "agqr-abcd0123.bin")
    }

    func testNameThatIsNotUTF8FallsBackToTheDefault() throws {
        var blob = Envelope.build(content: Array("x".utf8), name: "abcd", mediaType: "te/xt")
        blob[39] = 0xFF
        blob[40] = 0xFE
        blob[45] = 0x07
        let file = try Envelope.parse(blob)
        XCTAssertEqual(file.name, "")
        XCTAssertEqual(file.mediaType, "")
        XCTAssertEqual(file.safeFileName, "agqr-2d711642.bin")
    }

    func testTextIsOnlyOfferedForValidUTF8() {
        func text(_ bytes: [UInt8]) -> String? {
            ReceivedFile(name: "", mediaType: "", content: bytes, sha256: [], wasCompressed: false).text
        }
        XCTAssertEqual(text(Array("héllo 🔑".utf8)), "héllo 🔑")
        XCTAssertEqual(text([]), "")
        XCTAssertNil(text([0xFF, 0xFE]))
        XCTAssertNil(text([0xC3]))
    }
}
