"""0005 -- Time from tf.now (docs/04-engine-abi.md §6), XeTeX.

What: with TF_MODE_CLOCK,
  * \\time, \\day, \\month and \\year (get_date_and_time), the job's start time
    (the PDF's /CreationDate and /ModDate, \\pdfcreationdate, the /ID) are
    taken from tf_ctl.now, read as UTC, and PDF dates are written in UTC;
    \\pdffilemoddate is also written in UTC;
  * elapsed time (get_seconds_and_micros: \\pdfelapsedtime, \\pdfresettimer,
    and the initial \\pdfrandomseed) is engine time, one microsecond per
    quiescent point counted from boot, so it is deterministic and does not
    depend on the date;
  * where a document can observe the date, the engine calls the import
    tf_clock_read(): reading \\time, \\day, \\month or \\year as an integer
    (scan_something_internal) or as the operand of \\advance, \\multiply or
    \\divide (do_register_command), and expanding \\pdfcreationdate;
    assigning to one of the four (prefixed_command) counts as a read too, so
    that the host never overwrites a value the document set;
  * the export tf_set_now(seconds) sets tf_ctl.now and rewrites what the
    engine derived from the old value: \\time, \\day, \\month and \\year
    (fix_date_and_time again) and the PDF start time (computed again at its
    next use).  The host calls it after restoring a checkpoint taken before
    the first read, when the day has changed since: the four parameters were
    written into eqtb at start-up, so the memory image holds the old date.

eqtb[7892284..7892287] are \\time, \\day, \\month and \\year in this build;
the patch checks that fix_date_and_time stores them there.  Command 74 is
assign_int in both scan_something_internal and prefixed_command (xetexini.c).

XeTeX: as pdfTeX's 0005.  texmfmp.c is the same file, compiled through
xetexextra.c; XeTeX's \\creationdate, \\filemoddate and \\elapsedtime are
pdfTeX's \\pdfcreationdate, \\pdffilemoddate and \\pdfelapsedtime under
other names, and the date in the XDV preamble's comment comes from \\year
and its siblings.  The rest of what XeTeX links reads the clock too
(fontconfig's time(), musl's clock_gettime for mkstemp's names) but shows a
document nothing of it.

Note for LaTeX: expl3's \\everyjob reads all four at the start of every job
(\\c_sys_year_int and its siblings), within the first quiescent points.  So
for LaTeX only the boot checkpoint precedes the first read; tf_set_now lets
the core keep it across a change of day instead of booting again.

Why: determinism.  The host sets tf.now once per session (local noon of the
day, by default, written as if it were UTC); a change of day is a change to
the world.  The journal depends on the clock only from the first time a
document reads it, so a checkpoint taken before that stays valid tomorrow
(docs/05 §5).  Engine-time elapsed time keeps the random seed and timers
reproducible.

With FORCE_SOURCE_DATE=1 and SOURCE_DATE_EPOCH equal to tf.now, the stock
program computes the same dates, which is what the parity tests rely on.
"""

# --- texmfmp.c (tf_abi.h is included by 0004) ---

edit('lib/texmfmp.c', '''
  string sde_texprim = getenv ("FORCE_SOURCE_DATE");
  if (sde_texprim && STREQ (sde_texprim, "1")) {''', '''
  string sde_texprim = getenv ("FORCE_SOURCE_DATE");
  time_t tf_now = (time_t) tf_ctl_block.now;
  if (TF_ON (TF_MODE_CLOCK)) {   /* TeXforge 0005: the time the host tells, as UTC */
    tmptr = gmtime (&tf_now);
  } else
  if (sde_texprim && STREQ (sde_texprim, "1")) {''')

insert_after('lib/texmfmp.c', '''
void
get_seconds_and_micros (integer *seconds,  integer *micros)
{''', '''
  if (TF_ON (TF_MODE_CLOCK)) {   /* TeXforge 0005: engine time, one microsecond per quiescent point */
    *seconds = (integer) (tf_ctl_block.clock / 1000000);
    *micros = (integer) (tf_ctl_block.clock % 1000000);
    return;
  }''')

insert_after('lib/texmfmp.c', '''
    if (!start_time_set) {
        start_time_set = true;''', '''
        if (TF_ON (TF_MODE_CLOCK)) {   /* TeXforge 0005 */
            start_time = (time_t) tf_ctl_block.now;
            return;
        }''')

edit('lib/texmfmp.c', 'if (getenv ("SOURCE_DATE_EPOCH")) {',
     'if (TF_ON (TF_MODE_CLOCK) || getenv ("SOURCE_DATE_EPOCH")) {   /* TeXforge 0005: UTC */')

edit('lib/texmfmp.c', 'boolean use_utc = FORCE_SOURCE_DATE_set && SOURCE_DATE_EPOCH_set;',
     'boolean use_utc = TF_ON (TF_MODE_CLOCK) || (FORCE_SOURCE_DATE_set && SOURCE_DATE_EPOCH_set);   /* TeXforge 0005 */')

insert_after('lib/texmfmp.c', '''
    initstarttime();
    /* put creation date on top of string pool and update poolptr */''', '''
    if (TF_ON (TF_MODE_CLOCK))   /* TeXforge 0005: \\pdfcreationdate observes the clock */
        tf_clock_read ();''')

# --- xetex0.c: where \\time, \\day, \\month, \\year are read ---

expect('xetex0.c', '''
  eqtb [7892284L ].cint = systime ;
  eqtb [7892285L ].cint = sysday ;
  eqtb [7892286L ].cint = sysmonth ;
  eqtb [7892287L ].cint = sysyear ;''')

# assign_int (command 74) in scan_something_internal: an integer parameter is read.
insert_after('xetex0.c', '''
  case 74 :
    {
      curval = eqtb [m ].cint ;''', '''
      if ( m >= 7892284L && m <= 7892287L && TF_ON ( TF_MODE_CLOCK ) )   /* TeXforge 0005 */
      tf_clock_read () ;''')

# do_register_command: \\advance, \\multiply, \\divide read the parameter's value too.
edit('xetex0.c', '''
    if ( e )
    w = mem [l + 2 ].cint ;
    else w = eqtb [l ].cint ;''', '''
    if ( e )
    w = mem [l + 2 ].cint ;
    else {
      w = eqtb [l ].cint ;
      if ( l >= 7892284L && l <= 7892287L && TF_ON ( TF_MODE_CLOCK ) )   /* TeXforge 0005 */
      tf_clock_read () ;
    }''')

insert_after('lib/texmfmp.c', '''
void
initstarttime(void)
{
    if (!start_time_set) {
        init_start_time ();
        if (TF_ON (TF_MODE_CLOCK) || getenv ("SOURCE_DATE_EPOCH")) {   /* TeXforge 0005: UTC */
            makepdftime (start_time, start_time_str, /* utc= */true);
        } else {
            makepdftime (start_time, start_time_str,  /* utc= */false);
        }
    }
}''', '''

/* TeXforge 0005: the host tells a new time, after restoring a checkpoint taken
   before the document read the clock.  \\time, \\day, \\month, \\year follow
   at once; the PDF start time is computed again at its next use. */
void
tf_set_now (double seconds)
{
    tf_ctl_block.now = (int64_t) seconds;
    start_time_set = false;
    if (TF_ON (TF_MODE_CLOCK))
        fixdateandtime ();
}''')

# prefixed_command, assign_int: an assignment to \\time, \\day, \\month or \\year.
insert_after('xetexini.c', '''
  case 74 :
    {
      p = curchr ;
      scanoptionalequals () ;
      scanint () ;''', '''
      if ( p >= 7892284L && p <= 7892287L && TF_ON ( TF_MODE_CLOCK ) )   /* TeXforge 0005 */
      tf_clock_read () ;''')
