"""0018 -- Inject: TeX source put at the front of the input of a paused engine (docs/04 §2.5), XeTeX.

What: the export tf_inject(text, len).  While the engine is paused at a quiescent point
(main_control returned at big_switch and tf_run has not been called since), it tokenises the
bytes under the fixed regime of engines/src/tf_inject.h, not the catcodes in force (the pause
may be inside verbatim), enters the names it meets in the hash as get_next does when
no_new_control_sequence is false (one character: single_base + c; the names of two or more
through id_lookup, in buffer[first..], as \\csname does, tex.web §374), and pushes the list as
an inserted token list (begin_token_list(p, inserted), tex.web §323), so that the get_x_token
at tf_resume reads it before anything else.  TeX then executes the tokens itself; tf.clock
goes on counting quiescent points as they run.  When the list is used up, end_token_list frees
it (tex.web §324), as any inserted list.

It refuses, changing nothing, when the engine is not paused (not sliced, before the first
tf_run, after the end) or when the text is malformed (braces that do not balance): the text is
scanned once to check it, and only then a second time to build the list.

Why: labels and citations reach TeX only when the .aux is read at \\begin{document}.  With
this, the session can give a paused engine the changed \\newlabel and \\bibcite lines where they
are needed, instead of typesetting again from page 1.

Everything it changes is in linear memory: one-word nodes from avail, the input stack, the
hash and the string pool for new names, buffer above first, max_buf_stack.  A checkpoint
taken between tf_inject and the next tf_run is therefore a checkpoint like any other.

XeTeX: as pdfTeX's 0018, with LuaTeX's regime: the text is UTF-8, and a character from
0x80 up is a letter when iswalpha() says so, else other (XeLaTeX reads the .aux as UTF-8, with
Unicode letters as letters).  A name of one character of the BMP is single_base + c; any other
is entered by id_lookup, from code points in buffer[first..], as \\csname does.

The constants are xetex.web's as web2c compiled them into xetex0.c (expect() below): the null
pointer -268435455 (min_halfword), a character token cmd * 0x200000 + c, cs_token_flag
0x1FFFFFF, active_base 1, single_base 1114113, null_cs 1179649, inserted 5, and pool string
65538, "buffer size".
"""

expect('xetex0.c', """p = avail ;
  if ( p != -268435455L )
  avail = mem [avail ].hh .v.RH ;""")
expect('xetex0.c', """if ( ( j > first + 1 ) || ( buffer [first ]> 65535L ) )
	{
	  nonewcontrolsequence = false ;
	  curcs = idlookup ( first , j - first ) ;
	  nonewcontrolsequence = true ;
	}
	else if ( j == first )
	curcs = 1179649L ;
	else curcs = 1114113L + buffer [first ];""")
expect('xetex0.c', """curtok = curcs + 33554431L ;
	backinput () ;""")   # cs_token_flag
expect('xetex0.c', 'begintokenlist ( p , 5 ) ;')   # an inserted list: token type 5 (xetex.web: backed_up_char is 3)
expect('xetex0.c', """case 14 :
      case 30 :
      case 46 :
	{
	  curcs = curchr + 1 ;""")   # get_next: an active character is active_base + c
expect('xetex0.c', 'buffer [j ]= mem [p ].hh .v.LH % 2097152L ;')   # a character token is cmd * 0x200000 + chr
expect_pool(65538, 'buffer size')

append('xetex0.c', r"""
/* ---- TeXforge 0018: inject (docs/04 section 2.5; engines/src/tf_inject.h), XeTeX ---- */
#include <wctype.h>
static halfword tf_inj_head, tf_inj_tail ;

static int
tf_inj_token ( halfword t )
{
  halfword p = getavail () ;
  zmem [p ].hh .v.LH = t ;
  if ( tf_inj_head == -268435455L )
  tf_inj_head = p ;
  else zmem [tf_inj_tail ].hh .v.RH = p ;
  tf_inj_tail = p ;
  return 0 ;
}

static int
tf_inj_char ( int cat , int c )
{
  return tf_inj_token ( cat * 2097152L + c ) ;
}

static int
tf_inj_active ( int c )
{
  return tf_inj_token ( 33554431L + 1 + c ) ;   /* cs_token_flag + active_base + c */
}

/* A name, as \csname makes one: its characters (decoded from UTF-8) in buffer[first..]; one
   character of the BMP is single_base + c, anything longer goes through id_lookup. */
static int
tf_inj_cs ( const unsigned char * s , int len )
{
  halfword p ;
  int k = 0 , n = 0 ;
  while ( k < len ) {
    int c = s [k++ ] , more = c >= 0xF0 ? 3 : c >= 0xE0 ? 2 : c >= 0xC0 ? 1 : 0 ;
    if ( more ) c &= 0x3F >> more ;
    while ( more-- > 0 && k < len ) c = ( c << 6 ) | ( s [k++ ] & 0x3F ) ;
    if ( first + n >= maxbufstack ) {   /* as \csname does */
      maxbufstack = first + n + 1 ;
      if ( maxbufstack >= bufsize )
      overflow ( 65538L , bufsize ) ;
    }
    buffer [first + n ]= c ;
    n++ ;
  }
  if ( n == 0 )
  p = 1179649L ;   /* null_cs */
  else if ( n == 1 && buffer [first ]<= 65535L )
  p = 1114113L + buffer [first ];   /* single_base + c */
  else {
    boolean nncs = nonewcontrolsequence ;
    nonewcontrolsequence = false ;
    p = idlookup ( first , n ) ;
    nonewcontrolsequence = nncs ;
  }
  return tf_inj_token ( 33554431L + p ) ;
}

#define TF_INJ_UTF8 1
#define TF_INJ_HIGH_CAT(c) ( iswalpha ( c ) ? 11 : 12 )
#include "tf_inject.h"

/* Tokenise `len` bytes and put them at the front of the input of the paused engine.  TF_INJ_*. */
__attribute__ (( used )) int
tf_inject ( const unsigned char * src , int len )
{
  int r ;
  if ( ! TF_ON ( TF_MODE_SLICED ) || ! tf_resume_pending || len < 0 )
  return TF_INJ_NOT_PAUSED ;
  r = tf_inj_scan ( src , len , 0 ) ;
  if ( r != TF_INJ_OK )
  return r ;
  tf_inj_head = -268435455L ;
  r = tf_inj_scan ( src , len , 1 ) ;   /* the text passed the check: cannot fail */
  if ( tf_inj_head != -268435455L )
  begintokenlist ( tf_inj_head , 5 ) ;   /* ins_list: inserted */
  return r ;
}
""")
