"""0002 -- Line boundaries and `watch`, LuaTeX (docs/04-engine-abi.md §2.3).

What: as pdfTeX's 0002.  tf_line_boundary() is true at a quiescent point
when the innermost file level of the input stack -- the first level below any
token lists -- is a real file whose current line is used up (loc > limit) and
which is not about to be closed by \\endinput (force_eof).  It sets
tf_ctl.line_fd to the file's descriptor and tf_ctl.line_no to `line` + 1.
With tf_ctl.watch nonzero the quiescent-point test of 0001 also yields, with
reason TF_R_LINE, at the first quiescent point at which a given line is
pending; the memory of the last line reported is in linear memory.

LuaTeX's input levels: name 0 is the terminal, 1-17 the \\read streams,
18-20 \\scantokens and \\scantextokens pseudo files, 21 text printed from Lua
(tex.print and friends, read like a file); a real file has name > 21.  A file
opened through the open_read_file callback is read by Lua, not through a
descriptor (input_file_callback_id is set): it is not reported, since the
host cannot name it.

Why: line checkpoints near the cursor (docs/07 §3), as in pdfTeX.
"""

insert_after('luatexdir/tex/maincontrol.c', 'static int tf_quiescent ( void ) ;', '''
static int tf_line_boundary ( void ) ;   /* TeXforge 0002 */
static int tf_line_seen , tf_line_seen_index , tf_line_seen_name , tf_line_seen_line ;
''')

edit('luatexdir/tex/maincontrol.c', '''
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

# 0001 set the reason after the guard; 0002 sets it above, with TF_R_LINE.
edit('luatexdir/tex/maincontrol.c', '''
    tf_ctl_block.reason = tf_ctl_block.event ? TF_R_PAGE : TF_R_COUNT;
    tf_ctl_block.history = history;
    return 1;''', '''
    tf_ctl_block.history = history;
    return 1;''')

append('luatexdir/tex/maincontrol.c', '''
/* ---- TeXforge 0002: is a line of a real file pending, and is it new? ---- */
static int tf_line_boundary(void)
{
    in_state_record *in = &cur_input;
    int k = input_ptr;
    while (in->state_field == token_list && k > 0)    /* token lists: look below them */
        in = &input_stack[--k];
    if (in->state_field == token_list                  /* (cannot happen: the bottom level is the terminal) */
        || in->name_field <= 21                        /* terminal, \\read, \\scantokens, Lua's tex.print */
        || in->loc_field <= in->limit_field            /* still inside the current line */
        || force_eof                                   /* \\endinput: the file closes, no line is read */
        || input_file_callback_id[in->index_field] != 0
        || input_file[in->index_field] == NULL) {      /* read by Lua: no descriptor to name it by */
        tf_line_seen = 0;
        return 0;
    }
    if (tf_line_seen && tf_line_seen_index == in->index_field
        && tf_line_seen_name == in->name_field && tf_line_seen_line == line)
        return 0;                                      /* this line was reported already */
    tf_line_seen = 1;
    tf_line_seen_index = in->index_field;
    tf_line_seen_name = in->name_field;
    tf_line_seen_line = line;
    tf_ctl_block.line_fd = fileno(input_file[in->index_field]);
    tf_ctl_block.line_no = line + 1;
    return 1;
}
''')

# A boundary found at a point where the guard of 0001 forbids the yield is found again at the next point.
edit('luatexdir/tex/maincontrol.c', '''
        if (depth != 0) {
            tf_ctl_block.countdown = 1;
            return 0;
        }''', '''
        if (depth != 0) {
            tf_ctl_block.countdown = 1;
            tf_line_seen = 0;   /* TeXforge 0002 */
            return 0;
        }''')
