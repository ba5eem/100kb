#!/usr/bin/env python3
"""Reads QR images with zxing-cpp (a decoder unrelated to the sender's QR library) and prints the text
of each code, one per line: the input format of `agqr decode`.

    python tools/sim/decode_frames.py DIR [--shuffle SEED] [--drop FRACTION] [--stats]

Images that do not decode are skipped (and counted on stderr), exactly like a camera frame that the
phone could not read.
"""
import argparse
import random
import sys
from pathlib import Path

import zxingcpp
from PIL import Image


def decode_image(path):
    """Returns the texts of all QR codes found in the image."""
    image = Image.open(path).convert("L")
    results = zxingcpp.read_barcodes(image, formats=zxingcpp.BarcodeFormat.QRCode)
    return [r.text for r in results if r.valid]


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("directory")
    parser.add_argument("--shuffle", type=int, default=None, help="shuffle the frames with this seed")
    parser.add_argument("--drop", type=float, default=0.0, help="fraction of frames to drop at random")
    parser.add_argument("--seed", type=int, default=1)
    args = parser.parse_args()

    files = sorted(Path(args.directory).glob("*.png"))
    rng = random.Random(args.seed)
    if args.shuffle is not None:
        random.Random(args.shuffle).shuffle(files)
    read = failed = dropped = 0
    for path in files:
        if rng.random() < args.drop:
            dropped += 1
            continue
        texts = decode_image(path)
        if not texts:
            failed += 1
            continue
        read += 1
        try:
            for text in texts:
                sys.stdout.write(text + "\n")
            sys.stdout.flush()
        except BrokenPipeError:
            # the decoder finished and closed its input: the transfer is complete, stop reading
            sys.stderr.close()
            return
    sys.stderr.write(f"decode_frames: {len(files)} images, {read} decoded, {failed} unreadable, {dropped} dropped\n")


if __name__ == "__main__":
    main()
