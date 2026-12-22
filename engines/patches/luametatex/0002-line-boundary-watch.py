"""0002 -- Line boundaries and `watch`, LuaMetaTeX (docs/04-engine-abi.md §2.3).

What: as LuaTeX's 0002.  tf_line_boundary() is true at a quiescent point when
the innermost file level of the input stack -- the first level below any
token lists -- is a file whose current line is used up (loc > limit), which
\\endinput is not about to close (force_eof) and which has not ended
(end_of_file_seen), and which TeXforge reads from the host by lines: its
in_stack slot has a descriptor in tf_in_fd.  It sets tf_ctl.line_fd to that
descriptor and tf_ctl.line_no to the level's line + 1.  With tf_ctl.watch
nonzero the quiescent-point test of 0001 also yields, with reason TF_R_LINE,
at the first quiescent point at which a given line is pending.

LuaMetaTeX reads every file through the open_data_file callback, so no level
has a descriptor of its own.  TeXforge's Lua module opens a file it reads by
lines with texforge.openlines, inside that callback; tex_lua_a_open_in
brackets the callback with tf_open_begin and tf_open_end, which bind the
descriptor to the new level's slot, and tex_lua_a_close_in unbinds it.  A
file the module does not read by lines (a UTF-16 file, a file with ConTeXt's
whole-file filters on) has no descriptor and no boundaries.

The other input levels: io_initial_input_code (the first line), Lua's
tex.print and ConTeXt's context() (io_lua_input_code), token input
(\\scantokens and friends); none of them is a file (io_file_input).

Why: line checkpoints near the cursor (docs/07 §3), as in LuaTeX.
"""

insert_after('source/tex/texmaincontrol.c', 'static int tf_quiescent ( void ) ;', '''
static int tf_line_boundary ( void ) ;   /* TeXforge 0002 */
static int tf_line_seen , tf_line_seen_index , tf_line_seen_fd , tf_line_seen_line ;
''')

edit('source/tex/texmaincontrol.c', '''
    if (--tf_ctl_block.countdown > 0 && !tf_ctl_block.event)
        return 0;''', '''
    {
        int boundary = tf_ctl_block.watch && tf_line_boundary();   /* TeXforge 0002 */
        if (!tf_ctl_block.watch)
            tf_line_seen = 0;
        if (--tf_ctl_block.countdown > 0 && !tf_ctl_block.event && !boundary)
            return 0;
        if (!boundary) {
            tf_ctl_block.line_fd = -1;
            tf_ctl_block.line_no = 0;
        }
        tf_ctl_block.reason = boundary ? TF_R_LINE : tf_ctl_block.event ? TF_R_PAGE : TF_R_COUNT;
    }''')

# 0001 set the reason after the guard; it is set above, with TF_R_LINE.
edit('source/tex/texmaincontrol.c', '''
    tf_ctl_block.reason = tf_ctl_block.event ? TF_R_PAGE : TF_R_COUNT;
    tf_ctl_block.history = lmt_error_state.history;
    return 1;''', '''
    tf_ctl_block.history = lmt_error_state.history;
    return 1;''')

# A boundary found at a point where the guard forbids the yield is found again at the next point.
edit('source/tex/texmaincontrol.c', '''
        if (depth != 0) {
            tf_ctl_block.countdown = 1;
            return 0;
        }''', '''
        if (depth != 0) {
            tf_ctl_block.countdown = 1;
            tf_line_seen = 0;   /* TeXforge 0002 */
            return 0;
        }''')

append('source/tex/texmaincontrol.c', '''
/* ---- TeXforge 0002: is a line of a host line stream pending, and is it new? ---- */
static int tf_line_boundary(void)
{
    in_state_record *in = &lmt_input_state.cur_input;
    int k = lmt_input_state.input_stack_data.ptr;
    int slot, fd, line;
    while (in->state == token_list_state && k > 0)      /* token lists: look below them */
        in = &lmt_input_state.input_stack[--k];
    slot = in->index;
    if (in->state == token_list_state                    /* (cannot happen: the bottom level is the first line) */
        || ! io_file_input(in->name)                     /* the first line, Lua's prints, token input */
        || in->loc <= in->limit                          /* still inside the current line */
        || lmt_token_state.force_eof                     /* \\endinput: the file closes, no line is read */
        || slot >= TF_IN_MAX || (fd = tf_in_fd[slot]) < 0  /* not read from the host by lines */
        || lmt_input_state.in_stack[slot].end_of_file_seen) {
        tf_line_seen = 0;
        return 0;
    }
    line = slot == lmt_input_state.in_stack_data.ptr ? lmt_input_state.input_line
                                                     : lmt_input_state.in_stack[slot + 1].line;
    if (tf_line_seen && tf_line_seen_index == slot && tf_line_seen_fd == fd && tf_line_seen_line == line)
        return 0;                                        /* this line was reported already */
    tf_line_seen = 1;
    tf_line_seen_index = slot;
    tf_line_seen_fd = fd;
    tf_line_seen_line = line;
    tf_ctl_block.line_fd = fd;
    tf_ctl_block.line_no = line + 1;
    return 1;
}
''')

insert_after('source/tex/texfileio.c', '# include "luametatex.h"', '''
# include "tf_luametatex.h"   /* TeXforge 0002 */
''')

edit('source/tex/texfileio.c', '''
        int k = lmt_run_and_save_callback(lmt_lua_state.lua_instance, callback_id, "S->", fn);
        lmt_input_state.in_stack[lmt_input_state.cur_input.index].input_file_callback_id = k;
        return k > 0;''', '''
        int k;
        tf_open_begin();   /* TeXforge 0002: the descriptor texforge.openlines gives in the callback */
        k = lmt_run_and_save_callback(lmt_lua_state.lua_instance, callback_id, "S->", fn);
        tf_open_end(lmt_input_state.cur_input.index, k > 0);
        lmt_input_state.in_stack[lmt_input_state.cur_input.index].input_file_callback_id = k;
        return k > 0;''')

edit('source/tex/texfileio.c', '''
void tex_lua_a_close_in()
{
    int k = lmt_input_state.in_stack[lmt_input_state.cur_input.index].input_file_callback_id;''', '''
void tex_lua_a_close_in()
{
    int k = lmt_input_state.in_stack[lmt_input_state.cur_input.index].input_file_callback_id;
    tf_close_slot(lmt_input_state.cur_input.index);   /* TeXforge 0002 */''')
