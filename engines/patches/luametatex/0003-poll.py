"""0003 -- `poll` in macro expansion and in Lua; the library `texforge`, LuaMetaTeX
(docs/04-engine-abi.md §3).

What: as LuaTeX's 0003.  When any TeXforge mode is on,
  * every call of tex_aux_macro_call decrements tf_ctl.poll; when it reaches
    zero the engine calls the import tf_poll(), which returns the number of
    expansions until the next call -- or does not return: the host throws,
    and the run is abandoned;
  * the main Lua state gets a count hook (LUA_MASKCOUNT) that calls tf_poll()
    every TF_LUA_POLL_COUNT instructions; coroutines made later inherit it.
    ConTeXt runs much of its work in Lua, so this is the poll that matters
    most here;
  * the same place makes the global table `texforge`, the Lua library of
    engines/src/tf_glue_luametatex.c that TeXforge's Lua module
    (engines/src/tf-lmtx.lua, loaded by the --lua stub) uses to reach the
    host: lines (0004's job), PDF objects and pages (0008, 0009, 0011).  The
    module takes what it needs into locals and removes the global before the
    document runs.

Both are made only if the mode is nonzero when the Lua state is made (at
start-up, before the --lua file and the format), so that mode 0 runs exactly
as the stock program; the library only with TF_MODE_LINES, TF_MODE_DIAG or
TF_MODE_PREVIEW, the module's modes, so that a whole run with the clock alone
(ConTeXt's own stub) has no `texforge` among its globals.
"""

insert_after('source/tex/texexpand.c', '# include "luametatex.h"', '''
# include "tf_luametatex.h"   /* TeXforge 0003 */
''')

insert_after('source/tex/texexpand.c', '''
static void tex_aux_macro_call(halfword cs, halfword cmd, halfword chr)
{''', '''
    if (tf_mode() && --tf_ctl_block.poll <= 0)   /* TeXforge 0003: let the host look at the clock */
        tf_ctl_block.poll = tf_poll();''')

insert_after('source/lua/lmtenginelib.c', '# include "luametatex.h"', '''
# include "tf_luametatex.h"   /* TeXforge 0003 */
''')

edit('source/lua/lmtenginelib.c', '''
        lua_createtable(L, 0, 0);
        lua_setglobal(L, "texconfig");''', '''
        if (tf_mode())   /* TeXforge 0003: the count hook and the library texforge */
            tf_lmtx_lua_open(L);
        lua_createtable(L, 0, 0);
        lua_setglobal(L, "texconfig");''')
