"""0004 -- TeX source read through the host, one line at a time (docs/04-engine-abi.md §4.1).

What: with TF_MODE_LINES,
  * open_input tells the host, just before it opens a file found in the
    kpse_tex_format search (\\input files, the job's main file, \\openin
    streams), that this open is of TeX source (tf_open_hint);
  * input_line reads such a stream through the import tf_read_line(), which
    returns exactly one line without its terminator (LF, CRLF or CR, as
    input_line itself accepts them) and reads nothing beyond it.  Everything
    input_line does afterwards is unchanged: trailing spaces are removed and
    xord applied.  A line longer than the buffer is the engine's own
    "Unable to read an entire line" error.  Streams the host does not read by
    lines (tf_read_line returns -3), and the terminal, are read with getc as
    before.

Why: musl's FILE reads ahead a kilobyte, so through stdio the host cannot
tell how much of a file the engine has consumed.  With one line per call it
knows the frontier of every input file exactly, which is what makes a
checkpoint valid for an edit beyond it (docs/05 §4).
"""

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

insert_after('lib/texmfmp.c', '#include <texmfmp-help.h>', '''
#include "tf_abi.h"   /* TeXforge 0004, 0005 */
''')

edit('lib/texmfmp.c', '''
  last = first;
  do {
    errno = 0; /* otherwise EINTR might wrongly persist */''', '''
  last = first;
  /* TeXforge 0004: TeX source comes from the host one line at a time, with nothing read ahead. */
  if (TF_ON (TF_MODE_LINES) && fileno (f) > 2) {
    int cap = (int) bufsize - (int) first - 1;
    int n = tf_read_line (fileno (f), (unsigned char *) &buffer[first], cap < 0 ? 0 : cap);
    if (n == -1)
      return false;
    if (n >= 0) {
      last = first + n;
      i = '\\n';
    } else if (n == -2) {
      last = bufsize;
      i = 0;   /* neither EOF nor a terminator: "Unable to read an entire line" below */
    }          /* -3: not a line stream; i is still EOF and the loop below reads it */
  }
  if (i == EOF)
  do {
    errno = 0; /* otherwise EINTR might wrongly persist */''')
