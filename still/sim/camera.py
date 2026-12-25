"""A picture on a screen, and a phone's camera that films it.

Physics first: the light of the screen's red, green and blue dots, the lens, the view at an angle, the sensor with its colour mosaic and
its noise. Then what a phone makes of it: colours, noise reduction, tone curve, sharpening, and colour at half the resolution. All blur is
given in camera pixels. The values in PRESETS span what is known about iPhones; no measurement of a real one with this picture exists.
'film' and 'album' lose as much colour as was measured in videos and photos that iPhones took of other colourful codes on screens.
"""

import cv2
import numpy as np

SAMPLES = 12  # the light of the screen is sampled this finely, per pixel of the picture

# How much of each colour of the screen each raw colour of the camera sees (rows: camera; columns: screen).
CROSSTALK = np.array([[0.80, 0.17, 0.03], [0.12, 0.76, 0.12], [0.02, 0.16, 0.82]], np.float32)

# scale: camera pixels per pixel of the picture. The rest is explained at the functions that take it.
PRESETS = {
    'plain': dict(scale=4.2),
    'large': dict(scale=6.5, quad=True),
    'quad': dict(scale=4.6, quad=True),  # the 2x view of a 48-megapixel sensor: brightness finer than colour
    'photo': dict(scale=4.0, image=dict(noise_reduction=0.8, sharpen=1.0, tone=0.4, local=0.15)),
    'smooth': dict(scale=4.0, image=dict(noise_reduction=1.5, sharpen=1.4)),  # heavy noise reduction
    'soft': dict(scale=4.2, lens=2.4),  # not quite in focus
    'dim': dict(scale=4.2, lens=1.4, full_well=1500, exposure=0.35),
    'corner': dict(scale=4.2, lens=0.9, corner=2.6),  # sharp in the middle, soft towards one corner
    'phone': dict(scale=4.0, screen='oled', ratio=3, flicker=dict(depth=0.15, share=0.2, period=520, shutter=800)),  # shown by another phone
    'bands': dict(scale=4.6, quad=True, flicker=dict(depth=1, share=0.5, period=700, shutter=1000)),  # a dimmed screen that is off half the time
    'lamp': dict(scale=4.6, quad=True, lamp=(3, 12)),  # reflected in the screen
    'bright': dict(scale=4.6, quad=True, exposure=1, image=dict(target=1.1)),  # overexposed: white is cut off
    'angle': dict(scale=4.6, quad=True, look=dict(roll=45, tilt=(15, 15), distance=2)),  # from nearby, turned, and not straight above
    'film': dict(scale=5.2, image=dict(tone=0.4, local=0.15, noise_reduction=0.8, sharpen=0.5, sharpen_sigma=1.4, noise=1.5,
                                       colour_blur=(1.5, 1.8), colour_noise=11, grain=1.5, suppress=0.4, moire=8)),
    'album': dict(scale=6.6, image=dict(tone=0.5, local=0.2, noise_reduction=0.8, sharpen=0.5, sharpen_sigma=1.4, noise=1.5,
                                        colour_blur=(2.44, 2.94), colour_noise=11, grain=1.8, suppress=0.4, moire=8)),
}


def to_srgb(light):
    light = np.clip(np.asarray(light, np.float32), 0, None)
    return np.where(light <= 0.0031308, light * 12.92, 1.055 * np.maximum(light, 1e-9) ** (1 / 2.4) - 0.055).astype(np.float32)


def screen_light(picture, screen='lcd', ratio=1, contrast=1000):
    """Three planes of light. `ratio` screen pixels show one pixel of the picture; the dots of the three colours sit side by side."""
    light = (np.asarray(picture, np.float32) / 255) ** 2.2 * (1 - 1 / contrast) + 1 / contrast
    n = SAMPLES // ratio
    planes = []
    for c in range(3):
        plane = np.repeat(np.repeat(light[:, :, c], SAMPLES, 0), SAMPLES, 1)
        if screen == 'lcd':  # stripes, and a dark line between the rows
            mask = np.zeros((n, n), np.float32)
            for x in range(n):
                mask[:, x] = np.clip(min(x + 1, (c + 1) * n / 3) - max(x, c * n / 3), 0, 1)
            if n >= 4:
                mask[-1, :] *= 0.4 if n >= 8 else 0.7
        elif screen == 'oled':  # as in phones: green in every pixel, red and blue in every other one
            mask = np.zeros((2 * n, 2 * n), np.float32)
            for y in range(2):
                for x in range(2):
                    cell = mask[y * n:(y + 1) * n, x * n:(x + 1) * n]
                    if c == 1:
                        cell[n // 4:n // 4 + max(1, n // 2), :max(1, n // 2)] = 1
                    elif (c == 0) == ((x + y) % 2 == 0):
                        cell[n // 4:, n // 2:] = 1
        else:
            raise ValueError(screen)
        mask /= mask.mean()
        repeat = [-(-plane.shape[i] // mask.shape[i]) for i in (0, 1)]
        planes.append(plane * np.tile(mask, repeat)[:plane.shape[0], :plane.shape[1]])
    return planes


def view(width, height, scale, tilt=(3, 4), roll=2.0, distance=4.0, warp=0.6, seed=0):
    """Which place of the picture each camera pixel sees. tilt: how far the screen leans, about the level and about the upright line through its
    middle; roll: how far the picture is turned; all in degrees. distance: in widths of the picture; warp: bends that no flat view explains."""
    rng = np.random.default_rng(seed)
    ax, ay, az = np.radians([tilt[0], tilt[1], roll])
    turn_x = np.array([[1, 0, 0], [0, np.cos(ax), -np.sin(ax)], [0, np.sin(ax), np.cos(ax)]])
    turn_y = np.array([[np.cos(ay), 0, np.sin(ay)], [0, 1, 0], [-np.sin(ay), 0, np.cos(ay)]])
    turn_z = np.array([[np.cos(az), -np.sin(az), 0], [np.sin(az), np.cos(az), 0], [0, 0, 1]])
    turn = turn_z @ turn_y @ turn_x
    away = distance * width
    middle = np.array([[1, 0, -width / 2], [0, 1, -height / 2], [0, 0, 1]])
    pose = np.array([[turn[0, 0], turn[0, 1], 0], [turn[1, 0], turn[1, 1], 0], [turn[2, 0], turn[2, 1], away]])
    corners = pose @ middle @ np.array([[0, width, width, 0], [0, 0, height, height], [1, 1, 1, 1]])
    room = max(1.06 * max(width, height), 2 * away * np.abs(corners[:2] / corners[2]).max())  # it takes more when it is turned
    n = int(np.ceil(room * scale + 24)) // 4 * 4
    lens = np.array([[scale * away, 0, n / 2 + rng.uniform(-.5, .5)], [0, scale * away, n / 2 + rng.uniform(-.5, .5)], [0, 0, 1]])
    back = np.linalg.inv(lens @ pose @ middle)
    y, x = np.mgrid[0:n, 0:n].astype(np.float32)
    if warp:
        u, v = x / n * 2 - 1, y / n * 2 - 1
        k = rng.normal(0, warp, (2, 6))
        bends = [u * u, u * v, v * v, u * (u * u + v * v), v * (u * u + v * v), np.sin(2.2 * v + k[0, 5])]
        x = x + sum(k[0, i] * b for i, b in enumerate(bends))
        y = y + sum(k[1, i] * b for i, b in enumerate(bends))
    w = back[2, 0] * x + back[2, 1] * y + back[2, 2]
    return (((back[0, 0] * x + back[0, 1] * y + back[0, 2]) / w).astype(np.float32),
            ((back[1, 0] * x + back[1, 1] * y + back[1, 2]) / w).astype(np.float32))


def blur(planes, scale, lens=0.6, defocus=0.6):
    """What the lens and the size of a camera pixel do. lens: sigma; defocus: radius; both in camera pixels."""
    unit = SAMPLES / scale
    out = []
    for plane in planes:
        if defocus * unit > 0.4:
            r = defocus * unit
            m = int(np.ceil(r)) + 1
            y, x = np.mgrid[-m:m + 1, -m:m + 1]
            disc = np.clip(r + 0.5 - np.hypot(x, y), 0, 1).astype(np.float32)
            plane = cv2.filter2D(plane, -1, disc / disc.sum(), borderType=cv2.BORDER_REPLICATE)
        box = max(1, int(round(unit)))
        plane = cv2.blur(plane, (box, box), borderType=cv2.BORDER_REPLICATE)
        if lens * unit > 0.2:
            plane = cv2.GaussianBlur(plane, (0, 0), lens * unit, borderType=cv2.BORDER_REPLICATE)
        out.append(plane)
    return out


def flicker_bands(rows, phase, depth, share, period, shutter):
    """How bright each row of the camera is when the light of the screen dips again and again: the rows are exposed one after the other, and
    none of them long enough to see the average. depth: how much light a dip takes; share: how much of the time it takes; period, shutter:
    time from dip to dip, and time that a row is exposed, both in rows."""
    start = np.arange(rows) + phase * period
    lost = lambda t: np.floor(t / period) * share * period + np.minimum(t % period, share * period)  # time within dips until t
    light = 1 - depth * (lost(start + shutter) - lost(start)) / shutter
    return (light / (1 - depth * share)).astype(np.float32)


def expose(planes, gx, gy, full_well=6000, exposure=0.5, read_noise=3, quad=False, around=1, flicker=None, lamp=None, seed=1):
    """The mosaic of raw colours, 0..1. exposure: the share of the full well (in electrons) that white fills; around: the light of the page around
    the picture, where 1 is white like the sender's; flicker: see flicker_bands; lamp: how bright the reflection of one is in its middle, where 1
    is white, and how wide (sigma), in pixels of the picture."""
    rng = np.random.default_rng(seed)
    at = (gx * SAMPLES - 0.5, gy * SAMPLES - 0.5)
    light = np.stack([cv2.remap(p, *at, cv2.INTER_LINEAR, borderMode=cv2.BORDER_CONSTANT, borderValue=around) for p in planes], -1)
    if flicker:
        light *= flicker_bands(len(light), np.random.default_rng(seed + 1).uniform(), **flicker)[:, None, None]
    if lamp:
        away = (gx - 0.65 * planes[0].shape[1] / SAMPLES) ** 2 + (gy - 0.4 * planes[0].shape[0] / SAMPLES) ** 2
        light += lamp[0] * np.exp(-away / (2 * lamp[1] ** 2))[..., None]
    raw = light @ CROSSTALK.T
    y, x = np.mgrid[0:gx.shape[0], 0:gx.shape[1]]
    if quad:
        y, x = y // 2, x // 2
    colour = np.where((y % 2 == 0) & (x % 2 == 0), 0, np.where((y % 2 == 1) & (x % 2 == 1), 2, 1))
    electrons = np.clip(np.take_along_axis(raw, colour[..., None], 2)[..., 0] * exposure, 0, 1) * full_well
    electrons = electrons + rng.normal(0, 1, electrons.shape) * np.sqrt(electrons + read_noise ** 2)
    return np.clip(electrons / full_well, 0, 1).astype(np.float32), colour


def fill_colours(mosaic, colour, quad=False):
    if quad:  # blocks of 2 x 2 equal colours: a smooth fill, a little finer for green
        out = np.zeros((*mosaic.shape, 3), np.float32)
        for c in range(3):
            there = (colour == c).astype(np.float32)
            sigma = 1.15 if c == 1 else 1.7
            out[..., c] = cv2.GaussianBlur(mosaic * there, (0, 0), sigma) / np.maximum(cv2.GaussianBlur(there, (0, 0), sigma), 1e-4)
        return out
    # OpenCV names the pattern by its second row and column: RGGB is "BayerBG"
    return cv2.demosaicing(np.clip(mosaic * 65535, 0, 65535).astype(np.uint16), cv2.COLOR_BayerBG2RGB_EA).astype(np.float32) / 65535


def develop(rgb, exposure=0.5, target=0.5, noise_reduction=0.5, sharpen=0.6, sharpen_sigma=1.2, tone=0.25, local=0.08, noise=0,
            colour_blur=None, colour_noise=0, grain=1.2, suppress=0, moire=0, seed=2):
    """What the phone makes of the raw colours. Returns brightness, and Cb and Cr at half the size (BT.601, full range), 8 bits.

    target: how bright white becomes, where 1 is the most that a photo can show; above that it is cut off. noise_reduction, tone, local, sharpen:
    how strong the noise reduction, the tone curve, the gain that differs from place to place, and the sharpening are; sharpen_sigma: how far
    the last one reaches.

    noise, colour_noise: added to brightness and to colour, in steps of 1/255; grain: how coarse the latter is. colour_blur: sigma of Cb and
    of Cr, everything together, in camera pixels; without it colour is blurred as noise_reduction says. suppress: how much of the colour
    goes at sharp edges. moire: a pattern of false colours, in steps of 1/255, that is another one in every photo."""
    rng = np.random.default_rng(seed)
    matrix = 0.85 * np.linalg.inv(CROSSTALK) + 0.15 * np.eye(3)  # not quite the inverse, as in any camera
    x = np.clip(rgb @ matrix.T.astype(np.float32), 0, None) / exposure * target
    h, w = x.shape[:2]
    if local:  # local tone mapping: a smooth gain
        field = cv2.resize(rng.normal(0, local, (5, 5)).astype(np.float32), (w, h), interpolation=cv2.INTER_CUBIC)
        x = x * np.exp(field)[..., None]
    y = np.clip(to_srgb(np.clip(x, 0, 1.2)), 0, 1)
    y = y + tone * (y * y * (3 - 2 * y) - y)
    ycc = cv2.cvtColor(y.astype(np.float32), cv2.COLOR_RGB2YCrCb)
    if suppress:
        slope = np.hypot(cv2.Sobel(ycc[..., 0], -1, 1, 0), cv2.Sobel(ycc[..., 0], -1, 0, 1)) / 8
        ycc[..., 1:] = 0.5 + (ycc[..., 1:] - 0.5) * (1 - suppress * np.clip(slope / 0.12, 0, 1))[..., None]
    if noise_reduction:
        ycc[..., 0] = cv2.bilateralFilter(ycc[..., 0], 5, 0.04 * noise_reduction, 1.0)
    for c in (1, 2):
        sigma = 0.4 + 0.9 * noise_reduction if noise_reduction else 0
        if colour_blur:  # filling in the colours and halving the size have blurred by about 0.7 and 0.58 pixels
            sigma = np.sqrt(max(0.1, colour_blur[2 - c] ** 2 - 0.7 ** 2 - 0.58 ** 2))
        if sigma:
            ycc[..., c] = cv2.GaussianBlur(ycc[..., c], (0, 0), sigma)
        if colour_noise:
            grains = cv2.GaussianBlur(rng.normal(0, 1, (h, w)).astype(np.float32), (0, 0), grain)
            ycc[..., c] += grains / grains.std() * colour_noise / 255
    if moire:
        v, u = np.mgrid[0:h, 0:w].astype(np.float32)
        waves = np.sin(2 * np.pi * (u / 23 + v / 60) + rng.uniform(0, 6)) * moire / 255
        ycc[..., 2] += waves
        ycc[..., 1] -= 0.8 * waves
    if sharpen:
        soft = cv2.GaussianBlur(ycc[..., 0], (0, 0), sharpen_sigma)
        ycc[..., 0] = np.clip(ycc[..., 0] + np.clip(sharpen * (ycc[..., 0] - soft), -0.18, 0.18), 0, 1)
    if noise:
        ycc[..., 0] += rng.normal(0, noise / 255, (h, w))
    byte = lambda plane: np.round(np.clip(plane, 0, 1) * 255).astype(np.uint8)
    half = lambda c: byte(cv2.resize(ycc[..., c], (w // 2, h // 2), interpolation=cv2.INTER_AREA))
    return byte(ycc[..., 0]), np.dstack([half(2), half(1)])


def shoot(picture, scale=4.2, screen='lcd', ratio=1, lens=0.6, defocus=0.6, corner=None, quad=False, look=None, image=None, exposure=0.5,
          seed=0, **sensor):
    """One frame of the camera around the picture. Returns (brightness, colour) as `develop` does.
    corner: blur (sigma) that is reached in one corner; look: arguments of `view`; image: arguments of `develop`."""
    light = screen_light(picture, screen, ratio)
    planes = blur(light, scale, lens, defocus)
    if corner:
        soft = blur(light, scale, corner, defocus)
        h, w = planes[0].shape
        y, x = np.mgrid[0:h, 0:w].astype(np.float32)
        a = np.clip(((x / w * 2 - 1.25) ** 2 + (y / h * 2 - 1.25) ** 2) / 3.1, 0, 1)
        planes = [(1 - a) * p + a * q for p, q in zip(planes, soft)]
    gx, gy = view(picture.shape[1], picture.shape[0], scale, seed=seed, **(look or {}))
    mosaic, colour = expose(planes, gx, gy, quad=quad, exposure=exposure, seed=seed + 100, **sensor)
    return develop(fill_colours(mosaic, colour, quad), exposure=exposure, seed=seed + 200, **(image or {}))
