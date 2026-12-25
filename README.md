# AWBW Power Animation

A userscript for [Advance Wars By Web](https://awbw.amarriner.com/) that plays Advance Wars 2-style
CO Power and Super CO Power animations on the units each power affects.

<!-- GIFs: drop recordings into media/ with these names (or change the paths below). -->

| Andy COP (Hyper Repair) | Max SCOP (Max Blast) |
|---|---|
| ![Andy COP](media/andy_cop.gif) | ![Max SCOP](media/max_scop.gif) |

| Drake SCOP (Typhoon) | Hawke COP (Black Wave) |
|---|---|
| ![Drake SCOP](media/drake_scop.gif) | ![Hawke COP](media/hawke_cop.gif) |

What it does:
- **Bursts** on the units each power affects, one after another, using AW2's per-CO burst styles. For example:
  - Andy repairs all his units.
  - Max's COP bursts only his direct units.
  - Olaf's and Drake's damage powers burst the enemy's units.
- **Scrolling overlays** for Drake, Hawke, Olaf and Kindle.
- **White screen flashes:** the weather flash (the weather changes at full white), and a flash for powers that don't affect units.
- **Missiles** for Rachel's and Von Bolt's Super CO Powers, landing where the game says they hit, with AW2's missile silo blast. The board
  shakes as they hit (can be turned off).
- **HP in step with the animation:** each unit's HP number changes as its own burst starts, or as the missile hits it.
- **Outline pulse:** affected units' black outlines pulse while the power is active.
- **Sounds:** AW2's power sounds, in time with the bursts, flashes and weather. See [Sound](#sound).
- **Covers every way you see a power:** your own powers, your opponent's live powers, and replays. Stepping a replay forward stops any animation still playing.
- **Respects AWBW's animation setting**, and never reveals units hidden by fog.

## Install (TL;DR)

1. Install a userscript manager: **Tampermonkey** or **Violentmonkey**. Greasemonkey 4 doesn't work.
2. Create a new script in it.
3. Paste in the whole of [`awbw-power-animation.user.js`](awbw-power-animation.user.js), replacing what's there, and save.
4. Open any AWBW game page.

Or open the [raw script](awbw-power-animation.user.js?raw=1) and your userscript manager will offer to install it,
and to update it later.

Out of the box it plays a simple CSS **placeholder** effect, because this repo contains no game art.
For the real look, set up the art below.

## Setting up the art and sounds

The art and sounds are Nintendo's, so they aren't included here. Choose where the script gets it from in the settings panel:
click the **✦** button in the toolbar above the map (next to **Menu**), then pick an **Art source**.

### Option A: Remote URL (easiest)

1. Set **Art source** to **Remote URL**.
2. Paste this into **Remote base URL**:
   ```
   https://raw.githubusercontent.com/agmccar/AWBW-Power-Animation-Sprites/main/
   ```
3. Click **Test COP** / **Test SCOP** in the panel to check it.

### Option B: Import the files

1. Download the art pack: https://github.com/agmccar/AWBW-Power-Animation-Sprites/archive/refs/heads/main.zip, and unzip it.
2. Set **Art source** to **Imported files**.
3. Click **Import files…** and select everything in `bursts/`, `overlays/`, `sfx/`, `banner/` and each folder in `banner/portraits/`. You can do this in several goes,
   because imports add up.
4. The files are stored in your browser (IndexedDB on the AWBW site), so this is a one-time step for each browser.

### Hosting the files yourself

Any static host that sends CORS headers works, for example GitHub Pages or a raw file host. The folder must look like this:

```
<base>/
  manifest.json          (optional)
  bursts/F1.png … F11.png  missile.png  missile_blast.png
  overlays/drake_cop.png  drake_scop.png  hawke_cop.png  hawke_scop.png  olaf_scop.png  kindle_cop.png
  sfx/scop_a.ogg  scop_b.ogg …   (optional)
  banner/lines.png  fire.png  super.png  power.png  font.png   (optional, for the power banner)
  banner/portraits/aw2/aw2_andy.png …   aw1/aw1_andy.png …   (optional, 128x160, one per CO)
  banner/portraits/ds/ds_jake.png …     (optional, 144x160)
```

If an image is missing or fails to load, the script uses the placeholder for just that effect. A missing sound is silent.

## Power banner

AW2's full-screen CO artwork sequence can play before the effects, in place of AWBW's "X activated Y's Z!" box. It covers part or
all of the board for about 4 seconds (COP) or 8 seconds (SCOP), and is **on by default**, as a box. Change it or turn it off in the **✦** panel:
- **Box:** one GBA screen (15×10 tiles) at the map's own zoom.
- **Full board:** as large as fits the board, with black bars.
- **Show the banner:** always, except in live games (default), or in replays only. A live game is one with a short clock (less than a day in total
  and less than an hour per turn). Replays of live games still show it.

Click the banner to skip it. If another action arrives while it plays, it ends early. It needs the art set up as above.

**CO portraits** can come from AW1, AW2 (default) or Dual Strike. A CO that the chosen game lacks is shown from AW2, or else from
Dual Strike. **Japanese designs** switches the COs that looked different in Japan: Nell, Olaf, Grit, Drake, Kanbei and Sonja in AW1;
Olaf, Grit and Sonja in Dual Strike. The Dual Strike sheet was ripped by Amyd, the AW1 sheet by P-P.

A Super CO Power's banner has AW2's sounds. A regular CO Power's banner is silent, as in AW2.

## Sound

The sounds come from the same place as the art, so set that up first.

- **With the [Improved AWBW Music Player](https://greasyfork.org/en/scripts/518170-improved-awbw-music-player):** sounds are on
  by default. They follow the music player's play/pause switch and its sound effects volume. The music player's own power sounds (the
  AW1 jingle when you use its AW1 soundtrack, and Colin's gold rush) are muted while ours play. Untick **Replace the music player's
  own power sounds** in the **✦** panel to keep them.
- **Without it:** sounds are off by default. Tick **Sounds** in the **✦** panel to turn them on and set the volume.

## Settings

The **✦** panel has these settings, which are saved in your browser:
- on/off;
- screen flashes;
- screen shake on missile hits (never plays if your system is set to reduce motion);
- CO overlays;
- animation speed: 1x (as in AW2) or 2x, where the banner and bursts play twice as fast;
- the power banner, and when to show it;
- outline pulse;
- sounds, and their volume if you don't use the music player;
- whether to follow AWBW's animation setting;
- debug logging;
- the art source;
- **Test COP** / **Test SCOP** buttons, which play any CO's animation on the current map without changing the game.

Console helpers: `awbwPowerAnim.play(playerId, 'Y' | 'S', 'Andy')`, `awbwPowerAnim.cancel()`, `awbwPowerAnim.status()`.

## Feedback

Send a DM to Jargon on AWBW, or [open an issue](../../issues).

## Disclaimer

This is a non-profit fan project. It isn't affiliated with or endorsed by Nintendo, Intelligent Systems or Advance Wars By Web.
Advance Wars, its characters, art and sounds are © Nintendo / Intelligent Systems. This repository contains code only.

The code is released under the [MIT License](LICENSE).
