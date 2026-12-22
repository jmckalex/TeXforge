#!/bin/bash
# Makes fixed copies of two MkIV Lua files under <out> (a tree for TEXMFHOME), for LuaTeX.
# trac-vis.lua: TeX Live 2025's copy (ConTeXt 2025.08.17) with
# its do-block at lines 1238-1541 turned into a function called at once, so that no Lua function
# has more than 200 locals (LuaTeX's Lua 5.3 limit). Nothing else changes.
set -eu
OUT=$1; TL=${TL:-/usr/local/texlive/2025}
F=$TL/texmf-dist/tex/context/base/mkiv/trac-vis.lua
mkdir -p "$OUT/tex/context/base/mkiv"
awk 'NR==1238 && $0=="do" {print "(function()"; next} NR==1541 && $0=="end" {print "end)()"; next} {print}' "$F" > "$OUT/tex/context/base/mkiv/trac-vis.lua"
[ "$(diff "$F" "$OUT/tex/context/base/mkiv/trac-vis.lua" | grep -c '^[<>]')" = 4 ] || { echo "trac-vis.lua has changed shape" >&2; exit 1; }

# node-syn.lua: ConTeXt writes SyncTeX itself, as <job>.synctex, with LuaTeX's own SyncTeX off;
# at the end of the run LuaTeX's synctex.c then removes <job>.synctex. Write <job>.syncctx
# instead; the driver renames it afterwards (mtx-context once did, in code now commented out).
S=$TL/texmf-dist/tex/context/base/mkiv/node-syn.lua
python3 -I - "$S" "$OUT/tex/context/base/mkiv/node-syn.lua" <<'PY'
import sys
src = open(sys.argv[1]).read()
old = 'sncfile = replacesuffix(tex.jobname,"synctex")'
new = 'sncfile = replacesuffix(tex.jobname,"syncctx")'
assert src.count(old) == 1, "node-syn.lua has changed shape"
open(sys.argv[2], 'w').write(src.replace(old, new))
PY
