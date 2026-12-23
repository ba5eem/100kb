#if canImport(CoreVideo)
import CoreVideo

extension FramePlanes {
    /// Lends the planes of a camera frame to `body`, straight from the frame's memory. nil when it is not an 8-bit 4:2:0 frame with
    /// brightness in one plane and colour in the other, or cannot be read.
    public static func lend<Result>(_ pixelBuffer: CVPixelBuffer, to body: (FramePlanes) throws -> Result) rethrows -> Result? {
        let limited: Bool
        switch CVPixelBufferGetPixelFormatType(pixelBuffer) {
        case kCVPixelFormatType_420YpCbCr8BiPlanarFullRange: limited = false
        case kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange: limited = true
        default: return nil
        }
        guard CVPixelBufferLockBaseAddress(pixelBuffer, .readOnly) == kCVReturnSuccess else { return nil }
        defer { CVPixelBufferUnlockBaseAddress(pixelBuffer, .readOnly) }
        guard CVPixelBufferGetPlaneCount(pixelBuffer) == 2,
              let luma = CVPixelBufferGetBaseAddressOfPlane(pixelBuffer, 0),
              let chroma = CVPixelBufferGetBaseAddressOfPlane(pixelBuffer, 1) else { return nil }
        // Both planes say how large they are. The smaller answer counts, so that no row is read that is not there.
        let width = min(CVPixelBufferGetWidthOfPlane(pixelBuffer, 0), 2 * CVPixelBufferGetWidthOfPlane(pixelBuffer, 1))
        let height = min(CVPixelBufferGetHeightOfPlane(pixelBuffer, 0), 2 * CVPixelBufferGetHeightOfPlane(pixelBuffer, 1))
        let cb = UnsafePointer(chroma.assumingMemoryBound(to: UInt8.self))
        return try body(FramePlanes(
            y: UnsafePointer(luma.assumingMemoryBound(to: UInt8.self)), cb: cb, cr: cb + 1,
            width: width, height: height,
            stride: CVPixelBufferGetBytesPerRowOfPlane(pixelBuffer, 0),
            chromaStride: CVPixelBufferGetBytesPerRowOfPlane(pixelBuffer, 1), chromaStep: 2,
            coding: ColourCoding(bt601: usesBT601(pixelBuffer), limited: limited)
        ))
    }

    /// The camera writes on each frame which matrix it used. A frame that does not say is taken for BT.601, as in a JPEG photo.
    private static func usesBT601(_ pixelBuffer: CVPixelBuffer) -> Bool {
        guard let matrix = CVBufferCopyAttachment(pixelBuffer, kCVImageBufferYCbCrMatrixKey, nil) else { return true }
        return CFEqual(matrix, kCVImageBufferYCbCrMatrix_ITU_R_601_4)
    }
}
#endif
