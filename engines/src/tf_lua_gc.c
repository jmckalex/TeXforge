/*
 * TeXforge: LuaTeX's Lua collector, for the host between runs (docs/04-engine-abi.md §10).
 *
 * Lua's incremental collector writes a byte in every live object twice a cycle (marking, then
 * sweeping), so a checkpoint taken during a cycle has a large delta, and so does the next one. The
 * host can ask what phase the collector is in, and run a full collection, at a quiescent point:
 * nothing of Lua's is on the C stack there (the nesting guard of patch 0001), so this is the same
 * as a collectgarbage() call at the top of a \directlua.
 *
 * Compiled with lstate.c's flags (global_State's layout depends on them), against the Lua 5.3 in
 * LuaTeX's tree.
 */
#include "lua.h"
#include "lstate.h"

extern lua_State *Luas;   /* luastuff.c: the main Lua state */

/*
 * op 0: the collector's state (lstate.h: 0 propagate, 1 atomic, 2-5 the sweep phases
 *       swpallgc, swpfinobj, swptobefnz, swpend, 6 callfin, 7 pause);
 * op 1: a full collection (lua_gc LUA_GCCOLLECT), then op 0;
 * op 2: KiB in use (LUA_GCCOUNT);
 * -1 when there is no Lua state yet or op is unknown.
 */
__attribute__((used)) int tf_lua_gc(int op)
{
    if (Luas == NULL)
        return -1;
    switch (op) {
    case 0:
        return G(Luas)->gcstate;
    case 1:
        lua_gc(Luas, LUA_GCCOLLECT, 0);
        return G(Luas)->gcstate;
    case 2:
        return lua_gc(Luas, LUA_GCCOUNT, 0);
    default:
        return -1;
    }
}
