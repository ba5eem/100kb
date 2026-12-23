import CoreGraphics
import Foundation
import ImageIO

/// A photo or screenshot, unpacked: 8 bits each of red, green, blue and one more byte.
///
/// The values stay what they are in the file, without conversion to another colour space: that would cut off some colours of a photo. The
/// picture may lie on its side or on its head, because the reader does not mind.
final class PhotoPixels {
    let width: Int
    let height: Int
    let stride: Int
    private let context: CGContext

    /// The 48 megapixels of an iPhone photo fit; anything larger is unpacked at this size, to save memory.
    private static let longestSide = 8064

    /// nil when the file is no picture, or a damaged one.
    init?(_ file: Data) {
        guard let source = CGImageSourceCreateWithData(file as CFData, [kCGImageSourceShouldCache: false] as CFDictionary),
              let image = PhotoPixels.image(from: source),
              let context = PhotoPixels.context(for: image) else { return nil }
        context.interpolationQuality = .none
        context.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
        guard context.data != nil else { return nil }
        width = image.width
        height = image.height
        stride = context.bytesPerRow
        self.context = context
    }

    /// Lends the pixels to `body`, the upper row first.
    func withBytes<Result>(_ body: (UnsafeRawBufferPointer) -> Result) -> Result {
        let bytes = UnsafeRawBufferPointer(start: context.data, count: context.data == nil ? 0 : stride * height)
        // The memory belongs to the context.
        return withExtendedLifetime(context) { body(bytes) }
    }

    private static func image(from source: CGImageSource) -> CGImage? {
        let index = CGImageSourceGetPrimaryImageIndex(source)
        let properties = CGImageSourceCopyPropertiesAtIndex(source, index, nil) as? [CFString: Any]
        let size = [kCGImagePropertyPixelWidth, kCGImagePropertyPixelHeight].compactMap { properties?[$0] as? Int }
        if let longest = size.max(), longest > longestSide {
            let options: [CFString: Any] = [
                kCGImageSourceCreateThumbnailFromImageAlways: true,
                kCGImageSourceThumbnailMaxPixelSize: longestSide
            ]
            return CGImageSourceCreateThumbnailAtIndex(source, index, options as CFDictionary)
        }
        return CGImageSourceCreateImageAtIndex(source, index, [kCGImageSourceShouldCache: false] as CFDictionary)
    }

    /// Memory for the picture in its own colour space. Pictures in grey or for print get the one of the iPhone's screen.
    private static func context(for image: CGImage) -> CGContext? {
        let spaces = [image.colorSpace, CGColorSpace(name: CGColorSpace.displayP3), CGColorSpace(name: CGColorSpace.sRGB)]
        for case let space? in spaces where space.model == .rgb {
            let context = CGContext(
                data: nil, width: image.width, height: image.height, bitsPerComponent: 8, bytesPerRow: 0, space: space,
                bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue
            )
            if let context { return context }
        }
        return nil
    }
}
