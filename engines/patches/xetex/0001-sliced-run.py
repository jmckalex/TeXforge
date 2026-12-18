"""0001 -- Control block and sliced run (docs/04-engine-abi.md §2), XeTeX.

What: with TF_MODE_SLICED in tf_ctl_block.mode,
  * main_body returns after everything that precedes the first call of
    main_control (options, kpathsea, the format, the first line of the job),
    so `main` returns to the host instead of running the job;
  * tf_run() enters main_control, which runs until a quiescent point at which
    a yield is due and then *returns*, or until the job ends;
  * re-entering main_control after a yield goes straight back to the point
    it left (after the quiescent-point test, before get_x_token), without
    inserting \\everyjob again and without counting that point twice;
  * tf_finish() does what main_body does after main_control returns.

The quiescent point is big_switch (label lab60 of maincontrol, tex.web §1030),
at nesting depth zero: TeX's state is all in its arrays and globals, and the
C locals of main_control carry nothing across it (docs/15 §2, §6).  The test
there counts the point (tf_ctl.clock), raises TF_EV_PAGE when total_pages has
grown since the last test, and yields when the countdown runs out or an event
is pending.

Why: the core runs the engine in slices of a few milliseconds and must be able
to stop, checkpoint and resume it at points where memory alone is the state.
The spike unwound by throwing from a host call; returning needs no unwinding
and leaves the stack pointer where the next tf_run() expects it.

With mode 0 nothing changes but a counter increment per quiescent point.

XeTeX: as pdfTeX's 0001 (engines/patches/pdftex), on web2c's xetex0.c and
xetexini.c.  XeTeX's own `goto lab60` (after inserting \\XeTeXinterchartoks)
passes the quiescent point like every other return to big_switch.
"""

# Declarations, after the engine's own header (tf_abi.h has no emscripten.h).
insert_after('xetex0.c', '#include "xetexd.h"', '''
/* ---- TeXforge 0001: control block and sliced run (engines/patches/xetex) ---- */
#include "tf_abi.h"
static int tf_resume_pending ;   /* main_control returned at a quiescent point and has not been re-entered */
static int tf_quiescent ( void ) ;
''')

# every_job_loc is eqtb[1206302] in this build: the token-list type 13 is every_job_text (XeTeX
# has one more token-list type than pdfTeX, backed_up_char).
edit('xetex0.c', '''
  if ( eqtb [1206302L ].hh .v.RH != -268435455L )
  begintokenlist ( eqtb [1206302L ].hh .v.RH , 13 ) ;
  lab60: getxtoken () ;''', '''
  if ( tf_resume_pending ) {   /* TeXforge 0001: re-entered by tf_run at the point we left */
    tf_resume_pending = 0 ;
    goto tf_resume ;
  }
  if ( eqtb [1206302L ].hh .v.RH != -268435455L )
  begintokenlist ( eqtb [1206302L ].hh .v.RH , 13 ) ;
  lab60: if ( tf_quiescent () ) {   /* TeXforge 0001: big_switch, the quiescent point */
    tf_resume_pending = 1 ;
    return ;
  }
  tf_resume: getxtoken () ;''')

append('xetex0.c', '''
/* ---- TeXforge 0001: the quiescent point, tf_run, tf_finish ---- */
static int
tf_quiescent ( void )
{
  tf_ctl_block .clock++ ;
  if ( ! TF_ON ( TF_MODE_SLICED ) )
    return 0 ;
  if ( totalpages != tf_ctl_block .pages ) {
    tf_ctl_block .pages = totalpages ;
    tf_ctl_block .event |= TF_EV_PAGE ;
  }
  if ( --tf_ctl_block .countdown > 0 && ! tf_ctl_block .event )
    return 0 ;
  tf_ctl_block .reason = tf_ctl_block .event ? TF_R_PAGE : TF_R_COUNT ;
  tf_ctl_block .history = history ;
  return 1 ;
}

/* Run the main loop from where it stopped until a yield (TF_YIELD) or the end of the job (TF_END). */
__attribute__ (( used )) int
tf_run ( void )
{
  maincontrol () ;
  tf_ctl_block .history = history ;
  if ( tf_resume_pending )
    return TF_YIELD ;
  tf_ctl_block .reason = TF_R_END ;
  return TF_END ;
}

/* After TF_END: the rest of main_body.  Returns history instead of exiting. */
__attribute__ (( used )) int
tf_finish ( void )
{
  finalcleanup () ;
  closefilesandterminate () ;
  fflush ( stdout ) ;
  readyalready = 0 ;
  tf_ctl_block .history = history ;
  return history ;
}
''')

insert_after('xetexini.c', '#include "xetexd.h"', '''
#include "tf_abi.h"   /* TeXforge 0001 */
''')

edit('xetexini.c', '''
  history = 0 ;
  synctexinitcommand () ;
  maincontrol () ;''', '''
  history = 0 ;
  synctexinitcommand () ;
  if ( TF_ON ( TF_MODE_SLICED ) ) {   /* TeXforge 0001: boot ends here; tf_run() enters the main loop */
    tf_ctl_block .history = history ;
    return ;
  }
  maincontrol () ;''')
