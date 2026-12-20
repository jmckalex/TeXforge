"""0013 -- Preview: the Adobe glyph lists parsed once at boot, and their parse taken when
pdf_open_document loads them at the first page (docs/04-engine-abi.md §7.9).

What: tf_xdv_prepare (0012) also parses, by the stock agl_load_listfile and with agl_init_map's
own steps (texglyphlist.txt, then pdfglyphlist.txt as the predefined list, then glyphlist.txt,
each found as the stock lookup finds it), into a table of its own, printing nothing; each file's
bytes are kept (or that it was not found), with what each load returned.  The parse is thrown
away, and nothing kept, if it would have printed anything (a WARN or MESG, noted by error.c while
tf_xdv_ahead is set: an invalid entry, a missing list) or stops with ERROR.

When pdf_open_document (pdf_init_fonts) then calls agl_init_map at the first page, in preview mode
only, agl_init_map initialises the library's table as before and then, in place of its three
loads, takes the parse made at boot, only when that parse is exactly what the loads would make:
  * the table is the empty one it has just initialised, as the parse at boot started from;
  * dpx_conf.verbose_level is 0 (above that the loads print each file's name);
  * each of the three files is found again (DPXFOPEN, so it is looked up and read as before), or
    not found, as at boot, and its bytes are the bytes parsed at boot, every one.
A load's result depends only on its file's lines, the is_predef flag and the table it adds to
(entries are added in file order, an entry for a name already there chained after it), so the
table is then the one the loads would build, entry for entry; the table's entries are moved into
the library's.  Otherwise the three loads run as before.

Why: the three lists are about 4,500 entries; parsing them took about 2.5 ms of every keystroke on
a document's first page (pdf_open_document runs at the first page, after the checkpoint such a
keystroke restores).

What changes besides time: the parse's memory is allocated at boot, and the three files are opened
once more, at boot.  The PDF and every other output are unchanged.
"""

insert_after('agl.c', '#include "agl.h"', '''
#include "tf_xdv_lib.h"   /* TeXforge 0013 */
static int  tf_agl_take (void);
static void tf_agl_opened (const char *filename, FILE *fp);
''')

edit('agl.c', '''
  ht_init_table(&aglmap, hval_free);
  agl_load_listfile(AGL_EXTRA_LISTFILE, 0);''', '''
  ht_init_table(&aglmap, hval_free);
  if (tf_agl_take())   /* TeXforge 0013: the parse made at boot */
    return;
  agl_load_listfile(AGL_EXTRA_LISTFILE, 0);''')

edit('agl.c', '''
  fp = DPXFOPEN(filename, DPX_RES_TYPE_AGL);
  if (!fp) {
    return -1;
  }
''', '''
  fp = DPXFOPEN(filename, DPX_RES_TYPE_AGL);
  tf_agl_opened(filename, fp);   /* TeXforge 0013 */
  if (!fp) {
    return -1;
  }
''')

append('agl.c', r'''
/* ---- TeXforge 0013: the glyph lists parsed at boot (docs/04-engine-abi.md §7.9) ---- */

#define TF_AGL_FILES 3
static const char *tf_agl_names[TF_AGL_FILES] = { AGL_EXTRA_LISTFILE, AGL_PREDEF_LISTFILE, AGL_DEFAULT_LISTFILE };
static struct ht_table *tf_agl_table = NULL;           /* the parse made at boot, until taken */
static unsigned char   *tf_agl_bytes[TF_AGL_FILES];    /* each file's bytes; NULL: not found */
static size_t           tf_agl_size[TF_AGL_FILES];
static int              tf_agl_seen = 0;               /* files opened (or not found) while parsing ahead */

/* agl_load_listfile, its file looked up: while parsing ahead, keep the bytes (and read the file
 * again from its start for the loop). */
static void
tf_agl_opened (const char *filename, FILE *fp)
{
  int    i = tf_agl_seen;
  size_t cap, len = 0, n;

  if (!tf_xdv_ahead)
    return;
  tf_agl_seen++;
  if (i >= TF_AGL_FILES || strcmp(filename, tf_agl_names[i])) {
    tf_xdv_ahead_noted = 1;   /* not agl_init_map's order */
    return;
  }
  if (!fp)
    return;
  cap = 1 << 16;
  tf_agl_bytes[i] = NEW(cap, unsigned char);
  for (;;) {
    if (len == cap) {
      cap *= 2;
      tf_agl_bytes[i] = RENEW(tf_agl_bytes[i], cap, unsigned char);
    }
    n = fread(tf_agl_bytes[i] + len, 1, cap - len, fp);
    len += n;
    if (n == 0)
      break;
  }
  if (ferror(fp))
    tf_xdv_ahead_noted = 1;
  tf_agl_size[i] = len;
  rewind(fp);
}

static void
tf_agl_forget (void)
{
  int i;

  for (i = 0; i < TF_AGL_FILES; i++) {
    if (tf_agl_bytes[i])
      RELEASE(tf_agl_bytes[i]);
    tf_agl_bytes[i] = NULL;
    tf_agl_size[i] = 0;
  }
}

/* Whether the file named is found now as at boot, with the same bytes. */
static int
tf_agl_same_file (int i)
{
  static unsigned char chunk[65536];
  FILE  *fp = DPXFOPEN(tf_agl_names[i], DPX_RES_TYPE_AGL);
  size_t at = 0, n;
  int    same;

  if (!fp)
    return tf_agl_bytes[i] == NULL;
  if (!tf_agl_bytes[i]) {
    DPXFCLOSE(fp);
    return 0;
  }
  same = 1;
  while (same && (n = fread(chunk, 1, sizeof(chunk), fp)) > 0) {
    if (n > tf_agl_size[i] - at || memcmp(chunk, tf_agl_bytes[i] + at, n))
      same = 0;
    at += n;
  }
  if (same && (at != tf_agl_size[i] || ferror(fp)))
    same = 0;
  DPXFCLOSE(fp);
  return same;
}

static int
tf_agl_take (void)
{
  int i, ok = 1;

  if (!tf_agl_table || tf_xdv_ahead || !tf_xdv_preview)
    return 0;
  if (dpx_conf.verbose_level > 0 || aglmap.count != 0 || aglmap.hval_free_fn != tf_agl_table->hval_free_fn)
    return 0;
  for (i = 0; i < HASH_TABLE_SIZE; i++)
    if (aglmap.table[i])
      return 0;
  /* Every file is looked up and read, as the loads would. */
  for (i = 0; i < TF_AGL_FILES; i++)
    if (!tf_agl_same_file(i))
      ok = 0;
  if (!ok)
    return 0;
  aglmap = *tf_agl_table;
  RELEASE(tf_agl_table);
  tf_agl_table = NULL;
  tf_agl_forget();
  return 1;
}

static struct ht_table tf_agl_keep;
static int             tf_agl_keeping = 0;

/* Called by tf_xdv_prepare (dvipdfmx.c) inside tf_call, with tf_xdv_ahead set.  Returns 0 if the
 * parse is kept. */
int
tf_agl_prepare (void)
{
  struct ht_table *ahead;

  if (tf_agl_table)
    return -1;
  tf_agl_keep = aglmap;
  tf_agl_keeping = 1;
  tf_agl_seen = 0;
  tf_xdv_ahead_noted = 0;
  /* agl_init_map's steps, into a table of its own */
  ht_init_table(&aglmap, hval_free);
  agl_load_listfile(AGL_EXTRA_LISTFILE, 0);
  if (agl_load_listfile(AGL_PREDEF_LISTFILE, 1) < 0)
    WARN("Failed to load AGL file \"%s\"...", AGL_PREDEF_LISTFILE);
  if (agl_load_listfile(AGL_DEFAULT_LISTFILE, 0) < 0)
    WARN("Failed to load AGL file \"%s\"...", AGL_DEFAULT_LISTFILE);
  ahead = NEW(1, struct ht_table);
  *ahead = aglmap;
  aglmap = tf_agl_keep;
  tf_agl_keeping = 0;
  if (tf_xdv_ahead_noted || tf_agl_seen != TF_AGL_FILES) {
    ht_clear_table(ahead);
    RELEASE(ahead);
    tf_agl_forget();
    return -1;
  }
  tf_agl_table = ahead;
  return 0;
}

/* After an ERROR in tf_agl_prepare: the library's table back, nothing kept. */
void
tf_agl_prepare_failed (void)
{
  if (tf_agl_keeping) {
    aglmap = tf_agl_keep;
    tf_agl_keeping = 0;
  }
  tf_agl_table = NULL;
  tf_agl_forget();
}
''')

# ---- dvipdfmx.c: tf_xdv_prepare parses the glyph lists too -------------------------------------

edit('dvipdfmx.c', '''
static int
tf_prepare_body (void)
{
  return tf_map_prepare("pdftex.map", FONTMAP_RMODE_REPLACE);
}''', '''
static int
tf_prepare_body (void)
{
  return tf_map_prepare("pdftex.map", FONTMAP_RMODE_REPLACE);
}

/* 0013: the glyph lists, as pdf_open_document's agl_init_map loads them. */
static int
tf_prepare_agl_body (void)
{
  return tf_agl_prepare();
}''')

edit('dvipdfmx.c', '''
  r = tf_call(tf_prepare_body);
  tf_xdv_ahead = 0;
  if (r)
    tf_map_prepare_failed();''', '''
  r = tf_call(tf_prepare_body);
  tf_xdv_ahead = 0;
  if (r)
    tf_map_prepare_failed();
  tf_xdv_ahead = 1;   /* TeXforge 0013 */
  if (tf_call(tf_prepare_agl_body))
    tf_agl_prepare_failed();
  tf_xdv_ahead = 0;''')
