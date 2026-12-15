"""0006 -- Errors and box warnings reported through tf_diag, LuaTeX (docs/04-engine-abi.md §8).

What: with TF_MODE_DIAG, as pdfTeX's 0006:
  * everything printed between print_err's "! " (or, with -file-line-error,
    its "file:line: ") and the call of error() is captured; error() then calls
    the import tf_diag() with that message, the help text (the help lines, or
    the \\errhelp token list as give_err_help prints it), and the innermost real
    input file's descriptor and line.  The kind is TF_DIAG_FATAL when error()
    is called from fatal_error, overflow or confusion, which end the job, and
    TF_DIAG_ERROR otherwise;
  * normal_error (LuaTeX's "! error: (t): p" from the back end, the font
    loaders and the Lua libraries, which exits without error()) is reported as
    TF_DIAG_FATAL just before it exits;
  * the overfull, underfull, tight and loose box reports of hpack and vpack
    are captured from their first word to the end of "... at lines a--b" and
    reported with the kind (loose counts as underfull, tight as overfull), the
    file, and the line range.  With an hpack_quality or vpack_quality callback
    set, LuaTeX prints no report and there is nothing to capture.

LuaTeX prints through two routines, print_char and tprint (which writes C
strings to the terminal and log itself), so the capture hooks both.  It does
not change what is printed or any of TeX's state: the \\errhelp text is
produced with the selector at no_print and `tally` saved and restored.

Lua errors (in \\directlua, \\latelua, callbacks) do not go through print_err:
luatex_error calls normal_warning("lua", message), which prints Lua's message
and traceback, sets the help "The lua interpreter ran into a problem ..." and
calls error().  The capture starts there too, so they are reported as errors
with Lua's message and traceback as the message (or, with a
show_lua_error_hook callback, what the callback prints).  tex.error goes
through print_err and is reported like any TeX error.
"""

insert_after('luatexdir/tex/errors.c', '#include "ptexlib.h"', '''
#include "tf_luatex.h"   /* TeXforge 0006 */
static int tf_fatal_pending;
static void tf_diag_error(int kind);
''')

edit('luatexdir/tex/errors.c', '''
    if (filelineerrorstylep) {
        print_file_line();
    } else {
        tprint_nl("! ");
    }
    tprint(s);
    if (callback_id <= 0) {''', '''
    if (filelineerrorstylep) {
        print_file_line();
    } else {
        tprint_nl("! ");
    }
    tf_cap_begin(TF_DIAG_ERROR);   /* TeXforge 0006 */
    tprint(s);
    if (callback_id <= 0) {''')

insert_after('luatexdir/tex/errors.c', '''
    int s1, s2, s3, s4;
    int i;''', '''
    if (tf_cap_on)   /* TeXforge 0006 */
        tf_diag_error(tf_fatal_pending ? TF_DIAG_FATAL : TF_DIAG_ERROR);''')

for head in ['void fatal_error(const char *s)\n{',
             'void overflow(const char *s, unsigned int n)\n{',
             'void confusion(const char *s)\n{                               /* consistency check violated; |s| tells where */']:
    insert_after('luatexdir/tex/errors.c', head, '''
    tf_fatal_pending = 1;   /* TeXforge 0006: the error() that follows ends the job */''')

edit('luatexdir/tex/errors.c', '''
        report_id = callback_defined(show_lua_error_hook_callback);
        if (report_id == 0) {
	    if (p != NULL)
	      tprint(p);''', '''
        report_id = callback_defined(show_lua_error_hook_callback);
        tf_cap_begin(TF_DIAG_ERROR);   /* TeXforge 0006: a Lua error; error() below reports it */
        if (report_id == 0) {
	    if (p != NULL)
	      tprint(p);''')

edit('luatexdir/tex/errors.c', '''
    if (filelineerrorstylep) {
        print_file_line();
    } else {
        tprint_nl("! ");
    }
    tprint("error: ");''', '''
    if (filelineerrorstylep) {
        print_file_line();
    } else {
        tprint_nl("! ");
    }
    tf_cap_begin(TF_DIAG_FATAL);   /* TeXforge 0006 */
    tprint("error: ");''')

edit('luatexdir/tex/errors.c', '''
    if (p != NULL)
        tprint(p);
    history = fatal_error_stop;
    wrapup_backend();
    exit(EXIT_FAILURE);''', '''
    if (p != NULL)
        tprint(p);
    if (tf_cap_on)   /* TeXforge 0006 */
        tf_diag_error(TF_DIAG_FATAL);
    history = fatal_error_stop;
    wrapup_backend();
    exit(EXIT_FAILURE);''')

append('luatexdir/tex/errors.c', r'''
/* ---- TeXforge 0006: diagnostics ---- */
#define TF_CAP_SIZE 4096
int tf_cap_on;
static char tf_cap[TF_CAP_SIZE];
static int tf_cap_len;
static int tf_cap_kind;
static char tf_msg[TF_CAP_SIZE];
static char tf_help[TF_CAP_SIZE];

void tf_cap_char(int c)
{
    if (tf_cap_len < TF_CAP_SIZE)
        tf_cap[tf_cap_len++] = (char) c;
}

void tf_cap_str(const char *s)
{
    while (*s && tf_cap_len < TF_CAP_SIZE)
        tf_cap[tf_cap_len++] = *s++;
}

void tf_cap_begin(int kind)
{
    if (!tf_on(TF_MODE_DIAG))
        return;
    tf_cap_on = 1;
    tf_cap_len = 0;
    tf_cap_kind = kind;
}

/* The descriptor and current line of the input level `in`, which is a real file. */
static void tf_file_of(in_state_record *in, int *fd, int *ln)
{
    int idx = in->index_field;
    *fd = (input_file_callback_id[idx] == 0 && input_file[idx] != NULL) ? fileno(input_file[idx]) : -1;
    *ln = (idx == in_open) ? line : line_stack[idx + 1];
}

/* The innermost input level that is a real file: its descriptor and current line. */
static void tf_innermost_file(int *fd, int *ln)
{
    int k;
    if (istate != token_list && iname > 21) {
        tf_file_of(&cur_input, fd, ln);
        return;
    }
    for (k = input_ptr - 1; k >= 0; k--) {
        if (input_stack[k].state_field != token_list && input_stack[k].name_field > 21) {
            tf_file_of(&input_stack[k], fd, ln);
            return;
        }
    }
    *fd = -1;
    *ln = 0;
}

/* Called at the start of error() (and in normal_error before it exits): the message is what was
   printed since print_err. */
static void tf_diag_error(int kind)
{
    int msglen = tf_cap_len, hlen = 0, fd, ln, k;
    tf_fatal_pending = 0;
    tf_cap_on = 0;
    memcpy(tf_msg, tf_cap, (size_t) msglen);
    if (kind == TF_DIAG_FATAL && tf_cap_kind == TF_DIAG_FATAL) {
        /* normal_error: no help */
    } else if (use_err_help) {
        int oldselector = selector;
        int oldtally = tally;
        selector = no_print;
        tf_cap_on = 1;
        tf_cap_len = 0;
        give_err_help();
        tf_cap_on = 0;
        selector = oldselector;
        tally = oldtally;
        hlen = tf_cap_len;
        memcpy(tf_help, tf_cap, (size_t) hlen);
    } else {
        for (k = 0; k < 7 && help_line[k] != NULL; k++) {
            const char *s = help_line[k];
            if (k > 0 && hlen < TF_CAP_SIZE)
                tf_help[hlen++] = '\n';
            while (*s && hlen < TF_CAP_SIZE)
                tf_help[hlen++] = *s++;
        }
    }
    tf_innermost_file(&fd, &ln);
    tf_diag(kind, tf_msg, msglen, fd, ln, ln, tf_help, hlen);
}

/* Called where hpack and vpack finish the first line of a box report. */
void tf_diag_box(int packline, int lastline)
{
    int fd, ln, from;
    if (!tf_cap_on || tf_cap_kind < TF_DIAG_OVERFULL_HBOX)
        return;
    tf_cap_on = 0;
    tf_innermost_file(&fd, &ln);
    from = packline != 0 ? abs(packline) : lastline;
    if (output_active)   /* "has occurred while \output is active": no line range */
        from = lastline = 0;
    tf_diag(tf_cap_kind, tf_cap, tf_cap_len, fd, from, lastline, (const char *) 0, 0);
}
''')

# --- printing.c: the capture hooks ---

insert_after('luatexdir/tex/printing.c', '#include "lua/luatex-api.h"', '''
#include "tf_luatex.h"   /* TeXforge 0006 */
''')

insert_after('luatexdir/tex/printing.c', '''
void print_char(int s)
{''', '''
    if (tf_cap_on && s >= 0 && s <= 255)   /* TeXforge 0006 */
        tf_cap_char(s);''')

insert_after('luatexdir/tex/printing.c', '''
void tprint(const char *sss)
{
    char *buffer = NULL;
    int i = 0;
    int newlinechar = (lua_only == 1) ? 10 : new_line_char_par;
    int dolog = 0;
    int doterm = 0;''', '''
    if (tf_cap_on)   /* TeXforge 0006 */
        tf_cap_str(sss);''')

# --- packaging.c: box reports ---

insert_after('luatexdir/tex/packaging.c', '#include "ptexlib.h"', '''
#include "tf_luatex.h"   /* TeXforge 0006 */
''')

for box, sub in [('hbox', 'HBOX'), ('vbox', 'VBOX')]:
    edit('luatexdir/tex/packaging.c', r'''
                        print_ln();
                        if (last_badness > 100) {
                            tprint_nl("Underfull \\%s (badness ");''' % box, r'''
                        print_ln();
                        tf_cap_begin(TF_DIAG_UNDERFULL_%s);   /* TeXforge 0006 */
                        if (last_badness > 100) {
                            tprint_nl("Underfull \\%s (badness ");''' % (sub, box))
    edit('luatexdir/tex/packaging.c', r'''
                        print_ln();
                        tprint_nl("Tight \\%s (badness ");''' % box, r'''
                        print_ln();
                        tf_cap_begin(TF_DIAG_OVERFULL_%s);   /* TeXforge 0006 */
                        tprint_nl("Tight \\%s (badness ");''' % (sub, box))

edit('luatexdir/tex/packaging.c', r'''
                    print_ln();
                    tprint_nl("Overfull \\hbox (");''', r'''
                    print_ln();
                    tf_cap_begin(TF_DIAG_OVERFULL_HBOX);   /* TeXforge 0006 */
                    tprint_nl("Overfull \\hbox (");''')
edit('luatexdir/tex/packaging.c', r'''
                    print_ln();
                    tprint_nl("Overfull \\vbox (");''', r'''
                    print_ln();
                    tf_cap_begin(TF_DIAG_OVERFULL_VBOX);   /* TeXforge 0006 */
                    tprint_nl("Overfull \\vbox (");''')

edit('luatexdir/tex/packaging.c', '''
        print_int(line);
    }

    print_ln();
    font_in_short_display = null_font;''', '''
        print_int(line);
    }
    tf_diag_box(pack_begin_line, line);   /* TeXforge 0006 */

    print_ln();
    font_in_short_display = null_font;''')

edit('luatexdir/tex/packaging.c', '''
        print_int(line);
        print_ln();
    }
    begin_diagnostic();''', '''
        print_int(line);
        print_ln();
    }
    tf_diag_box(pack_begin_line, line);   /* TeXforge 0006 */
    begin_diagnostic();''')
