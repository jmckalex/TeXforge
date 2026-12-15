"""0010 -- Preview: fonts written whole, at the end of the first shipout that uses them, LuaTeX
(docs/04-engine-abi.md §7.4).

What: with TF_MODE_PREVIEW (and not in draft mode),
  * at the end of every pdf_end_page (a page, or a form XObject, which goes
    through the same procedure), after its resource dictionary, each font
    object on its font list that has not been written yet is written
    completely, then and there, by tf_write_font_whole (writefont.c):
      - every character the font has (quick_char_exists over font_bc ..
        font_ec) is marked used, so /Widths (Type 1, TrueType, Type 3) or /W
        (Type 0) and the ToUnicode CMap cover the whole font, with the
        engine's own widths and LuaTeX's own ToUnicode entries;
      - \\pdfvariable gentounicode, omitcidset and omitcharset are fixed at
        their current values (the stock program reads them at the end of the
        job);
      - the font is embedded whole: a Type 0 font (font_encodingbytes 2: every
        font luaotfload loads) is made as for embedding = "full" whatever the
        font table asks, unless it asks for no embedding at all, so the
        OpenType CFF font goes in as its CFF table copied verbatim
        (writetype0, CIDFontType0C) and a TrueType font as its tables
        without the glyph subsetting (writetype2, CIDFontType2 with the
        identity CIDToGIDMap); a Type 1 font from the map file has its map
        entry's subset flag cleared, as a map line without `<` subsetting
        would ask;
      - then do_pdf_font, LuaTeX's own writer: for Type 0, Type 3 (PK and
        user), TrueType and OpenType fonts reached through the map file it
        writes everything; for a Type 1 font it creates the font dictionary
        entry (Widths written then), and tf_write_font_whole writes, as the
        end of the job would (write_fontstuff), its font descriptor with the
        font file, unless another font sharing the descriptor wrote it
        first, its encoding with all 256 codes (below), unless already
        written, and its font dictionary with the ToUnicode CMap;
  * an encoding (.enc) object is written with every one of the 256 codes in
    its /Differences, glyph names as the .enc file gives them (/.notdef
    included), so it is right for every font that shares it;
  * at the end of the job, the loop over the font objects skips those
    already written (and writes any other font whole, the same way), the
    Type 3 preroll skips written fonts, and write_fontdescriptors,
    write_fontencodings and write_fontdictionaries skip what is written.

"Written" is LuaTeX's own is_obj_written (obj_offset > -1) on the font,
descriptor and encoding object numbers.  The object table is in linear
memory, so a checkpoint restores it with everything else.

The Type 1 obstacle is pdfTeX's (its 0010): the glyph names of a Type 1
font's built-in encoding (fd->builtin_glyph_names) are read only while
subsetting, so embedding such a font whole with gentounicode on stops with
`builtin glyph names is empty'.  In preview mode t1_include (the whole-font
path of writet1.c) parses the /Encoding of the clear-text part with the
subsetter's t1_builtin_enc; every line it reads is still copied to the
embedded font unchanged, so the font file is byte for byte what it would be
without the parse.  (An unknown predefined encoding, which the subsetter
refuses, is left unparsed: such a font gets no ToUnicode.)

Why: a page must be drawable the moment it is shipped (docs/08 §1), and the
stock writer puts every font at the end of the job, subset to the glyphs
used anywhere.  Whole fonts can be written once and shared by every page
that comes after; a subset could not, since a later page may need a glyph
it lacks.  Fully embedded and subset fonts hold the same outlines and the
content streams address glyphs the same way (Type 0: two-byte glyph indices
under Identity-H, which LuaTeX's CFF and TrueType subsetters both keep), so
pages draw the same (the preview fidelity test checks it pixel for pixel).

What changes in the PDF besides fonts: object numbers after a page that
brought a new font are higher (the font's objects come earlier), font names
carry no subset tag, and a font's objects follow its first page instead of
the last.  Content streams are unchanged: they name fonts by font id
(/F<id>), not by object number.  The log names each font file (`<...otf>')
where it is first used, inside the page's brackets, instead of at the end.
A glyph that several characters map to gets the ToUnicode entry of the first
of them in character order rather than of the first one used (LuaTeX's
write_cid_tounicode keeps the first it meets), which matters only if the
font gives the characters different tounicode values.
"""

# ---------------------------------------------------------------- pdfgen.c

insert_after('luatexdir/pdf/pdfgen.c', '#include "tf_luatex.h"   /* TeXforge 0005 */', '''
/* TeXforge 0010: fonts written whole at the end of the first shipout that uses them */
extern void tf_write_font_whole(PDF pdf, internal_font_number f, int preroll);
static void tf_preview_fonts(PDF pdf, pdf_object_list *ol)
{
    for (; ol != NULL; ol = ol->link)
        if (!is_obj_written(pdf, ol->info))
            tf_write_font_whole(pdf, obj_info(pdf, ol->info), 1);
}
''')

# The end of pdf_end_page: the resource dictionary has just been written; the font list (font
# objects this page or form uses) is still there.
edit('luatexdir/pdf/pdfgen.c', '''
        pdf_end_array(pdf);
    }
    pdf_end_dict(pdf);
    pdf_end_obj(pdf);
}

/*tex

    We're now ready to wrap up the output file.''', '''
        pdf_end_array(pdf);
    }
    pdf_end_dict(pdf);
    pdf_end_obj(pdf);
    if (tf_on(TF_MODE_PREVIEW) && pdf->draftmode == 0)   /* TeXforge 0010: the fonts this shipout is the first to use */
        tf_preview_fonts(pdf, get_page_resources_list(pdf, obj_type_font));
}

/*tex

    We're now ready to wrap up the output file.''')

edit('luatexdir/pdf/pdfgen.c', '''
                    int f = obj_info(pdf, k);
                    if (do_pdf_preroll_font(pdf, f)) {''', '''
                    int f = obj_info(pdf, k);
                    if (!(tf_on(TF_MODE_PREVIEW) && is_obj_written(pdf, k))   /* TeXforge 0010 */
                        && do_pdf_preroll_font(pdf, f)) {''')

edit('luatexdir/pdf/pdfgen.c', '''
                    int f = obj_info(pdf, k);
                    do_pdf_font(pdf, f);
                    k = obj_link(pdf, k);''', '''
                    int f = obj_info(pdf, k);
                    if (!tf_on(TF_MODE_PREVIEW))
                        do_pdf_font(pdf, f);
                    else if (!is_obj_written(pdf, k))   /* TeXforge 0010: whole, and only if no shipout wrote it */
                        tf_write_font_whole(pdf, f, 0);
                    k = obj_link(pdf, k);''')

# ---------------------------------------------------------------- writefont.c

insert_after('luatexdir/font/writefont.c', '#include "lua/luatex-api.h"', '''
#include "tf_luatex.h"   /* TeXforge 0010 */
static int tf_font_whole;   /* do_pdf_font is writing a font whole (preview mode) */
extern void tf_write_fontencoding_whole(PDF pdf, fe_entry * fe);
#define TF_WRITTEN(n) (tf_on(TF_MODE_PREVIEW) && (n) != 0 && is_obj_written(pdf, (n)))
''')

edit('luatexdir/font/writefont.c', '''
    for (fd = (fd_entry *) avl_t_first(&t, fd_tree); fd != NULL; fd = (fd_entry *) avl_t_next(&t))
        write_fontdescriptor(pdf, fd);''', '''
    for (fd = (fd_entry *) avl_t_first(&t, fd_tree); fd != NULL; fd = (fd_entry *) avl_t_next(&t))
        if (!TF_WRITTEN(fd->fd_objnum))   /* TeXforge 0010 */
            write_fontdescriptor(pdf, fd);''')

edit('luatexdir/font/writefont.c', '''
    for (fo = (fo_entry *) avl_t_first(&t, fo_tree); fo != NULL; fo = (fo_entry *) avl_t_next(&t)) {
        write_fontdictionary(pdf, fo);
    }''', '''
    for (fo = (fo_entry *) avl_t_first(&t, fo_tree); fo != NULL; fo = (fo_entry *) avl_t_next(&t)) {
        if (!TF_WRITTEN(fo->fo_objnum))   /* TeXforge 0010 */
            write_fontdictionary(pdf, fo);
    }''')

edit('luatexdir/font/writefont.c', '''
            if (font_embedding(f) != full_embedding) {
                set_subsetted(fm);
            }''', '''
            if (font_embedding(f) != full_embedding && !tf_font_whole) {   /* TeXforge 0010: whole in preview mode */
                set_subsetted(fm);
            }''')

append('luatexdir/font/writefont.c', '''
/*tex TeXforge 0010: one font, whole and at once (docs/04-engine-abi.md §7.4).  Same steps as
do_pdf_font and then write_fontstuff, for this font only, in the same order: font descriptor (and
font file), then encoding, then font dictionary. */

void tf_write_font_whole(PDF pdf, internal_font_number f, int preroll)
{
    int i;
    fm_entry *fm = NULL;
    fo_entry *fo;
    for (i = font_bc(f); i <= font_ec(f); i++)
        if (quick_char_exists(f, i))
            pdf_mark_char(f, i);
    pdf->gen_tounicode = pdf_gen_tounicode;
    pdf->omit_cidset = pdf_omit_cidset;
    pdf->omit_charset = pdf_omit_charset;
    if (preroll)
        (void) do_pdf_preroll_font(pdf, f);
    if (font_encodingbytes(f) != 2) {
        fm = font_map(f);
        if (fm != NULL && is_type1(fm) && is_subsetted(fm))
            unset_subsetted(fm);   /* embed whole */
    }
    tf_font_whole = 1;
    do_pdf_font(pdf, f);
    tf_font_whole = 0;
    if (fm == NULL || !is_type1(fm) || (font_psname(f) != NULL && strstr(font_psname(f), "none"))
        || (fm->ps_name == NULL && fm->ff_name == NULL))
        return;   /* do_pdf_font has written everything: Type 0, Type 3, TrueType, OpenType */
    fo = lookup_fo_entry(fm->tfm_name);
    if (fo == NULL || fo->fo_objnum != pdf_font_num(f))
        return;
    if (fo->fd != NULL && (fo->fd->fd_objnum == 0 || !is_obj_written(pdf, fo->fd->fd_objnum)))
        write_fontdescriptor(pdf, fo->fd);
    if (fo->fe != NULL && fo->fe->fe_objnum != 0)
        tf_write_fontencoding_whole(pdf, fo->fe);
    write_fontdictionary(pdf, fo);
}
''')

# ---------------------------------------------------------------- writeenc.c

insert_after('luatexdir/font/writeenc.c', '#include "ptexlib.h"', '''
#include "tf_luatex.h"   /* TeXforge 0010 */
''')

edit('luatexdir/font/writeenc.c', '''
    for (fe = (fe_entry *) avl_t_first(&t, fe_tree); fe != NULL;
         fe = (fe_entry *) avl_t_next(&t))
        if (fe->fe_objnum != 0)
            write_fontencoding(pdf, fe);''', '''
    for (fe = (fe_entry *) avl_t_first(&t, fe_tree); fe != NULL;
         fe = (fe_entry *) avl_t_next(&t))
        if (fe->fe_objnum != 0
            && !(tf_on(TF_MODE_PREVIEW) && is_obj_written(pdf, fe->fe_objnum)))   /* TeXforge 0010 */
            write_fontencoding(pdf, fe);''')

append('luatexdir/font/writeenc.c', '''
/*tex TeXforge 0010: an encoding written once, at its first use, for every font that will ever
share it: all 256 codes in /Differences, with the names the .enc file gives. */

void tf_write_fontencoding_whole(PDF pdf, fe_entry * fe)
{
    int i, *j;
    void **aa;
    if (fe->fe_objnum == 0 || is_obj_written(pdf, fe->fe_objnum))
        return;
    if (fe->tx_tree == NULL) {
        fe->tx_tree = avl_create(comp_int_entry, NULL, &avl_xallocator);
        assert(fe->tx_tree != NULL);
    }
    for (i = 0; i < 256; i++)
        if ((int *) avl_find(fe->tx_tree, &i) == NULL) {
            j = xtalloc(1, int);
            *j = i;
            aa = avl_probe(fe->tx_tree, j);
            assert(aa != NULL);
        }
    write_fontencoding(pdf, fe);
}
''')

# ---------------------------------------------------------------- writet1.c

insert_after('luatexdir/font/writet1.c', '#include <string.h>', '''
#include "tf_luatex.h"   /* TeXforge 0010 */
static PDF tf_enc_echo;   /* when set, t1_builtin_enc copies every line it consumes to the font */
''')

# t1_builtin_enc reads the lines of a multi-line /Encoding with t1_getline. When it is called from
# t1_include (whole font), each of them must still be put to the embedded font first.
edit('luatexdir/font/writet1.c', '''
            t1_getline();
            r = t1_line_array;''', '''
            if (tf_enc_echo != NULL)   /* TeXforge 0010 */
                t1_putline(tf_enc_echo);
            t1_getline();
            r = t1_line_array;''')
edit('luatexdir/font/writet1.c', '''
            if (*p == 10) {
                t1_getline();
                p = t1_line_array;
            }''', '''
            if (*p == 10) {
                if (tf_enc_echo != NULL)   /* TeXforge 0010 */
                    t1_putline(tf_enc_echo);
                t1_getline();
                p = t1_line_array;
            }''')

# t1_include's clear-text loop: parse the built-in encoding on the way past it.
edit('luatexdir/font/writet1.c', '''
static void t1_include(PDF pdf)
{
    do {
        t1_getline();
        t1_scan_param(pdf);
        t1_putline(pdf);
    }
    while (t1_in_eexec == 0);''', '''
static void tf_t1_builtin_names(PDF pdf);
static void t1_include(PDF pdf)
{
    do {
        t1_getline();
        t1_scan_param(pdf);
        if (tf_on(TF_MODE_PREVIEW) && fd_cur->builtin_glyph_names == NULL
            && t1_prefix("/Encoding"))
            tf_t1_builtin_names(pdf);   /* TeXforge 0010 */
        t1_putline(pdf);
    }
    while (t1_in_eexec == 0);''')

append('luatexdir/font/writet1.c', '''
/*tex TeXforge 0010: the glyph names of the built-in encoding, for the ToUnicode CMap of a font
embedded whole.  At this point "/Encoding" begins t1_line_array, as in t1_subset_ascii_part; the
lines t1_builtin_enc consumes are put to the font as t1_include would have put them, and the last
one, still in t1_line_array, is put by the caller. */

static void tf_t1_builtin_names(PDF pdf)
{
    if (t1_suffix("def")
        && (sscanf(t1_line_array + strlen("/Encoding"), "%255s", t1_buf_array) != 1
            || strcmp(t1_buf_array, "StandardEncoding") != 0))
        return;   /* a predefined encoding the subsetter would refuse */
    tf_enc_echo = pdf;
    fd_cur->builtin_glyph_names = t1_builtin_enc();
    tf_enc_echo = NULL;
}
''')
