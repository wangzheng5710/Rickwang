"""Generate the PNG app icons for 工时簿.

Run from the project root:
    python tools/make_icons.py

Requires Pillow and numpy. The artwork is drawn at 4x and downsampled so the
lines stay crisp at every size.
"""
from __future__ import annotations

from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "icons"

TOP_LEFT = (61, 123, 255)     # #3D7BFF
BOTTOM_RIGHT = (107, 69, 245)  # #6B45F5
SUPERSAMPLE = 4


def gradient_background(size: int) -> Image.Image:
    """Diagonal gradient built with numpy, full-bleed."""
    axis = (np.arange(size, dtype=np.float32) + 0.5) / size
    xx, yy = np.meshgrid(axis, axis)
    t = np.clip((xx + yy) / 2.0, 0.0, 1.0)[..., None]
    start = np.array(TOP_LEFT, dtype=np.float32)
    end = np.array(BOTTOM_RIGHT, dtype=np.float32)
    rgb = start + (end - start) * t
    return Image.fromarray(rgb.astype(np.uint8), "RGB")


def draw_glyph(image: Image.Image, scale: float = 1.0) -> None:
    """White clock + ledger line, coordinates in a 64×64 design grid."""
    draw = ImageDraw.Draw(image)
    size = image.width
    unit = size / 64.0

    def point(x: float, y: float) -> tuple[float, float]:
        return (
            (32.0 + (x - 32.0) * scale) * unit,
            (32.0 + (y - 32.0) * scale) * unit,
        )

    stroke = 4.0 * unit * scale

    # Clock ring.
    center_x, center_y = point(32.0, 28.5)
    radius = 14.0 * unit * scale
    draw.ellipse(
        [center_x - radius, center_y - radius, center_x + radius, center_y + radius],
        outline=(255, 255, 255),
        width=int(round(stroke)),
    )

    # Clock hands.
    p1 = point(32.0, 20.0)
    p2 = point(32.0, 28.5)
    p3 = point(37.6, 32.5)
    draw.line([p1, p2, p3], fill=(255, 255, 255), width=int(round(stroke)), joint="curve")
    cap = stroke / 2.0
    for px, py in (p1, p3):
        draw.ellipse([px - cap, py - cap, px + cap, py + cap], fill=(255, 255, 255))

    # Ledger line underneath.
    x1, y1 = point(22.0, 48.5)
    x2, y2 = point(42.0, 48.5)
    bar_half = 1.5 * unit * scale
    draw.rounded_rectangle(
        [x1, y1 - bar_half, x2, y2 + bar_half],
        radius=bar_half,
        fill=(255, 255, 255),
    )


def make_icon(size: int, filename: str, content_scale: float = 1.0) -> None:
    hi = size * SUPERSAMPLE
    image = gradient_background(hi)
    draw_glyph(image, scale=content_scale)
    image = image.resize((size, size), Image.Resampling.LANCZOS)
    OUT.mkdir(parents=True, exist_ok=True)
    target = OUT / filename
    image.save(target, "PNG", optimize=True)
    print(f"wrote {target} ({size}x{size}, {target.stat().st_size} bytes)")


def main() -> None:
    make_icon(180, "apple-touch-icon.png")
    make_icon(192, "icon-192.png")
    make_icon(512, "icon-512.png")
    # Maskable icons should keep the glyph inside the central safe zone.
    make_icon(512, "icon-maskable-512.png", content_scale=0.88)


if __name__ == "__main__":
    main()
