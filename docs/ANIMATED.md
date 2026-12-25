# The earlier version: an animated QR code

Before the [still picture](../README.md) there was this: the screen plays a stream of ordinary QR codes, about 12 a second, and the
iPhone films them until it has the whole file. It takes longer and it moves, but it carries files of several MB and asks far less of
the camera. The picture is never wider than 380 px.

The stream is fountain-coded: any codes will do, in any order, so a missed code costs a fraction of a second instead of a full
round. [PROTOCOL.md](PROTOCOL.md) describes the format, completely enough to write another sender or receiver.

| part | what it is |
| --- | --- |
| [`sender/dist/agqr-sender.html`](../sender/dist/agqr-sender.html) | The sender: one HTML file that works offline. |
| [`scanner/dist/agqr-scanner.html`](../scanner/dist/agqr-scanner.html) | The scanner as a web page for Safari on the iPhone, iOS 17 or later. |
| [the app](../README.md#install-the-app) | Reads these codes too: *Read a moving code* in the menu at the top right. |

## Send a file

1. Open the sender page in a browser. It starts by sending a built-in 100 KiB sample; if it says *Paused*, tap *Play*.
2. Choose a file, drop one on the page, or type some text.
3. Start the scanner on the iPhone. Fit the whole code between the marks, from at least 25 cm (10 inches) away, and hold still until
   the file is there.

The scanner page also reads the codes from a video, which helps where the camera is not available. A screen recording of the sender page
works too. Record for at least twice the scan time that stands below the code.

## Speed

Times are for 100 KiB that does not compress, when every code is read. Text and the like is compressed first and takes less.

| preset | code on screen | codes per second | 100 KiB takes | largest file |
| --- | --- | --- | --- | --- |
| Steady | 372 px, large modules | 10 | 17 s | 2.5 MB |
| **Balanced** (default) | 375 px | 12 | 7 s | 5 MB |
| Fast | 375 px | 20 | 4 s | 5 MB |
| Dense | 370 px, very small modules | 12 | 3 s | 11.8 MB |

If the scanner struggles, choose Steady; that starts the transfer over. Dense needs a sharp, bright screen and a steady hand.

The 380 px are CSS pixels, the unit web pages are laid out in, and include the white margin that a QR code needs. *Fine tune › Count the
380 px in physical screen pixels* limits the code to physical ones.

## What has been tested, and what has not

- The sender page, filmed by a simulated camera (blur, noise, perspective, rolling shutter), is rebuilt byte for byte by the core of the
  app and by the scanner page.
- Safari itself, on a simulated iPhone with iOS 18, 26 and 27, receives the sample with the scanner page: from a stand-in for the camera,
  from recordings like those of the Camera app, and from the phone's recording of its own screen.
- Apple's own QR reader, which the app uses, reads every preset on macOS, and rebuilds the filmed transfers.
- The app receives the 100 KiB sample in the iOS Simulator, with a filmed transfer in place of the camera.
- **Not tested: a real iPhone pointed at a real screen.**

## Checks

```sh
swift test --package-path ios/AGQRKit      # the app's core for these codes; also runs on Linux
node tools/sim/check-sender.mjs            # width, pixel accuracy, timing and behaviour of the sender page
node tools/sim/check-scanner.mjs           # sender page → simulated camera or recording → scanner page
node tools/sim/e2e.mjs                     # sender page → simulated camera → the app's core
```

The last three need Playwright, and a Python that has `tools/sim/requirements.txt` installed.
