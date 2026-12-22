"""0016 and 0061 -- Stat reason, LuaMetaTeX (docs/04-engine-abi.md §4.2).

What: as LuaTeX's 0016 and 0061, in LuaMetaTeX's own file library
(luarest/lmtfilelib.c): lfs.attributes(name, "mode") stays an existence
probe; lfs.attributes(name, "size") calls tf_stat_hint(2) before its stat
(the size alone, reported as `size`); lfs.attributes with any other member,
or the whole table, calls tf_stat_hint(1) (reported as `full`: size and time).
lfs.isfile, lfs.isdir and the directory walk stay probes.

Why: ConTeXt looks at modification times (its caches, the .tuc) and sizes
through lfs.attributes; without the hint the journal would take them for
existence tests and miss a change of time or size.  One file for both
numbers: they touch the same lines, and in LuaTeX they are split only because
0061 came later.  (0015, who asked for a size, is not ported: it narrows
expl3's readers of a file's size, and ConTeXt has none; a size is then
reported as `size`.)
"""

insert_after('source/luarest/lmtfilelib.c', '# include "../utilities/auxfile.h"', '''
# include "tf_luametatex.h"   /* TeXforge 0016 */
''')

edit('source/luarest/lmtfilelib.c', '''
        const char *file = luaL_checkstring(L, 1);
        if (get_stat(file, &info)) {
            /* bad news */''', '''
        const char *file = luaL_checkstring(L, 1);
        if (tf_mode()) {   /* TeXforge 0016, 0061: what the stat below observes */
            const char *m = lua_type(L, 2) == LUA_TSTRING ? lua_tostring(L, 2) : NULL;
            tf_stat_hint(m && strcmp(m, "mode") == 0 ? 0 : m && strcmp(m, "size") == 0 ? 2 : 1);
        }
        if (get_stat(file, &info)) {
            /* bad news */''')
