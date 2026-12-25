import Foundation
import XCTest

@testable import AGQRKit

/// testvectors/agqr-v1.json, written by the JavaScript reference implementation (tools/gen-vectors.mjs).
struct Vectors: Decodable {
    struct Primitives: Decodable {
        struct CRCCase: Decodable {
            let hex: String
            let crc32: UInt32
        }

        struct SHACase: Decodable {
            let hex: String
            let sha256: String
        }

        struct DigitsCase: Decodable {
            let hex: String
            let digits: String
        }

        struct CoefficientCase: Decodable {
            let seq: UInt32
            let blockCount: Int
            let words: [UInt32]?
            let wordCount: Int?
            let firstWords: [UInt32]?
            let wordsCrc32: UInt32?
        }

        struct GeometryCase: Decodable {
            let version: Int
            let capacityDigits: Int
            let frameBytes: Int
            let blockSize: Int
            let modules: Int
        }

        struct Mix32Case: Decodable {
            let x: UInt32
            let y: UInt32
        }

        struct NameCase: Decodable {
            let nameHex: String
            let safeHex: String?
        }

        struct Limits: Decodable {
            let maxBlocks: Int
            let minBlobLength: Int
            let maxBlobLength: Int
            let maxContentLength: Int
            let maxDigits: Int
            let maxNameScalars: Int
            let switchAfterForeignFrames: Int
            let seenLimit: Int
        }

        let crc32: [CRCCase]
        let sha256: [SHACase]
        let digits: [DigitsCase]
        let invalidDigits: [String]
        let mix32: [Mix32Case]
        let coefficients: [CoefficientCase]
        let geometry: [GeometryCase]
        let names: [NameCase]
        let limits: Limits
    }

    struct FrameInspectionCase: Decodable {
        let name: String
        let digits: String
        let kind: String
        let version: UInt8?
        let blobLength: Int?
        let blockSize: Int?
        let blockCount: Int?
        let seq: UInt32?
    }

    struct RejectedEnvelopeCase: Decodable {
        let name: String
        let blobHex: String
        let error: String
    }

    struct ScriptStep: Decodable {
        let text: String?
        let transfer: Int?
        let seq: UInt32?
        /// Start over instead of scanning something; no answer to compare.
        let reset: Bool?
        let expect: String?
        let version: UInt8?
        let rank: Int?
        let sessionId: UInt32?
    }

    struct InflateCase: Decodable {
        let name: String
        let deflatedHex: String
        let length: Int
        let sha256: String
    }

    struct Transfer: Decodable {
        struct Content: Decodable {
            let kind: String
            let text: String?
            let hex: String?
            let seed: UInt32?
            let length: Int?
            let count: Int?
        }

        struct FrameCase: Decodable {
            let seq: UInt32
            let digits: String?
            let digitsLength: Int?
            let digitsPrefix: String?
            let digitsCrc32: UInt32?
        }

        let name: String
        let content: Content
        let contentLength: Int
        let contentSha256: String
        let fileName: String
        let mediaType: String
        let version: Int
        let compressed: Bool
        let deflatedHex: String?
        let blobLength: Int
        let blobSha256: String
        let sessionId: UInt32
        let blockSize: Int
        let blockCount: Int
        let frames: [FrameCase]

        var contentBytes: [UInt8] {
            switch content.kind {
            case "utf8": return Array((content.text ?? "").utf8)
            case "utf8-repeat": return Array(String(repeating: content.text ?? "", count: content.count ?? 0).utf8)
            case "hex": return hexBytes(content.hex ?? "")
            case "lcg": return lcgBytes(seed: content.seed ?? 0, length: content.length ?? 0)
            default: fatalError("unknown content kind \(content.kind)")
            }
        }

        var blob: [UInt8] {
            Envelope.build(content: contentBytes, name: fileName, mediaType: mediaType, deflated: deflatedHex.map(hexBytes))
        }
    }

    struct NumericSegmentCase: Decodable {
        let version: Int
        let digits: String
        let codewordsHex: String
    }

    let primitives: Primitives
    let inflate: [InflateCase]
    let frameInspection: [FrameInspectionCase]
    let rejectedEnvelopes: [RejectedEnvelopeCase]
    let transfers: [Transfer]
    let sessionScript: [ScriptStep]
    let qrNumericSegments: [NumericSegmentCase]

    static let shared: Vectors = {
        // .../ios/AGQRKit/Tests/AGQRKitTests/Vectors.swift -> repository root
        var url = URL(fileURLWithPath: #filePath)
        for _ in 0..<5 {
            url.deleteLastPathComponent()
        }
        url.appendPathComponent("testvectors/agqr-v1.json")
        do {
            return try JSONDecoder().decode(Vectors.self, from: Data(contentsOf: url))
        } catch {
            fatalError("cannot load \(url.path): \(error)")
        }
    }()
}

func hexBytes(_ hex: String) -> [UInt8] {
    let digits = Array(hex.utf8)
    precondition(digits.count % 2 == 0, "odd-length hex string")
    func nibble(_ c: UInt8) -> UInt8 {
        switch c {
        case 0x30...0x39: return c - 0x30
        case 0x61...0x66: return c - 0x61 + 10
        case 0x41...0x46: return c - 0x41 + 10
        default: fatalError("bad hex digit")
        }
    }
    return stride(from: 0, to: digits.count, by: 2).map { nibble(digits[$0]) << 4 | nibble(digits[$0 + 1]) }
}

/// The deterministic filler used by the vector generator: a 32-bit LCG, one output byte per step.
func lcgBytes(seed: UInt32, length: Int) -> [UInt8] {
    var x = seed
    var out = [UInt8]()
    out.reserveCapacity(length)
    for _ in 0..<length {
        x = x &* 1_664_525 &+ 1_013_904_223
        out.append(UInt8(truncatingIfNeeded: x >> 24))
    }
    return out
}

/// A small deterministic random source for the tests (never used by the protocol itself).
struct TestRandom {
    private var state: UInt64

    init(seed: UInt64) {
        state = seed &+ 0x9E37_79B9_7F4A_7C15
    }

    mutating func next() -> UInt64 {
        state = state &+ 0x9E37_79B9_7F4A_7C15
        var z = state
        z = (z ^ (z >> 30)) &* 0xBF58_476D_1CE4_E5B9
        z = (z ^ (z >> 27)) &* 0x94D0_49BB_1331_11EB
        return z ^ (z >> 31)
    }

    mutating func below(_ bound: Int) -> Int {
        Int(next() % UInt64(bound))
    }

    mutating func chance(_ probability: Double) -> Bool {
        Double(next() >> 11) / Double(1 << 53) < probability
    }

    mutating func bytes(_ count: Int) -> [UInt8] {
        (0..<count).map { _ in UInt8(truncatingIfNeeded: next()) }
    }
}
