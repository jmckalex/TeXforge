"""0004 -- TeX source read through the host, one line at a time, LuaTeX (docs/04-engine-abi.md §4.1).

What: with TF_MODE_LINES,
  * luatex_open_input tells the host, just before it opens a file found in
    the kpse_tex_format search (\\input files, the job's main file, \\openin
    streams), that this open is of TeX source (tf_open_hint);
  * input_line (luatex.c) reads such a stream through the import
    tf_read_line(), which returns exactly one line without its terminator
    (LF, CRLF or CR, as input_line itself accepts them) and reads nothing
    beyond it.  Everything input_line does afterwards is unchanged: trailing
    spaces are removed.  A line longer than the buffer is the engine's own
    "Unable to read an entire line" error.  Streams the host does not read by
    lines (tf_read_line returns -3), and the terminal, are read with getc as
    before.

As pdfTeX's 0004; LuaTeX has its own copies of both functions (docs/04 §9's
table said texfileio.c for both; input_line is in luatex.c).

Files read through LuaTeX's open_read_file callback are read by Lua, not by
input_line, and are not line streams; Lua's own files (require, dofile,
io.open) are opened without the hint.
"""

insert_after('luatexdir/tex/texfileio.c', '#include <kpathsea/absolute.h>', '''
#include "tf_luatex.h"   /* TeXforge 0004 */
''')

edit('luatexdir/tex/texfileio.c', '''
        /*tex This fopen is not allowed to fail. */
        *f_ptr = xfopen(fname, fopen_mode);''', '''
        /*tex This fopen is not allowed to fail. */
        tf_open_hint(tf_on(TF_MODE_LINES) && filefmt == kpse_tex_format);   /* TeXforge 0004 */
        *f_ptr = xfopen(fname, fopen_mode);
        tf_open_hint(0);''')

insert_after('luatexdir/luatex.c', '#include "lua/luatex-api.h"', '''
#include "tf_luatex.h"   /* TeXforge 0004, 0005 */
''')

edit('luatexdir/luatex.c', '''
    last = first;
    while (last < buf_size && (i = getc(f)) != EOF && i != '\\n' && i != '\\r')
        buffer[last++] = (packed_ASCII_code) i;''', '''
    last = first;
    /* TeXforge 0004: TeX source comes from the host one line at a time, with nothing read ahead. */
    if (tf_on(TF_MODE_LINES) && fileno(f) > 2) {
        int cap = (int) buf_size - (int) first - 1;
        int n = tf_read_line(fileno(f), (unsigned char *) &buffer[first], cap < 0 ? 0 : cap);
        if (n == -1)
            return false;
        if (n >= 0) {
            last = first + n;
            i = '\\n';
        } else if (n == -2) {
            last = buf_size;
            i = 0;   /* neither EOF nor a terminator: "Unable to read an entire line" below */
        }            /* -3: not a line stream; i is still EOF and the loop below reads it */
    }
    if (i == EOF)
    while (last < buf_size && (i = getc(f)) != EOF && i != '\\n' && i != '\\r')
        buffer[last++] = (packed_ASCII_code) i;''')
