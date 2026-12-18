"""0002 -- Line boundaries and `watch` (docs/04-engine-abi.md §2.3), XeTeX.

What: tf_line_boundary() is true at a quiescent point when the innermost file
level of the input stack -- the first level below any token lists -- is a real
file (not the terminal, name 0, a \\read stream, names 1-17, or a \\scantokens
pseudo file, names 18 and 19) whose current line is used up (loc > limit) and
which is not about to be closed by \\endinput (force_eof).  Line n-1 has then
been read to its end and nothing of line n has been read: the next line read
from any file will be line n of this one.  It sets tf_ctl.line_fd to the file's
descriptor and tf_ctl.line_no to n (TeX's `line` + 1).

With tf_ctl.watch nonzero, the quiescent-point test of 0001 also yields, with
reason TF_R_LINE, at the first quiescent point at which a given line is
pending: once per line, not at every quiescent point until it is read.  At any
other yield line_fd is -1.  The memory of which line was last reported is in
linear memory, so it is part of a checkpoint; it is forgotten whenever no line
is pending and whenever watch is off.

Why: a checkpoint taken at any such point is valid for an edit to line n and
everything after it, because nothing of it has been read; this is how the
conductor makes line checkpoints near the cursor (docs/07 §3).

Why token lists are looked through: the first version of this patch required
the file to be the top level, and found almost no boundaries in LaTeX.  Most
lines of a LaTeX document end inside a macro's expansion (\\par itself is a
macro, for the paragraph hooks), and the last tokens of the expansion are
often expandable ones (\\fi, an empty parameter, a macro expanding to
nothing), which get_x_token consumes and then reads the next line in the same
call.  So there is often no quiescent point at which the file is on top with
its line used up.  There is always one, or many, at which the line is used up
underneath: the earliest is the one reported, the latest is not knowable
until the next line is read.

XeTeX: as pdfTeX's 0002.  An input file is a UFILE (texmfmp.h) whose stream
is its member f, so the descriptor is fileno(inputfile[k]->f).
"""

insert_after('xetex0.c', 'static int tf_quiescent ( void ) ;', '''
static int tf_line_boundary ( void ) ;   /* TeXforge 0002 */
static int tf_line_seen , tf_line_seen_index , tf_line_seen_name , tf_line_seen_line ;
''')

edit('xetex0.c', '''
  if ( --tf_ctl_block .countdown > 0 && ! tf_ctl_block .event )
    return 0 ;
  tf_ctl_block .reason = tf_ctl_block .event ? TF_R_PAGE : TF_R_COUNT ;''', '''
  {
    int boundary = tf_ctl_block .watch && tf_line_boundary () ;   /* TeXforge 0002 */
    if ( ! tf_ctl_block .watch )
      tf_line_seen = 0 ;
    if ( --tf_ctl_block .countdown > 0 && ! tf_ctl_block .event && ! boundary )
      return 0 ;
    if ( ! boundary ) {
      tf_ctl_block .line_fd = -1 ;
      tf_ctl_block .line_no = 0 ;
    }
    tf_ctl_block .reason = boundary ? TF_R_LINE : tf_ctl_block .event ? TF_R_PAGE : TF_R_COUNT ;
  }''')

append('xetex0.c', '''
/* ---- TeXforge 0002: is a line of a real file pending, and is it new? ---- */
static int
tf_line_boundary ( void )
{
  instaterecord * in = & curinput ;
  integer k = inputptr ;
  while ( in ->statefield == 0 && k > 0 )           /* token lists: look below them */
    in = & inputstack [-- k ];
  if ( in ->statefield == 0                         /* (cannot happen: the bottom level is the terminal) */
       || in ->namefield <= 19                      /* terminal, \\read stream, \\scantokens pseudo file */
       || in ->locfield <= in ->limitfield          /* still inside the current line */
       || forceeof ) {                              /* \\endinput: the file closes, no line is read */
    tf_line_seen = 0 ;
    return 0 ;
  }
  if ( tf_line_seen && tf_line_seen_index == in ->indexfield
       && tf_line_seen_name == in ->namefield && tf_line_seen_line == line )
    return 0 ;                                      /* this line was reported already */
  tf_line_seen = 1 ;
  tf_line_seen_index = in ->indexfield ;
  tf_line_seen_name = in ->namefield ;
  tf_line_seen_line = line ;
  tf_ctl_block .line_fd = fileno ( inputfile [in ->indexfield ]->f ) ;
  tf_ctl_block .line_no = line + 1 ;
  return 1 ;
}
''')
