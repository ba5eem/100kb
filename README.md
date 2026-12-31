# 100kb

**A whole file in one still picture of 380 × 380 pixels.** A screen shows the picture, an iPhone reads it: no network, no cable, no
pairing, and nothing moves.

| | |
| --- | --- |
| **32 KB** | **Works.** A real iPhone read 32,768 random bytes off a Mac's screen in 1.6 seconds, on 31 December 2026. |
| 51, 68 and 85 KB | Not tried on a real iPhone yet. |
| 100 KB | The goal. Works from screenshots and in simulation. A real iPhone has **not** read it off a screen yet. |

The work is paused here. **[Where it stands and how to go on](docs/RESEARCH.md)** · [Using it in mini-apps](docs/MINI-APPS.md)

<img src="still/example.png" width="380" height="380" alt="A square of fine coloured noise with a mark in each corner">

This one is the goal: it holds a file of 102,400 random bytes. Random bytes cannot be compressed, so it is all there, in the light of 144,400 pixels.

No QR code can do this: the largest one holds 2,953 bytes. So this is not a QR code, and only the scanner in this repository can read it. The
format is called Lux. It treats the screen and the camera the way a modem treats a telephone line:

- **Every pixel carries nine bits**: one of eight steps of light in each of red, green and blue.
- **The reader measures the camera first.** A camera smears neighbouring pixels into each other and mixes their colours. The reader knows
  3,905 of the pixels in advance, learns from them what this camera makes of this screen, and undoes it.
- **No pixel has to be seen clearly.** For each one the reader works out how likely every colour is, from the sum of several photos of the
  same picture if one is not enough.
- **A third of the bits are there to repair the others.** The full picture comes out complete, bit for bit, as soon as about six and a half
  of the nine bits per pixel have arrived. The scanner then checks the SHA-256 of the file.
- **Repairing and measuring take turns.** In a photo that is out of focus, every pixel has run into its neighbours. Whatever the repair
  finds out about some pixels tells the reader what they have smeared into the others, so the next measurement is sharper, and the next
  repair gets further.

| part | what it is |
| --- | --- |
| [`still/sender/dist/lux-sender.html`](still/sender/dist/lux-sender.html) | The sender: one HTML file that works offline. Copy it to the air-gapped computer. |
| [`still/scanner/dist/lux-scanner.html`](still/scanner/dist/lux-scanner.html) | The scanner as a web page for Safari on the iPhone. Nothing to install: [how to open it](#use-the-scanner-page). |
| [`ios/AirGapQR.xcodeproj`](ios/AirGapQR.xcodeproj) | The scanner as an app, Lux. |
| [`still/FORMAT.md`](still/FORMAT.md) | The format, complete enough to write another sender or reader. |
| [`docs/RESEARCH.md`](docs/RESEARCH.md) | What works, what does not, and the next steps. **Start here to continue.** |
| [`docs/MINI-APPS.md`](docs/MINI-APPS.md) | How the mini-apps project can use the 32 KB size. |
| [`docs/ANIMATED.md`](docs/ANIMATED.md) | The earlier version, an animated QR code. Slower, and it asks less of the camera. |

## Try it with only an iPhone

1. Switch the pages on once, as described [below](#use-the-scanner-page). Then open <https://ba5eem.github.io/100kb/> in Safari and tap
   **Send**. The picture that appears holds a test file of 100 KiB.
2. Take a screenshot of it. If the screenshot then fills the screen, tap the tick at the top and choose *Save to Photos*.
3. Go back, tap **Scan**, then *Choose a photo*, and pick the screenshot.

The picture above works too.

## Send a file from another screen

With files up to 34,000 bytes after compression this has worked with a real iPhone. For a first try, tap *Test file, 32 KB*: the page opens with
the 100 KB one.

1. Open the sender page on that screen: the file `lux-sender.html`, or **Send** on <https://ba5eem.github.io/100kb/> once that is
   [switched on](#use-the-scanner-page). Choose a file, drop one on the page, or type some text.
2. Set the screen to full brightness and the browser zoom to 100 %. Turn off night modes: they take the blue out of the picture.
3. Wipe the lens of the iPhone and start the scanner. Hold the iPhone straight over the picture, about 30 cm (12 inches) away, and come
   closer slowly, until the picture nearly fills the square or stops getting sharper. Hold still until the signal is complete.
4. Compare the SHA-256 on both screens if you want to be sure; the scanner has already checked it.

The test file has the SHA-256 `a1a6877913a6d079a573252cc2e08ef282587c0a91c83f32f124024bf9ab3816`.

If the signal does not get there, send less: *Test file, 32 KB* needs a third of the signal. The scanner says what else can help.

### How much fits

By the format, at most 102,400 bytes, whatever they are. Read off a screen by a real iPhone so far: the size of 34,000 bytes. Text and the like is compressed first, so more of it fits. The less there is, the easier the
picture is to read, because the sender then uses fewer steps of light or more bits that repair the others:

| compressed content up to | bits per pixel that have to arrive, at the least |
| --- | --- |
| 102,400 bytes | 6 |
| 85,300 bytes | 5 |
| 68,200 bytes | 4 |
| 51,100 bytes | 3 |
| 34,000 bytes | 2 |
| 16,900 bytes | 1 |

### Which iPhone, and which screen

What counts is how many camera pixels fall on each pixel of the picture. For a full picture it should be five or more; the scanner says when
to come closer. The figures below come from the data of the lenses and screens, not from trials:

- An iPhone 15, 16, 17 or Air can come close enough even when a phone shows the picture. The Pro models, from the 14 Pro on, have to stay a
  little farther away, about 20 cm (8 inches), and do better with a tablet or a computer screen.
- Any other iPhone 11 to 14 has fewer camera pixels. It needs larger pixels on the screen, like those of an ordinary 24-inch monitor, or less
  data.

### What "380 px" means here

The picture has 380 × 380 pixels, and the sender shows it at most 380 CSS pixels wide, the unit web pages are laid out in. A high-density
screen can draw each of these pixels with four or nine physical ones; the picture does not carry more because of that.

## Use the scanner page

The iPhone needs iOS 16.4 or later. For the camera, the page has to come from an `https://` address, because Safari gives the camera to no
other. GitHub Pages does this free of charge for a public repository, and it can be switched on from the iPhone. It shows what is in the branch
`main`, so a pull request with the pages has to be merged first.

1. In Safari, sign in to GitHub and open <https://github.com/ba5eem/100kb/settings/pages>. Signed out, it is a 404.
2. Under *Build and deployment*, choose *Deploy from a branch*, then `main` and `/ (root)`, and save.
3. After a few minutes, the pages are at <https://ba5eem.github.io/100kb/>. With a free GitHub account, making the repository private takes
   them offline again.

Then open that address in Safari and tap **Scan**, and on the other screen **Send**. Apps that show web pages themselves often have no
camera for them; photos and screenshots work there too. Once it is open, the page needs no network.

## Install the app

The app needs iOS 17 or later.

**With a Mac.** Open `ios/AirGapQR.xcodeproj` in Xcode 15 or later. In the *Signing & Capabilities* of the target *AirGapQR*, choose your team
and change the bundle identifier (`com.example.AirGapQR`) to one of your own. Connect the iPhone, select it, and run. A free Apple
ID is enough; the app then has to be installed again every 7 days.

**Without a Mac, but with a computer.** Every run of the *iOS app* workflow on GitHub builds the app and attaches it as
`AirGapQR-unsigned-ipa`, for those who are signed in, and for 30 days. After that, start a new run: *Actions*, *iOS app*, *Run workflow*.
iPhones only run signed apps, so sign it with your own Apple ID using a sideloading tool such as Sideloadly or AltStore. The same 7 days apply
with a free Apple ID.

**Without any computer.** Apple has no free way to do this. Use the scanner page.

The app asks for the camera and for nothing else. It contains no networking code.

## What has been tested, and what has not

**On a real iPhone, once:** the app read the 32 KB test file off a Mac's screen in 1.6 seconds, and did not read the 100 KB one. The reason is
not known yet, see [the research notes](docs/RESEARCH.md). The scanner page has not been tried with a real camera.

Everything else is software against software:

- **Screenshots are read** bit for bit at every pixel density, also in Apple's Safari on simulated iPhones with iOS 18, 26 and 27: the
  workflow *Safari, still picture* does that on GitHub's Macs whenever the pages change.
- **Simulated photos are read** by the scanner page, and by the reader of the app in its tests on Linux. The app itself is built with Xcode
  by the workflow *iOS app*, which has it read a filmed picture in the iOS Simulator: there, on an iPhone 17 Pro with iOS 26, all 100 KiB
  were complete 18 to 30 seconds after the launch. Then a test taps its way through the app, on a large iPhone and on the smallest,
  and gives it a screenshot and photos from the photo library. The simulated camera has a lens that blurs, a sensor with a colour mosaic
  and noise, a hand that is never quite straight, and the processing of a phone. This is what the full 100 KB took:

  | what the simulated camera does | camera pixels per pixel of the picture | photos needed |
  | --- | --- | --- |
  | an iPhone 15 or later at 2x, in front of a computer or a tablet | 4.6 to 6.5 | 1 |
  | an older iPhone, in front of a 24-inch monitor | 5.5 | 1 |
  | in front of the screen of another phone | 5 | 1 |
  | in front of a screen that flickers: bands that are 30% brighter or darker than the rest | 4.6 | 1 or 2 |
  | a lamp is reflected in the screen, in its middle three times as bright as white | 4.6 | 2 |
  | overexposed, in front of a 24-inch monitor: white is cut off | 4.6 | 3 to 5 |
  | held at an angle: turned by 45 degrees, and tilted by 20 | 4.6 | 2 or 3 |
  | out of focus: every point of the screen becomes a disc 1.8 to 2 pixels of the picture wide | 4.6 to 5 | 1 |
  | it loses as much colour as iPhones did in videos of other colourful codes | 5.2 | 2 |
  | the same, and out of focus as well, by a disc 1.3 pixels of the picture wide | 5.2 | 3 |
  | the same, by a disc 1.7 pixels wide | 5.2 | 8 |
  | it loses as much colour as iPhones did in photos of such codes | 6.6 | 2 or 3 |

  These are frames of the live camera. Photos from the library have lost a little to JPEG: at 4.6 pixels it took two. And there is an end
  to it: with the loss of colour of videos and a disc two pixels wide together, twelve photos were not enough.

- **A real camera can still be worse** than all of these. Then less data helps most, see above. And a scan that does not get there can
  teach the reader: *Save test pictures* in the scanner saves what the camera has seen, and
  [`still/sim/measure.py`](still/sim/measure.py) shows how much of the picture arrived in it, and what other settings would make of it.

## Development

The page builds and the JavaScript tests need Node 22. The reader is written in C and compiled twice: into the app, and with clang and lld 18
into the WebAssembly file that the page uses, which is committed.

```sh
npm ci
npm test                                      # both formats, both senders, both scanners, without a browser
npm run build                                 # rebuilds the four pages; their dist files are committed
swift test --package-path still               # the reader and the logic of the app around it; also runs on Linux
```

Whole transfers need Playwright, and a Python that has `still/sim/requirements.txt` installed, named by `AGQR_PYTHON`:

```sh
node still/sender/test/check-page.mjs         # the picture, pixel by pixel, on many windows and screens
node still/scanner/test/check-camera.mjs      # simulated camera → scanner page; check-photos, check-page and others are beside it
```

To see what a camera makes of a picture:

```sh
node still/sim/draw.mjs --test-file picture                             # picture.png, and picture.bin with what is in it
python3 still/sim/shoot.py picture.png photos --preset film --shots 5   # photographs it
node still/sim/read-shots.mjs photos picture.bin                        # reads the photos
```

`--preset quad --defocus 4.5` takes the camera out of focus: every point becomes a disc with a radius of 4.5 camera pixels.

`ruby tools/gen_xcodeproj.rb` writes the Xcode project. The checks on GitHub run all of this, and on Macs also Safari and the app in the iOS
Simulator, but only while the repository is public, where that costs nothing.
