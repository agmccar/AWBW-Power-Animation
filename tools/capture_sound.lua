-- capture_sound.lua: mGBA 0.10.x helper for recording AW2's power sound effects.
--
-- AW2 uses Nintendo's standard GBA sound engine ("m4a"). Music and effects are mixed in software, so
-- mGBA's own channel toggles can't separate them. This script does two things instead:
--   1. silences the music, and the menu / dialogue / banner sounds listed in MUTE_SONGS, every frame;
--   2. logs every sound that starts or ends, with its frame number and address in the ROM.
-- mGBA scripts can't record audio: use Tools -> Record A/V... for that, alongside this.
--
-- Usage (Tools -> Scripting... -> File -> Load script), then in the scripting window's input line:
--   snd("andy_scop", 2)                load save-state slot 2, mute the music, start logging
--   snd("andy_scop", "/path/x.ss2")    the same with a save-state file
--   snd("andy_scop")                   from the current moment
--   sndstop()                          stop logging (the music comes back)
--   music(true) / music(false)         music on / off at any time
--   MUTE_SONGS[0x08485218] = nil       hear a sound again (= true mutes one; the log lists the addresses)
--
-- Output: <project>/captures/sound/<name>.tsv  (this script is expected in <project>/tools/)

local GAME = "AW2E"
local MUSIC = 0x03005AE0 -- the 8-track player that holds the music
local SFX = { 0x030059E0, 0x03005A20, 0x03005A60, 0x03005AA0, 0x03005B20, 0x03005B60, 0x03005BA0, 0x03005BF0, 0x03005C30 }
-- Sounds around a power that we don't want in the recording (addresses from the andy_scop log). Still logged.
MUTE_SONGS = {
	[0x0845C1F0] = true, [0x0845C254] = true, [0x0845C4AC] = true, -- menu, cursor
	[0x08484A58] = true, -- choosing the power
	[0x084851F8] = true, -- dialogue text
	[0x08485218] = true, -- banner flourish: overlaps the start of the burst sound
}
-- MusicPlayerInfo / MusicPlayerTrack fields
local P_SONG, P_STATUS, P_TRACKS, P_CLOCK, P_TRACKPTR = 0x00, 0x04, 0x08, 0x0C, 0x2C
local TRACK_SIZE, T_FLAGS, T_VOLX = 0x50, 0x00, 0x13
local FLG_EXIST, FLG_VOLCHG = 0x80, 0x03

local dir = debug.getinfo(1, "S").source:match("^@(.*)[/\\][^/\\]*$") or "."
local OUT = dir .. "/../captures/sound"
local rec, muted = nil, false
_SOUND_FRAME_CB = _SOUND_FRAME_CB -- global, so re-loading the script replaces the old callback

local function log(m) console:log("[sound] " .. m) end
local function warn(m) console:warn("[sound] " .. m) end

local function setVolume(player, v)
	local n, tracks = emu:read8(player + P_TRACKS), emu:read32(player + P_TRACKPTR)
	if n > 16 or tracks < 0x02000000 or tracks >= 0x03008000 then return end
	for i = 0, n - 1 do
		local t = tracks + i * TRACK_SIZE
		local flags = emu:read8(t + T_FLAGS)
		if flags & FLG_EXIST ~= 0 and emu:read8(t + T_VOLX) ~= v then
			emu:write8(t + T_VOLX, v)
			emu:write8(t + T_FLAGS, flags | FLG_VOLCHG) -- the engine recomputes playing notes too
		end
	end
end

local function readPlayer(a)
	local status = emu:read32(a + P_STATUS)
	return { song = emu:read32(a + P_SONG), clock = emu:read32(a + P_CLOCK),
		on = status & 0x80000000 == 0 and status & 0xFFFF ~= 0 }
end

local function line(ev, player, p)
	rec.f:write(string.format("%d\t%s\t%08x\t%08x\n", rec.n, ev, player, p.song))
end

local function onFrame()
	if muted then setVolume(MUSIC, 0) end
	if not rec then return end
	for _, a in ipairs(SFX) do
		-- starting a sound puts its volume back to 64, so a player's next sound isn't affected
		if MUTE_SONGS[emu:read32(a + P_SONG)] then setVolume(a, 0) end
	end
	for _, a in ipairs(rec.players) do
		local p, q = readPlayer(a), rec.prev[a]
		-- a sound restarted on the same player shows as its clock going backwards
		if p.on and (not q.on or p.song ~= q.song or p.clock < q.clock) then
			line(q.on and "restart" or "start", a, p)
			rec.starts = rec.starts + 1
		elseif q.on and not p.on then
			line("end", a, p)
		end
		rec.prev[a] = p
	end
	rec.n = rec.n + 1
	if rec.n % 60 == 0 then rec.f:flush() end
end

function music(on)
	muted = not on
	if on then setVolume(MUSIC, 64) end
	log("music " .. (on and "on" or "off"))
end

function sndstop()
	if not rec then log("not logging"); return end
	rec.f:close()
	log(string.format("stopped: %d frames, %d sound starts -> %s", rec.n, rec.starts, rec.path))
	rec = nil
	music(true)
end

function snd(name, state)
	if rec then warn("already logging '" .. rec.name .. "'; call sndstop() first"); return end
	if type(name) ~= "string" or not name:match("^[%w_%-]+$") then warn('use a name like "andy_scop"'); return end
	if not emu or not emu:getGameCode():find(GAME, 1, true) then warn("load Advance Wars 2 (USA) first"); return end
	if state then
		local ok, res
		if type(state) == "number" then ok, res = pcall(emu.loadStateSlot, emu, state, 0)
		else ok, res = pcall(emu.loadStateFile, emu, state, 0) end
		if not ok or res == false then warn("could not load state " .. tostring(state)); return end
	end
	os.execute('mkdir -p "' .. OUT .. '"')
	local path = OUT .. "/" .. name .. ".tsv"
	local f, err = io.open(path, "w")
	if not f then warn("cannot write " .. path .. ": " .. tostring(err)); return end
	f:write("frame\tevent\tplayer\tsong\n")
	rec = { name = name, path = path, f = f, n = 0, starts = 0, prev = {}, players = { MUSIC } }
	for _, a in ipairs(SFX) do rec.players[#rec.players + 1] = a end
	for _, a in ipairs(rec.players) do rec.prev[a] = readPlayer(a) end
	music(false)
	log("logging '" .. name .. "'. Start Record A/V now, then use the power; sndstop() when done")
end

if _SOUND_FRAME_CB then callbacks:remove(_SOUND_FRAME_CB) end
_SOUND_FRAME_CB = callbacks:add("frame", onFrame)
log('ready. Example: snd("andy_scop", 2)')
