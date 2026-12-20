/* tf_xdv.h -- XeTeX's preview back end (docs/04-engine-abi.md, "XeTeX"): in
 * TF_MODE_PREVIEW, tfxetex hands the XDV it writes, page by page, to the
 * xdvipdfmx linked into the same module, which makes the preview's PDF.
 *
 * Called by the patched xetex0.c (patch 0009), only in preview mode, in this
 * order: tf_xdv_prepare at the end of boot (xetexini.c, patch 0021: xdvipdfmx
 * parses the default map file ahead, xdvipdfmx patch 0012, and uses that
 * parse at the first page only if it is exactly what it would parse then),
 * tf_xdv_open and tf_xdv_pre when the first page has been shipped,
 * then tf_xdv_page for that page and every later one, each at the end of
 * ship_out, after the page's eop and SyncTeX's end-of-sheet record are written
 * and every stdio stream is flushed, before the quiescent point at which the
 * engine yields with TF_EV_PAGE; tf_xdv_close at the end of the
 * document (close_files_and_terminate), if a page was shipped.  The bytes are
 * exactly those written to the XDV file, and valid during the call only.  A
 * font is defined (fnt_def, define_native_font) in the first page that uses
 * it, before that use, and in no later page.  The return values are ignored.
 *
 * Like tf_abi.h it must not include <emscripten.h>.
 *
 * The library (docs/04-engine-abi.md §7.9): built by engines/scripts/build-xdvipdfmx.sh into libtfxdv.a from
 * xdvipdfmx 20250205 (TeX Live 2025) with engines/patches/xdvipdfmx.
 *
 * Preview mode: XeTeX hands xdvipdfmx its XDV as it ships it, and xdvipdfmx
 * writes each page's PDF objects at once, through the object, page and
 * destination hooks of tf_abi.h (tf_pdf_object, tf_page, tf_dest), as
 * pdfTeX's and LuaTeX's preview back ends do.  The settings are those of
 * `xdvipdfmx -q -E` and dvipdfmx.cfg, except what preview mode needs: no
 * compression, no object streams, no encryption, destination names kept as
 * the document wrote them, fonts written whole at the end of the first page
 * that uses them.
 *
 * Every call returns 0, or -1 if it was not expected now or xdvipdfmx
 * stopped with a fatal error (its message is on stderr).  After a -1 the
 * library writes nothing more until the module is restored to a memory
 * image taken before the failure.  All state is in linear memory.
 *
 * Each call runs xdvipdfmx with kpathsea's program name set to "dvipdfmx"
 * (as the stock program pretends) and gives the caller's back on return:
 * the two names' cached search paths are kept apart, not recomputed.
 */
#ifndef TF_XDV_H
#define TF_XDV_H

/* Preview mode only. xdvipdfmx in the same module, fed as XeTeX ships pages. */
int tf_xdv_prepare(void);                              /* at the end of boot, before any checkpoint (0012) */
int tf_xdv_open(const char *pdf_name);                 /* before the first page */
int tf_xdv_pre(const unsigned char *pre, int len);     /* the XDV preamble: pre .. end of comment */
int tf_xdv_page(const unsigned char *page, int len);   /* one page, bop .. eop, with the font definitions it contains */
int tf_xdv_close(void);                                /* end of the document */

/* Not preview mode: convert a whole XDV file to PDF as `xdvipdfmx -q -E -o
 * pdf xdv` does, byte for byte.  Returns 0, or 1 if xdvipdfmx stopped with a
 * fatal error (it then removes the PDF, as the stock program does).  Once per
 * memory image: restore the image taken before the call to convert again. */
int tf_xdv_convert(const char *xdv, const char *pdf);

#endif /* TF_XDV_H */
