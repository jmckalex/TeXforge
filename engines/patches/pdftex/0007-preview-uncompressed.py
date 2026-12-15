"""0007 -- Preview: no compression, no object streams (docs/04-engine-abi.md §7.1).

What: with TF_MODE_PREVIEW, the back end reads \\pdfcompresslevel and
\\pdfobjcompresslevel as 0 at the three places it consults them:
  * pdf_begin_stream, which decides whether a stream is deflated;
  * get_pdf_compress_level, through which the C half of the back end
    (writezip.c, writepng.c) asks the same question;
  * check_pdfversion, which fixes the object-stream level for the whole job
    when the first byte of PDF is written (so pdf_os_enable stays false and
    every object is written directly into the PDF stream, with a classic
    cross-reference table at the end).
The two registers themselves are untouched: \\the\\pdfcompresslevel still
shows what the document set, and nothing TeX computes depends on them.

pdf_begin_obj and pdf_begin_dict also test \\pdfcompresslevel, but only in
object-stream mode, which preview mode never enters.

Why: the core finds each object in the PDF stream by the offset the object
hook (0008) reports and scans its dictionary for references (docs/08 §1);
the renderer is handed the objects verbatim.  Both need plain objects, and a
deflated content stream would cost the keystroke path a decompression for
nothing.  The output is what the same document gives with
\\pdfcompresslevel=0 \\pdfobjcompresslevel=0, which is what the preview
fidelity test compares it with (docs/12 §3).

eqtb[29343] is \\pdfcompresslevel and eqtb[29363] \\pdfobjcompresslevel in
this build: the patch checks that IniTeX's defaults (9 and 0) are stored
there.
"""

expect('pdftexini.c', '''
    eqtb [29343 ].cint = 9 ;
    eqtb [29363 ].cint = 0 ;''')

insert_after('pdftex0.c', 'static int tf_quiescent ( void ) ;', '''
/* TeXforge 0007-0011: the preview back end (docs/04 §7) */
#define TF_PREVIEW TF_ON ( TF_MODE_PREVIEW )
''')

edit('pdftex0.c', '''
  pdflastbyte = 0 ;
  if ( eqtb [29343 ].cint > 0 )''', '''
  pdflastbyte = 0 ;
  if ( eqtb [29343 ].cint > 0 && ! TF_PREVIEW )   /* TeXforge 0007: never deflate in preview mode */''')

edit('pdftex0.c', '''
getpdfcompresslevel ( void )
{
  register integer Result; getpdfcompresslevel_regmem
  Result = eqtb [29343 ].cint ;''', '''
getpdfcompresslevel ( void )
{
  register integer Result; getpdfcompresslevel_regmem
  Result = TF_PREVIEW ? 0 : eqtb [29343 ].cint ;   /* TeXforge 0007 */''')

edit('pdftex0.c', '''
    fixedpdfobjcompresslevel = fixint ( eqtb [29363 ].cint , 0 , 3 ) ;''', '''
    fixedpdfobjcompresslevel = TF_PREVIEW ? 0 : fixint ( eqtb [29363 ].cint , 0 , 3 ) ;   /* TeXforge 0007 */''')
