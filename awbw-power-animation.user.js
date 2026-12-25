// ==UserScript==
// @name         AWBW Power Animation
// @namespace    https://awbw.amarriner.com/
// @version      0.7.3
// @description  Advance Wars 2-style CO Power / Super CO Power bursts on the units a power affects.
// @author       Jargon
// @license      MIT
// @match        https://awbw.amarriner.com/game.php*
// @grant        none
// @inject-into  page
// @run-at       document-idle
// @homepageURL  https://github.com/agmccar/AWBW-Power-Animation
// @supportURL   https://github.com/agmccar/AWBW-Power-Animation/issues
// ==/UserScript==

/*
 * AWBW Power Animation v0.7.3, 2026-12-24
 * by Jargon on AWBW. Please DM me on AWBW or make an issue on github for feedback/suggestions/bugs.
 * 
 * Full disclosure: this script was Claude-assisted. This section you're reading now was
 * human written, the rest is Claude. I basically had it inspect captures I ran from mGBA 
 * with an AW2 ROM and figure out the timings and graphics, tested a bunch in awbw and locally.
 * 
 * <cope> If AI slop bothers you, you're not alone, and you can obviously not use this script. But if it makes
 * you feel any better, this was reviewed by a human (yours truly) whose day job IRL is a tech lead/web developer.
 * I wrote PHP and Javascript the old fashioned way for years. So it's not 100% pure vibe slop, I guess (maybe 90%?)
 * Oh, also, the art and behavior of the animations is faithfully cloned from AW2 (human-made). Anyway..... </cope>
 * 
 * There are no external requests or 'phoning home' to any server, it just runs in your browser.
 * The art *can* be configured to pull from a remote URL if you want (similar to how the AWBW music player 
 * plugin works), or sprite sheets can be imported from local files you produced or downloaded (recommended).
 * 
 * --- vvvvvvvvvv !! Begin claude slop !! vvvvvvvvv ---
 *
 * A non-profit fan project. Not affiliated with or endorsed by Nintendo, Intelligent Systems,
 * or Advance Wars By Web. Advance Wars and its characters and art are © Nintendo /
 * Intelligent Systems. This script bundles no Nintendo art: you supply sprite sheets
 * extracted from your own copy of the game, or a plain CSS placeholder plays instead.
 *
 * How it works
 * - AWBW routes every server action (your click, the opponent's live action, replays) through
 *   handleResponse() → actionHandlers[action]. We wrap actionHandlers.Power. In current AWBW
 *   (game_v1797384531.js) actionHandlers is a top-level `const`, so it is NOT window.actionHandlers;
 *   it is reached by bare name from page context (hence @grant none / @inject-into page).
 * - Page data (unitsInfo, playersUnits, playersInfo) is replaced wholesale on "Sync", so it is
 *   always looked up fresh, never cached.
 * - Targets follow CO_POWERS.md: units the power changes (own / enemy / spawned / refreshed),
 *   or a unit class per CO. Fog-safe: only units that have a visible span are animated.
 * - Art: PNG sprite sheets (one row, one frame per GBA frame) played with a steps() animation.
 *   No Nintendo art ships in this script: sheets come from a remote URL or a local import
 *   (IndexedDB). Without them a plain CSS placeholder burst plays.
 * - Sound: while the Improved AWBW Music Player userscript is running we follow its on/off switch and SFX
 *   volume. Without it, sound is off until turned on in our panel, which then has its own volume.
 *   Either way we play our own files (sfx/*.ogg, next to the art). Missing files are silent.
 *   The music player's own power sounds (AW1's jingle, Colin's gold rush) are blocked while ours play.
 * - Power banner (on by default, can be turned off): AW2's full-screen CO artwork sequence, drawn frame by frame on a
 *   canvas over the map. It takes the place of AWBW's event box, and everything else waits until it ends.
 *
 * Debug (browser console on a game page):
 *   awbwPowerAnim.play(playerId, 'Y' | 'S', 'Andy')   // visual only, game state untouched
 *   awbwPowerAnim.cancel(), awbwPowerAnim.openSettings(), awbwPowerAnim.status()
 */

(function () {
  "use strict";

  // ---------------------------------------------------------------------------
  // CONFIG: defaults. Values saved from the in-page settings panel override these.
  // ---------------------------------------------------------------------------
  const CONFIG = {
    enabled: true,
    source: "placeholder",        // "placeholder" | "remote" | "local"
    remoteBaseUrl: "",            // folder containing bursts/F1.png … (and optionally manifest.json)
    flashes: true,                // white screen flashes (no-unit, weather, meteor, Von Bolt)
    shake: true,                  // the board shakes as Rachel's and Von Bolt's missiles hit (never with "reduce motion" on)
    overlays: true,               // scrolling CO overlay (Drake water, Hawke lightning, Olaf SCOP snow)
    respectAnimationSetting: true,// skip when AWBW's own animation setting says no animations
    cancelOnNewPower: true,       // a new power cancels effects still playing (replay skipping)
    speed: 1,                     // 1 = AW2 | 2 = the banner plays twice as fast and effects start sooner; bursts and flashes keep their length
    maxSweepMs: 0,                // 0 = AW2 rhythm. Otherwise squeeze the stagger so the sweep fits.
    startDelayMs: 0,              // delay before the first effect (0 = under the event banner)
    meteorFlashDelayMs: 1500,     // AWBW's animMeteor hits at half of its 3000 ms
    banner: "box",                // AW2's power banner before the effects: "off" | "box" | "full" (letterboxed over the board)
    bannerWhen: "notlive",        // "always" | "notlive" (not while playing or watching a live game) | "replays"
    portraits: "aw2",             // "aw1" | "aw2" | "ds": whose CO artwork the banner shows
    portraitsJp: false,           // the Japanese designs, for the COs that have one in AW1 or Dual Strike
    sound: true,                  // power sounds while the Improved AWBW Music Player is running (its switch and volume apply)
    replacePlayerSound: true,     // block the music player's own power sounds while ours play
    soundAlone: false,            // power sounds without the music player …
    soundVolume: 0.4,             // … and their volume (0–1)
    testBeep: false,              // a generated beep stands in for sound files that are missing (shown with debug on)
    pulse: true,                  // while a power is active, that player's unit outlines pulse black ↔ grey (AW2)
    pulseDarkThreshold: 16,       // outline = opaque pixel with r+g+b ≤ this (0–765). AWBW outlines are 0–8.
    showPanelButton: true,
    debug: false,
  };

  // Optional page-side override (used by tools/test_page.html): window.awbwPowerAnimConfig = {...}
  try { if (window.awbwPowerAnimConfig) for (const k of Object.keys(CONFIG)) if (k in window.awbwPowerAnimConfig) CONFIG[k] = window.awbwPowerAnimConfig[k]; } catch (e) { /* */ }

  const VERSION = "0.7.3";
  const LOG = "[awbw-power-anim]";
  const STORE_KEY = "awbwPowerAnim.settings.v1";
  const FRAME_MS = 1000 / 59.7275; // one GBA frame

  // ---------------------------------------------------------------------------
  // Built-in timing data (measured from AW2; numbers only, no art).
  // Sheet layout: one row, frame k at x = k*w. Unit tile centre = (anchor_x, anchor_y).
  // ---------------------------------------------------------------------------
  const fam = (w, frames, stagger) => ({ frame_w: w, frame_h: w, anchor_x: w / 2, anchor_y: w / 2, frames, stagger_frames: stagger });
  const FAMILIES = {
    F1: fam(96, 36, 6),  // every SCOP
    F2: fam(64, 28, 6),  // Adder, Flak, Kanbei
    F3: fam(64, 28, 6),  // Andy, Lash
    F4: fam(64, 28, 6),  // Grit
    F5: fam(64, 28, 6),  // Jess
    F6: fam(64, 28, 6),  // Max
    F7: fam(64, 28, 6),  // Nell
    F8: fam(64, 28, 6),  // Sami
    F9: fam(64, 27, 5),  // Sensei
    F10: fam(64, 23, 5), // Drake, Hawke
    F11: fam(64, 27, 6), // Eagle
  };

  // Brightness curves (GBA BLDY 0–16 per frame) → white overlay opacity evy/16.
  const rep = (vals, n) => vals.flatMap((v) => Array(n).fill(v));
  const range = (a, b) => { const r = []; for (let v = a; a <= b ? v <= b : v >= b; v += a <= b ? 1 : -1) r.push(v); return r; };
  const FLASHES = {
    no_unit: [...range(1, 16), 16, 16, 16, ...rep(range(15, 1), 4)], // 79 f
    weather: [...rep(range(1, 16), 2), ...rep(range(15, 1), 4)],    // 92 f
    meteor: rep(range(15, 1), 4),                                    // 60 f
    // Von Bolt SCOP (invented; not in AW2): two short flashes, then a longer one on impact.
    vonbolt: [
      6, 12, 16, 16, 10, 4, ...rep([0], 8),          // short flash 1 (6 f) + gap
      6, 12, 16, 16, 10, 4, ...rep([0], 22),         // short flash 2 (6 f) + gap
      10, 16, ...rep([16], 6), ...rep(range(15, 1), 2), // impact: 8 f hold, 30 f fade
    ],                                                // 82 f
  };
  // Von Bolt: frame of the impact flash peak (pulse starts a little after it).
  const VONBOLT_IMPACT_F = 6 + 8 + 6 + 22 + 1;
  // Rachel's and Von Bolt's missiles: AW2's missile silo (tools/build_missile.py). Both hit a 2-tile radius on AWBW, like the silo.
  // The missile falls straight down with its nose ending on the target tile's centre; then a ring, then the blast.
  const STRIKE_SHEETS = {
    missile: { frame_w: 16, frame_h: 32, frames: 2 },              // the flame's two pictures, 2 f each
    missile_blast: { frame_w: 96, frame_h: 96, frames: 55 },       // tile centre = frame centre
  };
  const FALL_PX = 8, FALL_MAX_F = 20, FALL_HOLD_F = 2;             // px per frame; from at most 10 tiles up
  const BLAST_AT_F = 12;                                           // the ring comes first: the blast starts this far into the sheet
  const STRIKE_LEAD_F = 60, STRIKE_STAGGER_F = 40;                 // power → first blast; blast → next blast
  const STRIKE_LEAD_MIN_F = FALL_MAX_F + FALL_HOLD_F + BLAST_AT_F; // the longest fall and the ring have to fit before the first blast
  const STRIKE_BOOM_F = 13;                                        // blast start → fully grown: sound's boom, shake and HP loss
  const STRIKE_RADIUS = 2;
  // Shake (AW2's silo has none; AWBW's own, for Sturm's meteor, moves up to 10 px for 1.6 s): px, 2 f each, dying down.
  const SHAKE = [[3, 3], [-3, -4], [-4, 1], [4, 3], [2, -3], [-3, 3], [-2, -2], [2, 1], [-1, 2], [1, -1], [-1, 0]];
  // Outline pulse (AW2: colour 15 of the powered player's unit palette, every power, all their units).
  // Triangle wave on the GBA 0–31 scale, 4 f per step, 8 f hold at each end: 64 f ≈ 1.07 s per cycle.
  // Free-running global clock in AW2, so every unit is in phase.
  const PULSE_WAVE = [...rep([0], 8), ...rep([3, 7, 10, 14, 17, 21], 4), ...rep([24], 8), ...rep([21, 17, 14, 10, 7, 3], 4)];
  const gba8 = (c) => (c << 3) | (c >> 2); // 5-bit → 8-bit as mGBA does (24 → 198)
  // When the pulse starts (AW2 captures): own-unit bursts → 10 f after the last burst starts;
  // enemy-unit bursts → ~12 f after the last burst ends; no bursts → 18 f into the screen flash.
  const PULSE_AFTER_LAST_START_F = 10, PULSE_AFTER_LAST_END_F = 12, PULSE_INTO_FLASH_F = 18;

  // Scrolling CO overlays (AW2 BG0, 256x256 tiling, alpha-blended over the map; CO_POWERS.md §2).
  // Opacity EVA/16: up 1 step per 3 f to 10/16, hold, down 1 per 3 f. Drift per frame: texture moves 10 px left, 12 px down.
  // Starts with the power, 39 f before the first burst; fade-out starts 9 f after the
  // last burst starts.
  const OVERLAYS = {
    drake_cop: { colour: "#2850c0", streak: "rgba(150,190,255,.55)" },
    drake_scop: { colour: "#20c070", streak: "rgba(170,255,210,.55)" },
    hawke_cop: { colour: "#707890", streak: "rgba(235,235,255,.6)" },
    hawke_scop: { colour: "#783c20", streak: "rgba(255,190,60,.6)" },
    olaf_scop: { colour: "#70d0e0", streak: "rgba(240,255,255,.65)" },
    kindle_cop: { colour: "#802848", streak: "rgba(255,170,120,.6)" }, // Dual Strike CO: starts as a copy of hawke_scop.png
  };
  const OVERLAY_SIZE = 256;
  const OVERLAY_IN = [0, 0, ...rep(range(1, 9), 3), 10];   // 30 f, reaches 10 at f 29
  const OVERLAY_OUT = [...rep(range(9, 1), 3), 0];         // 28 f
  const OVERLAY_DX = -10, OVERLAY_DY = 12;                 // px per frame (background-position)
  const OVERLAY_LEAD_F = 39, OVERLAY_OUT_AFTER_LAST_START_F = 9;

  // The GBA's SCOP opening flash belongs to the power banner, which AWBW replaces, so it is not played:
  // COPs and SCOPs start their overlay/bursts at the same time.
  const WEATHER_AFTER_BURSTS_F = 11;

  // ---------------------------------------------------------------------------
  // Per-CO rules (CO_POWERS.md §3). [family, targets, extra]
  //   targets: own | own:foot | own:direct | own:indirect | own:vehicle | own:air
  //            damaged (hpLoss players, or enemy units whose HP dropped in unitReplace: Kindle)
  //            own+damaged (Hawke) | spawned (unitAdd)
  //            refreshed (Eagle SCOP: units_moved reset) | none (no-unit flash) | meteor (Sturm)
  //            missiles (Rachel) | vonbolt (Von Bolt: three flashes and a missile): no bursts; missiles land where the
  //            response's missileCoords say, except on tiles the viewer has in fog. Without any, just the flashes.
  //   extra "weather": weather flash after the bursts (when the response has no weatherReplace
  //   info, e.g. debug play).
  // Dual Strike COs (not in AW2) follow CO_POWERS.md "DUAL STRIKE CO FINDINGS".
  // ---------------------------------------------------------------------------
  const ALL_F2 = { Y: ["F2", "own"], S: ["F1", "own"] };
  const NONE = { Y: [null, "none"], S: [null, "none"] };
  const RULES = {
    Andy: { Y: ["F3", "own"], S: ["F1", "own"] },
    Max: { Y: ["F6", "own:direct"], S: ["F1", "own:direct"] },
    Sami: { Y: ["F8", "own:foot"], S: ["F1", "own:foot"] },
    Nell: { Y: ["F7", "own"], S: ["F1", "own"] },
    Hachi: NONE,
    Kanbei: ALL_F2,
    Sonja: NONE,
    Sensei: { Y: ["F9", "spawned"], S: ["F1", "spawned"] },
    Flak: ALL_F2,
    Adder: ALL_F2,
    Olaf: { Y: [null, "none", "weather"], S: ["F1", "damaged", "weather", "olaf_scop"] },
    Grit: { Y: ["F4", "own:indirect"], S: ["F1", "own:indirect"] },
    Colin: { Y: [null, "none"], S: ["F1", "own"] },
    Eagle: { Y: ["F11", "own:air"], S: ["F1", "refreshed"] },
    Drake: { Y: ["F10", "damaged", null, "drake_cop"], S: ["F1", "damaged", "weather", "drake_scop"] },
    Jess: { Y: ["F5", "own:vehicle"], S: ["F1", "own:vehicle"] },
    Lash: { Y: ["F3", "own"], S: ["F1", "own"] },
    Hawke: { Y: ["F10", "own+damaged", null, "hawke_cop"], S: ["F1", "own+damaged", null, "hawke_scop"] },
    Sturm: { Y: [null, "meteor"], S: [null, "meteor"] },
    // Dual Strike COs
    Grimm: { Y: ["F7", "own"], S: ["F1", "own"] },
    Jake: { Y: ["F7", "own"], S: ["F1", "own"] },
    Javier: { Y: ["F7", "own"], S: ["F1", "own"] },
    Jugger: ALL_F2,
    Kindle: { Y: ["F10", "damaged", null, "kindle_cop"], S: ["F1", "own"] },
    Koal: ALL_F2,
    Rachel: { Y: ["F7", "own"], S: [null, "missiles"] },
    Sasha: NONE,
    "Von Bolt": { S: [null, "vonbolt"] }, // no COP
  };

  // Unit classes (AWBW movement types: F foot, B boots/mech, T treads, W tires, P pipe, A air, S sea, L lander)
  const NON_ATTACKERS = new Set(["APC", "T-Copter", "Lander", "Black Boat", "Black Bomb"]);
  const mtype = (u) => String(u.units_movement_type || "");
  const isFoot = (u) => mtype(u) === "F" || mtype(u) === "B";
  const CLASS = {
    foot: isFoot,
    air: (u) => mtype(u) === "A",
    vehicle: (u) => ["T", "W", "P"].includes(mtype(u)),
    indirect: (u) => Number(u.units_long_range) > 0,
    direct: (u) => !isFoot(u) && !(Number(u.units_long_range) > 0) && !NON_ATTACKERS.has(u.units_name),
  };

  // ---------------------------------------------------------------------------
  // Page access. Bare names reach top-level const/let/var of AWBW's scripts.
  // ---------------------------------------------------------------------------
  const P = {
    get actionHandlers() { try { return typeof actionHandlers !== "undefined" ? actionHandlers : window.actionHandlers; } catch (e) { return undefined; } },
    get playersInfo() { try { return typeof playersInfo !== "undefined" ? playersInfo : window.playersInfo; } catch (e) { return undefined; } },
    get playersUnits() { try { return typeof playersUnits !== "undefined" ? playersUnits : window.playersUnits; } catch (e) { return undefined; } },
    get unitsInfo() { try { return typeof unitsInfo !== "undefined" ? unitsInfo : window.unitsInfo; } catch (e) { return undefined; } },
    get areAnimationsOn() { try { return typeof areAnimationsOn !== "undefined" ? areAnimationsOn : window.areAnimationsOn; } catch (e) { return undefined; } },
    get currentTurn() { try { return typeof currentTurn !== "undefined" ? currentTurn : window.currentTurn; } catch (e) { return undefined; } },
    get maxX() { try { return typeof maxX !== "undefined" ? maxX : window.maxX; } catch (e) { return undefined; } },
    get gameAnims() { try { return typeof gameAnims !== "undefined" ? gameAnims : window.gameAnims; } catch (e) { return "TDZ"; } },
    get replayAnims() { try { return typeof replayAnims !== "undefined" ? replayAnims : window.replayAnims; } catch (e) { return "TDZ"; } },
    get gameFog() { try { return typeof gameFog !== "undefined" ? gameFog : window.gameFog; } catch (e) { return undefined; } },
    get fogInfo() { try { return typeof fogInfo !== "undefined" ? fogInfo : window.fogInfo; } catch (e) { return undefined; } },
    get freezeGame() { try { return typeof freezeGame !== "undefined" ? freezeGame : window.freezeGame; } catch (e) { return "TDZ"; } },
    // AWBW's event box ("X activated Y's Z!"): its queue, timer and per-CO map animations (Sturm's meteor)
    get eventQueue() { try { return typeof eventQueue !== "undefined" ? eventQueue : undefined; } catch (e) { return undefined; } },
    get eventBoxOpen() { try { return typeof eventScreenDisplayed !== "undefined" ? !!eventScreenDisplayed : false; } catch (e) { return false; } },
    get eventBoxTimer() { try { return typeof eventScreenCloseTimer !== "undefined" ? eventScreenCloseTimer : undefined; } catch (e) { return undefined; } },
    get powerAnimations() { try { return typeof powerAnimations !== "undefined" ? powerAnimations : undefined; } catch (e) { return undefined; } },
    get maxY() { try { return typeof maxY !== "undefined" ? maxY : window.maxY; } catch (e) { return undefined; } },
  };

  const animSpeed = () => (Number(settings.speed) === 2 ? 2 : 1);
  const dbg = (...a) => { if (settings.debug) console.log(LOG, ...a); };

  // ---------------------------------------------------------------------------
  // Settings
  // ---------------------------------------------------------------------------
  function loadSettings() {
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem(STORE_KEY) || "{}") || {}; } catch (e) { /* ignore */ }
    const s = { ...CONFIG };
    for (const k of Object.keys(CONFIG)) if (k in saved && typeof saved[k] === typeof CONFIG[k]) s[k] = saved[k];
    return s;
  }
  function saveSettings() {
    const diff = {};
    for (const k of Object.keys(CONFIG)) if (settings[k] !== CONFIG[k]) diff[k] = settings[k];
    try { localStorage.setItem(STORE_KEY, JSON.stringify(diff)); } catch (e) { /* ignore */ }
  }
  const settings = loadSettings();

  // ---------------------------------------------------------------------------
  // Power banner: names for the Test buttons (real powers bring their own name), [COP, SCOP]
  // ---------------------------------------------------------------------------
  const POWER_NAMES = {
    Andy: ["Hyper Repair", "Hyper Upgrade"], Max: ["Max Force", "Max Blast"], Sami: ["Double Time", "Victory March"], Nell: ["Lucky Star", "Lady Luck"],
    Hachi: ["Barter", "Merchant Union"], Olaf: ["Blizzard", "Winter Fury"], Grit: ["Snipe Attack", "Super Snipe"], Colin: ["Gold Rush", "Power of Money"],
    Sasha: ["Market Crash", "War Bonds"], Kanbei: ["Morale Boost", "Samurai Spirit"], Sonja: ["Enhanced Vision", "Counter Break"],
    Sensei: ["Copter Command", "Airborne Assault"], Grimm: ["Knuckleduster", "Haymaker"], Jake: ["Beat Down", "Block Rock"], Javier: ["Tower Shield", "Tower of Power"],
    Rachel: ["Lucky Lass", "Covering Fire"], Eagle: ["Lightning Drive", "Lightning Strike"], Drake: ["Tsunami", "Typhoon"], Jess: ["Turbo Charge", "Overdrive"],
    Flak: ["Brute Force", "Barbaric Blow"], Lash: ["Terrain Tactics", "Prime Tactics"], Adder: ["Sideslip", "Sidewinder"], Hawke: ["Black Wave", "Black Storm"],
    Sturm: ["Meteor Strike", "Meteor Strike"], Jugger: ["Overclock", "System Crash"], Kindle: ["Urban Blight", "High Society"], Koal: ["Forced March", "Trail of Woe"],
    "Von Bolt": ["", "Ex Machina"],
  };
  // Art, all optional: <base>/banner/<name>.png. Portraits are in banner/portraits/<set>/<set>_<co>.png.
  const BANNER_SHARED = { lines: [256, 160], fire: [256, 256], super: [256, 64], power: [256, 64] };
  // font.png (441x65): A-Z over a-z in 16x32 cells, 17 px apart across and 33 px down.
  const FONT_SIZE = [441, 65], FONT_INSET = { i: 4, l: 4, t: 1 };  // blank columns left of a letter that AW2 itself starts at 0
  function fontCell(c) {
    const i = /^[A-Za-z]$/.test(c) ? c.toLowerCase().charCodeAt(0) - 97 : -1;
    return i < 0 ? null : { x: i * 17, y: c >= "a" ? 33 : 0, inset: FONT_INSET[c] || 0 };
  }
  const portraitKey = (co) => String(co).toLowerCase().replace(/[^a-z]/g, "");
  const PORTRAIT_KEYS = Object.keys(POWER_NAMES).map(portraitKey);
  // No game has every CO: a CO missing from the chosen set comes from AW2, else from Dual Strike.
  // The set is in the file name too, because imported files lose their folder.
  const PORTRAIT_SETS = {
    aw1: { w: 128, jp: ["nell", "olaf", "grit", "drake", "kanbei", "sonja"], has: (k) => ["andy", "max", "sami", "nell", "eagle", "olaf", "grit", "drake", "kanbei", "sonja", "sturm"].includes(k) },
    aw2: { w: 128, jp: [], has: (k) => !["jake", "rachel", "sasha", "grimm", "javier", "jugger", "koal", "kindle", "vonbolt"].includes(k) },
    ds: { w: 144, jp: ["olaf", "grit", "sonja"], has: (k) => k !== "sturm" },
  };
  // The files to try for a CO, best first.
  const portraitFiles = (k) => [...new Set([settings.portraits, "aw2", "ds"])].filter((s) => PORTRAIT_SETS[s] && PORTRAIT_SETS[s].has(k)).flatMap((s) =>
    [...(settings.portraitsJp && PORTRAIT_SETS[s].jp.includes(k) ? [k + "_jp"] : []), k].map((f) => ({ path: `portraits/${s}/${s}_${f}.png`, w: PORTRAIT_SETS[s].w })));
  const isPortraitFile = (n) => { const m = /^(aw1|aw2|ds)_([a-z]+)(_jp)?\.png$/.exec(n); return !!m && PORTRAIT_KEYS.includes(m[2]) && (!m[3] || PORTRAIT_SETS[m[1]].jp.includes(m[2])); };

  // ---------------------------------------------------------------------------
  // IndexedDB (local import)
  // ---------------------------------------------------------------------------
  const IDB_NAME = "awbw-power-anim", IDB_STORE = "assets";
  function idb() {
    return new Promise((res, rej) => {
      const r = indexedDB.open(IDB_NAME, 1);
      r.onupgradeneeded = () => r.result.createObjectStore(IDB_STORE);
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
  }
  async function idbTx(mode, fn) {
    const db = await idb();
    return new Promise((res, rej) => {
      const tx = db.transaction(IDB_STORE, mode);
      const out = fn(tx.objectStore(IDB_STORE));
      tx.oncomplete = () => { db.close(); res(out && "result" in out ? out.result : undefined); };
      tx.onerror = () => { db.close(); rej(tx.error); };
    });
  }
  async function idbAll() {
    const db = await idb();
    return new Promise((res, rej) => {
      const out = {};
      const tx = db.transaction(IDB_STORE, "readonly");
      const cur = tx.objectStore(IDB_STORE).openCursor();
      cur.onsuccess = () => { const c = cur.result; if (c) { out[c.key] = c.value; c.continue(); } };
      tx.oncomplete = () => { db.close(); res(out); };
      tx.onerror = () => { db.close(); rej(tx.error); };
    });
  }

  // ---------------------------------------------------------------------------
  // Assets: family → { url, ok }. Missing or bad sheets fall back to the placeholder.
  // ---------------------------------------------------------------------------
  const assets = { urls: {}, blobUrls: [], status: "placeholder", ready: Promise.resolve() };

  function mergeManifest(m) {
    if (!m || typeof m !== "object" || !m.families) return;
    for (const [k, f] of Object.entries(m.families)) {
      if (!FAMILIES[k] || !f) continue;
      for (const key of ["frame_w", "frame_h", "anchor_x", "anchor_y", "frames", "stagger_frames"]) {
        if (Number.isFinite(f[key]) && f[key] > 0) FAMILIES[k][key] = f[key];
      }
    }
  }

  function checkImage(url, f) {
    return new Promise((res) => {
      const img = new Image();
      img.onload = () => res(img.naturalWidth === f.frame_w * f.frames && img.naturalHeight === f.frame_h);
      img.onerror = () => res(false);
      img.src = url;
    });
  }

  async function loadAssets() {
    assets.blobUrls.forEach((u) => URL.revokeObjectURL(u));
    assets.blobUrls = [];
    assets.urls = {};
    const candidates = {};
    if (settings.source === "remote" && settings.remoteBaseUrl.trim()) {
      const base = settings.remoteBaseUrl.trim().replace(/\/?$/, "/");
      try {
        const r = await fetch(base + "manifest.json", { cache: "no-cache" });
        if (r.ok) mergeManifest(await r.json());
      } catch (e) { dbg("no remote manifest (optional)", e); }
      for (const k of [...Object.keys(FAMILIES), ...Object.keys(STRIKE_SHEETS)]) candidates[k] = base + "bursts/" + k + ".png";
      for (const k of Object.keys(OVERLAYS)) candidates[k] = base + "overlays/" + k + ".png";
    } else if (settings.source === "local") {
      try {
        const all = await idbAll();
        if (all["manifest.json"]) {
          try { mergeManifest(JSON.parse(await all["manifest.json"].text())); } catch (e) { console.warn(LOG, "bad manifest.json", e); }
        }
        for (const k of [...Object.keys(FAMILIES), ...Object.keys(STRIKE_SHEETS), ...Object.keys(OVERLAYS)]) {
          const blob = all[k + ".png"];
          if (blob) { const u = URL.createObjectURL(blob); assets.blobUrls.push(u); candidates[k] = u; }
        }
      } catch (e) { console.warn(LOG, "IndexedDB unavailable", e); }
    }
    const geom = (k) => FAMILIES[k] || STRIKE_SHEETS[k] || { frame_w: OVERLAY_SIZE, frames: 1, frame_h: OVERLAY_SIZE };
    const checks = await Promise.all(Object.entries(candidates).map(async ([k, u]) => [k, u, await checkImage(u, geom(k))]));
    const bad = [];
    for (const [k, u, ok] of checks) { if (ok) assets.urls[k] = u; else bad.push(k); }
    const n = Object.keys(assets.urls).filter((k) => FAMILIES[k]).length;
    const no = Object.keys(assets.urls).filter((k) => OVERLAYS[k]).length;
    assets.status = settings.source === "placeholder" ? "placeholder"
      : `${settings.source}: ${n}/${Object.keys(FAMILIES).length} sheets, ${no}/${Object.keys(OVERLAYS).length} overlays` + (bad.length ? ` (missing/bad: ${bad.join(", ")})` : "");
    if (bad.length && settings.source !== "placeholder") console.warn(LOG, assets.status);
    dbg("assets", assets.status);
    updatePanelStatus();
  }

  // Banner art, fetched only when the banner is on. A missing portrait or letter gets a placeholder; without the
  // shared pictures there is no banner and AWBW's own box shows as usual.
  const bannerArt = { requested: false, loadId: 0, images: {}, portraits: {}, font: null, status: "", ready: Promise.resolve(), blobUrls: [] };
  function loadBannerIfNeeded() {
    if (bannerArt.requested || !settings.enabled || settings.banner === "off") return;
    bannerArt.requested = true;
    bannerArt.ready = loadBanner().catch((e) => console.warn(LOG, "banner art not loaded", e));
  }
  async function loadBanner() {
    const id = ++bannerArt.loadId, blobUrls = [];
    const base = settings.source === "remote" && settings.remoteBaseUrl.trim().replace(/\/?$/, "/");
    const local = settings.source === "local" ? await idbAll().catch(() => ({})) : {};
    const picture = (path, w, h) => new Promise((res) => {
      let url = null;
      if (base && base !== "/") url = base + "banner/" + path;
      else { const blob = local[path.split("/").pop()]; if (blob) { url = URL.createObjectURL(blob); blobUrls.push(url); } }
      if (!url) { res(null); return; }
      const img = new Image();
      img.onload = () => res(img.naturalWidth === w && img.naturalHeight === h ? img : null);
      img.onerror = () => res(null);
      img.src = url;
    });
    const images = {}, portraits = {};
    const [font] = await Promise.all([
      picture("font.png", ...FONT_SIZE),
      ...Object.entries(BANNER_SHARED).map(async ([k, [w, h]]) => { images[k] = await picture(k + ".png", w, h); }),
      ...PORTRAIT_KEYS.map(async (k) => {
        for (const { path, w } of portraitFiles(k)) if ((portraits[k] = await picture(path, w, 160))) break;
      }),
    ]);
    if (id !== bannerArt.loadId) { blobUrls.forEach((u) => URL.revokeObjectURL(u)); return; } // the source changed meanwhile
    bannerArt.blobUrls.forEach((u) => URL.revokeObjectURL(u));
    Object.assign(bannerArt, { images, portraits, font, blobUrls });
    const n = PORTRAIT_KEYS.filter((k) => portraits[k]).length;
    const missing = [...Object.keys(BANNER_SHARED).filter((k) => !images[k]), ...(font ? [] : ["font"])];
    bannerArt.status = missing.length ? `banner art missing (${missing.join(", ")}): AWBW's box shows instead` : `banner: ${n}/${PORTRAIT_KEYS.length} portraits`;
    dbg(bannerArt.status);
    updatePanelStatus();
  }
  const bannerArtOk = (kind) => !!bannerArt.font && (kind === "S" ? Object.keys(BANNER_SHARED).every((k) => bannerArt.images[k]) : !!bannerArt.images.lines);

  function reloadAssets() { bannerArt.requested = false; bannerArt.loadId++; bannerArt.images = {}; bannerArt.font = null; bannerArt.status = ""; loadBannerIfNeeded(); sfx.requested = false; assets.ready = loadAssets().catch((e) => console.error(LOG, e)); return assets.ready; }

  // ---------------------------------------------------------------------------
  // Sound. While the Improved AWBW Music Player userscript is running on this page we follow its play/pause
  // switch and SFX volume (its player itself is private to it). Otherwise our own settings apply (off by
  // default). Either way we play our own files:
  //   <base>/sfx/<name>.ogg, or imported <name>.ogg. A missing file is silent.
  // Which sound plays when comes from tools/capture_sound.lua logs of AW2. Burst sounds go by CO, not by
  // burst art, and most come in pairs (_a, _b) that alternate from burst to burst. Overlays have no sound.
  // ---------------------------------------------------------------------------
  const COP_SOUNDS = {
    Andy: "andy_cop", Sensei: "andy_cop",
    Sami: "sami_cop", Lash: "sami_cop",
    Max: "max_cop", Flak: "max_cop", Hawke: "max_cop",
    Jess: "jess_cop", Eagle: "jess_cop",
    Kanbei: "kanbei_cop", Nell: "nell_cop", Drake: "drake_cop",
    // Dual Strike COs (not in AW2): the CO they borrow the burst from
    Grimm: "nell_cop", Jake: "nell_cop", Javier: "nell_cop", Rachel: "nell_cop",
    Jugger: "max_cop", Kindle: "max_cop",
  };
  const BLACK_HOLE = new Set(["Adder", "Flak", "Hawke", "Lash", "Jugger", "Kindle", "Koal"]);
  // Powers logged with one sound instead of a pair: [name, step]. Step 1 = every burst; step 2 = the 2nd, 4th, 6th …
  // (the other half of the pair is silent). Koal borrows Adder's.
  const SINGLE_SOUNDS = { "Adder Y": ["andy_cop_b", 1], "Koal Y": ["andy_cop_b", 1], "Grit Y": ["grit_cop", 2], "Drake S": ["drake_cop_a", 2] };
  const MISSILE_BOOM_MS = 15 * FRAME_MS; // missile_hit has a quiet lead-in; the boom comes this far in
  const NO_UNIT_PEAK_F = 15; // the no-unit flash is fully white this many frames in
  function burstSound(co, kind) {
    if (kind !== "S") return COP_SOUNDS[co] || null;
    return BLACK_HOLE.has(co) ? "scop_bh" : "scop";
  }
  const BANNER_SOUNDS = ["banner_start", "banner_start_bh", "banner_letter", "banner_out"];
  const SFX_NAMES = [...BANNER_SOUNDS, ...["scop", "scop_bh", ...new Set(Object.values(COP_SOUNDS))].flatMap((n) => [n + "_a", n + "_b"]),
    "grit_cop", "no_unit", "no_unit_sonja", "snow", "snow_start", "rain", "meteor", "missile_hit"];
  // Overlapping bursts add up: at the same slider value ten of them measured ~6 dB louder than the music player's
  // unit movement sounds, a lone burst ~1 dB. This brings a run of bursts within ~1.5 dB of them.
  const SFX_GAIN = 0.6;
  const SFX_FADE_S = 0.005; // short fade where a sound cuts off its own previous copy, so it doesn't click
  const sfx = { requested: false, loadId: 0, buffers: {}, status: "", ctx: null, playId: 0, playing: new Set() };

  // null = not running. It adds this iframe once it has started; its saved settings alone would outlive an uninstall.
  function musicPlayer() {
    if (!document.getElementById("music-player-iframe")) return null;
    let s = {};
    try { s = JSON.parse(localStorage.getItem("musicPlayerSettings") || "{}") || {}; } catch (e) { /* ignore */ }
    const v = Number(s.sfxVolume ?? 0.4); // 0.4 = its default
    return { on: s.isPlaying === true, volume: Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0.4 };
  }

  // wanted: the user's checkbox for the current situation. on: sounds would play right now.
  function soundMode() {
    const mp = musicPlayer();
    return mp ? { mp, wanted: settings.sound, on: settings.sound && mp.on, volume: mp.volume }
      : { mp, wanted: settings.soundAlone, on: settings.soundAlone, volume: Math.min(1, Math.max(0, settings.soundVolume)) };
  }

  // Called from the 250 ms tick: the music player starts later than we do, and the files are only fetched if wanted.
  function loadSoundsIfNeeded() {
    if (sfx.requested || !settings.enabled || !soundMode().wanted) return;
    sfx.requested = true;
    loadSounds().catch((e) => console.warn(LOG, "sounds not loaded", e));
  }
  async function loadSounds() {
    const id = ++sfx.loadId;
    const buffers = {};
    const base = settings.source === "remote" && settings.remoteBaseUrl.trim().replace(/\/?$/, "/");
    const local = settings.source === "local" ? await idbAll().catch(() => ({})) : {};
    const decoder = new OfflineAudioContext(1, 1, 48000); // decodes without needing a user gesture
    await Promise.all(SFX_NAMES.map(async (name) => {
      try {
        let data = null;
        if (base && base !== "/") { const r = await fetch(base + "sfx/" + name + ".ogg"); if (r.ok) data = await r.arrayBuffer(); }
        else if (local[name + ".ogg"]) data = await local[name + ".ogg"].arrayBuffer();
        if (data) buffers[name] = await decoder.decodeAudioData(data);
      } catch (e) { dbg("sound not usable:", name, e); }
    }));
    if (id !== sfx.loadId) return; // the source changed meanwhile
    sfx.buffers = buffers;
    sfx.status = `${Object.keys(buffers).length}/${SFX_NAMES.length} sounds`;
    dbg("sounds", sfx.status, Object.keys(buffers));
    updatePanelStatus();
  }

  function soundStatus() {
    const m = soundMode();
    if (!m.wanted) return "sound off";
    return (sfx.status || "sounds loading") + (m.on ? "" : " (music player is paused)");
  }

  function beepBuffer(ctx) {
    if (sfx.beep) return sfx.beep;
    const n = Math.round(ctx.sampleRate * 0.12);
    const buf = ctx.createBuffer(1, n, ctx.sampleRate), d = buf.getChannelData(0);
    for (let i = 0; i < n; i++) d[i] = 0.5 * Math.sin((2 * Math.PI * 880 * i) / ctx.sampleRate) * Math.min(1, i / 100) * (1 - i / n);
    return (sfx.beep = buf);
  }

  // [{ name, at, until? }] in ms from the start of the power
  function planSounds(plan) {
    // AW2 alternates the two sounds of a pair; each restarts itself, cutting off its previous copy (logged with mGBA)
    const single = SINGLE_SOUNDS[plan.co + " " + plan.kind];
    const set = burstSound(plan.co, plan.kind);
    // a lone unit still gets the sound, even where AW2 would leave the first burst silent
    const heard = single ? plan.bursts.filter((b, i) => (i + 1) % single[1] === 0 || plan.bursts.length === 1) : [];
    const list = single ? heard.map((b, i) => ({ name: single[0], at: b.at, until: heard[i + 1] && heard[i + 1].at }))
      : !set ? [] : plan.bursts.map((b, i) => ({ name: set + (i % 2 ? "_b" : "_a"), at: b.at, until: plan.bursts[i + 2] && plan.bursts[i + 2].at }));
    for (const k of plan.strikes) list.push({ name: "missile_hit", at: k.at + STRIKE_BOOM_F * FRAME_MS - MISSILE_BOOM_MS });
    if (settings.flashes) for (const f of plan.flashes) {
      if (f.name === "no_unit") {
        const peak = f.at + NO_UNIT_PEAK_F * FRAME_MS;
        // Dual Strike stand-ins: Rachel (no missile in view) gets the missile silo's impact, Sasha gets Olaf's snow
        if (plan.co === "Rachel") list.push({ name: "missile_hit", at: peak - MISSILE_BOOM_MS });
        else if (plan.co === "Sasha") list.push({ name: "snow", at: peak });
        // the music player adds its own gold rush sound to Colin's COP: unless we blocked it, don't play two
        else if (!(plan.co === "Colin" && plan.kind === "Y" && !plan.test && musicPlayer() && !rival.blocked.has("co-gold-rush"))) list.push({ name: plan.co === "Sonja" ? "no_unit_sonja" : "no_unit", at: f.at });
      } else if (f.name === "weather") {
        if (plan.co === "Olaf" && plan.kind === "Y") list.push({ name: "snow_start", at: f.at });
        list.push({ name: plan.co === "Olaf" ? "snow" : "rain", at: f.at + WEATHER_PEAK_F * FRAME_MS });
      } else if (f.name === "meteor") { // one sound for the launch and the rumble: from the start of the fall
        list.push({ name: "meteor", at: Math.max(0, f.at - settings.meteorFlashDelayMs) });
      } else if (f.name === "vonbolt" && !plan.strikes.length) { // no missile in view: its impact still sounds, on the last flash
        list.push({ name: "missile_hit", at: f.at + VONBOLT_IMPACT_F * FRAME_MS - MISSILE_BOOM_MS });
      }
    }
    return list;
  }

  // The SCOP banner's sounds: as the wipe starts, as each letter lands (a space ticks too), and as the letters fly apart.
  // Frames from an mGBA recording. AW2's COP banner has none.
  function planBannerSounds(co, kind, text, speed) {
    if (kind !== "S") return [];
    const bh = BLACK_HOLE.has(co) || co === "Sturm" || co === "Von Bolt", at = (f) => f * FRAME_MS / speed;
    return [{ name: bh ? "banner_start_bh" : "banner_start", at: 0 }, ...[...text].map((c, k) => ({ name: "banner_letter", at: at(218 + 8 * k) })),
      { name: "banner_out", at: at(bannerTimeline(text, kind).exit - 2) }];
  }

  async function playSounds(wanted) {
    const mode = soundMode();
    if (!mode.on || !mode.volume) return;
    const list = wanted.filter((s) => sfx.buffers[s.name] || settings.testBeep);
    if (!list.length) return;
    const id = ++sfx.playId, t0 = performance.now();
    const ctx = sfx.ctx || (sfx.ctx = new AudioContext());
    // Until the user has interacted with the page the browser keeps this pending; anything overdue by then is dropped.
    if (ctx.state !== "running") await ctx.resume();
    if (id !== sfx.playId) return; // cancelled or replaced while waiting
    // Audio can take a moment to start the first time: then play everything slightly late rather than lose the first bursts.
    const late = (performance.now() - t0) / 1000;
    const start = ctx.currentTime - (late < 0.25 ? 0 : late);
    const master = ctx.createGain();
    master.gain.value = mode.volume * SFX_GAIN;
    master.connect(ctx.destination);
    let n = 0;
    for (const s of list) {
      const when = start + s.at / 1000;
      if (when < ctx.currentTime - 0.05) continue;
      const src = ctx.createBufferSource(), gain = ctx.createGain();
      src.buffer = sfx.buffers[s.name] || beepBuffer(ctx);
      src.connect(gain).connect(master);
      src.start(Math.max(when, ctx.currentTime));
      if (s.until !== undefined) {
        const end = start + s.until / 1000;
        gain.gain.setValueAtTime(1, end);
        gain.gain.linearRampToValueAtTime(0, end + SFX_FADE_S);
        src.stop(end + SFX_FADE_S);
      }
      sfx.playing.add(src);
      src.onended = () => { sfx.playing.delete(src); gain.disconnect(); };
      n++;
    }
    dbg(`sound: ${n} scheduled at volume ${mode.volume}`);
  }

  // Also from the 250 ms tick: pausing the music player stops our scheduled sounds too.
  function stopSoundsIfPaused() { if (sfx.playing.size && !soundMode().on) stopSounds(); }

  function stopSounds() {
    sfx.playId++;
    for (const src of sfx.playing) { try { src.stop(); } catch (e) { /* */ } }
    sfx.playing.clear();
  }

  // The music player's own sounds for a power would play over ours: AW1's jingle (with its AW1 soundtrack) and the gold rush
  // at Colin's COP. Its Howler library is on the page, so for a moment after a power we block just those two. Howler only
  // knows them by blob: URLs, so we tell them apart by length, read from the copies the player keeps in its own database.
  // If any of this changes or is missing, nothing is blocked and both play, as before.
  const RIVAL_SOUNDS = ["power-activate-aw1-cop", "co-gold-rush"], RIVAL_MS = 2500; // the gold rush comes 800 ms after the power
  const rival = { lengths: {}, blocked: new Set(), until: 0, learning: false, learnedAt: -Infinity };

  function isRivalSound(howl) {
    if (howl._loop || (howl._onend && howl._onend.length)) return false; // a theme song
    const src = String(howl._src), len = howl._duration;
    return [...rival.blocked].some((n) => src.includes(`/${n}.ogg`) || (len > 0 && Math.abs(len - rival.lengths[n]) < 0.002));
  }
  // Called from the 250 ms tick and as a power arrives.
  function hookRival() {
    const proto = window.Howl && window.Howl.prototype;
    if (!proto || typeof proto.play !== "function" || !musicPlayer()) return false;
    if (!proto.play.__awbwPowerAnim) {
      const orig = proto.play;
      proto.play = function () {
        try { if (performance.now() < rival.until && isRivalSound(this)) { dbg("music player's power sound blocked"); return null; } } catch (e) { dbg(e); }
        return orig.apply(this, arguments);
      };
      proto.play.__awbwPowerAnim = true;
    }
    return true;
  }
  // The player saves a sound in its database when it first plays it, so look again now and then until both are known.
  async function learnRival() {
    if (rival.learning || performance.now() - rival.learnedAt < 10000 || RIVAL_SOUNDS.every((n) => rival.lengths[n])) return;
    rival.learning = true;
    let db = null;
    try {
      db = await new Promise((res, rej) => {
        const r = indexedDB.open("awbw_music_player");
        r.onupgradeneeded = () => r.transaction.abort();           // not there yet: never create it in the player's place
        r.onsuccess = () => res(r.result);
        r.onerror = () => rej(r.error);
      });
      db.onversionchange = () => db.close();
      const get = (fn) => new Promise((res, rej) => { const r = fn(db.transaction("music", "readonly").objectStore("music")); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
      const keys = await get((st) => st.getAllKeys());
      for (const n of RIVAL_SOUNDS) {
        const key = !rival.lengths[n] && keys.find((k) => String(k).endsWith(`/${n}.ogg`));
        if (key) rival.lengths[n] = (await new OfflineAudioContext(1, 1, 48000).decodeAudioData(await (await get((st) => st.get(key))).arrayBuffer())).duration;
      }
      dbg("music player's power sounds known:", rival.lengths);
    } catch (e) { dbg("music player's sounds not read", e); }
    if (db) db.close();
    rival.learning = false;
    rival.learnedAt = performance.now();
  }
  const replacingRival = () => { const m = soundMode(); return settings.enabled && settings.replacePlayerSound && !!m.mp && m.on && m.volume > 0; };
  function blockRival(res) { // just before AWBW and the music player handle a power
    rival.blocked.clear(); rival.until = 0;
    if (!replacingRival() || !Object.keys(sfx.buffers).length || skipReason(res) || !hookRival()) return;
    // the gold rush only if we are sure to recognise it, because then ours plays instead
    for (const n of RIVAL_SOUNDS) if (n !== "co-gold-rush" || (rival.lengths[n] && sfx.buffers.no_unit && settings.flashes)) rival.blocked.add(n);
    rival.until = performance.now() + RIVAL_MS;
  }

  // ---------------------------------------------------------------------------
  // Targets
  // ---------------------------------------------------------------------------
  function unitsOf(pid) {
    const pu = (P.playersUnits || {})[pid] || {};
    const ui = P.unitsInfo || {};
    return Object.keys(pu).map((id) => ui[id]).filter((u) => u && u.units_carried === "N");
  }
  function teamOf(pid) { const p = (P.playersInfo || {})[pid]; return p ? String(p.players_team ?? pid) : String(pid); }
  function enemyPlayers(pid) {
    const t = teamOf(pid);
    return Object.keys(P.playersInfo || {}).filter((id) => String(id) !== String(pid) && teamOf(id) !== t);
  }

  function snapshot(pid) {
    const moved = {}, hp = {};
    for (const u of unitsOf(pid)) moved[u.units_id] = u.units_moved;
    const ui = P.unitsInfo || {};
    for (const id of Object.keys(ui)) if (ui[id]) hp[id] = Number(ui[id].units_hit_points);
    return { moved, hp };
  }

  // unitReplace / hiddenReplace units, in either shape: { units: [...] } (live feed) or
  // { "<viewer playerId>" | "global": { units: [...] } } (replay files). Merged by units_id.
  function replacedUnits(res) {
    const byId = new Map();
    const add = (list) => { if (Array.isArray(list)) for (const r of list) if (r && r.units_id != null) byId.set(String(r.units_id), { ...byId.get(String(r.units_id)), ...r }); };
    for (const key of ["unitReplace", "hiddenReplace"]) {
      const rep = res && res[key];
      if (!rep || typeof rep !== "object") continue;
      if (Array.isArray(rep.units)) { add(rep.units); continue; }
      for (const v of Object.values(rep)) if (v && typeof v === "object") add(v.units);
    }
    return [...byId.values()];
  }

  // res = the AWBW power response (absent in debug play → simulated from the rule)
  function pickTargets(spec, pid, res, snap) {
    const [kind, cls] = spec.split(":");
    const filt = cls ? CLASS[cls] : null;
    const own = () => unitsOf(pid).filter((u) => !filt || filt(u));
    const damaged = () => {
      if (!res) return enemyPlayers(pid).flatMap((p) => unitsOf(p));
      const players = (res.hpChange && res.hpChange.hpLoss && res.hpChange.hpLoss.players) || [];
      const ui = P.unitsInfo || {};
      // per-unit damage (Kindle COP: only units on urban tiles) arrives as unitReplace HP
      const hit = replacedUnits(res).filter((r) => {
        if (r.units_hit_points == null) return false;
        const u = ui[r.units_id];
        if (!u || u.units_carried !== "N" || String(u.units_players_id) === String(pid)) return false;
        const before = snap && snap.hp ? snap.hp[r.units_id] : undefined;
        return before === undefined || Number(r.units_hit_points) < before;
      }).map((r) => ui[r.units_id]);
      return [...players.flatMap((p) => unitsOf(p)), ...hit];
    };
    switch (kind) {
      case "own": return own();
      case "damaged": return damaged();
      case "own+damaged": return [...unitsOf(pid), ...damaged()];
      case "spawned": {
        if (!res) return unitsOf(pid).filter(isFoot);
        const ui = P.unitsInfo || {};
        return ((res.unitAdd && res.unitAdd.units) || []).map((n) => ui[n.units_id]).filter(Boolean);
      }
      case "refreshed": {
        if (!res) {
          const nf = unitsOf(pid).filter((u) => !isFoot(u));
          const moved = nf.filter((u) => u.units_moved === 1);
          return moved.length ? moved : nf;
        }
        const ui = P.unitsInfo || {};
        return replacedUnits(res).filter((r) => r.units_moved === 0 && (!snap || snap.moved[r.units_id] === undefined || snap.moved[r.units_id] !== 0))
          .map((r) => ui[r.units_id]).filter(Boolean);
      }
      default: return [];
    }
  }

  function unitSpan(id) { return document.querySelector(`#gamemap span.game-unit[data-unit-id='${id}']`) || document.querySelector(`span[data-unit-id='${id}']`); }
  function isVisible(span) {
    if (!span || !span.isConnected) return false;
    const cs = getComputedStyle(span);
    return cs.display !== "none" && cs.visibility !== "hidden" && Number(cs.opacity) > 0;
  }
  function tileOf(u, span) {
    let x = Number(u.units_x), y = Number(u.units_y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) { x = parseFloat(span.style.left) / 16; y = parseFloat(span.style.top) / 16; }
    return { x, y };
  }

  // Where missiles land: the server's missileCoords (Von Bolt's are strings). In fog, only on tiles the viewer can see: AWBW
  // doesn't show the others, and they would give away hidden units. Test buttons (no response) aim at enemy units.
  function strikeTiles(pid, res, count) {
    const coords = res ? res.missileCoords : enemyPlayers(pid).flatMap((p) => unitsOf(p)).filter((u) => isVisible(unitSpan(u.units_id))).slice(0, count).map((u) => tileOf(u, unitSpan(u.units_id)));
    const fog = P.gameFog === "Y" && P.fogInfo;
    return (Array.isArray(coords) ? coords : []).filter((c) => c && c.x != null && c.y != null).map((c) => ({ x: Number(c.x), y: Number(c.y) }))
      .filter((c) => c.x >= 0 && c.y >= 0 && c.x < P.maxX && c.y < P.maxY && !(fog && !(fog[c.x] && fog[c.x][c.y] > 0)));
  }

  // ---------------------------------------------------------------------------
  // Plan: what plays, where, when
  // ---------------------------------------------------------------------------
  function buildPlan(pid, kind, co, res, snap) {
    const rule = RULES[co] && RULES[co][kind];
    if (!rule) { dbg(`no rule for CO "${co}" ${kind}: nothing plays`); return null; }
    const [family, spec, extra, overlay] = rule;
    const t0 = settings.startDelayMs, speed = animSpeed();
    const gap = (f) => f * FRAME_MS / speed;               // the waits between effects shrink with the speed; the effects themselves don't
    const strikeLead = Math.max(STRIKE_LEAD_MIN_F * FRAME_MS, gap(STRIKE_LEAD_F));
    const plan = { pid, kind, co, family, bursts: [], flashes: [], strikes: [], pulseAt: t0 };

    if (spec === "meteor") {
      plan.flashes.push({ name: "meteor", at: t0 + settings.meteorFlashDelayMs });
      plan.pulseAt = t0 + settings.meteorFlashDelayMs + PULSE_INTO_FLASH_F * FRAME_MS;
      return plan;
    }
    if (spec === "missiles") {
      const first = t0 + strikeLead;
      plan.strikes = strikeTiles(pid, res, 3).map((c, i) => ({ ...c, from: t0, at: first + i * gap(STRIKE_STAGGER_F) }));
      if (plan.strikes.length) plan.pulseAt = plan.strikes[plan.strikes.length - 1].at + (STRIKE_BOOM_F + PULSE_INTO_FLASH_F) * FRAME_MS;
      else {
        plan.flashes.push({ name: "no_unit", at: t0 });
        plan.pulseAt = t0 + PULSE_INTO_FLASH_F * FRAME_MS;
      }
      return plan;
    }
    if (spec === "vonbolt") {
      // the last flash peaks as the blast is fully grown, so the flashes wait for the missile's fall
      const at = t0 + strikeLead + STRIKE_BOOM_F * FRAME_MS, flashAt = at - VONBOLT_IMPACT_F * FRAME_MS;
      plan.strikes = strikeTiles(pid, res, 1).map((c) => ({ ...c, from: t0, at: t0 + strikeLead }));
      const t = plan.strikes.length ? flashAt : t0;
      plan.flashes.push({ name: "vonbolt", at: t });
      plan.pulseAt = t + (VONBOLT_IMPACT_F + PULSE_INTO_FLASH_F) * FRAME_MS;
      return plan;
    }

    let targets = [];
    if (family) {
      const seen = new Set();
      const picked = pickTargets(spec, pid, res, snap);
      const withSpan = picked
        .filter((u) => !seen.has(String(u.units_id)) && seen.add(String(u.units_id)))
        .sort((a, b) => Number(a.units_id) - Number(b.units_id))
        .map((u) => ({ u, span: unitSpan(u.units_id) }));
      targets = withSpan.filter((t) => isVisible(t.span));
      if (settings.debug) {
        const ownAll = unitsOf(pid);
        dbg(`targets for ${co} ${kind} (${spec}): own units (not carried) ${ownAll.length}, picked ${picked.length}, ` +
          `no span ${withSpan.filter((t) => !t.span).length}, hidden span ${withSpan.filter((t) => t.span && !isVisible(t.span)).length}, ` +
          `→ ${targets.length} bursts`, { sample: withSpan.slice(0, 3).map((t) => ({ id: t.u.units_id, name: t.u.units_name, x: t.u.units_x, y: t.u.units_y, carried: t.u.units_carried, span: !!t.span })) });
      }
    }
    const weather = res ? !!(res.weatherReplace || res.weather || deferredWeather.has(res)) : extra === "weather"; // replay files say "weather"

    // Overlay powers: the overlay leads and the bursts wait for it (AW2 timing)
    let overlayAt = null;
    if (overlay) overlayAt = t0;

    if (targets.length) {
      const f = FAMILIES[family];
      let start = t0;
      if (overlayAt !== null) start = Math.max(start, overlayAt + gap(OVERLAY_LEAD_F));
      let stagger = gap(f.stagger_frames);
      if (settings.maxSweepMs > 0 && targets.length > 1) stagger = Math.min(stagger, settings.maxSweepMs / (targets.length - 1));
      targets.forEach((t, i) => plan.bursts.push({ ...tileOf(t.u, t.span), id: t.u.units_id, at: start + i * stagger }));
      const lastStart = start + (targets.length - 1) * stagger;
      const lastEnd = lastStart + f.frames * FRAME_MS;
      if (weather) plan.flashes.push({ name: "weather", at: lastEnd + gap(WEATHER_AFTER_BURSTS_F) });
      if (overlayAt !== null) plan.overlay = { name: overlay, at: overlayAt, speed, fadeOutAt: lastStart + gap(OVERLAY_OUT_AFTER_LAST_START_F) };
      const onEnemy = targets.some((t) => String(t.u.units_players_id) !== String(pid));
      plan.pulseAt = onEnemy ? lastEnd + gap(PULSE_AFTER_LAST_END_F) : lastStart + gap(PULSE_AFTER_LAST_START_F);
    } else if (overlayAt !== null) {
      // no visible targets: play the overlay as if for one burst, then the weather flash
      const fadeOutAt = overlayAt + gap(OVERLAY_LEAD_F + OVERLAY_OUT_AFTER_LAST_START_F);
      plan.overlay = { name: overlay, at: overlayAt, speed, fadeOutAt };
      if (weather) plan.flashes.push({ name: "weather", at: fadeOutAt + gap(OVERLAY_OUT.length) });
      plan.pulseAt = fadeOutAt;
    } else if (weather) {
      plan.flashes.push({ name: "weather", at: t0 });
    } else if (spec === "none") {
      plan.flashes.push({ name: "no_unit", at: t0 });
      plan.pulseAt = t0 + PULSE_INTO_FLASH_F * FRAME_MS;
    }
    return plan;
  }

  // ---------------------------------------------------------------------------
  // Playback (Web Animations API: everything is scheduled up front with a delay,
  // so it can be cancelled in one go and seeked for testing)
  // ---------------------------------------------------------------------------
  const active = new Set(); // { el, anims }

  function gamemapEl() { return document.getElementById("gamemap"); }

  function track(el, anims, totalMs) {
    const rec = { el, anims };
    active.add(rec);
    const done = () => { if (!active.has(rec)) return; active.delete(rec); if (el) el.remove(); };
    Promise.all(anims.map((a) => a.finished)).then(done, done);
    setTimeout(done, totalMs + 2000); // in case finish never fires
  }

  function cancelAll() {
    endBanner(false, "cancelled");
    flushWeather();
    releaseDamage();
    if (!bannerFinishing) stopSounds();                  // the banner's last sound rings on into the bursts, as in AW2
    for (const rec of [...active]) { rec.anims.forEach((a) => { try { a.cancel(); } catch (e) { /* */ } }); if (rec.el) rec.el.remove(); active.delete(rec); }
  }

  function playBurst(map, b, family, kind) {
    const f = FAMILIES[family];
    const dur = f.frames * FRAME_MS;
    const url = assets.urls[family];
    const el = document.createElement("div");
    const anims = [];
    el.dataset.unit = b.id;
    if (url) {
      el.className = "pa-burst";
      Object.assign(el.style, {
        left: b.x * 16 + 8 - f.anchor_x + "px", top: b.y * 16 + 8 - f.anchor_y + "px",
        width: f.frame_w + "px", height: f.frame_h + "px", backgroundImage: `url("${url}")`,
      });
      map.appendChild(el);
      anims.push(el.animate(
        [{ visibility: "visible", backgroundPosition: "0px 0px" }, { visibility: "visible", backgroundPosition: `${-f.frame_w * f.frames}px 0px` }],
        { duration: dur, delay: b.at, easing: `steps(${f.frames}, end)`, fill: "none" }));
    } else {
      // Placeholder: a converging ring and a 4-point star. Pure CSS, no game art.
      el.className = "pa-ph " + (kind === "S" ? "pa-ph-s" : "pa-ph-y");
      Object.assign(el.style, { left: b.x * 16 + "px", top: b.y * 16 + "px" });
      el.innerHTML = '<i class="pa-ring"></i><i class="pa-star"></i>';
      map.appendChild(el);
      const timing = { duration: dur, delay: b.at, fill: "none" };
      anims.push(el.animate([{ visibility: "visible" }, { visibility: "visible" }], timing));
      anims.push(el.firstChild.animate([
        { transform: "scale(3.2)", opacity: 0 }, { transform: "scale(2)", opacity: 1, offset: 0.25 },
        { transform: "scale(0.9)", opacity: 1, offset: 0.55 }, { transform: "scale(0.5)", opacity: 0 },
      ], timing));
      anims.push(el.lastChild.animate([
        { transform: "scale(0) rotate(0deg)", opacity: 0 }, { transform: "scale(0) rotate(0deg)", opacity: 0, offset: 0.45 },
        { transform: "scale(1.6) rotate(45deg)", opacity: 1, offset: 0.7 }, { transform: "scale(2.4) rotate(90deg)", opacity: 0 },
      ], timing));
    }
    track(el, anims, b.at + dur);
  }

  // One missile: AWBW's crosshair on the target, the missile, ring and blast, and the shake.
  function playStrike(map, k) {
    const cx = k.x * 16 + 8, cy = k.y * 16 + 8, ringAt = k.at - BLAST_AT_F * FRAME_MS;
    const add = (parent, cls, style) => { const el = document.createElement("div"); el.className = cls; Object.assign(el.style, style); parent.appendChild(el); return el; };
    const show = [{ visibility: "visible" }, { visibility: "visible" }];

    const icon = document.querySelector(".target-icon");
    if (icon && icon.src) {
      const el = document.createElement("img");
      el.className = "pa-target"; el.src = icon.src;
      Object.assign(el.style, { left: k.x * 16 - 5 + "px", top: k.y * 16 - 7 + "px" }); // AWBW's own offset for it
      map.appendChild(el);
      track(el, [el.animate(show, { duration: ringAt - k.from, delay: k.from })], ringAt);
    }

    // It comes in from the top of the board at the earliest; the board-sized box cuts off what is above it.
    const n = Math.max(1, Math.min(FALL_MAX_F, Math.ceil(cy / FALL_PX))), fallMs = (n + FALL_HOLD_F) * FRAME_MS;
    const sky = add(map, "pa-sky", { width: P.maxX * 16 + "px", height: P.maxY * 16 + "px" });
    const m = add(sky, "pa-missile" + (assets.urls.missile ? "" : " pa-missile-ph"), { left: cx - 8 + "px", top: cy - 32 + "px" });
    const timing = { duration: fallMs, delay: ringAt - fallMs };
    const anims = [m.animate([
      { visibility: "visible", transform: `translateY(${-n * FALL_PX}px)`, easing: `steps(${n}, end)` },
      { visibility: "visible", transform: "translateY(0px)", offset: n / (n + FALL_HOLD_F) }, { visibility: "visible", transform: "translateY(0px)" }], timing)];
    if (assets.urls.missile) {
      m.style.backgroundImage = `url("${assets.urls.missile}")`;
      anims.push(m.animate([{ backgroundPosition: "0px 0px" }, { backgroundPosition: "-32px 0px" }],
        { duration: 4 * FRAME_MS, delay: timing.delay, iterations: fallMs / (4 * FRAME_MS), easing: "steps(2, end)" }));
    }
    track(sky, anims, ringAt);

    const f = STRIKE_SHEETS.missile_blast, dur = f.frames * FRAME_MS;
    if (assets.urls.missile_blast) {
      const el = add(map, "pa-burst", { left: cx - f.frame_w / 2 + "px", top: cy - f.frame_h / 2 + "px", width: f.frame_w + "px", height: f.frame_h + "px", backgroundImage: `url("${assets.urls.missile_blast}")` });
      track(el, [el.animate([{ visibility: "visible", backgroundPosition: "0px 0px" }, { visibility: "visible", backgroundPosition: `${-f.frame_w * f.frames}px 0px` }],
        { duration: dur, delay: ringAt, easing: `steps(${f.frames}, end)` })], ringAt + dur);
    } else {
      const el = add(map, "pa-blast-ph", { left: cx - 40 + "px", top: cy - 40 + "px" }), blastMs = dur - BLAST_AT_F * FRAME_MS;
      track(el, [el.animate([{ visibility: "visible", transform: "scale(0.1)", opacity: 1 }, { visibility: "visible", transform: "scale(1)", opacity: 1, offset: 0.35 },
        { visibility: "visible", transform: "scale(1.05)", opacity: 0 }], { duration: blastMs, delay: k.at })], k.at + blastMs);
    }

    const board = document.getElementById("gamemap-container");
    if (settings.shake && board && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
      const at = k.at + STRIKE_BOOM_F * FRAME_MS, ms = SHAKE.length * 2 * FRAME_MS;
      const steps = [...SHAKE, [0, 0]].map(([x, y]) => ({ transform: `translate(${x}px, ${y}px)`, easing: "steps(1, end)" }));
      track(null, [board.animate(steps, { duration: ms, delay: at })], at + ms);
    }
  }

  // AWBW applies damage and healing as the power arrives. Only the look of it is held back, until the unit's burst starts (as in
  // AW2) or the missile's blast: the HP number, Drake's low fuel icon, Von Bolt's greyed sprite and stun icon. The game's own data
  // is never touched. Anything else that happens (another action, a replay step, a cancel) shows it at once.
  let heldDamage = null; // { units: Map(id → { span, x, y, fields: [{ el, prop, held, real }] }), timers }
  const hpLook = (span) => { const hp = span.querySelector(".unit-ricon"), sp = span.querySelector(".sprite"); return { hp, sp, lowFuel: !!span.querySelector(".unit-ricon-anifuel"), src: hp && hp.src, display: hp && hp.style.display, spSrc: sp && sp.src }; };
  function lookBefore(res) { // just before AWBW handles the power
    const looks = new Map();
    const { hpLoss, hpGain } = res.hpChange || {};
    const ids = replacedUnits(res).filter((r) => r.units_hit_points != null || r.units_moved === -1).map((r) => r.units_id);
    for (const p of [...((hpLoss && hpLoss.players) || []), ...(hpGain ? [powerPid(res)] : [])]) ids.push(...unitsOf(p).map((u) => u.units_id));
    for (const id of ids) { const span = unitSpan(id); if (span) looks.set(String(id), hpLook(span)); }
    return looks;
  }
  function holdDamage(plan, looks) {
    releaseDamage();
    if (!(plan.strikes.length || plan.bursts.length) || !looks || !looks.size) return;
    const held = heldDamage = { units: new Map(), timers: [] };
    for (const [id, was] of looks) {
      const span = unitSpan(id), u = (P.unitsInfo || {})[id];
      if (!span || !u) continue;
      const fields = [], hold = (o, prop, value) => { if (o && o[prop] !== value) { const real = o[prop]; o[prop] = value; fields.push({ o, prop, real, held: o[prop] }); } };
      if (was.hp && was.hp.isConnected) { if (was.src) hold(was.hp, "src", was.src); hold(was.hp.style, "display", was.display); }
      if (plan.strikes.length && was.sp && was.sp.isConnected && was.spSrc) hold(was.sp, "src", was.spSrc);
      const stun = span.querySelector(".stun-icon");
      if (stun) hold(stun.style, "visibility", "hidden");
      const fuel = !was.lowFuel && span.querySelector(".unit-ricon-anifuel");
      if (fuel) hold(fuel.style, "visibility", "hidden");
      if (fields.length) held.units.set(id, { ...tileOf(u, span), fields });
    }
  }
  function releaseDamage(id) { // one unit, or everything
    if (!heldDamage) return;
    for (const [k, u] of [...heldDamage.units]) {
      if (id !== undefined && k !== id) continue;
      for (const f of u.fields) if (f.o[f.prop] === f.held) f.o[f.prop] = f.real; // unless AWBW changed it meanwhile
      heldDamage.units.delete(k);
    }
    if (!heldDamage.units.size) { heldDamage.timers.forEach(clearTimeout); heldDamage = null; }
  }
  function scheduleDamage({ bursts, strikes }) { // each unit as its burst starts, or as the last missile that reaches it hits
    if (!heldDamage) return;
    for (const [id, u] of heldDamage.units) {
      const b = bursts.find((x) => String(x.id) === id) || bursts[bursts.length - 1];
      const k = strikes.filter((s) => Math.abs(s.x - u.x) + Math.abs(s.y - u.y) <= STRIKE_RADIUS).pop() || strikes[strikes.length - 1];
      heldDamage.timers.push(setTimeout(() => releaseDamage(id), k ? k.at + STRIKE_BOOM_F * FRAME_MS : b.at));
    }
  }

  function playOverlay(map, o) {
    const def = OVERLAYS[o.name];
    if (!def) return;
    // at 2x the fades skip every other frame; the scrolling keeps its speed
    const [fadeIn, fadeOut] = [OVERLAY_IN, OVERLAY_OUT].map((c) => c.filter((v, i) => (i + 1) % o.speed === 0));
    const holdF = Math.max(0, Math.round((o.fadeOutAt - o.at) / FRAME_MS) - fadeIn.length);
    const curve = [...fadeIn, ...Array(holdF).fill(10), ...fadeOut];
    const n = curve.length, dur = n * FRAME_MS;
    const el = document.createElement("div");
    el.className = "pa-overlay";
    el.dataset.overlay = o.name;
    const w = P.maxX, h = P.maxY;
    if (Number.isFinite(w) && Number.isFinite(h)) Object.assign(el.style, { right: "auto", bottom: "auto", width: w * 16 + "px", height: h * 16 + "px" });
    const url = assets.urls[o.name];
    if (url) {
      el.style.backgroundImage = `url("${url}")`;
    } else {
      // placeholder: the overlay's base colour with diagonal streaks (no game art)
      el.style.backgroundColor = def.colour;
      // 45° stripes in a square tile repeat seamlessly while the background drifts
      el.style.backgroundImage = `linear-gradient(45deg, transparent 0 44%, ${def.streak} 44% 50%, transparent 50% 94%, ${def.streak} 94% 100%)`;
      el.style.backgroundSize = "32px 32px";
    }
    map.appendChild(el);
    const frames = curve.map((v, i) => ({ opacity: v / 16, offset: i / n, easing: "steps(1, end)" }));
    frames.push({ opacity: 0, offset: 1 });
    const fade = el.animate(frames, { duration: dur, delay: o.at, fill: "none" });
    const drift = el.animate(
      [{ visibility: "visible", backgroundPosition: "0px 0px" }, { visibility: "visible", backgroundPosition: `${OVERLAY_DX * n}px ${OVERLAY_DY * n}px` }],
      { duration: dur, delay: o.at, easing: `steps(${n}, end)`, fill: "none" });
    track(el, [fade, drift], o.at + dur);
  }

  function playFlash(map, name, at) {
    const curve = FLASHES[name];
    if (!curve) return;
    const el = document.createElement("div");
    el.className = "pa-flash";
    el.dataset.flash = name;
    const w = P.maxX, h = P.maxY;
    if (Number.isFinite(w) && Number.isFinite(h)) Object.assign(el.style, { right: "auto", bottom: "auto", width: w * 16 + "px", height: h * 16 + "px" });
    map.appendChild(el);
    const n = curve.length;
    const frames = curve.map((v, i) => ({ opacity: v / 16, offset: i / n, easing: "steps(1, end)" }));
    frames.push({ opacity: curve[n - 1] / 16, offset: 1 });
    const a = el.animate(frames, { duration: n * FRAME_MS, delay: at, fill: "none" });
    track(el, [a], at + n * FRAME_MS);
  }

  function play(plan, debugPulseMs) {
    const map = gamemapEl();
    if (!plan || !map) return;
    if (settings.cancelOnNewPower) cancelAll();
    ensureStyle();
    dbg("play", plan);
    for (const b of plan.bursts) playBurst(map, b, plan.family, plan.kind);
    for (const k of plan.strikes) playStrike(map, k);
    if (settings.flashes) for (const f of plan.flashes) playFlash(map, f.name, f.at);
    if (settings.overlays && plan.overlay) playOverlay(map, plan.overlay);
    playSounds(planSounds(plan)).catch((e) => console.warn(LOG, "sound failed", e));
    const now = performance.now();
    pulse.startAt[plan.pid] = now + plan.pulseAt;
    if (debugPulseMs) pulse.forcedUntil[plan.pid] = now + plan.pulseAt + debugPulseMs;
    reconcilePulse();
  }

  // ---------------------------------------------------------------------------
  // Power banner (AW2's CO artwork sequence; PLAN.md section 3i). Everything is a function of the GBA frame number, drawn on
  // one 240x160 canvas. The timing depends only on the length of the power's name (checked against all 37 captures).
  // ---------------------------------------------------------------------------
  const SCREEN_W = 240, SCREEN_H = 160;
  const BANNER_BLUE = "rgb(49,99,148)";
  const NARROW = "il";                                             // 8 px wide; every other letter is 15
  const POP = [128, 144, 163, 184, 204, 224, 240, 252];            // COP letters: size = 256/v (2x → 1x)
  // Portrait x (rests at 104)
  const COP_IN = [232, 227, 223, 218, 214, 210, 206, 202, 198, 194, 190, 186, 183, 179, 176, 172, 169, 166, 162, 159, 156, 154, 151,
    148, 145, 143, 140, 138, 136, 133, 131, 129, 127, 125, 123, 122, 120, 118, 117, 115, 114, 113, 112, 110, 109, 108, 108, 107, 106,
    106, 105, 105];
  const COP_OUT = [104, 104, 104, 104, 103, 103, 102, 101, 100, 98, 97, 95, 93, 92, 89, 87, 85, 82, 80, 77, 74, 71, 67, 64, 60, 57, 53,
    49, 44, 40, 36, 31, 26, 21, 16, 11, 5, 0, -6, -12, -18, -24, -31, -37, -44, -50, -57, -65, -72, -79, -87, -95, -102, -110, -119,
    -127];
  const SCOP_IN = [-8, -3, 2, 6, 10, 15, 19, 23, 27, 31, 34, 38, 41, 45, 48, 52, 55, 58, 61, 64, 66, 69, 72, 74, 76, 79, 81, 83, 85, 87, 89, 90,
    92, 94, 95, 96, 97, 99, 100, 101, 101, 102, 103, 103];
  // "SUPER POWER" wipe: x of the top half (the bottom half mirrors it). It wraps from frame 30 on.
  const WIPE = [-256, -251, -246, -239, -234, -228, -220, -214, -207, -199, -192, -185, -176, -169, -161, -151, -143, -134, -124, -115, -106, -95,
    -86, -76, -64, -54, -43, -31, -20, -9, 4, 15, 27, 41, 53, 66, 80, 93, 106, 121, 134, 148, 164, 178, 193, 209, 224, 239, 256,
    0, -2, -4, -6, -8, -6, -4, -2, 0, -2, -4, -2, 0, -2, 0];
  // SCOP letters fly right to left, down, left to right, up, in turn; each leaves a copy at its place as it passes.
  const FLY = [[240, 232, 220, 206, 190, 171, 149, 126, 99, 70, 39, 5], [-32, -26, -18, -8, 3, 16, 32, 48, 67, 88, 110, 134],
    [-32, -10, 13, 36, 58, 81, 104, 126, 149, 172, 194, 217], [160, 144, 128, 112, 96, 80, 64, 48, 32, 16, 0, -16]];
  const SCATTER = [1, 3, 6, 9, 13, 18, 24, 30, 37, 45, 54, 63, 73, 84, 96], SCATTER_DIR = [[1, 1], [-1, -1], [-1, 1], [1, -1]];
  const BAR = [8, 8, 16, 32, 40, 56, 72, 88, 112, 128, 152, 176, 208, 240];
  // Heat haze: the fire picture is shifted per row by up to 2 px, a 256-row wave that climbs 2 rows per frame.
  // [first row of the wave, x, y] (solved from the screenshots without a single mismatch)
  const HAZE = [[0, -1, -1], [19, -1, -2], [27, -2, -2], [96, -1, -2], [104, -1, -1], [125, 0, 0], [147, 0, 1], [155, 1, 1], [189, 1, 2],
    [190, 1, 1], [224, 0, 1], [232, 0, 0], [254, -1, -1]];
  const FIRE_START = 102;

  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  function bannerLayout(text, kind) {
    const chars = [...text], xs = [];
    let x = 0;
    for (const c of chars) { xs.push(x); x += NARROW.includes(c) ? 8 : 15; }
    const x0 = kind === "S" ? Math.floor(SCREEN_W / 2 - x / 2) : 8;
    return chars.map((c, i) => ({ c, x: xs[i] + x0 }));
  }

  function bannerTimeline(text, kind) {
    const n = [...text].length;
    if (kind === "S") {
      const exit = Math.max(206 + 8 * (n - 1) + 105, 383);
      return { exit, bar: exit - 80, whiteOut: exit + 46, reveal: exit + 71, total: exit + 78 };
    }
    const exit = Math.max(290 - 12 * n, 74 + 4 * n);
    const fade = exit + 4 * (n - 1) + 13;
    return { exit, fade, total: fade + 30 };
  }

  // ctx: 240x160 2D context. b = { text, kind: "Y"|"S", art }. Returns how opaque the letterbox bars are (0–1).
  function drawBanner(ctx, f, b) {
    const S = b.kind === "S", art = b.art, L = b.letters || (b.letters = bannerLayout(b.text, b.kind)), T = b.time || (b.time = bannerTimeline(b.text, b.kind));
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, SCREEN_W, SCREEN_H);

    const white = (level) => { if (level > 0) { ctx.globalAlpha = level / 16; ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, SCREEN_W, SCREEN_H); ctx.globalAlpha = 1; } };
    const lines = (ofs, alpha) => {
      ctx.globalAlpha = alpha;
      if (art.lines) for (let x = -(ofs % 256); x < SCREEN_W; x += 256) ctx.drawImage(art.lines, x, 0);
      else { ctx.fillStyle = "#f82800"; ctx.fillRect(0, 0, SCREEN_W, SCREEN_H); }
      ctx.globalAlpha = 1;
    };
    const portrait = (x, alpha) => {
      ctx.globalAlpha = alpha;
      if (art.portrait) {
        const pad = (art.portrait.width - 128) / 2;                // Dual Strike's are 144 wide: move them a bit further, so they clear the edges too
        ctx.drawImage(art.portrait, pad ? Math.round(104 - pad + (x - 104) * 17 / 16) : x, 0);
      }
      else {                                                       // placeholder: a plain bust
        ctx.fillStyle = "#555"; ctx.strokeStyle = "#111"; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.moveTo(x + 14, 161); ctx.lineTo(x + 24, 92); ctx.lineTo(x + 104, 92); ctx.lineTo(x + 114, 161); ctx.fill(); ctx.stroke();
        ctx.beginPath(); ctx.arc(x + 64, 50, 32, 0, 7); ctx.fill(); ctx.stroke();
        ctx.fillStyle = "#ddd"; ctx.font = "bold 36px sans-serif"; ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.fillText("?", x + 64, 52);
      }
      ctx.globalAlpha = 1;
    };
    const glyph = (c, x, y, scale = 1) => {
      if (c === " ") return;
      const w = 16 * scale, h = 32 * scale, X = x + 8 - w / 2, Y = y + 16 - h / 2;
      const cell = art.font && fontCell(c);
      if (cell) { ctx.drawImage(art.font, cell.x, cell.y, 16, 32, X - cell.inset * scale, Y, w, h); return; }
      ctx.save();                                                  // placeholder letter
      ctx.translate(x + 8, y + 16); ctx.scale(scale, scale);
      ctx.font = "bold 20px monospace"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
      ctx.lineJoin = "round"; ctx.lineWidth = 5; ctx.strokeStyle = BANNER_BLUE; ctx.fillStyle = "#fff";
      ctx.strokeText(c, 0, 1); ctx.fillText(c, 0, 1);
      ctx.restore();
    };

    if (!S) {
      const alpha = f < T.fade ? clamp((f + 1) >> 1, 0, 16) : clamp(15 - ((f - T.fade) >> 1), 0, 16);
      lines(24 * (f + (f < 63 ? 1 : 0)), alpha / 16);                // AW2 drops a frame as it loads the letters
      if (f >= 64) {
        const out = f - T.exit;
        const x = out >= 0 ? COP_OUT[out] : f - 64 < COP_IN.length ? COP_IN[f - 64] : 104;
        if (x !== undefined) portrait(x, 1);
      }
      L.forEach((l, k) => {
        const tin = f - 64 - 4 * k, tout = f - T.exit - 4 * k;
        if (tin < 0 || tout > 7) return;
        glyph(l.c, l.x, 64, tin < 8 ? 256 / POP[tin] : tout >= 1 ? 256 / POP[8 - tout] : 1);
      });
      return alpha / 16;
    }

    if (f < FIRE_START) {                                          // the wipe, over the map
      const x = WIPE[Math.min(f, WIPE.length - 1)];
      const half = (img, y, X, colour) => {
        for (const d of f < 30 ? [0] : [-256, 0, 256]) {
          if (img) ctx.drawImage(img, X + d, y);
          else { ctx.fillStyle = colour; ctx.fillRect(X + d, y, 256, 64); }
        }
      };
      half(art.super, 16, x, "#fff"); half(art.power, 80, -x, "#fff");
      const level = f < 66 ? 0 : clamp(((f - 66) >> 1) + 1, 0, 16);
      white(level);
      return level / 16;
    }
    if (f >= T.reveal) {                                           // white fades off the map
      const level = clamp(14 - 2 * (f - T.reveal), 0, 16);
      white(level);
      return level / 16;
    }

    if (art.fire) {
      for (let i = 0; i < HAZE.length; i++) {
        const [row, dx, dy] = HAZE[i], n = (i + 1 < HAZE.length ? HAZE[i + 1][0] : 256) - row;
        for (let y = ((row - 2 * f - 176) % 256 + 256) % 256 - 256; y < SCREEN_H; y += 256) {
          if (y + n <= 0) continue;
          ctx.save();
          ctx.beginPath(); ctx.rect(0, y, SCREEN_W, n); ctx.clip();
          for (const X of [-dx - 256, -dx, 256 - dx]) for (const Y of [-dy - 256, -dy]) ctx.drawImage(art.fire, X, Y);
          ctx.restore();
        }
      }
    } else { ctx.fillStyle = "#e07000"; ctx.fillRect(0, 0, SCREEN_W, SCREEN_H); }
    if (f >= 191) lines(24 * (f - 190), clamp(((f - 191) >> 3) + 1, 0, 8) / 16);
    if (f >= 142) portrait(f - 142 < SCOP_IN.length ? SCOP_IN[f - 142] : 104, clamp(Math.floor((f - 142) / 3), 0, 16) / 16);

    ctx.fillStyle = BANNER_BLUE;
    const bin = f - T.bar, bout = f - T.exit;
    if (bin >= 0 && bout <= BAR.length) {
      if (bout < 1) { const w = BAR[Math.min(bin, BAR.length - 1)]; ctx.fillRect(SCREEN_W - w, 64, w, 8); ctx.fillRect(0, 88, w, 8); }
      else { const w = SCREEN_W - BAR[bout - 1]; ctx.fillRect(0, 64, w, 8); ctx.fillRect(SCREEN_W - w, 88, w, 8); }
    }
    L.forEach((l, k) => {
      if (bout >= 0) {
        const d = SCATTER[bout], [sx, sy] = SCATTER_DIR[k % 4];
        if (d !== undefined) glyph(l.c, l.x + sx * d, 64 + sy * d);
        return;
      }
      const t = f - 206 - 8 * k, dir = k % 4;
      if (t < 0) return;
      const p = FLY[dir][t], home = dir % 2 ? 64 : l.x;
      if (p === undefined || (dir === 0 || dir === 3 ? p < home : p > home)) glyph(l.c, l.x, 64);
      if (p !== undefined) glyph(l.c, dir % 2 ? l.x : p, dir % 2 ? p : 64);
    });
    white(f < 140 ? clamp(15 - ((f - 110) >> 1), 0, 16) : clamp(f - T.whiteOut, 0, 16));
    return 1;
  }

  // The banner on screen: { el, raf, timer, rest, box, startedAt, pid }. rest() starts the power's own effects.
  let banner = null, bannerFinishing = false;

  function bannerWanted(kind) {
    if (settings.banner === "off" || !settings.enabled || !bannerArtOk(kind) || !gamemapEl()) return false;
    return settings.bannerWhen === "always" || replayOpen() || (settings.bannerWhen === "notlive" && !isLiveGame());
  }

  // Live games are played in one sitting, on a clock of minutes. The game info menu gives the timer's settings, e.g. "5m + 2m/turn"
  // (live) or "10d + 2d/turn". The running clock wouldn't do: it shrinks in slow games too. Titles only decide if there is no timer.
  function isLiveTimer(text) { // null = not understood
    const m = /^\s*([^+]*\d[^+]*?)\s*(?:\+\s*(.*?))?\s*(?:\/\s*turn)?\s*$/i.exec(text || "");
    const minutes = (s) => { let t = null; for (const [, n, u] of String(s || "").matchAll(/(\d+(?:\.\d+)?)\s*([dhms])/gi)) t += n * { d: 1440, h: 60, m: 1, s: 1 / 60 }[u.toLowerCase()]; return t; };
    const bank = m && minutes(m[1]);
    return bank === null ? null : bank < 1440 && (minutes(m[2]) || 0) < 60;
  }
  function isLiveGame() {
    const label = [...document.querySelectorAll("td")].find((td) => td.textContent.trim() === "Game Timer:");
    const live = isLiveTimer(label && label.nextElementSibling && label.nextElementSibling.textContent);
    if (live !== null) return live;
    const title = document.querySelector(".game-header-header");
    return /live (league|queue)/i.test(title ? title.textContent : "");
  }

  // AWBW's event box stays "open" but hidden while the banner plays, so later events (next turn, game over) wait in its queue.
  const callAwbw = (name) => { try { if (typeof window[name] === "function") window[name](); } catch (e) { console.warn(LOG, name, e); } };
  function holdEventBox(res) {
    if (!P.eventBoxOpen) return null;
    const el = document.querySelector(".event-screen"), q = P.eventQueue;
    if (!el) return null;
    // Another event was still showing: the power's own box is waiting in the queue, and the banner replaces it.
    const mine = q && q.findIndex((ev) => ev && res && ev.co === res.coName && String(ev.text).endsWith(` activated ${res.coName}'s ${res.powerName}!`));
    if (mine >= 0 && q) q.splice(mine, 1);
    clearTimeout(P.eventBoxTimer);
    el.classList.add("pa-event-held");
    return { el, own: !(mine >= 0), at: performance.now() };
  }
  // reveal: the banner was cut off almost at once, so let AWBW's box say what happened after all
  function releaseEventBox(box, reveal) {
    if (!box) return;
    box.el.classList.remove("pa-event-held");
    if (!P.eventBoxOpen) return;                       // AWBW closed it itself (replay step)
    if (!reveal || !box.own) { callAwbw("closeEventScreen"); return; }
    const timer = setTimeout(() => callAwbw("closeEventScreen"), Math.max(0, 5000 - (performance.now() - box.at)));
    try { eventScreenCloseTimer = timer; } catch (e) { dbg("event box timer not replaced", e); } // so AWBW's own click handler clears it
  }

  // Ends the banner. next: start the power's effects now (finished, skipped, or another action came in); otherwise drop them.
  function endBanner(next, why) {
    const b = banner;
    if (!b) return;
    banner = null;
    cancelAnimationFrame(b.raf);
    clearTimeout(b.timer);
    b.el.remove();
    dbg("banner ends:", why);
    releaseEventBox(b.box, why === "action" && performance.now() - b.startedAt < 1000);
    bannerFinishing = why === "finished";
    if (!bannerFinishing) stopSounds();
    if (next) { try { b.rest(); } catch (e) { console.error(LOG, e); } bannerFinishing = false; } else pulse.startAt[b.pid] = 0;
  }

  function playBanner({ pid, kind, co, text, res, rest, still }) {
    endBanner(false, "replaced");
    ensureStyle();
    const map = gamemapEl(), mapW = P.maxX * 16, mapH = P.maxY * 16, full = settings.banner === "full";
    const fit = Math.min(mapW / SCREEN_W, mapH / SCREEN_H), scale = full ? fit : Math.min(1, fit);
    let w = SCREEN_W * scale, h = SCREEN_H * scale;
    const el = document.createElement("div");
    el.className = "pa-banner" + (full ? " pa-banner-full" : "");
    Object.assign(el.style, { width: mapW + "px", height: mapH + "px" });
    map.appendChild(el);
    let left = (mapW - w) / 2, top = (mapH - h) / 2;
    if (full) { // whole pixels, or a sliver of map can show between the art and the bars
      left = Math.round(left); top = Math.round(top);
      w = mapW - 2 * left; h = mapH - 2 * top;
    } else { // centre it on the part of the board that is in view, as far as the board allows
      const r = el.getBoundingClientRect(), c = map.parentElement.getBoundingClientRect(), k = r.width / mapW || 1;
      const mid = (a, b, lo, hi, size, len) => { const x0 = Math.max(a, lo, 0), x1 = Math.min(b, hi); return x1 > x0 ? clamp(((x0 + x1) / 2 - a) / k - size / 2, 0, len - size) : (len - size) / 2; };
      left = Math.round(mid(r.left, r.right, c.left, Math.min(c.right, window.innerWidth), w, mapW));
      top = Math.round(mid(r.top, r.bottom, c.top, Math.min(c.bottom, window.innerHeight), h, mapH));
    }
    const canvas = document.createElement("canvas");
    canvas.width = SCREEN_W; canvas.height = SCREEN_H;
    canvas.title = "Click to skip";
    Object.assign(canvas.style, { left: left + "px", top: top + "px", width: w + "px", height: h + "px" });
    const bars = [];
    if (full) {
      for (const [x, y, bw, bh] of left > top ? [[0, 0, left, mapH], [left + w, 0, left, mapH]] : [[0, 0, mapW, top], [0, top + h, mapW, top]]) {
        const d = document.createElement("div");
        d.className = "pa-banner-bar";
        Object.assign(d.style, { left: x + "px", top: y + "px", width: bw + "px", height: bh + "px" });
        el.appendChild(d); bars.push(d);
      }
    }
    el.appendChild(canvas);
    // a click skips the banner and must not reach the map underneath
    for (const type of ["mousedown", "mouseup", "pointerdown", "pointerup", "touchstart", "touchend", "contextmenu"]) el.addEventListener(type, (e) => e.stopPropagation());
    el.addEventListener("click", (e) => { e.stopPropagation(); endBanner(true, "click"); });

    const ctx = canvas.getContext("2d");
    const art = { ...bannerArt.images, font: bannerArt.font, portrait: bannerArt.portraits[portraitKey(co)] };
    const b = { text, kind, art }, speed = animSpeed(), totalMs = bannerTimeline(text, kind).total * FRAME_MS / speed;
    const show = (f) => { const o = drawBanner(ctx, f, b); for (const d of bars) d.style.opacity = o; if (full) el.style.background = o === 1 ? "#000" : ""; }; // black behind the seams: a zoomed map can still open them
    const now = performance.now(), me = banner = { el, raf: 0, timer: 0, rest, box: holdEventBox(res), startedAt: now, pid };
    pulse.startAt[pid] = Infinity;                       // the outline pulse waits for the effects
    reconcilePulse();
    if (still !== undefined) { show(still); return; }  // one frame, for tests
    playSounds(planBannerSounds(co, kind, text, speed)).catch((e) => console.warn(LOG, "sound failed", e));
    let last = -1;
    const tick = () => {
      if (banner !== me) return;
      const f = Math.max(0, Math.floor((performance.now() - now) * speed / FRAME_MS));
      if (f !== last) { show(f); last = f; }
      me.raf = requestAnimationFrame(tick);
    };
    tick();
    me.timer = setTimeout(() => { if (banner === me) endBanner(true, "finished"); }, totalMs); // also fires in a hidden tab
  }

  // ---------------------------------------------------------------------------
  // Outline pulse. One shared SVG filter: opaque near-black pixels (the outlines) get a grey
  // overlay whose level follows PULSE_WAVE on a global clock, so every unit is in phase.
  // A unit pulses while its player's power is on (playersInfo[pid].players_co_power_on = Y/S).
  // ---------------------------------------------------------------------------
  const pulse = { startAt: {}, forcedUntil: {}, raf: 0, level: -1, flood: null };

  function ensurePulseFilter() {
    if (pulse.flood && pulse.flood.isConnected) return;
    const k = (127.5 / Math.max(1, settings.pulseDarkThreshold)).toFixed(3);
    const holder = document.createElement("div");
    holder.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="0" height="0" style="position:absolute;width:0;height:0" aria-hidden="true">
      <filter id="pa-pulse-filter" color-interpolation-filters="sRGB" x="0" y="0" width="100%" height="100%">
        <feColorMatrix in="SourceGraphic" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  -${k} -${k} -${k} 0 1" result="dark"/>
        <feComponentTransfer in="dark" result="darkBin"><feFuncA type="discrete" tableValues="0 1"/></feComponentTransfer>
        <feComposite in="darkBin" in2="SourceAlpha" operator="in" result="mask"/>
        <feFlood flood-color="rgb(0,0,0)" result="grey"/>
        <feComposite in="grey" in2="mask" operator="in" result="outline"/>
        <feMerge><feMergeNode in="SourceGraphic"/><feMergeNode in="outline"/></feMerge>
      </filter></svg>`;
    document.body.appendChild(holder.firstElementChild);
    pulse.flood = document.querySelector("#pa-pulse-filter feFlood");
    pulse.level = -1;
  }

  function pulseTick() {
    const lv = PULSE_WAVE[Math.floor(performance.now() / FRAME_MS) % PULSE_WAVE.length];
    if (lv !== pulse.level && pulse.flood) {
      pulse.level = lv;
      const v = gba8(lv);
      pulse.flood.setAttribute("flood-color", `rgb(${v},${v},${v})`);
    }
    pulse.raf = requestAnimationFrame(pulseTick);
  }

  function reconcilePulse() {
    const now = performance.now();
    const want = new Set();
    if (settings.enabled && settings.pulse) {
      const pi = P.playersInfo || {};
      for (const pid of Object.keys(pi)) {
        const on = pi[pid] && pi[pid].players_co_power_on;
        const active = on === "Y" || on === "S" || (pulse.forcedUntil[pid] || 0) > now;
        if (!active) { delete pulse.startAt[pid]; delete pulse.forcedUntil[pid]; continue; }
        if ((pulse.startAt[pid] || 0) > now) continue; // not yet (bursts still sweeping)
        for (const u of unitsOf(pid)) want.add(String(u.units_id));
      }
    }
    // Waited (greyed-out) units don't pulse in AW2. AWBW shows them with a "gs_" sprite.
    const isGreyed = (sp) => { const img = sp.querySelector(".sprite"); return !!img && /(^|\/)gs_/.test(img.getAttribute("src") || ""); };
    document.querySelectorAll("#gamemap .pa-pulse").forEach((el) => {
      if (!want.has(el.getAttribute("data-unit-id")) || isGreyed(el)) el.classList.remove("pa-pulse");
    });
    if (want.size) {
      ensureStyle();
      ensurePulseFilter();
      for (const id of want) {
        const sp = unitSpan(id);
        if (sp && !sp.classList.contains("pa-pulse") && !isGreyed(sp)) sp.classList.add("pa-pulse");
      }
      if (!pulse.raf) pulse.raf = requestAnimationFrame(pulseTick);
    } else if (pulse.raf) {
      cancelAnimationFrame(pulse.raf);
      pulse.raf = 0;
    }
  }

  // ---------------------------------------------------------------------------
  // Hook
  // ---------------------------------------------------------------------------
  // Why a power would not animate (null = it will). Shared by onPower and the weather deferral.
  function skipReason(res) {
    const pid = powerPid(res), kind = res.coPower === "S" ? "S" : "Y";
    if (!settings.enabled) return "script disabled in settings";
    if (document.hidden) return "tab hidden";
    if (settings.respectAnimationSetting) {
      const aao = P.areAnimationsOn;
      try {
        if (typeof aao === "function" && !aao(pid)) {
          return `AWBW animations are off (areAnimationsOn(${pid}) = false; gameAnims=${P.gameAnims}, replayAnims=${P.replayAnims}, freezeGame=${P.freezeGame}). Untick "Follow AWBW's animation setting" to override.`;
        }
      } catch (e) { dbg("areAnimationsOn threw", e); }
    }
    if (!(RULES[res.coName] && RULES[res.coName][kind])) return `no rule for CO "${res.coName}" ${kind}: nothing plays`;
    return null;
  }

  function onPower(res, snap) {
    if (!res) { dbg("Power with no data"); return; }
    const pid = powerPid(res), kind = res.coPower === "S" ? "S" : "Y";
    dbg(`Power action: CO "${res.coName}" ${res.coPower} "${res.powerName}", player ${pid}, replay ${replayOpen()}`, { keys: Object.keys(res) });
    const why = skipReason(res);
    if (why) { dbg("skip: " + why); return; }
    const plan = buildPlan(pid, kind, res.coName, res, snap);
    api.last = { res, plan };
    if (plan) dbg(`play: ${plan.bursts.length} bursts (${plan.family || "none"}), ${plan.strikes.length} missiles, flashes [${plan.flashes.map((f) => f.name)}], pulse in ${Math.round(plan.pulseAt)} ms, art ${assets.urls[plan.family] ? "sheet" : "placeholder"}`);
    if (!plan) return;
    const d = deferredWeather.get(res), meteor = heldMeteor;
    heldMeteor = null;
    const start = () => {
      if (pendingWeather && pendingWeather.banner) pendingWeather = null;
      if (meteor && meteor.run) meteor.run();
      const damage = heldDamage; // play() starts by cancelling whatever is running: not this
      heldDamage = null;
      play(plan);
      heldDamage = damage;
      scheduleDamage(plan);
      // AW2 changes the weather at the peak of the weather flash; AWBW's own change was held back (see deferWeather)
      if (d) {
        const wf = settings.flashes && plan.flashes.find((f) => f.name === "weather");
        scheduleWeather(d.code, wf ? wf.at + WEATHER_PEAK_F * FRAME_MS : 0);
      }
    };
    if (d) d.scheduled = true;
    if (!bannerWanted(kind)) { holdDamage(plan, snap && snap.looks); start(); return; }
    if (settings.cancelOnNewPower) cancelAll();
    holdDamage(plan, snap && snap.looks);
    if (d) pendingWeather = { code: d.code, banner: true }; // applied at once if the banner is cancelled
    playBanner({ pid, kind, co: res.coName, text: bannerText(res.coName, kind, res.powerName), res, rest: start });
  }
  const bannerText = (co, kind, name) => String(name || (POWER_NAMES[co] || [])[kind === "S" ? 1 : 0] || co).slice(0, 16);

  // AWBW animates Sturm's meteor itself, as soon as the power arrives. With a banner it has to wait too: while AWBW handles the
  // power, its animation function is swapped for one that only remembers the call.
  let heldMeteor = null; // { run, restore }
  function holdMeteor(res) {
    const pa = P.powerAnimations, orig = pa && pa[res.coName], kind = res.coPower === "S" ? "S" : "Y";
    if (typeof orig !== "function" || !bannerWanted(kind) || skipReason(res)) return;
    const h = heldMeteor = { run: null, restore: () => { if (pa[res.coName] === stub) pa[res.coName] = orig; } };
    const stub = function () { const args = arguments; h.run = () => { try { orig.apply(null, args); } catch (e) { console.warn(LOG, e); } }; };
    pa[res.coName] = stub;
  }

  // ---------------------------------------------------------------------------
  // Weather timing. AWBW's powerHandler calls changeWeather() at once; AW2 changes the weather when the
  // weather flash is at full white. When a weather power will animate with flashes on, AWBW gets a copy of
  // the action without weatherReplace (the original object is untouched, replays keep it), and we call
  // changeWeather() at the peak. A pending change is applied at once if anything else happens first
  // (another action, a replay step or jump, a cancel), so the game state is never behind for long.
  // ---------------------------------------------------------------------------
  const WEATHER_PEAK_F = FLASHES.weather.indexOf(16);
  const deferredWeather = new WeakMap(); // original response → { code, scheduled }
  let pendingWeather = null;             // { code, timer }
  function applyWeather(code) {
    let cw;
    try { cw = typeof changeWeather === "function" ? changeWeather : window.changeWeather; } catch (e) { cw = window.changeWeather; }
    if (typeof cw !== "function") { console.warn(LOG, "changeWeather not found; weather not applied", code); return; }
    dbg("weather →", code);
    try { cw(code); } catch (e) { console.error(LOG, "changeWeather failed", e); }
  }
  function scheduleWeather(code, delayMs) {
    flushWeather();
    if (!(delayMs > 0)) { applyWeather(code); return; }
    pendingWeather = { code, timer: setTimeout(() => { const p = pendingWeather; pendingWeather = null; if (p) applyWeather(p.code); }, delayMs) };
  }
  function flushWeather() {
    if (!pendingWeather) return;
    const p = pendingWeather;
    pendingWeather = null;
    clearTimeout(p.timer);
    applyWeather(p.code);
  }
  // Called before AWBW sees a Power action. Returns the object to hand to AWBW.
  function deferWeather(data) {
    if (!data || !data.weatherReplace || skipReason(data)) return data;
    if (!settings.flashes && !bannerWanted(data.coPower === "S" ? "S" : "Y")) return data;
    const copy = Object.assign({}, data);
    delete copy.weatherReplace;
    deferredWeather.set(data, { code: data.weatherReplace.weatherCode, scheduled: false });
    handledRes.add(copy); // the actionHandlers.Power fallback must not animate the copy; we animate the original
    return copy;
  }

  // Live actions say playerId; downloaded replay files say playerID. Accept both.
  const powerPid = (res) => (res.playerId !== undefined ? res.playerId : res.playerID);

  // ---------------------------------------------------------------------------
  // Replays (gameReplay.js). Next action / next turn go through handleResponse → actionHandlers.Power,
  // the same hook as live play. What differs is that the user steps through at their own pace:
  // any replay input cancels effects still playing (before AWBW handles it, so a Power that is the next
  // action still plays in full), and so does any replay state jump (back, turn/day change, close).
  // ---------------------------------------------------------------------------
  function replayOpen() {
    const rc = document.querySelector(".replay-controls");
    return !!rc && getComputedStyle(rc).display !== "none";
  }
  function stopForReplayStep(why) {
    if (!active.size && !sfx.playing.size && !banner) { flushWeather(); releaseDamage(); return; }
    dbg("replay step: cancel", why);
    cancelAll();
    // the user moved on: an active power's outline pulse shows straight away
    for (const pid of Object.keys(pulse.startAt)) pulse.startAt[pid] = 0;
    reconcilePulse();
  }
  // Primary hook: handleResponse(responseData, actionQueue, playNext = true) is a top-level function
  // declaration in game.js, so it is a window property and every caller (websocket queue, replay
  // actionForward) looks it up by name. AWBW runs the handler inside requestAnimationFrame when
  // playNext is true (live) and synchronously when false (replay steps); we run after it either way.
  // (The actionHandlers.Power wrapper below is a fallback: on the live site in Firefox it was found
  // replaced by the time a Power arrived. handledRes makes sure each Power animates once.)
  const handledRes = new WeakSet();
  const hookInfo = { handleResponse: false, powerSeenVia: {} };
  function runPower(res, snap, via) {
    if (!res || handledRes.has(res)) return;
    handledRes.add(res);
    hookInfo.powerSeenVia[via] = (hookInfo.powerSeenVia[via] || 0) + 1;
    const held = heldMeteor;
    if (held) held.restore();
    try { onPower(res, snap); } catch (e) { console.error(LOG, e); }
    if (held && heldMeteor === held) { heldMeteor = null; if (held.run) held.run(); } // no banner after all
    const d = deferredWeather.get(res);
    if (d && !d.scheduled) { d.scheduled = true; scheduleWeather(d.code, 0); }
  }
  function installResponseHook() {
    const hr = window.handleResponse;
    if (typeof hr !== "function") { dbg("handleResponse not found on window"); return false; }
    if (hr.__awbwPowerAnim) return true;
    const wrapped = function (data, queue, playNext) {
      const isPower = !!(data && data.action === "Power");
      if (settings.debug && data && data.action !== "Ping") {
        const h = P.actionHandlers && P.actionHandlers[data.action];
        dbg(`action ${data.action}` + (isPower ? ` (playNext ${playNext}) → actionHandlers.Power wrapped: ${!!(h && h.__awbwPowerAnim)}` : ""));
      }
      if (data && data.action !== "Ping") endBanner(true, "action"); // the game goes on: don't hold it up
      if (data && data.action !== "Ping") { flushWeather(); releaseDamage(); } // never let another action run on stale weather or looks
      let snap = null, pass = data;
      if (isPower) {
        handledRes.delete(data); // stepping a replay back and forward hands us the same object again: it must animate again
        try { snap = snapshot(powerPid(data)); snap.looks = lookBefore(data); } catch (e) { dbg("snapshot failed", e); }
        try { blockRival(data); } catch (e) { dbg("blockRival failed", e); }
        try { holdMeteor(data); } catch (e) { dbg("holdMeteor failed", e); }
        try { pass = deferWeather(data); } catch (e) { dbg("deferWeather failed", e); pass = data; }
      }
      const args = Array.prototype.slice.call(arguments);
      args[0] = pass;
      const ret = hr.apply(this, args);
      if (isPower) {
        if (playNext === false) runPower(data, snap, "handleResponse");
        else requestAnimationFrame(() => runPower(data, snap, "handleResponse")); // queued after AWBW's own frame callback
      }
      return ret;
    };
    wrapped.__awbwPowerAnim = true;
    window.handleResponse = wrapped;
    hookInfo.handleResponse = window.handleResponse === wrapped;
    return hookInfo.handleResponse;
  }

  function installReplayHooks() {
    document.addEventListener("click", (e) => {
      if (e.target.closest && e.target.closest(".replay-controls, .replay-close") && replayOpen()) stopForReplayStep("click");
    }, true);
    window.addEventListener("keydown", (e) => {
      if (["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.key) && !e.repeat && replayOpen()) stopForReplayStep("key " + e.key);
    }, true);
    // State jumps: updateGameState is a top-level function declaration in gameReplay.js, so it is a
    // window property and AWBW's own calls look it up by name each time.
    const ugs = window.updateGameState;
    if (typeof ugs === "function" && !ugs.__awbwPowerAnim) {
      const wrapped = function () {
        stopForReplayStep("state jump");
        const r = ugs.apply(this, arguments);
        for (const pid of Object.keys(pulse.startAt)) pulse.startAt[pid] = 0;
        try { reconcilePulse(); } catch (e) { /* */ }
        return r;
      };
      wrapped.__awbwPowerAnim = true;
      window.updateGameState = wrapped;
    }
  }

  function install() {
    const ah = P.actionHandlers;
    if (!ah || typeof ah.Power !== "function") return false;
    if (ah.Power.__awbwPowerAnim) return true;
    const orig = ah.Power;
    const wrapped = function (powerRes) {
      let snap = null;
      try { if (powerRes) { snap = snapshot(powerPid(powerRes)); snap.looks = lookBefore(powerRes); } } catch (e) { dbg("snapshot failed", e); }
      try { if (powerRes && !handledRes.has(powerRes) && performance.now() > rival.until) blockRival(powerRes); } catch (e) { dbg("blockRival failed", e); }
      let ret, err = null;
      try { ret = orig.apply(this, arguments); } catch (e) { err = e; console.warn(LOG, "AWBW's own powerHandler threw:", e); }
      runPower(powerRes, snap, "actionHandlers.Power");
      if (err) throw err;
      return ret;
    };
    wrapped.__awbwPowerAnim = true;
    wrapped.__orig = orig;
    ah.Power = wrapped;
    hookInfo.handlersObj = ah;
    hookInfo.origPower = orig;
    dbg("hooked actionHandlers.Power");
    return true;
  }

  // ---------------------------------------------------------------------------
  // Styles + settings panel
  // ---------------------------------------------------------------------------
  function ensureStyle() {
    if (document.getElementById("pa-style")) return;
    const st = document.createElement("style");
    st.id = "pa-style";
    st.textContent = `
      .pa-burst { position:absolute; z-index:120; pointer-events:none; visibility:hidden;
        background-repeat:no-repeat; image-rendering:pixelated; image-rendering:crisp-edges; }
      .pa-ph { position:absolute; z-index:120; pointer-events:none; visibility:hidden; width:16px; height:16px; }
      .pa-ph i { position:absolute; inset:0; display:block; }
      .pa-ring { border-radius:50%; border:1.5px solid #fff; box-shadow:0 0 3px 1px rgba(255,255,255,.8), inset 0 0 2px rgba(255,255,255,.8); }
      .pa-star { clip-path:polygon(50% 0,60% 40%,100% 50%,60% 60%,50% 100%,40% 60%,0 50%,40% 40%); background:#fff8c0; }
      .pa-ph-s .pa-ring { border-color:#ffd36a; box-shadow:0 0 4px 2px rgba(255,150,40,.85), inset 0 0 2px rgba(255,200,80,.9); }
      .pa-ph-s .pa-star { background:#ffe9a0; }
      #gamemap .game-unit.pa-pulse > .sprite { filter: url(#pa-pulse-filter); }
      .pa-sky { position:absolute; left:0; top:0; z-index:121; overflow:hidden; pointer-events:none; }
      .pa-missile { position:absolute; width:16px; height:32px; visibility:hidden; background-repeat:no-repeat; image-rendering:pixelated; image-rendering:crisp-edges; }
      .pa-missile-ph { background:linear-gradient(transparent, #ffd36a 45%, #fff 55%, #c33 56%); clip-path:polygon(35% 0, 65% 0, 65% 85%, 50% 100%, 35% 85%); }
      .pa-target { position:absolute; z-index:119; visibility:hidden; pointer-events:none; }
      .pa-blast-ph { position:absolute; z-index:120; width:80px; height:80px; visibility:hidden; pointer-events:none; clip-path:polygon(50% 0, 100% 50%, 50% 100%, 0 50%);
        background:radial-gradient(circle, #fff 15%, #ffe066 35%, #ff8a30 60%, rgba(150,140,130,.8) 72%); }
      .pa-overlay { position:absolute; left:0; top:0; right:0; bottom:0; z-index:115; pointer-events:none; opacity:0;
        visibility:hidden; background-repeat:repeat; image-rendering:pixelated; image-rendering:crisp-edges; }
      .pa-flash { position:absolute; left:0; top:0; right:0; bottom:0; z-index:202; pointer-events:none; background:#fff; opacity:0; }

      .pa-banner { position:absolute; left:0; top:0; z-index:210; overflow:hidden; pointer-events:none; }
      .pa-banner-full, .pa-banner canvas { pointer-events:auto; cursor:pointer; }
      .pa-banner canvas { position:absolute; image-rendering:pixelated; }
      .pa-banner-bar { position:absolute; background:#000; opacity:0; }
      .event-screen.pa-event-held { visibility:hidden !important; }

      #pa-btn .pa-btn-icon { font:bold 15px/1 sans-serif; color:#333; user-select:none; }
      #pa-btn.pa-btn-float { position:fixed; right:8px; bottom:8px; z-index:10000; opacity:.55; }
      #pa-btn.pa-btn-float:hover { opacity:1; }
      #pa-panel { position:fixed; right:8px; bottom:40px; z-index:10000; width:290px; padding:10px 12px;
        background:#fafafa; color:#222; border:1px solid #999; border-radius:4px; font:12px/1.4 sans-serif;
        box-shadow:0 2px 8px rgba(0,0,0,.25); }
      #pa-panel h4 { margin:0 0 8px; font-size:13px; }
      #pa-panel label { display:block; margin:4px 0; }
      #pa-panel input[type=text], #pa-panel select { width:100%; box-sizing:border-box; font-size:12px; }
      #pa-panel input[type=range] { width:150px; vertical-align:middle; }
      #pa-panel .pa-row { display:flex; gap:6px; margin-top:6px; }
      #pa-panel .pa-row > * { flex:1; }
      #pa-panel button { font-size:12px; padding:2px 4px; cursor:pointer; }
      #pa-panel .pa-status { margin-top:6px; color:#555; font-size:11px; word-break:break-word; }
      #pa-panel hr { border:0; border-top:1px solid #ddd; margin:8px 0; }
    `;
    document.head.appendChild(st);
  }

  let panel = null;
  function updatePanelStatus(msg) {
    if (!panel) return;
    panel.querySelector(".pa-status").textContent = msg || `Assets: ${assets.status}; ${soundStatus()}` + (settings.banner !== "off" && bannerArt.status ? `; ${bannerArt.status}` : "");
  }

  function buildPanel() {
    ensureStyle();
    panel = document.createElement("div");
    panel.id = "pa-panel";
    panel.style.display = "none";
    const coOpts = ['<option value="">player\'s CO</option>', ...Object.keys(RULES).map((c) => `<option>${c}</option>`)].join("");
    panel.innerHTML = `
      <h4>Power animation <small style="font-weight:normal;color:#777">v${VERSION}</small></h4>
      <label><input type="checkbox" data-k="enabled"> Enabled</label>
      <label><input type="checkbox" data-k="flashes"> Screen flashes</label>
      <label><input type="checkbox" data-k="shake"> Screen shake on missile hits (Rachel, Von Bolt)</label>
      <label><input type="checkbox" data-k="overlays"> CO overlays (Drake, Hawke, Olaf, Kindle)</label>
      <label>Power banner (AW2 CO artwork)
        <select data-k="banner">
          <option value="off">Off</option>
          <option value="box">Box (GBA screen at map scale)</option>
          <option value="full">Full board</option>
        </select></label>
      <label class="pa-banner-when">Show the banner
        <select data-k="bannerWhen">
          <option value="always">Always</option>
          <option value="notlive">Except in live games</option>
          <option value="replays">In replays only</option>
        </select></label>
      <label class="pa-banner-set">CO portraits
        <select data-k="portraits">
          <option value="aw1">Advance Wars</option>
          <option value="aw2">Advance Wars 2</option>
          <option value="ds">Advance Wars: Dual Strike</option>
        </select></label>
      <label>Animation speed
        <select data-k="speed">
          <option value="1">1x</option>
          <option value="2">2x</option>
        </select></label>
      <label class="pa-banner-jp"><input type="checkbox" data-k="portraitsJp"> Japanese designs <span class="pa-jp-who"></span></label>
      <label class="pa-snd-mp"><input type="checkbox" data-k="sound"> Sounds (volume follows the music player)</label>
      <label class="pa-snd-rival"><input type="checkbox" data-k="replacePlayerSound"> Replace the music player's own power sounds</label>
      <label class="pa-snd-own"><input type="checkbox" data-k="soundAlone"> Sounds</label>
      <label class="pa-snd-vol">Sound volume <input type="range" data-k="soundVolume" min="0" max="1" step="0.05"></label>
      <label><input type="checkbox" data-k="pulse"> Outline pulse while a power is active</label>
      <label><input type="checkbox" data-k="respectAnimationSetting"> Follow AWBW's animation setting</label>
      <label><input type="checkbox" data-k="debug"> Debug logging (browser console)</label>
      <label class="pa-debug"><input type="checkbox" data-k="testBeep"> Test beep for missing sounds</label>
      <label>Art source
        <select data-k="source">
          <option value="placeholder">Placeholder (no game art)</option>
          <option value="remote">Remote URL</option>
          <option value="local">Imported files</option>
        </select></label>
      <label class="pa-remote">Remote base URL (folder with bursts/F1.png …)
        <input type="text" data-k="remoteBaseUrl" placeholder="https://example.org/awbw-power-anim/"></label>
      <div class="pa-local">
        <div class="pa-row"><button data-a="import">Import files…</button><button data-a="clear">Clear imported</button></div>
        <input type="file" multiple accept=".png,.json,.ogg" style="display:none">
        <div style="font-size:11px;color:#666">Pick files from bursts/, overlays/, sfx/, banner/ and the banner/portraits/ folders (imports add up).</div>
      </div>
      <div class="pa-status"></div>
      <hr>
      <div class="pa-row"><select data-t="player"></select><select data-t="co">${coOpts}</select></div>
      <div class="pa-row"><button data-a="testY">Test COP</button><button data-a="testS">Test SCOP</button><button data-a="cancel">Stop</button></div>
    `;
    document.body.appendChild(panel);

    const syncVisibility = () => {
      const mp = !!musicPlayer();
      panel.querySelector(".pa-snd-mp").style.display = mp ? "" : "none";
      panel.querySelector(".pa-snd-rival").style.display = mp && settings.sound ? "" : "none";
      panel.querySelector(".pa-snd-own").style.display = mp ? "none" : "";
      panel.querySelector(".pa-snd-vol").style.display = !mp && settings.soundAlone ? "" : "none";
      panel.querySelector(".pa-debug").style.display = settings.debug ? "" : "none";
      const jp = (PORTRAIT_SETS[settings.portraits] || PORTRAIT_SETS.aw2).jp;
      panel.querySelector(".pa-banner-jp").style.display = settings.banner === "off" || !jp.length ? "none" : "";
      panel.querySelector(".pa-jp-who").textContent = `(${jp.map((k) => k[0].toUpperCase() + k.slice(1)).join(", ")})`;
      for (const c of [".pa-banner-when", ".pa-banner-set"]) panel.querySelector(c).style.display = settings.banner === "off" ? "none" : "";
      panel.querySelector(".pa-remote").style.display = settings.source === "remote" ? "" : "none";
      panel.querySelector(".pa-local").style.display = settings.source === "local" ? "" : "none";
    };
    panel.querySelectorAll("[data-k]").forEach((el) => {
      const k = el.dataset.k;
      if (el.type === "checkbox") el.checked = !!settings[k]; else el.value = settings[k];
      el.addEventListener("change", () => {
        settings[k] = el.type === "checkbox" ? el.checked : el.type === "range" || k === "speed" ? Number(el.value) : el.value;
        saveSettings();
        syncVisibility();
        if (k === "source" || k === "remoteBaseUrl") reloadAssets();
        if (k === "portraits" || k === "portraitsJp") { bannerArt.requested = false; loadBannerIfNeeded(); }
        if (k === "banner" || k === "enabled") { if (!settings.enabled || settings.banner === "off") endBanner(true, "switched off"); loadBannerIfNeeded(); updatePanelStatus(); }
        if (k === "enabled" || k === "sound" || k === "soundAlone") { if (!settings.enabled || !soundMode().wanted) stopSounds(); updatePanelStatus(); }
        reconcilePulse();
      });
    });
    syncVisibility();

    const fileInput = panel.querySelector("input[type=file]");
    // Stored under the names the loaders look up: F1.png, drake_cop.png, scop_a.ogg, manifest.json
    const storeName = (f) => f.name.toLowerCase().replace(/^f(?=\d)/, "F");
    const usable = (n) => n === "manifest.json" || /^F\d+\.png$/.test(n) || n === "font.png" || (n.endsWith(".png") && !!BANNER_SHARED[n.slice(0, -4)]) || isPortraitFile(n) || (n.endsWith(".png") && !!(OVERLAYS[n.slice(0, -4)] || STRIKE_SHEETS[n.slice(0, -4)])) || (n.endsWith(".ogg") && SFX_NAMES.includes(n.slice(0, -4)));
    fileInput.addEventListener("change", async () => {
      const files = [...fileInput.files].filter((f) => usable(storeName(f)));
      if (!files.length) { updatePanelStatus("No usable files. Expected F1.png … F11.png, missile.png, missile_blast.png, the overlays (drake_cop.png, kindle_cop.png …), sounds (scop_a.ogg, rain.ogg …), banner art (lines.png, font.png, aw2_andy.png …) and optionally manifest.json."); return; }
      try {
        await idbTx("readwrite", (st) => { files.forEach((f) => st.put(f, storeName(f))); });
        updatePanelStatus(`Imported ${files.length} file(s)…`);
      } catch (e) { updatePanelStatus("Import failed: " + e); return; }
      fileInput.value = "";
      reloadAssets();
    });

    const fillPlayers = () => {
      const sel = panel.querySelector("[data-t=player]");
      const pi = P.playersInfo || {};
      sel.innerHTML = Object.keys(pi).map((id) => `<option value="${id}">${(pi[id].users_username || id)} (${pi[id].co_name || "?"})</option>`).join("");
      if (P.currentTurn && pi[P.currentTurn]) sel.value = String(P.currentTurn);
    };

    panel.addEventListener("click", async (ev) => {
      const a = ev.target.dataset && ev.target.dataset.a;
      if (!a) return;
      if (a === "import") fileInput.click();
      else if (a === "clear") { try { await idbTx("readwrite", (st) => st.clear()); } catch (e) { /* */ } reloadAssets(); }
      else if (a === "cancel") { cancelAll(); pulse.forcedUntil = {}; reconcilePulse(); }
      else if (a === "testY" || a === "testS") {
        const pid = panel.querySelector("[data-t=player]").value;
        const co = panel.querySelector("[data-t=co]").value || undefined;
        api.play(pid, a === "testS" ? "S" : "Y", co);
      }
    });

    // Toolbar button, built like AWBW's own (Zoom In/Out, Menu) and placed where the sibling userscripts
    // (Improved AWBW Music Player, AWBW Colorschemes & Themes) put theirs: appended to #game-map-menu's parent.
    // If that toolbar isn't there, fall back to a small floating button in the window corner.
    const btn = document.createElement("div");
    btn.id = "pa-btn";
    btn.className = "game-tools-btn";
    btn.setAttribute("role", "button");
    btn.setAttribute("aria-haspopup", "dialog");
    btn.setAttribute("aria-expanded", "false");
    btn.innerHTML = `<span class="game-tools-btn-text small_text">Power Animation settings</span>
      <div class="game-tools-bg"><span class="pa-btn-icon">✦</span></div>`;
    btn.addEventListener("click", (ev) => { ev.stopPropagation(); toggle(); });
    if (settings.showPanelButton) {
      const mapMenu = document.getElementById("game-map-menu");
      const bar = mapMenu && mapMenu.parentNode;
      if (bar) { btn.style.borderLeft = "none"; bar.appendChild(btn); }
      else { btn.classList.add("pa-btn-float"); document.body.appendChild(btn); }
    }

    // Open the panel next to the button (below it, or above if there's no room), kept inside the window.
    function positionPanel() {
      if (!btn.isConnected || btn.classList.contains("pa-btn-float")) {
        Object.assign(panel.style, { left: "", top: "", right: "", bottom: "" });
        return;
      }
      const r = btn.getBoundingClientRect();
      const pw = panel.offsetWidth || 316, ph = panel.offsetHeight || 300, m = 8;
      const left = Math.max(m, Math.min(r.right - pw, window.innerWidth - pw - m));
      let top = r.bottom + 6;
      if (top + ph > window.innerHeight - m) top = Math.max(m, r.top - ph - 6);
      Object.assign(panel.style, { left: left + "px", top: top + "px", right: "auto", bottom: "auto" });
    }
    const reposition = () => { if (panel.style.display !== "none") positionPanel(); };
    window.addEventListener("resize", reposition);
    window.addEventListener("scroll", reposition, true);
    // Close on Escape or on a click outside the panel and button.
    document.addEventListener("keydown", (ev) => { if (ev.key === "Escape" && panel.style.display !== "none") toggle(false); });
    document.addEventListener("click", (ev) => {
      if (panel.style.display === "none" || !ev.isTrusted) return;
      if (!panel.contains(ev.target) && !btn.contains(ev.target)) toggle(false);
    });

    function toggle(force) {
      const show = force !== undefined ? force : panel.style.display === "none";
      if (show) { fillPlayers(); syncVisibility(); } // the music player may have started since
      panel.style.display = show ? "" : "none";
      btn.setAttribute("aria-expanded", String(show));
      if (show) positionPanel();
      updatePanelStatus();
    }
    panel.toggle = toggle;
  }

  // ---------------------------------------------------------------------------
  // Debug API
  // ---------------------------------------------------------------------------
  const api = {
    version: VERSION,
    settings,
    families: FAMILIES,
    rules: RULES,
    plan(pid, kind = "Y", co) {
      co = co || ((P.playersInfo || {})[pid] || {}).co_name;
      return buildPlan(pid, kind === "S" ? "S" : "Y", co, null, null);
    },
    play(pid, kind = "Y", co) {
      if (pid === undefined || pid === null) pid = P.currentTurn;
      const plan = api.plan(pid, kind, co);
      if (plan) plan.test = true;
      if (!plan) { console.warn(LOG, "no animation for", co || ((P.playersInfo || {})[pid] || {}).co_name, kind); return null; }
      loadBannerIfNeeded();
      Promise.all([assets.ready, bannerArt.ready]).then(() => {
        const start = () => play(plan, 8000);
        // the Test buttons show the banner whenever it is on, whatever "Show the banner" says
        if (settings.banner === "off" || !bannerArtOk(plan.kind) || !gamemapEl()) { start(); return; }
        cancelAll();
        playBanner({ pid: plan.pid, kind: plan.kind, co: plan.co, text: bannerText(plan.co, plan.kind), res: null, rest: start });
      });
      return plan;
    },
    cancel: cancelAll,
    reloadAssets,
    get ready() { return Promise.all([assets.ready, bannerArt.ready]); },
    banner: { // for tools/test_page.html and checks
      names: POWER_NAMES, draw: drawBanner, timeline: bannerTimeline, get playing() { return !!banner; },
      art: (co) => ({ ...bannerArt.images, font: bannerArt.font, portrait: bannerArt.portraits[portraitKey(co)] }),
      still: (co, kind, f) => playBanner({ pid: P.currentTurn, kind, co, text: bannerText(co, kind), res: null, rest: () => {}, still: f }),
    },
    status: () => ({ pulsing: document.querySelectorAll("#gamemap .pa-pulse").length, hooked: !!(P.actionHandlers && P.actionHandlers.Power && P.actionHandlers.Power.__awbwPowerAnim), assets: assets.status, sound: soundStatus(), banner: bannerArt.status, active: active.size }),
    openSettings: () => panel && panel.toggle(true),
    last: null,
    diag() {
      const pi = P.playersInfo || {}, ah = P.actionHandlers;
      let aao = {};
      try { for (const id of Object.keys(pi)) aao[id] = P.areAnimationsOn ? P.areAnimationsOn(id) : "n/a"; } catch (e) { aao = String(e); }
      return JSON.stringify({
        version: VERSION, settings, assets: assets.status, sound: soundStatus(), banner: bannerArt.status, bannerPlaying: !!banner, liveGame: isLiveGame(), eventBoxOpen: P.eventBoxOpen, musicPlayer: musicPlayer(), playerSoundLengths: rival.lengths, howler: !!window.Howl, audioContext: sfx.ctx && sfx.ctx.state, ua: navigator.userAgent,
        hooked: !!(ah && ah.Power && ah.Power.__awbwPowerAnim), handleResponseHooked: !!(window.handleResponse && window.handleResponse.__awbwPowerAnim),
        powerSeenVia: hookInfo.powerSeenVia,
        handlersSameObject: ah === hookInfo.handlersObj, powerIsAwbwOriginal: !!ah && ah.Power === hookInfo.origPower,
        powerFn: ah && ah.Power ? (ah.Power.name || "(anonymous)") + ": " + String(ah.Power).slice(0, 120) : null,
        handlersFrozen: !!ah && Object.isFrozen(ah), powerWritable: !!ah && (Object.getOwnPropertyDescriptor(ah, "Power") || {}).writable,
        updateGameStateHooked: !!(window.updateGameState && window.updateGameState.__awbwPowerAnim),
        replayOpen: replayOpen(), gameAnims: P.gameAnims, replayAnims: P.replayAnims, freezeGame: P.freezeGame, areAnimationsOn: aao,
        players: Object.fromEntries(Object.keys(pi).map((id) => [id, { co: pi[id].co_name, power: pi[id].players_co_power_on, team: pi[id].players_team,
          units: Object.keys((P.playersUnits || {})[id] || {}).length }])),
        unitsInfo: Object.keys(P.unitsInfo || {}).length, unitSpans: document.querySelectorAll("#gamemap span.game-unit[data-unit-id]").length,
        gamemap: !!gamemapEl(), active: active.size, pulsing: document.querySelectorAll("#gamemap .pa-pulse").length,
        last: api.last && { res: api.last.res, plan: api.last.plan && { family: api.last.plan.family, bursts: api.last.plan.bursts.length, flashes: api.last.plan.flashes.map((f) => f.name) } },
      }, null, 1);
    },
  };
  window.awbwPowerAnim = api;

  // ---------------------------------------------------------------------------
  // Start
  // ---------------------------------------------------------------------------
  function start() {
    let tries = 0;
    const tick = () => {
      if (install()) { installResponseHook(); installReplayHooks(); buildPanel(); reloadAssets(); setInterval(() => { try { reconcilePulse(); loadBannerIfNeeded(); loadSoundsIfNeeded(); stopSoundsIfPaused(); if (replacingRival() && hookRival()) learnRival(); } catch (e) { dbg(e); } }, 250); return; }
      if (++tries < 120) setTimeout(tick, 250);
      else console.warn(LOG, "actionHandlers.Power not found; not a game page or AWBW changed");
    };
    tick();
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start); else start();
})();
