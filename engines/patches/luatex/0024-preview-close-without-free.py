"""0024 -- Preview: closing the Lua state at the end of a run gives its memory back to nobody,
LuaTeX (docs/04-engine-abi.md §7.4).

What: with TF_MODE_PREVIEW, tf_finish (0001) closes the Lua state with tf_lua_closing set, and
while it is set LuaTeX's Lua allocator (my_luaalloc) does not call free for a block Lua releases.
Everything else in lua_close happens as before: every pending finalizer runs, in the same order
(io's handles close and flush their files, as in the stock program), the sweep walks every
object, and the allocator still counts the bytes released (luastate_bytes).  Only the C heap is
not told that the blocks are free.

Why it is safe: after tf_finish the instance never runs again on that memory.  A finished
engine cannot be booted again (Engine.boot wants a new one) nor run (EngineHost.slice wants a
host that is 'ready', which only a boot of a new engine or a checkpoint's restore makes), and a
restore writes the whole memory back.  So the blocks are never handed out again, and nothing
reads the allocator's lists before they are replaced.  Nothing more is allocated than before
(the blocks were already there), so the most memory the run used does not change; it is only
not given back to an allocator that would be thrown away.  A run in another mode, and an
engine-ended run (errors.c's lua_close), close the stock way.

Why: freeing the Lua state block by block took about 20 ms at the end of every run of
corpus/fontspec (luaotfload's font tables are hundreds of thousands of blocks), time in which
the engine could not take the next keystroke, and it wrote to pages the next restore then had
to copy back.
"""

# ---------------------------------------------------------------- luastuff.c

insert_after('luatexdir/lua/luastuff.c', 'lua_State *Luas = NULL;', '''
int tf_lua_closing = 0;   /* TeXforge 0024: tf_finish is closing the Lua state; Lua's frees are not passed on */
''')

edit('luatexdir/lua/luastuff.c', '''
    (void) ud;
    if (nsize == 0)
        free(ptr);
    else
        ret = realloc(ptr, nsize);''', '''
    (void) ud;
    if (nsize == 0) {
        if (!tf_lua_closing)   /* TeXforge 0024 */
            free(ptr);
    } else
        ret = realloc(ptr, nsize);''')

# ---------------------------------------------------------------- maincontrol.c (tf_finish, 0001)

edit('luatexdir/tex/maincontrol.c', '''
    ready_already = 0;
    lua_close(Luas);
    fflush(NULL);
    tf_ctl_block.history = history;''', '''
    ready_already = 0;
    {
        extern int tf_lua_closing;   /* TeXforge 0024 (luastuff.c) */
        tf_lua_closing = tf_on(TF_MODE_PREVIEW);
        lua_close(Luas);
        tf_lua_closing = 0;
    }
    fflush(NULL);
    tf_ctl_block.history = history;''')
