import AGQRKit
import Foundation

// agqr: a command-line front end to AGQRKit, used by the end-to-end tests to run the exact decoder
// the iPhone app runs against QR codes that were rendered by the real sender page.
//
//   agqr decode [--out DIR]
//       Reads the text of one scanned QR code per line on standard input (any order, repeats, junk),
//       writes the received file into DIR (default: current directory) and prints a JSON summary.
//       Exit status 0 = complete, 1 = input ended before the transfer completed, 3 = transfer corrupt.
//
//   agqr encode FILE --version V --count N [--start S] [--name NAME] [--type MEDIATYPE]
//       Prints N frames (one digit string per line), starting at frame number S (default 0).
//
//   agqr geometry --version V
//       Prints the frame sizes that follow from a QR version.

func fail(_ message: String, code: Int32 = 2) -> Never {
    FileHandle.standardError.write(Data(("agqr: " + message + "\n").utf8))
    exit(code)
}

func printJSON(_ object: [String: Any]) {
    guard let data = try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys]) else {
        fail("could not serialise the summary")
    }
    FileHandle.standardOutput.write(data)
    FileHandle.standardOutput.write(Data("\n".utf8))
}

struct Options {
    var positional: [String] = []
    var named: [String: String] = [:]

    init(_ arguments: [String]) {
        var index = 0
        while index < arguments.count {
            let argument = arguments[index]
            if argument.hasPrefix("--") {
                guard index + 1 < arguments.count else { fail("missing value for \(argument)") }
                named[String(argument.dropFirst(2))] = arguments[index + 1]
                index += 2
            } else {
                positional.append(argument)
                index += 1
            }
        }
    }

    func integer(_ name: String, default fallback: Int? = nil) -> Int {
        guard let text = named[name] else {
            guard let fallback else { fail("--\(name) is required") }
            return fallback
        }
        guard let value = Int(text) else { fail("--\(name) must be an integer") }
        return value
    }
}

func decode(_ options: Options) -> Never {
    let outputDirectory = URL(fileURLWithPath: options.named["out"] ?? ".", isDirectory: true)
    let session = TransferSession()
    var linesRead = 0
    while let line = readLine(strippingNewline: true) {
        linesRead += 1
        switch session.ingest(line) {
        case .completed(let file):
            let destination = outputDirectory.appendingPathComponent(file.safeFileName)
            do {
                try FileManager.default.createDirectory(at: outputDirectory, withIntermediateDirectories: true)
                try Data(file.content).write(to: destination)
            } catch {
                fail("could not write \(destination.path): \(error)")
            }
            let progress = session.progress
            printJSON([
                "status": "complete",
                "name": file.name,
                "mediaType": file.mediaType,
                "bytes": file.content.count,
                "sha256": file.sha256.hexString,
                "compressed": file.wasCompressed,
                "path": destination.path,
                "linesRead": linesRead,
                "blockCount": progress?.blockCount ?? 0,
                "blockSize": progress?.blockSize ?? 0,
                "framesUsed": session.statistics.accepted + session.statistics.redundant,
                "redundant": session.statistics.redundant,
                "duplicate": session.statistics.duplicate,
                "ignored": session.statistics.ignored,
            ])
            exit(0)
        case .failed(let error):
            printJSON(["status": "failed", "error": error.description, "linesRead": linesRead])
            exit(3)
        default:
            continue
        }
    }
    let progress = session.progress
    printJSON([
        "status": "incomplete",
        "linesRead": linesRead,
        "rank": progress?.rank ?? 0,
        "blockCount": progress?.blockCount ?? 0,
        "ignored": session.statistics.ignored,
        "duplicate": session.statistics.duplicate,
    ])
    exit(1)
}

func encode(_ options: Options) -> Never {
    guard let path = options.positional.first else { fail("encode needs a file") }
    let url = URL(fileURLWithPath: path)
    guard let content = try? Data(contentsOf: url) else { fail("cannot read \(path)") }
    let version = options.integer("version")
    let count = options.integer("count")
    let start = options.integer("start", default: 0)
    guard count >= 0, start >= 0, start + count <= Int(UInt32.max) else { fail("frame range out of bounds") }
    let blob = Envelope.build(
        content: [UInt8](content),
        name: options.named["name"] ?? url.lastPathComponent,
        mediaType: options.named["type"] ?? "application/octet-stream"
    )
    guard let transmission = Transmission(blob: blob, version: version) else {
        fail("QR version \(version) cannot carry this file (too small a code, or more than \(Frame.maxBlockCount) blocks)")
    }
    var output = ""
    for sequence in start..<(start + count) {
        output += transmission.digits(sequence: UInt32(sequence))
        output += "\n"
    }
    FileHandle.standardOutput.write(Data(output.utf8))
    exit(0)
}

func geometry(_ options: Options) -> Never {
    let version = options.integer("version")
    guard let capacity = QRGeometry.numericCapacity(version: version),
          let frameLength = QRGeometry.frameLength(version: version) else {
        fail("QR version must be 1...40")
    }
    printJSON([
        "version": version,
        "capacityDigits": capacity,
        "frameBytes": frameLength,
        "blockSize": max(0, frameLength - Frame.overhead),
        "modules": QRGeometry.modulesPerSide(version: version) + 2 * QRGeometry.quietZoneModules,
    ])
    exit(0)
}

let arguments = Array(CommandLine.arguments.dropFirst())
guard let command = arguments.first else {
    fail("usage: agqr decode [--out DIR] | agqr encode FILE --version V --count N [--start S] | agqr geometry --version V")
}
let options = Options(Array(arguments.dropFirst()))
switch command {
case "decode": decode(options)
case "encode": encode(options)
case "geometry": geometry(options)
default: fail("unknown command \(command)")
}
