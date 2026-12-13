"""Regenerate ``jpeg_gradient.jpg``, the scripted VNC server's Tight JPEG rect (#7323).

The gradient is the one the ``vnc-jpeg-server`` container paints
(``tests/docker/vnc-jpeg-server/make_pattern.py``) and ``tests/test_vnc.py``
grades: 512x384, ``R = x * 255 // 511``, ``G = y * 255 // 383``, ``B = 160``.
The harness has no JPEG encoder, so the bytes are committed; this script is
only needed to change them. It needs Pillow, which the harness does not depend
on::

    uv run --no-project --with pillow python \
        tests/system/termihub_harness/vnc_assets/make_jpeg_gradient.py

Baseline (not progressive), quality 90, no chroma subsampling: the worst
channel error after decoding is about 2, far inside the grade's tolerance of 32.
"""

from __future__ import annotations

from pathlib import Path

from PIL import Image

GW, GH = 512, 384
OUT = Path(__file__).with_name("jpeg_gradient.jpg")


def main() -> None:
    image = Image.new("RGB", (GW, GH))
    pixels = image.load()
    for y in range(GH):
        green = y * 255 // (GH - 1)
        for x in range(GW):
            pixels[x, y] = (x * 255 // (GW - 1), green, 160)
    image.save(OUT, "JPEG", quality=90, subsampling=0, optimize=False, progressive=False)
    print(f"wrote {OUT} ({OUT.stat().st_size} bytes)")


if __name__ == "__main__":
    main()
