"""Draw the site's home-screen icons (viewer/public/icons): a mountain on the rim of the Earth.

    uv run python scripts/make_app_icons.py
"""

from __future__ import annotations

from pathlib import Path

from PIL import Image, ImageDraw

OUT = Path(__file__).resolve().parents[1] / "viewer" / "public" / "icons"
SIDE = 2048  # drawn big and scaled down, for smooth edges


def draw() -> Image.Image:
    img = Image.new("RGB", (SIDE, SIDE))
    d = ImageDraw.Draw(img)
    top, low = (13, 27, 52), (74, 132, 184)
    for y in range(SIDE):
        t = min(1.0, y / (SIDE * 0.72))
        d.line([(0, y), (SIDE, y)], fill=tuple(round(a + (b - a) * t) for a, b in zip(top, low)))

    def poly(points: list[tuple[float, float]], color: tuple[int, int, int]) -> None:
        d.polygon([(x * SIDE, y * SIDE) for x, y in points], fill=color)

    # The peak behind, then the front one: a lit side, a side in shadow, and snow on both
    poly([(0.38, 0.78), (0.70, 0.36), (1.02, 0.78)], (92, 108, 128))
    poly([(0.70, 0.36), (1.02, 0.78), (0.74, 0.78)], (66, 80, 101))
    poly([(0.61, 0.478), (0.70, 0.36), (0.79, 0.478), (0.74, 0.455), (0.70, 0.50), (0.66, 0.455)], (226, 236, 245))
    poly([(0.04, 0.80), (0.42, 0.20), (0.80, 0.80)], (128, 116, 104))
    poly([(0.42, 0.20), (0.80, 0.80), (0.47, 0.80)], (84, 78, 80))
    poly([(0.281, 0.42), (0.42, 0.20), (0.44, 0.44), (0.40, 0.40), (0.35, 0.47)], (255, 255, 255))
    poly([(0.42, 0.20), (0.559, 0.42), (0.50, 0.40), (0.44, 0.44)], (200, 215, 232))
    # The Earth's rim: grass, and the sea in front
    d.ellipse([-0.55 * SIDE, 0.67 * SIDE, 1.55 * SIDE, 2.77 * SIDE], fill=(94, 146, 72))
    d.ellipse([-0.75 * SIDE, 0.80 * SIDE, 1.35 * SIDE, 2.90 * SIDE], fill=(36, 104, 158))
    return img


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    big = draw()
    for size in (180, 192, 512):
        big.resize((size, size), Image.LANCZOS).save(OUT / f"icon-{size}.png", optimize=True)
        print(f"icon-{size}.png")


if __name__ == "__main__":
    main()
