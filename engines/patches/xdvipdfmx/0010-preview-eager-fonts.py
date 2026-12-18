"""0010 -- Preview: fonts written whole, and deferred resources, at the end of
the first page that uses them (docs/04-engine-abi.md §7.4, §7.9).

What: stock xdvipdfmx writes every font at the end of the document
(pdf_close_fonts), because a subset is not known until then; encodings
(pdf_encoding_complete, pdf_close_encodings) and the resources defined
without PDF_RES_FLUSH_IMMEDIATE (pdf_close_resources: a coloured font's
ExtGState, colour spaces and patterns from colour specials) also wait for
the end.  In preview mode, after each page (0001):

* tf_pdf_fonts_preview writes every font that has been referenced and not
  written, by the stock loaders, for that one font, in pdf_close_fonts'
  order of steps: a Type 0 font's CID font first, then the Type 0 font
  (whose ToUnicode CMap is made from the CID font's glyphs), a simple font
  with its ToUnicode CMap, encoding and /BaseFont as pdf_close_fonts and
  pdf_flush_font give it.  Its dictionary and descriptor are written now
  (0008) and the font is marked PDF_FONT_FLAG_TF_WRITTEN; pdf_close_fonts
  and pdf_flush_font skip it at the end, and its reference stays valid for
  later pages.
* Whole: PDF_FONT_FLAG_TF_WHOLE makes the CID font loaders take every glyph
  the font has (cidtype0.c: every glyph of a CFF font, by CID for a
  CID-keyed one; cidtype2.c: every glyph of a TrueType font in its own glyph
  order, Adobe-Identity, which is what XeTeX's native fonts are), so the
  /W array, the font program and the ToUnicode CMap cover them all.  A
  simple font gets every code its TFM has (tfm.c records which codes exist).
  An encoding is written with all 256 codes used, at its first font
  (tf_pdf_encoding_complete_one; pdf_encoding_complete skips it later).
* tf_pdf_resources_preview writes every deferred resource that has been
  referenced.

Not whole: a TrueType CID font with another character collection (a map
file's CJK font) keeps to the glyphs used so far.  Named objects
(`pdf:obj @name` not closed) are still written at the end, as the document
asks; a page that refers to one waits for it (§7.8).

Why: a page is drawable at its page hook only if its fonts have been
written, and the font written then must serve every later page.
"""

# ---- tfm.c: which codes a TFM has --------------------------------------------------------------

edit('tfm.c', '''
struct font_metric
{
  char    *tex_name;''', '''
struct font_metric
{
  unsigned char *tf_exists;   /* TeXforge 0010: per code, 1 if the TFM has it (TFM only) */
  char    *tex_name;''')

insert_after('tfm.c', '''
  fm->tex_name = NULL;''', '''
  fm->tf_exists = NULL;''')

insert_after('tfm.c', '''
    if (fm->tex_name)
      RELEASE(fm->tex_name);''', '''
    if (fm->tf_exists)
      RELEASE(fm->tf_exists);''')

insert_after('tfm.c', '''
  fm->depths  = NEW(256, fixword);''', '''
  fm->tf_exists = NEW(256, unsigned char);
  memset(fm->tf_exists, 0, 256);''')

insert_after('tfm.c', '''
    depth_index  = (charinfo >> 16) & 0xf;''', '''
    fm->tf_exists[i] = width_index != 0;''')

append('tfm.c', '''
/* ---- TeXforge 0010 ---- */

int
tf_tfm_char_exists (int font_id, int ch)
{
  struct font_metric *fm;

  CHECK_ID(font_id);
  fm = &(fms[font_id]);
  if (ch < fm->firstchar || ch > fm->lastchar)
    return 0;
  return fm->tf_exists ? fm->tf_exists[ch] : 1;
}
''')

# ---- pdffont.c ------------------------------------------------------------------------------------

insert_after('pdffont.c', '#include "pdffont.h"', '''
#include "tf_xdv_lib.h"   /* TeXforge 0010 */
''')

edit('pdffont.c', 'if (font->resource && font->reference) {',
     'if (font->resource && font->reference && !(font->flags & PDF_FONT_FLAG_TF_WRITTEN)) {   /* TeXforge 0010 */')

edit('pdffont.c', '''
        !font->reference) {
      continue;
    }
    if (font->subtype == PDF_FONT_FONTTYPE_CIDTYPE0 ||
        font->subtype == PDF_FONT_FONTTYPE_CIDTYPE2) {
      continue;
    }''', '''
        !font->reference ||
        (font->flags & PDF_FONT_FLAG_TF_WRITTEN)) {   /* TeXforge 0010 */
      continue;
    }
    if (font->subtype == PDF_FONT_FONTTYPE_CIDTYPE0 ||
        font->subtype == PDF_FONT_FONTTYPE_CIDTYPE2) {
      continue;
    }''')

edit('pdffont.c', '''
        !font->reference) {
      continue;
    }

    switch (font->subtype) {
    case PDF_FONT_FONTTYPE_CIDTYPE0:
    case PDF_FONT_FONTTYPE_CIDTYPE2:
      pdf_font_load_cidfont(font);''', '''
        !font->reference ||
        (font->flags & PDF_FONT_FLAG_TF_WRITTEN)) {   /* TeXforge 0010 */
      continue;
    }

    switch (font->subtype) {
    case PDF_FONT_FONTTYPE_CIDTYPE0:
    case PDF_FONT_FONTTYPE_CIDTYPE2:
      pdf_font_load_cidfont(font);''')

edit('pdffont.c', '''
        !font->reference) {
      pdf_flush_font(font);''', '''
        !font->reference ||
        (font->flags & PDF_FONT_FLAG_TF_WRITTEN)) {   /* TeXforge 0010 */
      pdf_flush_font(font);''')

append('pdffont.c', '''
/* ---- TeXforge 0010 ---- */

static void
tf_mark_simple_font (pdf_font *font)
{
  int tfm_id, code;

  if (!font->usedchars) {
    font->usedchars = NEW(256, char);
    memset(font->usedchars, 0, 256);
  }
  tfm_id = tfm_open(font->ident, 0);
  if (tfm_id < 0)
    return;
  for (code = 0; code < 256; code++) {
    if (tf_tfm_char_exists(tfm_id, code))
      font->usedchars[code] = 1;
  }
}

/* pdf_flush_font, without releasing anything. */
static void
tf_finish_font (pdf_font *font)
{
  char *fontname, *uniqueTag;

  if (!font->resource || !font->reference)
    return;
  switch (font->subtype) {
  case PDF_FONT_FONTTYPE_TYPE3:
  case PDF_FONT_FONTTYPE_TYPE0:
  case PDF_FONT_FONTTYPE_CIDTYPE0:
  case PDF_FONT_FONTTYPE_CIDTYPE2:
    break;
  default:
    if (font->flags & PDF_FONT_FLAG_NOEMBED) {
      pdf_add_dict(font->resource, pdf_new_name("BaseFont"), pdf_new_name(font->fontname));
      if (font->descriptor) {
        pdf_add_dict(font->descriptor, pdf_new_name("FontName"), pdf_new_name(font->fontname));
      }
    } else {
      ASSERT(font->fontname);
      fontname  = NEW(7+strlen(font->fontname)+1, char);
      uniqueTag = pdf_font_get_uniqueTag(font);
      sprintf(fontname, "%6s+%s", uniqueTag, font->fontname);
      pdf_add_dict(font->resource, pdf_new_name("BaseFont"), pdf_new_name(fontname));
      if (font->descriptor) {
        pdf_add_dict(font->descriptor, pdf_new_name("FontName"), pdf_new_name(fontname));
      }
      RELEASE(fontname);
    }
    if (font->descriptor) {
      pdf_add_dict(font->resource, pdf_new_name("FontDescriptor"), pdf_ref_obj(font->descriptor));
    }
  }
}

static void
tf_write_font (pdf_font *font)
{
  if (font->flags & PDF_FONT_FLAG_TF_WRITTEN)
    return;
  font->flags |= PDF_FONT_FLAG_TF_WRITTEN | PDF_FONT_FLAG_TF_WHOLE;

  switch (font->subtype) {
  case PDF_FONT_FONTTYPE_TYPE0:
    tf_write_font(GET_FONT(font->type0.descendant));
    pdf_font_load_type0(font);
    break;
  case PDF_FONT_FONTTYPE_CIDTYPE0:
  case PDF_FONT_FONTTYPE_CIDTYPE2:
    pdf_font_load_cidfont(font);
    break;
  default:
    try_load_ToUnicode_CMap(font);
    tf_mark_simple_font(font);
    switch (font->subtype) {
    case PDF_FONT_FONTTYPE_TYPE1:
      if (!(font->flags & PDF_FONT_FLAG_BASEFONT))
        pdf_font_load_type1(font);
      break;
    case PDF_FONT_FONTTYPE_TYPE1C:
      pdf_font_load_type1c(font);
      break;
    case PDF_FONT_FONTTYPE_TRUETYPE:
      pdf_font_load_truetype(font);
      break;
    case PDF_FONT_FONTTYPE_TYPE3:
      pdf_font_load_pkfont(font);
      break;
    }
    /* pdf_close_fonts' last loop, for this font */
    if (font->encoding_id >= 0) {
      pdf_obj *enc_obj, *tounicode;

      pdf_encoding_add_usedchars(font->encoding_id, font->usedchars);
      tf_pdf_encoding_complete_one(font->encoding_id);
      enc_obj = pdf_get_encoding_obj(font->encoding_id);
      if (enc_obj) {
        if (font->subtype == PDF_FONT_FONTTYPE_TRUETYPE) {
          if (pdf_encoding_is_predefined(font->encoding_id) && PDF_OBJ_NAMETYPE(enc_obj)) {
            pdf_add_dict(font->resource,
                         pdf_new_name("Encoding"), pdf_link_obj(enc_obj));
          }
        } else {
          pdf_add_dict(font->resource,
                       pdf_new_name("Encoding"),
                       PDF_OBJ_NAMETYPE(enc_obj) ? pdf_link_obj(enc_obj) : pdf_ref_obj(enc_obj));
        }
      }
      if (!pdf_lookup_dict(font->resource, "ToUnicode")) {
        tounicode = pdf_encoding_get_tounicode(font->encoding_id);
        if (tounicode) {
          pdf_add_dict(font->resource,
                       pdf_new_name("ToUnicode"), pdf_ref_obj(tounicode));
        }
      }
    } else if (font->subtype == PDF_FONT_FONTTYPE_TRUETYPE) {
      pdf_add_dict(font->resource,
                   pdf_new_name("Encoding"),
                   pdf_new_name("MacRomanEncoding"));
    }
  }
  tf_finish_font(font);
  tf_pdf_write_now(font->resource);
  tf_pdf_write_now(font->descriptor);
}

void
tf_pdf_fonts_preview (void)
{
  int font_id;

  for (font_id = 0; font_id < font_cache.count; font_id++) {
    pdf_font *font = GET_FONT(font_id);

    if ((font->flags & PDF_FONT_FLAG_IS_ALIAS) ||
        (font->flags & PDF_FONT_FLAG_IS_REENCODE) ||
        !font->reference)
      continue;
    tf_write_font(font);
  }
}
''')

# ---- pdfencoding.c ------------------------------------------------------------------------------

insert_after('pdfencoding.c', '#include "pdfencoding.h"', '''
#include "tf_xdv_lib.h"   /* TeXforge 0010 */
''')

insert_after('pdfencoding.c', '#define FLAG_USED_BY_TYPE3  (1 << 1)', '''
#define FLAG_TF_COMPLETE    (1 << 2)   /* TeXforge 0010: completed and written in preview mode */''')

edit('pdfencoding.c', 'if (!pdf_encoding_is_predefined(enc_id)) {',
     'if (!pdf_encoding_is_predefined(enc_id) &&\n        !(enc_cache.encodings[enc_id].flags & FLAG_TF_COMPLETE)) {   /* TeXforge 0010 */')

append('pdfencoding.c', '''
/* ---- TeXforge 0010 ---- */

/* pdf_encoding_complete for one encoding, every code used; written now. */
int
tf_pdf_encoding_complete_one (int enc_id)
{
  pdf_encoding  *encoding;
  const char    *baseenc_name = NULL;
  const char   **baseenc_vec  = NULL;
  int            with_base, code;

  CHECK_ID(enc_id);
  if (pdf_encoding_is_predefined(enc_id))
    return 0;
  encoding = &enc_cache.encodings[enc_id];
  if (encoding->flags & FLAG_TF_COMPLETE)
    return 0;
  encoding->flags |= FLAG_TF_COMPLETE;
  for (code = 0; code < 256; code++)
    encoding->is_used[code] = 1;
  with_base = (!(encoding->flags & FLAG_USED_BY_TYPE3) || pdf_check_version(1, 4) >= 0);
  if (!(encoding->flags & FLAG_IS_PREDEFINED) && with_base) {
    if (is_similar_charset(encoding->glyphs, WinAnsiEncoding)) {
      baseenc_name = "WinAnsiEncoding";
      baseenc_vec  = WinAnsiEncoding;
    }
  }
  encoding->resource  = create_encoding_resource(encoding->glyphs, baseenc_name, baseenc_vec, encoding->is_used);
  encoding->tounicode = pdf_create_ToUnicode_CMap(encoding->enc_name, encoding->glyphs, encoding->is_used);
  tf_pdf_write_now(encoding->resource);
  tf_pdf_write_now(encoding->tounicode);
  return 0;
}
''')

# ---- pdfresource.c --------------------------------------------------------------------------------

insert_after('pdfresource.c', '#include "pdfresource.h"', '''
#include "tf_xdv_lib.h"   /* TeXforge 0010 */
''')

append('pdfresource.c', '''
/* ---- TeXforge 0010 ---- */

/* Every deferred resource that has been referenced, written now. */
void
tf_pdf_resources_preview (void)
{
  int i, j;

  for (i = 0; i < PDF_NUM_RESOURCE_CATEGORIES; i++) {
    for (j = 0; j < resources[i].count; j++) {
      pdf_res *res = &resources[i].resources[j];

      if (res->object && res->reference)
        tf_pdf_write_now(res->object);
    }
  }
}
''')

# ---- cidtype0.c, cidtype2.c: whole fonts --------------------------------------------------------

insert_after('cidtype0.c', '#include "cidtype0.h"', '''
#include "tf_xdv_lib.h"   /* TeXforge 0010 */
''')

insert_after('cidtype0.c', '''
  cff_read_charsets(cffont);
''', '''
  if (font->flags & PDF_FONT_FLAG_TF_WHOLE) {   /* TeXforge 0010: every CID the font has */
    card16 g, c;

    for (g = 0; g < cffont->num_glyphs; g++) {
      c = cff_charsets_lookup_inverse(cffont, g);
      used_chars[c / 8] |= (1 << (7 - (c % 8)));
    }
  }
''')

insert_after('cidtype0.c', '''
    nominal_width = CFF_NOMINALWIDTHX_DEFAULT;
  }
''', '''
  if (font->flags & PDF_FONT_FLAG_TF_WHOLE)   /* TeXforge 0010: every glyph */
    tf_mark_glyphs(used_chars, cffont->num_glyphs);
''')

insert_after('cidtype0.c', '''
    nominalwidth = 0.0;
  }
''', '''
  if (font->flags & PDF_FONT_FLAG_TF_WHOLE)   /* TeXforge 0010: every glyph */
    tf_mark_glyphs(used_chars, cffont->num_glyphs);
''')

insert_after('cidtype2.c', '#include "cidtype2.h"', '''
#include "tf_xdv_lib.h"   /* TeXforge 0010 */
''')

insert_before('cidtype2.c', 'glyphs = tt_build_init();', '''if ((font->flags & PDF_FONT_FLAG_TF_WHOLE) && maptype == glyph_ordering) {   /* TeXforge 0010 */
    struct tt_maxp_table *maxp = tt_read_maxp_table(sfont);

    if (maxp) {
      tf_mark_glyphs(font->usedchars, maxp->numGlyphs);
      tf_mark_glyphs(font->cid.usedchars_v, maxp->numGlyphs);
      RELEASE(maxp);
    }
  }

  ''')
