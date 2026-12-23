// Temporary: which of Apple's QR readers work inside the iOS Simulator? Built for macOS (control) and for the Simulator.
import CoreImage
import CoreML
import CoreVideo
import Foundation
import Vision

struct Gray { let width: Int, height: Int; let luma: [UInt8] }

func pgm(_ path: String) -> Gray {
    let bytes = [UInt8](try! Data(contentsOf: URL(fileURLWithPath: path)))
    var index = 0
    func token() -> String {
        let start = index
        while bytes[index] > 0x20 { index += 1 }
        defer { index += 1 }
        return String(decoding: bytes[start..<index], as: UTF8.self)
    }
    _ = token()
    let width = Int(token())!, height = Int(token())!
    _ = token()
    return Gray(width: width, height: height, luma: Array(bytes[index...]))
}

func pixelBuffer(_ picture: Gray) -> CVPixelBuffer {
    var created: CVPixelBuffer?
    let attributes = [kCVPixelBufferIOSurfacePropertiesKey as String: [String: Any]()] as CFDictionary
    CVPixelBufferCreate(kCFAllocatorDefault, picture.width, picture.height, kCVPixelFormatType_420YpCbCr8BiPlanarFullRange, attributes, &created)
    let buffer = created!
    CVPixelBufferLockBaseAddress(buffer, [])
    let luma = CVPixelBufferGetBaseAddressOfPlane(buffer, 0)!, chroma = CVPixelBufferGetBaseAddressOfPlane(buffer, 1)!
    let stride = CVPixelBufferGetBytesPerRowOfPlane(buffer, 0)
    picture.luma.withUnsafeBytes { for row in 0..<picture.height { memcpy(luma + row * stride, $0.baseAddress! + row * picture.width, picture.width) } }
    memset(chroma, 128, CVPixelBufferGetBytesPerRowOfPlane(buffer, 1) * CVPixelBufferGetHeightOfPlane(buffer, 1))
    CVPixelBufferUnlockBaseAddress(buffer, [])
    return buffer
}

func cgImage(_ picture: Gray) -> CGImage {
    CGImage(width: picture.width, height: picture.height, bitsPerComponent: 8, bitsPerPixel: 8, bytesPerRow: picture.width,
            space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGBitmapInfo(rawValue: 0),
            provider: CGDataProvider(data: Data(picture.luma) as CFData)!, decode: nil, shouldInterpolate: false, intent: .defaultIntent)!
}

/// A small, plain QR code, 8 pixels a module, in the middle of a white camera frame.
func plainCode() -> Gray {
    let filter = CIFilter(name: "CIQRCodeGenerator")!
    filter.setValue(Data("HELLO SIMULATOR".utf8), forKey: "inputMessage")
    let code = filter.outputImage!.transformed(by: CGAffineTransform(scaleX: 8, y: 8))
    let canvas = CGRect(x: 0, y: 0, width: 1920, height: 1080)
    let page = code.transformed(by: CGAffineTransform(translationX: 860, y: 440)).composited(over: CIImage(color: .white).cropped(to: canvas)).cropped(to: canvas)
    var luma = [UInt8](repeating: 0, count: 1920 * 1080)
    CIContext(options: [.useSoftwareRenderer: true]).render(page, toBitmap: &luma, rowBytes: 1920, bounds: canvas, format: .L8, colorSpace: CGColorSpaceCreateDeviceGray())
    return Gray(width: 1920, height: 1080, luma: luma)
}

func milliseconds(_ body: () -> String) -> String {
    let start = DispatchTime.now().uptimeNanoseconds
    let text = body()
    return text + " (\((DispatchTime.now().uptimeNanoseconds - start) / 1_000_000) ms)"
}

var pictures: [(String, Gray)] = [("plain code", plainCode())]
for path in CommandLine.arguments.dropFirst() { pictures.append((URL(fileURLWithPath: path).lastPathComponent, pgm(path))) }

print("system:", ProcessInfo.processInfo.operatingSystemVersionString)
print("revisions:", Array(VNDetectBarcodesRequest.supportedRevisions), "current", VNDetectBarcodesRequest.currentRevision, "default", VNDetectBarcodesRequest.defaultRevision)
for (name, picture) in pictures {
    let buffer = pixelBuffer(picture), image = cgImage(picture)
    for revision in VNDetectBarcodesRequest.supportedRevisions {
        for cpuOnly in [false, true] {
            for (kind, handler) in [("pixel buffer", VNImageRequestHandler(cvPixelBuffer: buffer, orientation: .right, options: [:])),
                                    ("image", VNImageRequestHandler(cgImage: image, options: [:]))] {
                print(name, "| Vision revision \(revision)\(cpuOnly ? " CPU" : "") \(kind):", milliseconds {
                    let request = VNDetectBarcodesRequest()
                    request.revision = revision
                    request.symbologies = [.qr]
                    var stagesText = ""
                    do {
                        let stages = try request.supportedComputeStageDevices
                        stagesText = stages.map { "\($0.key.rawValue): \($0.value.count)" }.joined(separator: ", ")
                        if cpuOnly {
                            for (stage, devices) in stages {
                                if let cpu = devices.first(where: { if case .cpu = $0 { return true }; return false }) { request.setComputeDevice(cpu, for: stage) }
                            }
                        }
                    } catch { stagesText = "stages: \(error)" }
                    do {
                        try handler.perform([request])
                        let found = request.results ?? []
                        return "\(found.count) found, text lengths \(found.map { $0.payloadStringValue?.count ?? -1 }) [\(stagesText)]"
                    } catch { return "ERROR \(error) [\(stagesText)]" }
                })
            }
        }
    }
    for accuracy in [CIDetectorAccuracyHigh, CIDetectorAccuracyLow] {
        for software in [false, true] {
            print(name, "| Core Image \(accuracy)\(software ? " software" : ""):", milliseconds {
                guard let detector = CIDetector(ofType: CIDetectorTypeQRCode, context: CIContext(options: [.useSoftwareRenderer: software]), options: [CIDetectorAccuracy: accuracy]) else { return "no detector" }
                let found = detector.features(in: CIImage(cvPixelBuffer: buffer)).compactMap { $0 as? CIQRCodeFeature }
                return "\(found.count) found, text lengths \(found.map { $0.messageString?.count ?? -1 }), codeword bytes \(found.map { $0.symbolDescriptor?.errorCorrectedPayload.count ?? -1 })"
            })
        }
    }
}
