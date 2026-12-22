"""0001 -- Control block and sliced run, LuaMetaTeX (docs/04-engine-abi.md §2, "LuaMetaTeX").

What: as LuaTeX's 0001.  With TF_MODE_SLICED in tf_ctl_block.mode,
  * tex_main_body returns after everything that precedes the first call of
    tex_main_control (options, Lua's start-up and the --lua file, the format,
    texconfig.init, the first line), so `main` returns to the host instead of
    running the job;
  * tf_run() enters tex_main_control, which runs until a quiescent point at
    which a yield is due and allowed, and then *returns*, or until the job
    ends;
  * re-entering tex_main_control after a yield goes straight back to the
    point it left (after the quiescent-point test, before tex_get_x_token),
    without inserting \\everyjob again and without counting that point twice;
  * tf_finish() does what tex_main_body does after tex_main_control returns
    (final_cleanup, tex_close_files_and_terminate, which runs the wrapup_run
    callback: ConTeXt closes its PDF there) and what tex_normal_exit does,
    without exiting.  LuaMetaTeX never closes its Lua state (tex_normal_exit
    says why), and neither does tf_finish.

The quiescent point is the head of tex_main_control's loop when it is about
to fetch a token (goto_next_state; goto_skip_token_state, TeX's reswitch, is
not one).  The test counts the point (tf_ctl.clock), raises TF_EV_PAGE when
the pages counted by TeXforge's Lua page hook (texforge.page, which ConTeXt's
driver reaches through engines/src/tf-lmtx.lua) have grown since the last
test, and yields when the countdown runs out or an event is pending.

The nesting guard is LuaTeX's: a yield is allowed only when local_level is 0
(no tex.runlocal or token scanner's local main loop, which LuaMetaTeX runs in
a loop of its own, tex_local_control) and no Lua function is active on the
main Lua state.  When it forbids a yield that is due, tf_ctl.depth says why
and the countdown is left at 1.  tf_ctl.depth is 0 at every yield.

With mode 0 nothing changes but a counter increment per quiescent point.
"""

insert_after('source/tex/texmaincontrol.c', '# include "luametatex.h"', '''
/* ---- TeXforge 0001: control block and sliced run (engines/patches/luametatex) ---- */
# include "tf_luametatex.h"
static int tf_resume_pending ;   /* tex_main_control returned at a quiescent point and has not been re-entered */
int tf_main_dump ;               /* what tex_main_control returned at the end: final_cleanup's argument */
static int tf_quiescent ( void ) ;
''')

edit('source/tex/texmaincontrol.c', '''
int tex_main_control(void)
{
    lmt_main_control_state.control_state = goto_next_state;
    if (every_job_par) {
        tex_begin_token_list(every_job_par, every_job_text);
    }
    while (1) {
        switch (lmt_main_control_state.control_state) {
            case goto_next_state:
                tex_get_x_token();
                break;''', '''
int tex_main_control(void)
{
    if (tf_resume_pending) {   /* TeXforge 0001: re-entered by tf_run at the point we left */
        tf_resume_pending = 0;
        goto tf_resume;
    }
    lmt_main_control_state.control_state = goto_next_state;
    if (every_job_par) {
        tex_begin_token_list(every_job_par, every_job_text);
    }
    while (1) {
        switch (lmt_main_control_state.control_state) {
            case goto_next_state:
                if (tf_quiescent()) {   /* TeXforge 0001: big_switch, the quiescent point */
                    tf_resume_pending = 1;
                    return 0;
                }
              tf_resume:
                tex_get_x_token();
                break;''')

append('source/tex/texmaincontrol.c', '''
/* ---- TeXforge 0001: the quiescent point, tf_run ---- */
static int tf_quiescent(void)
{
    tf_ctl_block.clock++;
    if (!tf_on(TF_MODE_SLICED))
        return 0;
    if (tf_lmtx_pages != tf_ctl_block.pages) {
        tf_ctl_block.pages = tf_lmtx_pages;
        tf_ctl_block.event |= TF_EV_PAGE;
    }
    if (--tf_ctl_block.countdown > 0 && !tf_ctl_block.event)
        return 0;
    {   /* the nesting guard: nothing of Lua's, and no local main loop, below us on the C stack */
        lua_Debug ar;
        int depth = lmt_main_control_state.local_level + (lua_getstack(lmt_lua_state.lua_instance, 0, &ar) != 0);
        tf_ctl_block.depth = depth;
        if (depth != 0) {
            tf_ctl_block.countdown = 1;
            return 0;
        }
    }
    tf_ctl_block.reason = tf_ctl_block.event ? TF_R_PAGE : TF_R_COUNT;
    tf_ctl_block.history = lmt_error_state.history;
    return 1;
}

/* Run the main loop from where it stopped until a yield (TF_YIELD) or the end of the job (TF_END). */
__attribute__((used)) int tf_run(void)
{
    int r = tex_main_control();
    tf_ctl_block.history = lmt_error_state.history;
    if (tf_resume_pending)
        return TF_YIELD;
    tf_main_dump = r;
    tf_ctl_block.reason = TF_R_END;
    return TF_END;
}
''')

insert_after('source/tex/texmainbody.c', '# include "luametatex.h"', '''
# include "tf_luametatex.h"   /* TeXforge 0001 */
extern int tf_main_dump;
''')

edit('source/tex/texmainbody.c', '''
    final_cleanup(tex_main_control());''', '''
    if (tf_on(TF_MODE_SLICED)) {   /* TeXforge 0001: boot ends here; tf_run() enters the main loop */
        tf_ctl_block.history = lmt_error_state.history;
        return;
    }
    final_cleanup(tex_main_control());''')

append('source/tex/texmainbody.c', '''
/* ---- TeXforge 0001: tf_finish ---- */
/* After TF_END: the rest of tex_main_body, and tex_normal_exit without the exit.  Returns history. */
__attribute__((used)) int tf_finish(void)
{
    final_cleanup(tf_main_dump);
    tex_close_files_and_terminate(0);
    tex_terminal_update();
    lmt_main_state.ready_already = output_disabled_state;
    fflush(NULL);
    tf_ctl_block.history = lmt_error_state.history;
    return lmt_error_state.history;
}
''')
