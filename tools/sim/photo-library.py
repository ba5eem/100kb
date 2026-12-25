"""Makes the pictures that tools/sim/walk.sh puts into the photo library of the iOS Simulator.

    python3 tools/sim/photo-library.py NOTES.png SHOTS_DIR OUT_DIR [PROFILE]

NOTES.png is a Lux picture (still/sim/draw.mjs), SHOTS_DIR holds photos of another one (still/sim/shoot.py --jpeg). In OUT_DIR:

    2021-screenshot.png   the first picture as in a screenshot of the sender page
    2022-photo-1.jpg …    the photos, lying on their side with a note that says so, as an iPhone stores them
    2023-other.jpg        a photo of something else

Each carries a date in the year of its name, by which the test finds it in the library. An iPhone writes its screenshots in the colours of its
screen: with PROFILE, the file of the Display P3 profile, this one is like that too. Every Mac has it, as
"/System/Library/ColorSync/Profiles/Display P3.icc". Needs numpy and opencv-python-headless.
"""

import pathlib
import struct
import sys
import zlib

import cv2
import numpy as np

UPRIGHT, ON_ITS_SIDE = 1, 6

# From the red, green and blue light of sRGB to that of Display P3.
TO_P3 = np.array([[0.8224621, 0.1775380, 0], [0.0331941, 0.9668058, 0], [0.0170827, 0.0723974, 0.9105199]])


def exif(date, orientation):
    """The part of a photo that says when it was taken and which side is up: a TIFF file with two lists of fields."""
    text = date.encode() + b'\0'
    first, second = 8, 8 + 2 + 2 * 12 + 4
    fields = struct.pack('>H', 2)
    fields += struct.pack('>HHIHH', 0x0112, 3, 1, orientation, 0)
    fields += struct.pack('>HHII', 0x8769, 4, 1, second) + struct.pack('>I', 0)
    fields += struct.pack('>H', 1) + struct.pack('>HHII', 0x9003, 2, len(text), second + 2 + 12 + 4) + struct.pack('>I', 0)
    return b'MM\0*' + struct.pack('>I', first) + fields + text


def png(rgb, date, profile):
    """The picture as a PNG file with a date and, if there is one, with the profile of its colours."""
    def chunk(kind, content):
        return struct.pack('>I', len(content)) + kind + content + struct.pack('>I', zlib.crc32(kind + content))

    file = cv2.imencode('.png', rgb[..., ::-1])[1].tobytes()
    header = 8 + 4 + 4 + 13 + 4  # the signature and the first chunk, IHDR
    more = chunk(b'eXIf', exif(date, UPRIGHT))
    if profile:
        more = chunk(b'iCCP', b'Display P3\0\0' + zlib.compress(profile)) + more
    return file[:header] + more + file[header:]


def dated_jpeg(jpeg, date, orientation):
    part = b'Exif\0\0' + exif(date, orientation)
    return jpeg[:2] + b'\xff\xe1' + struct.pack('>H', len(part) + 2) + part + jpeg[2:]


def to_display_p3(rgb):
    value = rgb / 255
    light = np.where(value <= 0.04045, value / 12.92, ((value + 0.055) / 1.055) ** 2.4) @ TO_P3.T
    light = np.clip(light, 0, 1)
    return np.round(255 * np.where(light <= 0.0031308, light * 12.92, 1.055 * light ** (1 / 2.4) - 0.055)).astype(np.uint8)


def screenshot(picture, scale=3, width=1206, height=2622):
    """The picture on a white page, as large as it is there: each of its pixels takes `scale` by `scale` of the iPhone's."""
    side = scale * picture.shape[0]
    page = np.full((height, width, 3), 255, np.uint8)
    top, left = (height - side) // 3, (width - side) // 2
    page[top:top + side, left:left + side] = cv2.resize(picture, (side, side), interpolation=cv2.INTER_NEAREST)
    return page


def something_else(width=4032, height=3024):
    """Soft spots of colour."""
    rng = np.random.default_rng(3)
    return cv2.GaussianBlur(cv2.resize(rng.integers(0, 256, (6, 8, 3), np.uint8), (width, height), interpolation=cv2.INTER_CUBIC), (0, 0), 40)


def main():
    if len(sys.argv) not in (4, 5):
        raise SystemExit(__doc__)
    notes, shots, out = map(pathlib.Path, sys.argv[1:4])
    profile = pathlib.Path(sys.argv[4]).read_bytes() if len(sys.argv) == 5 else None
    picture = cv2.imread(str(notes), cv2.IMREAD_COLOR)
    photos = sorted(shots.glob('*.jpg'))
    if picture is None or not photos:
        raise SystemExit(f'no picture in {notes}, or no photo in {shots}')
    picture = picture[..., ::-1]
    out.mkdir(parents=True, exist_ok=True)
    page = screenshot(to_display_p3(picture) if profile else picture)  # white stays white
    (out / '2021-screenshot.png').write_bytes(png(page, '2021:06:01 12:00:00', profile))
    for number, photo in enumerate(photos, 1):
        (out / f'2022-photo-{number}.jpg').write_bytes(dated_jpeg(photo.read_bytes(), f'2022:06:02 12:{number:02}:00', ON_ITS_SIDE))
    other = cv2.imencode('.jpg', something_else(), [cv2.IMWRITE_JPEG_QUALITY, 90])[1].tobytes()
    (out / '2023-other.jpg').write_bytes(dated_jpeg(other, '2023:06:03 12:00:00', UPRIGHT))


if __name__ == '__main__':
    main()
