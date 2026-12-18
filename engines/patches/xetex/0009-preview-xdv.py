"""0009 -- Each shipped page's XDV, handed to the preview back end (docs/04-engine-abi.md, "XeTeX").

What: with TF_MODE_PREVIEW, ship_out collects every byte it writes to the XDV file -- the
preamble before the first page, then the page from bop to eop with the font definitions
(fnt_def, define_native_font) written for its first uses -- and hands them to the functions of
engines/src/tf_xdv.h at the end of ship_out, after SyncTeX's end-of-sheet record, so before the
quiescent point at which 0001 raises TF_EV_PAGE.  Only a page that was written counts (a huge
page jumps past the eop to lab30), as for pdfTeX's page hook:

  first page:   tf_xdv_open(<the output file's name, with .pdf for .xdv>),
                tf_xdv_pre(preamble), tf_xdv_page(page)
  later pages:  tf_xdv_page(page)
  the end:      tf_xdv_close(), in close_files_and_terminate, if a page was handed over.

How: TeX writes the DVI through dvi_buf, flushing one half while it fills the other
(tex.web §595-§598).  Bytes are copied from the half dvi_swap is about to write (dvi_gone is its
position in the file) and, at the end of ship_out, from the bytes not yet written: the half
behind the current one (position below dvi_offset) and the current one up to dvi_ptr.  Nothing
is flushed early: dvi_gone decides which movements can be optimised (tex.web §611), so flushing
would change the XDV.  The XDV file itself is written as before.

The bytes are taken after the eop, the page handed over at the very end of ship_out, after
synctex_teehs and after every stdio stream is flushed (fflush(NULL)), so that the SyncTeX sheet is
complete in the host's file system when the back end's page hook (tf_page) runs: the host splits
the SyncTeX file there (docs/04 §7.3), as after pdfTeX's hook.

The collection buffer is on the heap and its pointer in linear memory; outside ship_out the
collection is off, so a checkpoint, always taken at a quiescent point, holds no page half made.
"""

expect('xetex0.c', '''pageloc = dvioffset + dviptr ;
    {
      dvibuf [dviptr ]= 139 ;''')   # bop
expect('xetex0.c', '''dvifour ( lastbop ) ;
    lastbop = pageloc ;''')
expect('xetex0.c', '''{
      dvibuf [dviptr ]= 140 ;
      incr ( dviptr ) ;
      if ( dviptr == dvilimit )
      dviswap () ;
    }
    incr ( totalpages ) ;
    curs = -1 ;''')   # eop

insert_after('xetex0.c', 'static int tf_quiescent ( void ) ;', '''
static void tf_xdv_begin ( void ) ;   /* TeXforge 0009 */
static void tf_xdv_swap ( integer a , integer b ) ;
static void tf_xdv_shipped ( void ) ;
static void tf_xdv_hand ( void ) ;
static void tf_xdv_end ( void ) ;
''')

# dvi_swap: copy what is about to be written.
edit('xetex0.c', '''
  if ( dvilimit == dvibufsize )
  {
    writedvi ( 0 , halfbuf - 1 ) ;
    dvilimit = halfbuf ;
    dvioffset = dvioffset + dvibufsize ;
    dviptr = 0 ;
  }
  else {

    writedvi ( halfbuf , dvibufsize - 1 ) ;
    dvilimit = dvibufsize ;
  }
  dvigone = dvigone + halfbuf ;''', '''
  if ( dvilimit == dvibufsize )
  {
    tf_xdv_swap ( 0 , halfbuf - 1 ) ;   /* TeXforge 0009 */
    writedvi ( 0 , halfbuf - 1 ) ;
    dvilimit = halfbuf ;
    dvioffset = dvioffset + dvibufsize ;
    dviptr = 0 ;
  }
  else {

    tf_xdv_swap ( halfbuf , dvibufsize - 1 ) ;   /* TeXforge 0009 */
    writedvi ( halfbuf , dvibufsize - 1 ) ;
    dvilimit = dvibufsize ;
  }
  dvigone = dvigone + halfbuf ;''')

# ship_out: start collecting where this page's bytes start (the preamble's, for the first page).
insert_before('xetex0.c', '''if ( totalpages == 0 )
    {
      {
	dvibuf [dviptr ]= 247 ;''', '''if ( TF_ON ( TF_MODE_PREVIEW ) )   /* TeXforge 0009: collect this page's XDV */
    tf_xdv_begin () ;
    ''')

# ... take the rest after the eop (reached only when the page was written) ...
insert_after('xetex0.c', '''
    incr ( totalpages ) ;
    curs = -1 ;''', '''
    tf_xdv_shipped () ;   /* TeXforge 0009 */''')

# ... and hand them over at the end of ship_out, after SyncTeX's end of sheet.
insert_after('xetex0.c', '''
  }
  synctexteehs () ;''', '''
  tf_xdv_hand () ;   /* TeXforge 0009 */''')

# close_files_and_terminate: the end of the document.
insert_before('xetex0.c', '''
  synctexterminate ( logopened ) ;
  if ( logopened )''', '''
  tf_xdv_end () ;   /* TeXforge 0009 */''')

append('xetex0.c', r'''
/* ---- TeXforge 0009: each page's XDV for the preview back end (engines/src/tf_xdv.h) ---- */
#include "tf_xdv.h"
static unsigned char * tf_xdv_buf ;
static int tf_xdv_len , tf_xdv_cap ;
static integer tf_xdv_start = -1 ;   /* the file position the collection starts at; -1: off */
static boolean tf_xdv_opened ;
static boolean tf_xdv_pending ;   /* a page is collected; tf_xdv_hand hands it over */
static int tf_xdv_prelen ;   /* of the collected bytes, the preamble's (first page only) */

static void
tf_xdv_put ( const unsigned char * s , int n )
{
  if ( n <= 0 )
  return ;
  if ( tf_xdv_len + n > tf_xdv_cap ) {
    while ( tf_xdv_len + n > tf_xdv_cap )
    tf_xdv_cap = tf_xdv_cap ? 2 * tf_xdv_cap : 65536 ;
    tf_xdv_buf = (unsigned char *) xrealloc ( tf_xdv_buf , tf_xdv_cap ) ;
  }
  memcpy ( tf_xdv_buf + tf_xdv_len , s , n ) ;
  tf_xdv_len += n ;
}

static void
tf_xdv_begin ( void )
{
  tf_xdv_len = 0 ;
  tf_xdv_start = dvioffset + dviptr ;
}

/* dvi_swap is about to write dvi_buf[a..b], which is at dvi_gone in the file. */
static void
tf_xdv_swap ( integer a , integer b )
{
  integer skip ;
  if ( tf_xdv_start < 0 )
  return ;
  skip = tf_xdv_start - dvigone ;
  if ( skip < 0 )
  skip = 0 ;
  if ( skip <= b - a )
  tf_xdv_put ( &dvibuf [a + skip ], b - a + 1 - skip ) ;
}

/* After the page's eop: the bytes not yet written. */
static void
tf_xdv_shipped ( void )
{
  integer q ;
  if ( tf_xdv_start < 0 )
  return ;
  q = dvigone > tf_xdv_start ? dvigone : tf_xdv_start ;
  if ( q < dvioffset ) {   /* the half behind the current one */
    tf_xdv_put ( &dvibuf [q - dvioffset + dvibufsize ], dvioffset - q ) ;
    q = dvioffset ;
  }
  tf_xdv_put ( &dvibuf [q - dvioffset ], dvioffset + dviptr - q ) ;
  tf_xdv_prelen = lastbop - tf_xdv_start ;   /* the preamble, before the first page; else 0 */
  tf_xdv_start = -1 ;
  tf_xdv_pending = true ;
}

/* The end of ship_out, after SyncTeX's end of sheet: every stream flushed, then the page (and
   before the first page, the preamble) to the back end. */
static void
tf_xdv_hand ( void )
{
  int pre ;
  if ( ! tf_xdv_pending )
  return ;
  tf_xdv_pending = false ;
  fflush ( NULL ) ;
  pre = tf_xdv_prelen ;
  if ( ! tf_xdv_opened ) {
    char * name = gettexstring ( outputfilename ) ;
    size_t n = strlen ( name ) ;
    char * pdf = (char *) xmalloc ( n + 5 ) ;
    strcpy ( pdf , name ) ;
    if ( n >= 4 && strcmp ( pdf + n - 4 , ".xdv" ) == 0 )
    strcpy ( pdf + n - 4 , ".pdf" ) ;
    else strcat ( pdf , ".pdf" ) ;
    tf_xdv_opened = true ;
    tf_xdv_open ( pdf ) ;
    free ( pdf ) ;
    free ( name ) ;
    tf_xdv_pre ( tf_xdv_buf , pre ) ;
  }
  tf_xdv_page ( tf_xdv_buf + pre , tf_xdv_len - pre ) ;
  tf_xdv_len = 0 ;
}

static void
tf_xdv_end ( void )
{
  if ( tf_xdv_opened ) {
    tf_xdv_opened = false ;
    tf_xdv_close () ;
  }
}
''')
