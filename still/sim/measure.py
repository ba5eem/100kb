"""Measures how much information photos of a known picture carry, and what other settings of the reader would make of them.

    python3 still/sim/measure.py photos/ picture.bin
    python3 still/sim/measure.py photos/ picture.bin --set TRUST=0.2 --set TRUST=0.2,REACH=18

photos/ has a shots.json, as shoot.py and the scanner ("Save test pictures", unpacked) write it. picture.bin is the payload, see draw.mjs. The
names of the settings are in ../core/solve.h. For each number of photos: how many bits per module the reader says it has got from the light
alone, how many it really has, how many it says in the end, when filter and error correction have helped each other, and whether the content
came out. --effort is that of lux_solve: 4 by default, as for a photo after which no other follows, 3 as with the camera running. Needs clang
and numpy.
"""

import argparse
import ctypes
import json
import multiprocessing
import pathlib
import re
import shutil
import subprocess
import tempfile

import numpy as np

CORE = pathlib.Path(__file__).resolve().parent.parent / 'core'
SCALE, SAYS = 1, 3  # places in lux_info, see ../core/include/lux.h
COLUMN, COLUMNS_PER_BIT = 1520, 272  # of the error-correcting code


def build(folder):
    library = pathlib.Path(folder) / 'lux.so'
    compiler = shutil.which('clang-18') or 'clang'  # as ../core/build-wasm.sh takes it
    subprocess.run([compiler, '-O3', '-march=native', '-ffast-math', '-DLUX_TEST', '-shared', '-fPIC', '-o', library, CORE / 'lux.c', '-lm'], check=True)
    return str(library)


def names():
    block = re.search(r'enum \{\s*ROUNDS_FIRST.*?SETTINGS', (CORE / 'solve.h').read_text(), re.S).group()
    return re.findall(r'^\s*([A-Z_]+),', block, re.M)


def pointer(array):
    return array.ctypes.data_as(ctypes.c_void_p)


def measure(job):
    library, folder, payload, settings, effort = job
    lux = ctypes.CDLL(library)
    lux.lux_info.restype = lux.lux_chances.restype = ctypes.POINTER(ctypes.c_float)
    lux.lux_truth.restype = lux.lux_payload.restype = ctypes.POINTER(ctypes.c_uint8)
    known = names()
    for name, value in settings:
        lux.lux_set(known.index(name), ctypes.c_float(value))
    number = next(c for c in range(lux.lux_class_count()) if lux.lux_class_bytes(c) == len(payload))
    lux.lux_encode(number, pointer(np.frombuffer(payload, np.uint8).copy()), pointer(np.zeros(380 * 380 * 3, np.uint8)))  # now it knows the truth
    description = json.loads((folder / 'shots.json').read_text())
    flags = (1 if description['bt601'] else 0) | (2 if description['limited'] else 0)
    lux.lux_reset()
    rows = []
    for shot in description['shots']:
        width, height = shot['width'], shot['height']
        data = np.fromfile(folder / shot['file'], np.uint8)
        y, u = data.ctypes.data, data.ctypes.data + width * height
        half = width // 2
        planes = (u, u + 1, 2 * half, 2) if description['format'] == 'NV12' else (u, u + half * (height // 2), half, 1)
        state = lux.lux_add_planes(ctypes.c_void_p(y), width, height, width, ctypes.c_void_p(planes[0]), ctypes.c_void_p(planes[1]), *planes[2:], flags)
        info = lux.lux_info()
        if state != 2:
            rows.append(f'state {state}')
            continue
        lux.lux_solve(0)
        per_colour = 3 if number < 2 else 2 if number < 4 else 1
        shape = (per_colour * COLUMNS_PER_BIT * COLUMN,)
        chances = np.ctypeslib.as_array(lux.lux_chances(), shape) * (1 - 2.0 * np.ctypeslib.as_array(lux.lux_truth(), shape))
        real = 3 * per_colour * (1 - np.log2(1 + np.exp(np.clip(-chances, -60, 60))).mean())
        says, scale = info[SAYS], info[SCALE]
        done = lux.lux_solve(effort) == 1 and bytes(np.ctypeslib.as_array(lux.lux_payload(), (len(payload),))) == payload
        rows.append(f'{scale:.1f} px, says {says:.2f}, has {real:.2f}, in the end says {info[SAYS]:.2f}{", read" if done else ""}')
    return rows


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('photos', type=pathlib.Path)
    parser.add_argument('payload', type=pathlib.Path)
    parser.add_argument('--set', action='append', default=[], metavar='NAME=value,…')
    parser.add_argument('--effort', type=int, default=4)
    a = parser.parse_args()
    variants = [[]] + [[(n, float(v)) for n, v in (pair.split('=') for pair in text.split(','))] for text in a.set]
    with tempfile.TemporaryDirectory() as folder, multiprocessing.Pool(3, maxtasksperchild=1) as pool:
        library = build(folder)
        for text, rows in zip(['as it is'] + a.set, pool.imap(measure, [(library, a.photos, a.payload.read_bytes(), v, a.effort) for v in variants])):
            print(text)
            for k, row in enumerate(rows):
                print(f'  {k + 1} photos: {row}')


if __name__ == '__main__':
    main()
