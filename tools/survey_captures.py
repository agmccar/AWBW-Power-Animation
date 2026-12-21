#!/usr/bin/env python3
"""survey_captures.py: compare the power effects across every capture.

For each capture in captures/ it finds:
  - bursts: per-unit effects drawn with the burst palette bank (5). Each burst is
    anchored on its affine ring sprite, corrected for screen shake, and tracked from
    start to end;
  - art families: the set of distinct images each burst uses, grouped across all
    captures, so "same sprites" vs "different sprites" is exact (pixel hashes);
  - targets: the army colour under each burst, sampled from the screenshot taken
    before the power (frame 0), with sprite (building) pixels masked out;
  - timing: burst length, gaps between burst starts;
  - screen effects: brightness fades (BLDCNT mode 2/3 with BLDY ramps) and shakes
    (BG offsets wobbling away from their resting values);
  - other transient palette banks (banner 3/4, snow, meteors, ...).

Writes captures/survey.md (human summary) and captures/survey.json (full detail, the
input for build_assets.py).

  python3 -I tools/survey_captures.py [captures_dir] [--only andy_cop,olaf_scop]
"""

import argparse
import colorsys
import hashlib
import json
import runpy
import sys
from collections import Counter, defaultdict
from pathlib import Path

import numpy as np
from PIL import Image

HERE = Path(__file__).resolve().parent
dc = runpy.run_path(str(HERE / "decode_capture.py"), run_name="decode_capture_lib")
Capture, decode_oam, sprite_rgba, render_frame = (
    dc["Capture"], dc["decode_oam"], dc["sprite_rgba"], dc["render_frame"])

BURST_BANK = 5
REG_BG_OFS = 0x10 // 2  # BG0HOFS; BGn H at +2n, V at +2n+1


def s9(v):
    """Signed 9-bit scroll value."""
    v &= 0x1FF
    return v - 512 if v >= 256 else v


class ImageCache:
    """Pixel hash of a sprite's un-transformed image."""

    def __init__(self, cap):
        self.cap = cap
        self.cache = {}
        self.images = {}

    def key(self, i, s):
        r = self.cap.index[i]
        pal = self.cap.pal[i][256 + s["bank"] * 16: 256 + s["bank"] * 16 + 16].tobytes() \
            if not s["bpp8"] else self.cap.pal[i][256:].tobytes()
        return (r["vram_block"], s["tile"], s["w"], s["h"], s["bpp8"], pal)

    def hash(self, i, s):
        k = self.key(i, s)
        h = self.cache.get(k)
        if h is None:
            plain = dict(s, affine=False, double=False, bw=s["w"], bh=s["h"],
                         hflip=False, vflip=False, aff=None)
            map1d = bool(self.cap.reg(i, 0) & 0x40)
            img = sprite_rgba(plain, self.cap.vram_for(i), self.cap.pal[i], map1d)
            h = hashlib.sha1(img.tobytes()).hexdigest()[:12]
            self.cache[k] = h
            self.images.setdefault(h, img)
        return h


# Armies in these captures (user-provided): every map is red (Orange Star) vs blue (Blue Moon).
RED_COS = {"andy", "max", "sami", "nell", "hachi", "kanbei", "sonja", "sensei", "flak", "adder"}
BLUE_COS = {"olaf", "grit", "colin", "eagle", "drake", "jess", "lash", "hawke", "sturm"}
BUILDING_BANKS = {8, 9, 10}  # building sprites: fixed to the map, used to track the camera


def bg_offsets(cap):
    """Per-frame (dx, dy) of BG3 relative to its most common value."""
    hv = np.array([[s9(cap.reg(i, REG_BG_OFS + 6)), s9(cap.reg(i, REG_BG_OFS + 7))]
                   for i in range(cap.n)])
    rest = Counter(map(tuple, hv)).most_common(1)[0][0]
    d = hv - np.array(rest)
    d = (d + 256) % 512 - 256
    return d, rest


def camera_track(cap):
    """Camera position per frame, from how the building sprites move.
    map_pos = screen_pos + cam[i]. AW2 scrolls the BG by up to 15 px and then resets the
    scroll register while redrawing the tilemap, so BG offsets alone can't track the camera;
    the building sprites can."""
    cam = np.zeros((cap.n, 2), dtype=np.int64)
    prev = None
    for i in range(cap.n):
        cur = defaultdict(list)
        for s in decode_oam(cap.oam[i]):
            # Skip parked sprites: the game keeps unused building sprites off-screen
            # (e.g. at (0, -96)), and their identical artwork would outvote real ones.
            if (s["bank"] in BUILDING_BANKS and s["y"] > -s["bh"] and s["y"] < 160
                    and s["x"] > -s["bw"] and s["x"] < 240):
                cur[(s["tile"], s["bank"], s["w"], s["h"])].append((s["x"], s["y"]))
        if prev is not None:
            votes = Counter()
            for sig, pts in cur.items():
                for (x, y) in pts:
                    for (px, py) in prev.get(sig, ()):
                        dx, dy = x - px, y - py
                        if abs(dx) <= 24 and abs(dy) <= 24:
                            votes[(dx, dy)] += 1
            move = votes.most_common(1)[0][0] if votes else (0, 0)
            cam[i] = cam[i - 1] - np.array(move)
        prev = cur
    return cam


def motion_runs(cap, d_bg, cam):
    """Runs of BG-offset activity, classed as camera 'scroll' (net camera movement)
    or 'shake' (BG wobbles but the camera ends where it started)."""
    runs, start = [], None
    moving = np.any(d_bg != 0, axis=1)
    for i in range(len(moving) + 1):
        mv = moving[i] if i < len(moving) else False
        if mv and start is None:
            start = i
        if not mv and start is not None:
            end = i - 1
            before = cam[max(0, start - 1)]
            after = cam[min(cap.n - 1, end + 1)]
            net = (after - before).tolist()
            kind = "scroll" if any(net) else "shake"
            runs.append(dict(start=start, end=end, kind=kind, net=net,
                             amp=int(np.abs(d_bg[start:end + 1]).max())))
            start = None
    return runs


def fade_runs(cap):
    """Runs of frames where a brightness effect is active with BLDY > 0."""
    runs, cur = [], None
    for i in range(cap.n):
        bld = cap.reg(i, 0x50 // 2)
        mode = (bld >> 6) & 3
        evy = cap.reg(i, 0x54 // 2) & 0x1F
        on = mode in (2, 3) and evy > 0
        if on:
            if cur is None:
                cur = dict(start=i, end=i, mode="white" if mode == 2 else "black",
                           targets=bld & 0x3F, peak=evy, curve=[])
            cur["end"] = i
            cur["peak"] = max(cur["peak"], evy)
            cur["curve"].append(min(16, evy))
        elif cur is not None:
            runs.append(cur)
            cur = None
    if cur is not None:
        runs.append(cur)
    # Ignore static HUD dimming (constant BLDY inside a window): keep ramps only.
    return [r for r in runs if len(set(r["curve"])) > 2]


def army_votes(rgb_pixels):
    """Count clearly red and clearly blue pixels (terrain is yellow/green/grey)."""
    red = blue = 0
    for r, g, b in rgb_pixels:
        h, s, v = colorsys.rgb_to_hsv(r / 255, g / 255, b / 255)
        if s < 0.45 or v < 0.35:
            continue
        h *= 360
        if h < 15 or h >= 340:
            red += 1
        elif 200 <= h < 245:
            blue += 1
    return red, blue


def track_bursts(cap, imgs, cam):
    """Anchor bursts on bank-5 affine rings; assign every bank-5 sprite to the nearest
    active anchor. Positions are in map space (screen + camera)."""
    anchors = []        # dicts: tile, cx, cy, start, last, hashes(Counter), frames{}
    active = []
    for i in range(cap.n):
        sp = [s for s in decode_oam(cap.oam[i]) if s["bank"] == BURST_BANK]
        if not sp:
            active = [a for a in active if a["last"] >= i - 2]
            continue
        dx, dy = int(cam[i][0]), int(cam[i][1])
        rings = []
        for s in sp:
            if s["affine"] and s["w"] == 64:
                cx = s["x"] + s["bw"] // 2 + dx
                cy = s["y"] + s["bh"] // 2 + dy
                rings.append((cx, cy, s))
        seen_now = set()
        for cx, cy, s in rings:
            tile = ((cx - 8) // 16, (cy - 8) // 16)
            a = next((a for a in active if a["tile"] == tile and a["last"] >= i - 2), None)
            if a is None:
                a = dict(tile=tile, cx=cx, cy=cy, start=i, last=i, hashes=Counter(),
                         ring_scale=[], sprites_per_frame=[])
                anchors.append(a)
                active.append(a)
            a["last"] = i
            if id(a) not in seen_now:
                a["ring_scale"].append(round(256 / s["aff"][0], 3) if s["aff"][0] else None)
                seen_now.add(id(a))
        live = [a for a in active if a["last"] >= i - 2]
        active = live
        if not live:
            continue
        per = Counter()
        for s in sp:
            scx = s["x"] + s["bw"] // 2 + dx
            scy = s["y"] + s["bh"] // 2 + dy
            a = min(live, key=lambda a: (a["cx"] - scx) ** 2 + (a["cy"] - scy) ** 2)
            a["hashes"][imgs.hash(i, s)] += 1
            a["last"] = max(a["last"], i)
            per[id(a)] += 1
        for a in live:
            a["sprites_per_frame"].append(per.get(id(a), 0))
    return anchors


def sprite_free_mask(cap, i, shot):
    """Pixels not showing a sprite. Sprites hidden behind the unit BG layer still let
    the unit show through, so only sprite pixels that are visible in the screenshot
    (render == screenshot) are masked."""
    owner = np.full((160, 240), -1, dtype=np.int32)
    canvas = render_frame(cap, i, lambda s: True, semi="opaque", owner=owner)
    visible = (owner >= 0) & (canvas[..., :3] == shot).all(axis=2)
    return ~visible


def survey_capture(path):
    cap = Capture(path)
    imgs = ImageCache(cap)
    d_bg, rest = bg_offsets(cap)
    cam = camera_track(cap)
    bursts = track_bursts(cap, imgs, cam)

    co = cap.meta["name"].split("_")[0]
    own = "red" if co in RED_COS else "blue" if co in BLUE_COS else None

    # Army colour under each burst: sample the first frame (before the power) and the last
    # frame (effects over). Frames near the bursts can be tinted by weather overlays (e.g.
    # Drake's Tsunami turns everything blue). Visible sprites masked out; red vs blue votes.
    targets = Counter()
    sample_frames = [0, cap.n - 1]
    samples = []
    for f in sample_frames:
        p = cap.shot(f)
        if p:
            shot = np.asarray(Image.open(p).convert("RGB"))
            samples.append((f, shot, sprite_free_mask(cap, f, shot)))
    for b in bursts:
        red = blue = 0
        for f, im, free in samples:
            x0 = int(b["cx"] - cam[f][0]) - 8
            y0 = int(b["cy"] - cam[f][1]) - 8
            px = [tuple(im[y, x]) for y in range(max(0, y0), min(160, y0 + 16))
                  for x in range(max(0, x0), min(240, x0 + 16)) if free[y, x]]
            r_, b_ = army_votes(px)
            red, blue = red + r_, blue + b_
        if max(red, blue) < 8:
            army = "unknown"
        else:
            army = "red" if red > blue else "blue"
        b["army"] = army
        b["side"] = ("own" if army == own else "enemy") if army in ("red", "blue") and own else army
        targets[b["side"]] += 1

    # Transient banks
    first, last = {}, {}
    for i in range(cap.n):
        for bnk in {s["bank"] for s in decode_oam(cap.oam[i])}:
            first.setdefault(bnk, i)
            last[bnk] = i
    transient = {b: [first[b], last[b]] for b in sorted(first)
                 if first[b] > 5 and last[b] < cap.n - 5}

    starts = sorted(b["start"] for b in bursts)
    return cap, imgs, dict(
        name=cap.meta["name"], frames=cap.n,
        co=co, army=own,
        bursts=[dict(tile=list(b["tile"]), centre=[int(b["cx"]), int(b["cy"])],
                     start=b["start"], end=b["last"], length=b["last"] - b["start"] + 1,
                     army=b.get("army"), side=b.get("side"), images=dict(b["hashes"]),
                     ring_scale_first=b["ring_scale"][:3])
                for b in sorted(bursts, key=lambda b: b["start"])],
        burst_window=[starts[0], max(b["last"] for b in bursts)] if bursts else None,
        start_gaps=[int(x) for x in np.diff(starts)] if len(starts) > 1 else [],
        targets=dict(targets),
        motion=motion_runs(cap, d_bg, cam),
        bg_rest=list(rest),
        fades=[dict(start=r["start"], end=r["end"], mode=r["mode"], peak=r["peak"],
                    targets=r["targets"]) for r in fade_runs(cap)],
        transient_banks=transient,
    )


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("captures", nargs="?", default=str(HERE.parent / "captures"))
    ap.add_argument("--only", help="comma-separated capture names")
    args = ap.parse_args()
    root = Path(args.captures)
    names = sorted(p.name for p in root.iterdir() if (p / "meta.json").exists())
    if args.only:
        want = set(args.only.split(","))
        names = [n for n in names if n in want]

    results, all_images = [], {}
    for n in names:
        print(f"surveying {n} ...", file=sys.stderr)
        cap, imgs, r = survey_capture(root / n)
        results.append(r)
        all_images.update(imgs.images)

    # Art families: a burst's "core" = images used in >= 3 sprite-frames (drops strays
    # from neighbouring bursts). Bursts join a family when their core overlaps the
    # family's images by >= 60 % (overlap coefficient), so stray or clipped images
    # don't split one effect into several families.
    family_core = {}   # fid -> set of hashes
    order = sorted(((r, b) for r in results for b in r["bursts"]),
                   key=lambda rb: -len([h for h, c in rb[1]["images"].items() if c >= 3]))
    for r, b in order:
        core = {h for h, c in b["images"].items() if c >= 3}
        if not core:
            b["family"] = "?"
            continue
        best, best_ov = None, 0.0
        for fid, imgs in family_core.items():
            ov = len(core & imgs) / min(len(core), len(imgs))
            if ov > best_ov:
                best, best_ov = fid, ov
        if best is not None and best_ov >= 0.6:
            b["family"] = best
            family_core[best] |= core
        else:
            fid = f"F{len(family_core) + 1}"
            family_core[fid] = set(core)
            b["family"] = fid
    for r in results:
        r["families"] = dict(Counter(b.get("family", "?") for b in r["bursts"]))

    # Family contact sheet
    out_dir = root
    fam_list = sorted(family_core, key=lambda f: int(f[1:]))
    if fam_list:
        rows = []
        for f in fam_list:
            hs = sorted(family_core[f])
            row = Image.new("RGBA", (70 + 68 * len(hs), 70), (30, 30, 30, 255))
            from PIL import ImageDraw
            ImageDraw.Draw(row).text((4, 28), f, fill=(255, 255, 0, 255))
            for k, h in enumerate(hs):
                im = Image.fromarray(all_images[h])
                row.alpha_composite(im, (70 + 68 * k + (64 - im.width) // 2, 3 + (64 - im.height) // 2))
            rows.append(row)
        sheet = Image.new("RGBA", (max(r.width for r in rows), 70 * len(rows)), (30, 30, 30, 255))
        for k, r in enumerate(rows):
            sheet.alpha_composite(r, (0, 70 * k))
        sheet = sheet.resize((sheet.width * 2, sheet.height * 2), Image.NEAREST)
        sheet.save(out_dir / "survey_families.png")

    (out_dir / "survey.json").write_text(json.dumps(dict(
        captures=results, families={f: sorted(family_core[f]) for f in fam_list}), indent=1,
        default=lambda o: o.item() if hasattr(o, "item") else str(o)))

    # Markdown summary
    L = ["# Capture survey", "",
         "Generated by `tools/survey_captures.py`. Burst = palette bank 5 effect on one unit.",
         "Families: identical burst artwork (pixel hashes); see `survey_families.png`.", "",
         "| capture | army | bursts | families | targets | burst len (median) | start gap (median) | camera scrolls | shakes | fades | other transient banks |",
         "|---|---|---|---|---|---|---|---|---|---|---|"]
    for r in results:
        lens = [b["length"] for b in r["bursts"]]
        L.append("| {} | {} | {} | {} | {} | {} | {} | {} | {} | {} | {} |".format(
            r["name"], r["army"], len(r["bursts"]),
            " ".join(f"{k}×{v}" for k, v in sorted(r["families"].items())) or "–",
            " ".join(f"{k}×{v}" for k, v in sorted(r["targets"].items())) or "–",
            int(np.median(lens)) if lens else "–",
            int(np.median(r["start_gaps"])) if r["start_gaps"] else "–",
            sum(1 for m in r["motion"] if m["kind"] == "scroll"),
            " ".join(f"{m['start']}-{m['end']}(±{m['amp']})" for m in r["motion"] if m["kind"] == "shake") or "–",
            " ".join(f"{f['mode']}@{f['start']}-{f['end']}(peak {f['peak']})" for f in r["fades"]) or "–",
            " ".join(f"b{b}:{a[0]}-{a[1]}" for b, a in r["transient_banks"].items()
                     if int(b) not in (3, 4, 5)) or "–",
        ))
    L += ["", "## Families", ""]
    for f in fam_list:
        users = Counter(c for r in results for b in r["bursts"] if b.get("family") == f for c in [r["name"]])
        L.append(f"- **{f}** ({len(family_core[f])} images): " + ", ".join(f"{k}×{v}" for k, v in sorted(users.items())))
    (out_dir / "survey.md").write_text("\n".join(L) + "\n")
    print("\n".join(L))


if __name__ == "__main__":
    main()
