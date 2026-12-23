Plays **Advance Wars 2-style CO Power and Super CO Power animations** on [Advance Wars By Web](https://awbw.amarriner.com/): bursts on each unit the power affects, scrolling CO overlays, screen flashes, an outline pulse and power sounds.

> ## ⚠️ The art and sounds are not included. Set them up after installing.
>
> The animation art and sounds are Nintendo's, so this script doesn't contain them. Without them it plays a simple, silent **placeholder** effect.
>
> To get the real look, click the **✦** button in the toolbar above the map (next to **Menu**) on any AWBW game page, then choose an **Art source**:
>
> - **Remote URL (easiest):** set it to **Remote URL** and paste this as the base URL:
>   `https://raw.githubusercontent.com/agmccar/AWBW-Power-Animation-Sprites/main/`
> - **Imported files:** download the [art pack (zip)](https://github.com/agmccar/AWBW-Power-Animation-Sprites/archive/refs/heads/main.zip), unzip it, set the source to **Imported files**, and import everything in `bursts/`, `overlays/`, `sfx/`, `banner/` and each folder in `banner/portraits/`. The files are stored in your browser, so you only do this once per browser.
>
> Then click **Test COP** or **Test SCOP** in the panel to check that it works.

## Features

- **Per-unit bursts**, one after another, in each CO's AW2 burst style.
- **Scrolling overlays** for Drake, Hawke, Olaf and Kindle.
- **Screen flashes:** weather changes happen at full white. Powers that don't affect units get a flash instead.
- **Power banner (on by default):** AW2's full-screen CO artwork sequence before the effects, as a box or over the full board, always, except in live games (default), or in replays only, with CO portraits from AW1, AW2 or Dual Strike (optionally the Japanese designs). Click it to skip. Change it or turn it off in the **✦** panel.
- **Outline pulse** on the affected units while the power is active.
- **AW2 power sounds.** If you use the [Improved AWBW Music Player](https://greasyfork.org/en/scripts/518170-improved-awbw-music-player), they follow its on/off switch and effects volume, and replace its own power sounds (you can turn that off). If not, they're off until you tick **Sounds** in the **✦** panel.
- **Works everywhere you see a power:** your own, your opponent's live, and in replays.
- **Respects AWBW's animation setting**, and never reveals units hidden by fog.

## Notes

- Requires **Tampermonkey** or **Violentmonkey**. Greasemonkey 4 doesn't work.
- The **✦** panel also has toggles for flashes, overlays, the pulse and sounds.
- **Feedback:** use the Feedback tab here, send a DM to Jargon on AWBW, or open an issue on GitHub.

---

This is a non-profit fan project. It isn't affiliated with or endorsed by Nintendo, Intelligent Systems or Advance Wars By Web. Advance Wars, its art and its sounds are © Nintendo / Intelligent Systems. The script itself is MIT-licensed and contains code only.
