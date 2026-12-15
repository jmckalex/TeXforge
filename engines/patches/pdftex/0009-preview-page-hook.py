"""0009 -- Preview: the page hook (docs/04-engine-abi.md §7.3).

What: with TF_MODE_PREVIEW, at the very end of pdf_ship_out for a page
(after the page's contents, Page dictionary, resources, annotations,
destinations, the images, forms and \\pdfobj objects it was the first to use,
the fonts it was the first to use (0010), and SyncTeX's end-of-sheet record),
the engine
  * flushes its PDF buffer (pdf_flush) and every stdio output stream
    (fflush(NULL): the PDF file, the SyncTeX file, the log), so that every
    byte of the page is in the host's file system;
  * calls the import tf_page(index, page_obj, parent_obj, info) with the
    0-based page index, the Page dictionary's object number, the number it
    names as /Parent (pdf_last_pages: a page-tree node that pdfTeX writes only
    at the end of the job), and a tf_page_info: the media box pdfTeX writes
    (0 0 cur_page_width cur_page_height in scaled points, before \\mag),
    \\count0-\\count9, the highest object number allocated (sys_obj_ptr),
    \\mag, and \\pdfpagesattr as text -- what pdfTeX will put on the root of
    its page tree, which the renderer puts on the one-page tree it makes
    (docs/08 §2).

Nothing happens for a page that pdf_ship_out abandons ("Huge page cannot be
shipped out" jumps past the writing) or for a form XObject, which goes
through the same procedure.

\\pdfpagesattr is converted with tokens_to_string, as pdfTeX itself converts
it at the end of the job, and the string is flushed again at once; the
globals tokens_to_string touches (last_tokens_string, old_setting) are
saved and restored, so no state TeX can observe changes.  The flushes only
move bytes from buffers in linear memory to the host earlier than otherwise:
the PDF buffer holds no open stream at this point and nothing later looks
back into it.

Why: the core turns the objects written since the previous page into the
page's bundle the moment the page is shipped (docs/08 §1); for that it
needs to know where a page ends, which object is its Page dictionary, and
which number to define as its parent.  The page tree itself is written at
the end of the job, so the hook carries what the renderer would otherwise
find there.

eqtb[29391+k] is \\count k, eqtb[29294] \\mag and eqtb[27168]
\\pdfpagesattr in this build (checked against the shipout banner, the
SyncTeX call and the page-tree writer that use them).
"""

expect('pdftex0.c', '''
  isshippingpage = shippingpage ;
  if ( shippingpage ) 
  {
    if ( termoffset > maxprintline - 9 ) 
    println () ;
    else if ( ( termoffset > 0 ) || ( fileoffset > 0 ) ) 
    printchar ( 32 ) ;
    printchar ( 91 ) ;
    j = 9 ;
    while ( ( eqtb [29391 + j ].cint == 0 ) && ( j > 0 ) ) decr ( j ) ;''')
expect('pdftex0.c', '''
  if ( shippingpage )
  synctexsheet ( eqtb [29294 ].cint ) ;''')
expect('pdftex0.c', '''
if ( isroot && ( eqtb [27168 ].hh .v.RH != -268435455L ) )
pdfprinttoksln ( eqtb [27168 ].hh .v.RH ) ;''')

insert_after('pdftex0.c', '#define TF_PREVIEW TF_ON ( TF_MODE_PREVIEW )', '''
static int tf_page_pending ;   /* 0009: a page's writing finished; tf_page is due */
static void tf_page_hook ( void ) ;
''')

# The end of @<Finish shipping@>, reached only when the box was written (a huge page jumps to
# lab30 past it); then SyncTeX's end of sheet; then the hook.
edit('pdftex0.c', '''
    flushlist ( pdfbeadlist ) ;
  }
  lab30: ;
  if ( shippingpage )
  synctexteehs () ;
  else synctexmrofxfdp () ;''', '''
    flushlist ( pdfbeadlist ) ;
  }
  if ( shippingpage && TF_PREVIEW )   /* TeXforge 0009 */
  tf_page_pending = 1 ;
  lab30: ;
  if ( shippingpage )
  synctexteehs () ;
  else synctexmrofxfdp () ;
  if ( tf_page_pending ) {   /* TeXforge 0009: every byte of the page is written */
    tf_page_pending = 0 ;
    tf_page_hook () ;
  }''')

append('pdftex0.c', '''
/* ---- TeXforge 0009: the page hook ---- */
static void
tf_page_hook ( void )
{
  register memoryword * eqtb = zeqtb ;
  tf_page_info info ;
  strnumber s = 0 , savedlast = lasttokensstring ;
  unsigned char savedsetting = oldsetting ;
  int k ;
  pdfflush () ;
  fflush ( NULL ) ;
  info .box [0 ]= 0 ;
  info .box [1 ]= 0 ;
  info .box [2 ]= curpagewidth ;
  info .box [3 ]= curpageheight ;
  for ( k = 0 ; k < 10 ; k++ )
    info .counts [k ]= eqtb [29391 + k ].cint ;
  info .max_object = sysobjptr ;
  info .mag = eqtb [29294 ].cint ;
  info .inherited = 0 ;
  info .inherited_len = 0 ;
  if ( eqtb [27168 ].hh .v.RH != -268435455L ) {   /* \\pdfpagesattr */
    s = tokenstostring ( eqtb [27168 ].hh .v.RH ) ;
    info .inherited = (int32_t) (intptr_t) &strpool [strstart [s ]];
    info .inherited_len = strstart [s + 1 ]- strstart [s ];
  }
  tf_page ( totalpages - 1 , pdflastpage , pdflastpages , &info ) ;
  if ( s != 0 )
    flushstr ( s ) ;
  lasttokensstring = savedlast ;
  oldsetting = savedsetting ;
}
''')
