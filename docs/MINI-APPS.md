# Using the 32 KB picture in mini-apps (Bitzy)

How to let Bitzy, the reader of [`ba5eem/mini-apps`](https://github.com/ba5eem/mini-apps), open a nano app from one Lux picture. Written
against its commit `6ca1683`. Nothing has been changed there yet.

## Why it is worth it

| kind of code | most it holds, packed | on a real iPhone |
| --- | --- | --- |
| QR code | 2,854 bytes | reads |
| colour code | 8,578 bytes | up to about 2.9 KB, some never read |
| dense code | 28.8 KB, in simulation | a game of about 2.5 KB, after a wait and not every time |
| moving code | 100,000 bytes | reads, but it moves, and it is not wanted for games |
| **Lux, size class 4** | **about 34,100 bytes** | **32,768 bytes in 1.6 seconds, in the Lux app** |

*Plus Arcade*, ten games in 56,707 bytes of HTML, packs to 17,355 bytes. Today it is too big for any still code there. It fits into **one still
Lux picture of the size class that a real iPhone has read**.

An app of 34 KB packed is about 110 KB of HTML at the arcade's rate. Bitzy's ceiling of 262,144 bytes unpacked is well above that.

## What has been tested, and what has not

| | |
| --- | --- |
| The iPhone app Lux reads 32 KB off a Mac's screen | yes, on a real iPhone, on 31 December 2026 |
| Step 1 below makes a picture of Plus Arcade, and the page comes back the same from a simulated photo of it | yes |
| `LuxCode.read` in step 3 gets the arcade's packed bytes out of a simulated photo | yes, compiled as Swift 6, on Linux |
| Any of this inside Bitzy, in Xcode or on a phone | **no** |
| On paper | **no.** Lux is for screens. Printed codes stay QR codes |

## The plan

It fits well, because Bitzy already unpacks plain bytes: `MiniApp(packed:)` takes exactly what the picture will hold, Brotli and two check bytes.
So a Lux picture is just one more way for those bytes to arrive, like the dense and the moving code.

Do steps 1 to 4 first. They need no new camera code, and end with something to try on the phone. Step 5 is the real thing.

### 1. Make the pictures: `tools/lux.js`

Copy six files into `tools/lux/` of mini-apps, and point their imports at each other. Run this beside both repositories:

```sh
mkdir -p mini-apps/tools/lux
cp 100kb/still/js/{lux,payload,tables}.js 100kb/still/sender/src/png.js 100kb/sender/src/core/{bytes,envelope}.js mini-apps/tools/lux/
perl -pi -e "s#'(\.\./)+sender/src/core/#'./#" mini-apps/tools/lux/{payload,png}.js
echo '{ "type": "module" }' > mini-apps/tools/lux/package.json
```

Then `mini-apps/tools/lux.js`:

```js
// Makes a Lux picture of a nano app: 380 x 380 pixels, up to 34,000 bytes packed. For screens only, never for paper.
//   node tools/lux.js apps/beam/arcade.html arcade-lux.png
const fs = require('fs'), path = require('path'), zlib = require('zlib'), { packBeam, read } = require('./pack');
const TYPE = 'application/x-bitzy', LARGEST_CLASS = 4; // class 4 is the size a real iPhone has read

(async () => {
  const { packPayload } = await import('./lux/payload.js'), { drawPicture, SIDE } = await import('./lux/lux.js');
  const { encodePng } = await import('./lux/png.js');
  const [page, out] = process.argv.slice(2);
  if (!page || !out) { console.error('Usage: node tools/lux.js <page.html> <out.png>'); process.exit(1); }
  const packed = read(packBeam(fs.readFileSync(page, 'utf8')).slice('miniapp:'.length)); // Brotli and its two check bytes
  const picture = packPayload({ content: new Uint8Array(packed), name: path.basename(page, '.html'), mime: TYPE });
  if (!picture.fits || picture.classIndex < LARGEST_CLASS) throw new Error(`Too big: ${packed.length} bytes packed.`);
  fs.writeFileSync(out, encodePng(drawPicture(picture.classIndex, picture.payload), SIDE, SIDE, rows => zlib.deflateSync(rows)));
  console.log(`${out}: ${packed.length} bytes packed, size class ${picture.classIndex}`);
})().catch(error => { console.error(error.message); process.exit(1); });
```

`node tools/lux.js apps/beam/arcade.html arcade-lux.png` should say `17355 bytes packed, size class 4`. There is no new npm package.

**Smaller is sturdier.** Up to about 17,000 bytes packed, the picture gets size class 5, which can stand far more blur. The arcade misses that by
about 330 bytes, so it is worth squeezing them out.

### 2. Add the reader to the Xcode project

1. Copy `100kb/still/` and `100kb/ios/AGQRKit/` to `mini-apps/reader/Packages/still/` and `mini-apps/reader/Packages/ios/AGQRKit/`. Keep these
   folder names: the first package looks for the second at `../ios/AGQRKit`. Of `still/`, only `Package.swift`, `core/` and `swift/` are needed.
2. In Xcode: *File*, *Add Package Dependencies*, *Add Local*, once for each of the two folders. Add the products `Lux` and `AGQRKit` to the target
   *MiniReader*.

They have to be local packages. The C code is always compiled with `-O3`, by a kind of flag that Xcode refuses in packages from a web address.

`CLAUDE.md` in mini-apps says *no outside packages*. This is your own code and a copy in the repository, but the rule should then say so.

### 3. Get the packed bytes out: `reader/MiniReader/LuxCode.swift`

```swift
import AGQRKit
import Foundation
import Lux

/// Reads a Lux picture from the pixels of a photo or screenshot, four bytes each: red, green, blue, spare.
nonisolated enum LuxCode {
    /// The type written into the picture by tools/lux.js. Anything else is somebody else's file, not a nano app.
    static let type = "application/x-bitzy"

    /// The packed bytes for `MiniApp(packed:)`, or nil when there is no Lux picture, or none that reads.
    static func read(rgba pixels: [UInt8], width: Int, height: Int) async -> Data? {
        await withCheckedContinuation { done in
            // There is one reader in the process, and it may only be used on its own queue.
            LuxReader.shared.queue.async {
                let scan = PictureScan()
                scan.begin()
                let seen = pixels.withUnsafeBytes {
                    scan.add(rgba: $0, width: width, height: height, stride: width * 4, isFirst: true, at: 0)
                }
                let report = scan.solve(isLast: true) ?? seen
                guard case .file(let file)? = report.ending, file.mediaType == type else {
                    return done.resume(returning: nil)
                }
                done.resume(returning: Data(file.content))
            }
        }
    }
}
```

The type says that the picture is meant for Bitzy. The test files of the Lux sender are pictures too, but no nano apps.

### 4. Try it with a saved picture

Copy [`ios/AirGapQR/Lux/PhotoPixels.swift`](../ios/AirGapQR/Lux/PhotoPixels.swift). It unpacks an image file without changing its colours. In
`ScanScreen`, where a chosen photo holds no QR code, look for a Lux picture before the dense code:

```swift
let pixels = await Task.detached { () -> (bytes: [UInt8], width: Int, height: Int)? in
    guard let photo = PhotoPixels(data) else { return nil }
    let row = photo.width * 4
    let bytes = photo.withBytes { all in
        (0..<photo.height).flatMap { all[($0 * photo.stride)..<($0 * photo.stride + row)] }
    }
    return (bytes, photo.width, photo.height)
}.value
if let pixels, let packed = await LuxCode.read(rgba: pixels.bytes, width: pixels.width, height: pixels.height) {
    open(.success(packed))
} else {
    // the dense code, as now
}
```

This piece has not been compiled. With Swift 6 and `MainActor` as the default, `PhotoPixels` will need `nonisolated` in front of `final class`.

Now show `arcade-lux.png` on the phone, take a screenshot, and choose it with the photo button: the arcade should open. That proves everything
except the camera.

### 5. Read it live

Bitzy's scanner is Apple's `DataScannerViewController`. It only notices QR codes, and its frames cannot be had. The reading in 1.6 seconds
came from a camera of its own, set up with care: 12 megapixels, 2x, no stabilisation, near focus, one step darker.

1. Copy from `ios/AirGapQR/`: `Lux/LuxCamera.swift`, `Lux/LuxScanner.swift`, `Capture/CaptureController.swift`, `Capture/CameraPreview.swift`,
   and the two small types they use: `PixelBufferBox` (in `Capture/FrameScanner.swift`) and `ScanClock` (in `Scanner/PhoneServices.swift`). They
   were written for Swift 5. If Swift 6 complains, put them into a local package of their own that stays in Swift 5 mode.
2. Make a `LuxView` for them after the model of `BeamView`, and show it in `ScanScreen.camera` the same way. Two cameras cannot run at once, so
   the scanner has to have stopped first. `BeamView` already does that by taking its place.
3. `LuxScanner` calls `onReport` after each photo. When `report.ending` is `.file(let file)`, check `file.mediaType` as in step 3 and hand
   `Data(file.content)` to `open(.success(…))`. Until then `report.signal`, 0 to 1, is the progress to show.
4. **How the camera notices a Lux picture.** Simplest: a button, like the one for dense codes. Better: a small QR code *beside* the picture that
   says "a Lux picture is here", like the marker in dense codes, on which `ScanScreen` changes to `LuxView`. Never put it on the picture. One QR code
   beside it does no harm.

`capturePhoto()` of the present scanner, which dense codes use, is worth a quick try before this step: hand its picture to `LuxCode.read`. Nobody
knows whether its photos are good enough.

### 6. Show it on the website

```html
<img src="arcade-lux.png" width="380" height="380" alt="Lux picture with Plus Arcade"
     style="width:380px;height:380px;max-width:none;image-rendering:pixelated;background:#fff;padding:24px;box-sizing:content-box">
```

- Never let the page shrink it. `max-width: 100%` on a narrow screen destroys it.
- PNG only. JPEG, or a host that recompresses pictures, destroys it as well.
- Leave plain white around it, also in dark mode.
- Tell people: full brightness, 100 % zoom, True Tone and Night Shift off.

Say that it is an experiment, as the page `/color/` does for the others, until it has opened on a phone in Bitzy.

## Tests for `reader/TESTING.md`

| | do | expect |
| --- | --- | --- |
| L1 | choose a screenshot of the arcade's picture | the arcade opens |
| L2 | choose a photo without any code | *No QR code in that photo*, as before |
| L3 | choose a screenshot of the Lux sender's own test file | no app opens |
| L4 | scan the arcade live from a Mac, 2x, 15 to 30 cm away | opens; note the seconds, the iPhone and the distance |
| L5 | the same ten times in a row | note how often it opens |
| L6 | the same from an external display, and from another phone | note both |
| L7 | scan an ordinary QR code after a Lux picture | opens as fast as before |

L5 matters most. One reading proves that it is possible, not that it is reliable. In mini-apps, some
colour codes opened at once and others of the same kind never did.

## Which code for which app

| packed size | use |
| --- | --- |
| up to 2,854 bytes | an ordinary QR code: it prints, and the iPhone's own Camera opens it |
| up to about 17,000 bytes | Lux, size class 5: the sturdiest |
| up to about 34,100 bytes | Lux, size class 4: the one that was read on 31 December |
| more | not yet. See [the research notes](RESEARCH.md) for 51 KB and up |

If Lux proves reliable in L5, it can take the place of the colour, the dense and the moving codes on the screen: one kind of code instead of three.
