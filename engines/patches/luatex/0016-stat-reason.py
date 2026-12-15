"""0016 -- Stat reason for lfs.attributes, LuaTeX (docs/04-engine-abi.md §4.2).

What: lfs.attributes (and lfs.symlinkattributes) call tf_stat_hint(1) before
their stat() and tf_stat_hint(0) after it, unless only the "mode" attribute is
asked for (lfs.attributes(f, "mode"), which is how lualibs' lfs.isdir and
lfs.isfile and luaotfload ask whether a path exists): that observes existence
and kind only, a probe.

Why: TFFS reports every lookup to the VFS as a probe; a stat whose size or
time the document can see must be journaled as `full`, or an edit that
changes only a file's size or time would not invalidate what depends on it.
In LuaTeX that is lfs.attributes: pdftexcmds implements \\pdf@filesize and
\\pdf@filemoddate with it, and luaotfload compares font files' times with its
cache.  (pdfTeX's 0016 hints getfilesize and getfilemoddate; LuaTeX has no
such primitives.)
"""

insert_after('luatexdir/luafilesystem/src/lfs.c', '#include "lfs.h"', '''
#include "tf_luatex.h"   /* TeXforge 0016 */
''')

edit('luatexdir/luafilesystem/src/lfs.c', '''
        const char *file = luaL_checkstring (L, 1);
        int i;

        if (st(file, &info)) {''', '''
        const char *file = luaL_checkstring (L, 1);
        int i, failed;

        /* TeXforge 0016: size and times are observed unless only the mode is asked for */
        tf_stat_hint(tf_mode() != 0 && !(lua_isstring(L, 2) && strcmp(lua_tostring(L, 2), "mode") == 0));
        failed = st(file, &info);
        tf_stat_hint(0);
        if (failed) {''')
