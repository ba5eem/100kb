# 100kb

Moves a file of 100 KB (and up to several MB) from any screen to an iPhone with nothing but light: no network, no cable, no
pairing. The computer shows an **animated QR code** that is never wider than 380 px; the iPhone app films it, rebuilds the file
and checks its SHA-256.

One still QR code cannot do this: the largest one the standard allows holds 2,953 bytes. So the file is sent as a
stream of ordinary QR codes, about 12 a second. The stream is fountain-coded: any codes will do, in any order, so a missed
code costs a fraction of a second instead of a full round.

| part | what it is |
| --- | --- |
| [`sender/dist/agqr-sender.html`](sender/dist/agqr-sender.html) | The sender: one HTML file that works offline. Copy it to the air-gapped computer. |
| [`ios/AirGapQR.xcodeproj`](ios/AirGapQR.xcodeproj) | The scanner app, AirGap QR. iPhone, iOS 17 or later. |
| [`docs/PROTOCOL.md`](docs/PROTOCOL.md) | The format, complete enough to write another sender or receiver. |

## Send a file

1. Open `agqr-sender.html` in a browser. It starts by sending a built-in 100 KiB sample.
2. Choose a file, drop one on the page, or type some text.
3. Open AirGap QR on the iPhone, fit the code between the marks, and hold still until the file is there.
4. Compare the SHA-256 on both screens if you want to be sure; the app has already checked it.

The app keeps received files under **Received files**, and in the Files app under *On My iPhone › AirGap QR*.

The built-in sample has the SHA-256
`a1a6877913a6d079a573252cc2e08ef282587c0a91c83f32f124024bf9ab3816`.

### Speed

Times are for 100 KiB that does not compress, when every code is read. Text and the like is compressed first and takes less.

| preset | code on screen | codes per second | 100 KiB takes | largest file |
| --- | --- | --- | --- | --- |
| Steady | 372 px, large modules | 10 | 17 s | 2.5 MB |
| **Balanced** (default) | 375 px | 12 | 7 s | 5 MB |
| Fast | 375 px | 20 | 4 s | 5 MB |
| Dense | 370 px, very small modules | 12 | 3 s | 11.8 MB |

If the app struggles, choose Steady. Dense needs a sharp, bright screen and a steady hand.

### What "380 px" means here

The limit is counted in CSS pixels, the unit web pages are laid out in, and includes the white margin the code needs. A
high-density screen draws a CSS pixel with four or nine physical ones, which makes the code sharper, not wider. If your
limit is meant in physical pixels, turn on *Fine tune › Count the 380 px in physical screen pixels*.

## Install the app

**With a Mac.** Open `ios/AirGapQR.xcodeproj` in Xcode 15 or later. In the target's *Signing & Capabilities*, choose your team and
change the bundle identifier (`com.example.AirGapQR`) to one of your own. Connect the iPhone, select it, and run. A free Apple
ID is enough; the app then has to be installed again every 7 days.

**Without a Mac.** Every run of the *iOS app* workflow on GitHub builds the app and attaches it as `AirGapQR-unsigned-ipa`. iPhones only
run signed apps, so sign it with your own Apple ID using a sideloading tool such as Sideloadly or AltStore. The same 7 days
apply with a free Apple ID.

The app asks for the camera and for nothing else. It contains no networking code.

## What has been tested, and what has not

- The real page, filmed by a simulated camera (blur, noise, perspective, rolling shutter), is rebuilt byte for byte.
- Apple's own QR reader reads every preset on macOS, and rebuilds the filmed transfers.
- The app itself receives the 100 KiB sample in the iOS Simulator, with a filmed transfer in place of the camera.
- **Not tested: a real iPhone pointed at a real screen.** Focus, zoom and exposure can only be judged there. The (i) button in the
  app shows what the camera and the reader are doing.

## Development

```sh
npm ci
npm test                                   # sender and format
npm run build                              # writes sender/dist/agqr-sender.html
swift test --package-path ios/AGQRKit      # the app's core; also runs on Linux
ruby tools/gen_xcodeproj.rb                # after adding or removing app files (gem install xcodeproj -v 1.28.1)
```

With Playwright, and a Python that has `tools/sim/requirements.txt` installed:

```sh
node tools/sim/check-sender.mjs            # width, pixel accuracy, timing and behaviour of the page
node tools/sim/e2e.mjs                     # page → simulated camera → Swift decoder
```

Three workflows run on GitHub: *CI* on Linux for every pull request, and *Vision* and *iOS app* on macOS when their files change.
On a private repository macOS minutes cost about ten times as much as Linux ones; one run of both comes to roughly
half a dollar to a dollar.
