"""0060 -- expl3's date constants as known readers of the clock, XeTeX (docs/05-vfs-and-journal.md §5).

As pdftex/0060, with XeTeX's numbers: \\creationdate is the creation date
read (expl3's \\tex_creationdate:D), every_job_text is 13, the parameters are at
eqtb[7892284..7892287], a control sequence token is 0x1FFFFFF + p, and a
character token is cmd * 0x200000 + chr.

What: with TF_MODE_CLOCK and TF_MODE_PREVIEW, a read of \\time, \\day,
\\month, \\year or \\pdfcreationdate while main_control fetches its next
command, in \\everyjob (the boot phase), is held back, and absorbed when that
command defines one of expl3's date constants (\\c_sys_minute_int ..
\\c_sys_year_int, \\c_sys_timestamp_str) with the value the date gives; those
six become date cells, and get_next meeting one reports a read.  Every other
read is reported as 0005 reports it.  tf_set_now now returns an int and also
writes the new date into the cells (engines/src/tf_date_cells.h, which says
the rule in full), after flushing the log file (the job's date in its first
line may still be in its buffer; the host rewrites it in the file); it
returns nonzero when a cell cannot be rewritten, or when reads are held at
the checkpoint, and the host then uses an earlier checkpoint.

The hooks: 0005's three tf_clock_read() calls in xetex0.c and xetexini.c and
the one in getcreationdate become tf_dc_read(kind); main_control's dispatch
(0015's count) releases held reads at the second command; main_control's
fetch of its next command is marked (only a read then is held); get_next
taking a token from a file ends the boot phase; get_next's three places that
take a control sequence's meaning (from a line, from a token list, after
\\noexpand) watch the cells;
prefixed_command reports each \\chardef, \\mathchardef and macro definition.

Why: every LaTeX job reads the date in \\everyjob, so before this the first
read of every LaTeX run was before its first line and a checkpoint restored on
another day could only be the boot one.  Now it can be any checkpoint taken
before the document itself reads the date (\\today in the body, hyperref's
creation date), and reopening a project on a new day resumes there.
"""

# ---------------------------------------------------------------- lib/texmfmp.c

insert_after('lib/texmfmp.c', '#include "tf_abi.h"   /* TeXforge 0004, 0005 */', '''
void tf_dc_read (int kind);   /* TeXforge 0060: tf_date_cells.h, at the end of this file */
int tf_dc_set_now (void);
''')

edit('lib/texmfmp.c', '''
    if (TF_ON (TF_MODE_CLOCK))   /* TeXforge 0005: \\pdfcreationdate observes the clock */
        tf_clock_read ();''', '''
    if (TF_ON (TF_MODE_CLOCK))   /* TeXforge 0005, 0060: \\pdfcreationdate observes the clock */
        tf_dc_read (4);   /* TF_DC_CREATION */''')

edit('lib/texmfmp.c', '''
void
tf_set_now (double seconds)
{
    tf_ctl_block.now = (int64_t) seconds;
    start_time_set = false;
    if (TF_ON (TF_MODE_CLOCK))
        fixdateandtime ();
}''', '''
int
tf_set_now (double seconds)
{
    tf_ctl_block.now = (int64_t) seconds;
    start_time_set = false;
    if (TF_ON (TF_MODE_CLOCK)) {
        fixdateandtime ();
        /* TeXforge 0060: what the log holds back goes out now (the same bytes, at the same place,
           as later), so that the host finds the job's date in its first line and rewrites it. */
        if (logopened)
            fflush (logfile);
        return tf_dc_set_now ();   /* and the date cells */
    }
    return 0;
}''')


append('lib/texmfmp.c', r'''
/* TeXforge 0060: expl3's date constants (engines/src/tf_date_cells.h). */
#define TF_DC_INT_PAR(k)        (zeqtb[7892284L + (k)].cint)   /* \time, \day, \month, \year */
#define TF_DC_IS_CHARDEF(t)     ((t) == 68 || (t) == 69)     /* char_given, math_given */
#define TF_DC_MACRO             114                          /* call */
#define TF_DC_SET_EQUIV(p_, x_) (zeqtb[p_].hh.v.RH = (x_))
#define TF_DC_SET_INFO(q_, x_)  (zmem[q_].hh.v.LH = (x_))
#define TF_DC_OTHER_TOKEN(c)    (12 * 0x200000 + (c))             /* other_char */

static int tf_dc_creation(const char **s, int *l)
{
    initstarttime();
    *s = start_time_str;
    *l = (int) strlen(start_time_str);
    return *l > 0;
}

#include "tf_date_cells.h"
''')

# ---------------------------------------------------------------- xetex0.c

insert_after('xetex0.c', 'static int tf_quiescent ( void ) ;', '''
extern int tf_dc_min , tf_dc_max , tf_dc_held , tf_dc_boot , tf_dc_fetch ;   /* TeXforge 0060: tf_date_cells.h */
extern void tf_dc_read ( int ) ;
extern void tf_dc_touch ( int ) ;
extern void tf_dc_dispatch ( void ) ;
extern void tf_dc_line ( void ) ;
''')

# get_next, reading from a file level (name > 17: a file or a \\scantokens pseudo file, not the
# terminal or a \\read stream): the boot phase is over.  The main file's first line was read before \\everyjob
# began (tex.web §1337), but nothing of it is taken before \\everyjob is used up.
insert_after('xetex0.c', '''
  lab20: curcs = 0 ;
  if ( curinput .statefield != 0 ) 
  {''', '''
    if ( tf_dc_boot && curinput .namefield > 17 )   /* TeXforge 0060 */
    tf_dc_line () ;''')

# main_control fetching its next command: a read of the date then may be one a constant takes.
edit('xetex0.c', '''
  tf_resume: getxtoken () ;''', '''
  tf_resume: tf_dc_fetch = 1 ;   /* TeXforge 0060 */
  getxtoken () ;
  tf_dc_fetch = 0 ;''')

# scan_something_internal (assign_int): \\time, \\day, \\month, \\year read as values.
edit('xetex0.c', '''
      if ( m >= 7892284L && m <= 7892287L && TF_ON ( TF_MODE_CLOCK ) )   /* TeXforge 0005 */
      tf_clock_read () ;''', '''
      if ( m >= 7892284L && m <= 7892287L && TF_ON ( TF_MODE_CLOCK ) )   /* TeXforge 0005, 0060 */
      tf_dc_read ( m - 7892284L ) ;''')

# do_register_command: \\advance\\year and its siblings assign: always a read.
edit('xetex0.c', '''
      if ( l >= 7892284L && l <= 7892287L && TF_ON ( TF_MODE_CLOCK ) )   /* TeXforge 0005 */
      tf_clock_read () ;''', '''
      if ( l >= 7892284L && l <= 7892287L && TF_ON ( TF_MODE_CLOCK ) )   /* TeXforge 0005, 0060 */
      tf_dc_read ( 5 ) ;''')

# get_next: a control sequence's meaning, from a line (named and one-character names) ...
edit('xetex0.c', '''
	  lab40: curcmd = eqtb [curcs ].hh.b0 ;
	  curchr = eqtb [curcs ].hh .v.RH ;''', '''
	  lab40: curcmd = eqtb [curcs ].hh.b0 ;
	  curchr = eqtb [curcs ].hh .v.RH ;
	  if ( curcs >= tf_dc_min && curcs <= tf_dc_max )   /* TeXforge 0060 */
	  tf_dc_touch ( curcs ) ;''')
# ... from a token list ...
edit('xetex0.c', '''
      curcs = t - 33554431L ;
      curcmd = eqtb [curcs ].hh.b0 ;
      curchr = eqtb [curcs ].hh .v.RH ;''', '''
      curcs = t - 33554431L ;
      curcmd = eqtb [curcs ].hh.b0 ;
      curchr = eqtb [curcs ].hh .v.RH ;
      if ( curcs >= tf_dc_min && curcs <= tf_dc_max )   /* TeXforge 0060 */
      tf_dc_touch ( curcs ) ;''')
# ... and the one after \\noexpand's marker.
edit('xetex0.c', '''
	  curcs = mem [curinput .locfield ].hh .v.LH - 33554431L ;
	  curinput .locfield = -268435455L ;
	  curcmd = eqtb [curcs ].hh.b0 ;
	  curchr = eqtb [curcs ].hh .v.RH ;''', '''
	  curcs = mem [curinput .locfield ].hh .v.LH - 33554431L ;
	  curinput .locfield = -268435455L ;
	  curcmd = eqtb [curcs ].hh.b0 ;
	  curchr = eqtb [curcs ].hh .v.RH ;
	  if ( curcs >= tf_dc_min && curcs <= tf_dc_max )   /* TeXforge 0060 */
	  tf_dc_touch ( curcs ) ;''')

edit('xetex0.c', '''
  lab21: tf_size_commands++ ;   /* TeXforge 0015: one more command dispatched */''', '''
  lab21: tf_size_commands++ ;   /* TeXforge 0015: one more command dispatched */
  if ( tf_dc_held )   /* TeXforge 0060 */
  tf_dc_dispatch () ;''')

# ---------------------------------------------------------------- xetexini.c

insert_after('xetexini.c', '#include "tf_abi.h"   /* TeXforge 0001 */', '''
extern void tf_dc_read ( int ) ;   /* TeXforge 0060: tf_date_cells.h */
extern void tf_dc_defined ( int ) ;
''')

# prefixed_command, assign_int: an assignment to \\time..\\year.
edit('xetexini.c', '''
      if ( p >= 7892284L && p <= 7892287L && TF_ON ( TF_MODE_CLOCK ) )   /* TeXforge 0005 */
      tf_clock_read () ;''', '''
      if ( p >= 7892284L && p <= 7892287L && TF_ON ( TF_MODE_CLOCK ) )   /* TeXforge 0005, 0060 */
      tf_dc_read ( 5 ) ;''')

# prefixed_command: a macro, a \\chardef, a \\mathchardef defined.
edit('xetexini.c', '''
      else eqdefine ( p , 114 + ( a % 4 ) , defref ) ;''', '''
      else eqdefine ( p , 114 + ( a % 4 ) , defref ) ;
      tf_dc_defined ( p ) ;   /* TeXforge 0060 */''')
edit('xetexini.c', '''
	  else eqdefine ( p , 68 , curval ) ;''', '''
	  else eqdefine ( p , 68 , curval ) ;
	  tf_dc_defined ( p ) ;   /* TeXforge 0060 */''')
edit('xetexini.c', '''
	  else eqdefine ( p , 69 , curval ) ;''', '''
	  else eqdefine ( p , 69 , curval ) ;
	  tf_dc_defined ( p ) ;   /* TeXforge 0060 */''')
