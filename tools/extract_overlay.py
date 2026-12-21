#!/usr/bin/env python3
"""Recover a scrolling BG0 power overlay (Drake / Hawke / Olaf SCOP) from capture screenshots.

AW2 draws these overlays on BG0 (256x256, 4bpp), alpha-blended over the map (BLDCNT 0x1e41):
    out = min(31, (EVA*A + EVB*B) >> 4)     per 5-bit channel on hardware; mGBA does it on the
                                             8-bit expanded colours, which is what the screenshots show
where A is the overlay texel at ((x + BG0HOFS) mod 256, (y + BG0VOFS) mod 256) and B is the map underneath.
The capture did not dump BG VRAM, so the texture is solved from the screenshots:
  * B is the per-pixel most common value over overlay-free frames with the same camera (before and
    after the overlay), on pixels that agree in >= 80 % of them (units animate, menus come and go),
  * every frame with EVA > 0 gives each visible texel an interval constraint on A,
  * per texel, each channel takes the value satisfying most frames; the texel is transparent if
    "out == B" explains at least as many frames (transparent BG0 pixels are not blended).
Then the result is checked by re-rendering every overlay frame and comparing it with the screenshot.

Usage: python3 -I tools/extract_overlay.py captures/drake_cop -o assets/overlays/drake.png [--last N]
"""
import argparse
import os
import sys

import numpy as np
from PIL import Image


def load_io(cap):
    return np.fromfile(os.path.join(cap, "io.bin"), dtype="<u2").reshape(-1, 48).astype(np.int64)


def shot5(cap, i):
    a = np.asarray(Image.open(os.path.join(cap, "shots", f"{i:05d}.png")).convert("RGB"), dtype=np.int64)
    return a  # 8-bit: mGBA blends the 8-bit expanded colours, so work in 8-bit


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("cap")
    ap.add_argument("-o", "--out", required=True)
    ap.add_argument("--last", type=int, default=None, help="ignore frames after this one (e.g. camera pan)")
    ap.add_argument("--lag", type=int, default=0, help="screenshot i uses registers of frame i+lag")
    ap.add_argument("--first", type=int, default=None, help="ignore frames before this one")
    ap.add_argument("--pre-only", action="store_true", help="background from frames before the overlay only (weather changes after it)")
    ap.add_argument("--static-frames", type=int, default=50, help="frames before the overlay used to find static map pixels")
    args = ap.parse_args()

    io = load_io(args.cap)
    if args.lag:
        io = np.roll(io, -args.lag, axis=0)  # io[i] := registers of frame i+lag
    n = len(io)
    bldcnt, bldalpha = io[:, 40], io[:, 41]
    eva, evb = bldalpha & 31, (bldalpha >> 8) & 31
    h, v = io[:, 8], io[:, 9]
    dh, dv = np.diff(h) % 512, np.diff(v) % 512
    diag = [i + 1 for i in range(n - 1) if dh[i] and dv[i] and (bldcnt[i + 1] & 0x41) == 0x41]
    if not diag:
        sys.exit("no diagonal BG0 overlay phase in this capture")
    a, b = diag[0], diag[-1]
    if args.last is not None:
        b = min(b, args.last)
    frames = [i for i in range(max(a, args.first or 0), b + 1) if eva[i] > 0 and (bldcnt[i] & 0x41) == 0x41]
    print(f"overlay phase {diag[0]}-{diag[-1]}, using {len(frames)} frames {frames[0]}-{frames[-1]}, "
          f"EVA max {eva[frames].max()}")

    # Background B: per-pixel most common value over "clean" frames (nothing blended over the map, same camera
    # and display setup as the overlay), before and after the overlay. Menus, the HUD and unit animation frames
    # drop out; a pixel counts as static if it agrees in >= 80 % of the clean frames.
    dispcnt = io[:, 0]
    mode = (bldcnt >> 6) & 3
    bldy = io[:, 42] & 31
    cam = io[:, 10:16]
    def is_clean(i):
        if dispcnt[i] != dispcnt[a] or (cam[i] != cam[a]).any():
            return False
        if mode[i] == 1 and (bldcnt[i] & 0x3f) and eva[i] > 0:
            return False
        if mode[i] in (2, 3) and bldy[i] > 0:
            return False
        return True
    lo, hi = max(0, a - args.static_frames * 6), min(n, diag[-1] + 1 + args.static_frames * 6)
    after = [] if args.pre_only else list(range(diag[-1] + 1, hi))
    clean = [i for i in list(range(lo, a)) + after if is_clean(i)]
    if len(clean) < 3:
        sys.exit("not enough overlay-free frames with the same camera")
    stack = np.stack([shot5(args.cap, i) for i in clean])          # (K, H, W, 3)
    key = (stack[..., 0] << 16) | (stack[..., 1] << 8) | stack[..., 2]  # (K, H, W)
    cands = np.linspace(0, len(clean) - 1, min(12, len(clean))).astype(int)
    agree = np.stack([(key == key[c]).sum(0) for c in cands])       # (C, H, W)
    pick = agree.argmax(0)
    base_key = np.take_along_axis(key[cands], pick[None], 0)[0]
    base = np.stack([(base_key >> 16) & 255, (base_key >> 8) & 255, base_key & 255], -1)
    static = agree.max(0) >= 0.8 * len(clean)
    print(f"static background pixels: {static.mean():.1%} ({len(clean)} clean frames, {clean[0]}-{clean[-1]})")

    H, W = base.shape[:2]
    ys, xs = np.mgrid[0:H, 0:W]
    # votes[texel, channel, value] for value 0..31 ; tvotes[texel] transparent ; seen[texel]
    votes = np.zeros((256 * 256, 3, 32), np.int32)
    tvotes = np.zeros(256 * 256, np.int32)
    seen = np.zeros(256 * 256, np.int32)
    cand = (np.arange(32) << 3) | (np.arange(32) >> 2)  # the 32 possible 5-bit colours, expanded
    for i in frames:
        out = shot5(args.cap, i)
        E, F = int(eva[i]), int(evb[i])
        tx = (xs + h[i]) % 256
        ty = (ys + v[i]) % 256
        tid = (ty * 256 + tx)[static]
        o = out[static]           # (k, 3)
        bb = base[static]          # (k, 3)
        pred = np.minimum(255, (E * cand[None, None, :] + F * bb[:, :, None]) >> 4)  # (k, 3, 32)
        ok = pred == o[:, :, None]
        np.add.at(votes, tid, ok.astype(np.int32))
        np.add.at(tvotes, tid, (o == bb).all(-1).astype(np.int32))
        np.add.at(seen, tid, 1)

    col = votes.argmax(-1)                                   # (T, 3)
    best = votes.max(-1).min(-1)                              # frames explained by the colour (worst channel)
    transparent = tvotes >= best
    unseen = seen == 0
    print(f"texels seen: {(~unseen).mean():.1%}; transparent: {(transparent & ~unseen).sum() / max(1, (~unseen).sum()):.1%}; "
          f"mean frames per texel {seen[~unseen].mean():.1f}; colour agreement {np.mean(best[~transparent & ~unseen] / seen[~transparent & ~unseen]):.1%}")

    rgba = np.zeros((256 * 256, 4), np.uint8)
    rgb8 = (col << 3) | (col >> 2)
    rgba[:, :3] = rgb8
    rgba[:, 3] = np.where(transparent | unseen, 0, 255)
    img = Image.fromarray(rgba.reshape(256, 256, 4), "RGBA")
    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    img.save(args.out)
    print("wrote", args.out)

    # Verify: re-render each used frame on static pixels
    A = cand[col].reshape(256, 256, 3)
    T = (transparent | unseen).reshape(256, 256)
    match = []
    for i in frames:
        out = shot5(args.cap, i)
        E, F = int(eva[i]), int(evb[i])
        tx = (xs + h[i]) % 256
        ty = (ys + v[i]) % 256
        texel = A[ty, tx]
        tr = T[ty, tx]
        pred = np.where(tr[..., None], base, np.minimum(255, (E * texel + F * base) >> 4))
        match.append(((pred == out).all(-1) & static).sum() / static.sum())
    match = np.array(match)
    print(f"verify (static pixels): mean {match.mean():.2%}, min {match.min():.2%}")
    # palette size sanity: a 4bpp BG uses at most 16 colours per tile palette
    cols = {tuple(c) for c, t in zip(rgb8, T.reshape(-1)) if not t}
    print(f"distinct opaque colours: {len(cols)}")


if __name__ == "__main__":
    main()
