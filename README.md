# 100kb

Moves a file of 100 KB (and up to several MB) from any screen to an iPhone with nothing but light: no network, no cable, no
pairing. The screen shows an **animated QR code** that is never wider than 380 px; the iPhone films it, rebuilds the file and
checks its SHA-256.

One still QR code cannot do this: the largest one the standard allows holds 2,953 bytes. So the file is sent as a
stream of ordinary QR codes, about 12 a second. The stream is fountain-coded: any codes will do, in any order, so a missed
code costs a fraction of a second instead of a full round.

| part | what it is |
| --- | --- |
| [`sender/dist/agqr-sender.html`](sender/dist/agqr-sender.html) | The sender: one HTML file that works offline. Copy it to the air-gapped computer. |
| [`scanner/dist/agqr-scanner.html`](scanner/dist/agqr-scanner.html) | The scanner as a web page for Safari on the iPhone. Nothing to install: [how to open it](#use-the-scanner-page). |
| [`ios/AirGapQR.xcodeproj`](ios/AirGapQR.xcodeproj) | The scanner as an app, AirGap QR. |
| [`docs/PROTOCOL.md`](docs/PROTOCOL.md) | The format, complete enough to write another sender or receiver. |

## Send a file

1. Open the sender page in a browser: the file `agqr-sender.html`, or **Send** on <https://ba5eem.github.io/100kb/> once that is
   [switched on](#use-the-scanner-page). It starts by sending a built-in 100 KiB sample; if it says *Paused*, tap *Play*.
2. Choose a file, drop one on the page, or type some text.
3. Start the scanner on the iPhone, the page or the app. Fit the whole code between the marks, from at least 25 cm (10 inches)
   away, and hold still until the file is there.
4. Compare the SHA-256 on both screens if you want to be sure; the scanner has already checked it.

The page forgets the file when you close it, so save it first. The app keeps received files under **Received files**, and in the
Files app under *On My iPhone › AirGap QR*.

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

If the scanner struggles, choose Steady; that starts the transfer over. Dense needs a sharp, bright screen and a steady hand.

### What "380 px" means here

The limit is counted in CSS pixels, the unit web pages are laid out in, and includes the white margin the code needs. A
high-density screen draws a CSS pixel with four or nine physical ones, which makes the code sharper, not wider. If your
limit is meant in physical pixels, turn on *Fine tune › Count the 380 px in physical screen pixels*.

## Use the scanner page

The iPhone needs iOS 17 or later. The page has to come from an `https://` address, because Safari gives the camera to no other.
GitHub Pages does this free of charge for a public repository, and it can be switched on from the iPhone:

1. In Safari, sign in to GitHub and open <https://github.com/ba5eem/100kb/settings/pages>. Signed out, it is a 404.
2. Under *Build and deployment*, choose *Deploy from a branch*, then `main` and `/ (root)`, and save.
3. After a few minutes, both pages are at <https://ba5eem.github.io/100kb/>. With a free GitHub account, making the repository
   private takes them offline again.

Then open that address in Safari and tap **Scan**, and on the other screen **Send**. Apps that show web pages themselves often
have no camera for them.

The page also reads the code from a video, which helps where the camera is not available. A screen recording of the sender page
works too, so a single iPhone is enough to try it out. Record for at least twice the scan time that stands below the code. Once it
is open, the page needs no network.

## Install the app

**With a Mac.** Open `ios/AirGapQR.xcodeproj` in Xcode 15 or later. In the target's *Signing & Capabilities*, choose your team and
change the bundle identifier (`com.example.AirGapQR`) to one of your own. Connect the iPhone, select it, and run. A free Apple
ID is enough; the app then has to be installed again every 7 days.

**Without a Mac.** Every run of the *iOS app* workflow on GitHub builds the app and attaches it as `AirGapQR-unsigned-ipa`. iPhones only
run signed apps, so sign it with your own Apple ID using a sideloading tool such as Sideloadly or AltStore. The same 7 days
apply with a free Apple ID.

**Without any computer.** Apple has no free way to do this. Use the scanner page.

The app asks for the camera and for nothing else. It contains no networking code.

## What has been tested, and what has not

- The real sender page, filmed by a simulated camera (blur, noise, perspective, rolling shutter), is rebuilt byte for byte by the
  core of the app and by the scanner page.
- Safari itself, on a simulated iPhone with iOS 18, 26 and 27, receives the sample with the scanner page: from a stand-in for the
  camera, from recordings like those of the Camera app, and from the phone's recording of its own screen while that showed the
  sender page.
- Apple's own QR reader, which the app uses, reads every preset on macOS, and rebuilds the filmed transfers.
- The app itself receives the 100 KiB sample in the iOS Simulator, with a filmed transfer in place of the camera.
- **Not tested: a real iPhone pointed at a real screen.** Focus, zoom and exposure can only be judged there. *Details* on the page
  and the (i) button in the app show what the camera and the reader are doing.
- Not tested on an iPhone either: saving from the page through the share sheet, and choosing a video from the photo library. Try both
  once with the built-in sample before you rely on them.

## Development

```sh
npm ci
npm test                                   # both pages and the format
npm run build                              # writes the two pages, sender/dist and scanner/dist
swift test --package-path ios/AGQRKit      # the app's core; also runs on Linux
ruby tools/gen_xcodeproj.rb                # after adding or removing app files (gem install xcodeproj -v 1.28.1)
```

With Playwright, and a Python that has `tools/sim/requirements.txt` installed:

```sh
node tools/sim/check-sender.mjs            # width, pixel accuracy, timing and behaviour of the sender page
node tools/sim/check-scanner.mjs           # sender page → simulated camera or recording → scanner page
node tools/sim/e2e.mjs                     # sender page → simulated camera → the app's core
```

Four workflows run on GitHub: *CI* on Linux for every pull request, and *Vision*, *iOS app* and *Safari* on macOS when their files
change. They do nothing while the repository is private, where macOS minutes are dear; on a public one they are free. After making it
private, do not start an old run again: GitHub would treat it as public still, and count its minutes.
