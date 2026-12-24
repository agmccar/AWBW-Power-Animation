# AWBW Power Animation: plan

Userscript that plays the Advance Wars 2 (GBA) CO Power / Super CO Power unit
"sparkle + flash" effect on AWBW's game page when a power is activated.

Status: development notes, kept for reference. The script is released (v0.7.0); sections are in the order they were
written, so earlier parts can be out of date where a later section or `CO_POWERS.md` says otherwise.

---

## 1. What we learned from the site code

Source: AWBW's front-end `game.js` and `gameReplay.js`, as served to the browser.

### The hook point
- Every server action goes through `handleResponse()` → `actionHandlers[action](data)`
  (game.js ~1305, ~1485). `actionHandlers` was a top-level `var` (`window.actionHandlers`).
  **In the current build (`game_v1797384531.js`, 2026-12-21) it is a top-level `const`** (line 1161), as is
  `powerAnimations`: no longer on `window`, but reachable by bare name from page context, and the object is
  still mutable, so wrapping `actionHandlers.Power` works. `handleResponse` (line 1326) still looks the handler
  up on every call. `powerHandler` (line 3884) is unchanged in behaviour. Page data (`unitsInfo`, `playersUnits`,
  `playersInfo`) is reassigned by the `Sync` action, so it must be read fresh each time, never cached.
- **One hook covers every case:**
  - Your own click: `.cop-button` / `.scop-button` click → `emitData(webSocket, {action:"Power"…})`
    (game.js ~80). The server sends the action back over the socket → `handleResponse`.
  - Opponent's power: arrives over the socket → same path.
  - Replays: `gameReplay.js` ~594 calls `handleResponse(nextAction, …)` → same path.
- The `powerRes` payload has `playerId`, `coPower` (`"Y"` = COP, `"S"` = SCOP),
  `coName`, `powerName`, plus `unitReplace` / `hpChange` / `global` and so on.

### What the site already does in `powerHandler` (game.js 4184)
1. `showEventScreen(...)`: the "X activated Y's Z!" banner. It closes after 5 s
   (`eventScreenCloseTimer`) or on click, and queues if another event is already showing.
2. It updates power bars, HP (Olaf/Hawke style), fuel and vision.
3. `powerAnimations[coName]`: a per-CO animation table that already exists. Only
   `Sturm: animMeteor` is in it. Their meteor is the pattern to copy: an absolutely
   positioned element inside the map at `x*16, y*16`.

### Unit DOM
- Each unit is `<span class="game-unit" data-unit-id="…">` inside `#gamemap`, with
  `left: x*16px; top: y*16px` (game.js 3017). The images inside are
  `img.sprite`, `img.unit-ricon` (HP), and `img.unit-licon` (capture/load/dive).
- `#gamemap` is scaled with CSS (`applyScale`). Anything we put inside it at 16 px
  grid coordinates scales for free, including in the AWBW Enhancements "maximized" view.
- Data: `playersUnits[pid]` → unit ids, and `unitsInfo[id]` → `units_x`, `units_y`, `units_carried`.
  In fog, enemy units you can't see have no span, so we only animate spans that exist.
  That way nothing hidden gets revealed.
- `areAnimationsOn(playerId)` is the site's own animation setting. We should respect it.

---

## 2. Asset extraction (AW2 USA ROM + mGBA)

Needs: mGBA 0.10+ (for Lua scripting), a ROM dumped from your own Advance Wars 2 (USA) cartridge, save states set up
just before a power, Python 3 + Pillow + numpy, and Node 22 for the test harness. Optional: Aseprite, ffmpeg, ImageMagick.

### Key technical question to settle first: overlay vs. unit effect
The GBA effect is probably **two different things layered**:
- **Sparkles**: generic OBJ sprites drawn over each unit. These are the same for every unit,
  so they can be extracted as a transparent GIF / sprite sheet. ✅ Fits the "gif" plan.
- **Flash**: the unit itself turning white or bright. On the GBA this is usually done by changing the
  palette or the blend/brightness registers (`BLDCNT`/`BLDY`), not by separate artwork.
  A GIF can't recolour AWBW's own sprite underneath. That part is better done in CSS
  (`filter: brightness() …` keyframes on `.game-unit img.sprite`), with timing copied from the ROM.

Phase 0 tells us which parts are which.

### Phase 0: reference capture (about 15 minutes, manual)
1. In mGBA, load a save state on a map just before a COP is ready (and one before an SCOP).
2. Record at normal speed with **Tools → Record GIF/WebP/APNG** (or Record A/V) so we have a reference
   clip of the whole sequence: banner → sparkle → flash → back to the map.
3. Do it again with background layers off (**Audio/Video → Video layers → uncheck BG0–BG3**). Only OBJ
   sprites remain. If the sparkles are still visible, they're sprites. If the units flash in this
   view too, the flash is palette- or blend-based.

### Phase 1: extract frames, two options
- **A. Manual / fast**: BG layers off, **frame-advance** (Ctrl+N) through the effect, save a screenshot each
  frame (or use the APNG recording), count frames per pose. Then crop one unit's cell and key out the backdrop
  colour. Use **Tools → View sprites** to export the sparkle sprite tiles as PNGs with the right palette.
- **B. Scripted / exact (recommended)**: mGBA 0.10 has **Lua scripting** (Tools → Scripting). A short
  script advances frames during the effect and logs, per frame: OAM entries (which tiles, where), OBJ palette,
  and `BLDCNT`/`BLDALPHA`/`BLDY`. It also dumps the OBJ tile VRAM. A Python script then rebuilds the
  exact frames with exact timing. That gives the true frame count and durations, plus the flash curve to
  copy in CSS.
- We don't need to hunt for compressed graphics in the ROM. Reading VRAM/OAM from the running game avoids
  LZ77 decoding and pointer hunting entirely.

### Phase 2: build the assets
- Output at **native 1× pixel size** (AW2 and AWBW both use 16×16 unit tiles). AWBW's CSS scale enlarges
  them, so we add `image-rendering: pixelated`.
- The sparkle may spill past 16×16. If so, the canvas gets bigger and we use a negative offset to centre it on the tile.
- Deliverables: `cop.gif`, `scop.gif` (transparent), plus maybe `cop.png` / `scop.png` sprite sheets.
- ⚠️ **GIF timing gotcha**: one GBA frame is 16.7 ms. GIF delays are in 10 ms steps, and browsers
  change any delay **under 20 ms to 100 ms**. Frames have to be merged into ≥ 20 ms steps, which
  loses a little timing accuracy.
- ⚠️ **GIF restart gotcha**: a GIF that's already cached may not restart from frame 0 when reused. Ways around it:
  a fresh `blob:` / data URL for each play, or…
- **Recommendation**: build the GIFs (good for sharing and previews), but have the userscript play a
  **PNG sprite sheet with CSS `steps()` animation**. That gives exact timing, a clean restart every time,
  and full 8-bit alpha. It also syncs easily with the CSS flash.

### Tools to install (all optional; each one makes a step easier)
| Tool | Why |
|---|---|
| `gifsicle` (`apt install gifsicle`) | Assemble and optimise GIFs, set per-frame delays exactly |
| `python3-numpy` | Faster pixel work in the rebuild script |
| Tampermonkey (or Violentmonkey) in the browser | Run the script |
| Aseprite | Hand-fix frames; CLI `--sheet` export |

---

## 3. Userscript design (draft)

```
@match https://awbw.amarriner.com/game.php*
@grant none, @run-at document-idle
```
1. Wait for `window.actionHandlers` / `window.playersUnits`.
2. Wrap `actionHandlers.Power`: call the original, then schedule our effect using
   `powerRes.playerId` and `powerRes.coPower`.
3. Collect targets: `playersUnits[pid]` → skip `units_carried !== "N"` → find
   `#gamemap span.game-unit[data-unit-id=ID]` → skip if missing (fog).
4. For each target, add an overlay `<div class="pa-sparkle pa-cop|pa-scop">` to `#gamemap`
   at the unit's `left/top`, with `pointer-events:none` and a z-index above units. Add a flash class to the unit span.
   Optional small per-unit stagger if AW2 does that.
5. Remove the overlays on `animationend` (plus a timeout in case that never fires).
6. Skip if `areAnimationsOn()` is false, or when a replay is fast-forwarding or jumping (needs checking).
7. Assets: embed as base64 data URIs so it's one self-contained file, or `@resource`. Depends on how it's shared.
8. Debug hook: `window.awbwPowerAnim.play(pid, 'Y'|'S')` triggers the visual only, without touching
   game state. That makes testing safe on any game page.

### Testing plan
- Use the debug hook on any game page.
- **Replays** of finished games that had powers. This is real data and changes nothing.
- A live game, last, to check timing next to the event banner.

---

## 3b. Phase 0 checklist (mGBA, about 15 minutes)
Launch mGBA → File → Load ROM → your unmodified AW2 (USA) ROM.

1. **Full reference, COP:** File → Load state → slot 1. Tools → **Record GIF/WebP/APNG…** → choose APNG, and
   save it as `reference/cop_full.png`. Start recording, activate the COP, and let it play until the map
   is back to normal. Stop recording.
2. **Sprites only, COP:** load slot 1 again. **Audio/Video → Video layers** → uncheck **BG0, BG1, BG2, BG3**
   (leave OBJ on). Record again as `cop_obj.png`. Then re-check the BG layers.
3. Repeat 1–2 with **slot 2** (SCOP): `scop_full.png`, `scop_obj.png`.
4. **Notes:** whose units were on screen, roughly where they were, and whether the sweep order looked like rows,
   columns, or something else. A phone video is fine too if APNG recording is awkward.
5. Optional: during the effect, pause (Ctrl+P) and open **Tools → Game state views → View sprites** and **View palette**,
   then screenshot those windows. That helps confirm which parts are sprites and which are colour changes.

These clips are the ground truth. The Lua dump (next step) gives exact frame data, and we check it against them.

## 3c. What the reference recordings showed (2026-12-20)
Recordings: `reference/{andy,olaf}_{cop,scop}_{full,obj}.png`. These are mGBA APNGs, 240×160, about 20 fps
(every 3rd GBA frame, 50.2 ms per frame), 11–20 s each.
- **Units are sprites (OBJ) in AW2,** like the effect, so effect and unit positions share
  one coordinate space. That matters because **the camera scrolls during the sweep** (andy_cop_obj around frame 166).
- **Each unit gets a burst:** a white ring about 40 px across with an orbiting ellipse (likely affine-rotated), which
  closes in, then yellow 4-point sparkles and a diagonal "glint" streak. It's much bigger than one 16 px tile, so our overlay
  needs a canvas of about 48–64 px centred on the unit.
- **The sweep overlaps:** 2–3 bursts are in flight at once, starting a few frames apart.
- **Different COs have different animations** (author's observation). The catalogue is incomplete: so far Andy and Olaf, COP and SCOP.
  Captures will show whether the per-unit burst itself differs between COs, or only the banner/screen effects
  (e.g. Olaf's snow).
- These 20 fps clips are for looking at, not for timing. Exact data comes from the Lua captures below.

## 3e. Findings from the Lua captures (2026-12-20)
Captures: `captures/{andy,olaf}_{cop,scop}`. **`verify`: 99.6–100 % on all four**, so the decoder matches mGBA exactly
(after modelling BG priority, windows, and mGBA's 8-bit brightness fade).
- **Correction to 3c:** in AW2 the **units are on a BG layer; the buildings are OBJ sprites**. The power effect is OBJ.
- **The burst is OBJ palette bank 5** in every capture. The banner is banks 3–4; buildings are banks 8–10; the HUD is banks 1/6/7/14/15.
- **Two generic bursts:**
  - COP: 9 distinct images (a 64×64 affine ring + eight 32×32 sparkle/glint frames, tiles `0x1ca`–`0x23a`, plus ring `0x28a`).
  - SCOP: 19 distinct images (bigger orange comet swirl + large X flash, extra 16×16 / 8×16 pieces).
  - **The SCOP art is pixel-identical for Andy and Olaf.** COP and SCOP share only the ring. Still to confirm: is the COP burst also
    identical across COs? (Olaf's COP has none; capture another CO that buffs or heals on COP.)
- **No burst when a power doesn't affect units:** Olaf's COP (Blizzard) only changes the weather. It shows a whole-screen fade to white
  (BLDCNT `0x00bf`, BLDY 0→16→0, frames 617–714) and snowflake sprites (bank 2).
- **Bursts land on *affected* units.** Andy's COP and SCOP hit Andy's units (repair). **Olaf's SCOP hits the enemy's units** (Winter Fury damage).
- **COP timing:** each burst lasts **26 frames (435 ms)**. A new burst starts every **6 frames (100 ms)**, with a pause of about 13–15 frames whenever
  the camera pans. The ring starts at ¼ scale. The burst is centred exactly on the unit's tile (screen position ≡ 8 mod 16).
- **Order:** not a left-to-right sweep. It appears to be the game's internal unit-list order (→ AWBW `units_id` order is the natural match).
- **The camera pans one or two tiles between groups of units; there is no screen shake.** *(Corrected 2026-12-20: this was
  first misread as a "screen shake".)* In andy_cop at frames 508, 539, 570 and 591 the BG scroll moves up to 15 px over about 6 frames,
  then the register snaps back while the tilemap is redrawn one tile over. Sprites move with it and stay moved
  (a building goes from y 128 to 112). On AWBW the whole map is visible, so the pans and the pauses that come with them can be dropped.
- SCOP timing still needs proper per-unit tracking (the big X flashes spread out and confuse simple clustering). That's for `build_assets.py`.
- Tool output per capture: `sprites.csv`, `sprites_sheet.png`, `timeline.csv`, `palette_timeline.png`.

## 3f. All 19 COs captured: see `CO_POWERS.md`
`CO_POWERS.md` is the per-CO reference: burst families (F1 = every SCOP, F2–F10 = COP families), targets (own, enemy, both,
spawned units), screen flashes, timing, the AWBW targeting rules, and borrowed effects for the AWBW-only COs.
Generated data: `captures/survey.md`, `captures/survey.json`, `captures/survey_families.png` (`tools/survey_captures.py`).
Outstanding capture: **Eagle COP with air units on the map.**

## 3g. Assets built (`tools/build_assets.py` → `assets/`)
- `assets/bursts/F1…F11.png`: sprite sheets, one frame per GBA frame (16.74 ms), with the unit's tile centre at the frame centre
  (`anchor_x/anchor_y` in the manifest). COP families are 64×64 and 23–28 frames; F1 (SCOP) is 96×96 and 36 frames.
- `assets/bursts/F*.gif`: transparent GIFs, every 2nd frame, delays alternating 30/40 ms (≈ 33.5 ms average).
- `assets/manifest.json`: per family the geometry, frame count, duration and stagger. Screen-flash curves (BLDY 0–16 per frame):
  `scop_pre` 16 f (bursts start 19 f after it ends; not played since v0.5.1, as it belongs to the banner AWBW replaces), `no_unit` 79 f, `weather` 92 f (starts 11 f after the last burst
  when the power has bursts), `meteor` 60 f.
- `assets/preview.png`: every family, every 2nd frame, for review.
- How it's extracted: per family, a vote over every burst (sprite image + offset from the unit + relative frame, ±2 f jitter)
  separates each burst from neighbours 16 px away. COP bursts are exactly centred on the unit. The representative is the longest,
  least crowded burst.
- `assets/overlays/{drake,hawke}_{cop,scop}.png`, `olaf_scop.png`: the 256×256 scrolling CO overlays (see CO_POWERS.md §2). The
  capture has no BG VRAM, so `tools/extract_overlay.py` solves each texel from the screenshots: `out = (EVA·A + EVB·B) >> 4` on mGBA's
  8-bit colours, with the map B taken as the per-pixel mode over overlay-free frames. Commands used:
  `drake_cop`, `drake_scop` (no options), `hawke_cop --last 643`, `hawke_scop --last 861` (camera pans), `olaf_scop --pre-only --last 825`
  (snow changes the map during the overlay). Verify: 96–99 % of pixels match exactly (Olaf 90 %: snow sprites on top).
- ⚠ `assets/` contains ROM-derived Nintendo artwork. Keep it out of the public repo (remote host or local import, see §5).

## 3h. Userscript v1 (`awbw-power-animation.user.js`, 2026-12-21)
- Hook: wraps `actionHandlers.Power` (bare-name access, `@grant none`, `@inject-into page`). Snapshots `units_moved`
  before the original runs (for Eagle's SCOP), then plans and plays after it (so spawned units and positions are current).
- Targets/families/flashes: the `RULES` table = CO_POWERS.md §3; response-driven where possible (`hpLoss.players`,
  `unitAdd`, `unitReplace` with `units_moved` 1→0, `weatherReplace`). Carried units and units without a visible span are skipped.
  Dual Strike (AWBW-only) COs: added in 0.5.0, see below.
- Playback: everything is scheduled at once as Web Animations with delays (sheet = `steps(n)` on `background-position`;
  flashes = white overlay, opacity evy/16 per GBA frame). A new power cancels anything still playing (replay skipping).
  Bursts z-index 120 (units are 100–110), flash 202, all inside `#gamemap` so AWBW's scale applies.
- Timing data (family geometry, stagger, the four flash curves) is embedded in the script: numbers only, no art.
  Art comes from **remote** (`<base>/bursts/F*.png`, optional `<base>/manifest.json`) or **local import** (panel → files →
  IndexedDB). Sheets are size-checked; a missing/bad sheet falls back to the CSS placeholder for that family.
- Settings: `CONFIG` block + panel (✦ button in the map toolbar, after Menu; floats bottom-right if the toolbar is missing) persisted in localStorage (`awbwPowerAnim.settings.v1`, only
  values that differ from CONFIG). Panel has test buttons (player + CO override).
- Debug: `awbwPowerAnim.play(pid, 'Y'|'S', co)`, `.plan()`, `.cancel()`, `.status()`, `.openSettings()`.
- Tested on `tools/test_page.html` (a mock shaped like the new game.js) via headless Firefox + WebDriver BiDi
  (`node tools/bidi_shot.mjs <outdir> <jobs.json>`): hook, all 38 powers' targets/flashes, remote and local-import
  sources, placeholder, panel. **Not yet run on the real site.**
- **Outline pulse** (added 2026-12-21, see CO_POWERS.md §2): one shared SVG filter (`#pa-pulse-filter`) on
  `.game-unit.pa-pulse > .sprite`. It masks opaque pixels with r+g+b ≤ `pulseDarkThreshold` (AWBW outlines are 0–8; the next
  darkest colour in AWBW sprites is ≥ 56) and lays a grey flood over them. A `requestAnimationFrame` loop sets the flood
  level from `PULSE_WAVE` on a global clock. A 250 ms reconcile adds or removes the class for players whose
  `players_co_power_on` is Y/S, from `plan.pulseAt` onward. Debug plays pulse for 8 s. Panel toggle: "Outline pulse". Units showing a greyed `gs_` sprite (waited) are skipped, as on the GBA.
- **Replays** (`gameReplay.js`, added 0.3.0): next action / next turn call `handleResponse(next, queue, false)` →
  `actionHandlers.Power`, the same hook as live play, so powers play identically. Stepping on cancels at once:
  a capture-phase listener on `.replay-controls` / `.replay-close` clicks and on arrow keys (only while `.replay-controls` is
  shown) cancels bursts and flashes before AWBW handles the input. `window.updateGameState` (back, turn/day jumps, close) is
  wrapped to cancel and re-sync the pulse. Turn-forward autoplay is one click, so its actions don't cancel each other
  (same as live). Downloaded replay files spell `playerID` / `weather`; the script accepts both, though the browser feed
  most likely uses `playerId` (AWBW's own powerHandler reads it).
- **Hook order (0.3.2):** the primary hook is `window.handleResponse` (a function declaration, so callers look it up by name).
  The `actionHandlers.Power` wrapper is only a fallback, and a WeakSet makes sure each Power animates once. Reason: another
  userscript (a music player: `onPower(data) { ahPower.apply(actionHandlers.Power, [data]); if (!musicSettings …`) saves the
  original handler early and installs its own after us, cutting our wrapper out (seen live in Firefox, 2026-12-21).
  `awbwPowerAnim.diag()` reports `powerSeenVia`, `powerIsAwbwOriginal` and `powerFn` for this kind of case. Confirmed on the
  live site: a replay step to Max's COP played 6 F6 bursts from the imported sheets. The browser's replay feed uses `playerId`
  (the downloaded replay files use `playerID`).
- **CO overlays (0.4.0):** `RULES` 4th element names the overlay. `playOverlay` puts a `.pa-overlay` (z-index 115: above units, below
  bursts) over the map: opacity per frame from `OVERLAY_IN`/hold/`OVERLAY_OUT`, background-position stepping (−10, +12) px per frame.
  Bursts wait 39 f for the overlay. Art: remote `<base>/overlays/<name>.png` or imported files; fallback = base colour with 45° stripes.
  Panel toggle "CO overlays". Hawke's camera pan during his overlay is not reproduced.
- **Weather timing (0.4.1):** AW2 changes the weather at the peak of the weather flash (full white); AWBW's powerHandler calls
  `changeWeather()` at once. When a weather power (Olaf COP/SCOP, Drake SCOP) will animate with flashes on, the handleResponse
  hook hands AWBW a *copy* of the action without `weatherReplace` (the original object stays intact for replays) and calls
  `changeWeather(code)` itself at `weather flash start + 30 f`. A pending change is applied at once when any other action arrives,
  on a replay step or jump, on cancel, or if the animation ends up skipped. With flashes off nothing is deferred.
- **Dual Strike COs (0.5.0):** Grimm, Jake, Javier, Jugger, Kindle, Koal, Rachel, Sasha and Von Bolt, per the author's findings in
  CO_POWERS.md ("DUAL STRIKE CO FINDINGS" and the implementation notes after it). Kindle's COP targets enemy units whose HP dropped
  in `unitReplace` (both the live and the per-viewer replay shape) and uses the `kindle_cop` overlay (a copy of `hawke_scop.png` to
  edit). Von Bolt's SCOP is an invented three-flash curve (`vonbolt`, 82 f), no bursts. Tested on the mock page: all 18 powers
  plan as specified; Kindle's replay-shape response targets exactly the damaged units.
- Known gaps:
  Greasemonkey 4 (always sandboxed) can't reach the page's `const`s, so use Tampermonkey or Violentmonkey.

## 3i. Banner effect: analysis and design (2026-12-22, planned for 0.7.0)
**Banner effect** = AW2's full-screen sequence between the CO's dialogue line and the bursts: backdrop, CO artwork, and the
power's name animating in and out. Optional. **On by default as a box** since 0.7.0 (first planned as off, because it hides the board).
Status: built into the userscript as v0.7.0 (2026-12-23), silent; not yet tried on the live site.

### What the captures show
Checked on Andy's COP and SCOP; backdrops and portraits compared by eye across 12 powers (11 COs). Frame numbers are capture frames.
- **COP** (`andy_cop`, about 264–498, 3.9 s): the red speed-line backdrop fades in over the map → the letters pop in one by one while the
  portrait slides in from the right → hold → the portrait slides out to the left as the letters leave → the backdrop fades out to the map.
- **SCOP** (`andy_scop`, about 390–870, 8 s): "SUPER POWER" wipe over the map (about 1.7 s; the map shows through its letters) → white flash
  (peak near 478) → fire backdrop → the portrait fades in → streaks appear over the fire → the letters fly in, a blue bar joins them → hold → the letters
  scatter and the bar splits → white flash (peak near 861) → map.
- **The portrait and the name letters are sprites (OBJ).** `decode_capture.py render` extracts them with transparency (in COP
  captures, filter out the map's building sprites).
- **The backdrops are background layers**, and the captures have no BG VRAM, so they exist only in the screenshots. They look the same for
  every CO: one for COPs, one for SCOPs (fire plus streaks). A CO's portrait looks the same in COP and SCOP.
- All 37 AW2 powers are captured (18 COs × 2, plus Sturm's SCOP).

### Implementation: options compared
| | A. Clip per power | **B. Layered (chosen)** | C. Cart-accurate |
|---|---|---|---|
| What | GIF/WebP/WebM, flash to flash | shared backdrops + portrait + letters, moved by the script | B, with every register and tile effect reproduced |
| Download | measured on Andy at 30 fps: COP 0.9–1.1 MB, SCOP 1.7–3.2 MB; roughly 50 MB for all 37 as WebP | estimated under 1 MB for all | similar to B |
| Fades and wipe | the captured GBA map is baked in | AWBW's own map shows through | as B |
| Dual Strike COs | a whole animation each | a portrait and a name each | as B |
| Work | least | moderate | most, for little visible gain |

B uses one COP template and one SCOP template, with the motion timing read from the captures. Letterboxing the full-board mode (below)
means a clip would fit there too, so the choice of B rests on size, the see-through fades and wipe, and the Dual Strike COs.

### Decisions (author, 2026-12-22)
- **Implementation: layered** (option B).
- **Display is a setting:** Off / Box (default) / Full board. Both modes replace AWBW's own event box.
- **Box:** follows AWBW's zoom, so one banner pixel equals one unit pixel on the board. That is 240×160 px inside `#gamemap`
  (15×10 tiles), which `applyScale` then scales for free.
- **Full board:** the 3:2 GBA screen as large as fits the board's width and height, with **black letterboxing**. The whole
  picture is scaled together; the portrait is not anchored to a board corner. The scale is usually fractional, which makes pixels
  slightly uneven with `image-rendering: pixelated`: close enough for now, judge it later.
- **Full-board black bars** fade in and out with the backdrop.
- **Maps smaller than 15×10 tiles:** the box shrinks to fit the board.
- **SCOP keeps the "SUPER POWER" wipe** (the full 8 s).
- **No player name**, as on the cart.
- **When it plays is a setting too:** always, or replays only.
- **Sound:** silent for the MVP. The typing and other banner sounds are to be added once the MVP works.
- **CO dialogue line:** skipped.

### Integration notes
- The bursts, overlays and flashes wait until the banner ends (today they start at once, under AWBW's box). The weather change must wait too.
- Hide AWBW's box but leave its lifecycle running: `showEventScreen` queues further events (e.g. next turn) and
  `closeEventScreen` releases them. Its `eventScreenCloseTimer` is 5 s, shorter than a SCOP banner, so that timer must be extended.
- A click skips the banner (AWBW's box closes on click too). Stepping or jumping in a replay cancels it.
- Reuse the asset sources (remote, IndexedDB import). If the banner art is missing, show AWBW's own box as usual.

### Left for the author
- Letters that never occur in AW2's power names (probably a capital K, for Knuckleduster): the author draws them.
- Dual Strike CO portraits: the author sources them (done).
- Until then, the banner uses placeholders for both.

### Prototype (2026-12-23)
- `tools/extract_banner.py` → `assets/banner/` (ROM-derived, not committed): speed lines, fire, the two wipe halves, portraits, letters.
  About 32 KB for the shared art plus Andy. COPs and SCOPs use the same speed-line picture and the same letters. Portraits are stored mirrored.
- The renderer (first `tools/banner_prototype.js`, now `drawBanner` in the userscript) draws any frame from its number on one 240×160 canvas,
  which CSS scales. No art inside.
  Compared with every screenshot of both captures: exact or within 0.6 % of pixels wherever the banner covers the screen. Larger differences
  occur only where the map shows through (its units animate) and on the first frame of the SCOP's last fade.
- **Timing depends only on the name's length n (spaces count)**, checked against all 37 captures. Frames from the banner's start:
  - COP: letter k pops in at 64 + 4k (2× → 1× in 8 f); exit starts at max(290 − 12n, 74 + 4n), again 4 f per letter; fade-out 13 f after the last
    letter starts to leave; 3.8–4.7 s in all for the captured names.
  - SCOP: wipe 0–65, white by 96, fire from 102, portrait 142–190, streaks from 191, letter k at 206 + 8k (from the right, top, left, bottom in
    turn); exit at max(last letter + 105, 383), bar 80 f before it; back on the map 71 f after it; 7.7–8.5 s in all.
  - Letters are 15 px apart (8 px for i and l). COP names start at x = 8, SCOP names are centred.
- The SCOP's fire has a heat haze: a per-row shift of up to 2 px that climbs 2 rows per frame.
- **In the userscript:** `playBanner` / `endBanner`. Bursts, overlays, flashes, sounds, outline pulse, the weather change and Sturm's meteor
  start when the banner ends. Another action ends it early (within its first second AWBW's box then shows after all); so does a click.
  A replay step cancels it. AWBW's box is held open but hidden meanwhile, so queued events come after the banner.
- **Portraits:** `assets/banner/portraits/<set>/<set>_<co>.png`, sets `aw1` (11 COs), `aw2` (19, `extract_banner.py`) and `ds` (all but Sturm).
  Setting `portraits`, default `aw2`; fallback: chosen set → AW2 → Dual Strike → placeholder. The set is in the file name because imported
  files lose their folder. `tools/split_portraits.py` cuts AW1 and DS out of `../aw1-cos.png` and `../ds-cos.png`. DS art is full-body
  (144×320); the banner uses the top 160 rows, and the whole figures are in `assets/co_art/ds/`. Setting `portraitsJp`: the
  `<co>_jp` files, for the COs that have one in the chosen set (AW2 has none).
- **`font.png`** (441×65) is finished by hand: A–Z over a–z, 16×32 cells, 17 px apart across and 33 px down. `i` and `l` sit 4 px into their
  cell and `t` 1 px, which the script subtracts (`FONT_INSET`). `extract_banner.py` never overwrites it.
- Test page: banner buttons, plus `&map=20x20`, `&banner=box|full`, `&f=<frame>`.

### Next steps
1. ☑ `capture_power.lua` saves BG VRAM (`bgvram.bin`, and `bg_block` in `frames.tsv`). ☑ Recorded: `andy_cop_bg`, `andy_scop_bg`.
2. ☑ Prototype Andy's COP and SCOP in both display modes on `tools/test_page.html`. ☑ Approved.
3. ☑ The other portraits, the letters, the settings, replay handling and event-box integration. ☐ Test on the live site.
4. ☑ Portraits for every CO (AW1, AW2, Dual Strike, Japanese designs).
5. ☑ Banner sounds, SCOP only (the logs show no sound in AW2's COP banner): `banner_start` (`_bh` for Black Hole COs, Sturm and Von Bolt)
   at frame 0, `banner_letter` at 218 + 8k as each letter lands (spaces too), `banner_out` 2 f before the exit; it rings on into the bursts.
   Timed against `captures/sound/andy_scop_multi.mkv`.
   "Show the banner": always / except in live games (default) / replays only. Live = the game info menu's "Game Timer" has a bank under a day and
   under an hour per turn (`5m + 2m/turn`; async is e.g. `10d + 2d/turn`), else "Live League"/"Live Queue" in the title.
6. ☑ The music player's own power sounds (AW1 jingle, Colin's gold rush) are blocked while ours play: `Howl.prototype.play` is wrapped, only
   for 2.5 s after a power. They are recognised by their length, read (never written) from the player's IndexedDB `awbw_music_player`.
   This replaces the earlier decision to accept the overlap.

## 3d. Capture tools (`tools/`)
**`tools/capture_power.lua`** (mGBA 0.10.x). Records OAM, palettes, display/blend registers, OBJ and BG VRAM (when they
change), a screenshot, and held keys every frame, plus WRAM/IWRAM at start and end.
1. mGBA → load the unmodified AW2 ROM → **Tools → Scripting…** → File → Load script → `tools/capture_power.lua`.
2. In the scripting window's input line: `cap("andy_cop", 1)` loads state slot 1 and starts recording.
3. Play: activate the power, press A through the dialogue, and wait until the map is back to normal → `stop()`.
   (It auto-stops after `CFG.maxFrames` = 2400 frames, about 40 s.)
4. Output goes to `captures/andy_cop/`. Expect roughly 20–80 MB per capture.
   Name captures `<co>_<cop|scop>` to match `reference/`.
- State loads use flags 0 (core state only), so the cartridge `.sav` is never touched.
- Options go before `cap()`: `CFG.screenshots=false`, `CFG.maxFrames=3600`, `CFG.outRoot="/abs/path"`. `status()` shows them.

**`tools/decode_capture.py`** (Python 3 + numpy + Pillow; run with `python3 -I`):
```
python3 -I tools/decode_capture.py verify   captures/andy_cop      # run first: decoder vs mGBA screenshots
python3 -I tools/decode_capture.py info     captures/andy_cop      # frames, video mode, blend regs, inputs
python3 -I tools/decode_capture.py timeline captures/andy_cop      # timeline.csv + palette_timeline.png
python3 -I tools/decode_capture.py sprites  captures/andy_cop --sheet   # sprite catalogue + contact sheet
python3 -I tools/decode_capture.py render   captures/andy_cop -o out/andy_cop \
        --frames 400:700 --pal 5 --margin 32 --scale 3 --bg 000000 --apng out/andy_cop_preview.png
```
Workflow: `sprites --sheet` shows which tiles or palette banks belong to the burst and when they first appear.
`render` with `--tiles/--pal/--oam` (and the `--x-*` exclusions) then isolates them. `timeline` and the palette image
show any flash done through palettes or blend registers.
Tested against a mock mGBA API with synthetic sprites (4bpp, 1D, h-flip, affine double-size, disabled), with exact
pixel checks. Not yet run in real mGBA.

Next tool (after the first real capture): `build_assets.py`. It will find each burst, centre it on its unit, merge identical
bursts into one sprite sheet + manifest (frame durations, sweep order and delay, flash curve), and also write the GIFs.

## 4. Suggested order of work
1. ☑ Answer the open questions (decisions in §5 and CO_POWERS.md).
2. ☑ Reference captures and Lua captures of all 19 AW2 COs (37 powers, plus the Eagle COP re-capture).
3. ☑ Lua dump script + Python decoder; 4 real captures verified at 99.6–100 %. The burst is isolated (bank 5), see 3e.
4. ☑ Build the GIFs and sprite sheets (`tools/build_assets.py`, see 3g).
5. ◐ Userscript v1 with the debug hook (see 3h): built and tested on the mock page. → **Next: test on real AWBW replays.**
6. ☐ Polish: stagger, sync with the banner, settings toggle, maximized-view check.

## 5. Decisions (2026-12-20)
- **Targets:** only the activating player's units, and only ones visible to the viewer (fog-safe).
- **Timing:** start right away, **under** the event banner. Don't wait for it to close.
- **Triggers:** own power, opponent's power (live), replays. Respect AWBW's animations-off setting.
  Still need to check how to detect replay fast-forward/jump and skip it there.
- **Sharing:** public (Greasy Fork/GitHub). No art in the script or the repo (see §6).
- **Playback:** PNG sprite sheet + CSS `steps()`. The GIFs are still produced as standalone files.
- **Flash:** if it's a palette or blend effect, recreate it as a CSS filter on AWBW's sprite, with timing taken from the ROM.
- **Extraction:** mGBA Lua script (OAM/VRAM/palette/blend dump per frame) → Python rebuild.
- **Save states:** slot 1 = COP ready, slot 2 = SCOP ready.
- **Sweep:** units animate **one after another in a sweep**, not all at once. We still need to capture the
  order (row by row? column by column? distance from HQ or cursor?) and the delay between units.
- **Sound:** out of scope for v1. *Added in 0.6.0:* while the Improved AWBW Music Player userscript is running (detected by its
  `#music-player-iframe`), sounds follow its play/pause switch and SFX volume (`localStorage.musicPlayerSettings`).
  Without it they are off by default, with our own checkbox and volume slider in the panel.
  Files are ours: `<base>/sfx/<name>.ogg` or imported; missing files are silent. Burst sounds go by CO (see `COP_SOUNDS` in the
  script), not by burst art, and alternate in pairs (`scop_a`, `scop_b`); each cuts off only its own previous copy.
  `tools/render_sfx.py` renders them from the ROM (97 % match with a recording of one burst, 95 % with a nine-unit sweep).
  `tools/capture_sound.lua` logs which sounds AW2 plays when. Overlays have no sound of their own. Weather sounds start at
  the flash peak, no-unit sounds with the flash; Sturm's one meteor sound (launch, then rumble) starts with the fall. Adder's COP plays one sound on every burst;
  Grit's COP and Drake's SCOP play one on every second burst (2nd, 4th, …). Dual Strike stand-ins:
  Von Bolt's SCOP and Rachel's SCOP borrow the missile silo's impact (`missile_hit`), with its boom (15 f in) on the (last) flash peak; Sasha's COP and SCOP borrow Olaf's snow sound.
- **Asset source:** configurable.
  1. **Remote**: a separate host (e.g. a GitHub repo / Pages / raw URL) serving the sprite sheets + a small JSON manifest
     (frame size, frame count, frame durations, flash curve, sweep timing).
  2. **Local**: the user provides the frames themselves (see open question below).
  3. **Fallback default**: a rudimentary placeholder effect drawn with pure CSS (no Nintendo art). This is what
     ships in the public script by default, and what plays if the configured source fails to load.
  The sweep and flash logic are shared; only the overlay art changes.

### Decisions after the capture analysis (2026-12-20). These replace "Targets" above.
- **Targets: the affected units, as in AW2.** Own units for buffs and heals; **enemy** units for damage powers (Olaf's SCOP, Hawke, Drake…);
  none for weather-only powers. Drive this from AWBW's power response (`hpChange.hpLoss.players`, `hpGain`, `unitReplace`)
  plus a per-CO override table where the response isn't enough. Still fog-safe: visible spans only.
- **Weather-only powers** (e.g. Olaf's COP): a whole-screen white fade over the map (CSS), with no unit bursts.
- ~~**Screen shake:** optional setting~~ **Withdrawn.** This was based on misreading camera pans as a shake (see 3e). AW2 has no shake there.
  *(0.7.2: a small optional shake was added for missile hits only, by choice; see `CO_POWERS.md`.)*
- **Order:** AWBW `units_id` ascending. A new burst every 6 frames (100 ms), with no pauses (AW2's pauses are only camera pans).

## Still open
- Does the SCOP effect differ from COP only in colour, or also in frames and length? (Phase 0 will tell.)
- Sweep order and per-unit delay (Phase 0 / Lua dump will tell).
- ~~What "local" means~~ → **decided: (a) import button.** The settings panel has an import button for the sprite sheets + manifest, stored in IndexedDB.
- ~~Settings location~~ → **decided: both.** A `CONFIG` block at the top of the script holds defaults. An in-page panel overrides them
  (source: placeholder / local / remote, remote URL, enable toggle, import, preview button). Panel values persist across script updates.
- (old notes) What "local" means in practice. From an `https://` page a userscript can't just read `file://` paths. Options:
  (a) an import button in a small settings panel: pick the PNG/manifest files, and they're stored in IndexedDB on the awbw domain;
  (b) Tampermonkey `@resource` pointing at `file://` (TM-only, needs "Allow access to file URLs");
  (c) a local HTTP server (`python3 -m http.server`), which is really just the "remote" path pointed at localhost.
- Where the settings live: a small in-page settings panel (stored in localStorage/IndexedDB), and/or constants at the top of the script.

## 6. Note on sharing
The extracted frames are Nintendo / Intelligent Systems artwork, so none of them are in this repo or embedded in the
script, and `assets/`, `captures/` and `reference/` are gitignored. The script plays a CSS placeholder by default; anyone
who has the art can point it at a remote folder or import the files locally from the settings panel.
