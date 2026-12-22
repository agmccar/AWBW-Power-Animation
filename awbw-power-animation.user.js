// ==UserScript==
// @name         AWBW Power Animation
// @namespace    https://awbw.amarriner.com/
// @version      0.6.1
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
 * AWBW Power Animation v0.6.1, 2026-12-22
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
    overlays: true,               // scrolling CO overlay (Drake water, Hawke lightning, Olaf SCOP snow)
    respectAnimationSetting: true,// skip when AWBW's own animation setting says no animations
    cancelOnNewPower: true,       // a new power cancels effects still playing (replay skipping)
    maxSweepMs: 0,                // 0 = AW2 rhythm. Otherwise squeeze the stagger so the sweep fits.
    startDelayMs: 0,              // delay before the first effect (0 = under the event banner)
    meteorFlashDelayMs: 1500,     // AWBW's animMeteor hits at half of its 3000 ms
    sound: true,                  // power sounds while the Improved AWBW Music Player is running (its switch and volume apply)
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

  const VERSION = "0.6.1";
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
  //            vonbolt (Von Bolt: three flashes, no bursts)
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
    Rachel: { Y: ["F7", "own"], S: [null, "none"] },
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
    get freezeGame() { try { return typeof freezeGame !== "undefined" ? freezeGame : window.freezeGame; } catch (e) { return "TDZ"; } },
    get maxY() { try { return typeof maxY !== "undefined" ? maxY : window.maxY; } catch (e) { return undefined; } },
  };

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
      for (const k of Object.keys(FAMILIES)) candidates[k] = base + "bursts/" + k + ".png";
      for (const k of Object.keys(OVERLAYS)) candidates[k] = base + "overlays/" + k + ".png";
    } else if (settings.source === "local") {
      try {
        const all = await idbAll();
        if (all["manifest.json"]) {
          try { mergeManifest(JSON.parse(await all["manifest.json"].text())); } catch (e) { console.warn(LOG, "bad manifest.json", e); }
        }
        for (const k of [...Object.keys(FAMILIES), ...Object.keys(OVERLAYS)]) {
          const blob = all[k + ".png"];
          if (blob) { const u = URL.createObjectURL(blob); assets.blobUrls.push(u); candidates[k] = u; }
        }
      } catch (e) { console.warn(LOG, "IndexedDB unavailable", e); }
    }
    const geom = (k) => FAMILIES[k] || { frame_w: OVERLAY_SIZE, frames: 1, frame_h: OVERLAY_SIZE };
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
  function reloadAssets() { sfx.requested = false; assets.ready = loadAssets().catch((e) => console.error(LOG, e)); return assets.ready; }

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
  const SFX_NAMES = [...["scop", "scop_bh", ...new Set(Object.values(COP_SOUNDS))].flatMap((n) => [n + "_a", n + "_b"]),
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
    if (settings.flashes) for (const f of plan.flashes) {
      if (f.name === "no_unit") {
        const peak = f.at + NO_UNIT_PEAK_F * FRAME_MS;
        // Dual Strike stand-ins: Rachel's missiles get the missile silo's impact, Sasha gets Olaf's snow
        if (plan.co === "Rachel") list.push({ name: "missile_hit", at: peak - MISSILE_BOOM_MS });
        else if (plan.co === "Sasha") list.push({ name: "snow", at: peak });
        // the music player adds its own gold rush sound to Colin's COP: don't play two
        else if (!(plan.co === "Colin" && plan.kind === "Y" && musicPlayer())) list.push({ name: plan.co === "Sonja" ? "no_unit_sonja" : "no_unit", at: f.at });
      } else if (f.name === "weather") {
        if (plan.co === "Olaf" && plan.kind === "Y") list.push({ name: "snow_start", at: f.at });
        list.push({ name: plan.co === "Olaf" ? "snow" : "rain", at: f.at + WEATHER_PEAK_F * FRAME_MS });
      } else if (f.name === "meteor") { // one sound for the launch and the rumble: from the start of the fall
        list.push({ name: "meteor", at: Math.max(0, f.at - settings.meteorFlashDelayMs) });
      } else if (f.name === "vonbolt") { // the missile silo's impact, on the last flash
        list.push({ name: "missile_hit", at: f.at + VONBOLT_IMPACT_F * FRAME_MS - MISSILE_BOOM_MS });
      }
    }
    return list.filter((s) => sfx.buffers[s.name] || settings.testBeep);
  }

  async function playSounds(plan) {
    const mode = soundMode();
    if (!mode.on || !mode.volume) return;
    const list = planSounds(plan);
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

  // ---------------------------------------------------------------------------
  // Plan: what plays, where, when
  // ---------------------------------------------------------------------------
  function buildPlan(pid, kind, co, res, snap) {
    const rule = RULES[co] && RULES[co][kind];
    if (!rule) { dbg(`no rule for CO "${co}" ${kind}: nothing plays`); return null; }
    const [family, spec, extra, overlay] = rule;
    const t0 = settings.startDelayMs;
    const plan = { pid, kind, co, family, bursts: [], flashes: [], pulseAt: t0 };

    if (spec === "meteor") {
      plan.flashes.push({ name: "meteor", at: t0 + settings.meteorFlashDelayMs });
      plan.pulseAt = t0 + settings.meteorFlashDelayMs + PULSE_INTO_FLASH_F * FRAME_MS;
      return plan;
    }
    if (spec === "vonbolt") {
      plan.flashes.push({ name: "vonbolt", at: t0 });
      plan.pulseAt = t0 + (VONBOLT_IMPACT_F + PULSE_INTO_FLASH_F) * FRAME_MS;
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
      if (overlayAt !== null) start = Math.max(start, overlayAt + OVERLAY_LEAD_F * FRAME_MS);
      let stagger = f.stagger_frames * FRAME_MS;
      if (settings.maxSweepMs > 0 && targets.length > 1) stagger = Math.min(stagger, settings.maxSweepMs / (targets.length - 1));
      targets.forEach((t, i) => plan.bursts.push({ ...tileOf(t.u, t.span), id: t.u.units_id, at: start + i * stagger }));
      const lastStart = start + (targets.length - 1) * stagger;
      const lastEnd = lastStart + f.frames * FRAME_MS;
      if (weather) plan.flashes.push({ name: "weather", at: lastEnd + WEATHER_AFTER_BURSTS_F * FRAME_MS });
      if (overlayAt !== null) plan.overlay = { name: overlay, at: overlayAt, fadeOutAt: lastStart + OVERLAY_OUT_AFTER_LAST_START_F * FRAME_MS };
      const onEnemy = targets.some((t) => String(t.u.units_players_id) !== String(pid));
      plan.pulseAt = onEnemy ? lastEnd + PULSE_AFTER_LAST_END_F * FRAME_MS : lastStart + PULSE_AFTER_LAST_START_F * FRAME_MS;
    } else if (overlayAt !== null) {
      // no visible targets: play the overlay as if for one burst, then the weather flash
      const fadeOutAt = overlayAt + (OVERLAY_LEAD_F + OVERLAY_OUT_AFTER_LAST_START_F) * FRAME_MS;
      plan.overlay = { name: overlay, at: overlayAt, fadeOutAt };
      if (weather) plan.flashes.push({ name: "weather", at: fadeOutAt + OVERLAY_OUT.length * FRAME_MS });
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
    const done = () => { if (!active.has(rec)) return; active.delete(rec); el.remove(); };
    Promise.all(anims.map((a) => a.finished)).then(done, done);
    setTimeout(done, totalMs + 2000); // in case finish never fires
  }

  function cancelAll() {
    flushWeather();
    stopSounds();
    for (const rec of [...active]) { rec.anims.forEach((a) => { try { a.cancel(); } catch (e) { /* */ } }); rec.el.remove(); active.delete(rec); }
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

  function playOverlay(map, o) {
    const def = OVERLAYS[o.name];
    if (!def) return;
    const holdF = Math.max(0, Math.round((o.fadeOutAt - o.at) / FRAME_MS) - OVERLAY_IN.length);
    const curve = [...OVERLAY_IN, ...Array(holdF).fill(10), ...OVERLAY_OUT];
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
    if (settings.flashes) for (const f of plan.flashes) playFlash(map, f.name, f.at);
    if (settings.overlays && plan.overlay) playOverlay(map, plan.overlay);
    playSounds(plan).catch((e) => console.warn(LOG, "sound failed", e));
    const now = performance.now();
    pulse.startAt[plan.pid] = now + plan.pulseAt;
    if (debugPulseMs) pulse.forcedUntil[plan.pid] = now + plan.pulseAt + debugPulseMs;
    reconcilePulse();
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
    if (plan) dbg(`play: ${plan.bursts.length} bursts (${plan.family || "none"}), flashes [${plan.flashes.map((f) => f.name)}], pulse in ${Math.round(plan.pulseAt)} ms, art ${assets.urls[plan.family] ? "sheet" : "placeholder"}`);
    play(plan);
    // AW2 changes the weather at the peak of the weather flash; AWBW's own change was held back (see deferWeather)
    const d = deferredWeather.get(res);
    if (d && plan) {
      const wf = plan.flashes.find((f) => f.name === "weather");
      scheduleWeather(d.code, wf ? wf.at + WEATHER_PEAK_F * FRAME_MS : 0);
      d.scheduled = true;
    }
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
    if (!data || !data.weatherReplace || !settings.flashes || skipReason(data)) return data;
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
    flushWeather();
    if (!active.size && !sfx.playing.size) return;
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
    try { onPower(res, snap); } catch (e) { console.error(LOG, e); }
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
      if (data && data.action !== "Ping") flushWeather(); // never let another action run on stale weather
      let snap = null, pass = data;
      if (isPower) {
        handledRes.delete(data); // stepping a replay back and forward hands us the same object again: it must animate again
        try { snap = snapshot(powerPid(data)); } catch (e) { dbg("snapshot failed", e); }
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
      try { if (powerRes) snap = snapshot(powerPid(powerRes)); } catch (e) { dbg("snapshot failed", e); }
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
      .pa-overlay { position:absolute; left:0; top:0; right:0; bottom:0; z-index:115; pointer-events:none; opacity:0;
        visibility:hidden; background-repeat:repeat; image-rendering:pixelated; image-rendering:crisp-edges; }
      .pa-flash { position:absolute; left:0; top:0; right:0; bottom:0; z-index:202; pointer-events:none; background:#fff; opacity:0; }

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
    panel.querySelector(".pa-status").textContent = msg || `Assets: ${assets.status}; ${soundStatus()}`;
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
      <label><input type="checkbox" data-k="overlays"> CO overlays (Drake, Hawke, Olaf, Kindle)</label>
      <label class="pa-snd-mp"><input type="checkbox" data-k="sound"> Sounds (volume follows the music player)</label>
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
        <div style="font-size:11px;color:#666">Pick files from bursts/, overlays/ and sfx/ (imports add up).</div>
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
      panel.querySelector(".pa-snd-own").style.display = mp ? "none" : "";
      panel.querySelector(".pa-snd-vol").style.display = !mp && settings.soundAlone ? "" : "none";
      panel.querySelector(".pa-debug").style.display = settings.debug ? "" : "none";
      panel.querySelector(".pa-remote").style.display = settings.source === "remote" ? "" : "none";
      panel.querySelector(".pa-local").style.display = settings.source === "local" ? "" : "none";
    };
    panel.querySelectorAll("[data-k]").forEach((el) => {
      const k = el.dataset.k;
      if (el.type === "checkbox") el.checked = !!settings[k]; else el.value = settings[k];
      el.addEventListener("change", () => {
        settings[k] = el.type === "checkbox" ? el.checked : el.type === "range" ? Number(el.value) : el.value;
        saveSettings();
        syncVisibility();
        if (k === "source" || k === "remoteBaseUrl") reloadAssets();
        if (k === "enabled" || k === "sound" || k === "soundAlone") { if (!settings.enabled || !soundMode().wanted) stopSounds(); updatePanelStatus(); }
        reconcilePulse();
      });
    });
    syncVisibility();

    const fileInput = panel.querySelector("input[type=file]");
    // Stored under the names the loaders look up: F1.png, drake_cop.png, scop_a.ogg, manifest.json
    const storeName = (f) => f.name.toLowerCase().replace(/^f(?=\d)/, "F");
    const usable = (n) => n === "manifest.json" || /^F\d+\.png$/.test(n) || (n.endsWith(".png") && !!OVERLAYS[n.slice(0, -4)]) || (n.endsWith(".ogg") && SFX_NAMES.includes(n.slice(0, -4)));
    fileInput.addEventListener("change", async () => {
      const files = [...fileInput.files].filter((f) => usable(storeName(f)));
      if (!files.length) { updatePanelStatus("No usable files. Expected F1.png … F11.png, the overlays (drake_cop.png, kindle_cop.png …), sounds (scop_a.ogg, rain.ogg …) and optionally manifest.json."); return; }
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
      if (!plan) { console.warn(LOG, "no animation for", co || ((P.playersInfo || {})[pid] || {}).co_name, kind); return null; }
      assets.ready.then(() => play(plan, 8000));
      return plan;
    },
    cancel: cancelAll,
    reloadAssets,
    get ready() { return assets.ready; },
    status: () => ({ pulsing: document.querySelectorAll("#gamemap .pa-pulse").length, hooked: !!(P.actionHandlers && P.actionHandlers.Power && P.actionHandlers.Power.__awbwPowerAnim), assets: assets.status, sound: soundStatus(), active: active.size }),
    openSettings: () => panel && panel.toggle(true),
    last: null,
    diag() {
      const pi = P.playersInfo || {}, ah = P.actionHandlers;
      let aao = {};
      try { for (const id of Object.keys(pi)) aao[id] = P.areAnimationsOn ? P.areAnimationsOn(id) : "n/a"; } catch (e) { aao = String(e); }
      return JSON.stringify({
        version: VERSION, settings, assets: assets.status, sound: soundStatus(), musicPlayer: musicPlayer(), audioContext: sfx.ctx && sfx.ctx.state, ua: navigator.userAgent,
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
      if (install()) { installResponseHook(); installReplayHooks(); buildPanel(); reloadAssets(); setInterval(() => { try { reconcilePulse(); loadSoundsIfNeeded(); stopSoundsIfPaused(); } catch (e) { dbg(e); } }, 250); return; }
      if (++tries < 120) setTimeout(tick, 250);
      else console.warn(LOG, "actionHandlers.Power not found; not a game page or AWBW changed");
    };
    tick();
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start); else start();
})();
