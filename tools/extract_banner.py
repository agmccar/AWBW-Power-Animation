#!/usr/bin/env python3
"""extract_banner.py: pull the power-banner art out of the captures (PLAN.md section 3i).

Shared layers come from the two captures that include BG VRAM (CFG.bgvram, *_bg):
  lines.png   256x160  speed lines (COP backdrop; SCOP streaks), tiles sideways
  fire.png    256x256  SCOP fire (240x160 picture plus its filler edge, seen when it drifts)
  super.png, power.png  256x64  the two halves of the "SUPER POWER" wipe (letters are holes)
Per CO, from the sprite layer of any capture:
  portraits/aw2/aw2_<co>.png  128x160 (AW1 and Dual Strike: split_portraits.py)
  font.png            441x65: A-Z over a-z in 16x32 cells, 17 px apart across and 33 px down

font.png is only written if there is none: the one in use is finished by hand (AW2's power names lack ten letters).

Usage: python3 -I tools/extract_banner.py [-o assets/banner]
Output is ROM-derived: never commit it.
"""
import argparse
import csv
import string
import sys
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))
from decode_capture import Capture, decode_oam  # noqa: E402

# CO -> (COP name, SCOP name). The capture is <co>_cop / <co>_scop.
NAMES = {
    "adder": ("Sideslip", "Sidewinder"), "andy": ("Hyper Repair", "Hyper Upgrade"), "colin": ("Gold Rush", "Power of Money"),
    "drake": ("Tsunami", "Typhoon"), "eagle": ("Lightning Drive", "Lightning Strike"), "flak": ("Brute Force", "Barbaric Blow"),
    "grit": ("Snipe Attack", "Super Snipe"), "hachi": ("Barter", "Merchant Union"), "hawke": ("Black Wave", "Black Storm"),
    "jess": ("Turbo Charge", "Overdrive"), "kanbei": ("Morale Boost", "Samurai Spirit"), "lash": ("Terrain Tactics", "Prime Tactics"),
    "max": ("Max Force", "Max Blast"), "nell": ("Lucky Star", "Lady Luck"), "olaf": ("Blizzard", "Winter Fury"),
    "sami": ("Double Time", "Victory March"), "sensei": ("Copter Command", "Airborne Assault"),
    "sonja": ("Enhanced Vision", "Counter Break"), "sturm": (None, "Meteor Strike"),
}
POWERS = {f"{co}_{kind}": (co, text) for co, pair in NAMES.items() for kind, text in zip(("cop", "scop"), pair) if text}
FONT_INSET = {"i": 4, "l": 4, "t": 1}   # how far these sit from their cell's left edge (same table in the userscript)
FIRST_LETTER_TILE = 778      # letter k uses tiles 778 + 8k (16x32, spaces included)
PORTRAIT = [(458, 64, 0, 64, 64), (522, 0, 0, 64, 64), (586, 64, 64, 64, 64),   # tile, x, y, w, h
            (650, 0, 64, 64, 64), (714, 64, 128, 64, 32), (746, 0, 128, 64, 32)]


def rgb(pal):
    p = pal.astype(int)
    c = np.stack([p & 31, p >> 5 & 31, p >> 10 & 31], -1)
    return ((c << 3) | (c >> 2)).astype(np.uint8)


def bg_layer(cap, i, n):
    """BG n of frame i as a full RGBA tile map (text mode)."""
    d = cap.dir
    raw = np.memmap(d / "bgvram.bin", np.uint8, "r").reshape(-1, 0x10000)
    with open(d / "frames.tsv", newline="") as f:
        block = [int(r["bg_block"]) for r in csv.DictReader(f, delimiter="\t")][i]
    v = np.concatenate([raw[block], np.zeros(0x10000, np.uint8)])
    cnt = cap.reg(i, 4 + n)
    cb, sb, b8, size = (cnt >> 2 & 3) * 0x4000, (cnt >> 8 & 31) * 0x800, cnt >> 7 & 1, cnt >> 14
    if size:
        sys.exit("only 256x256 maps are needed here")
    m = np.frombuffer(v[sb:sb + 0x800].tobytes(), "<u2").reshape(32, 32).astype(int)
    if b8:
        t = v[cb:cb + 0x10000].reshape(1024, 8, 8).astype(int)
    else:
        r = v[cb:cb + 0x8000]
        t = np.stack([r & 15, r >> 4], 1).reshape(1024, 8, 8).astype(int)
    T = t[m & 1023]
    hf, vf = (m >> 10 & 1).astype(bool), (m >> 11 & 1).astype(bool)
    T[hf] = T[hf][:, :, ::-1]
    T[vf] = T[vf][:, ::-1, :]
    idx = T if b8 else T + (m >> 12)[:, :, None, None] * 16
    colour = rgb(cap.pal[i][:256])[idx]
    a = ((T > 0) * 255).astype(np.uint8)[..., None]
    return np.concatenate([colour, a], -1).transpose(0, 2, 1, 3, 4).reshape(256, 256, 4)


def obj_tiles(cap, i, tile, bank, w, h):
    v = cap.vram_for(i)
    n = (w // 8) * (h // 8)
    r = np.asarray(v[tile * 32:(tile + n) * 32])
    t = np.stack([r & 15, r >> 4], 1).reshape(h // 8, w // 8, 8, 8)
    out = rgb(cap.pal[i][256 + bank * 16:272 + bank * 16])[t]
    a = ((t > 0) * 255).astype(np.uint8)[..., None]
    return np.concatenate([out, a], -1).transpose(0, 2, 1, 3, 4).reshape(h, w, 4)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("-o", "--out", type=Path, default=ROOT / "assets" / "banner")
    out = ap.parse_args().out
    (out / "portraits/aw2").mkdir(parents=True, exist_ok=True)

    def save(a, name):
        Image.fromarray(a, "RGBA").save(out / name, optimize=True)
        print(f"{name:24} {a.shape[1]}x{a.shape[0]}  {(out / name).stat().st_size} bytes")

    cop, scop = Capture(ROOT / "captures/andy_cop_bg"), Capture(ROOT / "captures/andy_scop_bg")
    save(bg_layer(cop, 300, 0)[:160], "lines.png")
    save(bg_layer(scop, 340, 3), "fire.png")
    save(bg_layer(scop, 270, 0)[:64], "super.png")
    save(bg_layer(scop, 270, 2)[64:128], "power.png")

    glyphs, portraits = {}, {}
    for name, (co, text) in POWERS.items():
        cap = Capture(ROOT / "captures" / name)
        # the last frame before the exit: every letter and the portrait at rest
        last = FIRST_LETTER_TILE + 8 * (len(text) - 1)
        want = {(last, 64)} | {(t, y) for t, _, y, _, _ in PORTRAIT}
        i = next(i for i in range(cap.n) if want <= {(s["tile"], s["y"]) for s in decode_oam(cap.oam[i]) if not s["affine"]}
                 and any(s["tile"] == 522 and s["x"] == 104 for s in decode_oam(cap.oam[i])))
        sprites = {s["tile"]: s for s in decode_oam(cap.oam[i]) if s["y"] > -90}
        p = np.zeros((160, 128, 4), np.uint8)
        for t, x, y, w, h in PORTRAIT:
            q = obj_tiles(cap, i, t, sprites[t]["bank"], w, h)
            p[y:y + h, x:x + w] = q[:, ::-1] if sprites[t]["hflip"] else q   # portraits are stored mirrored
        if co in portraits and not (portraits[co] == p).all():
            print(f"warning: {name}: portrait differs from the CO's other capture")
        portraits.setdefault(co, p)
        for k, ch in enumerate(text):
            t = FIRST_LETTER_TILE + 8 * k
            g = obj_tiles(cap, i, t, sprites[t]["bank"], 16, 32)
            if ch == " ":
                if g[..., 3].any():
                    print(f"warning: {name}: letter {k} should be blank")
                continue
            if ch in glyphs and not (glyphs[ch] == g).all():
                print(f"warning: {name}: '{ch}' differs from an earlier one")
            glyphs.setdefault(ch, g)
    for co, p in portraits.items():
        save(p, f"portraits/aw2/aw2_{co}.png")
    if (out / "font.png").exists():
        print("font.png exists: kept (delete it to write AW2's own letters again)")
        return
    font = np.zeros((65, 441, 4), np.uint8)
    for ch, g in glyphs.items():
        x, y, d = (ord(ch.lower()) - 97) * 17, 33 if ch.islower() else 0, FONT_INSET.get(ch, 0)
        font[y:y + 32, x + d:x + 16] = g[:, :16 - d]
    save(font, "font.png")
    print("blank letters:", "".join(c for c in string.ascii_letters if c not in glyphs))


if __name__ == "__main__":
    main()
