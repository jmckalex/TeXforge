"""0004 -- TeX source read through the host, one line at a time (docs/04-engine-abi.md §4.1), XeTeX.

What: with TF_MODE_LINES,
  * open_input tells the host, just before it opens a file found in the
    kpse_tex_format search (\\input files, the job's main file, \\openin
    streams), that this open is of TeX source (tf_open_hint), as in pdfTeX;
  * XeTeX's own input_line (XeTeX_ext.c, which replaces texmfmp.c's) takes
    the bytes of a line of such a stream from the import tf_read_line(), which
    returns exactly one line without its terminator and reads nothing beyond
    it, and decodes them with the stock code: the line's bytes, then a line
    feed, are what the stock code's GETC returns (and UNGETC takes back) for
    that one call, so UTF-8 decoding, the ICU mapping of \\XeTeXinputencoding,
    normalisation, the "Unable to read an entire line" overflow and the
    trimming of trailing blanks are XeTeX's own.  A line longer than the
    buffer (4 bytes for each character buf_size holds) can only overflow it,
    so it is the same fatal error at once;
  * u_open_in's sniffing of the encoding form (a byte-order mark, or a zero
    byte in the first two, which marks UTF-16) reads the first line through
    tf_read_line instead of the first bytes through stdio.  The line is kept,
    without a UTF-8 byte-order mark, for the first input_line of that file,
    or dropped when the file is closed first (u_close_inout).  The bytes the
    stock code looks at are the line's, a line's end reading as a line feed
    and the end of the file as EOF; the one case that cannot be decided from
    the first line (an empty first line, then a zero byte) is taken as UTF-8.
    A UTF-16 file cannot be split into lines by bytes: it is read through
    stdio from the start as before (the host then records the whole file as
    read), and so is a stream the host does not read by lines (-3), the
    terminal, and any stream while the mode is off.

Why: as in pdfTeX, musl's FILE reads ahead, so through stdio the host cannot
tell how much of a file the engine has consumed; with one line per call it
knows the frontier of every input file exactly.  XeTeX also reads the first
bytes of every file it opens to sniff the encoding; through stdio that read
would make the host record the whole file as read (docs/05 §4), so every edit
anywhere in a file would invalidate the run from where it was opened.

The table of opened files and their first lines is static, and the lines are
on the heap: all in linear memory, so a checkpoint keeps them.
"""

# ---- openclose.c: the open hint, as in pdfTeX's 0004 ----
insert_after('lib/openclose.c', '#include "lib.h"', '''
#include "tf_abi.h"   /* TeXforge 0004 */
''')

edit('lib/openclose.c', '''
#endif
                *f_ptr = xfopen (fname, fopen_mode);''', '''
#endif
                {   /* TeXforge 0004: say whether this open is of TeX source */
                    tf_open_hint (TF_ON (TF_MODE_LINES) && filefmt == kpse_tex_format);
                    *f_ptr = xfopen (fname, fopen_mode);
                    tf_open_hint (0);
                }''')

# texmfmp.c's own input_line is not compiled for XeTeX; 0005, 0015 and 0016 use the header there.
insert_after('lib/texmfmp.c', '#include <texmfmp-help.h>', '''
#include "tf_abi.h"   /* TeXforge 0004, 0005 */
''')

# ---- XeTeX_ext.c: GETC and UNGETC that can read a line the host gave ----
insert_after('xetexdir/XeTeX_ext.c', '''
#define GETC(f)      getc_unlocked(f)
#define UNGETC(c,f)  ungetc(c,f)
#endif''', r'''

/* ---- TeXforge 0004: TeX source read one line at a time through the host ---- */
#include "tf_abi.h"
static int tf_getc_stock(FILE *f) { return GETC(f); }
static int tf_ungetc_stock(int c, FILE *f) { return UNGETC(c, f); }

/* While input_line decodes a line the host gave: the stream, the line's bytes (a line feed
 * follows them), and the next position. */
static FILE *tf_ls_file;
static const unsigned char *tf_ls_buf;
static int tf_ls_len, tf_ls_pos;

static int tf_getc(FILE *f)
{
    if (f != NULL && f == tf_ls_file) {
        if (tf_ls_pos < tf_ls_len) return tf_ls_buf[tf_ls_pos++];
        if (tf_ls_pos++ == tf_ls_len) return '\n';
        return EOF;
    }
    return tf_getc_stock(f);
}

static int tf_ungetc(int c, FILE *f)
{
    if (f != NULL && f == tf_ls_file) {
        if (c != EOF && tf_ls_pos > 0) tf_ls_pos--;
        return c;
    }
    return tf_ungetc_stock(c, f);
}

#undef GETC
#undef UNGETC
#define GETC(f)      tf_getc(f)
#define UNGETC(c,f)  tf_ungetc(c,f)
''')

# The stock input_line becomes the decoder; the input_line appended below gets the line first.
edit('xetexdir/XeTeX_ext.c', '''
int
input_line(UFILE* f)
{
static char* byteBuffer = NULL;''', '''
static int
tf_input_line_stock(UFILE* f)   /* TeXforge 0004: XeTeX's input_line, unchanged */
{
static char* byteBuffer = NULL;''')

# u_open_in: sniff the encoding form from the first line the host gives.
edit('xetexdir/XeTeX_ext.c', '''
    rval = open_input (&((*f)->f), filefmt, fopen_mode);
    if (rval) {
        int B1, B2;
        if (mode == AUTO) {''', '''
    rval = open_input (&((*f)->f), filefmt, fopen_mode);
    if (rval) {
        int B1, B2;
        if (mode == AUTO && tf_ls_sniff (*f, &mode)) {   /* TeXforge 0004 */
            setinputfileencoding(*f, mode, encodingData);
            return rval;
        }
        if (mode == AUTO) {''')

insert_after('xetexdir/XeTeX_ext.c', '''
void
u_close_inout(unicodefile* f)
{
    if (f != 0) {''', '''
        tf_ls_forget (*f);   /* TeXforge 0004 */''')

# Declarations used by u_open_in and u_close_inout, which come before the definitions.
insert_before('xetexdir/XeTeX_ext.c', '''
int
u_open_in(unicodefile* f, integer filefmt, const_string fopen_mode, integer mode, integer encodingData)
{''', '''
static int tf_ls_sniff (UFILE *u, integer *mode);   /* TeXforge 0004 */
static void tf_ls_forget (UFILE *u);
''')

append('xetexdir/XeTeX_ext.c', r'''
/* ---- TeXforge 0004: the line source ---- */

/* The byte buffer for one line: 4 bytes for each character buf_size holds, and a little more.
 * A line the host cannot fit here has more characters than the buffer, in any encoding. */
static unsigned char *tf_ls_line;
static int tf_ls_cap;

static void tf_ls_ensure(void)
{
    if (tf_ls_line == NULL) {
        tf_ls_cap = 4 * (int) bufsize + 16;
        tf_ls_line = (unsigned char *) xmalloc((size_t) tf_ls_cap);
    }
}

/* Files opened in TF_MODE_LINES whose first line was read to sniff the encoding form and not yet
 * read by input_line (state 1: n bytes, or -1 for an empty file, -2 for a line too long), and
 * UTF-16 files, read through stdio (state 3). */
#define TF_LS_MAX 64
static struct { UFILE *u; int state; int n; unsigned char *bytes; } tf_ls_tab[TF_LS_MAX];

static int tf_ls_find(UFILE *u)
{
    int k;
    for (k = 0; k < TF_LS_MAX; k++)
        if (tf_ls_tab[k].u == u && u != NULL) return k;
    return -1;
}

static void tf_ls_forget(UFILE *u)
{
    int k = tf_ls_find(u);
    if (k < 0) return;
    free(tf_ls_tab[k].bytes);
    tf_ls_tab[k].u = NULL;
    tf_ls_tab[k].bytes = NULL;
    tf_ls_tab[k].state = 0;
}

/* u_open_in, mode AUTO: read the first line from the host and decide the encoding form from it as
 * the stock code decides it from the first two (or three) bytes.  0: not a line stream, sniff as
 * before. */
static int tf_ls_sniff(UFILE *u, integer *mode)
{
    int k, n, B1, B2, B3;
    if (!TF_ON(TF_MODE_LINES) || u->f == NULL || fileno(u->f) <= 2) return 0;
    for (k = 0; k < TF_LS_MAX && tf_ls_tab[k].u != NULL; k++) ;
    if (k == TF_LS_MAX) return 0;   /* no room: sniffed through stdio, the host sees a whole read */
    tf_ls_ensure();
    n = tf_read_line(fileno(u->f), tf_ls_line, tf_ls_cap);
    if (n == -3) return 0;
    B1 = n > 0 ? tf_ls_line[0] : n == 0 ? '\n' : EOF;
    B2 = n > 1 ? tf_ls_line[1] : n == 1 ? '\n' : EOF;   /* n == 0: the next line's first byte, taken as not 0 */
    B3 = n > 2 ? tf_ls_line[2] : n == 2 ? '\n' : EOF;
    if (n == -2) B1 = B2 = B3 = EOF;   /* nothing to look at; the first input_line overflows, as stock XeTeX does */
    tf_ls_tab[k].u = u;
    {   /* the stock decisions, in the stock order */
        int utf16 = 0, mark = 0;
        if (B1 == 0xfe && B2 == 0xff) { utf16 = UTF16BE; mark = 2; }
        else if (B2 == 0xfe && B1 == 0xff) { utf16 = UTF16LE; mark = 2; }
        else if (B1 == 0 && B2 != 0) utf16 = UTF16BE;
        else if (B2 == 0 && B1 != 0) utf16 = UTF16LE;
        if (utf16) {   /* read through stdio from the start, past the byte-order mark if there is one */
            *mode = utf16;
            tf_ls_tab[k].state = 3;
            tf_ls_tab[k].n = 0;
            tf_ls_tab[k].bytes = NULL;
            fseek(u->f, mark, SEEK_SET);
            return 1;
        }
    }
    *mode = UTF8;
    tf_ls_tab[k].state = 1;
    {
        int skip = (B1 == 0xef && B2 == 0xbb && B3 == 0xbf) ? 3 : 0;   /* a UTF-8 byte-order mark */
        tf_ls_tab[k].n = n >= 0 ? n - skip : n;
        tf_ls_tab[k].bytes = n > skip ? (unsigned char *) xmalloc((size_t) (n - skip)) : NULL;
        if (n > skip) memcpy(tf_ls_tab[k].bytes, tf_ls_line + skip, (size_t) (n - skip));
    }
    return 1;
}

/* input_line: the next line of a stream the host reads by lines, decoded by the stock code. */
int
input_line(UFILE* f)
{
    int k, n, r;
    if (!TF_ON(TF_MODE_LINES) || f->f == NULL || fileno(f->f) <= 2)
        return tf_input_line_stock(f);
    k = tf_ls_find(f);
    if (k >= 0 && tf_ls_tab[k].state == 3)
        return tf_input_line_stock(f);
    tf_ls_ensure();
    if (k >= 0) {   /* the first line, read when the file was opened */
        n = tf_ls_tab[k].n;
        if (n > 0) memcpy(tf_ls_line, tf_ls_tab[k].bytes, (size_t) n);
        tf_ls_forget(f);
    } else
        n = tf_read_line(fileno(f->f), tf_ls_line, tf_ls_cap);
    if (n == -3)
        return tf_input_line_stock(f);
    last = first;
    if (n == -1)
        return false;
    if (n == -2)
        buffer_overflow();
    tf_ls_file = f->f;
    tf_ls_buf = tf_ls_line;
    tf_ls_len = n;
    tf_ls_pos = 0;
    r = tf_input_line_stock(f);
    tf_ls_file = NULL;
    return r;
}
''')
