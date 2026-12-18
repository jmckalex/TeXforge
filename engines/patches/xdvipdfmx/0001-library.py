"""0001 -- xdvipdfmx as a library in the XeTeX module (docs/04-engine-abi.md §7.9).

What: the entry points of engines/src/tf_xdv.h, appended to dvipdfmx.c where
main's static settings live:

* tf_xdv_open(pdf) does what main does before it opens the DVI file, with
  the arguments `-q -E` (and dvipdfmx.cfg read as usual), and sets
  tf_xdv_preview;
* tf_xdv_pre(bytes) reads the XDV preamble as dvi_init does for input from
  a pipe (linear mode: XeTeX's own way of running xdvipdfmx), from a memory
  stream (fmemopen);
* tf_xdv_page(bytes) reads one page, bop .. eop with the font definitions in
  it, as linear mode reads it from the pipe; at the first page it does the
  rest of main's preparation and opens the PDF (pdf_open_document), with the
  preview settings: compression level 0, no object streams, no encryption
  (docs/04 §7.1), check_gotos off (0011); then the body of do_dvi_pages' loop for
  that page; then 0009 and 0010 write what the page needs and the page hook
  is called (tf_page, with \\count0..9 read from the bop);
* tf_xdv_close() does what do_dvi_pages and main do after the last page;
* tf_xdv_convert(xdv, pdf) runs main itself, as `xdvipdfmx -q -E -o pdf xdv`.

dvi.c gets tf_dvi_init_linear and tf_dvi_set_file, and with pages fed one at
a time it neither looks past a page's eop for the postamble (there is no
more input in the page's stream) nor drains the input at the end.

ERROR (error.c) returns to the entry point by longjmp instead of exiting the
module; in preview mode it removes nothing (the host owns the stream), when
converting it cleans up as the stock program does.  The entry point then
returns -1 (convert: 1) and the library refuses further calls.

kpathsea: the stock program pretends to be "dvipdfmx"
(kpse_set_program_name(argv[0], "dvipdfmx")).  In one module with XeTeX,
every entry point swaps in that program name and its own search paths
(kpathsea's format_info) and gives the caller's back on return, so neither
side recomputes or sees the other's.  main skips its kpse_set_program_name
when called this way.

Why: the preview draws each page when XeTeX ships it (§7), so xdvipdfmx must
run in the engine's module, fed page by page, its state in linear memory
like the engine's (memory images taken at checkpoints restore it with the
engine's).  The saved PDF comes from an ordinary run, which converts the
whole XDV file at the end as XeTeX's own driver call would.
"""

# ---- dvipdfmx.c ---------------------------------------------------------------------------------

insert_after('dvipdfmx.c', '#include "error.h"', '''
#include "tf_xdv_lib.h"   /* TeXforge 0001 */
''')

edit('dvipdfmx.c',
     'kpse_set_program_name(argv[0], "dvipdfmx"); /* we pretend to be dvipdfmx for kpse purposes */',
     '''if (!tf_xdv_jmp)   /* TeXforge 0001: called by tf_xdv_convert, which has set the name */
  kpse_set_program_name(argv[0], "dvipdfmx"); /* we pretend to be dvipdfmx for kpse purposes */''')

append('dvipdfmx.c', r'''
/* ---- TeXforge 0001: xdvipdfmx as a library (engines/src/tf_xdv.h) -------------------------- */

#include "tf_xdv.h"

int      tf_xdv_preview = 0;
jmp_buf *tf_xdv_jmp     = NULL;

/* kpathsea's program name and search paths: the library's and the caller's,
 * swapped at every entry and return.  The library's start as
 * kpathsea_reset_program_name would leave them: no path computed except the
 * cnf and db ones. */
static kpse_format_info_type tf_kpse_other[kpse_last_format];
static kpse_format_info_type tf_kpse_tmp[kpse_last_format];
static string tf_kpse_other_name = NULL;
static int    tf_kpse_alone = -1;   /* 1: no caller set a program name (a test module) */

static void
tf_kpse_swap (void)
{
  kpathsea kp = kpse_def;
  string   name;

  if (!tf_kpse_other_name) {
    memset(tf_kpse_other, 0, sizeof(tf_kpse_other));
    tf_kpse_other[kpse_cnf_format] = kp->format_info[kpse_cnf_format];
    tf_kpse_other[kpse_db_format]  = kp->format_info[kpse_db_format];
    tf_kpse_other_name = xstrdup("dvipdfmx");
  }
  memcpy(tf_kpse_tmp, kp->format_info, sizeof(tf_kpse_tmp));
  memcpy(kp->format_info, tf_kpse_other, sizeof(tf_kpse_tmp));
  memcpy(tf_kpse_other, tf_kpse_tmp, sizeof(tf_kpse_tmp));
  name               = kp->program_name;
  kp->program_name   = tf_kpse_other_name;
  tf_kpse_other_name = name;
  kpathsea_xputenv(kp, "progname", kp->program_name);
}

enum { TF_BROKEN = -1, TF_CLOSED, TF_OPEN, TF_PRE, TF_PAGES, TF_DONE };
static int    tf_state = TF_CLOSED;
static int    tf_page_count = 0;
static double tf_dvi2pts, tf_init_width, tf_init_height;
static const char *tf_creator = NULL;
static char  *tf_argv[] = { (char *) "xdvipdfmx", (char *) "-q", (char *) "-E", NULL };
static char  *tf_conv_argv[7];
static const unsigned char *tf_bytes;
static int    tf_len;
static const char *tf_name;

/* Runs body() as the library: kpathsea swapped, ERROR() returning here. */
static int
tf_call (int (*body) (void))
{
  jmp_buf  jb;
  jmp_buf *saved = tf_xdv_jmp;
  int      r;

  if (tf_kpse_alone < 0)
    tf_kpse_alone = kpse_def->program_name == NULL;
  if (tf_kpse_alone) {
    if (!kpse_def->program_name)
      kpse_set_program_name("xdvipdfmx", "dvipdfmx");
  } else {
    tf_kpse_swap();
  }
  tf_xdv_jmp = &jb;
  if (setjmp(jb) == 0)
    r = body();
  else
    r = -1;
  tf_xdv_jmp = saved;
  if (!tf_kpse_alone)
    tf_kpse_swap();
  return r;
}

static int
tf_open_body (void)
{
  my_name = "xdvipdfmx";
  opterr = 0;
  do_args_first_pass(3, tf_argv, NULL, 0);
  paperinit();
  system_default();
  pdf_init_fontmaps();
  read_config_file(DPX_CONFIG_FILE);
  has_paper_option = 0;
  pdf_filename = NEW(strlen(tf_name) + 1, char);
  strcpy(pdf_filename, tf_name);
  return 0;
}

static int
tf_pre_body (void)
{
  FILE *fp = fmemopen((void *) tf_bytes, tf_len, "rb");

  if (!fp)
    ERROR("Cannot read the XDV preamble.");
  tf_dvi2pts = tf_dvi_init_linear(fp, mag);
  tf_dvi_set_file(NULL);
  fclose(fp);
  if (tf_dvi2pts == 0.0)
    ERROR("dvi_init() failed!");
  tf_creator = dvi_comment(); /* Set PDF Creator entry */
  return 0;
}

/* main, from the scan of the first page to pdf_open_document, and
 * do_dvi_pages before its loop.  Preview settings (0007, 0011): no
 * compression, no object streams, no encryption, link names kept. */
static void
tf_begin_document (void)
{
  struct pdf_setting settings;
  char               uplain[MAX_PWD_LEN+1], oplain[MAX_PWD_LEN+1];
  unsigned char      id1[16], id2[16];
  int                has_id = 0;
  pdf_rect           mediabox;

  memset(uplain, 0, sizeof(uplain));
  memset(oplain, 0, sizeof(oplain));
  dvi_scan_specials(0,
                    &paper_width, &paper_height,
                    &x_offset, &y_offset, &landscape_mode,
                    &pdf_version_major, &pdf_version_minor,
                    &do_encryption, &key_bits, &permission, oplain, uplain,
                    &has_id, id1, id2);
  do_args_second_pass(3, tf_argv, NULL, 0);
  do_encryption = 0;

  kpse_init_prog("", font_dpi, NULL, NULL);
  kpse_set_program_enabled(kpse_pk_format, true, kpse_src_texmf_cnf);
  pdf_font_set_dpi(font_dpi);
  dpx_delete_old_cache(image_cache_life);
  kpse_make_tex_discard_errors = really_quiet;

  settings.ver_major = pdf_version_major;
  settings.ver_minor = pdf_version_minor;
  if (!has_id) {
    char producer[256];

    sprintf(producer, PRODUCER, my_name, VERSION);
    compute_id_string(id1, producer, dvi_filename, pdf_filename);
    memcpy(id2, id1, 16);
  }
  memset(&settings.encrypt, 0, sizeof(struct pdf_enc_setting));
  settings.enable_encrypt = 0;
  settings.object.compression_level = 0;
  settings.object.enable_objstm     = 0;
  settings.object.enable_predictor  = (opt_flags & OPT_PDFOBJ_NO_PREDICTOR) ? 0 : 1;
  if (landscape_mode) {
    SWAP(paper_width, paper_height);
  }
  settings.media_width         = paper_width;
  settings.media_height        = paper_height;
  settings.annot_grow_amount.x = annot_grow_x;
  settings.annot_grow_amount.y = annot_grow_y;
  settings.outline_open_depth  = bookmark_open;
  settings.check_gotos         = 0;
  settings.enable_manual_thumb = enable_thumbnail;
  settings.device.dvi2pts       = tf_dvi2pts;
  settings.device.precision     = pdfdecimaldigits;
  settings.device.ignore_colors = ignore_colors;
  set_distiller_template(filter_template);

  pdf_open_document(pdf_filename, tf_creator, id1, id2, settings);

  if (opt_flags & OPT_CIDFONT_FIXEDPITCH)
    CIDFont_set_flags(CIDFONT_FORCE_FIXEDPITCH);
  if (opt_flags & OPT_TPIC_TRANSPARENT_FILL)
    tpic_set_fill_mode(1);
  if (translate_origin)
    mps_set_translate_origin(1);

  spc_exec_at_begin_document();
  tf_init_width  = paper_width;
  tf_init_height = paper_height;
  mediabox.llx = 0.0;
  mediabox.lly = 0.0;
  mediabox.urx = paper_width;
  mediabox.ury = paper_height;
  pdf_doc_set_mediabox(0, &mediabox); /* Root node */
}

static int
tf_page_body (void)
{
  FILE        *fp;
  double       w, h, xo, yo, page_width, page_height;
  int          lm, page_obj, parent_obj, i;
  pdf_rect     mediabox;
  tf_page_info info;
  const unsigned char *c;

  fp = fmemopen((void *) tf_bytes, tf_len, "rb");
  if (!fp)
    ERROR("Cannot read an XDV page.");
  tf_dvi_set_file(fp);
  if (tf_state == TF_PRE) {
    tf_begin_document();
    tf_state = TF_PAGES;
  }

  /* do_dvi_pages, the body of its loop */
  page_width = paper_width; page_height = paper_height;
  w = page_width; h = page_height; lm = landscape_mode;
  xo = x_offset; yo = y_offset;
  dvi_scan_specials(tf_page_count,
                    &w, &h, &xo, &yo, &lm,
                    NULL, NULL, NULL, NULL, NULL, NULL, NULL,
                    NULL, NULL, NULL);
  if (lm != landscape_mode) {
    SWAP(w, h);
    landscape_mode = lm;
  }
  if (!has_paper_option) {
    if (page_width  != w || page_height != h) {
      page_width  = w;
      page_height = h;
    }
  }
  if (x_offset != xo || y_offset != yo) {
    x_offset = xo;
    y_offset = yo;
  }
  if (page_width  != tf_init_width ||
      page_height != tf_init_height) {
    mediabox.llx = 0.0;
    mediabox.lly = 0.0;
    mediabox.urx = page_width;
    mediabox.ury = page_height;
    pdf_doc_set_mediabox(tf_page_count+1, &mediabox);
  }
  dvi_do_page(page_height, x_offset, y_offset);
  tf_page_count++;
  tf_dvi_set_file(NULL);
  fclose(fp);

  /* What the page needs that stock xdvipdfmx writes at the end (0010),
   * the page itself (0009), then the page hook (docs/04 §7.3). */
  tf_pdf_fonts_preview();
  tf_pdf_resources_preview();
  memset(&info, 0, sizeof(info));
  page_obj = tf_pdf_doc_preview_page(&info, &parent_obj);
  c = tf_bytes + 1;
  for (i = 0; i < 10 && tf_len >= 45; i++, c += 4)
    info.counts[i] = (int32_t) (((uint32_t) c[0] << 24) | ((uint32_t) c[1] << 16) |
                                ((uint32_t) c[2] << 8) | (uint32_t) c[3]);
  info.max_object = (int32_t) tf_pdf_max_label();
  tf_pdf_out_fflush();
  fflush(NULL);
  tf_page(tf_page_count - 1, page_obj, parent_obj, &info);
  if (info.inherited)
    RELEASE((void *) (intptr_t) info.inherited);
  return 0;
}

static int
tf_close_body (void)
{
  if (tf_state == TF_PAGES) {
    spc_exec_at_end_document();
    pdf_close_document();
  }
  pdf_close_fontmaps(); /* pdf_font may depend on fontmap. */
  dvi_close();
  cleanup();
  paperdone();
  return 0;
}

static int
tf_convert_body (void)
{
  return main(6, tf_conv_argv) ? -1 : 0;   /* main is tfxdv_main (tf_xdv_names.h) */
}

int
tf_xdv_open (const char *pdf_name)
{
  if (tf_state != TF_CLOSED || !pdf_name)
    return -1;
  tf_xdv_preview = 1;
  tf_name = pdf_name;
  tf_state = tf_call(tf_open_body) ? TF_BROKEN : TF_OPEN;
  return tf_state == TF_OPEN ? 0 : -1;
}

int
tf_xdv_pre (const unsigned char *pre, int len)
{
  if (tf_state != TF_OPEN || !pre || len < 15)
    return -1;
  tf_bytes = pre; tf_len = len;
  tf_state = tf_call(tf_pre_body) ? TF_BROKEN : TF_PRE;
  return tf_state == TF_PRE ? 0 : -1;
}

int
tf_xdv_page (const unsigned char *page, int len)
{
  if ((tf_state != TF_PRE && tf_state != TF_PAGES) || !page || len < 46)
    return -1;
  tf_bytes = page; tf_len = len;
  if (tf_call(tf_page_body)) {
    tf_state = TF_BROKEN;
    return -1;
  }
  return 0;
}

int
tf_xdv_close (void)
{
  if (tf_state != TF_OPEN && tf_state != TF_PRE && tf_state != TF_PAGES)
    return -1;
  tf_state = tf_call(tf_close_body) ? TF_BROKEN : TF_DONE;
  return tf_state == TF_DONE ? 0 : -1;
}

int
tf_xdv_convert (const char *xdv, const char *pdf)
{
  if (tf_state != TF_CLOSED || !xdv || !pdf)
    return 1;
  tf_state = TF_DONE;   /* once per memory image */
  tf_conv_argv[0] = (char *) "xdvipdfmx";
  tf_conv_argv[1] = (char *) "-q";
  tf_conv_argv[2] = (char *) "-E";
  tf_conv_argv[3] = (char *) "-o";
  tf_conv_argv[4] = (char *) pdf;
  tf_conv_argv[5] = (char *) xdv;
  tf_conv_argv[6] = NULL;
  return tf_call(tf_convert_body) ? 1 : 0;
}
''')

# ---- error.c ------------------------------------------------------------------------------------

insert_after('error.c', '#include "error.h"', '''
#include "tf_xdv_lib.h"   /* TeXforge 0001 */
''')

edit('error.c', '''
    fprintf(stderr, "\\n");
  }
  error_cleanup();
  exit( 1 );
}''', '''
    fprintf(stderr, "\\n");
  }
  if (tf_xdv_jmp) {   /* TeXforge 0001: back to the tf_xdv_* entry point */
    if (!tf_xdv_preview)
      error_cleanup();
    longjmp(*tf_xdv_jmp, 1);
  }
  error_cleanup();
  exit( 1 );
}''')

# ---- dvi.c --------------------------------------------------------------------------------------

insert_after('dvi.c', 'static char           linear = 0; /* set to 1 for strict linear processing of the input */', '''
static int            tf_paged = 0; /* TeXforge 0001: linear input, one page per stream */''')

edit('dvi.c', '''
    case EOP:
      do_eop();
      if (linear) {''', '''
    case EOP:
      do_eop();
      if (linear && !tf_paged) {''')

edit('dvi.c', '''
  if (linear) {
    /* probably reading a pipe from xetex; consume any remaining data */''', '''
  if (linear && !tf_paged) {
    /* probably reading a pipe from xetex; consume any remaining data */''')

edit('dvi.c', '''
  /* Do some house cleaning */
  MFCLOSE(dvi_file);''', '''
  /* Do some house cleaning */
  if (dvi_file)   /* TeXforge 0001: no stream between pages */
    MFCLOSE(dvi_file);''')

append('dvi.c', '''
/* ---- TeXforge 0001: XDV fed one page at a time (engines/src/tf_xdv.h) ---- */

/* dvi_init for linear input, reading the preamble from fp. */
double
tf_dvi_init_linear (FILE *fp, double mag)
{
  dvi_file = fp;
  linear   = 1;
  tf_paged = 1;
  get_preamble_dvi_info();
  do_scales(mag);
  clear_state();
  dvi_page_buf_size = DVI_PAGE_BUF_CHUNK;
  dvi_page_buffer = NEW(dvi_page_buf_size, unsigned char);
  return dvi2pts;
}

/* The stream the next page is read from (NULL between pages). */
void
tf_dvi_set_file (FILE *fp)
{
  dvi_file = fp;
}
''')
