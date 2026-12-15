"""0003 -- `poll` in macro expansion and in Lua, LuaTeX (docs/04-engine-abi.md §3, §10).

What: when any TeXforge mode is on,
  * every call of macro_call decrements tf_ctl.poll; when it reaches zero the
    engine calls the import tf_poll(), which returns the number of expansions
    until the next call -- or does not return: the host throws, and the run
    is abandoned (as pdfTeX's 0003);
  * the main Lua state gets a count hook (lua_sethook, LUA_MASKCOUNT) that
    calls tf_poll() every TF_LUA_POLL_COUNT virtual-machine instructions.
    Coroutines created later inherit it (lua_newthread copies the hook).

Why: `\\def\\a{\\a}\\a` never reaches a quiescent point, and neither does
`\\directlua{while true do end}`: a Lua loop expands no macro either.  The
count hook is the one place every Lua loop passes through.  When the host
throws from inside it, the exception unwinds through luaV_execute and every
C frame below it (Emscripten's invoke_* wrappers rethrow anything that is
not a longjmp), so Lua's own error handling never sees it; the instance is
garbage and the host restores a checkpoint, as after a TeX loop.

The hook is installed only if the mode is nonzero when the Lua state is made
(at start-up, before the format is loaded), so that mode 0 runs exactly as
the stock program: with a count hook every instruction goes through
luaG_traceexec.  What that costs is measured in handover/engine-luatex.md.

A document cannot remove the hook unless shell escape is unrestricted or
--luadebug is given: otherwise luatex-core.lua strips the debug library down
to debug.traceback, so there is no debug.sethook.
"""

insert_after('luatexdir/tex/expand.c', '#include "ptexlib.h"', '''
#include "tf_luatex.h"   /* TeXforge 0003 */
''')

insert_after('luatexdir/tex/expand.c', '''
    int match_chr = 0;
    warning_index = cur_cs;''', '''
    if (tf_mode() && --tf_ctl_block.poll <= 0)   /* TeXforge 0003: let the host look at the clock */
        tf_ctl_block.poll = tf_poll();''')

insert_after('luatexdir/lua/luastuff.c', 'lua_State *Luas = NULL;', '''

#include "tf_luatex.h"   /* TeXforge 0003 */

/* TeXforge 0003: every TF_LUA_POLL_COUNT Lua instructions, let the host look at the clock. */
static void tf_lua_count_hook(lua_State *L, lua_Debug *ar)
{
    (void) L;
    (void) ar;
    (void) tf_poll();
}
''')

edit('luatexdir/lua/luastuff.c', '''
    lua_createtable(L, 0, 0);
    lua_setglobal(L, "texconfig");
    Luas = L;''', '''
    lua_createtable(L, 0, 0);
    lua_setglobal(L, "texconfig");
    if (tf_mode())   /* TeXforge 0003 */
        lua_sethook(L, tf_lua_count_hook, LUA_MASKCOUNT, TF_LUA_POLL_COUNT);
    Luas = L;''')
