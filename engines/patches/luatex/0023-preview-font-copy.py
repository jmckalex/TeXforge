"""0023 -- Preview: a whole OpenType or TrueType font program is copied into the PDF a run of
bytes at a time instead of a byte at a time, LuaTeX (docs/04-engine-abi.md §7.4).

What: with TF_MODE_PREVIEW,
  * writetype0 (writetype0.c), for a font not subsetted (every Type 0 font in preview mode, 0010),
    copies the CFF table with tf_strbuf_copy instead of a loop of strbuf_putchar(ttf_getnum(1)),
    when the whole table lies inside the font file's buffer (ttf_curbyte + length <= ttf_size);
    the read position then ends where the loop leaves it, past the table, and so does `i' (0);
  * writetype2 (writetype2.c) copies the TrueType font file it has made with tf_strbuf_copy
    instead of a loop of strbuf_putchar; `i' ends at the length, as the loop leaves it.
tf_strbuf_copy (pdfgen.c) puts n bytes into a stream buffer as n calls of strbuf_putchar would:
before each run it grows the buffer exactly when strbuf_putchar would (strbuf_room(b, 1) when it
is full, with the same steps and the same overflow check), then copies as many bytes as now fit.
So the bytes, the buffer's sizes and its reallocations are the same, and ttf_getnum's end-of-file
error cannot happen inside the table (the loop's every read is then before ttf_size).  A table
that runs past the end of the buffer goes through the stock loop, error and all.

Why: in preview mode every OpenType font is embedded whole at the end of the first page that
uses it, and a keystroke on that page embeds it again.  EB Garamond's CFF table is about 700 KB;
copying it a byte at a time, with two calls per byte, cost 1.5 to 2 ms a face in wasm.

Nothing else changes, and outside preview mode the loops are the stock ones.
"""

# ---------------------------------------------------------------- pdfgen.c

append('luatexdir/pdf/pdfgen.c', '''
/*tex TeXforge 0023: |n| bytes into |b| as |n| calls of |strbuf_putchar| would put them: the
buffer grows at the same points by the same steps, the bytes go in a run at a time. */

void tf_strbuf_copy(strbuf_s * b, const unsigned char *s, size_t n)
{
    while (n > 0) {
        size_t run;
        if ((size_t) (b->p - b->data + 1) > b->size)
            strbuf_room(b, 1);
        run = b->size - (size_t) (b->p - b->data);
        if (run > n)
            run = n;
        memcpy(b->p, s, run);
        b->p += run;
        s += run;
        n -= run;
    }
}
''')

# ---------------------------------------------------------------- writetype0.c

insert_after('luatexdir/font/writetype0.c', '#include "font/writecff.h"', '''
#include "tf_luatex.h"   /* TeXforge 0023 */
extern void tf_strbuf_copy(strbuf_s * b, const unsigned char *s, size_t n);
''')

edit('luatexdir/font/writetype0.c', '''
    if (!is_subsetted(fd_cur->fm)) {
        /*tex not subsetted, copy: */
        for (i = (long) tab->length; i > 0; i--)
            strbuf_putchar(pdf->fb, (unsigned char) ttf_getnum(1));
    } else {''', '''
    if (!is_subsetted(fd_cur->fm)) {
        /*tex not subsetted, copy: */
        if (tf_on(TF_MODE_PREVIEW) && ttf_curbyte >= 0 && ttf_size >= ttf_curbyte
            && (unsigned long) tab->length <= (unsigned long) (ttf_size - ttf_curbyte)) {   /* TeXforge 0023 */
            tf_strbuf_copy(pdf->fb, ttf_buffer + ttf_curbyte, (size_t) tab->length);
            ttf_curbyte += (int) tab->length;
            i = 0;
        } else
        for (i = (long) tab->length; i > 0; i--)
            strbuf_putchar(pdf->fb, (unsigned char) ttf_getnum(1));
    } else {''')

# ---------------------------------------------------------------- writetype2.c

insert_after('luatexdir/font/writetype2.c', '#include "font/tt_glyf.h"', '''
#include "tf_luatex.h"   /* TeXforge 0023 */
extern void tf_strbuf_copy(strbuf_s * b, const unsigned char *s, size_t n);
''')

edit('luatexdir/font/writetype2.c', '''
    for (i = 0; i < (int) (fontfile->length); i++)
        strbuf_putchar(pdf->fb, fontfile->data[i]);''', '''
    if (tf_on(TF_MODE_PREVIEW) && (int) (fontfile->length) > 0) {   /* TeXforge 0023 */
        tf_strbuf_copy(pdf->fb, fontfile->data, (size_t) (int) (fontfile->length));
        i = (int) (fontfile->length);
    } else
    for (i = 0; i < (int) (fontfile->length); i++)
        strbuf_putchar(pdf->fb, fontfile->data[i]);''')
