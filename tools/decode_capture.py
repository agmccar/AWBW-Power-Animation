#!/usr/bin/env python3
"""decode_capture.py: rebuild the GBA sprite (OBJ) layer from a capture_power.lua dump.

A capture directory (captures/<name>/) holds per-frame raw OAM, palette, IO registers
and OBJ VRAM. This tool decodes them exactly as the GBA would (4bpp/8bpp tiles, 1D/2D
mapping, flips, affine rotate/scale, double-size, semi-transparency) and helps you
isolate the power-effect sprites from the units.

Commands
  info      CAP                     summary: frames, video mode, blend registers, inputs
  timeline  CAP [-o timeline.csv]   per-frame CSV (sprite counts per palette bank,
                                    blend registers, palette changes, screen brightness)
                                    + palette_timeline.png (one row per frame, 512 colours)
  sprites   CAP [--sheet]           catalogue of distinct sprite "signatures"
                                    (tile, size, palette bank, ...) with the frames they
                                    appear in: the way to tell effect sprites from units
  render    CAP -o DIR [filters]    transparent PNG per frame of the (filtered) OBJ layer,
                                    optional --apng preview at true GBA timing
  verify    CAP                     compare our OBJ render with mGBA's screenshots (run
                                    this first on a new capture to trust the decoder)

Filters (render, sprites, timeline): --frames A:B, --tiles, --pal, --oam and their
--x-tiles / --x-pal / --x-oam exclusions. Ranges look like "0x200-0x2ff,7,9-12".

Examples
  python3 -I tools/decode_capture.py info captures/andy_cop
  python3 -I tools/decode_capture.py sprites captures/andy_cop --sheet
  python3 -I tools/decode_capture.py render captures/andy_cop -o out/andy_cop \\
      --frames 400:700 --pal 5 --scale 3 --bg 000000 --apng out/andy_cop.png
"""

import argparse
import csv
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

GBA_W, GBA_H = 240, 160
GBA_FPS = 59.7275

# (shape, size) -> (width, height)
OBJ_SIZES = {
    (0, 0): (8, 8), (0, 1): (16, 16), (0, 2): (32, 32), (0, 3): (64, 64),
    (1, 0): (16, 8), (1, 1): (32, 8), (1, 2): (32, 16), (1, 3): (64, 32),
    (2, 0): (8, 16), (2, 1): (8, 32), (2, 2): (16, 32), (2, 3): (32, 64),
}

# IO register halfword indices (byte offset / 2)
REG_DISPCNT = 0x00 // 2
REG_WININ = 0x48 // 2
REG_WINOUT = 0x4A // 2
REG_BLDCNT = 0x50 // 2
REG_BLDALPHA = 0x52 // 2
REG_BLDY = 0x54 // 2


# --------------------------------------------------------------------------
# Loading
# --------------------------------------------------------------------------

class Capture:
    def __init__(self, path):
        self.dir = Path(path)
        meta_path = self.dir / "meta.json"
        if not meta_path.exists():
            sys.exit(f"{self.dir}: no meta.json (not a capture directory?)")
        self.meta = json.loads(meta_path.read_text())

        oam = np.fromfile(self.dir / "oam.bin", dtype="<u2")
        pal = np.fromfile(self.dir / "pal.bin", dtype="<u2")
        io_size = self.meta.get("io_size", 0x60)
        io = np.fromfile(self.dir / "io.bin", dtype="<u2")
        # A capture cut short mid-write can leave files of slightly different lengths.
        n = min(len(oam) // 512, len(pal) // 512, len(io) // (io_size // 2))
        self.index = self._read_index(n)
        n = min(n, len(self.index))
        self.n = n
        self.oam = oam[: n * 512].reshape(n, 512)
        self.pal = pal[: n * 512].reshape(n, 512)
        self.io = io[: n * (io_size // 2)].reshape(n, io_size // 2)

        vram_path = self.dir / "vram.bin"
        vsize = self.meta.get("obj_vram_size", 0x8000)
        if vram_path.exists() and vram_path.stat().st_size >= vsize:
            raw = np.memmap(vram_path, dtype=np.uint8, mode="r")
            self.vram = raw[: (len(raw) // vsize) * vsize].reshape(-1, vsize)
        else:
            self.vram = None

    def _read_index(self, n):
        rows = []
        with open(self.dir / "frames.tsv", newline="") as f:
            for row in csv.DictReader(f, delimiter="\t"):
                rows.append({k: int(v) for k, v in row.items()})
                if len(rows) >= n:
                    break
        return rows

    def reg(self, i, r):
        return int(self.io[i, r])

    def vram_for(self, i):
        if self.vram is None:
            sys.exit("this capture has no OBJ VRAM (CFG.vram was off)")
        b = self.index[i]["vram_block"]
        if b < 0:
            sys.exit(f"frame {i} has no VRAM block yet")
        return self.vram[b]

    def shot(self, i):
        p = self.dir / "shots" / f"{i:05d}.png"
        return p if p.exists() else None


# --------------------------------------------------------------------------
# OAM decoding
# --------------------------------------------------------------------------

def to_signed16(v):
    return v - 0x10000 if v & 0x8000 else v


def decode_oam(oam_row):
    """Decode one frame's OAM into a list of visible sprite dicts (index order)."""
    out = []
    for k in range(128):
        a0 = int(oam_row[k * 4])
        a1 = int(oam_row[k * 4 + 1])
        a2 = int(oam_row[k * 4 + 2])
        affine = bool(a0 & 0x100)
        bit9 = bool(a0 & 0x200)
        if not affine and bit9:
            continue  # disabled
        mode = (a0 >> 10) & 3
        shape = (a0 >> 14) & 3
        if mode == 3 or shape == 3:
            continue  # prohibited
        size = (a1 >> 14) & 3
        w, h = OBJ_SIZES[(shape, size)]
        double = affine and bit9
        bw, bh = (w * 2, h * 2) if double else (w, h)
        y = a0 & 0xFF
        x = a1 & 0x1FF
        if y >= GBA_H:
            y -= 256
        if x >= 256:
            x -= 512
        spr = dict(
            idx=k, x=x, y=y, w=w, h=h, bw=bw, bh=bh,
            affine=affine, double=double,
            mode=mode, mosaic=bool(a0 & 0x1000), bpp8=bool(a0 & 0x2000),
            tile=a2 & 0x3FF, prio=(a2 >> 10) & 3, bank=(a2 >> 12) & 0xF,
            hflip=False, vflip=False, aff=None,
        )
        if affine:
            g = (a1 >> 9) & 0x1F
            spr["aff"] = tuple(to_signed16(int(oam_row[(g * 4 + j) * 4 + 3])) for j in range(4))
        else:
            spr["hflip"] = bool(a1 & 0x1000)
            spr["vflip"] = bool(a1 & 0x2000)
        out.append(spr)
    return out


def signature(s):
    """Identity of a sprite's artwork, ignoring position and transform."""
    return (s["tile"], s["w"], s["h"], s["bpp8"], s["bank"], s["mode"], s["affine"])


# --------------------------------------------------------------------------
# Filters
# --------------------------------------------------------------------------

def parse_ranges(text):
    if not text:
        return None
    vals = set()
    for part in text.split(","):
        part = part.strip()
        if not part:
            continue
        if "-" in part:
            a, b = part.split("-", 1)
            vals.update(range(int(a, 0), int(b, 0) + 1))
        else:
            vals.add(int(part, 0))
    return vals


def parse_frames(text, n):
    if not text:
        return range(n)
    a, _, b = text.partition(":")
    start = int(a) if a else 0
    end = int(b) if b else n
    return range(max(0, start), min(n, end))


class SpriteFilter:
    def __init__(self, args):
        self.tiles = parse_ranges(getattr(args, "tiles", None))
        self.pal = parse_ranges(getattr(args, "pal", None))
        self.oam = parse_ranges(getattr(args, "oam", None))
        self.x_tiles = parse_ranges(getattr(args, "x_tiles", None))
        self.x_pal = parse_ranges(getattr(args, "x_pal", None))
        self.x_oam = parse_ranges(getattr(args, "x_oam", None))

    def __call__(self, s):
        if self.tiles is not None and s["tile"] not in self.tiles:
            return False
        if self.pal is not None and s["bank"] not in self.pal:
            return False
        if self.oam is not None and s["idx"] not in self.oam:
            return False
        if self.x_tiles and s["tile"] in self.x_tiles:
            return False
        if self.x_pal and s["bank"] in self.x_pal:
            return False
        if self.x_oam and s["idx"] in self.x_oam:
            return False
        return True


def add_filter_args(p):
    p.add_argument("--frames", help="frame range A:B (python slice style)")
    p.add_argument("--tiles", help="only these tile numbers, e.g. 0x200-0x2ff")
    p.add_argument("--pal", help="only these OBJ palette banks, e.g. 5,6")
    p.add_argument("--oam", help="only these OAM slots, e.g. 0-31")
    p.add_argument("--x-tiles", dest="x_tiles", help="exclude tile numbers")
    p.add_argument("--x-pal", dest="x_pal", help="exclude palette banks")
    p.add_argument("--x-oam", dest="x_oam", help="exclude OAM slots")


# --------------------------------------------------------------------------
# Rendering
# --------------------------------------------------------------------------

def bgr555_to_rgb(c):
    c = np.asarray(c, dtype=np.uint16)
    r = (c & 31).astype(np.uint8)
    g = ((c >> 5) & 31).astype(np.uint8)
    b = ((c >> 10) & 31).astype(np.uint8)
    rgb = np.stack([r, g, b], axis=-1)
    return (rgb << 3) | (rgb >> 2)


def sprite_indices(s, vram, map1d):
    """Return (bh, bw) array of palette indices (0 = transparent) for one sprite."""
    w, h, bw, bh = s["w"], s["h"], s["bw"], s["bh"]
    v, u = np.mgrid[0:bh, 0:bw]
    if s["affine"]:
        pa, pb, pc, pd = s["aff"]
        dx = u - bw // 2
        dy = v - bh // 2
        tx = ((pa * dx + pb * dy) >> 8) + w // 2
        ty = ((pc * dx + pd * dy) >> 8) + h // 2
        valid = (tx >= 0) & (tx < w) & (ty >= 0) & (ty < h)
        tx = np.where(valid, tx, 0)
        ty = np.where(valid, ty, 0)
    else:
        tx = (w - 1 - u) if s["hflip"] else u
        ty = (h - 1 - v) if s["vflip"] else v
        valid = None

    step = 2 if s["bpp8"] else 1
    if map1d:
        row_stride = (w // 8) * step
    else:
        row_stride = 32
    tnum = (s["tile"] + (ty // 8) * row_stride + (tx // 8) * step) & 0x3FF
    base = tnum * 32
    if s["bpp8"]:
        addr = (base + (ty % 8) * 8 + (tx % 8)) & 0x7FFF
        idx = vram[addr].astype(np.int32)
    else:
        addr = (base + (ty % 8) * 4 + (tx % 8) // 2) & 0x7FFF
        byte = vram[addr].astype(np.int32)
        idx = np.where(tx % 2 == 1, byte >> 4, byte & 0xF)
    if valid is not None:
        idx = np.where(valid, idx, 0)
    return idx


def sprite_rgba(s, vram, pal_row, map1d, semi_alpha=255):
    idx = sprite_indices(s, vram, map1d)
    if s["bpp8"]:
        pal_idx = 256 + idx
    else:
        pal_idx = 256 + s["bank"] * 16 + idx
    rgb = bgr555_to_rgb(pal_row[pal_idx])
    alpha = np.where(idx != 0, semi_alpha if s["mode"] == 1 else 255, 0).astype(np.uint8)
    return np.dstack([rgb, alpha])


def composite(canvas, img, x, y):
    """Alpha-composite img (h, w, 4) onto canvas at (x, y), clipped."""
    ch, cw = canvas.shape[:2]
    h, w = img.shape[:2]
    x0, y0 = max(0, x), max(0, y)
    x1, y1 = min(cw, x + w), min(ch, y + h)
    if x0 >= x1 or y0 >= y1:
        return
    src = img[y0 - y : y1 - y, x0 - x : x1 - x].astype(np.float32)
    dst = canvas[y0:y1, x0:x1].astype(np.float32)
    sa = src[..., 3:4] / 255.0
    da = dst[..., 3:4] / 255.0
    out_a = sa + da * (1 - sa)
    safe = np.where(out_a == 0, 1, out_a)
    out_rgb = (src[..., :3] * sa + dst[..., :3] * da * (1 - sa)) / safe
    canvas[y0:y1, x0:x1, :3] = out_rgb.round().astype(np.uint8)
    canvas[y0:y1, x0:x1, 3] = (out_a[..., 0] * 255).round().astype(np.uint8)


def render_frame(cap, i, flt, margin=0, semi="blend", show_objwin=False, owner=None):
    """Render the OBJ layer. If `owner` is a (H, W) int array it receives, per pixel,
    the OAM index of the sprite on top (-1 where transparent)."""
    vram = cap.vram_for(i)
    pal_row = cap.pal[i]
    dispcnt = cap.reg(i, REG_DISPCNT)
    map1d = bool(dispcnt & 0x40)
    eva = cap.reg(i, REG_BLDALPHA) & 0x1F
    semi_alpha = 255 if semi == "opaque" else int(min(16, eva) / 16 * 255)
    canvas = np.zeros((GBA_H + 2 * margin, GBA_W + 2 * margin, 4), dtype=np.uint8)
    sprites = [s for s in decode_oam(cap.oam[i]) if flt(s)]
    # Lower OAM index wins, so draw from the highest index down.
    for s in reversed(sprites):
        if s["mode"] == 2 and not show_objwin:
            continue
        img = sprite_rgba(s, vram, pal_row, map1d, semi_alpha)
        composite(canvas, img, s["x"] + margin, s["y"] + margin)
        if owner is not None:
            x, y = s["x"] + margin, s["y"] + margin
            h, w = img.shape[:2]
            x0, y0 = max(0, x), max(0, y)
            x1, y1 = min(owner.shape[1], x + w), min(owner.shape[0], y + h)
            if x0 < x1 and y0 < y1:
                opaque = img[y0 - y : y1 - y, x0 - x : x1 - x, 3] > 0
                owner[y0:y1, x0:x1][opaque] = s["idx"]
    return canvas


def frame_durations_ms(count, fps=GBA_FPS):
    """Integer ms durations whose running total tracks the true GBA frame clock."""
    t = 1000.0 / fps
    return [round((k + 1) * t) - round(k * t) for k in range(count)]


# --------------------------------------------------------------------------
# Commands
# --------------------------------------------------------------------------

def cmd_info(args):
    cap = Capture(args.cap)
    m = cap.meta
    print(f"capture   {cap.dir}")
    print(f"name      {m.get('name')}  (state slot {m.get('slot')})")
    print(f"game      {m.get('game_title')} [{m.get('game_code')}]")
    print(f"frames    {cap.n}  ({cap.n / GBA_FPS:.1f} s)   finished={m.get('finished')}")
    print(f"vram      {0 if cap.vram is None else len(cap.vram)} distinct OBJ VRAM blocks")
    print(f"shots     {sum(1 for r in cap.index if r.get('shot'))}")
    modes = {}
    for i in range(cap.n):
        d = cap.reg(i, REG_DISPCNT)
        key = (d & 7, "1D" if d & 0x40 else "2D")
        modes[key] = modes.get(key, 0) + 1
    print("DISPCNT   " + ", ".join(f"mode {k[0]} {k[1]} x{v}" for k, v in modes.items()))

    def runs(reg):
        out, prev, start = [], None, 0
        for i in range(cap.n):
            v = cap.reg(i, reg)
            if v != prev:
                if prev is not None:
                    out.append((start, i - 1, prev))
                prev, start = v, i
        if prev is not None:
            out.append((start, cap.n - 1, prev))
        return out

    for name, reg in (("BLDCNT", REG_BLDCNT), ("BLDALPHA", REG_BLDALPHA), ("BLDY", REG_BLDY)):
        r = runs(reg)
        shown = ", ".join(f"{a}-{b}:{v:#06x}" for a, b, v in r[:12])
        more = f" ... (+{len(r) - 12} more)" if len(r) > 12 else ""
        print(f"{name:9} {len(r)} runs  {shown}{more}")
    presses = [(r["idx"], r["keys"]) for k, r in enumerate(cap.index)
               if r["keys"] and (k == 0 or cap.index[k - 1]["keys"] != r["keys"])]
    print("inputs    " + (", ".join(f"f{i}:{k:#05x}" for i, k in presses[:30]) or "none"))


def cmd_timeline(args):
    cap = Capture(args.cap)
    flt = SpriteFilter(args)
    frames = parse_frames(args.frames, cap.n)
    out_csv = Path(args.output or cap.dir / "timeline.csv")
    prev_pal = None
    rows = []
    for i in frames:
        sprites = [s for s in decode_oam(cap.oam[i]) if flt(s)]
        banks = [0] * 16
        for s in sprites:
            banks[s["bank"]] += 1
        pal = cap.pal[i]
        changed_bg = changed_obj = ""
        if prev_pal is not None:
            diff = (pal != prev_pal).reshape(32, 16).any(axis=1)
            changed_bg = "".join("x" if d else "." for d in diff[:16])
            changed_obj = "".join("x" if d else "." for d in diff[16:])
        prev_pal = pal
        luma = ""
        if args.luma:
            p = cap.shot(i)
            if p:
                luma = f"{np.asarray(Image.open(p).convert('L')).mean():.1f}"
        r = cap.index[i]
        rows.append([
            i, r["emu_frame"], f"{r['keys']:#05x}", r["vram_block"],
            f"{cap.reg(i, REG_DISPCNT):#06x}", f"{cap.reg(i, REG_BLDCNT):#06x}",
            f"{cap.reg(i, REG_BLDALPHA):#06x}", f"{cap.reg(i, REG_BLDY):#06x}",
            len(sprites), sum(s["affine"] for s in sprites), sum(s["mode"] == 1 for s in sprites),
            *banks, changed_bg, changed_obj, luma,
        ])
    header = ["idx", "emu_frame", "keys", "vram_block", "dispcnt", "bldcnt", "bldalpha", "bldy",
              "n_obj", "n_affine", "n_semi", *[f"bank{b}" for b in range(16)],
              "bg_pal_changed", "obj_pal_changed", "shot_luma"]
    out_csv.parent.mkdir(parents=True, exist_ok=True)
    with open(out_csv, "w", newline="") as f:
        w = csv.writer(f)
        w.writerow(header)
        w.writerows(rows)
    print(f"wrote {out_csv} ({len(rows)} frames)")

    # One row per frame: 256 BG colours | gap | 256 OBJ colours, 2 px per colour.
    fl = list(frames)
    rgb = bgr555_to_rgb(cap.pal[fl])  # (n, 512, 3)
    img = np.zeros((len(fl), 512 * 2 + 8, 3), dtype=np.uint8)
    img[:, : 512, :] = np.repeat(rgb[:, :256], 2, axis=1)
    img[:, 512 + 8 :, :] = np.repeat(rgb[:, 256:], 2, axis=1)
    img[:, 512 : 512 + 8] = (255, 0, 255)
    out_png = out_csv.with_name("palette_timeline.png")
    Image.fromarray(img).save(out_png)
    print(f"wrote {out_png} (rows = frames {fl[0]}..{fl[-1]}; left BG, right OBJ palettes)")


def cmd_sprites(args):
    cap = Capture(args.cap)
    flt = SpriteFilter(args)
    frames = parse_frames(args.frames, cap.n)
    cat = {}
    for i in frames:
        for s in decode_oam(cap.oam[i]):
            if not flt(s):
                continue
            sig = signature(s)
            e = cat.get(sig)
            if e is None:
                e = cat[sig] = dict(first=i, last=i, frames=0, slots=set(), sample=(i, s),
                                    _seen=-1)
            if e["_seen"] != i:
                e["frames"] += 1
                e["_seen"] = i
            e["last"] = i
            e["slots"].add(s["idx"])
    items = sorted(cat.items(), key=lambda kv: (kv[1]["first"], kv[0]))
    out_csv = Path(args.output or cap.dir / "sprites.csv")
    with open(out_csv, "w", newline="") as f:
        w = csv.writer(f)
        w.writerow(["id", "tile", "w", "h", "bpp8", "bank", "mode", "affine",
                    "first", "last", "frames", "oam_slots"])
        for n, (sig, e) in enumerate(items):
            tile, sw, sh, bpp8, bank, mode, affine = sig
            slots = sorted(e["slots"])
            slot_txt = f"{slots[0]}-{slots[-1]}" if len(slots) > 4 else ",".join(map(str, slots))
            w.writerow([n, f"{tile:#05x}", sw, sh, int(bpp8), bank, mode, int(affine),
                        e["first"], e["last"], e["frames"], slot_txt])
    print(f"wrote {out_csv}: {len(items)} distinct sprite signatures over frames "
          f"{frames.start}..{frames.stop - 1}")
    print(f"{'id':>4} {'tile':>6} {'size':>6} {'bank':>4} {'aff':>3} {'first':>6} {'last':>6} {'frames':>6}")
    for n, (sig, e) in enumerate(items[: args.limit]):
        tile, sw, sh, bpp8, bank, mode, affine = sig
        print(f"{n:>4} {tile:#06x} {sw:>2}x{sh:<3} {bank:>4} {int(affine):>3} "
              f"{e['first']:>6} {e['last']:>6} {e['frames']:>6}")
    if len(items) > args.limit:
        print(f"... {len(items) - args.limit} more in the CSV")

    if args.sheet:
        # Contact sheet: each signature drawn un-transformed, at 2x, with its id.
        cell, scale = 64 * 2 + 4, 2
        cols = 12
        rows_n = (len(items) + cols - 1) // cols
        sheet = Image.new("RGBA", (cols * cell, rows_n * (cell + 12)), (40, 40, 40, 255))
        draw = ImageDraw.Draw(sheet)
        for n, (sig, e) in enumerate(items):
            i, s = e["sample"]
            plain = dict(s, affine=False, double=False, bw=s["w"], bh=s["h"],
                         hflip=False, vflip=False, aff=None)
            map1d = bool(cap.reg(i, REG_DISPCNT) & 0x40)
            img = sprite_rgba(plain, cap.vram_for(i), cap.pal[i], map1d)
            im = Image.fromarray(img).resize((s["w"] * scale, s["h"] * scale), Image.NEAREST)
            cx, cy = (n % cols) * cell, (n // cols) * (cell + 12)
            draw.text((cx + 2, cy), f"{n} t{sig[0]:x} b{sig[4]}", fill=(255, 255, 0, 255))
            sheet.alpha_composite(im, (cx + 2, cy + 12))
        out_png = out_csv.with_name("sprites_sheet.png")
        sheet.save(out_png)
        print(f"wrote {out_png}")


def cmd_render(args):
    cap = Capture(args.cap)
    flt = SpriteFilter(args)
    frames = list(parse_frames(args.frames, cap.n))
    out = Path(args.output)
    out.mkdir(parents=True, exist_ok=True)
    bg = None
    if args.bg:
        bg = tuple(int(args.bg[k : k + 2], 16) for k in (0, 2, 4)) + (255,)
    images = []
    for i in frames:
        canvas = render_frame(cap, i, flt, margin=args.margin, semi=args.semi,
                              show_objwin=args.show_objwin)
        im = Image.fromarray(canvas, "RGBA")
        if args.scale > 1:
            im = im.resize((im.width * args.scale, im.height * args.scale), Image.NEAREST)
        if not args.no_png:
            im.save(out / f"{i:05d}.png")
        if args.apng:
            if bg:
                base = Image.new("RGBA", im.size, bg)
                base.alpha_composite(im)
                im = base
            images.append(im)
    print(f"rendered {len(frames)} frames -> {out}")
    if args.apng and images:
        durs = frame_durations_ms(len(images))
        images[0].save(args.apng, save_all=True, append_images=images[1:],
                       duration=durs, loop=0, disposal=1)
        print(f"wrote {args.apng} ({len(images)} frames at {GBA_FPS} fps)")


def window_masks(cap, i):
    """Per-pixel (OBJ visible, colour effects enabled) masks from WIN0/WIN1/WINOUT.
    The OBJ window is not modelled (treated as outside)."""
    dispcnt = cap.reg(i, REG_DISPCNT)
    shape = (GBA_H, GBA_W)
    if not dispcnt & 0xE000:
        return np.ones(shape, bool), np.ones(shape, bool)
    winin = cap.reg(i, REG_WININ)
    winout = cap.reg(i, REG_WINOUT)
    ctrl = np.full(shape, winout & 0x3F, dtype=np.int32)

    def region(h_reg, v_reg):
        h, v = cap.reg(i, h_reg), cap.reg(i, v_reg)
        x1, x2, y1, y2 = h >> 8, h & 0xFF, v >> 8, v & 0xFF
        xs = np.arange(GBA_W)
        ys = np.arange(GBA_H)
        inx = (xs >= x1) & (xs < x2) if x1 <= x2 else (xs >= x1) | (xs < x2)
        iny = (ys >= y1) & (ys < y2) if y1 <= y2 else (ys >= y1) | (ys < y2)
        return iny[:, None] & inx[None, :]

    # WIN1 first so WIN0 (higher priority) overrides it.
    if dispcnt & 0x4000:
        ctrl[region(0x42 // 2, 0x46 // 2)] = (winin >> 8) & 0x3F
    if dispcnt & 0x2000:
        ctrl[region(0x40 // 2, 0x44 // 2)] = winin & 0x3F
    return (ctrl & 0x10) != 0, (ctrl & 0x20) != 0


def cmd_verify(args):
    """Check the decoder against mGBA's own screenshots.

    Only pixels whose final colour we can predict from the OBJ layer alone are checked:
      - skipped: pixels of sprites that an enabled BG layer may cover (BG priority number
        lower than the sprite's), semi-transparent sprites, and frames where OBJ is an
        alpha-blend target (the result depends on the BG underneath);
      - modelled: brightness increase/decrease (BLDCNT mode 2/3 with OBJ as 1st target).
    Windows are not modelled; frames that use them can score lower.
    """
    cap = Capture(args.cap)
    frames = list(parse_frames(args.frames, cap.n))[:: args.step]
    flt = SpriteFilter(args)
    scores = []
    skipped_frames = 0
    for i in frames:
        p = cap.shot(i)
        if not p:
            continue
        shot = np.asarray(Image.open(p).convert("RGB"))
        if shot.shape[:2] != (GBA_H, GBA_W):
            sys.exit(f"screenshot {p} is {shot.shape[1]}x{shot.shape[0]}, expected 240x160")
        dispcnt = cap.reg(i, REG_DISPCNT)
        bldcnt = cap.reg(i, REG_BLDCNT)
        blend_mode = (bldcnt >> 6) & 3
        obj_first = bool(bldcnt & 0x10)
        if blend_mode == 1 and obj_first:
            skipped_frames += 1
            continue
        # Lowest priority number among enabled BG layers (BGxCNT at 0x08 + 2*n)
        bg_prios = [cap.reg(i, 0x08 // 2 + n) & 3 for n in range(4) if dispcnt & (0x100 << n)]
        min_bg = min(bg_prios) if bg_prios else 4

        owner = np.full((GBA_H, GBA_W), -1, dtype=np.int32)
        canvas = render_frame(cap, i, flt, semi="opaque", owner=owner)
        sprites = {s["idx"]: s for s in decode_oam(cap.oam[i])}
        ok_idx = [k for k, s in sprites.items() if s["prio"] <= min_bg and s["mode"] == 0]
        mask = np.isin(owner, ok_idx)
        total = int(mask.sum())
        if total == 0:
            continue
        obj_vis, fx_on = window_masks(cap, i)
        mask &= obj_vis
        total = int(mask.sum())
        if total == 0:
            continue
        expected = canvas[..., :3]
        if blend_mode in (2, 3) and obj_first:
            # mGBA applies the fade to the expanded 8-bit colour (verified on real captures)
            evy = min(16, cap.reg(i, REG_BLDY) & 0x1F)
            c8 = expected.astype(np.int32)
            c8 = c8 + ((255 - c8) * evy >> 4) if blend_mode == 2 else c8 - (c8 * evy >> 4)
            faded = c8.astype(np.uint8)
            expected = np.where(fx_on[..., None], faded, expected)
        match = int((expected[mask] == shot[mask]).all(axis=1).sum())
        scores.append((i, match / total, total))
    if not scores:
        sys.exit("no frames with both screenshots and checkable sprite pixels")
    for i, sc, total in scores:
        flag = "  <-- low" if sc < args.threshold else ""
        if args.verbose or flag:
            print(f"frame {i:5d}: {sc * 100:5.1f}% of {total} sprite pixels match{flag}")
    allm = np.mean([s for _, s, _ in scores])
    print(f"{len(scores)} frames checked, mean match {allm * 100:.1f}%  "
          f"({sum(1 for _, s, _ in scores if s < args.threshold)} below {args.threshold:.0%}; "
          f"{skipped_frames} alpha-blend frames skipped)")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)

    p = sub.add_parser("info", help="summary of a capture")
    p.add_argument("cap")
    p.set_defaults(func=cmd_info)

    p = sub.add_parser("timeline", help="per-frame CSV + palette timeline image")
    p.add_argument("cap")
    p.add_argument("-o", "--output", help="CSV path (default CAP/timeline.csv)")
    p.add_argument("--luma", action="store_true", help="add mean screenshot brightness (slower)")
    add_filter_args(p)
    p.set_defaults(func=cmd_timeline)

    p = sub.add_parser("sprites", help="catalogue distinct sprites and when they appear")
    p.add_argument("cap")
    p.add_argument("-o", "--output", help="CSV path (default CAP/sprites.csv)")
    p.add_argument("--sheet", action="store_true", help="also write sprites_sheet.png")
    p.add_argument("--limit", type=int, default=60, help="rows to print")
    add_filter_args(p)
    p.set_defaults(func=cmd_sprites)

    p = sub.add_parser("render", help="render the OBJ layer to transparent PNGs")
    p.add_argument("cap")
    p.add_argument("-o", "--output", required=True, help="output directory")
    p.add_argument("--scale", type=int, default=1)
    p.add_argument("--margin", type=int, default=0, help="extra pixels around the screen "
                   "so sprites partly off-screen are kept")
    p.add_argument("--semi", choices=("blend", "opaque"), default="blend",
                   help="semi-transparent sprites: use BLDALPHA's EVA, or draw opaque")
    p.add_argument("--show-objwin", action="store_true", help="also draw OBJ-window sprites")
    p.add_argument("--apng", help="also write an animated PNG preview here")
    p.add_argument("--bg", help="background colour for the APNG, e.g. 000000 (default transparent)")
    p.add_argument("--no-png", action="store_true", help="skip per-frame PNGs (APNG only)")
    add_filter_args(p)
    p.set_defaults(func=cmd_render)

    p = sub.add_parser("verify", help="compare the OBJ render with mGBA's screenshots")
    p.add_argument("cap")
    p.add_argument("--step", type=int, default=10, help="check every Nth frame")
    p.add_argument("--threshold", type=float, default=0.9, help="flag frames below this match")
    p.add_argument("-v", "--verbose", action="store_true", help="print every frame's score")
    add_filter_args(p)
    p.set_defaults(func=cmd_verify)

    args = ap.parse_args()
    args.func(args)


if __name__ == "__main__":
    main()
