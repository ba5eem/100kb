#!/usr/bin/env python3
"""A phone camera pointed at the sender page, simulated.

Reads the screenshots written by capture-page.mjs (what the screen shows for each code) and produces what a
camera would record while the page plays them: the codes change on the display's clock, the camera samples
on its own, so some camera frames catch two codes at once.

  time      code n is on screen for hold/refresh seconds; a camera frame starts every 1/fps seconds at a
            random phase; every sensor row is exposed for `exposure` and rows start one after another over
            `readout` (rolling shutter). A row sees a mix of the codes that were up while it was exposed.
  geometry  the phone is slightly rotated and tilted, a little different in every frame (hand shake);
            `px-per-module` camera pixels per QR module
  optics    Gaussian blur (lens, focus), then area integration on the sensor grid
  sensor    exposure gain that drifts, a mild illumination gradient, noise, 8 bits, sRGB encoding

Every camera frame goes to zxing-cpp, a QR reader unrelated to the sender's encoder. The text of each code it
reads is printed, one per line: the input format of `agqr decode`. Unreadable frames print nothing, exactly
like a frame the phone could not read.

    python tools/sim/camera.py DIR [--fps 30] [--exposure-ms 8] [--readout-ms 16] [--px-per-module 6.5]
        [--blur 0.9] [--tilt 6] [--rotate 4] [--noise 2.5] [--seed 1] [--stats FILE] [--dump DIR]

With --record OUT the frames are kept instead: OUT/camera-000000.pgm ... and OUT/record.json, which says for
every frame which codes were on screen while it was exposed. That is the input of the test that runs Apple's
own QR reader (tools/sim/vision-fixtures.mjs, VisionReaderTests.swift). --sensor 1920x1080 places the view of
the code into a whole camera frame, turned the way a phone held upright delivers it. zxing-cpp is optional then.

With --film FILE.mjpeg they become a film that Chromium takes for a camera. That is the input of the test of the
scanner page (tools/sim/check-scanner.mjs).
"""
import argparse
import json
import math
import sys
from pathlib import Path

import cv2
import numpy as np

try:
    import zxingcpp
except ImportError:  # only needed to read the codes; --record works without it
    zxingcpp = None

cv2.setNumThreads(1)

SENSOR_ROWS = 1080  # the rolling shutter sweeps this many rows in `readout`


def srgb_to_linear(v):
    v = np.clip(v, 0.0, 1.0)
    return np.where(v <= 0.04045, v / 12.92, np.power((v + 0.055) / 1.055, 2.4))


def linear_to_srgb(x):
    x = np.clip(x, 0.0, 1.0)
    return np.where(x <= 0.0031308, 12.92 * x, 1.055 * np.power(x, 1 / 2.4) - 0.055)


class Screen:
    """The screenshots, as emitted light (linear, 0..1) with a little glow where the screen is black."""

    def __init__(self, directory, manifest, black_level):
        self.directory = Path(directory)
        self.start = manifest["start"]
        self.count = manifest["count"]
        self.black = black_level
        self.cache = {}

    def has(self, seq):
        return self.start <= seq < self.start + self.count

    def light(self, seq):
        if seq not in self.cache:
            if len(self.cache) > 6:
                self.cache.pop(next(iter(self.cache)))
            image = cv2.imread(str(self.directory / f"screen-{seq:08d}.png"), cv2.IMREAD_GRAYSCALE)
            if image is None:
                raise FileNotFoundError(f"no screenshot for code {seq}")
            linear = srgb_to_linear(image.astype(np.float32) / 255.0)
            self.cache[seq] = (self.black + (1.0 - self.black) * linear).astype(np.float32)
        return self.cache[seq]


def homography(size, scale, rotate_deg, tilt_x_deg, tilt_y_deg, shift, out_size, distance_ratio=2.2):
    """Screen pixels -> camera raster pixels: a pinhole camera looking at the screen slightly off-axis."""
    theta, ax, ay = (math.radians(a) for a in (rotate_deg, tilt_x_deg, tilt_y_deg))
    rz = np.array([[math.cos(theta), -math.sin(theta), 0], [math.sin(theta), math.cos(theta), 0], [0, 0, 1]])
    rx = np.array([[1, 0, 0], [0, math.cos(ax), -math.sin(ax)], [0, math.sin(ax), math.cos(ax)]])
    ry = np.array([[math.cos(ay), 0, math.sin(ay)], [0, 1, 0], [-math.sin(ay), 0, math.cos(ay)]])
    r = rz @ ry @ rx
    distance = distance_ratio * size  # in screen pixels
    focal = scale * distance  # so that one screen pixel is `scale` raster pixels at the centre
    project = np.array([[focal * r[0, 0], focal * r[0, 1], 0.0], [focal * r[1, 0], focal * r[1, 1], 0.0], [r[2, 0], r[2, 1], distance]]) / distance
    to_centre = np.array([[1, 0, -size / 2.0], [0, 1, -size / 2.0], [0, 0, 1.0]])
    to_raster = np.array([[1, 0, out_size / 2.0 + shift[0]], [0, 1, out_size / 2.0 + shift[1]], [0, 0, 1.0]])
    return to_raster @ project @ to_centre


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("directory")
    parser.add_argument("--fps", type=float, default=30.0, help="camera frames per second")
    parser.add_argument("--exposure-ms", type=float, default=8.0)
    parser.add_argument("--readout-ms", type=float, default=16.0, help="rolling-shutter sweep of the whole sensor")
    parser.add_argument("--response-ms", type=float, default=4.0, help="how long the display takes to change a pixel")
    parser.add_argument("--px-per-module", type=float, default=6.5, help="camera pixels per QR module")
    parser.add_argument("--blur", type=float, default=0.9, help="Gaussian blur sigma in camera pixels")
    parser.add_argument("--tilt", type=float, default=6.0, help="largest tilt of the phone, degrees")
    parser.add_argument("--rotate", type=float, default=4.0, help="largest in-plane rotation, degrees")
    parser.add_argument("--shake", type=float, default=1.0, help="frame-to-frame hand shake, 1 = typical")
    parser.add_argument("--noise", type=float, default=2.5, help="sensor noise sigma, in 8-bit units")
    parser.add_argument("--black", type=float, default=0.02, help="light from a black screen pixel, 0..1")
    parser.add_argument("--late-ms", type=float, default=None, help="start this long after code 0 (default: random)")
    parser.add_argument("--limit-seconds", type=float, default=600.0)
    parser.add_argument("--seed", type=int, default=1)
    parser.add_argument("--stats", default=None, help="write a JSON summary here")
    parser.add_argument("--dump", default=None, help="save the first camera frames here, to look at")
    parser.add_argument("--record", default=None, help="save every camera frame and record.json here; nothing is printed")
    parser.add_argument("--film", default=None, help="write every camera frame into this Motion JPEG file; nothing is printed")
    parser.add_argument("--frames", type=int, default=None, help="stop after this many camera frames")
    parser.add_argument("--sensor", default=None, help="WIDTHxHEIGHT: embed the view in a whole camera frame, e.g. 1920x1080")
    parser.add_argument("--aim", type=float, default=None, help="with --sensor: how far from the centre the code may be, in camera pixels")
    parser.add_argument("--no-read", action="store_true", help="do not run zxing-cpp on the frames")
    parser.add_argument("--still", action="store_true", help="one camera frame per code, never caught between two codes")
    args = parser.parse_args()
    read_codes = not args.no_read and zxingcpp is not None
    keep = args.record or args.film  # the frames are what is wanted, not the text in them
    if not read_codes and not keep:
        sys.exit("zxing-cpp is not installed (pip install zxing-cpp), and without --record or --film there is nothing else to do")
    sensor = tuple(int(v) for v in args.sensor.lower().split("x")) if args.sensor else None

    manifest = json.loads((Path(args.directory) / "manifest.json").read_text())
    rng = np.random.default_rng(args.seed)
    screen = Screen(args.directory, manifest, args.black)
    code_time = manifest["holdRefreshes"] / manifest["refreshHz"]  # seconds one code is on screen
    screen_px_per_module = manifest["screenPxPerModule"]
    first = screen.light(manifest["start"])
    size = first.shape[0]
    page_light = float(np.median(np.concatenate([first[0], first[-1], first[:, 0], first[:, -1]])))

    supersample = 3 if args.px_per_module < 5 else 2
    scale = args.px_per_module * supersample / screen_px_per_module  # raster pixels per screen pixel
    out = int(math.ceil(size * scale * 1.12 / supersample)) + 16  # camera pixels, room for rotation and tilt
    raster = out * supersample
    exposure = (args.exposure_ms + args.response_ms) / 1000.0
    sweep = args.readout_ms / 1000.0 * out / SENSOR_ROWS  # time the shutter takes to cross this crop
    row_start = np.arange(raster, dtype=np.float64) / raster * sweep

    # how the phone is held: fixed for the run, plus a little shake in every frame
    pose = {
        "rotate": rng.uniform(-args.rotate, args.rotate),
        "tilt_x": rng.uniform(-args.tilt, args.tilt),
        "tilt_y": rng.uniform(-args.tilt, args.tilt),
    }
    gain = rng.uniform(0.75, 0.95)
    gradient = rng.uniform(-0.06, 0.06, 2)
    yy, xx = np.mgrid[0:out, 0:out].astype(np.float32) / out - 0.5
    shade = (1.0 + gradient[0] * xx + gradient[1] * yy).astype(np.float32)
    # where the view sits in the whole camera frame: fixed for the run, a little off centre
    if sensor:
        view = min(out, sensor[0], sensor[1])
        spare = (sensor[0] - view, sensor[1] - view)
        off = rng.uniform(-0.15, 0.15, 2)
        if args.aim is not None:  # the person holds the code inside a finder
            off = [side * args.aim / 0.15 / max(room, 1) for side, room in zip(off, spare)]
        place = tuple(int(min(max(room * (0.5 + part), 0), room)) for room, part in zip(spare, off))

    phase = rng.uniform(0, 1 / args.fps)
    late = rng.uniform(0, 40 * code_time) if args.late_ms is None else args.late_ms / 1000.0
    late = min(late, max(0.0, (manifest["count"] - manifest["blockCount"] - 20) * code_time))
    if args.still:
        late = 0.0
    stats = {
        "cameraFps": args.fps, "codesPerSecond": 1 / code_time, "pxPerModule": args.px_per_module, "blur": args.blur,
        "exposureMs": args.exposure_ms, "readoutMs": args.readout_ms, "pose": pose, "startedAtCode": late / code_time,
        "frames": 0, "clean": 0, "mixed": 0, "cleanRead": 0, "mixedRead": 0, "emitTimes": [], "ranOut": False,
    }
    recorded = []
    if args.record:
        Path(args.record).mkdir(parents=True, exist_ok=True)
    film = open(args.film, "wb") if args.film else None

    def finish():
        if film:
            film.close()
        if args.stats:
            Path(args.stats).write_text(json.dumps(stats) + "\n")
        if args.record:
            copied = ("name", "contentLength", "contentSha256", "compressed", "blobLength", "blockSize", "blockCount", "version", "modules")
            record = {key: manifest[key] for key in copied if key in manifest}
            record.update({key: stats[key] for key in ("cameraFps", "codesPerSecond", "pxPerModule", "blur", "exposureMs", "readoutMs", "ranOut")})
            record["sensor"] = list(sensor) if sensor else None
            record["readByZxing"] = read_codes
            record["frames"] = recorded
            (Path(args.record) / "record.json").write_text(json.dumps(record) + "\n")

    frame = 0
    while True:
        t0 = late + phase + frame / args.fps
        if args.still:
            t0 = (frame + 0.5) * code_time - (sweep + exposure) / 2  # the whole frame falls inside one code
        if t0 - late > args.limit_seconds or (args.frames is not None and frame >= args.frames):
            break
        starts = t0 + row_start
        ends = starts + exposure
        first_code = manifest["start"] + int(math.floor(starts[0] / code_time))
        last_code = manifest["start"] + int(math.floor((ends[-1] - 1e-9) / code_time))
        if not screen.has(last_code):
            stats["ranOut"] = True
            break

        shake = args.shake
        transform = homography(
            size, scale,
            pose["rotate"] + rng.normal(0, 0.15 * shake), pose["tilt_x"] + rng.normal(0, 0.3 * shake), pose["tilt_y"] + rng.normal(0, 0.3 * shake),
            rng.normal(0, 1.5 * shake * supersample, 2), raster,
        )
        light = np.zeros((raster, raster), np.float32)
        visible = []  # (code, its share of the frame's exposure)
        for code in range(first_code, last_code + 1):
            on = (code - manifest["start"]) * code_time
            weight = np.clip(np.minimum(ends, on + code_time) - np.maximum(starts, on), 0, None) / exposure
            if weight.max() <= 0:
                continue
            visible.append((code, round(float(weight.mean()), 4)))
            warped = cv2.warpPerspective(screen.light(code), transform, (raster, raster), flags=cv2.INTER_NEAREST, borderMode=cv2.BORDER_CONSTANT, borderValue=page_light)
            light += warped * weight.astype(np.float32)[:, None]
        light = cv2.GaussianBlur(light, (0, 0), args.blur * supersample) if args.blur > 0 else light
        image = cv2.resize(light, (out, out), interpolation=cv2.INTER_AREA)
        exposure_gain = gain * (1 + rng.normal(0, 0.02))
        image = image * shade * exposure_gain
        if sensor:
            # the whole camera frame: the page goes on around the view; a phone held upright delivers the scene
            # turned by a quarter
            inset = (out - view) // 2
            turned = cv2.rotate(image[inset:inset + view, inset:inset + view], cv2.ROTATE_90_COUNTERCLOCKWISE)
            whole = np.full((sensor[1], sensor[0]), page_light * exposure_gain, np.float32)
            whole[place[1]:place[1] + view, place[0]:place[0] + view] = turned
            image = whole
        image = linear_to_srgb(image) * 255.0 + rng.normal(0, args.noise, image.shape)
        image = np.clip(np.rint(image), 0, 255).astype(np.uint8)

        if args.dump and frame < 12:
            Path(args.dump).mkdir(parents=True, exist_ok=True)
            cv2.imwrite(str(Path(args.dump) / f"camera-{frame:04d}-{'mixed' if len(visible) > 1 else 'clean'}.png"), image)

        texts = [r.text for r in zxingcpp.read_barcodes(image, formats=zxingcpp.BarcodeFormat.QRCode) if r.valid] if read_codes else []
        kind = "mixed" if len(visible) > 1 else "clean"
        stats["frames"] += 1
        stats[kind] += 1
        if texts:
            stats[kind + "Read"] += 1
        if args.record:
            name = f"camera-{frame:06d}.pgm"  # one byte per pixel after a three-line header: nothing to decode
            cv2.imwrite(str(Path(args.record) / name), image)
            recorded.append({
                "file": name, "kind": kind, "time": round(t0 - late + sweep + exposure, 4),
                "codes": [code for code, _ in visible], "shares": [share for _, share in visible],
                "zxing": len(texts) if read_codes else None,
            })
        if film:
            film.write(cv2.imencode(".jpg", cv2.cvtColor(image, cv2.COLOR_GRAY2BGR), [cv2.IMWRITE_JPEG_QUALITY, 92])[1].tobytes())
        if keep:
            frame += 1
            continue
        try:
            for text in texts:
                sys.stdout.write(text + "\n")
                stats["emitTimes"].append(round(t0 - late + sweep + exposure, 4))
            sys.stdout.flush()
        except BrokenPipeError:
            # the decoder finished and closed its input: the transfer is complete
            finish()
            sys.stderr.close()
            return
        frame += 1

    finish()
    try:
        sys.stdout.close()
    except BrokenPipeError:
        pass


if __name__ == "__main__":
    main()
