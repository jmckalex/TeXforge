"""0022 -- Preview: the default font map file parsed once at boot, and its parse taken at the first
use instead of parsing it again, pdfTeX (docs/04-engine-abi.md §7.4).  LuaTeX's 0022, ported.

What: with TF_MODE_PREVIEW and \\pdfoutput positive at the end of boot (pdftexini.c, after
synctexinitcommand, before the main loop), tf_map_prepare finds the default map file
(pdftex.map) with kpse_find_file, as open_input does (font map format, must exist), reads it whole
with fopen, and parses it with the stock fm_scan_line, reading the bytes through fmemopen, into
trees of its own (tfm_tree, ps_tree and encname_tree, made as create_avl_trees makes them),
printing nothing:
  * a warning the parse would print (pdftex_warn: a duplicate entry, an invalid one) is not
    printed but noted, and a duplicate is noted whatever \\pdfsuppresswarningdupmap says;
  * an entry whose TFM name holds an `@' (a subfont, whose .sfd file handle_subfont_fm would
    open, log and keep) is noted and not looked into;
  * a file with a line of 1000 bytes or more is not parsed at all (fm_scan_line's line buffer,
    FM_BUF_SIZE, would overflow, which stops the job);
and if anything was noted, the parse is thrown away.  Nothing else is touched: the engine's own
trees stay unmade, mitem, fm_file, cur_file_name and the string pool are unchanged, so every rule
about when the default map is read, or not read at all (an unprefixed \\pdfmapfile or
\\pdfmapline before the first font is written), stays the stock one.

When the engine then reads a map file itself (fm_read_info, at the first font written, or at a
\\pdfmapfile or \\pdfmapline that reads the default map first), it does everything as before: it
sets the name, finds and opens the file (open_input), and prints `{name' to the log.  Only in
place of the loop of fm_scan_line, tf_map_take hands it the parse made at boot, and only when that
parse is exactly what the loop would make:
  * the bytes of the file just opened, read to its end a chunk at a time, are the bytes parsed at
    boot, every one (length and memcmp), and the read ended at the end of the file without error;
  * the engine's trees are the ones fm_read_info has just made, all three empty (tfm_tree, ps_tree,
    and encname_tree, the encoding names map lines intern), and the file was at its first byte;
  * the item is a map file read in mode FM_DUPIGNORE, as the parse at boot was.
fm_scan_line's result for a map file depends only on those: the line it reads, the mode, and the
three trees (handle_subfont_fm returns at once for a name without `@'; \\pdfsuppresswarningdupmap,
cur_file_name and mitem->lineno only change what a warning prints, and the parse at boot printed
none, so the loop would print none either).  The trees are then the ones the loop would have
built, entry for entry, field for field, no entry yet in use.  The file is left at its end, with
the end-of-file flag set, as the loop leaves it (fm_close follows), and the line count as the loop
leaves it (one more for each call of fm_scan_line).  Otherwise the file is put back at its first
byte (rewind: position 0, no end-of-file, no error, as open_input left it) and the loop runs as
before.  Which file the boot found does not matter for this: a different file, or the same one
changed, fails the comparison.

Why: TeX Live's pdftex.map is about 5.5 MB (46,000 lines), and parsing it took about 55 ms of
wasm.  Every keystroke on a document's first page restores a checkpoint taken before the first
shipout, so each one parsed it again (a one-page article: 55 of 60 ms).  The parse at boot is made
once per instance, before any checkpoint, and every checkpoint holds it.

What changes besides time: the parse's memory is allocated at boot instead of at the first use
(the heap's layout differs, as it already does between preview mode and the stock program); the
map file is looked up and read once more, at boot (the journal sees those reads there); and
mapfile.c is compiled here instead of taken from mp-tikz-wasm's objects, so the file name in its
assertion and buffer-overflow messages (a fatal error, for a map line over 1,023 bytes) is this
build's.  The PDF, the log and every other output are unchanged.  In DVI mode (\\pdfoutput 0 at
boot, latex.fmt) nothing is parsed ahead: no map file is read there.
"""

# ---------------------------------------------------------------- mapfile.c

insert_after('pdftexdir/mapfile.c', '#include <string.h>', '''
#include "tf_abi.h"   /* TeXforge 0022 */
static int tf_map_ahead = 0;    /* tf_map_prepare is parsing the default map file */
static int tf_map_warned = 0;   /* ... and met something that makes the parse unusable */
/* While parsing ahead: a warning is noted instead of printed, a duplicate is a warning whatever
   \\pdfsuppresswarningdupmap says, and a subfont entry is noted instead of read. */
#define pdftex_warn(...) (tf_map_ahead ? (void) (tf_map_warned = 1) : pdftex_warn(__VA_ARGS__))
#define getpdfsuppresswarningdupmap() (tf_map_ahead ? 0 : getpdfsuppresswarningdupmap())
#define handle_subfont_fm(fm, mode) \\
    ((tf_map_ahead && strchr((fm)->tfm_name, '@') != NULL) ? (tf_map_warned = 1, false) : handle_subfont_fm(fm, mode))
static int tf_map_take(void);
''')

edit('pdftexdir/mapfile.c', '''
            tex_printf("{%s", cur_file_name);
            while (!fm_eof()) {''', '''
            tex_printf("{%s", cur_file_name);
            if (!tf_map_take())   /* TeXforge 0022 */
            while (!fm_eof()) {''')

append('pdftexdir/mapfile.c', '''
/**********************************************************************/
/* TeXforge 0022: the default map file parsed at boot (docs/04-engine-abi.md §7.4). */

static struct avl_table *tf_map_tfm = NULL;   /* the parse made at boot, until taken */
static struct avl_table *tf_map_ps = NULL;
static struct avl_table *tf_map_enc = NULL;
static unsigned char *tf_map_bytes = NULL;    /* the bytes it was made from */
static size_t tf_map_size = 0;
static int tf_map_lines = 0;                  /* the times the loop called fm_scan_line */

static void tf_map_free_string(void *pa, void *pb)
{
    (void) pb;
    free(pa);
}

void tf_map_prepare(void)
{
    FILE *keep_file = fm_file;
    char *name;
    FILE *f;
    unsigned char *bytes;
    long length;
    size_t size, i, run, longest;
    int lines;
    if (mitem == NULL || mitem->line == NULL || mitem->type != MAPFILE || mitem->mode != FM_DUPIGNORE
        || tfm_tree != NULL || ps_tree != NULL || ff_tree != NULL || encname_tree != NULL
        || tf_map_tfm != NULL)
        return;
    name = kpse_find_file(mitem->line, kpse_fontmap_format, true);
    if (name == NULL)
        return;
    f = fopen(name, FOPEN_RBIN_MODE);
    free(name);
    if (f == NULL)
        return;
    bytes = NULL;
    size = 0;
    if (fseek(f, 0L, SEEK_END) == 0 && (length = ftell(f)) > 0 && fseek(f, 0L, SEEK_SET) == 0) {
        bytes = xtalloc((size_t) length + 1, unsigned char);
        size = fread(bytes, 1, (size_t) length + 1, f);
        if (size != (size_t) length || ferror(f) || !feof(f)) {
            xfree(bytes);
            size = 0;
        }
    }
    fclose(f);
    if (bytes == NULL)
        return;
    /* fm_scan_line's line buffer must not overflow (pdftex_fail): every line well below it. */
    for (i = 0, run = 0, longest = 0; i < size; i++) {
        if (bytes[i] == 10 || bytes[i] == 13)
            run = 0;
        else if (++run > longest)
            longest = run;
    }
    if (longest >= 1000) {
        xfree(bytes);
        return;
    }
    tfm_tree = avl_create(comp_fm_entry_tfm, NULL, &avl_xallocator);
    ps_tree = avl_create(comp_fm_entry_ps, NULL, &avl_xallocator);
    encname_tree = avl_create(comp_string_entry, NULL, &avl_xallocator);
    fm_file = fmemopen(bytes, size, "rb");
    tf_map_warned = (fm_file == NULL);
    lines = 0;
    if (fm_file != NULL) {
        tf_map_ahead = 1;
        while (!fm_eof()) {
            fm_scan_line();
            lines++;
        }
        tf_map_ahead = 0;
        fclose(fm_file);
    }
    if (tf_map_warned) {
        avl_destroy(tfm_tree, destroy_fm_entry_tfm);
        avl_destroy(ps_tree, destroy_fm_entry_ps);
        avl_destroy(encname_tree, tf_map_free_string);
        xfree(bytes);
    } else {
        tf_map_tfm = tfm_tree;
        tf_map_ps = ps_tree;
        tf_map_enc = encname_tree;
        tf_map_bytes = bytes;
        tf_map_size = size;
        tf_map_lines = lines;
    }
    tfm_tree = NULL;
    ps_tree = NULL;
    encname_tree = NULL;
    fm_file = keep_file;
    tf_map_warned = 0;
}

static int tf_map_take(void)
{
    static unsigned char chunk[1 << 16];
    size_t at = 0, n;
    int same = 1;
    if (tf_map_tfm == NULL || !TF_ON(TF_MODE_PREVIEW))
        return 0;
    if (mitem->type != MAPFILE || mitem->mode != FM_DUPIGNORE)
        return 0;
    if (tfm_tree == NULL || tfm_tree->avl_count != 0 || ps_tree == NULL || ps_tree->avl_count != 0
        || encname_tree == NULL || encname_tree->avl_count != 0)
        return 0;
    if (fm_file == NULL || ftell(fm_file) != 0 || feof(fm_file) || ferror(fm_file))
        return 0;
    /* The file's bytes, to its end, against the bytes parsed at boot. */
    while (same && (n = fread(chunk, 1, sizeof chunk, fm_file)) > 0) {
        if (n > tf_map_size - at || memcmp(chunk, tf_map_bytes + at, n) != 0)
            same = 0;
        else
            at += n;
    }
    if (!same || at != tf_map_size || ferror(fm_file) || !feof(fm_file)) {
        rewind(fm_file);        /* as open_input left it: the first byte, no end of file, no error */
        return 0;
    }
    avl_destroy(tfm_tree, NULL);
    avl_destroy(ps_tree, NULL);
    avl_destroy(encname_tree, NULL);
    tfm_tree = tf_map_tfm;
    ps_tree = tf_map_ps;
    encname_tree = tf_map_enc;
    tf_map_tfm = NULL;
    tf_map_ps = NULL;
    tf_map_enc = NULL;
    xfree(tf_map_bytes);
    tf_map_size = 0;
    /* Where the loop leaves the count: one more for each call of fm_scan_line. */
    mitem->lineno += tf_map_lines;
    return 1;
}
''')

# ---------------------------------------------------------------- pdftexini.c

# \\pdfoutput is eqtb[29342] in this build (the command line's -output-format sets it here).
expect('pdftexini.c', '''
    if ( ( pdfoutputoption != 0 ) )
    eqtb [29342 ].cint = pdfoutputvalue ;
    if ( ( pdfdraftmodeoption != 0 ) )
    eqtb [29368 ].cint = pdfdraftmodevalue ;
    pdfinitmapfile ( "pdftex.map" ) ;''')

insert_after('pdftexini.c', '#include "tf_abi.h"   /* TeXforge 0001 */', '''
extern void tf_map_prepare ( void ) ;   /* TeXforge 0022 */''')

edit('pdftexini.c', '''
  history = 0 ;
  synctexinitcommand () ;
  if ( TF_ON ( TF_MODE_SLICED ) ) {''', '''
  history = 0 ;
  synctexinitcommand () ;
  if ( TF_ON ( TF_MODE_PREVIEW ) && eqtb [29342 ].cint > 0 )   /* TeXforge 0022: the default map file, parsed before any checkpoint */
  tf_map_prepare () ;
  if ( TF_ON ( TF_MODE_SLICED ) ) {''')
