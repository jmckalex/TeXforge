"""0018 -- Inject: TeX source put at the front of the input of a paused engine (docs/04 §2.5).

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

The constants are tex.web's as web2c compiled them into pdftex0.c (expect() below): the null
pointer -268435455 (min_halfword), cs_token_flag 4095, active_base 1, single_base 257,
null_cs 513, inserted 4, and pool string 258, "buffer size".
"""

expect('pdftex0.c', '''p = avail ;
  if ( p != -268435455L )
  avail = mem [avail ].hh .v.RH ;''')
expect('pdftex0.c', '''if ( j > first + 1 )
	{
	  nonewcontrolsequence = false ;
	  curcs = idlookup ( first , j - first ) ;
	  nonewcontrolsequence = true ;
	}
	else if ( j == first )
	curcs = 513 ;
	else curcs = 257 + buffer [first ];''')
expect('pdftex0.c', '''nonewcontrolsequence = false ;
  getnext () ;
  nonewcontrolsequence = true ;
  if ( curcs == 0 )
  curtok = ( curcmd * 256 ) + curchr ;
  else curtok = 4095 + curcs ;''')
expect('pdftex0.c', 'begintokenlist ( p , 4 ) ;')   # an inserted list: token type 4 (tex.web §307)
expect('pdftex0.c', '''case 14 :
      case 30 :
      case 46 :
	{
	  curcs = curchr + 1 ;''')   # get_next: an active character is active_base + c (tex.web §357)
expect_pool(258, 'buffer size')

append('pdftex0.c', r'''
/* ---- TeXforge 0018: inject (docs/04 section 2.5; engines/src/tf_inject.h) ---- */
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
  return tf_inj_token ( cat * 256 + c ) ;
}

static int
tf_inj_active ( int c )
{
  return tf_inj_token ( 4095 + 1 + c ) ;   /* cs_token_flag + active_base + c */
}

static int
tf_inj_cs ( const unsigned char * s , int len )
{
  halfword p ;
  if ( len == 0 )
  p = 513 ;   /* null_cs */
  else if ( len == 1 )
  p = 257 + s [0 ];   /* single_base + c */
  else {
    int k ;
    boolean nncs = nonewcontrolsequence ;
    if ( first + len > maxbufstack ) {   /* as tex.web section 374 */
      maxbufstack = first + len ;
      if ( maxbufstack >= bufsize )
      overflow ( 258 , bufsize ) ;
    }
    for ( k = 0 ; k < len ; k++ )
    buffer [first + k ]= s [k ];
    nonewcontrolsequence = false ;
    p = idlookup ( first , len ) ;
    nonewcontrolsequence = nncs ;
  }
  return tf_inj_token ( 4095 + p ) ;
}

#define TF_INJ_UTF8 0
#define TF_INJ_HIGH_CAT(c) 13   /* pdfLaTeX's inputenc makes 0x80..0xFF active */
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
  begintokenlist ( tf_inj_head , 4 ) ;   /* ins_list: inserted */
  return r ;
}
''')
