"""0011 -- Preview: the destination hook (docs/04-engine-abi.md §7.6).

What: with TF_MODE_PREVIEW, as @<Write out PDF mark destinations@> writes
each destination object of the page being shipped, a named destination
(\\pdfdest name{...}, which is what hyperref places) is reported through the
import tf_dest(name, len, page_index, x, y): the name's bytes from the string
pool (obj_info of the destination object is minus that string's number), the
0-based page index, and the point the destination shows, in PDF coordinates
(scaled points before \\mag, from the page's lower left corner, as pdf_x and
pdf_y compute them): for /XYZ and /FitR the left and top, for /FitH and
/FitBH x = 0 and the top, for /FitV and /FitBV the left and the page's top,
for /Fit and /FitB the page's top left corner.

Not reported: destinations by number (\\pdfdest num n), which a link reaches
by an indirect reference to the destination object itself, an object of
the page that the core finds in its object store; and structure
destinations (PDF 2.0, \\pdfdest ... struct), which pdfTeX writes as plain
objects too.

Why: a named destination is resolved through the name tree, which pdfTeX
writes only at the end of the job; an internal link names a destination,
and the core resolves it to a page and a position for the preview
(docs/08 §5) while the job is still running.

In the dest node i: mem[i+1] is pdf_left, mem[i+2] pdf_top, mem[i+5].b0 the
type (0 xyz ... 7 fitr, pdf_dest_* in pdftex.web), mem[i+5].b1 named_id,
mem[i+6].rh the structure object (null for an ordinary destination).
"""

expect_pool(1180, 'ext5')
expect_pool(1187, "destination has been already written (this shouldn't happen)")
expect_pool(1189, '/XYZ ')

insert_after('pdftex0.c', 'static void tf_preview_fonts ( halfword p ) ;', '''
static void tf_dest_hook ( integer k , halfword i ) ;   /* 0011 */
''')

insert_after('pdftex0.c', '''
	if ( ( objtab [mem [k ].hh .v.LH ].int2 > -1 ) )
	pdferror ( 1180 , 1187 ) ;
	else {

	  i = objtab [mem [k ].hh .v.LH ].int4 ;''', '''
	  if ( TF_PREVIEW )   /* TeXforge 0011 */
	  tf_dest_hook ( mem [k ].hh .v.LH , i ) ;''')

append('pdftex0.c', '''
/* ---- TeXforge 0011: the destination hook ---- */
static void
tf_dest_hook ( integer k , halfword i )
{
  register memoryword * mem = zmem ;
  strnumber s ;
  scaled x = 0 , y = curpageheight ;   /* pdf_x(0), pdf_y(0) with pdf_origin_h = 0, pdf_origin_v = page height */
  if ( mem [i + 5 ].hh.b1 <= 0 || mem [i + 6 ].hh .v.RH != -268435455L )
    return ;   /* by number, or a structure destination */
  s = - (integer) objtab [k ].int0 ;
  switch ( mem [i + 5 ].hh.b0 ) {
  case 0 : case 7 :   /* xyz, fitr */
    x = mem [i + 1 ].cint - pdforiginh ;
    y = pdforiginv - mem [i + 2 ].cint ;
    break ;
  case 2 : case 5 :   /* fith, fitbh */
    x = 0 ;
    y = pdforiginv - mem [i + 2 ].cint ;
    break ;
  case 3 : case 6 :   /* fitv, fitbv */
    x = mem [i + 1 ].cint - pdforiginh ;
    y = curpageheight ;
    break ;
  default :           /* fit, fitb */
    break ;
  }
  tf_dest ( (const char *) &strpool [strstart [s ]], strstart [s + 1 ]- strstart [s ],
            totalpages - 1 , x , y ) ;
}
''')
