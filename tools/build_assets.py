#!/usr/bin/env python3
"""build_assets.py: turn the captures into the userscript's animation assets.

Input:  captures/*/ (raw dumps) and captures/survey.json (tools/survey_captures.py).
Output: assets/
  bursts/<FAM>.png        sprite sheet, one frame per GBA frame, left to right
  bursts/<FAM>.gif        transparent GIF (every 2nd GBA frame, 33.5 ms average)
  manifest.json           frame geometry, timing, stagger, screen-flash curves
  preview.png             contact sheet of every family, for review

How a family's animation is extracted:
  1. Pattern: every bank-5 sprite of every burst of the family is keyed by
     (offset from the unit's tile centre, tile, size). Keys seen in >= 30 % of the
     family's bursts are the family's pattern; the rest are neighbours' sprites.
  2. Representative burst: the longest one with the most room around it. Bursts that
     overlap many others get their tails cut short on the GBA (it runs out of effect
     sprite slots), so the first burst of a capture is usually the complete one.
  3. Frames: the representative's pattern sprites are rendered frame by frame with the
     real palette and VRAM of that frame, centred on the unit's tile.

The assets contain Nintendo / Intelligent Systems artwork extracted from the ROM:
keep them out of public repositories unless you have decided otherwise (PLAN.md §6).

  python3 -I tools/build_assets.py [--out assets] [--min-support 0.3]
"""

import argparse
import json
import runpy
from collections import Counter, defaultdict
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
dc = runpy.run_path(str(HERE / "decode_capture.py"), run_name="decode_capture_lib")
sv = runpy.run_path(str(HERE / "survey_captures.py"), run_name="survey_lib")
Capture, decode_oam, render_frame = dc["Capture"], dc["decode_oam"], dc["render_frame"]
camera_track = sv["camera_track"]

GBA_FPS = 59.7275
FRAME_MS = 1000.0 / GBA_FPS
BURST_BANK = 5
REACH = 72          # max sprite-centre distance from the unit, px
MARGIN = 96         # render margin around the screen, px

# Screen flashes to extract: (name, capture, which fade) -- see CO_POWERS.md §2.
FLASHES = {
    "scop_pre": ("andy_scop", "before_bursts"),   # short flash right before SCOP bursts
    "no_unit": ("colin_cop", "only"),             # power with no unit effect
    "weather": ("olaf_cop", "only"),              # weather change
    "meteor": ("sturm_scop", "last"),             # Sturm's meteor
}


class CapCache:
    def __init__(self):
        self.caps, self.cams = {}, {}

    def get(self, name):
        if name not in self.caps:
            cap = Capture(ROOT / "captures" / name)
            self.caps[name] = cap
            self.cams[name] = camera_track(cap)
        return self.caps[name], self.cams[name]


def sprite_key(sp, cam_i, centre):
    cx = sp["x"] + sp["bw"] // 2 + int(cam_i[0])
    cy = sp["y"] + sp["bh"] // 2 + int(cam_i[1])
    return (cx - centre[0], cy - centre[1], sp["tile"], sp["w"], sp["h"])


def family_timed_support(cc, bursts):
    """Counter of (t, key) -> number of bursts showing that sprite at relative frame t."""
    timed = Counter()
    for name, b in bursts:
        cap, cam = cc.get(name)
        seen = set()
        for i in range(b["start"], min(cap.n, b["end"] + 40)):
            for sp in decode_oam(cap.oam[i]):
                if sp["bank"] != BURST_BANK:
                    continue
                k = sprite_key(sp, cam[i], b["centre"])
                if abs(k[0]) <= REACH and abs(k[1]) <= REACH:
                    seen.add((i - b["start"], k))
        timed.update(seen)
    return timed


def timed_score(timed, t, key, jitter=2):
    return sum(timed.get((t + d, key), 0) for d in range(-jitter, jitter + 1))


def family_pattern(cc, bursts, min_support):
    support = Counter()
    for name, b in bursts:
        cap, cam = cc.get(name)
        keys = set()
        for i in range(b["start"], min(cap.n, b["end"] + 40)):
            for sp in decode_oam(cap.oam[i]):
                if sp["bank"] != BURST_BANK:
                    continue
                k = sprite_key(sp, cam[i], b["centre"])
                if abs(k[0]) <= REACH and abs(k[1]) <= REACH:
                    keys.add(k)
        support.update(keys)
    n = len(bursts)
    pattern = {k for k, c in support.items() if c >= min_support * n}
    # COP bursts draw every sprite exactly on the unit's tile centre (measured: 100 % of
    # sprites in every COP family). With only a few bursts per family, neighbours at fixed
    # relative positions can pass the vote, so COP families keep centred sprites only.
    if all(name.endswith("_cop") for name, _ in bursts):
        pattern = {k for k in pattern if k[0] == 0 and k[1] == 0}
    return pattern


def crowding(r, b):
    """(number of concurrent bursts, distance to the nearest concurrent burst)."""
    near, dmin = 0, 999
    for o in r["bursts"]:
        if o is b or o["start"] > b["end"] or o["end"] < b["start"]:
            continue
        near += 1
        d = max(abs(o["centre"][0] - b["centre"][0]), abs(o["centre"][1] - b["centre"][1]))
        dmin = min(dmin, d)
    return near, dmin


def pick_representative(survey, fam):
    best = None
    for r in survey["captures"]:
        for b in r["bursts"]:
            if b.get("family") != fam:
                continue
            near, dmin = crowding(r, b)
            # longest first, then most room, then fewest overlaps
            score = (b["length"], min(dmin, 64), -near)
            if best is None or score > best[0]:
                best = (score, r["name"], b)
    return best[1], best[2]


def extract_frames(cc, name, b, pattern, max_len, timed, others):
    """RGBA frames (list of arrays), each MARGIN-padded screen-sized, plus the anchor
    position of the unit's tile centre in every frame's canvas.

    A sprite is kept when it fits the family pattern relative to this burst AND this
    burst explains it best at its own relative frame (timed vote, +-2 frames), compared
    with every other burst of the same capture that is running at the time. Neighbours
    16 px away can put sprites at offsets that are valid for this burst too; the timing
    tells them apart. Runs for the longest length seen, then trims empty frames."""
    cap, cam = cc.get(name)
    frames, anchors = [], []
    last_seen = b["start"]
    i = b["start"]
    while i < cap.n and i < b["start"] + max_len + 4:
        keep = set()
        for sp in decode_oam(cap.oam[i]):
            if sp["bank"] != BURST_BANK:
                continue
            k = sprite_key(sp, cam[i], b["centre"])
            if k not in pattern:
                continue
            mine = timed_score(timed, i - b["start"], k)
            if mine == 0:
                continue
            best_other = 0
            for o in others:
                if not (o["start"] <= i < o["start"] + max_len + 4):
                    continue
                ko = sprite_key(sp, cam[i], o["centre"])
                best_other = max(best_other, timed_score(timed, i - o["start"], ko))
            if mine >= best_other:
                keep.add(sp["idx"])
        if keep:
            last_seen = i
        canvas = render_frame(cap, i, lambda s, keep=keep: s["idx"] in keep, margin=MARGIN)
        ax = b["centre"][0] - int(cam[i][0]) + MARGIN
        ay = b["centre"][1] - int(cam[i][1]) + MARGIN
        frames.append(canvas)
        anchors.append((ax, ay))
        i += 1
    n = last_seen - b["start"] + 1
    return frames[:n], anchors[:n]


def crop_centered(frames, anchors):
    """Crop every frame to one size, centred on the unit's tile centre."""
    ext = 8
    for fr, (ax, ay) in zip(frames, anchors):
        ys, xs = np.nonzero(fr[..., 3])
        if len(xs):
            ext = max(ext, int(np.max(np.abs(xs - ax))) + 1, int(np.max(np.abs(ys - ay))) + 1)
    ext = (ext + 7) // 8 * 8          # tidy multiple of 8
    out = []
    for fr, (ax, ay) in zip(frames, anchors):
        pad = np.zeros((fr.shape[0] + 2 * ext, fr.shape[1] + 2 * ext, 4), np.uint8)
        pad[ext:ext + fr.shape[0], ext:ext + fr.shape[1]] = fr
        out.append(pad[ay:ay + 2 * ext, ax:ax + 2 * ext].copy())
    return out, ext


def save_gif(frames, path):
    """Transparent GIF: every 2nd GBA frame, delays alternating 3/4 cs (~33.5 ms avg).
    Browsers turn delays under 2 cs into 10 cs, so single GBA frames can't be used."""
    picked = frames[::2]
    colours = {}
    for f in picked:
        for c in map(tuple, f[f[..., 3] > 0][:, :3]):
            colours.setdefault(c, len(colours) + 1)
    if len(colours) > 255:
        raise SystemExit(f"{path}: {len(colours)} colours, too many for one GIF palette")
    pal = [0, 0, 0] + [v for c in colours for v in c]
    pal += [0] * (768 - len(pal))
    imgs = []
    for f in picked:
        idx = np.zeros(f.shape[:2], np.uint8)
        op = f[..., 3] > 0
        if op.any():
            idx[op] = [colours[tuple(c)] for c in f[op][:, :3]]
        im = Image.fromarray(idx, "P")
        im.putpalette(pal)
        imgs.append(im)
    step = 2 * FRAME_MS / 10.0  # centiseconds per GIF frame
    durs = [10 * (round((k + 1) * step) - round(k * step)) for k in range(len(imgs))]
    imgs[0].save(path, save_all=True, append_images=imgs[1:], duration=durs, loop=0,
                 transparency=0, disposal=2, optimize=False)


def fade_curve(cap, start, end):
    curve = []
    for i in range(start, end + 1):
        curve.append(min(16, cap.reg(i, 0x54 // 2) & 0x1F))
    return dict(bldcnt=f"{cap.reg(start, 0x50 // 2):#06x}", evy=curve,
                frames=len(curve), ms=round(len(curve) * FRAME_MS))


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--out", default=str(ROOT / "assets"))
    ap.add_argument("--min-support", type=float, default=0.3)
    args = ap.parse_args()
    out = Path(args.out)
    (out / "bursts").mkdir(parents=True, exist_ok=True)

    survey = json.loads((ROOT / "captures" / "survey.json").read_text())
    by_fam = defaultdict(list)
    for r in survey["captures"]:
        for b in r["bursts"]:
            if b.get("family", "?") != "?":
                by_fam[b["family"]].append((r["name"], b))

    cc = CapCache()
    manifest = dict(format="awbw-power-anim/1", gba_fps=GBA_FPS, frame_ms=round(FRAME_MS, 3),
                    families={}, flashes={}, notes=[])
    previews = []
    for fam in sorted(by_fam, key=lambda f: int(f[1:])):
        bursts = by_fam[fam]
        pattern = family_pattern(cc, bursts, args.min_support)
        name, b = pick_representative(survey, fam)
        max_len = max(x["length"] for _, x in bursts)
        timed = family_timed_support(cc, bursts)
        rep_capture = next(r for r in survey["captures"] if r["name"] == name)
        others = [o for o in rep_capture["bursts"] if o is not b]
        frames, anchors = extract_frames(cc, name, b, pattern, max_len, timed, others)
        frames, ext = crop_centered(frames, anchors)
        size = 2 * ext
        sheet = Image.new("RGBA", (size * len(frames), size), (0, 0, 0, 0))
        for k, f in enumerate(frames):
            sheet.paste(Image.fromarray(f, "RGBA"), (k * size, 0))
        sheet.save(out / "bursts" / f"{fam}.png", optimize=True)
        save_gif(frames, out / "bursts" / f"{fam}.gif")

        r = next(r for r in survey["captures"] if r["name"] == name)
        starts = sorted(x["start"] for x in r["bursts"] if x.get("family") == fam)
        gaps = [g for g in np.diff(starts).tolist() if g <= 8] if len(starts) > 1 else []
        all_gaps = []
        for cname, _ in bursts:
            rr = next(x for x in survey["captures"] if x["name"] == cname)
            st = sorted(x["start"] for x in rr["bursts"] if x.get("family") == fam)
            all_gaps += [g for g in np.diff(st).tolist() if g <= 8]
        stagger = int(np.median(all_gaps)) if all_gaps else 6
        users = sorted({c for c, _ in bursts})
        manifest["families"][fam] = dict(
            sheet=f"bursts/{fam}.png", gif=f"bursts/{fam}.gif",
            frame_w=size, frame_h=size, anchor_x=ext, anchor_y=ext,
            frames=len(frames), duration_ms=round(len(frames) * FRAME_MS),
            stagger_frames=stagger, stagger_ms=round(stagger * FRAME_MS),
            source=dict(capture=name, start=b["start"], tile=b["tile"]),
            pattern_sprites=len(pattern), bursts_seen=len(bursts), captures=users)
        print(f"{fam:4s} {len(frames):3d} frames  {size}x{size}  stagger {stagger}f  "
              f"from {name}@{b['start']}  pattern {len(pattern)} keys  ({len(bursts)} bursts)")
        previews.append((fam, frames))

    # Screen flashes
    for key, (cname, which) in FLASHES.items():
        r = next((x for x in survey["captures"] if x["name"] == cname), None)
        if not r or not r["fades"]:
            manifest["notes"].append(f"flash {key}: no fade found in {cname}")
            continue
        cap, _ = cc.get(cname)
        if which == "before_bursts" and r["burst_window"]:
            f = max((x for x in r["fades"] if x["end"] < r["burst_window"][0]), key=lambda x: x["end"])
            curve = fade_curve(cap, f["start"], f["end"])
            curve["bursts_start_after_frames"] = r["burst_window"][0] - f["end"]
        elif which == "last":
            f = r["fades"][-1]
            curve = fade_curve(cap, f["start"], f["end"])
        else:
            f = r["fades"][0]
            curve = fade_curve(cap, f["start"], f["end"])
        curve["source"] = dict(capture=cname, start=f["start"], end=f["end"])
        manifest["flashes"][key] = curve
        print(f"flash {key:9s} {curve['frames']:3d} frames ({curve['ms']} ms) from {cname}@{f['start']}")
    # Weather flash comes after the last burst when a power also has bursts (Olaf/Drake SCOP)
    for cname in ("olaf_scop", "drake_scop"):
        r = next((x for x in survey["captures"] if x["name"] == cname), None)
        if r and r["burst_window"] and r["fades"]:
            post = [x for x in r["fades"] if x["start"] > r["burst_window"][1]]
            if post:
                manifest["flashes"]["weather"].setdefault("after_bursts_frames", {})[cname] = \
                    post[0]["start"] - r["burst_window"][1]

    (out / "manifest.json").write_text(json.dumps(manifest, indent=1))
    print(f"wrote {out / 'manifest.json'}")

    # Preview: each family on one row, every 2nd frame, 2x, on dark grey with tile marked
    scale, rows = 2, []
    for fam, frames in previews:
        size = frames[0].shape[0]
        picked = frames[::2]
        row = Image.new("RGBA", (60 + len(picked) * (size * scale + 4), size * scale + 4), (40, 40, 40, 255))
        d = ImageDraw.Draw(row)
        d.text((4, size * scale // 2), fam, fill=(255, 255, 0, 255))
        for k, f in enumerate(picked):
            x = 60 + k * (size * scale + 4)
            c = size // 2 * scale
            d.rectangle([x + c - 8 * scale, 2 + c - 8 * scale, x + c + 8 * scale - 1, 2 + c + 8 * scale - 1],
                        outline=(90, 90, 90, 255))
            row.alpha_composite(Image.fromarray(f, "RGBA").resize((size * scale, size * scale), Image.NEAREST), (x, 2))
        rows.append(row)
    W = max(r.width for r in rows)
    prev = Image.new("RGBA", (W, sum(r.height for r in rows)), (40, 40, 40, 255))
    y = 0
    for r in rows:
        prev.alpha_composite(r, (0, y))
        y += r.height
    prev.save(out / "preview.png")
    print(f"wrote {out / 'preview.png'}")


if __name__ == "__main__":
    main()
