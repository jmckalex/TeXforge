"""0001 -- Control block and sliced run, LuaTeX (docs/04-engine-abi.md §2, §10).

What: with TF_MODE_SLICED in tf_ctl_block.mode,
  * main_body returns after everything that precedes the first call of
    main_control (options, kpathsea, Lua's start-up, the format, the first
    line of the job), so `main` returns to the host instead of running the job;
  * tf_run() enters main_control, which runs until a quiescent point at which
    a yield is due and allowed, and then *returns*, or until the job ends;
  * re-entering main_control after a yield goes straight back to the point
    it left (after the quiescent-point test, before get_x_token), without
    init_main_control, without inserting \\everyjob again and without counting
    that point twice;
  * tf_finish() does what main_body and do_final_end do after main_control
    returns, without exiting: flush the text direction node, final_cleanup,
    close_files_and_terminate, close the Lua state (which runs Lua's
    finalizers, so files a document left open are flushed as in the stock
    program), flush stdio.

The quiescent point is the head of main_control's loop when it is about to
fetch a token (the big_switch of tex.web, where pdfTeX has its point; the
`goto_skip_token` path, TeX's reswitch, is not one), at nesting depth zero.
The test there counts the point (tf_ctl.clock), raises TF_EV_PAGE when
total_pages has grown since the last test, and yields when the countdown runs
out or an event is pending.

The nesting guard (docs/04 §10): a yield is allowed only when local_level is 0
(no tex.runtoks or token.scan_* local main loop is running) and no Lua
function is active on the main Lua state (lua_getstack(Luas, 0) fails), so
that nothing of Lua's is on the C stack.  Neither can be true at the head of
main_control's own loop as LuaTeX is written (local_control has its own loop,
and main_control is called only from main_body), but the test is two loads
and a call, and it keeps the yield correct if that ever changes.  When it
forbids a yield that is due, tf_ctl.depth says why (local_level, plus one for
an active Lua function) and the countdown is left at 1, so the next allowed
point yields.  tf_ctl.depth is 0 at every yield.

With mode 0 nothing changes but a counter increment per quiescent point.
"""

insert_after('luatexdir/tex/maincontrol.c', '#include "lua/luatex-api.h"', '''
/* ---- TeXforge 0001: control block and sliced run (engines/patches/luatex) ---- */
#include "tf_luatex.h"
static int tf_resume_pending ;   /* main_control returned at a quiescent point and has not been re-entered */
static int tf_quiescent ( void ) ;
''')

edit('luatexdir/tex/maincontrol.c', '''
void main_control(void)
{
    main_control_state = goto_next;
    init_main_control() ;
    if (equiv(every_job_loc) != null) {
        begin_token_list(equiv(every_job_loc), every_job_text);
    }
    while (1) {
        if (main_control_state == goto_skip_token) {
            main_control_state = goto_next;
        } else {
            get_x_token();
        }''', '''
void main_control(void)
{
    if (tf_resume_pending) {   /* TeXforge 0001: re-entered by tf_run at the point we left */
        tf_resume_pending = 0;
        goto tf_resume;
    }
    main_control_state = goto_next;
    init_main_control() ;
    if (equiv(every_job_loc) != null) {
        begin_token_list(equiv(every_job_loc), every_job_text);
    }
    while (1) {
        if (main_control_state == goto_skip_token) {
            main_control_state = goto_next;
        } else {
            if (tf_quiescent()) {   /* TeXforge 0001: big_switch, the quiescent point */
                tf_resume_pending = 1;
                return;
            }
          tf_resume:
            get_x_token();
        }''')

append('luatexdir/tex/maincontrol.c', '''
/* ---- TeXforge 0001: the quiescent point, tf_run, tf_finish ---- */
static int tf_quiescent(void)
{
    tf_ctl_block.clock++;
    if (!tf_on(TF_MODE_SLICED))
        return 0;
    if (total_pages != tf_ctl_block.pages) {
        tf_ctl_block.pages = total_pages;
        tf_ctl_block.event |= TF_EV_PAGE;
    }
    if (--tf_ctl_block.countdown > 0 && !tf_ctl_block.event)
        return 0;
    {   /* the nesting guard: nothing of Lua's, and no local main loop, below us on the C stack */
        lua_Debug ar;
        int depth = local_level + (lua_getstack(Luas, 0, &ar) != 0);
        tf_ctl_block.depth = depth;
        if (depth != 0) {
            tf_ctl_block.countdown = 1;
            return 0;
        }
    }
    tf_ctl_block.reason = tf_ctl_block.event ? TF_R_PAGE : TF_R_COUNT;
    tf_ctl_block.history = history;
    return 1;
}

/* Run the main loop from where it stopped until a yield (TF_YIELD) or the end of the job (TF_END). */
__attribute__((used)) int tf_run(void)
{
    main_control();
    tf_ctl_block.history = history;
    if (tf_resume_pending)
        return TF_YIELD;
    tf_ctl_block.reason = TF_R_END;
    return TF_END;
}

/* After TF_END: the rest of main_body, and do_final_end without the exit.  Returns history. */
__attribute__((used)) int tf_finish(void)
{
    flush_node(text_dir_ptr);
    final_cleanup();
    close_files_and_terminate();
    update_terminal();
    ready_already = 0;
    lua_close(Luas);
    fflush(NULL);
    tf_ctl_block.history = history;
    return history;
}
''')

insert_after('luatexdir/tex/mainbody.c', '#include "ptexlib.h"', '''
#include "tf_luatex.h"   /* TeXforge 0001 */
''')

edit('luatexdir/tex/mainbody.c', '''
    synctexinitcommand();
    /*tex Come to life. */
    main_control();''', '''
    synctexinitcommand();
    /*tex Come to life. */
    if (tf_on(TF_MODE_SLICED)) {   /* TeXforge 0001: boot ends here; tf_run() enters the main loop */
        tf_ctl_block.history = history;
        return;
    }
    main_control();''')
