"""0003 -- `poll` in macro expansion (docs/04-engine-abi.md §3), XeTeX: as pdfTeX's.

What: every call of macro_call decrements tf_ctl.poll when any TeXforge mode
is on; when it reaches zero the engine calls the import tf_poll(), which
returns the number of expansions until the next call -- or does not return:
the host throws, and the run is abandoned.

Why: `\\def\\a{\\a}\\a`, and legitimately long expansion-only computations,
never reach the quiescent point, so the countdown of 0001 cannot end the
slice.  Every such loop expands macros, so macro_call is where the host gets
a chance to look at the wall clock and at its message queue, and to abort.
An aborted instance is garbage; the host restores a checkpoint before using
it again.
"""

insert_after('xetex0.c', '''
macrocall ( void )
{
  /* 10 22 30 31 40 */ macrocall_regmem''', '''
  if ( tf_ctl_block .mode && --tf_ctl_block .poll <= 0 )   /* TeXforge 0003: let the host look at the clock */
  tf_ctl_block .poll = tf_poll () ;''')
