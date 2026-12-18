"""0020 -- Preview: each shipped page's DVI, handed to the host (docs/04-engine-abi.md §7.10).

What: with TF_MODE_PREVIEW, when a page goes out as DVI (\\pdfoutput <= 0 at shipout, so
ship_out calls dvi_ship_out), dvi_ship_out collects every byte it writes to the DVI file for
the page -- the preamble before the first page, then the page from bop to eop with the font
definitions (fnt_def) TeX writes inside it at each font's first use -- and at its very end,
after SyncTeX's end-of-sheet record and fflush(NULL), calls the import

  tf_dvi_page(index, pre, pre_len, page, page_len)

with the page's 0-based index (total_pages - 1, as tf_page's), the preamble (pre .. the end of
the comment; only with the first page: pre_len is 0 for every other) and the page.  The
preamble followed by every page handed over is the DVI file up to its postamble, byte for
byte.  This is before the quiescent point at which 0001 raises TF_EV_PAGE.  Only a page that
was written counts: a huge page ("Huge page cannot be shipped out") jumps to lab30 before
anything of it, the preamble included, is written.  The postamble is not handed over.

The copy is XeTeX's (engines/patches/xetex/0009-preview-xdv.py), on the same code from
tex.web: TeX writes the DVI through dvi_buf, flushing one half while it fills the other
(tex.web §595-§598).  Bytes are copied from the half dvi_swap is about to write (dvi_gone is
its position in the file) and, after the eop, from the bytes not yet written: the half behind
the current one (positions below dvi_offset) and the current one up to dvi_ptr.  Nothing is
flushed early: dvi_gone decides which movements can be optimised (tex.web §611), so flushing
would change the DVI.  The DVI file itself is written as before, in every mode.

The hand-over is at the very end of dvi_ship_out, after synctex_teehs and after every stdio
stream is flushed, so that the page's SyncTeX sheet is complete in the host's file system when
the host hears of the page (docs/04 §7.3, §7.7).  A hook before the sheet's end breaks the
host's split of the SyncTeX file.

The collection buffer is on the heap and its pointer in linear memory; outside dvi_ship_out
the collection is off, so a checkpoint, always taken at a quiescent point, holds no page half
made.  The PDF back end (pdf_ship_out) is not touched.

Why: dvips writes a page from the DVI file as far as TeX has written it (the host's DviPages),
so a DVI document (PSTricks, PostScript specials) can be previewed page by page, as PDF pages
are; the file itself lags behind by up to half of dvi_buf.
"""

expect('pdftex0.c', '''pageloc = dvioffset + dviptr ;
    {
      dvibuf [dviptr ]= 139 ;''')   # bop, in dvi_ship_out only
expect('pdftex0.c', '''dvifour ( lastbop ) ;
    lastbop = pageloc ;''')

insert_after('pdftex0.c', 'static void tf_page_hook ( void ) ;', '''
static void tf_dvi_begin ( void ) ;   /* TeXforge 0020 */
static void tf_dvi_swap ( integer a , integer b ) ;
static void tf_dvi_shipped ( void ) ;
static void tf_dvi_hand ( void ) ;
''')

# dvi_swap: copy what is about to be written.
edit('pdftex0.c', '''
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
    tf_dvi_swap ( 0 , halfbuf - 1 ) ;   /* TeXforge 0020 */
    writedvi ( 0 , halfbuf - 1 ) ;
    dvilimit = halfbuf ;
    dvioffset = dvioffset + dvibufsize ;
    dviptr = 0 ;
  }
  else {

    tf_dvi_swap ( halfbuf , dvibufsize - 1 ) ;   /* TeXforge 0020 */
    writedvi ( halfbuf , dvibufsize - 1 ) ;
    dvilimit = dvibufsize ;
  }
  dvigone = dvigone + halfbuf ;''')

# dvi_ship_out: start collecting where this page's bytes start (the preamble's, for the first
# page), after the huge-page test.
insert_before('pdftex0.c', '''if ( totalpages == 0 )
    {
      {
	dvibuf [dviptr ]= 247 ;''', '''if ( TF_PREVIEW )   /* TeXforge 0020: collect this page's DVI */
    tf_dvi_begin () ;
    ''')

# ... take the rest after the eop (reached only when the page was written) ...
edit('pdftex0.c', '''
    {
      dvibuf [dviptr ]= 140 ;
      incr ( dviptr ) ;
      if ( dviptr == dvilimit )
      dviswap () ;
    }
    incr ( totalpages ) ;
    curs = -1 ;''', '''
    {
      dvibuf [dviptr ]= 140 ;
      incr ( dviptr ) ;
      if ( dviptr == dvilimit )
      dviswap () ;
    }
    incr ( totalpages ) ;
    curs = -1 ;
    tf_dvi_shipped () ;   /* TeXforge 0020 */''')

# ... and hand them over at the very end of dvi_ship_out, after SyncTeX's end of sheet.
edit('pdftex0.c', '''
  }
  synctexteehs () ;
}
integer
getpdfcompresslevel ( void )''', '''
  }
  synctexteehs () ;
  tf_dvi_hand () ;   /* TeXforge 0020 */
}
integer
getpdfcompresslevel ( void )''')

append('pdftex0.c', r'''
/* ---- TeXforge 0020: each page's DVI for the preview (docs/04 §7.10) ---- */
static unsigned char * tf_dvi_buf ;
static int tf_dvi_len , tf_dvi_cap ;
static integer tf_dvi_start = -1 ;   /* the file position the collection starts at; -1: off */
static boolean tf_dvi_pending ;   /* a page is collected; tf_dvi_hand hands it over */
static int tf_dvi_prelen ;   /* of the collected bytes, the preamble's (first page only) */

static void
tf_dvi_put ( const unsigned char * s , int n )
{
  if ( n <= 0 )
  return ;
  if ( tf_dvi_len + n > tf_dvi_cap ) {
    while ( tf_dvi_len + n > tf_dvi_cap )
    tf_dvi_cap = tf_dvi_cap ? 2 * tf_dvi_cap : 65536 ;
    tf_dvi_buf = (unsigned char *) xrealloc ( tf_dvi_buf , tf_dvi_cap ) ;
  }
  memcpy ( tf_dvi_buf + tf_dvi_len , s , n ) ;
  tf_dvi_len += n ;
}

static void
tf_dvi_begin ( void )
{
  tf_dvi_len = 0 ;
  tf_dvi_start = dvioffset + dviptr ;
}

/* dvi_swap is about to write dvi_buf[a..b], which is at dvi_gone in the file. */
static void
tf_dvi_swap ( integer a , integer b )
{
  integer skip ;
  if ( tf_dvi_start < 0 )
  return ;
  skip = tf_dvi_start - dvigone ;
  if ( skip < 0 )
  skip = 0 ;
  if ( skip <= b - a )
  tf_dvi_put ( &dvibuf [a + skip ], b - a + 1 - skip ) ;
}

/* After the page's eop: the bytes not yet written. */
static void
tf_dvi_shipped ( void )
{
  integer q ;
  if ( tf_dvi_start < 0 )
  return ;
  q = dvigone > tf_dvi_start ? dvigone : tf_dvi_start ;
  if ( q < dvioffset ) {   /* the half behind the current one */
    tf_dvi_put ( &dvibuf [q - dvioffset + dvibufsize ], dvioffset - q ) ;
    q = dvioffset ;
  }
  tf_dvi_put ( &dvibuf [q - dvioffset ], dvioffset + dviptr - q ) ;
  tf_dvi_prelen = lastbop - tf_dvi_start ;   /* the preamble, before the first page; else 0 */
  tf_dvi_start = -1 ;
  tf_dvi_pending = true ;
}

/* The end of dvi_ship_out, after SyncTeX's end of sheet: every stream flushed, then the page
   (and with the first page, the preamble) to the host. */
static void
tf_dvi_hand ( void )
{
  int pre ;
  if ( ! tf_dvi_pending )
  return ;
  tf_dvi_pending = false ;
  fflush ( NULL ) ;
  pre = tf_dvi_prelen ;
  tf_dvi_page ( totalpages - 1 , tf_dvi_buf , pre , tf_dvi_buf + pre , tf_dvi_len - pre ) ;
  tf_dvi_len = 0 ;
}
''')
