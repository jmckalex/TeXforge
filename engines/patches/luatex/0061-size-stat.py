"""0061 -- A stat() for the size alone says so (docs/05-vfs-and-journal.md §5).

What: lfs.attributes(file, "size") gives tf_stat_hint(2), not 0016's
tf_stat_hint(1): the stat() that follows observes the file's size and not its
time.  (tf_size_asker.h's own full stats, for the same function, give 2 as
well.)  pdftexcmds' \\pdf@filesize in LuaTeX opens the file and seeks to its
end, which the host already records as the size alone.

Why: a project file's time, as the host answers it, is the session's date,
so the journal counts a full stat of a project file as a read of the date
(docs/06 §7).  A size asked for (expl3's \\file_size:n, LaTeX's file lookup
when patch 0015 cannot narrow it) must not count as one.
"""

edit('luatexdir/luafilesystem/src/lfs.c', '''
        tf_stat_hint(tf_mode() != 0 && !(lua_isstring(L, 2) && strcmp(lua_tostring(L, 2), "mode") == 0));''', '''
        /* TeXforge 0061: 2, the size alone */
        tf_stat_hint(tf_mode() == 0 || (lua_isstring(L, 2) && strcmp(lua_tostring(L, 2), "mode") == 0) ? 0
                     : lua_isstring(L, 2) && strcmp(lua_tostring(L, 2), "size") == 0 ? 2 : 1);''')
