"""0007 -- Preview: no compression, no object streams, LuaTeX (docs/04-engine-abi.md §7.1).

What: with TF_MODE_PREVIEW,
  * init_pdf_outputparameters, which fixes the back end's compression for
    the whole job when the PDF file is begun, reads \\pdfvariable
    compresslevel and objcompresslevel as 0: pdf->compress_level and
    pdf->objcompresslevel are 0, so pdf->os_enable is false and every object
    is written directly into the PDF stream, with a classic cross-reference
    table at the end;
  * pdf_dict_add_streaminfo, the one place that puts /FlateDecode on a
    stream and turns deflating on, never does: an object that asks for its
    own level (pdf.obj{compresslevel = n} and pdf.immediateobj from Lua,
    which pdfobj.c and lpdflib.c put into pdf->compress_level for the
    duration of that object) is written uncompressed as well.
The registers are untouched: \\the\\pdfvariable compresslevel and
pdf.getcompresslevel() still show what the document set.

Why: the core finds each object by the offset the object hook (0008)
reports and scans its dictionary for references (docs/08 §1), and the
renderer is handed the objects verbatim; both need plain objects.  The
output is what the same document gives with \\pdfvariable compresslevel=0
\\pdfvariable objcompresslevel=0 in its preamble, which is what the preview
fidelity test compares it with.

The same as pdfTeX's 0007; LuaTeX keeps the levels in the PDF structure
rather than in TeX's registers, so the patch is on the structure.
"""

edit('luatexdir/pdf/pdfgen.c', '''
    pdf->compress_level = fix_int(pdf_compress_level, 0, 9);''', '''
    pdf->compress_level = tf_on(TF_MODE_PREVIEW) ? 0 : fix_int(pdf_compress_level, 0, 9);   /* TeXforge 0007 */''')

edit('luatexdir/pdf/pdfgen.c', '''
    pdf->objcompresslevel = fix_int(pdf_obj_compress_level, 0, MAX_OBJ_COMPRESS_LEVEL);''', '''
    pdf->objcompresslevel = tf_on(TF_MODE_PREVIEW) ? 0 : fix_int(pdf_obj_compress_level, 0, MAX_OBJ_COMPRESS_LEVEL);   /* TeXforge 0007 */''')

edit('luatexdir/pdf/pdfgen.c', '''
void pdf_dict_add_streaminfo(PDF pdf)
{
    if (pdf->compress_level > 0) {''', '''
void pdf_dict_add_streaminfo(PDF pdf)
{
    if (pdf->compress_level > 0 && !tf_on(TF_MODE_PREVIEW)) {   /* TeXforge 0007: never deflate in preview mode */''')
