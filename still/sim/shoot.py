"""Films a picture with the simulated camera, for the tests.

    python3 still/sim/shoot.py picture.png out/ --preset quad --shots 3 --frame 4032x3024

Writes out/shot-1.nv12 … (brightness, then Cb and Cr in turns at half the size) and out/shots.json, which says how to read them. With --jpeg
also out/shot-1.jpg …, as a phone's photo. With --y4m also out/shots.y4m, which Chromium takes for its camera:
--use-fake-device-for-media-stream --use-file-for-fake-video-capture=out/shots.y4m. Needs numpy and opencv-python-headless.
"""

import argparse
import json
import pathlib

import cv2
import numpy as np

import camera

cv2.setNumThreads(1)


def in_frame(brightness, colour, width, height, rng):
    """Puts the frame around the picture into a whole camera frame: the white page, the edge of the screen, a dark room."""
    y = np.full((height, width), 34, np.float32)
    n = brightness.shape[0]
    page = np.median(brightness[:4])
    x0, y0 = ((width - n) // 4 * 2, (height - n) // 4 * 2)
    if x0 < 0 or y0 < 0:
        raise SystemExit(f'the picture takes {n} pixels and does not fit into {width} x {height}')
    pad = min(n // 6, x0, y0) if min(x0, y0) > 0 else 0
    y[max(0, y0 - pad):y0 + n + pad, max(0, x0 - 2 * pad):x0 + n + 2 * pad] = page
    y = cv2.GaussianBlur(y, (0, 0), 3) + rng.normal(0, 1.2, y.shape)
    y = np.round(np.clip(y, 0, 255)).astype(np.uint8)
    c = np.full((height // 2, width // 2, 2), 128, np.uint8)
    y[y0:y0 + n, x0:x0 + n] = brightness
    c[y0 // 2:(y0 + n) // 2, x0 // 2:(x0 + n) // 2] = colour
    return y, c


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('picture')
    parser.add_argument('out')
    parser.add_argument('--preset', default='plain', choices=camera.PRESETS)
    parser.add_argument('--shots', type=int, default=1)
    parser.add_argument('--scale', type=float, help='camera pixels per pixel of the picture')
    parser.add_argument('--defocus', type=float, help='how far out of focus: the radius, in camera pixels, of the disc that a point becomes')
    parser.add_argument('--frame', help='size of the whole camera frame, such as 4032x3024; without it only the part around the picture')
    parser.add_argument('--turn', type=int, default=0, choices=(0, 90, 180, 270), help='turns the camera')
    parser.add_argument('--seed', type=int, default=1)
    parser.add_argument('--jpeg', type=int, metavar='QUALITY')
    parser.add_argument('--y4m', action='store_true')
    a = parser.parse_args()
    picture = cv2.imread(a.picture, cv2.IMREAD_COLOR)
    if picture is None:
        raise SystemExit(f'cannot read {a.picture}')
    picture = np.rot90(picture[..., ::-1], a.turn // 90).astype(np.float32)
    settings = dict(camera.PRESETS[a.preset])
    if a.scale:
        settings['scale'] = a.scale
    if a.defocus:
        settings['defocus'] = a.defocus
    out = pathlib.Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    films, files = [], []
    for k in range(a.shots):  # a hand never holds still: each shot is a little different
        rng = np.random.default_rng(1000 * a.seed + k)
        look = {'tilt': (0, 0), 'roll': 0, **settings.get('look', {})}
        look.update(tilt=tuple(rng.normal(look['tilt'], 3)), roll=rng.normal(look['roll'], 1.5))
        shot = camera.shoot(picture, **{**settings, 'scale': settings['scale'] * (1 + rng.normal(0, .01)), 'look': look}, seed=10 * a.seed + k)
        if a.frame:
            shot = in_frame(*shot, *map(int, a.frame.split('x')), rng)
        films.append(shot)
        files.append(f'shot-{k + 1}.nv12')
        (out / files[-1]).write_bytes(shot[0].tobytes() + shot[1].tobytes())
        if a.jpeg:
            half = [cv2.resize(shot[1][..., c], shot[0].shape[::-1], interpolation=cv2.INTER_LINEAR) for c in (1, 0)]
            cv2.imwrite(str(out / f'shot-{k + 1}.jpg'), cv2.cvtColor(np.dstack([shot[0], *half]), cv2.COLOR_YCrCb2BGR), [cv2.IMWRITE_JPEG_QUALITY, a.jpeg])
    height, width = films[0][0].shape
    if any(f[0].shape != (height, width) for f in films):  # without --frame the sizes differ a little
        height, width = None, None
    (out / 'shots.json').write_text(json.dumps({
        'format': 'NV12', 'bt601': True, 'limited': False, 'preset': a.preset, 'scale': settings['scale'],
        'shots': [{'file': f, 'width': s[0].shape[1], 'height': s[0].shape[0]} for f, s in zip(files, films)]}, indent=2) + '\n')
    if a.y4m:
        if not width:
            raise SystemExit('--y4m needs --frame')
        with open(out / 'shots.y4m', 'wb') as f:
            f.write(f'YUV4MPEG2 W{width} H{height} F30:1 Ip A1:1 C420jpeg XCOLORRANGE=FULL\n'.encode())
            for y, c in films:
                f.write(b'FRAME\n' + y.tobytes() + c[..., 0].tobytes() + c[..., 1].tobytes())
    for f, (y, _) in zip(files, films):
        print(f, f'{y.shape[1]} x {y.shape[0]}')


main()
