#!/usr/bin/env python3
"""build_missile.py: the missile silo's falling missile and blast, from captures/missile_hit.

The capture: a silo fired with cap("missile_hit", 1) on an empty stretch of plains. Frames:
  123-165  launch smoke at the silo (not used)
  228-235  the missile falls straight down, 8 px per frame, nose ending on the target tile's centre;
           its flame alternates between two pictures, 2 frames each
  237-247  a white ring grows on the ground
  248-290  the blast: centre first, then four more 7 frames later (2-tile radius)
The screen doesn't shake and doesn't flash (BG scroll and BLDY stay constant).

Output: <out>/bursts/missile.png        32x32: the two flame pictures side by side, nose at the bottom centre
        <out>/bursts/missile_blast.png  one frame per GBA frame from 236 on, target tile centre = frame centre

  python3 -I tools/build_missile.py [--out assets]
"""
import argparse
import runpy
from pathlib import Path

import numpy as np
from PIL import Image

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
dc = runpy.run_path(str(HERE / "decode_capture.py"), run_name="decode_capture_lib")
ba = runpy.run_path(str(HERE / "build_assets.py"), run_name="build_assets_lib")

BANK, MARGIN = 5, 96
TARGET = (184, 56)                    # centre of the target tile on screen
FALL = (229, 231)                     # a frame of each flame picture
FIRST, LAST = 236, 290                # ring + blast


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--out", default=str(ROOT / "assets"))
    out = Path(ap.parse_args().out) / "bursts"
    out.mkdir(parents=True, exist_ok=True)
    cap = dc["Capture"](ROOT / "captures" / "missile_hit")

    missile = Image.new("RGBA", (32, 32), (0, 0, 0, 0))
    for k, i in enumerate(FALL):
        sp = [s for s in dc["decode_oam"](cap.oam[i]) if s["bank"] == BANK]
        assert len(sp) == 1 and (sp[0]["w"], sp[0]["h"]) == (16, 32), sp
        img = dc["sprite_rgba"](sp[0], cap.vram_for(i), cap.pal[i], True)
        missile.paste(Image.fromarray(img, "RGBA"), (16 * k, 0))
    missile.save(out / "missile.png", optimize=True)

    frames = [dc["render_frame"](cap, i, lambda s: s["bank"] == BANK, margin=MARGIN) for i in range(FIRST, LAST + 1)]
    frames, ext = ba["crop_centered"](frames, [(TARGET[0] + MARGIN, TARGET[1] + MARGIN)] * len(frames))
    size = 2 * ext
    sheet = np.concatenate(frames, axis=1)
    Image.fromarray(sheet, "RGBA").save(out / "missile_blast.png", optimize=True)
    print(f"missile.png 32x32 (2 frames); missile_blast.png {len(frames)} frames of {size}x{size}, blast starts at frame {248 - FIRST}")

    # Check: over the clean background, the sheet must reproduce the screenshots exactly.
    shot = lambda i: np.asarray(Image.open(cap.shot(i)).convert("RGB"))
    x0, y0 = TARGET[0] - ext, TARGET[1] - ext
    bg, bad = shot(300), 0
    for k, f in enumerate(frames):
        x1, y1, sx, sy = min(240, x0 + size), min(160, y0 + size), max(0, x0), max(0, y0)
        part = f[sy - y0:y1 - y0, sx - x0:x1 - x0]
        want = np.where(part[..., 3:] > 0, part[..., :3], bg[sy:y1, sx:x1])
        diff = (want != shot(FIRST + k)[sy:y1, sx:x1]).any(2)
        diff[:, : 146 - sx] = False    # units at the left edge are animated
        bad += int(diff.sum())
    print(f"pixels that differ from the screenshots: {bad}")


if __name__ == "__main__":
    main()
