"""0021 -- Preview: the font writer's loops over a font's characters skip the empty blocks of its
character table, LuaTeX (docs/04-engine-abi.md §7.4).

What: with TF_MODE_PREVIEW, five loops that go from font_bc(f) to font_ec(f) and act only on
characters for which quick_char_exists(f, c) is true step from one existing block of the font's
character table to the next instead of from one code to the next:
  * tf_write_font_whole's marking of every character (0010, writefont.c);
  * mark_cid_subset_glyphs (writefont.c: the glyphs of a Type 0 font's /W array);
  * write_cid_tounicode (tounicode.c: the Type 0 font's ToUnicode CMap);
  * the two passes of pdf_finish_file that copy the used marks of a font to the font whose PDF
    object it shares (pdfgen.c).
tf_char_slot(f, c) gives the first code at or after c, up to font_ec(f) + 1, whose block of 128
codes exists in the font's sparse character table (utils/managed-sa.c: three levels of 128).
A code it skips is in a block that was never allocated, where get_sa_item returns the table's
default, {0}, set by new_font: quick_char_exists is 0 there and each of these loops does nothing
for that code.  So each loop runs its body for exactly the same codes in the same order.  The
table is read again at every step, so a block the body made would be seen as before.  Codes at
or above 2^21, where the table's indexing wraps round, and a negative code are never skipped.

Why: luaotfload puts a font's unencoded glyphs in plane 15 (from 0xF0000), so font_ec is near a
million for every OpenType font, and each of these loops called get_sa_item a million times per
font.  In preview mode every font is written whole at the end of the first page that uses it, and
a keystroke on that page writes it again: on a page that brings its fonts, this was most of the
engine's time from the edit to the page (corpus/fontspec, page 1: about 75 ms of 190).

Nothing else changes: the bytes written, the marks set and the order of everything are the same,
and outside preview mode the loops are the stock ones.
"""

# ---------------------------------------------------------------- writefont.c

insert_after('luatexdir/font/writefont.c',
             '#define TF_WRITTEN(n) (tf_on(TF_MODE_PREVIEW) && (n) != 0 && is_obj_written(pdf, (n)))', '''

/* TeXforge 0021: the first code at or after c (up to font_ec(f) + 1) in an existing block of the
   font's character table; the codes skipped hold the table's default, 0 (no character). */
int tf_char_slot(internal_font_number f, int c)
{
    sa_tree t = font_tables[f]->_characters;
    int ec = font_ec(f);
    if (c < 0 || ec >= (1 << 21))
        return c;
    if (t == NULL || t->tree == NULL)
        return c > ec ? c : ec + 1;
    while (c <= ec) {
        sa_tree_item **mid = t->tree[HIGHPART_PART(c)];
        if (mid == NULL)
            c = (c | 0x3FFF) + 1;
        else if (mid[MIDPART_PART(c)] == NULL)
            c = (c | 0x7F) + 1;
        else
            break;
    }
    return c;
}
#define TF_CHAR_SLOT(f, c) (tf_on(TF_MODE_PREVIEW) ? tf_char_slot((f), (c)) : (c))
''')

edit('luatexdir/font/writefont.c', '''
    for (i = font_bc(f); i <= font_ec(f); i++)
        if (quick_char_exists(f, i))
            pdf_mark_char(f, i);''', '''
    for (i = TF_CHAR_SLOT(f, font_bc(f)); i <= font_ec(f); i = TF_CHAR_SLOT(f, i + 1))   /* TeXforge 0021 */
        if (quick_char_exists(f, i))
            pdf_mark_char(f, i);''')

edit('luatexdir/font/writefont.c', '''
    for (i = font_bc(f); i <= font_ec(f); i++) {
        if (quick_char_exists(f, i) && char_used(f, i)) {
            j = xtalloc(1, glw_entry);''', '''
    for (i = TF_CHAR_SLOT(f, font_bc(f)); i <= font_ec(f); i = TF_CHAR_SLOT(f, i + 1)) {   /* TeXforge 0021 */
        if (quick_char_exists(f, i) && char_used(f, i)) {
            j = xtalloc(1, glw_entry);''')

# ---------------------------------------------------------------- tounicode.c

insert_after('luatexdir/font/tounicode.c', '#include "ptexlib.h"', '''
#include "tf_luatex.h"   /* TeXforge 0021 */
extern int tf_char_slot(internal_font_number f, int c);
#define TF_CHAR_SLOT(f, c) (tf_on(TF_MODE_PREVIEW) ? tf_char_slot((f), (c)) : (c))
''')

edit('luatexdir/font/tounicode.c', '''
            for (i = font_bc(k); i <= font_ec(k); i++) {
                if (quick_char_exists(k, i) && char_used(k, i)) {
                    j = char_index(k, i);''', '''
            for (i = TF_CHAR_SLOT(k, font_bc(k)); i <= font_ec(k); i = TF_CHAR_SLOT(k, i + 1)) {   /* TeXforge 0021 */
                if (quick_char_exists(k, i) && char_used(k, i)) {
                    j = char_index(k, i);''')

# ---------------------------------------------------------------- pdfgen.c

insert_after('luatexdir/pdf/pdfgen.c', 'extern void tf_write_font_whole(PDF pdf, internal_font_number f, int preroll);', '''
extern int tf_char_slot(internal_font_number f, int c);   /* TeXforge 0021 */
#define TF_CHAR_SLOT(f, c) (tf_on(TF_MODE_PREVIEW) ? tf_char_slot((f), (c)) : (c))''')

edit('luatexdir/pdf/pdfgen.c', '''
                        i = -pdf_font_num(k);
                        for (j = font_bc(k); j <= font_ec(k); j++)
                            if (quick_char_exists(k, j) && pdf_char_marked(k, j))
                                pdf_mark_char(i, j);''', '''
                        i = -pdf_font_num(k);
                        for (j = TF_CHAR_SLOT(k, font_bc(k)); j <= font_ec(k); j = TF_CHAR_SLOT(k, j + 1))   /* TeXforge 0021 */
                            if (quick_char_exists(k, j) && pdf_char_marked(k, j))
                                pdf_mark_char(i, j);''')

edit('luatexdir/pdf/pdfgen.c', '''
                        if (prerolled) {
                            for (j = font_bc(k); j <= font_ec(k); j++)
                                if (quick_char_exists(k, j) && pdf_char_marked(k, j))
                                    pdf_mark_char(i, j);''', '''
                        if (prerolled) {
                            for (j = TF_CHAR_SLOT(k, font_bc(k)); j <= font_ec(k); j = TF_CHAR_SLOT(k, j + 1))   /* TeXforge 0021 */
                                if (quick_char_exists(k, j) && pdf_char_marked(k, j))
                                    pdf_mark_char(i, j);''')
