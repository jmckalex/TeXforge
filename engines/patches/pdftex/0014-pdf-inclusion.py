"""0014 -- PDF image inclusion: the real pdftoepdf.cc, and its late font objects in preview mode
(docs/04-engine-abi.md §7.5, §9).

The build (engines/scripts/build-pdftex.sh) links pdfTeX's own pdftoepdf.cc and the xpdf TeX Live
ships for it in place of mp-tikz-wasm's stub, which failed every \\pdfximage of a PDF file
("not available in tex.wasm (DVI mode only)").  pdftoepdf.cc itself is compiled as it is, but for
one thing preview mode needs:

What: with TF_MODE_PREVIEW, at the end of write_epdf (the included page has been copied: the form
XObject, its resources, and every indirect object they reach, through pdf_begin_obj and
pdf_begin_dict and so through the object hook of 0008), the font descriptors of the included
file's replaced fonts are written at once, by the stock writer, whole:

  * when \\pdfinclusioncopyfonts is 0 (the default), an embedded Type 1 or Type 1C font of the
    included file whose PostScript name has a map entry with a font file (Computer Modern, the
    AMS fonts, Latin Modern, the URW fonts...) is not copied: pdfTeX writes a font dictionary of
    its own that names a font descriptor (epdf_create_fontdescriptor, shared with the document's
    own use of the same font file) and a font name object (get_fn_objnum), and writes those, with
    the font file from the TeX tree subset to the glyphs the included file's /CharSet names, at
    the end of the job (write_fontdescriptors);
  * a page that includes such a figure would then refer to objects that do not exist until the
    end of the document: provisional in the preview until then (docs/08 §1), and never complete
    while the user types;
  * so tf_write_epdf_font (writefont.c) writes each such descriptor that is not written yet, with
    its font file whole (the map entry's subset flag cleared, as 0010 does for the document's own
    fonts: a later figure, or the document's own text, may need any glyph of a descriptor that
    is shared), and its font name object; and when the descriptor was written already (0010
    wrote it with the document's first use of the font, before any figure asked for a font name
    object), it writes just the font name object.  The end-of-job writers skip what is written
    (0010's test, tf_obj_written).

Everything else write_epdf writes it writes during the shipout that includes the image (the
image loop at the end of pdf_ship_out, before the page's resources and before the page hook),
or at once for \\immediate\\pdfximage: the encodings of replaced fonts (epdf_write_enc), the
page group, every copied object (writeRefs).  An object a second inclusion of the same file
reaches is written once (pdftoepdf's per-document list of copied objects, in linear memory like
every other piece of its state).

Why: a page must be drawable when it ships (docs/08 §1); figures as PDF files are the commonest
inclusion a paper makes, and most of those made with TeX carry Computer Modern.

What changes in preview mode: a replaced font of an included file is embedded whole, without a
subset tag, and its objects come with the first page that includes it.  Pixels are the same
(docs/12 §3).  Without TF_MODE_PREVIEW nothing changes.
"""

# ------------------------------------------------------------------ pdftoepdf.cc

insert_after('pdftexdir/pdftoepdf.cc', '''
extern integer zround(double);
}''', '''

/* TeXforge 0014 */
extern "C" {
#include "tf_abi.h"
extern void tf_write_epdf_font(fd_entry *);
}''')

insert_before('pdftexdir/pdftoepdf.cc', '''
void write_epdf(void)
{''', '''
/* TeXforge 0014: in preview mode, the font descriptors (and font name objects) of the included
 * file's replaced fonts, at once rather than at the end of the job.  inObjList is the document's
 * list of what has been copied from it; tf_write_epdf_font writes nothing twice. */
static void tf_preview_epdf_fonts(void)
{
    InObj *r;
    for (r = inObjList; r != 0; r = r->next)
        if ((r->type == objFont || r->type == objFontDesc) && r->fd != NULL)
            tf_write_epdf_font(r->fd);
}

''')

edit('pdftexdir/pdftoepdf.cc', '''
    // write out all indirect objects
    writeRefs();
''', '''
    // write out all indirect objects
    writeRefs();

    if (TF_ON(TF_MODE_PREVIEW))   /* TeXforge 0014 */
        tf_preview_epdf_fonts();
''')

# ------------------------------------------------------------------ writefont.c (after 0010)

append('pdftexdir/writefont.c', '''
/**********************************************************************/
/* TeXforge 0014: a font descriptor that pdftoepdf.cc made for a replaced font of an included PDF
 * (epdf_create_fontdescriptor), written now if it is not written yet: font file whole, font name
 * object, descriptor, as write_fontdescriptor writes them at the end of a stock job.  If it is
 * written (0010 wrote it with the document's own first use of the font), only a font name object
 * allocated since (get_fn_objnum) is left to write. */

void tf_write_epdf_font(fd_entry * fd)
{
    if (fd == NULL || fd->fm == NULL || fd->fd_objnum == 0)
        return;
    if (!tf_obj_written(fd->fd_objnum)) {
        if (is_type1(fd->fm) && is_subsetted(fd->fm))
            unset_subsetted(fd->fm);    /* whole, as 0010 embeds every font */
        write_fontdescriptor(fd);
    } else if (fd->fn_objnum != 0 && !tf_obj_written(fd->fn_objnum))
        write_fontname_object(fd);
}
''')
