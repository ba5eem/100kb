# Where this stands, and how to pick it up again

Paused on 31 December 2026, after the first test with a real iPhone.

**32 KB from one still picture works. 100 KB does not yet.**

| | |
| --- | --- |
| Goal | 100 KB in one still picture, at most 380 px wide, read off a screen by an iPhone app |
| Read by a real iPhone | **32,768 bytes that cannot be compressed, in 1.6 seconds** (the app showed 19.99 kB/s) |
| Not read by it | 102,400 bytes |
| Not tried on it yet | everything in between: 51, 68 and 85 KB |
| Next step | [try 51 and 68 KB](#1-find-the-real-limit), then look at what the camera saw |

32 KB is eleven times what the largest QR code holds (2,953 bytes).

## The real test

- App *Lux* from this repository, commit `469ba24`, installed with Xcode.
- The sender page on a Mac's screen, full brightness, True Tone off.
- Built-in test files: *Test file, 32 KB* came through, the 100 KiB one did not.

Not written down at the time, and worth noting next time: the iPhone model and iOS version, the distance, 1x or 2x, how high *Signal* got
with 100 KB, and the text of *Copy details*. **So nobody knows yet why 100 KB failed.** Everything below about the reason is a guess.

## How it works, in short

[`still/FORMAT.md`](../still/FORMAT.md) has all of it. The idea: treat screen and camera like a radio channel, not like a barcode.

1. Every one of the 380 × 380 pixels shows 2, 4 or 8 steps of light in each of red, green and blue.
2. 3,905 of them are known in advance. The reader learns from them how this camera blurs and mixes this screen, and undoes it.
3. For every other pixel it works out how likely each colour is, and adds up several photos if one is not enough.
4. A long error-correcting code (LDPC) settles the rest. It and the filter take turns, each making the other's work easier.
5. The SHA-256 is checked, so a wrong file is never delivered.

The sender always uses the easiest of six sizes that holds the file. All six are 380 × 380:

| class | holds, name and check included | steps per colour | bits per pixel that must arrive, of those shown | real iPhone |
| --- | --- | --- | --- | --- |
| 5 | 17,100 bytes | 2 | 0.99 of 3 | not tried, easier than class 4 |
| **4** | **34,200 bytes** | **2** | **1.99 of 3** | **read in 1.6 s** |
| 3 | 51,300 bytes | 4 | 2.98 of 6 | not tried |
| 2 | 68,400 bytes | 4 | 3.97 of 6 | not tried |
| 1 | 85,500 bytes | 8 | 4.96 of 9 | not tried |
| 0 | 102,600 bytes | 8 | 5.96 of 9 | **not read** |

The figures are the theoretical least. Class 0 really takes about 6.6 bits.

## What the simulation says about the sizes in between

One run for each cell, random content, up to four photos, on the day of the pause. The number is how many photos it took:

| simulated camera | 5: 17 KB | 4: 34 KB | 3: 51 KB | 2: 68 KB | 1: 85 KB | 0: 102 KB |
| --- | --- | --- | --- | --- | --- | --- |
| good (`--preset quad`) | 1 | 1 | 1 | 1 | 1 | 1 |
| loses colour, as in iPhone videos (`film`) | 1 | 1 | 1 | 1 | 1 | 2 |
| the same, from too far away (`film --scale 3`) | 1 | 1 | 1 | 2 | no | no |
| the same, a little out of focus (`film --defocus 6`) | 1 | 1 | 4 | no | no | no |
| the same, very far away (`film --scale 2.2`) | 1 | 1 | 4 | no | no | no |
| the same, far out of focus (`film --defocus 9`) | 4 | no | no | no | no | no |

- Three of the six conditions give exactly the result of the real test: 32 KB comes in one photo, 100 KB not at all.
- In all three of them **51 KB is read as well**, and in one 68 KB. So those are the sizes to try first.
- The simulation is kinder than reality may be. It was built before any real photo existed.

To repeat a cell:

```sh
head -c 51000 /dev/urandom > random-51.bin
node still/sim/draw.mjs random-51.bin picture                              # picture.png and picture.bin
python3 still/sim/shoot.py picture.png photos --preset film --defocus 6 --shots 4
node still/sim/read-shots.mjs photos picture.bin
```

## Picking it up again

### 1. Find the real limit

Make files that cannot be compressed. Text or code would be squeezed into an easier size and prove nothing.

```sh
head -c 51000 /dev/urandom > random-51.bin
head -c 68000 /dev/urandom > random-68.bin
head -c 85000 /dev/urandom > random-85.bin
```

Open `still/sender/dist/lux-sender.html` on the Mac, choose the file, and scan it with the app: 51 first, then 68, then 85. Try each at both
zooms, and between 15 and 30 cm. Add the results to the [log](#log).

### 2. Save what the camera saw

This is worth more than any further simulation. While a scan does not get there:

1. Three dots at the top right, *Show details*. Open the menu again, *Copy details*.
2. The same menu, *Save test pictures*, *Share*, AirDrop. It is a ZIP file with up to four camera frames, below 24 MB.

The frames can show what is around the picture, and this repository is public: **keep them out of it.** Unpack them, and:

```sh
node still/sim/draw.mjs --test-file picture       # the content that should have arrived; for a file of your own, its path instead
python3 still/sim/measure.py photos/ picture.bin  # photos/ is the unpacked ZIP
```

`measure.py` needs clang and numpy. For each number of photos it prints how many bits per pixel arrived, against the *must arrive* column
above. That gives the distance to every size at once, also to those that were not photographed. With `--set NAME=value` it tries other
settings of the reader (the names are in `still/core/solve.h`) on the same frames.

### 3. Read the details

| line in *Copy details* | good | otherwise |
| --- | --- | --- |
| `picture … px per module, … of them real` | 5 and more real ones | Come closer, or use 2x. Otherwise the screen's pixels are too small for this lens |
| `sharp` (red / green / blue) | near 1 | All below 0.4: out of focus, shaken, or a dirty lens. Only blue low: a night mode |
| `light … % burnt` | near 0 | Too bright: the lightest steps run together, which 100 KB cannot stand and 32 KB hardly notices |
| `zoom …, real pixels at …` | the zoom is one of those listed | Otherwise the camera only enlarges |
| `format` | `one tone curve` | `local tone curves` make equal colours unequal from place to place |
| `signal … of … bits` | the first above the second | How much is missing. It counts for this size; other sizes show other numbers |

### 4. Then improve, in this order

1. **Make the simulated camera real.** Fit a new preset in `still/sim/camera.py` to the real frames. Until then, tuning means tuning to a guess.
2. **Tune the reader** on the frames with `measure.py`. It helps if the missing part is small.
3. **Take real photos instead of video frames.** The app reads 12-megapixel video frames (`ios/AirGapQR/Lux/LuxCamera.swift`), which the
   iPhone smooths and sharpens. `AVCapturePhotoOutput` can give RAW photos without that on many models. Not tried, and the most promising
   idea if colour or fine contrast is what gets lost.
4. **Fit the format to the measured camera.** If the camera delivers, say, 5 bits per pixel, then 4 steps with a stronger code beat 8 steps.
   Every pixel shows 9 bits at most, so 100 KB can never do with less than 5.96 that arrive: that is the wall for this many pixels.

## Already tried

- **An animated QR code** was the first version ([`ANIMATED.md`](ANIMATED.md)). It works in simulation, but the goal is one still picture.
- **More QR codes in one**, by colour or size, does not come near: see the 2,953 bytes above.
- **A plain error-correcting code for the largest size** needed three to six photos in simulation where the present one needs two or three. The
  present one is made for the turns of step 4 above.
- **Finding the picture** is not the problem: in 2,000 random simulated views it is found in 98.6 %, and in all of the 861 that are not too small
  and lean by 30 degrees at most.

## Known limits

- For screens only. Paper was never a goal and has not been tried.
- All four corners have to be in view, and a dozen or more QR codes around the picture can confuse the reader.
- There is one reader per process, to be used from one queue or worker at a time.
- Pictures of the largest size from before 24 December 2026 cannot be read any more: that size got a new code.

## What is where

| | |
| --- | --- |
| `still/FORMAT.md` | the format |
| `still/js/` | encoder, and the JavaScript side of the reader |
| `still/core/` | the reader in C: `read.h` finds and samples the picture, `solve.h` has filter and error correction |
| `still/swift/Lux/` | the reader for Swift. `PictureScan` is the way in |
| `ios/AirGapQR/Lux/` | camera and screens of the app |
| `still/sender`, `still/scanner` | the two web pages; `dist/` is built with `npm run build` |
| `still/sim/` | simulated camera, and the tools above |
| [`docs/MINI-APPS.md`](MINI-APPS.md) | how to use the 32 KB size in the mini-apps project |

After a change to the C code run `bash still/core/build-wasm.sh` (clang and lld 18), `npm run build` and `npm test`. The checks on GitHub use
Macs, which are free only while the repository is public. In a private one they do nothing.

## Log

| date | iPhone, iOS | screen | size | result |
| --- | --- | --- | --- | --- |
| 31 Dec 2026 | not noted | Mac, full brightness, True Tone off | 32,768 bytes | read in 1.6 s, 19.99 kB/s |
| 31 Dec 2026 | not noted | the same | 102,400 bytes | not read |
