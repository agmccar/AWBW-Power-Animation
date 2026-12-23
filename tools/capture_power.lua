-- capture_power.lua: mGBA 0.10.x script for the AWBW power-animation project.
--
-- Records the raw GBA video state every frame while you play through a CO Power,
-- so decode_capture.py can rebuild the sprite (OBJ) layer exactly, frame by frame.
--
-- Per frame it saves:
--   OAM      1 KiB   sprite attribute table (positions, tiles, flips, affine params)
--   palette  1 KiB   BG + OBJ palettes (shows palette-based flashes)
--   io       0x60 B  display / blend / window registers (DISPCNT, BLDCNT, BLDALPHA, ...)
--   OBJ VRAM 32 KiB  sprite tiles (0x06010000-0x06017FFF), stored only when it changes
--   BG VRAM  64 KiB  background tiles and maps (0x06000000-0x0600FFFF), stored only when it changes
--   screenshot       optional, the frame as displayed (ground truth)
-- Plus full WRAM/IWRAM snapshots at the start and end, for later digging.
--
-- Usage (mGBA: Tools -> Scripting... -> File -> Load script -> this file), then in the
-- scripting window's input line:
--   cap("andy_cop", 1)      load save-state slot 1, then start recording
--   cap("andy_cop")         start recording from the current moment (no state load)
--   stop()                  stop recording (it also stops by itself after CFG.maxFrames)
--   status()                show what's going on
--   CFG.screenshots = false (etc.) to change options before cap()
--
-- Then play normally: pick Power/Super, press A through the dialogue, and let the
-- effect finish. Call stop() once the map is back to normal.
--
-- Output: <project>/captures/<name>/  (this script is expected in <project>/tools/)

CFG = CFG or {
	maxFrames = 2400,     -- auto-stop after this many frames (~40 s)
	screenshots = true,   -- save shots/NNNNN.png every frame
	vram = true,          -- save OBJ VRAM when it changes
	bgvram = true,        -- save BG VRAM when it changes
	snapshotRam = true,   -- WRAM/IWRAM dumps at start and end
}
-- CFG survives re-loading the script, so one made by an older version lacks this option.
if CFG.bgvram == nil then CFG.bgvram = true end

local OAM_SIZE, PAL_SIZE, IO_SIZE = 0x400, 0x400, 0x60
local OBJ_VRAM_OFF, OBJ_VRAM_SIZE = 0x10000, 0x8000
local BG_VRAM_SIZE = 0x10000

local function scriptDir()
	-- Called directly (not through pcall): level 1 must be this file's own code.
	if debug and debug.getinfo then
		local info = debug.getinfo(1, "S")
		if info and info.source then
			return info.source:match("^@(.*)[/\\][^/\\]*$")
		end
	end
	return nil
end

local SCRIPT_DIR = scriptDir()
-- Set CFG.outRoot = "/abs/path/to/captures" before cap() to override.
local function outRoot()
	if CFG.outRoot then return CFG.outRoot end
	if SCRIPT_DIR then return SCRIPT_DIR .. "/../captures" end
	return nil
end

local rec = nil      -- active recording state
-- The callback id is a global so that re-loading this script replaces the old callback
-- instead of stacking a second one.
_CAPTURE_FRAME_CB = _CAPTURE_FRAME_CB

local function log(msg) console:log("[capture] " .. msg) end
local function warn(msg) console:warn("[capture] " .. msg) end

local function mkdirp(path)
	-- os.execute is available in mGBA's Lua; quote the path for spaces.
	local ok = pcall(os.execute, 'mkdir -p "' .. path .. '"')
	return ok
end

local function canWrite(path)
	local f = io.open(path .. "/.probe", "wb")
	if not f then return false end
	f:close()
	os.remove(path .. "/.probe")
	return true
end

-- Read a block from a memory domain, falling back to the bus address.
local function readDomain(domain, offset, size, busBase)
	local mem = emu.memory and emu.memory[domain]
	if mem then
		local ok, data = pcall(mem.readRange, mem, offset, size)
		if ok and data and #data == size then return data end
	end
	return emu:readRange(busBase + offset, size)
end

local function jsonStr(s)
	s = tostring(s or "")
	return '"' .. s:gsub('\\', '\\\\'):gsub('"', '\\"') .. '"'
end

local function writeMeta(r, finished)
	local f = io.open(r.dir .. "/meta.json", "w")
	if not f then return end
	local title, code = "", ""
	pcall(function() title = emu:getGameTitle() end)
	pcall(function() code = emu:getGameCode() end)
	f:write("{\n")
	f:write('  "format": "awbw-power-capture/1",\n')
	f:write('  "name": ' .. jsonStr(r.name) .. ',\n')
	f:write('  "slot": ' .. tostring(r.slot or "null") .. ',\n')
	f:write('  "game_title": ' .. jsonStr(title) .. ',\n')
	f:write('  "game_code": ' .. jsonStr(code) .. ',\n')
	f:write('  "frames": ' .. r.count .. ',\n')
	f:write('  "vram_blocks": ' .. r.vramBlocks .. ',\n')
	f:write('  "bgvram_blocks": ' .. r.bgBlocks .. ',\n')
	f:write('  "bg_vram_size": ' .. BG_VRAM_SIZE .. ',\n')
	f:write('  "finished": ' .. tostring(finished) .. ',\n')
	f:write('  "screenshots": ' .. tostring(r.shots) .. ',\n')
	f:write('  "fps": 59.7275,\n')
	f:write('  "oam_size": ' .. OAM_SIZE .. ',\n')
	f:write('  "pal_size": ' .. PAL_SIZE .. ',\n')
	f:write('  "io_size": ' .. IO_SIZE .. ',\n')
	f:write('  "obj_vram_offset": ' .. OBJ_VRAM_OFF .. ',\n')
	f:write('  "obj_vram_size": ' .. OBJ_VRAM_SIZE .. '\n')
	f:write("}\n")
	f:close()
end

local function snapshotRam(r, tag)
	if not CFG.snapshotRam then return end
	local blocks = {
		{ "wram", 0, 0x40000, 0x02000000 },
		{ "iwram", 0, 0x8000, 0x03000000 },
	}
	for _, b in ipairs(blocks) do
		local ok, data = pcall(readDomain, b[1], b[2], b[3], b[4])
		if ok and data then
			local f = io.open(r.dir .. "/" .. b[1] .. "_" .. tag .. ".bin", "wb")
			if f then f:write(data); f:close() end
		end
	end
end

local function finish(reason)
	if not rec then return end
	local r = rec
	rec = nil
	snapshotRam(r, "end")
	r.oam:close(); r.pal:close(); r.io:close(); r.vramf:close(); r.bgf:close(); r.index:close()
	writeMeta(r, true)
	log(string.format("stopped (%s): %d frames, %d OBJ + %d BG VRAM blocks -> %s",
		reason, r.count, r.vramBlocks, r.bgBlocks, r.dir))
end

local function onFrame()
	local r = rec
	if not r then return end

	local oam = readDomain("oam", 0, OAM_SIZE, 0x07000000)
	local pal = readDomain("palette", 0, PAL_SIZE, 0x05000000)
	local io_ = readDomain("io", 0, IO_SIZE, 0x04000000)
	r.oam:write(oam)
	r.pal:write(pal)
	r.io:write(io_)

	local block = r.vramBlocks - 1
	if CFG.vram then
		local vram = readDomain("vram", OBJ_VRAM_OFF, OBJ_VRAM_SIZE, 0x06000000)
		if vram ~= r.lastVram then
			r.vramf:write(vram)
			r.lastVram = vram
			r.vramBlocks = r.vramBlocks + 1
			block = r.vramBlocks - 1
		end
	end

	if CFG.bgvram then
		local bg = readDomain("vram", 0, BG_VRAM_SIZE, 0x06000000)
		if bg ~= r.lastBg then
			r.bgf:write(bg)
			r.lastBg = bg
			r.bgBlocks = r.bgBlocks + 1
		end
	end

	local shot = 0
	if r.shots then
		local path = string.format("%s/shots/%05d.png", r.dir, r.count)
		local ok = pcall(emu.screenshot, emu, path)
		if ok then shot = 1 else
			r.shots = false
			warn("screenshot failed; continuing without screenshots")
		end
	end

	local keys = 0
	pcall(function() keys = emu:getKeys() end)
	r.index:write(string.format("%d\t%d\t%d\t%d\t%d\t%d\n",
		r.count, emu:currentFrame(), block, keys, shot, r.bgBlocks - 1))

	r.count = r.count + 1
	if r.count % 300 == 0 then
		writeMeta(r, false)
		log(string.format("%d frames...", r.count))
	end
	if r.count >= CFG.maxFrames then finish("maxFrames") end
end

function cap(name, slot)
	if rec then
		warn("already recording '" .. rec.name .. "'; call stop() first")
		return
	end
	if type(name) ~= "string" or not name:match("^[%w_%-]+$") then
		warn('give a name made of letters, digits, _ or -, e.g. cap("andy_cop", 1)')
		return
	end

	local root = outRoot()
	if not root then
		warn('could not work out where this script lives; set CFG.outRoot = "/path/to/power_animation/captures" and try again')
		return
	end
	local dir = root .. "/" .. name
	mkdirp(dir .. "/shots")
	if not canWrite(dir) then
		warn("cannot write to " .. dir .. " (create it by hand and try again)")
		return
	end
	local existing = io.open(dir .. "/oam.bin", "rb")
	if existing then
		existing:close()
		warn("overwriting the existing capture in " .. dir)
	end

	if slot then
		-- flags 0: core state only (do not touch cartridge save data / RTC)
		local ok, err = pcall(emu.loadStateSlot, emu, slot, 0)
		if not ok then
			warn("loadStateSlot(" .. tostring(slot) .. ") failed: " .. tostring(err))
			return
		end
		log("loaded state slot " .. slot)
	end

	local r = {
		name = name, slot = slot, dir = dir, count = 0, vramBlocks = 0, bgBlocks = 0,
		lastVram = nil, shots = CFG.screenshots,
	}
	r.oam = assert(io.open(dir .. "/oam.bin", "wb"))
	r.pal = assert(io.open(dir .. "/pal.bin", "wb"))
	r.io = assert(io.open(dir .. "/io.bin", "wb"))
	r.vramf = assert(io.open(dir .. "/vram.bin", "wb"))
	r.bgf = assert(io.open(dir .. "/bgvram.bin", "wb"))
	r.index = assert(io.open(dir .. "/frames.tsv", "w"))
	r.index:write("idx\temu_frame\tvram_block\tkeys\tshot\tbg_block\n")
	snapshotRam(r, "start")
	writeMeta(r, false)
	rec = r
	log("recording '" .. name .. "' -> " .. dir .. "  (stop() when done)")
end

function stop()
	if not rec then log("not recording"); return end
	finish("stop()")
end

function status()
	if rec then
		log(string.format("recording '%s': %d frames, %d VRAM blocks", rec.name, rec.count, rec.vramBlocks))
	else
		log("idle. Output root: " .. tostring(outRoot()))
	end
	log(string.format("CFG: maxFrames=%d screenshots=%s vram=%s bgvram=%s snapshotRam=%s",
		CFG.maxFrames, tostring(CFG.screenshots), tostring(CFG.vram), tostring(CFG.bgvram), tostring(CFG.snapshotRam)))
end

if _CAPTURE_FRAME_CB then callbacks:remove(_CAPTURE_FRAME_CB) end
_CAPTURE_FRAME_CB = callbacks:add("frame", onFrame)
log('ready. Example: cap("andy_cop", 1) ... stop()')
if outRoot() then
	log("output root: " .. outRoot())
else
	warn('could not detect the script folder; set CFG.outRoot = "/path/to/power_animation/captures"')
end
