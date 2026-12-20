"""0012 -- Preview: the default font map file parsed once at boot, and its parse taken when the
config file loads it at the first page instead of parsing it again (docs/04-engine-abi.md §7.9).

What: tf_xdv_prepare() (dvipdfmx.c), which XeTeX calls at the end of its boot in preview mode
(xetex patch 0021), parses pdftex.map ahead, by the stock pdf_load_fontmap_file in mode
FONTMAP_RMODE_REPLACE (what dvipdfmx.cfg's `f pdftex.map` does), into a table of its own, printing
nothing.  The file is found as the stock lookup finds it (DPXFOPEN, kpathsea's fontmap format,
the library's own search paths through tf_call), its bytes kept, and the table, the value
pdf_load_fontmap_file returned and work_buffer as its loop left it are kept with them.  The parse
is thrown away, and nothing is kept, if it would have printed anything (a WARN or a MESG: error.c
notes it instead while tf_xdv_ahead is set), if it would have read a subfont definition file (an
`@sfd@` name: sfd.c keeps what it reads), or if it stops with ERROR.  Nothing else is touched:
the library's fontmap table is the one tf_xdv_open makes later, and every rule about which map
files are read and when stays the stock one.

When tf_xdv_open then reads dvipdfmx.cfg and its `f` line loads a map file, pdf_load_fontmap_file
finds and opens it as before (so the file is looked up and read as before) and, in preview mode
only, takes the parse made at boot in place of its loop, only when that parse is exactly what the
loop would make:
  * the file is named as at boot (pdftex.map) and loaded in the same mode;
  * the library's fontmap table is the empty one pdf_init_fontmaps made (no entry, every chain
    empty), as the parse at boot started from;
  * the bytes now read from the file are the bytes parsed at boot, every one (length and memcmp);
  * dpx_conf.verbose_level is at most 3 (above that the loop prints each record).
The loop's result depends only on those: the lines, the mode, the table it inserts into (records
are inserted in file order, so each chain is in the same order), and SFD files, which were not
read.  The table's entries are then moved into the library's table, entry for entry, chain for
chain; work_buffer is left as the loop leaves it; the value the loop would return is returned.
Otherwise the file is read again from its start and the loop runs as before.

Why: TeX Live's pdftex.map is about 5.5 MB, 46,000 lines, and xdvipdfmx's parse of it (records
inserted into a 503-chain hash table, each insert walking its chain) took about 60 ms of wasm.
Every keystroke on a document's first page restores a checkpoint taken before the first shipout,
where tf_xdv_open runs, so each one parsed it again (a Latin Modern article, page 1: 60 of 77 ms).
The parse at boot is made once per instance, before any checkpoint.

What changes besides time: the parse's memory and the 5.5 MB of bytes are allocated at boot (the
heap's layout differs, as it already does between preview mode and the stock program); kpathsea's
fontmap search path for the program name "dvipdfmx" is computed at boot instead of at the first
page (from the same texmf.cnf and environment); the map file is opened once more, at boot.  The
PDF, the log and every other output are unchanged.
"""

# ---- fontmap.c -------------------------------------------------------------------------------------

insert_after('fontmap.c', '#include "fontmap.h"', '''
#include "tf_xdv_lib.h"   /* TeXforge 0012 */
static int tf_map_hook (const char *filename, int mode, FILE *fp, int *error);
static void tf_map_loop_done (int error);
/* While a parse is made ahead, a subfont definition file is not read: the parse is not used. */
#define sfd_get_subfont_ids(n, c) (tf_xdv_ahead ? (tf_xdv_ahead_noted = 1, (char **) NULL) : sfd_get_subfont_ids(n, c))
''')

edit('fontmap.c', '''
  fp = DPXFOPEN(filename, DPX_RES_TYPE_FONTMAP); /* outputs path if verbose */
  if (!fp) {
    WARN("Couldn't open font map file \\"%s\\".", filename);
    return  -1;
  }
  ''', '''
  fp = DPXFOPEN(filename, DPX_RES_TYPE_FONTMAP); /* outputs path if verbose */
  if (!fp) {
    WARN("Couldn't open font map file \\"%s\\".", filename);
    return  -1;
  }
  if (tf_map_hook(filename, mode, fp, &error)) {   /* TeXforge 0012: the parse made at boot */
    DPXFCLOSE(fp);
    if (dpx_conf.verbose_level > 0)
      MESG(">");
    return  error;
  }
  ''')

edit('fontmap.c', '''
    pdf_clear_fontmap_record(mrec);
    RELEASE(mrec);
  }
  DPXFCLOSE(fp);''', '''
    pdf_clear_fontmap_record(mrec);
    RELEASE(mrec);
  }
  tf_map_loop_done(error);   /* TeXforge 0012 */
  DPXFCLOSE(fp);''')

append('fontmap.c', r'''
/* ---- TeXforge 0012: the default map file parsed at boot (docs/04-engine-abi.md §7.9) ---- */

static struct ht_table *tf_map_table = NULL;   /* the parse made at boot, until taken */
static unsigned char   *tf_map_bytes = NULL;   /* the bytes it was made from */
static size_t           tf_map_size  = 0;
static char            *tf_map_name  = NULL;   /* the name and mode it was loaded with */
static int              tf_map_mode  = 0;
static int              tf_map_error = 0;      /* what pdf_load_fontmap_file returned */
static char             tf_map_work[WORK_BUFFER_SIZE];   /* work_buffer as the loop left it */

/* The whole of fp, from where it is, into a NEW'd buffer. */
static unsigned char *
tf_map_read_all (FILE *fp, size_t *size)
{
  size_t         cap = 1 << 20, len = 0, n;
  unsigned char *buf = NEW(cap, unsigned char);

  for (;;) {
    if (len == cap) {
      cap *= 2;
      buf = RENEW(buf, cap, unsigned char);
    }
    n = fread(buf + len, 1, cap - len, fp);
    len += n;
    if (n == 0)
      break;
  }
  *size = len;
  return buf;
}

/* Whether the rest of fp is exactly bytes[0 .. size). */
static int
tf_map_same_bytes (FILE *fp, const unsigned char *bytes, size_t size)
{
  static unsigned char chunk[65536];
  size_t               at = 0, n;

  while ((n = fread(chunk, 1, sizeof(chunk), fp)) > 0) {
    if (n > size - at || memcmp(chunk, bytes + at, n))
      return 0;
    at += n;
  }
  return at == size && !ferror(fp);
}

static int
tf_map_table_empty (const struct ht_table *ht)
{
  int i;

  if (ht->count != 0)
    return 0;
  for (i = 0; i < HASH_TABLE_SIZE; i++)
    if (ht->table[i])
      return 0;
  return 1;
}

/* pdf_load_fontmap_file, the file open: while parsing ahead, keep its bytes (and read it again
 * from the start for the loop); otherwise take the parse made ahead if it is what the loop would
 * make (returns 1, with the loop's value in *error). */
static int
tf_map_hook (const char *filename, int mode, FILE *fp, int *error)
{
  if (tf_xdv_ahead) {
    if (!tf_map_bytes) {
      tf_map_bytes = tf_map_read_all(fp, &tf_map_size);
      if (ferror(fp))
        tf_xdv_ahead_noted = 1;
      rewind(fp);
    } else {
      tf_xdv_ahead_noted = 1;   /* only one file is parsed ahead */
    }
    return 0;
  }
  if (!tf_map_table || !tf_xdv_preview || !fontmap)
    return 0;
  if (strcmp(filename, tf_map_name) || mode != tf_map_mode ||
      dpx_conf.verbose_level > 3 || !tf_map_table_empty(fontmap) ||
      fontmap->hval_free_fn != tf_map_table->hval_free_fn)
    return 0;
  if (!tf_map_same_bytes(fp, tf_map_bytes, tf_map_size)) {
    rewind(fp);
    return 0;
  }
  /* The entries, chains and count move into the library's table. */
  *fontmap = *tf_map_table;
  RELEASE(tf_map_table);
  tf_map_table = NULL;
  memcpy(work_buffer, tf_map_work, WORK_BUFFER_SIZE);
  *error = tf_map_error;
  RELEASE(tf_map_bytes);
  tf_map_bytes = NULL;
  RELEASE(tf_map_name);
  tf_map_name = NULL;
  return 1;
}

/* pdf_load_fontmap_file, after its loop: while parsing ahead, what it leaves. */
static void
tf_map_loop_done (int error)
{
  if (tf_xdv_ahead) {
    tf_map_error = error;
    memcpy(tf_map_work, work_buffer, WORK_BUFFER_SIZE);
  }
}

static struct ht_table *tf_map_keep = NULL;   /* the library's table during the parse ahead */

/* Called by tf_xdv_prepare (dvipdfmx.c) inside tf_call, with tf_xdv_ahead set.  Returns 0 if the
 * parse is kept. */
int
tf_map_prepare (const char *filename, int mode)
{
  struct ht_table *ahead;
  int              r;

  if (tf_map_table || tf_map_bytes)
    return -1;
  tf_map_keep = fontmap;
  ahead = NEW(1, struct ht_table);
  ht_init_table(ahead, hval_free);
  fontmap = ahead;
  tf_xdv_ahead_noted = 0;
  r = pdf_load_fontmap_file(filename, mode);
  fontmap = tf_map_keep;
  tf_map_keep = NULL;
  if (r < 0 || tf_xdv_ahead_noted || !tf_map_bytes) {
    /* not used: a warning or a message it would have printed, a subfont file, no file */
    ht_clear_table(ahead);
    RELEASE(ahead);
    if (tf_map_bytes)
      RELEASE(tf_map_bytes);
    tf_map_bytes = NULL;
    return -1;
  }
  tf_map_table = ahead;
  tf_map_name  = NEW(strlen(filename) + 1, char);
  strcpy(tf_map_name, filename);
  tf_map_mode  = mode;
  return 0;
}

/* After an ERROR in tf_map_prepare (tf_call returned -1): the library's table back, nothing kept.
 * What the parse had allocated is not freed. */
void
tf_map_prepare_failed (void)
{
  if (tf_map_keep) {
    fontmap = tf_map_keep;
    tf_map_keep = NULL;
  }
  tf_map_table = NULL;
  tf_map_bytes = NULL;
  tf_map_name  = NULL;
}
''')

# ---- error.c: nothing printed while a parse is made ahead --------------------------------------

edit('error.c', '''
  va_list argp;

  if (really_quiet < 1) {''', '''
  va_list argp;

  if (tf_xdv_ahead) {   /* TeXforge 0012: noted, not printed; the parse made ahead is not used */
    tf_xdv_ahead_noted = 1;
    return;
  }
  if (really_quiet < 1) {''')

edit('error.c', '''
  va_list argp;

  if (really_quiet < 2) {''', '''
  va_list argp;

  if (tf_xdv_ahead) {   /* TeXforge 0012 */
    tf_xdv_ahead_noted = 1;
    return;
  }
  if (really_quiet < 2) {''')

# ---- dvipdfmx.c: the entry point --------------------------------------------------------------------

append('dvipdfmx.c', r'''
/* ---- TeXforge 0012: the default map file parsed at boot (engines/src/tf_xdv.h) ---- */

int tf_xdv_ahead       = 0;   /* a parse is being made ahead: error.c prints nothing */
int tf_xdv_ahead_noted = 0;   /* ... and it would have printed something */

/* -1 if the parse is not kept (tf_map_prepare_failed then has nothing to undo). */
static int
tf_prepare_body (void)
{
  return tf_map_prepare("pdftex.map", FONTMAP_RMODE_REPLACE);
}

int
tf_xdv_prepare (void)
{
  int keep_preview = tf_xdv_preview, r;

  if (tf_state != TF_CLOSED)
    return -1;
  tf_xdv_preview = 1;   /* an ERROR now removes nothing */
  tf_xdv_ahead = 1;
  r = tf_call(tf_prepare_body);
  tf_xdv_ahead = 0;
  if (r)
    tf_map_prepare_failed();
  tf_xdv_preview = keep_preview;
  return r;
}
''')
