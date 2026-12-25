# CO power animation reference (AW2 → AWBW)

What each CO Power (COP) and Super CO Power (SCOP) shows in Advance Wars 2, measured from the
captures, and what the AWBW userscript should do. Built from `captures/survey.md` /
`survey.json` (`tools/survey_captures.py`). Last updated 2026-12-20.

Sources and confidence:
- **Observed:** measured from the mGBA captures (frame-exact). Reliable.
- **AW2 rules:** the power's in-game effect, written **from memory**. Marked *(confirm)* where it matters for targeting.
- **AWBW:** the proposed behaviour. Final once the questions in §6 are answered.

Armies in the captures: red = Andy, Max, Sami, Nell, Hachi, Kanbei, Sonja, Sensei, Flak, Adder;
blue = Olaf, Grit, Colin, Eagle, Drake, Jess, Lash, Hawke, Sturm. "Own" and "enemy" are relative to the CO using the power.

---

## 1. Burst families (artwork)

A **burst** is the per-unit effect: a 64×64 ring that closes in on the unit (shared by every family), plus a family-specific
set of sparkles. It's always drawn with OBJ palette bank 5 and centred on the unit's tile. Images: `captures/survey_families.png`.

| family | look | used by | length (frames) | new burst every |
|---|---|---|---|---|
| **F1** | converging glints → ring → orange comet swirl → sparkles → large X that flies apart (19 images) | **every SCOP that has bursts** | **36** (603 ms; the earlier 27–56 readings were tracking artefacts and truncated tails) | 6 f |
| F2 | orange/yellow rings and arcs | Adder, Flak, Kanbei COP | 25–28 | 6 f |
| F3 | white "atom" (ring + orbiting ellipse) + yellow 4-point sparkles + diagonal glint | Andy, Lash COP | 25–28 | 6 f |
| F4 | green rings and arcs | Grit COP | 25–28 | 6 f |
| F5 | yellow star / white disc | Jess COP | 25–28 | 6 f |
| F6 | white star / white disc | Max COP | 25–28 | 6 f |
| F7 | red/orange dots + yellow cross | Nell COP | 25–28 | 6 f |
| F8 | purple bars + white capsule | Sami COP | 25–28 | 6 f |
| F9 | orange dots and circles | Sensei COP | 24–27 | 5–6 f |
| F10 | white jagged shards | Drake, Hawke COP | 23 | 5 f |
| F11 | lilac dots and circles (like F9, different colour) | Eagle COP | 27 | 6 f |

1 frame = 16.74 ms (59.73 fps). 6 f ≈ 100 ms, 26 f ≈ 435 ms, 35 f ≈ 585 ms.

## 2. The sequence on the GBA

**COP:** "Power" menu → CO dialogue → banner (CO portrait + power name, palette banks 3/4) → **bursts**, one unit every 6 frames,
then each burst plays out for about 26 frames. There is no full-screen flash.

**SCOP:** **white flash** (about 73 f, on the intro) → banner → **short white flash** (about 15 f) → **bursts (F1)** → weather flash (if any).

**No unit effect:** banner → **white flash** of about 79 f (fade up to full white and back) and no bursts.

**Weather change:** after the bursts (if any) → **white flash** of about 92 f; the new weather (snow, rain) appears at the flash peak (full white, 30 f in). AWBW changes the weather at once; the script holds it back until that peak.

**Outline pulse while the power is active (every power, every CO):** colour 15 (the black outline colour) of the
activating player's unit palette (BG bank 12 or 13, by player slot rather than army colour) runs a triangle wave in
neutral grey: 0 → 3 → 7 → 10 → 14 → 17 → 21 → 24 (of 31) → back, 4 f per step, 8 f holds at 0 and 24. That's 64 f ≈ 1.07 s
per cycle, peaking at about `#C6C6C6`, not white. It's a free-running global clock (the black hold always starts at emulator
frame ≡ 25 mod 64), so all units are in phase. Only the powered player's palette pulses, so **all** their units pulse,
not just the burst targets. **Waited (greyed-out) units do not pulse** (confirmed by the user on the GBA). When it starts: 10 f after the last burst starts (own-unit bursts), about 8–21 f after the last
burst ends (enemy-unit bursts), about 18 f into the 79 f flash (no bursts), or with the weather flash (Olaf's COP).
It lasts until the power ends (beyond the end of every capture). Found in all 36 captures checked (Sturm's is masked by the meteor fades).

**Scrolling CO overlay (Drake COP + SCOP, Hawke COP + SCOP, Olaf SCOP):** a full-screen 256×256 tiling texture on BG0,
alpha-blended over the map (BLDCNT `0x1e41`), with the bursts (OBJ) drawn on top. Opacity EVA/16 steps up 1 every 3 f to **10/16**,
holds, then steps down 1 every 3 f (28 f). It drifts **10 px left and 12 px down per frame**. It starts **39 f before the first burst**
(in a SCOP, 19 f after the pre-burst flash starts), and its fade-out starts **9 f after the last burst starts**. The palette is static.
Textures (`assets/overlays/`, recovered from the screenshots by `tools/extract_overlay.py`, 5 colours each): Drake = water with foam
(COP blue, SCOP green), Hawke = lightning and sparkles (COP grey-white, SCOP red-orange), Olaf SCOP = icy snow streaks. Before this,
every power shows AW2's banner backdrop (red speed lines + CO portrait) on BG0 too; AWBW has its own banner, so that part is skipped.

The camera pans one or two tiles between groups of units. On AWBW the whole map is visible, so the pans and their pauses are dropped.
Burst order looks like the game's internal unit list, not a spatial sweep → AWBW uses `units_id` order.

## 3. Per CO

| CO | power (AW2) | AW2 effect *(from memory)* | observed bursts | family | targets | screen effect | AWBW behaviour (proposed) |
|---|---|---|---|---|---|---|---|
| Andy | COP Hyper Repair | own units +2 HP | 13 | F3 | own×13 | – | F3 on all own units |
| | SCOP Hyper Upgrade | own +5 HP, +firepower, +1 move | 13 | F1 | own×13 | SCOP flashes | F1 on all own units |
| Max | COP Max Force | direct-combat non-foot units buffed | 6 | F6 | own×6 | – | F6 on own **direct** units (not foot, not indirect) ✔ |
| | SCOP Max Blast | same, stronger | 6 | F1 | own×6 | SCOP flashes | F1 on own **direct** units ✔ |
| Sami | COP Double Time | infantry/mech +1 move, + firepower | 7 | F8 | own×7 | – | F8 on own **foot** units (infantry, mech) ✔ |
| | SCOP Victory March | foot soldiers +2 move, capture in 1 turn | 7 | F1 | own×7 | SCOP flashes | F1 on own **foot** units ✔ |
| Nell | COP Lucky Star | luck up, all units | 8 | F7 | own×8 | – | F7 on all own units |
| | SCOP Lady Luck | more luck | 8 | F1 | own×8 | SCOP flashes | F1 on all own units |
| Hachi | COP Barter | unit cost −50 % | 0 | – | – | white flash (79 f) | screen flash only |
| | SCOP Merchant Union | deploy from cities | 0 | – | – | SCOP flashes + white flash (79 f) | screen flash only |
| Kanbei | COP Morale Boost | firepower up, all units | 8 | F2 | own×8 | – | F2 on all own units |
| | SCOP Samurai Spirit | + counter boost | 8 | F1 | own×8 | SCOP flashes | F1 on all own units |
| Sonja | COP Enhanced Vision | vision +1, see into cover | 0 | – | – | white flash (79 f) | screen flash only |
| | SCOP Counter Break | counter first | 0 | – | – | SCOP flashes + white flash (79 f) | screen flash only |
| Sensei | COP Copter Command | spawns 9 HP infantry on own cities, copters buffed *(confirm)* | 6 | F9 | own×6 (the new units) | – | F9 on newly spawned units *(confirm: copters too?)* |
| | SCOP Airborne Assault | spawns mechs on own cities | 6 | F1 | own×6 | SCOP flashes | F1 on spawned units |
| Flak | COP Brute Force | firepower/luck, all units | 10 | F2 | own×10 | – | F2 on all own units |
| | SCOP Barbaric Blow | stronger | 10 | F1 | own×10 | SCOP flashes | F1 on all own units |
| Adder | COP Sideslip | +1 move, all units | 6 | F2 | own×6 | – | F2 on all own units |
| | SCOP Sidewinder | +2 move | 6 | F1 | own×6 | SCOP flashes | F1 on all own units |
| Olaf | COP Blizzard | snow | 0 | – | – | weather flash (92 f) | weather flash only |
| | SCOP Winter Fury | snow + enemy −2 HP | 11 | F1 | **enemy**×11 | SCOP flashes, then weather flash | F1 on **enemy** units, then weather flash |
| Grit | COP Snipe Attack | indirect units +range/firepower | 6 | F4 | own×6 | – | F4 on own **indirect** units ✔ |
| | SCOP Super Snipe | stronger | 6 | F1 | own×6 | SCOP flashes | F1 on own **indirect** units ✔ |
| Colin | COP Gold Rush | funds ×1.5 | 0 | – | – | white flash (79 f) | screen flash only |
| | SCOP Power of Money | firepower from funds, all units | 13 | F1 | own×13 | SCOP flashes | F1 on all own units |
| Eagle | COP Lightning Drive | air units buffed | 3 (re-capture with air units; 0 when there are none) | **F11** | own×3 (fighter, bomber, copter) | – (no flash even with no air units) | F11 on own **air** units; nothing if there are none ✔ |
| | SCOP Lightning Strike | non-foot units can move again | 4 | F1 | own×4 | SCOP flashes | F1 on own **non-foot units that had already moved** (= units AWBW un-waits: `unitReplace` with `units_moved` reset) ✔ |
| Drake | COP Tsunami | enemy −1 HP, fuel halved | 6 | F10 | **enemy**×6 | wave overlay (BG) | F10 on enemy units |
| | SCOP Typhoon | enemy −2 HP, fuel halved, rain | 6 | F1 | **enemy**×6 | SCOP flashes, then weather flash | F1 on enemy units, then weather flash |
| Jess | COP Turbo Charge | vehicles +firepower, +1 move, resupply | 8 | F5 | own×8 | – | F5 on own **ground vehicles** (no foot, air, sea) ✔ |
| | SCOP Overdrive | stronger | 8 | F1 | own×8 | SCOP flashes | F1 on own **ground vehicles** ✔ |
| Lash | COP Terrain Tactics | terrain bonus up, all units | 8 | F3 | own×8 | – | F3 on all own units |
| | SCOP Prime Tactics | stronger + movement cost 1 | 8 | F1 | own×8 | SCOP flashes | F1 on all own units |
| Hawke | COP Black Wave | own +1 HP, enemy −1 HP | 10 | F10 | own×4 **+ enemy×6** | – | F10 on **both armies** |
| | SCOP Black Storm | own +2 HP, enemy −2 HP | 10 | F1 | own×5 **+ enemy×5** | SCOP flashes | F1 on both armies |
| Sturm | SCOP Meteor Strike | 8 HP missile on one 13-tile area | 0 | – (meteor uses banks 3/4) | – | SCOP flashes + white flash (60 f) | meteor flash (AWBW already has `animMeteor`) |

"SCOP flashes" = the generic two white flashes of §2 (about 73 f at the intro, about 15 f before the bursts).
**AWBW reproduces only the short one** (about 15 f, right before the bursts). The intro flash belongs to the GBA banner, which AWBW replaces. ✔

## 4. Rules derived from the data
1. **Bursts land on the units the power changes.** Buffs and heals → own units. Damage → enemy units. Hawke → both.
   No unit change → no bursts.
2. **Every SCOP uses F1.** Each COP has its own family (some shared: F2 Adder/Flak/Kanbei, F3 Andy/Lash, F10 Drake/Hawke).
3. **Powers with no unit effect get a white screen flash** (79 f). Weather changes get a 92 f flash after any bursts.
4. **COP rhythm:** a new burst every 6 f (5 f for F9/F10). COP bursts last 23–28 f (F10 23, F9/F11 27, the rest 28). SCOP (F1) bursts last 36 f. Exact numbers: `assets/manifest.json`.

## 5. How the AWBW script picks targets (proposal)
From AWBW's `powerRes` (game.js `powerHandler`), in this order:
1. `hpChange.hpLoss.players` → units of those players (enemy damage: Olaf SCOP, Drake, Hawke).
2. `hpChange.hpGain` → own units (Andy, Hawke).
3. `unitAdd.units` → the newly created units (Sensei).
4. `unitReplace` units whose `units_moved` is reset → those units (Eagle SCOP).
5. Otherwise a **per-CO table** (this doc, §3) saying which of the activating player's unit types are affected
   (all / foot / direct / indirect / ground vehicles / air), or none → screen flash.
6. `weatherReplace` → weather flash after the bursts.
Fog-safe as before: only units whose `span.game-unit` exists are animated.

Unit classes needed by the table (AWBW names):
- foot: Infantry, Mech
- direct: non-foot units with a direct attack: Recon, Tank, Md.Tank, Neotank, Megatank, Anti-Air, B-Copter, Fighter,
  Bomber, Stealth, Cruiser, Sub. (Exact list to check against AWBW's unit data when coding.)
- indirect: Artillery, Rockets, Missiles, Piperunner, Battleship, Carrier
- ground vehicles: every non-foot land unit (incl. APC)
- air / sea: by movement type

## 6. Answered questions (2026-12-20)
- **Unit subsets:** Max = direct only, Sami = foot only, Grit = indirect only, Jess = ground vehicles only,
  Eagle SCOP = non-foot units that had already moved. ✔ (applied in §3)
- **Eagle COP:** re-captured with air units (enemy army yellow): family **F11** on own air units only. With no air units, nothing at all.
- **AWBW-only COs:** borrow the family whose effect is closest. Mapping proposed in §7; edit it freely.
- **SCOP flashes:** reproduce only the short pre-burst flash. *Revised (v0.5.1): the pre-burst flash is treated as part of the
  power banner, which AWBW replaces, so it is not played; SCOP bursts and overlays start at once, like COPs. No-unit, weather,
  meteor and Von Bolt flashes are kept.*

## 7. AWBW COs not in AW2: borrowed effects (proposal, edit freely)
**Status:** superseded by the user's "DUAL STRIKE CO FINDINGS" below, which is what the script implements (v0.5.0). Kept for history.
Power effects are from memory of AWBW's CO page *(confirm each)*. Targets follow the §5 rules wherever the
server response shows them (HP changes, new units, missiles); otherwise the class below.

| CO | COP *(AWBW)* | COP effect | burst | targets | SCOP *(AWBW)* | SCOP effect | burst | targets |
|---|---|---|---|---|---|---|---|---|
| Grimm | Knuckleduster | firepower up | F2 (firepower, like Kanbei/Flak) | all own | Haymaker | more firepower | F1 | all own |
| Jake | Beat Down | plains firepower, land indirect +1 range | F2 | all own | Block Rock | + vehicle move | F1 | all own |
| Javier | Tower Shield | defence vs indirect, com-tower boost | F6 (white star, like Max) | all own | Tower of Lightning | stronger | F1 | all own |
| Jugger | Overclock | luck swing | F7 (luck, like Nell) | all own | System Crash | bigger luck swing | F1 | all own |
| Kindle | Urban Blight | enemies on urban terrain −3 HP | F10 (damage, like Drake/Hawke) | enemy units on urban tiles (from `hpLoss`) | High Society | firepower per own city | F1 | all own |
| Koal | Forced March | +1 move, road bonus | F2 (movement, like Adder) | all own | Trail of Woe | +2 move | F1 | all own |
| Rachel | Lucky Lass | luck up | F7 (luck, like Nell) | all own | Covering Fire | 3 missiles, 3 HP each | F1 | units hit by the missiles (from `hpLoss` / `missileCoords`) |
| Sasha | Market Crash | drains the enemy power meter | none → white flash | – | War Bonds | funds from damage dealt | F1 | all own |
| Von Bolt | *(COP; confirm name)* | firepower/defence up | F6 | all own | Ex Machina | missile: 3 HP + paralysis | F1 | units hit (from `hpLoss` / `missileCoords`) |
| Sturm *(AWBW has COP + SCOP)* | Meteor Strike | 4 HP meteor | none (keep AWBW's `animMeteor`) + white flash (60 f) | – | Meteor Strike II | 8 HP meteor | none + white flash | – |

```
DUAL STRIKE CO FINDINGS

| CO | COP *(AWBW)* | COP effect | burst | targets | SCOP *(AWBW)* | SCOP effect | burst | targets |
|---|---|---|---|---|---|---|---|---|
| Grimm | Knuckleduster | firepower up | F7 | all own | Haymaker | more firepower | F1 | all own |
| Jake | Beat Down | plains firepower, land indirect +1 range | F7 | all own | Block Rock | + vehicle move | F1 | all own |
| Javier | Tower Shield | defence vs indirect, com-tower boost | F7 | all own | Tower of Power | stronger | F1 | all own |
| Jugger | Overclock | luck swing | F2 | all own | System Crash | bigger luck swing | F1 | all own |
| Kindle | Urban Blight | enemies on urban terrain −3 HP | F10 + new overlay | enemy units on urban tiles (from `hpLoss`) | High Society | firepower per own city | F1 | all own |
| Koal | Forced March | +1 move, road bonus | F2 | all own | Trail of Woe | +2 move | F1 | all own |
| Rachel | Lucky Lass | luck up | F7 | all own | Covering Fire | 3 missiles, 3 HP each | none → white flash | – |
| Sasha | Market Crash | drains the enemy power meter | none → white flash | – | War Bonds | funds from damage dealt | none → white flash | – |
| Von Bolt | None | – | – | – | Ex Machina | missile: 3 HP + paralysis | two quick flashes before impact, third flash on impact | – |

Sturm: keep it how we have it; awbw doesn't match the cartridge anyway
```
### Implementation notes (userscript v0.5.0)
- All rows above are in `RULES`. AWBW names the CO `"Von Bolt"` (with the space). Von Bolt has no COP rule, so nothing plays for one.
- **Kindle COP targets:** AWBW sends Urban Blight's damage per unit, as `unitReplace` HP (not `hpChange.hpLoss`). The script treats enemy units whose HP dropped against the pre-power snapshot as "damaged".
  - Replay files nest `unitReplace` per viewer (`{"<playerId>"|"global": {units}}`). The live feed uses `{units}`. Both shapes are read.
- **Kindle overlay:** `assets/overlays/kindle_cop.png` starts as a copy of `hawke_scop.png`; replace it freely (256×256, tiling). Same timing and drift as Drake/Hawke/Olaf. Import accepts any overlay name the script knows (`kindle_cop.png`).
- **Von Bolt SCOP (invented):** one white flash curve `vonbolt` (BLDY 0–16 per frame), 82 f ≈ 1.37 s:
  - short flash 1: `6,12,16,16,10,4` (6 f), then 8 f dark;
  - short flash 2: same 6 f, then 22 f dark;
  - impact: `10,16`, 6 more frames at 16, then 15→1 two frames per step (30 f).
  - The outline pulse starts 18 f after the impact peak (frame 43). AWBW draws nothing for Ex Machina (only Sturm is in its `powerAnimations`) and applies the HP/stun at once.
- **Missiles (0.7.2; replaces Rachel's white flash, and adds to Von Bolt's three):** AW2's missile silo, from `captures/missile_hit` (`tools/build_missile.py`).
  - Targets: the response's `missileCoords`. Rachel has three (tiles can repeat), Von Bolt one, as strings. In 6 real examples every unit hit was within
    2 tiles and none at 3 was hit, the same area as the silo's blast.
  - Per missile: AWBW's crosshair, fall at 8 px per frame, ring 12 f before the blast, blast fully grown 13 f in (sound's boom, shake, HP loss).
    First blast 60 f after the power, then one every 40 f. Von Bolt's last flash peaks as the blast is fully grown.
  - Fog: impacts on tiles the viewer can't see are left out. If none is left, the old flash and sound play.
  - AWBW applies the damage at once; only the HP number, Von Bolt's grey sprite and stun icon are held back, never the game's data.
- **HP timing for burst powers (0.7.2: Olaf, Drake, Hawke, Kindle, Andy):** held back the same way, until the unit's own burst starts. AW2 does it
  there too: in the captures the number changes between about 7 f before and 4 f after the burst's first frame. Drake's low fuel icon comes with it.
  - The shake is ours: AW2's silo has none (BG scroll is constant).
- **2x speed (0.7.3, ours; the frame numbers elsewhere are 1x):** halves the waits, not the effects.
  - Halved: the whole banner and its sound cues, the overlay's lead-in and fades, the gap between bursts, the gap from the last burst's end
    to the weather flash, and the outline pulse's wait after the bursts.
  - Unchanged: the length of each burst, flash, missile fall, blast and shake, the overlay's scrolling, sound pitch, and Sturm's meteor (AWBW's own).
  - Missiles: blasts 20 f apart, the first at 34 f rather than 30, because the longest fall (22 f) and the ring (12 f) have to fit.
- **Rachel SCOP without missiles, Sasha COP/SCOP:** the no-unit white flash. AWBW also draws nothing for Rachel's missiles.
  Sounds (0.6.0): Rachel's and Von Bolt's SCOPs play the missile silo's impact on the (last) flash peak. Sasha's powers play Olaf's snow sound at the flash peak.
