"""0010 -- Preview: fonts written whole, at the end of the first shipout that uses them
(docs/04-engine-abi.md §7.4).

What: with TF_MODE_PREVIEW,
  * at the end of every pdf_ship_out (a page, or a form XObject, which goes
    through the same procedure), after its resource dictionary, each font
    on its font list whose font object has not been written yet is written
    completely, then and there: tf_preview_font marks every character the
    TFM has as used (so /FirstChar, /LastChar and /Widths cover the whole
    font, with the engine's own widths), fixes \\pdfgentounicode at its
    current value, and calls tf_write_font_whole (writefont.c);
  * tf_write_font_whole is dopdffont followed by the deferred half of
    writefontstuff for that one font: for a Type 1 font it clears the map
    entry's subset flag (the font is embedded whole, as a map line with
    `<<` asks), creates the font dictionary entry exactly as at the end of a
    stock job (Widths written then), and then writes its font descriptor
    with the font file, unless another font sharing the same font file and
    slant/extend wrote it first, its encoding (all 256 codes, see below),
    unless already written, and its font dictionary with the ToUnicode CMap.
    TrueType and OpenType fonts, bitmap (Type 3, PK) fonts and fonts without
    a font file are written completely by dopdffont already; TrueType ones
    stay subsets, but of every character of the TeX font, which is all the
    PDF can ever reach through the font's 256 codes;
  * an encoding (.enc) object is written with every one of the 256 codes in
    its /Differences, glyph names as the .enc file gives them (/.notdef
    included), so it is right for every font that shares it, however many
    fonts later use which characters of it;
  * at the end of the job, the stock loop over the font objects skips those
    already written (and writes any font that no shipout used, such as one
    only named by \\pdfincludechars, the same way), and write_fontdescriptors,
    write_fontencodings and write_fontdictionaries skip what is written.

"Written" is pdfTeX's own test, is_obj_written (obj_offset > -1), on the
font, descriptor and encoding object numbers: tf_obj_written.  It lives in
obj_tab, in linear memory, so a checkpoint restores it with everything else.

The font obstacle (handover/preview.md): stock pdfTeX reads the glyph names
of a Type 1 font's built-in encoding (fd->builtin_glyph_names) only while
subsetting, so embedding such a font whole with \\pdfgentounicode=1 stops
with `builtin glyph names is empty' -- every Computer Modern, AMS and RSFS
font.  In preview mode, t1_include (the whole-font path of writet1.c) parses
the /Encoding of the font's clear-text part with the same t1_builtin_enc the
subsetter uses; every line t1_builtin_enc reads is still copied to the
embedded font unchanged, so the font file is byte for byte what it would be
without the parse.  The ToUnicode CMap is then the one the subset path makes.
(An unknown predefined encoding, which the subsetter refuses, is left
unparsed: such a font gets no ToUnicode, instead of stopping the job.)

Why: a page must be drawable the moment it is shipped (docs/08 §1), and the
stock writer puts every font at the end of the job, subset to the characters
used anywhere.  Whole fonts can be written once and shared by every page
that comes after; a subset could not, since a later page may need a glyph
it lacks -- and two TeX fonts that share one font file (lmr10 in T1 and in
OT1) share its descriptor, so the font file must hold every glyph.  Fully
embedded and subset fonts hold the same outlines, so pages draw the same
(docs/12 §3 checks it pixel for pixel).

What changes in the PDF besides fonts: object numbers after a page that
brought a new font are higher (the font's objects come earlier), font names
carry no subset tag, and a font's objects follow its first page instead of
the last.  Content streams are unchanged: they name fonts by TeX font
number (/F<n>), not by object number.  \\pdfgentounicode is read when a font
is first written rather than at the end of the job.  The log names each
font file (`<<.../cmr10.pfb>>') where it is first used, in the page's
brackets, instead of at the end.  Not reproduced: the stock job's merging
of \\pdffontattr between two sizes of one font when only the second has it.

eqtb[29367] is \\pdfgentounicode in this build (the end-of-job font loop
reads it).
"""

expect_pool(1216, '\\pdffontattr')

# ------------------------------------------------------------------ pdftex0.c

insert_after('pdftex0.c', 'static void tf_page_hook ( void ) ;', '''
int tf_obj_written ( integer k ) ;   /* 0010, also called from writefont.c and writeenc.c */
static void tf_preview_font ( integer k , internalfontnumber f ) ;
static void tf_preview_fonts ( halfword p ) ;
extern void tf_write_font_whole ( integer fontobjnum , internalfontnumber f ) ;
''')

# The end of @<Finish shipping@>: the resource dictionary has just been written; the font list
# (fonts this page or form uses) is about to be freed.
edit('pdftex0.c', '''
  pdfenddict () ;
  flushlist ( pdffontlist ) ;''', '''
  pdfenddict () ;
  if ( TF_PREVIEW )   /* TeXforge 0010: write the fonts this shipout is the first to use */
  tf_preview_fonts ( pdffontlist ) ;
  flushlist ( pdffontlist ) ;''')

# @<Output fonts definition@>, at the end of the job.
edit('pdftex0.c', '''
	  fixedgentounicode = eqtb [29367 ].cint ;
	  k = headtab [3 ];
	  while ( k != 0 ) {

	    f = objtab [k ].int0 ;
	    pdfassert ( pdffontnum [f ]> 0 ) ;
	    dopdffont ( k , f ) ;''', '''
	  fixedgentounicode = eqtb [29367 ].cint ;
	  k = headtab [3 ];
	  while ( k != 0 ) {

	    f = objtab [k ].int0 ;
	    pdfassert ( pdffontnum [f ]> 0 ) ;
	    if ( TF_PREVIEW )   /* TeXforge 0010: whole, and only if no shipout wrote it */
	    tf_preview_font ( k , f ) ;
	    else
	    dopdffont ( k , f ) ;''')

append('pdftex0.c', '''
/* ---- TeXforge 0010: fonts written whole at first use ---- */

/* pdfTeX's is_obj_written, for the C half of the back end. */
int
tf_obj_written ( integer k )
{
  return k > 0 && k <= sysobjptr && objtab [k ].int2 > -1 ;
}

/* Font object k of TeX font f (the font that owns it, after set_ff), unless written. */
static void
tf_preview_font ( integer k , internalfontnumber f )
{
  register memoryword * eqtb = zeqtb ;
  integer c ;
  if ( tf_obj_written ( k ) )
    return ;
  for ( c = fontbc [f ]; c <= fontec [f ]; c++ )
    if ( ( fontinfo [charbase [f ]+ c ].qqqq .b0 > 0 ) )   /* char_exists */
      pdfmarkchar ( f , c ) ;
  fixedgentounicode = eqtb [29367 ].cint ;
  tf_write_font_whole ( k , f ) ;
}

/* Every font on a shipout's font list (a list of TeX fonts; info = the font, link = next). */
static void
tf_preview_fonts ( halfword p )
{
  register memoryword * mem = zmem ;
  internalfontnumber f ;
  while ( p != -268435455L ) {
    f = mem [p ].hh .v.LH ;
    if ( pdffontnum [f ]< 0 )   /* set_ff: f shares the font object of another size */
      f = - (integer) pdffontnum [f ];
    tf_preview_font ( pdffontnum [f ], f ) ;
    p = mem [p ].hh .v.RH ;
  }
}
''')

# ------------------------------------------------------------------ writefont.c

insert_after('pdftexdir/writefont.c', '#include "ptexlib.h"', '''
#include "tf_abi.h"   /* TeXforge 0010 */
extern int tf_obj_written(integer);
extern void tf_write_fontencoding_whole(fe_entry *);
#define TF_WRITTEN(n) (TF_ON(TF_MODE_PREVIEW) && tf_obj_written(n))
''')

edit('pdftexdir/writefont.c', '''
    for (fd = (fd_entry *) avl_t_first(&t, fd_tree); fd != NULL;
         fd = (fd_entry *) avl_t_next(&t))
        write_fontdescriptor(fd);''', '''
    for (fd = (fd_entry *) avl_t_first(&t, fd_tree); fd != NULL;
         fd = (fd_entry *) avl_t_next(&t))
        if (!TF_WRITTEN(fd->fd_objnum))   /* TeXforge 0010 */
            write_fontdescriptor(fd);''')

edit('pdftexdir/writefont.c', '''
    for (fo = (fo_entry *) avl_t_first(&t, fo_tree); fo != NULL;
         fo = (fo_entry *) avl_t_next(&t))
        write_fontdictionary(fo);''', '''
    for (fo = (fo_entry *) avl_t_first(&t, fo_tree); fo != NULL;
         fo = (fo_entry *) avl_t_next(&t))
        if (!TF_WRITTEN(fo->fo_objnum))   /* TeXforge 0010 */
            write_fontdictionary(fo);''')

append('pdftexdir/writefont.c', '''
/**********************************************************************/
/* TeXforge 0010: one font, whole and at once (docs/04-engine-abi.md §7.4).
 * The caller (pdftex0.c) has marked every character of f and fixed
 * \\pdfgentounicode.  Same steps as dopdffont and then writefontstuff, for
 * this font only, in the same order: font descriptor (and font file), then
 * encoding, then font dictionary. */

void tf_write_font_whole(integer font_objnum, internalfontnumber f)
{
    fm_entry *fm;
    fo_entry *fo;
    if (!font_is_used(f))
        return;
    fm = hasfmentry(f) ? (fm_entry *) pdffontmap[f] : NULL;
    if (fm == NULL || is_pk(fm)) {
        writet3(fm, font_objnum, f);
        return;
    }
    if (is_type1(fm) && is_subsetted(fm))
        unset_subsetted(fm);    /* embed whole, as `<<' in the map line would */
    create_fontdictionary(fm, font_objnum, f);
    if (!is_type1(fm))
        return;                 /* create_fontdictionary has written everything */
    fo = lookup_fo_entry(fm->tfm_name);
    assert(fo != NULL && fo->fo_objnum == font_objnum);
    if (fo->fd != NULL && !tf_obj_written(fo->fd->fd_objnum))
        write_fontdescriptor(fo->fd);
    if (fo->fe != NULL && fo->fe->fe_objnum != 0)
        tf_write_fontencoding_whole(fo->fe);
    write_fontdictionary(fo);
}
''')

# ------------------------------------------------------------------ writeenc.c

insert_after('pdftexdir/writeenc.c', '#include "ptexlib.h"', '''
#include "tf_abi.h"   /* TeXforge 0010 */
extern int tf_obj_written(integer);
''')

edit('pdftexdir/writeenc.c', '''
    for (fe = (fe_entry *) avl_t_first(&t, fe_tree); fe != NULL;
         fe = (fe_entry *) avl_t_next(&t))
        if (fe->fe_objnum != 0)
            write_fontencoding(fe);''', '''
    for (fe = (fe_entry *) avl_t_first(&t, fe_tree); fe != NULL;
         fe = (fe_entry *) avl_t_next(&t))
        if (fe->fe_objnum != 0
            && !(TF_ON(TF_MODE_PREVIEW) && tf_obj_written(fe->fe_objnum)))   /* TeXforge 0010 */
            write_fontencoding(fe);''')

append('pdftexdir/writeenc.c', '''
/* TeXforge 0010: an encoding written once, at its first use, for every font that will ever
 * share it: all 256 codes in /Differences, with the names the .enc file gives. */
void tf_write_fontencoding_whole(fe_entry * fe)
{
    int i, *j;
    void **aa;
    if (fe->fe_objnum == 0 || tf_obj_written(fe->fe_objnum))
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
    write_fontencoding(fe);
}
''')

# ------------------------------------------------------------------ writet1.c

insert_after('pdftexdir/writet1.c', '#include <string.h>', '''
#include "tf_abi.h"   /* TeXforge 0010 */
static int tf_enc_echo;   /* t1_builtin_enc copies every line it consumes to the font */
''')

# t1_builtin_enc reads the lines of a multi-line /Encoding with t1_getline. When it is called
# from t1_include (whole font), each of them must still be put to the embedded font first.
edit('pdftexdir/writet1.c', '''
            t1_getline();
            r = t1_line_array;''', '''
            if (tf_enc_echo)   /* TeXforge 0010 */
                t1_putline();
            t1_getline();
            r = t1_line_array;''')
edit('pdftexdir/writet1.c', '''
            if (*p == 10) {
                t1_getline();
                p = t1_line_array;
            }''', '''
            if (*p == 10) {
                if (tf_enc_echo)   /* TeXforge 0010 */
                    t1_putline();
                t1_getline();
                p = t1_line_array;
            }''')

# t1_include's clear-text loop: parse the built-in encoding on the way past it.
edit('pdftexdir/writet1.c', '''
static void t1_include(void)
{
    do {
        t1_getline();
        t1_scan_param();
        t1_putline();
    } while (t1_in_eexec == 0);''', '''
static void tf_t1_builtin_names(void);
static void t1_include(void)
{
    do {
        t1_getline();
        t1_scan_param();
        if (TF_ON(TF_MODE_PREVIEW) && fd_cur->builtin_glyph_names == NULL
            && t1_prefix("/Encoding"))
            tf_t1_builtin_names();   /* TeXforge 0010 */
        t1_putline();
    } while (t1_in_eexec == 0);''')

append('pdftexdir/writet1.c', '''
/* TeXforge 0010: the glyph names of the built-in encoding, for the ToUnicode CMap of a font
 * embedded whole.  At this point "/Encoding" begins t1_line_array, as in t1_subset_ascii_part;
 * the lines t1_builtin_enc consumes are put to the font as t1_include would have put them, and
 * the last one, still in t1_line_array, is put by the caller. */
static void tf_t1_builtin_names(void)
{
    if (t1_suffix("def")
        && (sscanf(t1_line_array + strlen("/Encoding"), "%255s", t1_buf_array) != 1
            || strcmp(t1_buf_array, "StandardEncoding") != 0))
        return;                 /* a predefined encoding the subsetter would refuse */
    tf_enc_echo = 1;
    fd_cur->builtin_glyph_names = t1_builtin_enc();
    tf_enc_echo = 0;
}
''')
