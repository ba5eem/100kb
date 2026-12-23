# AGQR v1 wire format

AGQR moves a file across an air gap as an animated sequence of standard QR codes. This document
is the complete specification. Two implementations follow it and are held to the same vectors
(`testvectors/agqr-v1.json`):

- JavaScript (sender, reference decoder): `sender/src/core/`
- Swift (receiver, used by the iOS app): `ios/AGQRKit/`

All integers are unsigned and big-endian. "Byte" means 8 bits. Lengths are compared and divided as
64-bit integers, before anything is allocated or indexed.

## 1. Overview

```
content ──► envelope (blob, L bytes) ──► K blocks of B bytes ──► frame(seq) ──► digits ──► QR code
                                                                  seq = 0, 1, 2, …  forever
```

The sender shows frame 0, 1, 2, … at a steady rate and never stops. The receiver collects frames
in any order, ignores what it cannot read, and is done as soon as it holds K linearly independent
frames. It never talks back.

A frame is a pure function of (blob, B, seq). A sender may show frames in any order and repeat them.

## 2. Envelope

The envelope is the byte string the frames carry. It is called the blob below; its length is L.

| offset   | size | field            | value |
|----------|------|------------------|-------|
| 0        | 1    | envelope version | `1` |
| 1        | 1    | flags            | bit 0: content is one raw DEFLATE stream (RFC 1951, no zlib or gzip wrapper). Bits 1–7 must be `0`. |
| 2        | 4    | original length  | length of the content before compression, at most 67 108 864 (64 MiB) |
| 6        | 32   | SHA-256          | of the original (uncompressed) content |
| 38       | 1    | n                | length of the file name in bytes, 0–255 |
| 39       | n    | file name        | UTF-8, a bare name without directories |
| 39+n     | 1    | m                | length of the media type in bytes, 0–255 |
| 40+n     | m    | media type       | printable ASCII (`0x20`–`0x7E`), for example `text/plain`; a hint only |
| 40+n+m   | rest | content          | to the end of the blob; compressed if flag bit 0 is set |

So L ≥ 40. A sender sets the DEFLATE flag only when the compressed stream is strictly shorter than
the original content and writes the name in Unicode normalisation form C. It shortens a name longer
than 255 bytes at the end of a character, and before the extension (as defined in section 8) if
there is one.

A receiver rejects the blob when

- it is shorter than 40 bytes, the envelope version is not `1`, or a reserved flag bit is set;
- the original length exceeds 64 MiB (or a lower limit of its own);
- the name or media-type length runs past the end of the blob;
- the DEFLATE flag is set and the content is not shorter than the original length;
- decompression fails, would produce more than the original length, or leaves bytes of the blob
  unused after the end of the stream;
- the (decompressed) content is not exactly the original length, or its SHA-256 differs.

The decompressor must stop at the declared original length: 100 MiB of zeros deflate to about
100 kB, so a bomb fits in an ordinary transfer.

A name that is not valid UTF-8, or a media type with a byte outside `0x20`–`0x7E`, is treated as
empty. Neither is trusted; section 8 defines the name a receiver may use for a file.

## 3. Blocks

Choose a block size B ≥ 1. Split the blob into K = ⌈L / B⌉ blocks of B bytes; pad the last block
with zero bytes. Limits: 40 ≤ L ≤ 16 777 216 and K ≤ 4096.

## 4. Frames

Frame number `seq` (0 … 2³²−1) is

| offset | size | field       | value |
|--------|------|-------------|-------|
| 0      | 1    | magic       | `0xA7` |
| 1      | 1    | version     | `0x01` |
| 2      | 4    | session id  | the first 4 bytes of SHA-256(blob) |
| 6      | 4    | blob length | L |
| 10     | 4    | seq         | frame number |
| 14     | B    | payload     | see below |
| 14+B   | 4    | CRC-32      | CRC-32/ISO-HDLC (the zlib and PNG one) of bytes 0 … 13+B; CRC of `123456789` is `0xCBF43926` |

A frame is F = 18 + B bytes long. Nothing else is transmitted: the receiver derives B = F − 18 from
the frame length and K = ⌈L / B⌉, so all frames of one transfer have the same length.

The payload is a XOR of source blocks:

- `seq < K`: the payload is block number `seq` (the *systematic* pass).
- `seq ≥ K`: the payload is the XOR of every block `i` whose bit is set in the coefficient vector
  `C(seq, K)` defined in section 5.

A receiver classifies what it scanned in this order, and stops at the first rule that applies:

1. not a valid digit string (section 7), fewer than 19 bytes, or byte 0 is not `0xA7`: **not AGQR**, ignore;
2. the CRC-32 does not match: **damaged**, ignore;
3. byte 1 is not `0x01`: **unsupported version**. Ignore the frame, and tell the user that the
   sender speaks a newer format;
4. L < 40, L > 16 777 216 or K > 4096: **invalid**, ignore;
5. otherwise it is a frame of the transfer (session id, L, B).

## 5. Coefficient vectors

`C(seq, K)` is K bits, stored as W = ⌈K / 32⌉ words of 32 bits; bit `i` is bit `i mod 32` (least
significant bit = 0) of word `⌊i / 32⌋`. All arithmetic is modulo 2³², shifts are logical.

```
mix(h):                                   # the MurmurHash3 32-bit finaliser
    h ^= h >> 16;  h *= 0x85EBCA6B
    h ^= h >> 13;  h *= 0xC2B2AE35
    h ^= h >> 16;  return h

C(seq, K):
    s = mix( mix(seq XOR 0xA7C15EED) XOR K )
    for j in 0 … W-1:
        word[j] = mix( s + (j + 1) * 0x9E3779B9 )
    clear the bits of word[W-1] at positions ≥ K mod 32   (when K mod 32 ≠ 0)
    if every word is 0: set bit (seq mod K)
    return word[0 … W-1]
```

Each block is therefore included with probability ½. Check values:

| | |
|---|---|
| `mix(1)` | `514E28B7` |
| `mix(0xDEADBEEF)` | `0DE5C6A9` |
| `C(83, 83)` | `191B99D5 DD761E4D 0005BD0B` |
| `C(5000, 83)` | `BFF1E6C0 780F6587 00046C5E` |
| `C(0xFFFFFFFF, 83)` | `75B5F383 0A03465A 0007CCC8` |
| `C(32, 32)` | `44DD5024` |
| `C(2, 1)`, `C(3, 2)`, `C(50, 3)` | `00000001`, `00000002`, `00000004` (the all-zero fallback) |

The generator must not be replaced by one that is linear over GF(2) (xorshift, an LFSR, Mersenne
Twister, the low bits of a linear congruential generator): the vectors of all frames would then lie
in a space of at most 32 dimensions and no transfer with more than 32 blocks could finish. Both
test suites check that the number of frames needed beyond K has the distribution of an ideal random
binary code (mean 1.61, no extra frame at all in 29 % of transfers).

## 6. Decoding

Treat every received frame as one linear equation over GF(2): coefficient vector (the unit vector
`seq` for `seq < K`, otherwise `C(seq, K)`) and right-hand side (the payload). Keep the equations in
echelon form (Gaussian elimination, one frame at a time). A frame that reduces to the zero vector
carries nothing new. When K independent equations are held, back-substitute; the right-hand sides
are then blocks 0 … K−1. Concatenate them and keep the first L bytes.

Checks after decoding, in this order:

1. the first 4 bytes of SHA-256(blob) equal the session id,
2. the envelope parses (section 2), including bounded decompression,
3. the SHA-256 of the content matches the envelope.

A dense random binary code needs K + 1.6 frames on average, independent of K, of how many frames
were lost, and of where in the stream the receiver started.

### Sessions

A transfer is identified by (session id, L, B). The same file shown at another QR version has the
same session id and L but another B, and is a different transfer: its frames must never be mixed in.

A receiver locks on to the first valid frame it sees. A valid frame of another transfer is
*foreign* and is ignored. The receiver abandons what it has and follows the sender once it has
seen 4 *different* frames (different `seq`) of one other transfer without a single *new* frame of its
own transfer in between. "New" means a `seq` it has not processed yet: repeats of its own frames
leave the count alone. Each other transfer has a count of its own; the reference implementations
keep counts for the 4 other transfers that turned up last, and forget all counts at a new own frame.

So a still code of another transfer never interrupts a transfer, and a still code that was read
first does not hold up the transfer running next to it. Two running senders in view normally leave
each other alone, but when most codes are missed the receiver may change over; show one at a time.

A receiver remembers which `seq` values it has processed so that repeats cost nothing (each code
is typically captured several times). It may forget them (the reference implementations keep at
most 65 536): a repeated frame adds no information to the equations and is harmless.

## 7. Digits and the QR code

The frame bytes are written as decimal digits, and the digits are the whole content of the QR code:

- each group of 7 bytes becomes 17 digits: the value of the 7 bytes read as one 56-bit number,
  left-padded with `0`;
- a final group of r = 1 … 6 bytes becomes 3, 5, 8, 10, 13 or 15 digits in the same way.

The tail lengths are all different and all below 17, so the number of digits D determines the number
of bytes. A decoder rejects a string that is empty or longer than 7089 characters, contains anything
but ASCII `0`–`9`, whose length leaves an impossible tail (D mod 17 not in 0, 3, 5, 8, 10, 13, 15),
or in which a group's value does not fit its bytes (≥ 256^r; ≥ 2⁵⁶ for a full group). The mapping is
then one-to-one in both directions.

Examples: `FF` → `255`; `01 00` → `00256`; seven bytes `FF` → `72057594037927935`;
`A7 01 00 00 00 00 00` → `47007420622307328` (every v1 frame starts with `4700`).

A 56-bit value does not fit a double-precision number. The JavaScript implementation splits it
(`2³² = 42·10⁸ + 94967296`) so that every intermediate stays below 2⁵³; it does not need BigInt.

The QR code is a standard Model 2 symbol with **one numeric-mode segment, error-correction level L**
and a fixed version for the whole transfer. The version sets the frame size:

| QR version | modules incl. quiet zone | digits | frame bytes | B (payload) | largest blob |
|-----------:|-------------------------:|-------:|------------:|------------:|-------------:|
| 10         | 65                       | 652    | 268         | 250         | 1.02 MB |
| 17         | 93                       | 1548   | 637         | 619         | 2.54 MB |
| 20         | 105                      | 2061   | 848         | 830         | 3.40 MB |
| 25         | 125                      | 3057   | 1258        | 1240        | 5.08 MB |
| 30         | 145                      | 4158   | 1712        | 1694        | 6.94 MB |
| 40         | 185                      | 7089   | 2919        | 2901        | 11.88 MB |

Frame bytes = the largest n whose digit count fits the version's numeric capacity; B = n − 18.
The receiver does not look at the QR version or error-correction level; any mask pattern is valid.

Why digits: every QR reader returns a numeric code as plain text, so the receiving app never has
to recover raw bytes from a platform decoder. Numeric mode stores 10 bits per 3 digits and this
packing uses 17 digits (56.67 bits of symbol space) for 56 bits of data: 98.8 % of what byte mode
would give.

Why level L: the screen-to-camera channel loses whole frames (motion blur, two codes blended in
one exposure), not parts of a symbol. Whole-frame loss is what the fountain code handles, so the
symbol itself carries the minimum of error correction.

## 8. File name

The name in the envelope is untrusted. The name a receiver shows and uses for a file is derived
from it like this:

1. keep only the text after the last `/` or `\`;
2. remove U+0000–U+001F, U+007F–U+009F, `:`, U+061C, U+200B, U+200E, U+200F, U+2028–U+202E,
   U+2060–U+206F, U+FEFF, U+FFF9–U+FFFB and U+E0000–U+E007F (controls, separators, and the
   invisible characters that reorder or hide text). U+200C and U+200D stay: Persian, Indic scripts
   and emoji sequences need them;
3. strip spaces and dots from both ends;
4. if more than 100 code points are left, keep the first 100 − e and the last e, where the last e
   code points are the extension (the final `.` and what follows it) when that is at most 16 code
   points and not the whole name, otherwise e = 0; then strip spaces and dots from both ends again;
5. if nothing is left, or only characters that show nothing (Unicode properties White_Space and
   Default_Ignorable_Code_Point, and U+2800), the name is `agqr-` + the first 8 hex digits of the
   content's SHA-256 + `.bin`.

The receiver writes the file only into a directory it controls and opens nothing by itself.

## 9. Limits

| limit | value |
|-------|-------|
| blocks per transfer (K) | 4096 |
| blob length (L) | 40 … 16 777 216 (with K ≤ 4096: 5.08 MB at QR version 25, 11.88 MB at version 40) |
| original content | 67 108 864 bytes (64 MiB) |
| file name, media type | 255 bytes each on the wire; the receiver keeps at most 100 code points of the name |
| digits per QR code | 47 (a 19-byte frame) … 7089 |

## 10. Worked example

An empty file with no name and no media type, B = 40, so K = 1:

```
blob (40 bytes)    01 00 00000000 e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855 00 00
session id         8fc1e2b6
frame 0 (58 bytes) a7 01 8fc1e2b6 00000028 00000000 | blob | 21173ca9
digits (141)       470080380554910720000017179869184000281474976710883497553862146201804362417516953
                   183310176728544863387414610913446531762328362330201320715529
frame 1            seq 00000001, CRC c900ac08
```

## 11. Test vectors

`testvectors/agqr-v1.json` is written by `tools/gen-vectors.mjs` from the JavaScript implementation
and consumed by the Swift tests. It contains CRC-32, SHA-256, the mixer, digit packing (valid and
invalid), coefficient vectors, the frame geometry of all 40 QR versions, DEFLATE streams of every
block type, frames a receiver must classify (valid, unsupported version, invalid), envelopes it must
reject, file names and their cleaned form, complete transfers (including 100 KiB at versions 25
and 40) with expected frames, and a scripted sequence of scans with the answer the receiver state
machine must give to each.
