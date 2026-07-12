#!/usr/bin/env python3
"""Normalize OG preview PNGs to exact 1200x630."""
from pathlib import Path

from PIL import Image

TARGET_W = 1200
TARGET_H = 630

PATHS = [
    Path("/home/wito/Projects/slopkit-site/og-image.png"),
    Path("/home/wito/Projects/slopkit-hurl/og-image.png"),
    Path("/home/wito/Projects/viber-review/packages/landing/og-image.png"),
    Path("/home/wito/Projects/viber-kit/packages/components/og-image.png"),
]

ORIGINALS = Path("/tmp/cursor/screenshots/scripts/og-captures")

def normalize(path: Path) -> None:
    source = path
    original = ORIGINALS / path.name
    if original.exists() and original.stat().st_size > path.stat().st_size:
        source = original

    with Image.open(source) as im:
        w, h = im.size
        print(f"{path.name}: source {source} {w}x{h}", end=" -> ")
        if w == TARGET_W and h == TARGET_H:
            if source != path:
                im.save(path, format="PNG", optimize=True)
            print("already ok")
            return

        scale = w / TARGET_W
        crop_w = min(w, int(round(TARGET_W * scale)))
        crop_h = min(h, int(round(TARGET_H * scale)))
        cropped = im.crop((0, 0, crop_w, crop_h))
        out = cropped.resize((TARGET_W, TARGET_H), Image.Resampling.LANCZOS)
        out.save(path, format="PNG", optimize=True)
        print(f"{TARGET_W}x{TARGET_H}")


for path in PATHS:
    if not path.exists() and not (ORIGINALS / path.name).exists():
        print(f"skip missing {path}")
        continue
    normalize(path)
