#!/usr/bin/env python3
"""split_portraits.py: cut the AW1 and Dual Strike CO sprite sheets into the banner's portraits.

  aw1-cos.png  128x160 cells: used as they are       -> assets/banner/portraits/aw1/aw1_<co>.png
  ds-cos.png   144x320 full-body cells (Grit's hat and Kindle's hair are in strips of their own)
               the top 160 rows, for the banner      -> assets/banner/portraits/ds/ds_<co>.png  (144x160)
               the whole figure, not used by the script -> assets/co_art/ds/<co>.png

<co>_jp is the Japanese design (setting "Japanese designs").
Usage: python3 -I tools/split_portraits.py [--sheets DIR]      (default: the folder above the repo)
Output is Nintendo's art: never commit it.
"""
import argparse
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
AW1 = """andy max sami nell nell_jp eagle
olaf olaf_jp grit grit_jp drake drake_jp
kanbei kanbei_jp sonja sonja_jp sturm"""
DS = """jake rachel nell hachi andy max sami olaf_jp
olaf grit colin sasha flak lash adder grit_jp
eagle drake jess javier hawke jugger koal sonja_jp
kanbei sonja sensei grimm kindle vonbolt"""
DS_TOPS = {"grit": 1198, "grit_jp": 1231, "kindle": 1264}   # y of the 32-row strip that belongs above the cell


def cells(names, xs, y0, dy):
    for r, row in enumerate(names.splitlines()):
        for c, co in enumerate(row.split()):
            yield co, xs[c], y0 + dy * r


def cut(sheet, x, y, w, h):
    """One cell with its background colour (the same all over the cell) made transparent."""
    p = sheet[y:y + h, x:x + w].copy()
    p[(p == p[2, 2]).all(-1)] = 0
    return p


def save(a, path):
    path.parent.mkdir(parents=True, exist_ok=True)
    Image.fromarray(a, "RGBA").save(path, optimize=True)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--sheets", type=Path, default=ROOT.parent)
    src = ap.parse_args().sheets
    load = lambda f: np.asarray(Image.open(src / f).convert("RGBA"))  # noqa: E731
    out = ROOT / "assets/banner/portraits"

    sheet, n = load("aw1-cos.png"), 0
    for co, x, y in cells(AW1, [131 * c for c in range(6)], 0, 163):
        save(cut(sheet, x, y, 128, 160), out / f"aw1/aw1_{co}.png")
        n += 1
    print("aw1:", n)

    sheet, n = load("ds-cos.png"), 0
    for co, x, y in cells(DS, [1 + 145 * c for c in range(7)] + [1018], 13, 321):
        p = cut(sheet, x, y, 144, 320)
        top = 0
        if co in DS_TOPS:
            p = np.concatenate([cut(sheet, 871, DS_TOPS[co], 144, 32), p])
            top = int(np.flatnonzero(p[..., 3].any(1))[0])
        save(p, ROOT / f"assets/co_art/ds/{co}.png")
        save(p[top:top + 160], out / f"ds/ds_{co}.png")
        n += 1
    print("ds:", n)


if __name__ == "__main__":
    main()
