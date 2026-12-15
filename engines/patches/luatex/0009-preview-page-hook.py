"""0009 -- Preview: the page hook, LuaTeX (docs/04-engine-abi.md §7.3).

What: with TF_MODE_PREVIEW and PDF output, at the very end of ship_out for
a page (after pdf_end_page has written the page's contents, Page
dictionary, annotations, destinations, the \\pdfextension obj objects,
forms and images it was the first to use, its resource dictionary and the
fonts it was the first to use (0010); after the stop_page_number callback,
and after SyncTeX's end-of-sheet record), the engine
  * flushes its PDF buffer (pdf_flush) and every stdio output stream
    (fflush(NULL): the PDF file, the SyncTeX file, the log), so that every
    byte of the page is in the host's file system;
  * calls the import tf_page(index, page_obj, parent_obj, info) with the
    0-based page index (total_pages - 1), the Page dictionary's object
    number (pdf->last_page), the number it names as /Parent
    (pdf->last_pages: a page-tree node that LuaTeX writes only at the end
    of the job), and a tf_page_info:
      - box: 0 0 page width, page height in scaled points (pdf->page_size,
        which pdf_end_page writes as the /MediaBox);
      - counts: \\count0-\\count9;
      - max_object: pdf->obj_ptr, the highest object number allocated;
      - mag: 1000 -- LuaTeX's PDF back end does not apply \\mag (pdf_add_bp
        converts with the fixed factor pstruct->k1), so neither may the host;
      - inherited: what LuaTeX will write on the root of its page tree
        (pdfpagetree.c): the \\pdfvariable pagesattr tokens as text, then
        the string pdf.setpagesattributes gave from Lua, joined by a space;
        the renderer puts it on the one-page tree it makes (docs/08 §2).

Nothing happens for a form XObject (ship_out with SHIPPING_FORM, which
pdf_end_page uses for the forms a page is the first to use, and
\\saveboxresource for \\immediate ones), for a page ship_out abandons ("Huge
page cannot be shipped out" jumps past the writing), or in DVI mode.

The page attributes are converted with tokenlist_to_cstring, as
pdf_print_toks converts them; it uses no TeX state, and the string is
freed after the call.  The Lua string is read from the registry table that
print_pdf_table_string reads.  The flushes only move bytes from buffers in
linear memory to the host earlier than otherwise: no stream is open at this
point and nothing later looks back into the buffer.

Why: the core turns the objects written since the previous page into the
page's bundle the moment the page is shipped (docs/08 §1); for that it
needs to know where a page ends, which object is its Page dictionary, and
which number to define as its parent.
"""

# ---------------------------------------------------------------- pdfshipout.c

insert_after('luatexdir/pdf/pdfshipout.c', '#include "ptexlib.h"', '''
#include "tf_luatex.h"   /* TeXforge 0009 */
extern void tf_page_hook(PDF pdf);
''')

edit('luatexdir/pdf/pdfshipout.c', '''
    if (shipping_mode == SHIPPING_PAGE)
        total_pages++;
    cur_s = -1;
    /*tex Finish shipping */
    backend_out_control[backend_control_end_page](pdf);
  DONE:''', '''
    if (shipping_mode == SHIPPING_PAGE)
        total_pages++;
    cur_s = -1;
    /*tex Finish shipping */
    backend_out_control[backend_control_end_page](pdf);
    if (shipping_mode == SHIPPING_PAGE && output_mode_used == OMODE_PDF && tf_on(TF_MODE_PREVIEW))
        tf_page_pending = 1;   /* TeXforge 0009: the page is written; the hook is due */
  DONE:''')

edit('luatexdir/pdf/pdfshipout.c', '''
    /*tex Finish sheet {\\sl Sync\\TeX} information record. */
    if (synctex_par)
        synctexteehs();
    global_shipping_mode = NOT_SHIPPING;''', '''
    /*tex Finish sheet {\\sl Sync\\TeX} information record. */
    if (synctex_par)
        synctexteehs();
    global_shipping_mode = NOT_SHIPPING;
    if (tf_page_pending) {   /* TeXforge 0009: every byte of the page is written */
        tf_page_pending = 0;
        tf_page_hook(pdf);
    }''')

insert_before('luatexdir/pdf/pdfshipout.c', '''
void ship_out(PDF pdf, halfword p, shipping_mode_e shipping_mode)
{''', '''
static int tf_page_pending;   /* TeXforge 0009: a page's writing finished; tf_page is due */
''')

# ---------------------------------------------------------------- pdfgen.c

append('luatexdir/pdf/pdfgen.c', '''
/* ---- TeXforge 0009: the page hook ---- */
void tf_page_hook(PDF pdf)
{
    tf_page_info info;
    char *toks = NULL, *inherited = NULL;
    const char *lua = get_pdf_table_string("pagesattributes");
    int k, tlen = 0;
    size_t llen = lua != NULL ? strlen(lua) : 0;
    pdf_flush(pdf);
    fflush(NULL);
    info.box[0] = 0;
    info.box[1] = 0;
    info.box[2] = pdf->page_size.h;
    info.box[3] = pdf->page_size.v;
    for (k = 0; k < 10; k++)
        info.counts[k] = count(k);
    info.max_object = pdf->obj_ptr;
    info.mag = 1000;
    info.inherited = 0;
    info.inherited_len = 0;
    if (pdf_pages_attr != null)
        toks = tokenlist_to_cstring(pdf_pages_attr, true, &tlen);
    if (tlen > 0 || llen > 0) {
        inherited = xmalloc((unsigned) (tlen + 1 + llen + 1));
        memcpy(inherited, tlen > 0 ? toks : "", (size_t) tlen);
        k = tlen;
        if (tlen > 0 && llen > 0)
            inherited[k++] = ' ';
        if (llen > 0)
            memcpy(inherited + k, lua, llen);
        k += (int) llen;
        inherited[k] = 0;
        info.inherited = (int32_t) (intptr_t) inherited;
        info.inherited_len = k;
    }
    tf_page(total_pages - 1, pdf->last_page, pdf->last_pages, &info);
    xfree(toks);
    xfree(inherited);
}
''')
