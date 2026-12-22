-- tf-lmtx.lua -- TeXforge's Lua module for ConTeXt LMTX (docs/04-engine-abi.md, "LuaMetaTeX").
--
-- LuaMetaTeX reads every file through ConTeXt's Lua and ConTeXt writes its PDF in Lua, so what
-- LuaTeX's patches 0004 and 0007-0011 do in C is done here, in ConTeXt's Lua, without changing
-- any file of ConTeXt's.  The host runs the engine with
--
--     --fmt=<dir>/cont-en.fmt --lua=<this file>
--
-- in place of ConTeXt's own --lua=<dir>/cont-en.lui.  This file loads that stub (the format's
-- name with .lui for .fmt), which sets texconfig.init; when the engine calls texconfig.init,
-- after the format is loaded, ConTeXt's init runs first, then what the mode asks for:
--
--   TF_MODE_LINES    files ConTeXt reads as text come from the host line by line (0004): the
--                    host sees which lines have been read, and the engine's line boundaries
--                    (patch 0002) know the file;
--   TF_MODE_DIAG     the engine reports each error with its file and line (patch 0006), and
--                    the log's report of an error no longer reads the whole file again;
--   TF_MODE_PREVIEW  the PDF is written uncompressed and without object streams (0007), each
--                    object is reported where it starts (0008), and at the end of each page its
--                    fonts and its page dictionary are written and the page is reported (0009,
--                    0010).
--
-- The engine library `texforge` (engines/src/tf_glue_luametatex.c) exists only when the host
-- set a mode; it is taken into a local here and the global removed before anything of
-- ConTeXt's runs.  It opens nothing for writing, starts no process and reads nothing io.open
-- could not: this module gives ConTeXt's Lua no access it did not have.

local tf = texforge
texforge = nil

local type, next, pcall, tostring, tonumber = type, next, pcall, tostring, tonumber
local find, match, sub = string.find, string.match, string.sub

local mode = tf and tf.mode() or 0
local MODE_LINES, MODE_DIAG, MODE_PREVIEW = 2, 8, 16
local function on(m) return mode & m ~= 0 end

-- ConTeXt's stub, next to the format.
local lui
for _, a in next, arg or { } do
    local f = type(a) == "string" and match(a, "^%-%-fmt=(.+)$")
    if f then lui = (match(f, "^(.*)%.fmt$") or f) .. ".lui" end
end
local stub, why = lui and loadfile(lui)
if not stub then
    print("tf-lmtx: cannot load ConTeXt's stub " .. tostring(lui) .. ": " .. tostring(why))
    os.exit(1)
end
stub()

if mode == 0 then return end

-- ---------------------------------------------------------------- lines (0004)

-- resolvers.openers.file, ConTeXt's opener of plain files (data-fil.lmt), reads a whole file
-- and hands TeX its lines from a table (data-tex.lua's textopener).  In its place: the same
-- handler, its lines read from the host one at a time with texforge.readline, when that gives
-- the same lines -- that is, when nothing would change the file as a whole first:
--   * no file action other than luat-mac's two is enabled, and they would do nothing: the
--     file's suffix is none of mkvi, mklx, mkix, mkxi and its first line does not name a macro
--     kind ("% macros=mkvi", luat-mac's checker, which looks at the first line only);
--   * the file is not UTF-16 or UTF-32 (its byte order mark, in the first line).
-- Lines are split as data-tex splits them (CR LF, CR, LF) and as the host does; a last empty
-- line is not a line in either.  Otherwise the stock opener reads the file.

local function install_lines()
    local resolvers   = resolvers
    local openers     = resolvers.openers
    local helpers     = openers.helpers
    local fileactions = helpers.textfileactions
    local lineactions = helpers.textlineactions
    local stock       = openers.file
    local openlines, readline, closelines = tf.openlines, tf.readline, tf.closelines
    local pushinputname, popinputname = resolvers.pushinputname, resolvers.popinputname
    local utffiletype = utf.filetype
    local filesuffix  = file.suffix
    local wide = { ["utf-16-be"] = true, ["utf-16-le"] = true, ["utf-32-be"] = true, ["utf-32-le"] = true }
    local idle = { ["resolvers.macros.processmk"] = true, ["resolvers.macros.processmkvi"] = true }
    local macrosuffix = { mkvi = true, mklx = true, mkix = true, mkxi = true }

    local function onlyidleactions()
        local order, list, gskip, askip = fileactions.order, fileactions.list, fileactions.gskip, fileactions.askip
        for i = 1, #order do
            local group = order[i]
            if not gskip[group] then
                local actions = list[group]
                for j = 1, #actions do
                    local a = actions[j]
                    if not askip[a] and not idle[a] then return false end
                end
            end
        end
        return true
    end

    openers.file = function(specification, filetype)
        local filename = specification.filename
        if not filename or filename == "" or macrosuffix[filesuffix(filename)] or not onlyidleactions() then
            return stock(specification, filetype)
        end
        local fd = openlines(filename)
        if not fd then
            return stock(specification, filetype)
        end
        local first = readline(fd)
        local coding = utffiletype(first or "")
        if wide[coding] or (first and sub(first, 1, 1) == "%" and find(first, "macros", 1, true)) then
            closelines(fd)
            return stock(specification, filetype)
        end
        pushinputname(filename)
        -- Nothing is read ahead: a line is asked of the host when TeX asks for it (the first
        -- one is read at the open, as TeX reads it then), so that the host's frontier is
        -- exactly what TeX has read.  Only endoffile, which TeX never calls, looks ahead.
        local currentline = 0
        local ahead, pending = true, first   -- `pending` holds the next line when `ahead`
        local function nextline()
            local line
            if ahead then
                line, ahead, pending = pending, false, nil
            elseif fd then
                line = readline(fd)
            end
            if line ~= nil then
                currentline = currentline + 1
            end
            return line
        end
        local handler
        handler = {
            filename  = filename,
            gotoline  = function(self, n)   -- \read ... line n (syst-lua.lmt)
                if n - 1 < currentline then   -- back: from the start again
                    if fd then closelines(fd) end
                    fd = openlines(filename)
                    currentline, ahead, pending = 0, false, nil
                end
                while currentline < n - 1 and nextline() ~= nil do end
            end,
            endoffile = function()
                if not ahead then
                    pending = fd and readline(fd) or nil
                    ahead = true
                end
                return pending == nil
            end,
            close     = function()
                popinputname()
                if fd then closelines(fd) fd = nil end
                ahead, pending = false, nil
            end,
            reader    = function(self)
                local content = nextline()
                if content == nil or content == "" then
                    return content
                end
                local runner = lineactions.runner
                if runner then
                    return runner(content, filename, currentline, nil, coding) or content
                end
                return content
            end,
        }
        setmetatable(handler, { __index = function(t, k) if k == "currentline" then return currentline end end })
        return handler
    end
end

-- ---------------------------------------------------------------- errors

-- Whether an error ends the run is ConTeXt's own directive, which the host sets as for its whole
-- runs (system.quitonerror=no: TeX carries on, a fatal Lua error still ends the run), so that a
-- live run and a whole run of the same text end alike.  One thing differs: the report of an
-- error shows the lines around it by reading the whole source file again (trac-deb.lmt's
-- tracers.showlines), which would tell the host that the run depends on all of the file.  Here
-- it shows none: the engine has reported the error with its file and line (patch 0006).

local function install_errors()
    if tracers and tracers.showlines then
        tracers.showlines = function() return "" end
    end
end

-- ---------------------------------------------------------------- preview (0007-0010)

local function install_preview()
    local lpdf, drivers = lpdf, drivers
    local tfobject, tfpage = tf.object, tf.page
    local nodes_d = node.direct
    local getbox, getwhd = nodes_d.getbox, nodes_d.getwhd
    local getcount = tex.getcount

    -- 0007: plain objects, plain streams, a classic cross-reference table.  Frozen, so the
    -- document cannot turn compression back on.
    lpdf.setcompression(0, 0, true)

    -- 0008: the PDF file is written through a stand-in for its handle that reports every object
    -- as its first byte is written.  ConTeXt writes an object in one piece, or a stream object
    -- as its dictionary up to "stream\n", its data, and "\nendstream\nendobj\n".
    local maxwritten = 0
    local function standin(real)
        local pos, skip = 0, 0
        local methods = { }
        function methods.write(self, ...)
            for i = 1, select("#", ...) do
                local s = select(i, ...)
                if skip > 0 then
                    skip = skip - 1
                else
                    local num = match(s, "^(%d+) 0 obj\n")
                    if num then
                        num = tonumber(num)
                        tfobject(num, pos)
                        if num > maxwritten then maxwritten = num end
                        if sub(s, -7) == "stream\n" then skip = 2 end
                    end
                end
                pos = pos + #s
                real:write(s)
            end
            return self
        end
        function methods.seek(self, whence, offset)
            local r, e = real:seek(whence, offset)
            if r then pos = r end
            return r, e
        end
        function methods.close(self) return real:close() end
        setmetatable(methods, { __index = function(_, k)
            local f = real[k]
            return f and function(self, ...) return f(real, ...) end
        end })
        return setmetatable({ }, { __index = methods })
    end

    local actions = drivers.instances.pdf.actions
    local prepare, convert = actions.prepare, actions.convert

    actions.prepare = function(driver, ...)
        local open = io.open
        local pdfname = tex.jobname .. ".pdf"
        io.open = function(name, how, ...)
            local f, e = open(name, how, ...)
            if f and name == pdfname and how == "wb" then
                io.open = open
                return standin(f)
            end
            return f, e
        end
        local ok, r = pcall(prepare, driver, ...)
        io.open = open
        if not ok then error(r, 0) end
        return r
    end

    -- 0010: at the end of a page, the fonts it uses, as far as they are used so far: every font
    -- whose set of used glyphs has grown since it was last written is written again, by
    -- ConTeXt's own writer (lpdf.flushfonts), under the same object number.  Glyphs keep the
    -- slots they got when first used (lpdf-lmt.lmt), so a later, larger subset still serves
    -- the pages before it.  At the end of the job ConTeXt writes every font once more.
    local getstreamhash = fonts.handlers.otf.getstreamhash
    local written = { }   -- [stream hash] = glyphs written
    local function flushfonts()
        local used = lpdf.usedcharacters
        local grown = { }
        for fontid, indices in next, used do
            local h = getstreamhash(fontid)
            if h then
                local n = 0
                for _ in next, indices do n = n + 1 end
                if n ~= (written[h] or 0) then grown[h] = n end
            end
        end
        if not next(grown) then return end
        local subset = { }
        for fontid, indices in next, used do
            local h = getstreamhash(fontid)
            if h and grown[h] then subset[fontid] = indices end
        end
        for h, n in next, grown do written[h] = n end
        -- The writer takes the slot allocator off a font's table of used glyphs
        -- (lpdf-emb.lmt's collectindices: "prevent more index allocations"), as it may at
        -- the end of the job; it goes back on for the pages still to come.
        local allocators = { }
        for _, indices in next, subset do allocators[indices] = getmetatable(indices) or false end
        lpdf.usedcharacters = subset
        local ok, e = pcall(lpdf.flushfonts)
        lpdf.usedcharacters = used
        for indices, mt in next, allocators do setmetatable(indices, mt or nil) end
        if not ok then error(e, 0) end
    end

    -- 0009: the page.  ConTeXt registers the page (lpdf-lmt.lmt's registerpage) and then calls
    -- lpdf.finalizepage(true); its attributes are the page dictionary, which ConTeXt writes
    -- only at the end of the job, with the page tree.  Here it is written at the end of the
    -- page as well, with /Parent the object `parent`, reserved once and left free until the
    -- end; the renderer makes that node itself.
    local finalizepage = lpdf.finalizepage
    local converting, captured = false, nil
    local pagesdone, parent, pending, deferred = 0, false, nil, false

    local function handover()
        local q = pending
        pending = nil
        if q then
            local maxobject = maxwritten > parent and maxwritten or parent
            tfpage(q[1], q[2], parent, q[3], q[4], maxobject, q[5], "")
        end
    end

    lpdf.finalizepage = function(shipout, ...)
        if converting and shipout and not captured then
            local n = lpdf.getnofpages()
            if n > pagesdone then
                captured = { n = n, attributes = lpdf.getpageproperties().pageattributes }
            end
        end
        return finalizepage(shipout, ...)
    end

    actions.convert = function(driver, boxnumber, ...)
        local b = getbox(boxnumber)
        local w, h, d = 0, 0, 0
        if b then w, h, d = getwhd(b) end
        local counts = { }
        for i = 0, 9 do counts[i] = getcount(i) end
        -- The page's label is \count0's in TeX (docs/04 tf_page_info); ConTeXt keeps the number it
        -- prints on the page in \userpageno (strc-pag.mkxl) and leaves \count0 alone.
        local ok, user = pcall(getcount, "userpageno")
        if ok and type(user) == "number" then counts[0] = user end
        converting, captured = true, nil
        local ok, e = pcall(convert, driver, boxnumber, ...)
        converting = false
        if not ok then error(e, 0) end
        local c = captured
        captured = nil
        if c then
            flushfonts()
            if not parent then parent = lpdf.reserveobject() end
            local objnum = lpdf.getpagereference(c.n)
            local a = c.attributes
            local p = a.Parent
            a.Parent = lpdf.reference(parent)
            lpdf.flushobject(objnum, a)
            a.Parent = p
            pagesdone = c.n
            pending = { c.n - 1, objnum, w, h + d, counts }
            if not deferred then handover() end
        end
    end

    -- The page is handed over once ConTeXt has finished it (driv-ini.lmt's drivers.convert
    -- calls stop_page_number after the conversion), when the page's SyncTeX sheet is closed
    -- (node-syn.lmt's synctex.stop): the host splits SyncTeX at the page hook.
    local functions = callbacks and callbacks.functions
    local stop = functions and functions.stop_page_number
    if stop then
        deferred = true
        functions.stop_page_number = function(...)
            stop(...)
            handover()
        end
    end
end

-- ---------------------------------------------------------------- after the format

local contextinit = texconfig.init
texconfig.init = function(...)
    if contextinit then contextinit(...) end
    if on(MODE_LINES) then install_lines() end
    if on(MODE_DIAG) then install_errors() end
    if on(MODE_PREVIEW) then install_preview() end
end
