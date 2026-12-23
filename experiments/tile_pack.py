"""Packed tile rasters: the on-disk form of the Earth world's tiles (numpy only).

A raw 2K tile is 35 MB, and Earth has some three thousand of them. Packed, a tile is about a
quarter of that:

  heights  16-bit steps of HEIGHT_STEP from HEIGHT_OFFSET (4 mm of error at most), differenced
           down and then across so smooth ground becomes small numbers, split into a low-byte
           and a high-byte plane, gzipped.                                   <id>.height.u16z
  bytes    (masks, climate, ice) one plane per channel, each differenced across, gzipped.
                                                             <id>.masks.u8z, <id>.climate.u8z, <id>.ice.u8z

Every tile of one world packs with the same offset and step, so two tiles that share an edge
sample still share it exactly after packing. The defaults below are the generated worlds' and the
older tiles'; Earth's map tiles pass their own (offset -576 m, step 1/64 m, to hold the sea floor's
whole depth), and so do close-ups, and each tile's JSON names them (`packed`).
viewer/src/tilePack.js is the reader; the two must agree, and tests/test_tile_pack.py pins a small tile's bytes for both.
"""

from __future__ import annotations

import gzip

import numpy as np

HEIGHT_OFFSET = -64.0  # world metres; the default's sea floor stops at -55 (Earth's map tiles pass -576)
HEIGHT_STEP = 1.0 / 128.0  # world metres; 16 bits reach +448 m, Everest is 265


def _gz(data: bytes) -> bytes:
    return gzip.compress(data, compresslevel=6, mtime=0)


def quantise_heights(h: np.ndarray, offset: float = HEIGHT_OFFSET, step: float = HEIGHT_STEP) -> np.ndarray:
    return np.clip(np.rint((h.astype(np.float64) - offset) / step), 0, 65535).astype(np.uint16)


def pack_heights(h: np.ndarray, offset: float = HEIGHT_OFFSET, step: float = HEIGHT_STEP) -> bytes:
    """(n, n) float heights -> packed bytes. A world with no neighbours (a close-up) may use
    its own offset and step, recorded in its JSON, and so may Earth's map tiles (-576, 1/64); the
    defaults are for generated worlds and older tiles, and one world's tiles must all use the same."""
    d = quantise_heights(h, offset, step)
    d[1:, :] = d[1:, :] - d[:-1, :].copy()  # uint16 arithmetic wraps, and the reader's does too
    d[:, 1:] = d[:, 1:] - d[:, :-1].copy()
    return _gz((d & 255).astype(np.uint8).tobytes() + (d >> 8).astype(np.uint8).tobytes())


def unpack_heights(data: bytes, n: int, offset: float = HEIGHT_OFFSET, step: float = HEIGHT_STEP) -> np.ndarray:
    """Packed bytes -> (n, n) float32 heights; pass the offset and step the tile was packed with
    (its JSON's `packed`) when they are not the defaults."""
    raw = np.frombuffer(gzip.decompress(data), dtype=np.uint8)
    d = raw[: n * n].astype(np.uint16) | (raw[n * n :].astype(np.uint16) << 8)
    d = np.cumsum(d.reshape(n, n), axis=1, dtype=np.uint16)
    d = np.cumsum(d, axis=0, dtype=np.uint16)
    return (d.astype(np.float32) * np.float32(step) + np.float32(offset)).astype(np.float32)


def pack_planes(a: np.ndarray) -> bytes:
    """(n, n, c) uint8 -> packed bytes."""
    planes = []
    for c in range(a.shape[2]):
        d = a[..., c].astype(np.uint8).copy()
        d[:, 1:] = d[:, 1:] - a[:, :-1, c]
        planes.append(d.tobytes())
    return _gz(b"".join(planes))


def unpack_planes(data: bytes, n: int, channels: int = 4) -> np.ndarray:
    raw = np.frombuffer(gzip.decompress(data), dtype=np.uint8).reshape(channels, n, n)
    return np.ascontiguousarray(np.moveaxis(np.cumsum(raw, axis=2, dtype=np.uint8), 0, -1))
