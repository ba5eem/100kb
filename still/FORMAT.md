# The still picture, version 1

One picture, 380 × 380 pixels, that does not move and holds up to 102,600 bytes: 100 KiB of content that cannot be compressed, with its name,
type and SHA-256. It is made for screens, not for paper, and it is not a QR code. Ordinary QR readers see nothing in it.

It works like a radio signal rather than like a barcode. Every pixel ("module") shows one of 8 levels of light in each of red, green and blue:
9 bits. No camera sees single modules that sharply; it sees each one mixed with its neighbours, its colours mixed with each other, and noise on
top. So the reader does not look at modules one by one. It learns from 3,905 reference modules what this camera does to this screen, undoes it,
works out how likely each colour is, adds up several photos if one is not enough, and leaves the rest to a long error-correcting code, which
needs about 6.6 of the 9 bits.

Content that is smaller, or gets smaller by compression, goes into a picture with fewer levels or more check bits. That one is much easier to read.

## Sizes

| Class | Levels per colour | Bits per module | Holds | Content columns `K` of `272 × bits per colour` | Bits per module that have to arrive, theoretical least |
|---|---|---|---|---|---|
| 0 | 8 | 9 | 102,600 bytes | 540 of 816 | 5.96 |
| 1 | 8 | 9 | 85,500 bytes | 450 of 816 | 4.96 |
| 2 | 4 | 6 | 68,400 bytes | 360 of 544 | 3.97 |
| 3 | 4 | 6 | 51,300 bytes | 270 of 544 | 2.98 |
| 4 | 2 | 3 | 34,200 bytes | 180 of 272 | 1.99 |
| 5 | 2 | 3 | 17,100 bytes | 90 of 272 | 0.99 |

A sender uses the class with the least room that is enough. The class is not written anywhere: it is the one whose reference modules match.

## Payload

The payload has exactly the size of the class:

| Offset | Size | Field |
|---|---|---|
| 0 | 4 | a big-endian number: the upper 15 bits are the number `m` of the mask, the lower 17 the length `n` of the envelope |
| 4 | `n` | the envelope: SHA-256, name, type and content, as described under "Envelope" in [docs/PROTOCOL.md](../docs/PROTOCOL.md) |
| 4 + `n` | the rest | zeros |

A sender compresses the content with raw DEFLATE when that makes it shorter. So that 100 KiB always fit, it cuts the name to 100 bytes, before the
extension, and leaves out a type longer than 56 bytes.

**Mask.** Every byte after the first four, zeros included, is combined by xor with `next() >> 24` of the [numbers](#pseudo-random-numbers) with
seed `0x5EA1ED00 + m`. A sender takes the first 15 bits of the SHA-256 of the envelope for `m`; a reader takes the number that it finds.

The mask is there because the reader adds up photos, and has to notice when another picture comes into view. Without it, a small file under two
names, or two versions of a text, could give pictures so alike that the reader takes them for one. With it, they have nothing in common but the
reference modules.

## Modules

`x` and `y` count from 0 at the upper left; `u = min(x, 379 − x)`, `v = min(y, 379 − y)`. The first rule that fits decides:

1. **Corner marks**, `u < 18` and `v < 18`. With `a = max(|2u − 17|, |2v − 17|)`: black where `a < 6` or `10 < a < 14`, else white. Each corner has
   the same square ring with a square core, 14 modules wide.
2. **Frame**, `u = 0` or `v = 0`: white.
3. **Reference modules**, `x mod 6 = 3 + (floor(y / 6) mod 2)` and `y mod 6 = 3 + (floor(x / 6) mod 2)`, but not where `u < 24` and `v < 24`: 3,905
   modules with known colours, one in each square of 6 × 6. They lie in odd and even rows and columns equally often. This matters: on phone screens
   the red and blue dots change places from one pixel to the next, and cameras store colour for every second row and column only. Reference
   modules in odd rows alone would teach the reader the wrong thing about the even ones.
4. **Data modules**, all others: 137,823, numbered row by row.

What is around the picture on the screen is not part of the format. Best is plain white, and much of it. A camera sets its exposure by the whole view,
so a bright surrounding makes for a darker photo, and that is the safer side: in simulated photos, a quarter of the usual light costs a sharp photo
next to nothing, and one a little out of focus up to 2 bits per module, while twice as much costs up to 2.5, because the lightest steps run together.
This is what happens in a dark room with a dark page.

### Levels

The value is the usual 8-bit sRGB value of the screen. The levels are evenly spaced in light, a little closer at the dark end.

| Bits per colour | Values, level 0 upwards |
|---|---|
| 3 | 0, 88, 130, 162, 189, 213, 235, 255 |
| 2 | 0, 149, 209, 255 |
| 1 | 0, 255 |

Level `k` shows the bits of the Gray code `k xor (k >> 1)`. The highest of these bits is the strongest, called strength 0; strength 1 and 2 follow.

### Pseudo-random numbers

All of them come from SplitMix32. With 32-bit unsigned numbers and state `s`, each call does

    s = s + 0x9E3779B9
    z = s
    z = (z xor (z >> 16)) * 0x21F0AAAD
    z = (z xor (z >> 15)) * 0x735A2D97
    return z xor (z >> 15)

### Reference colours

Seed `0x4C555831 + class`. Reference modules row by row, for each red, green, blue: the value is
`[0, 255, 0, 255, 0, 255, 130, 213][next() >> 29]`.

## Bits

1. **Scrambling.** Every payload byte, the header too, is combined by xor with `next() >> 24` of the numbers with seed `0x7E57AB1E`. The bits of a
   byte follow each other from the highest to the lowest.
2. **Check bits.** The code works in columns of `Z = 1520` bits. Columns `0 … K − 1` hold the content: payload bit `1520 c + t` is bit `t` of column
   `c`. The check columns come from the graph of the class, a list of `Q = 272 × bits per colour − K` layers with pairs (column `c`, shift `h`). There
   is one running sum, a bit that starts at 0. For `t = 0 … 1519`, for each layer `l = 0 … Q − 1`: xor it with bit `(t + h) mod 1520` of column `c`
   for all pairs of the layer. The sum is bit `t` of column `K + l`.
3. **Spreading.** Each colour of a data module is a place: number `3 × module + colour`, 413,469 places. For every strength `w` the places are
   shuffled (Fisher–Yates): numbers with seed `0x51A7 + w`; for `i` from 413,468 down to 1, swap entry `i` with entry `floor(next() × (i + 1) / 2^32)`.
   The graph gives each column a strength; every strength has 272 columns. The `r`-th column (from 0) with strength `w` puts its bit `t` on place
   `shuffled_w[1520 × r + t]`, as the bit of strength `w` of that colour.
4. **The rest.** Of every strength, 29 places get no bit. Before anything is placed, every place is filled with the bits of
   `next() >> (32 − bits per colour)` of the numbers with seed `0xF111`, one number for each of the 413,469 places: the highest bit is that of
   strength 0.

The graphs are the files in [graphs/](graphs), called after the bits per colour and `K`. In each, `Z`, `kb` and `q` are `Z`, `K` and `Q`; `level[c]` is
the strength of column `c`, check columns included; `edges[c]` lists the pairs of content column `c`, each as `[layer, shift]`. They were found by a
search for this format. `node still/graphs/build-tables.mjs` turns them into the tables of both encoders.

With plain noise, the graphs of the five smaller classes need 2 to 5 % more than the theoretical least. That of the largest class is made for
blurred photos instead, where the error correction and the reader's filter help each other (see [Reading](#reading), step 6): 247 of its 540
content columns are in two layers only, and ten are in 60. By itself, with plain noise, it needs 11 % more than the least.

The columns in two layers have a price. Every picture of the largest class has a neighbour that differs from it in 12 bits only, and at least
7,600 that differ in 13 and 66,876 in 14. From a photo at the very limit of what can be read, the error correction can therefore end at such a
neighbour of the right picture, with every check fulfilled: by estimate once in some thousand tries there, far less often with a better photo,
and never in the simulated photos so far. The SHA-256 of the content tells. A reader that gets a wrong one should read once more before it calls
the picture damaged.

## Reading

Nothing here is prescribed; this is what [core/](core) does.

1. Find the four corner marks, at several thresholds, because a blurred mark shows only close to the average brightness, and in views of several
   sizes, because a sharp photo of a monitor shows red, green and blue stripes that cut the marks to pieces. The marks are alike: which way up the
   picture is, and its class, follow from the reference modules near the corners.
2. Lay an elastic grid over the photo: the view from the four corners, then smooth bends until the reference modules fit, region by region.
3. Sample each module at 3 × 3 places, even out local light, and add the photo to the sum of all photos so far, shifted to fit to a few hundredths of
   a module. Each of 64 zones tells which shift suits it. The edge of a reflection does not move with the picture, so a zone counts the less, the
   further it is from what the others agree on. A photo counts by how much can be read of it, for the most part in each of 25 regions by itself: a
   tilted phone leaves one side of the picture sharper than the other, and in the next photo it may be the other one. The photo is taken as the camera
   delivers it, brightness and colour planes apart: a conversion to RGB cuts off colours that no screen can show, and with them information about the
   fine details.

   A photo of another picture must not get into the sum. The reference modules are the same in both, so they tell how much two photos of one picture
   have in common; the data modules farthest from them tell whether the rest agrees as well. What the camera adds by itself, such as moiré, would
   pass for agreement: it can be measured among reference modules of the same colour, and is taken off. This is done for 25 regions one by one,
   because a reflection takes the contrast from some of them. If less than a quarter is left, the sum starts over with the new photo.

   A photo of the same picture that cannot be fitted to the sum, because one of the two is too blurred, is not added either: the better one of them
   stays. Which that is, a first filter (step 4) tells: it learns from most of the reference modules, and the more exactly it gets the others, the
   more can be read of the data.
4. Learn a filter: from the light around a module, its square, and what the 36 nearest neighbours most probably show in each colour, to the light
   of the module itself. A part of it tells how all this differs from one side of the picture to the other. The reference modules teach it, and
   with little weight all other modules. The light of a reference module itself comes from a filter that has learned without it: otherwise it
   would look better than its neighbours do, and the reader would think too well of itself. Repeat, because each round knows the neighbours
   better, but stop when little is gained: from then on the filter would only confirm its own guesses.
5. Work out how likely every level is. Where the levels lie follows from a curve through the reference modules and from the data themselves, how much
   they scatter from the reference modules alone, for each of 81 regions. Red, green and blue of a module are judged together: cameras keep brightness
   better than colour, so when red comes out too dark, green is often too bright, and only the three together tell which of the 512 colours it was.
   Where the reference modules show light that is rare for a module in plain view, something is in front of the picture, a finger or the glare of
   a lamp: the reader trusts the modules there little. How rare is measured against the noise of the photo. With much noise a module in plain
   view shows nearly any light, and one that is a little off says nothing.
6. Correct errors (belief propagation, layer by layer, 12 rounds). If that does not get through, what it has learned about each bit goes back into
   steps 4 and 5: the filter now knows the neighbours of each module far better than from the light alone, and gets more out of its light, which
   in turn helps the error correction. What a module has said about itself is taken out of what comes back to it. Most photos need none to four
   such turns. One that is far out of focus starts up to a bit per module below what the content takes, and gets there in about fifteen; there
   are 31 at most. A try is given
   up when the number of failing checks stops falling: by a twentieth in two turns after five of them, or, while more photos will follow, by a
   tenth in two turns after two. The next photo then helps more than more turns.

## Test vectors

[test/vectors.json](test/vectors.json) has the SHA-256 of a payload and of its picture (red, green and blue of each pixel, row by row) for each
class. The payload bytes come from `x = x × 1664525 + 1013904223` modulo 2^32, starting with `x = 2026 + class`: each byte is the new `x >> 24`.

[test/payload.json](test/payload.json) goes from a file to its picture: the content (bytes from the same formula, starting with `x = seed`), name and
type of a few files, the first 24 bytes of the payload, and the SHA-256 of payload and picture. Two of the files differ only in their names.
