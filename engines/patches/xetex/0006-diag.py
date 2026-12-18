"""0006 -- Errors and box warnings reported through tf_diag (docs/04-engine-abi.md §8), XeTeX.

What: with TF_MODE_DIAG,
  * everything TeX prints between print_err's "! " (or, with
    -file-line-error, its "file:line: ") and the call of error() is
    captured; error() then calls the import tf_diag() with that message, the
    help text (the help lines, or the \\errhelp token list as give_err_help
    prints it), and the innermost real input file's descriptor and line.  The
    kind is TF_DIAG_FATAL when error() is called from fatal_error, overflow,
    or confusion, which end the job, and TF_DIAG_ERROR otherwise;
  * the overfull, underfull, tight and loose box reports of hpack and vpack
    are captured from their first word to the end of "... at lines a--b"
    and reported with the kind (loose counts as underfull, tight as
    overfull), the file, and the line range.

The capture is a hook at the top of print_char.  It does not change what is
printed or any of TeX's state: the help text of \\errhelp is produced with the
selector at no_print and `tally` saved and restored.

Why: the core shows diagnostics in the editor at their source lines without
parsing the log, and needs them as they happen, slice by slice.  LaTeX's own
warnings are text in the log and are parsed there by the core.

XeTeX: as pdfTeX's 0006, but the capture hook is in print_raw_char, which gets
the bytes print_char made (UTF-8, or ^^ notation), only for the terminal, the
log and no_print; the help lines are UTF-16 pool strings, written as UTF-8.
XeTeX has no pdf_error.  An input file's descriptor is fileno(...->f).
"""

expect_pool(65544, '! ')
expect_pool(66255, 'Underfull')
expect_pool(66256, 'Loose')
expect_pool(66257, ' \\hbox (badness ')
expect_pool(66263, 'Overfull \\hbox (')
expect_pool(66265, 'Tight \\hbox (badness ')
expect_pool(66267, ' \\vbox (badness ')
expect_pool(66268, 'Overfull \\vbox (')
expect_pool(66270, 'Tight \\vbox (badness ')
expect_pool(66258, ') has occurred while \\output is active')
expect_pool(66262, ') detected at line ')
expect_pool(65595, ': ')

insert_after('xetex0.c', 'static int tf_quiescent ( void ) ;', '''
/* TeXforge 0006 */
static int tf_cap_on ;
static void tf_cap_char ( int c ) ;
static void tf_cap_begin ( int kind ) ;
static void tf_diag_error ( void ) ;
static void tf_diag_box ( int packline , int lastline ) ;
static int tf_fatal_pending ;
''')

# The capture hook: every byte TeX prints to the terminal and the log passes through
# print_raw_char (print_char has made UTF-8 of the character); for the pseudo and string selectors
# (20, 21) it gets UTF-16 units, which are not captured.
insert_after('xetex0.c', '''
zprintrawchar ( UnicodeScalar s , boolean incroffset )
{
  /* 10 */ printrawchar_regmem''', '''
  if ( tf_cap_on && selector < 20 )   /* TeXforge 0006 */
  tf_cap_char ( s ) ;''')

# print_err prints "! " through print_nl (string 264), or a file:line: prefix through print_file_line.
edit('xetex0.c', '''
  ( ( fileoffset > 0 ) && ( selector >= 18 ) ) )
  println () ;
  print ( s ) ;
}''', '''
  ( ( fileoffset > 0 ) && ( selector >= 18 ) ) )
  println () ;
  print ( s ) ;
  if ( s == 65544L )   /* TeXforge 0006: print_err's "! " */
  tf_cap_begin ( TF_DIAG_ERROR ) ;
}''')

edit('xetex0.c', '''
    if ( level == inopen )
    printint ( line ) ;
    else printint ( linestack [level + 1 ]) ;
    print ( 65595L ) ;
  }
}''', '''
    if ( level == inopen )
    printint ( line ) ;
    else printint ( linestack [level + 1 ]) ;
    print ( 65595L ) ;
    tf_cap_begin ( TF_DIAG_ERROR ) ;   /* TeXforge 0006: print_err's "file:line: " */
  }
}''')

# The four routines that end the job through succumb.
for head in ['zfatalerror ( strnumber s ) \n{\n  fatalerror_regmem',
             'zoverflow ( strnumber s , integer n ) \n{\n  overflow_regmem',
             'zconfusion ( strnumber s ) \n{\n  confusion_regmem']:
    insert_after('xetex0.c', head, '''
  tf_fatal_pending = 1 ;   /* TeXforge 0006: the error() that follows ends the job */''')

insert_after('xetex0.c', '''
error ( void )
{
  /* 22 10 */ error_regmem
  UnicodeScalar c  ;
  integer s1, s2, s3, s4  ;''', '''
  if ( tf_cap_on )   /* TeXforge 0006 */
  tf_diag_error () ;''')

# hpack's reports.  Loose counts as underfull, tight as overfull.
edit('xetex0.c', '''
	  println () ;
	  if ( lastbadness > 100 )
	  printnl ( 66255L ) ;
	  else printnl ( 66256L ) ;
	  print ( 66257L ) ;''', '''
	  println () ;
	  tf_cap_begin ( TF_DIAG_UNDERFULL_HBOX ) ;   /* TeXforge 0006 */
	  if ( lastbadness > 100 )
	  printnl ( 66255L ) ;
	  else printnl ( 66256L ) ;
	  print ( 66257L ) ;''')
edit('xetex0.c', '''
	println () ;
	printnl ( 66263L ) ;''', '''
	println () ;
	tf_cap_begin ( TF_DIAG_OVERFULL_HBOX ) ;   /* TeXforge 0006 */
	printnl ( 66263L ) ;''')
edit('xetex0.c', '''
	  println () ;
	  printnl ( 66265L ) ;''', '''
	  println () ;
	  tf_cap_begin ( TF_DIAG_OVERFULL_HBOX ) ;   /* TeXforge 0006 */
	  printnl ( 66265L ) ;''')
edit('xetex0.c', '''
    else print ( 66262L ) ;
    printint ( line ) ;
  }
  println () ;
  fontinshortdisplay = 0 ;''', '''
    else print ( 66262L ) ;
    printint ( line ) ;
  }
  tf_diag_box ( packbeginline , line ) ;   /* TeXforge 0006 */
  println () ;
  fontinshortdisplay = 0 ;''')

# vpack's reports.
edit('xetex0.c', '''
	  println () ;
	  if ( lastbadness > 100 )
	  printnl ( 66255L ) ;
	  else printnl ( 66256L ) ;
	  print ( 66267L ) ;''', '''
	  println () ;
	  tf_cap_begin ( TF_DIAG_UNDERFULL_VBOX ) ;   /* TeXforge 0006 */
	  if ( lastbadness > 100 )
	  printnl ( 66255L ) ;
	  else printnl ( 66256L ) ;
	  print ( 66267L ) ;''')
edit('xetex0.c', '''
	println () ;
	printnl ( 66268L ) ;''', '''
	println () ;
	tf_cap_begin ( TF_DIAG_OVERFULL_VBOX ) ;   /* TeXforge 0006 */
	printnl ( 66268L ) ;''')
edit('xetex0.c', '''
	  println () ;
	  printnl ( 66270L ) ;''', '''
	  println () ;
	  tf_cap_begin ( TF_DIAG_OVERFULL_VBOX ) ;   /* TeXforge 0006 */
	  printnl ( 66270L ) ;''')
edit('xetex0.c', '''
    else print ( 66262L ) ;
    printint ( line ) ;
    println () ;
  }''', '''
    else print ( 66262L ) ;
    printint ( line ) ;
    println () ;
  }
  tf_diag_box ( packbeginline , line ) ;   /* TeXforge 0006 */''')

append('xetex0.c', '''
/* ---- TeXforge 0006: diagnostics ---- */
#define TF_CAP_SIZE 4096
static char tf_cap [TF_CAP_SIZE] ;
static int tf_cap_len ;
static int tf_cap_kind ;
static char tf_msg [TF_CAP_SIZE] ;
static char tf_help [TF_CAP_SIZE] ;

static void
tf_cap_char ( int c )
{
  if ( tf_cap_len < TF_CAP_SIZE )
    tf_cap [tf_cap_len++] = (char) c ;
}

static void
tf_cap_begin ( int kind )
{
  if ( ! TF_ON ( TF_MODE_DIAG ) )
    return ;
  tf_cap_on = 1 ;
  tf_cap_len = 0 ;
  tf_cap_kind = kind ;
}

/* The innermost input level that is a real file: its descriptor and current line. */
static void
tf_innermost_file ( int * fd , int * ln )
{
  int k ;
  if ( curinput .statefield != 0 && curinput .namefield > 19 ) {
    *fd = fileno ( inputfile [curinput .indexfield ]->f ) ;
    *ln = ( curinput .indexfield == inopen ) ? line : linestack [curinput .indexfield + 1 ] ;
    return ;
  }
  for ( k = inputptr - 1 ; k >= 0 ; k-- ) {
    if ( inputstack [k ].statefield != 0 && inputstack [k ].namefield > 19 ) {
      int idx = inputstack [k ].indexfield ;
      *fd = fileno ( inputfile [idx ]->f ) ;
      *ln = ( idx == inopen ) ? line : linestack [idx + 1 ] ;
      return ;
    }
  }
  *fd = -1 ;
  *ln = 0 ;
}

static int
tf_append_utf8 ( char * buf , int len , int c )
{
  unsigned char b [4] ;
  int n , k ;
  if ( c < 0x80 ) { b [0] = c ; n = 1 ; }
  else if ( c < 0x800 ) { b [0] = 0xC0 | ( c >> 6 ) ; b [1] = 0x80 | ( c & 0x3F ) ; n = 2 ; }
  else if ( c < 0x10000 ) { b [0] = 0xE0 | ( c >> 12 ) ; b [1] = 0x80 | ( ( c >> 6 ) & 0x3F ) ; b [2] = 0x80 | ( c & 0x3F ) ; n = 3 ; }
  else { b [0] = 0xF0 | ( c >> 18 ) ; b [1] = 0x80 | ( ( c >> 12 ) & 0x3F ) ; b [2] = 0x80 | ( ( c >> 6 ) & 0x3F ) ; b [3] = 0x80 | ( c & 0x3F ) ; n = 4 ; }
  for ( k = 0 ; k < n && len < TF_CAP_SIZE ; k++ )
    buf [len++] = (char) b [k] ;
  return len ;
}

/* A help line: a pool string of UTF-16 units (strings below 65536 are single characters), as
   UTF-8. */
static int
tf_append_str ( char * buf , int len , strnumber s )
{
  poolpointer j , e ;
  if ( s < 65536L )
    return tf_append_utf8 ( buf , len , s ) ;
  e = strstart [( s + 1 ) - 65536L ] ;
  for ( j = strstart [( s ) - 65536L ] ; j < e && len < TF_CAP_SIZE ; j++ ) {
    int c = strpool [j ] ;
    if ( c >= 0xD800 && c <= 0xDBFF && j + 1 < e && strpool [j + 1 ] >= 0xDC00 && strpool [j + 1 ] <= 0xDFFF ) {
      c = 0x10000 + ( c - 0xD800 ) * 1024 + ( strpool [j + 1 ] - 0xDC00 ) ;
      j++ ;
    }
    len = tf_append_utf8 ( buf , len , c ) ;
  }
  return len ;
}

/* Called at the start of error(): the message is what was printed since print_err. */
static void
tf_diag_error ( void )
{
  int kind = tf_fatal_pending ? TF_DIAG_FATAL : TF_DIAG_ERROR ;
  int msglen = tf_cap_len , hlen = 0 , fd , ln , k ;
  tf_fatal_pending = 0 ;
  tf_cap_on = 0 ;
  memcpy ( tf_msg , tf_cap , msglen ) ;
  if ( useerrhelp ) {
    integer oldselector = selector ;
    integer oldtally = tally ;
    selector = 16 ;   /* no_print */
    tf_cap_on = 1 ;
    tf_cap_len = 0 ;
    giveerrhelp () ;
    tf_cap_on = 0 ;
    selector = oldselector ;
    tally = oldtally ;
    hlen = tf_cap_len ;
    memcpy ( tf_help , tf_cap , hlen ) ;
  } else {
    for ( k = helpptr - 1 ; k >= 0 ; k-- ) {
      hlen = tf_append_str ( tf_help , hlen , helpline [k ] ) ;
      if ( k > 0 && hlen < TF_CAP_SIZE ) tf_help [hlen++] = '\\n' ;
    }
  }
  tf_innermost_file ( &fd , &ln ) ;
  tf_diag ( kind , tf_msg , msglen , fd , ln , ln , tf_help , hlen ) ;
}

/* Called where hpack and vpack finish the first line of a box report. */
static void
tf_diag_box ( int packline , int lastline )
{
  int fd , ln , from ;
  if ( ! tf_cap_on || tf_cap_kind < TF_DIAG_OVERFULL_HBOX )
    return ;
  tf_cap_on = 0 ;
  tf_innermost_file ( &fd , &ln ) ;
  from = packline != 0 ? abs ( packline ) : lastline ;
  if ( outputactive )   /* "has occurred while \\output is active": no line range */
    from = lastline = 0 ;
  tf_diag ( tf_cap_kind , tf_cap , tf_cap_len , fd , from , lastline , (const char *) 0 , 0 ) ;
}
''')
