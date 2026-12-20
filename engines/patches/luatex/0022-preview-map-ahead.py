"""0022 -- Preview: the default font map file parsed once at boot, and its parse taken at the first
shipout instead of parsing it again, LuaTeX (docs/04-engine-abi.md §7.4).

What: with TF_MODE_PREVIEW, at the end of boot (main_body, before the main loop) tf_map_prepare
reads the default map file (pdftex.map, as kpse finds it, without callbacks) and parses it with
the stock fm_scan_line into trees of its own, printing nothing: a warning the parse would print
(a duplicate or an invalid entry) is not printed but noted, and then the parse is thrown away.
Nothing else is touched: the engine's own trees stay unmade and mitem is unchanged, so every
rule about when the default map is read, or not read at all (an unprefixed \\pdfmapfile before
the first font is written), stays the stock one.

When the engine then reads the default map itself (fm_read_info, at the first font written, or
at a \\pdfmapfile/\\pdfmapline that reads it first), it does everything as before: it finds the
file (find_map_file callback or kpse), reads it (read_map_file callback or the file), records it
and prints its name to the log.  Only in place of the loop of fm_scan_line, tf_map_take hands it
the parse made at boot, and only when that parse is exactly what the loop would make:
  * it was made without a warning;
  * the bytes just read are the bytes parsed at boot, every one (length and memcmp);
  * the engine's trees are the ones fm_read_info has just made, both empty (tfm_tree, and
    encname_tree, the encoding names map lines intern), with the read at its first byte;
  * the item is a map file read in mode FM_DUPIGNORE, as the parse at boot was.
fm_scan_line's result depends only on those (its line, the mode, the two trees), so the trees
are then the ones the loop would have built, entry for entry, field for field, unused.  The read
is left where the loop leaves it (past the last byte) and the line count as the loop would leave
it.  Otherwise the loop runs as before.

Why: TeX Live's pdftex.map is about 5.5 MB, and parsing it took about 40 ms of wasm.  Every
keystroke on a document's first page restores a checkpoint taken before the first shipout, so
each one parsed it again (corpus/fontspec, page 1: 40 of 190 ms; a one-page Latin Modern
document: 40 of 70 ms).  The parse at boot is made once per instance, before any checkpoint.

What changes besides time: the parse's memory is allocated at boot instead of at the first
shipout (the heap's layout differs, as it already does between preview mode and the stock
program), and the map file is opened once more, at boot (the journal sees a tree file read).
The PDF, the log and every other output are unchanged.
"""

# ---------------------------------------------------------------- mapfile.c

insert_after('luatexdir/font/mapfile.c', '#include <string.h>', '''
#include "tf_luatex.h"   /* TeXforge 0022 */
static int tf_map_ahead = 0;    /* tf_map_prepare is parsing the default map file */
static int tf_map_warned = 0;   /* ... and the parse would have printed a warning */
/* While parsing ahead, a warning is noted instead of printed (the parse is then not used). */
#define formatted_warning(...) (tf_map_ahead ? (void) (tf_map_warned = 1) : formatted_warning(__VA_ARGS__))
static int tf_map_take(void);
''')

edit('luatexdir/font/mapfile.c', '''
                            report_start_file(filetype_map,cur_file_name);
                            while (!fm_eof()) {''', '''
                            report_start_file(filetype_map,cur_file_name);
                            if (!tf_map_take())   /* TeXforge 0022 */
                            while (!fm_eof()) {''')

edit('luatexdir/font/mapfile.c', '''
recorder_record_input(cur_file_name);
                    while (!fm_eof()) {''', '''
recorder_record_input(cur_file_name);
                    if (!tf_map_take())   /* TeXforge 0022 */
                    while (!fm_eof()) {''')

append('luatexdir/font/mapfile.c', '''
/*tex TeXforge 0022: the default map file parsed at boot (docs/04-engine-abi.md §7.4). */

static struct avl_table *tf_map_tfm = NULL;   /* the parse made at boot, until taken */
static struct avl_table *tf_map_enc = NULL;
static unsigned char *tf_map_bytes = NULL;    /* the bytes it was made from */
static int tf_map_size = 0;
static int tf_map_lines = 0;                  /* the times the loop called fm_scan_line */

static void tf_map_free_string(void *pa, void *pb)
{
    (void) pb;
    xfree(pa);
}

void tf_map_prepare(void)
{
    struct avl_table *keep_tfm = tfm_tree, *keep_enc = encname_tree;
    unsigned char *keep_buffer = fm_buffer;
    int keep_size = fm_size, keep_curbyte = fm_curbyte;
    char *name;
    FILE *f;
    unsigned char *bytes = NULL;
    int size = 0, ok;
    if (mitem == NULL || mitem->line == NULL || mitem->type != MAPFILE || mitem->mode != FM_DUPIGNORE
        || tfm_tree != NULL || encname_tree != NULL || tf_map_tfm != NULL)
        return;
    name = kpse_find_file(mitem->line, kpse_fontmap_format, 0);
    if (name == NULL)
        return;
    f = fopen(name, FOPEN_RBIN_MODE);
    free(name);
    if (f == NULL)
        return;
    ok = readbinfile(f, &bytes, &size);
    fclose(f);
    if (!ok || bytes == NULL || size <= 0) {
        xfree(bytes);
        return;
    }
    tfm_tree = avl_create(comp_fm_entry_tfm, NULL, &avl_xallocator);
    encname_tree = avl_create(comp_string_entry, NULL, &avl_xallocator);
    fm_buffer = bytes;
    fm_size = size;
    fm_curbyte = 0;
    tf_map_ahead = 1;
    tf_map_warned = 0;
    tf_map_lines = 0;
    while (!fm_eof()) {
        fm_scan_line();
        tf_map_lines++;
    }
    tf_map_ahead = 0;
    if (tf_map_warned) {
        avl_destroy(tfm_tree, destroy_fm_entry_tfm);
        avl_destroy(encname_tree, tf_map_free_string);
        xfree(bytes);
    } else {
        tf_map_tfm = tfm_tree;
        tf_map_enc = encname_tree;
        tf_map_bytes = bytes;
        tf_map_size = size;
    }
    tfm_tree = keep_tfm;
    encname_tree = keep_enc;
    fm_buffer = keep_buffer;
    fm_size = keep_size;
    fm_curbyte = keep_curbyte;
}

static int tf_map_take(void)
{
    if (tf_map_tfm == NULL || !tf_on(TF_MODE_PREVIEW))
        return 0;
    if (mitem->type != MAPFILE || mitem->mode != FM_DUPIGNORE)
        return 0;
    if (tfm_tree == NULL || tfm_tree->avl_count != 0 || encname_tree == NULL || encname_tree->avl_count != 0)
        return 0;
    if (fm_curbyte != 0 || fm_size != tf_map_size || fm_buffer == NULL
        || memcmp(fm_buffer, tf_map_bytes, (size_t) fm_size) != 0)
        return 0;
    avl_destroy(tfm_tree, NULL);
    avl_destroy(encname_tree, NULL);
    tfm_tree = tf_map_tfm;
    encname_tree = tf_map_enc;
    tf_map_tfm = NULL;
    tf_map_enc = NULL;
    xfree(tf_map_bytes);
    tf_map_size = 0;
    /*tex Where the loop leaves the read and the count. */
    fm_curbyte = fm_size + 1;
    mitem->lineno += tf_map_lines;
    return 1;
}
''')

# ---------------------------------------------------------------- mainbody.c

insert_after('luatexdir/tex/mainbody.c', '#include "tf_luatex.h"   /* TeXforge 0001 */', '''
extern void tf_map_prepare(void);   /* TeXforge 0022 */''')

edit('luatexdir/tex/mainbody.c', '''
    synctexinitcommand();
    /*tex Come to life. */
    if (tf_on(TF_MODE_SLICED)) {''', '''
    synctexinitcommand();
    if (tf_on(TF_MODE_PREVIEW))   /* TeXforge 0022: the default map file, parsed before any checkpoint */
        tf_map_prepare();
    /*tex Come to life. */
    if (tf_on(TF_MODE_SLICED)) {''')
