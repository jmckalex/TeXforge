"""0011 -- Preview: the destination hook, LuaTeX (docs/04-engine-abi.md §7.6).

What: with TF_MODE_PREVIEW, as write_out_pdf_mark_destinations writes each
destination object of the page being shipped, a named destination
(\\pdfextension dest name{...}, which is what hyperref places) is reported
through the import tf_dest(name, len, page_index, x, y): the name's bytes
(obj_info of the destination object is minus the number of the string
pdf_get_obj made from the name's tokens), the 0-based page index
(total_pages - 1), and the point the destination shows, in PDF coordinates
(scaled points from the page's lower left corner, LuaTeX's own pdf_ann_left
and pdf_ann_top, which it writes with pdf_add_bp; there is no \\mag in
LuaTeX's PDF output): for /XYZ and /FitR the left and the top, for /FitH and
/FitBH x = 0 and the top, for /FitV and /FitBV the left and the page's top,
for /Fit and /FitB the page's top left corner -- as pdfTeX's 0011.

Not reported: destinations by number (\\pdfextension dest num n), which a
link reaches by an indirect reference to the destination object itself, an
object of the page that the core finds in its object store; and structure
destinations (pdf_dest_objnum set), which LuaTeX writes as plain arrays.

Why: a named destination is resolved through the name tree, which LuaTeX
writes only at the end of the job; an internal link names a destination,
and the core resolves it to a page and a position for the preview
(docs/08 §5) while the job is still running.
"""

insert_after('luatexdir/pdf/pdfdest.c', '#include "ptexlib.h"', '''
#include "tf_luatex.h"   /* TeXforge 0011 */

/* TeXforge 0011: report the named destination k (dest node i) of the page being shipped. */
static void tf_dest_hook(PDF pdf, int k, halfword i)
{
    str_number s;
    scaled x = 0, y = pdf->page_size.v;   /* the page's top left corner */
    if (pdf_dest_named_id(i) <= 0 || pdf_dest_objnum(i) != null || obj_info(pdf, k) >= 0)
        return;   /* by number, or a structure destination */
    s = (str_number) -obj_info(pdf, k);
    switch (pdf_dest_type(i)) {
        case pdf_dest_xyz:
        case pdf_dest_fitr:
            x = pdf_ann_left(i);
            y = pdf_ann_top(i);
            break;
        case pdf_dest_fith:
        case pdf_dest_fitbh:
            y = pdf_ann_top(i);
            break;
        case pdf_dest_fitv:
        case pdf_dest_fitbv:
            x = pdf_ann_left(i);
            break;
        default:   /* fit, fitb */
            break;
    }
    tf_dest((const char *) str_string(s), (int) str_length(s), total_pages - 1, x, y);
}
''')

edit('luatexdir/pdf/pdfdest.c', '''
                i = obj_dest_ptr(pdf, k->info);
                objnum = pdf_dest_objnum(i);''', '''
                i = obj_dest_ptr(pdf, k->info);
                objnum = pdf_dest_objnum(i);
                if (tf_on(TF_MODE_PREVIEW))   /* TeXforge 0011 */
                    tf_dest_hook(pdf, k->info, i);''')
