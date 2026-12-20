/* tf_xdv_lib.h -- what the patched xdvipdfmx sources of libtfxdv.a share
 * (engines/patches/xdvipdfmx, docs/04-engine-abi.md §7.9).  Internal to the
 * library: the engine includes tf_xdv.h only.  Included after the xdvipdfmx
 * headers of each patched file.
 */
#ifndef TF_XDV_LIB_H
#define TF_XDV_LIB_H

#include <setjmp.h>
#include <stdint.h>
#include <stdio.h>
#include "tf_abi.h"

struct pdf_obj;

/* 0001 (dvipdfmx.c): this run is the preview back end. */
extern int tf_xdv_preview;
/* 0001: where ERROR() returns to inside a tf_xdv_* call, or NULL (stock: exit). */
extern jmp_buf *tf_xdv_jmp;

/* 0001 (dvi.c): XDV read one page at a time from memory, as linear input. */
double tf_dvi_init_linear (FILE *fp, double mag);
void   tf_dvi_set_file    (FILE *fp);

/* 0008 (pdfobj.c) */
#define OBJ_TF_WRITTEN (1 << 2)   /* pdf_obj flags: written already; the final release writes nothing */
void     tf_pdf_write_now   (struct pdf_obj *object);
int      tf_pdf_obj_written (struct pdf_obj *object);
uint32_t tf_pdf_obj_label   (struct pdf_obj *object);   /* of an object or of a reference */
uint32_t tf_pdf_max_label   (void);
char    *tf_pdf_obj_to_text (struct pdf_obj *object, int *len);   /* NEW'd: RELEASE it */
void     tf_pdf_out_fflush  (void);

/* 0009 (pdfdoc.c): the page just finished, written; returns its Page object's number. */
int tf_pdf_doc_preview_page (tf_page_info *info, int *parent_obj);

/* 0010 */
#define PDF_FONT_FLAG_TF_WRITTEN (1 << 20)   /* pdf_font flags: written whole in preview mode */
#define PDF_FONT_FLAG_TF_WHOLE   (1 << 21)   /* the CID loaders take every glyph */
void tf_pdf_fonts_preview          (void);           /* pdffont.c */
void tf_pdf_resources_preview      (void);           /* pdfresource.c */
int  tf_pdf_encoding_complete_one  (int enc_id);     /* pdfencoding.c */
int  tf_tfm_char_exists            (int font_id, int ch);   /* tfm.c */

/* 0010: marks glyphs 0 .. n-1 in a CID font's used-glyph bitmap (8192 bytes). */
static inline void
tf_mark_glyphs (char *used, int n)
{
  int g;

  if (!used)
    return;
  for (g = 0; g < n && g < 65536; g++)
    used[g / 8] |= (char) (1 << (7 - (g % 8)));
}

/* 0012 (dvipdfmx.c): a map file is being parsed ahead, at boot (tf_xdv_prepare): error.c's
 * MESG and WARN print nothing and set tf_xdv_ahead_noted, and the parse is then not kept. */
extern int tf_xdv_ahead;
extern int tf_xdv_ahead_noted;
/* 0012 (fontmap.c) */
int  tf_map_prepare        (const char *filename, int mode);   /* 0 if the parse is kept */
void tf_map_prepare_failed (void);
/* 0013 (agl.c) */
int  tf_agl_prepare        (void);   /* 0 if the parse is kept */
void tf_agl_prepare_failed (void);

#endif /* TF_XDV_LIB_H */
