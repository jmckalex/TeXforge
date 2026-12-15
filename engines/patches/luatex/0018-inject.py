"""0018 -- Inject, LuaTeX: TeX source put at the front of the input of a paused engine (docs/04 §2.5).

What: the export tf_inject(text, len), as in pdfTeX's 0018.  While the engine is paused at a
quiescent point (main_control returned and tf_run has not been called since), it tokenises the
bytes under the fixed regime of engines/src/tf_inject.h, not the catcodes in force: UTF-8 is
decoded, a character from 0x80 up is a letter when iswalpha() (musl's Unicode table, the same in
every locale) says so and other otherwise.  Names are entered in the hash as get_next does with
no_new_control_sequence false: through id_lookup on their UTF-8 bytes, put in buffer[first..] as
\\ifcsname does (conditional.c), one character or many alike (LuaTeX has no single_base); active
characters through active_to_cs.  The list is pushed with begin_token_list(p, inserted), so that
the get_x_token at tf_resume reads it first; end_token_list frees it when it is used up.  Nothing
goes through Lua: no callback (process_input_buffer, token_filter) sees the text, and the
document's Lua state is not touched.

It refuses, changing nothing, when the engine is not paused or when the text is malformed
(braces that do not balance, bytes that are not UTF-8): the text is scanned once to check it and
only then a second time to build the list.

Why: as for pdfTeX: the changed \\newlabel and \\bibcite lines can be given to a paused engine.

Everything it changes is in linear memory (fixmem, the input stack, the hash and the string pool,
buffer above first, max_buf_stack; fixmem or buffer may be reallocated, as when TeX itself grows
them), so a checkpoint between tf_inject and the next tf_run is a checkpoint like any other.
"""

append('luatexdir/tex/maincontrol.c', r'''
/* ---- TeXforge 0018: inject (docs/04 section 2.5; engines/src/tf_inject.h) ---- */
#include <wctype.h>
static halfword tf_inj_head, tf_inj_tail;

static int tf_inj_token(halfword t)
{
    halfword p = get_avail();
    set_token_info(p, t);
    if (tf_inj_head == null)
        tf_inj_head = p;
    else
        set_token_link(tf_inj_tail, p);
    tf_inj_tail = p;
    return 0;
}

static int tf_inj_char(int cat, int c)
{
    return tf_inj_token(token_val(cat, c));
}

static int tf_inj_active(int c)
{
    return tf_inj_token(cs_token_flag + active_to_cs(c, true));
}

static int tf_inj_cs(const unsigned char *s, int len)
{
    halfword p;
    if (len == 0) {
        p = null_cs;
    } else {
        int k, nncs = no_new_control_sequence;
        if (first + len + 1 > max_buf_stack) {   /* as test_for_cs (conditional.c) */
            max_buf_stack = first + len + 1;
            check_buffer_overflow(max_buf_stack);
        }
        for (k = 0; k < len; k++)
            buffer[first + k] = (packed_ASCII_code) s[k];
        no_new_control_sequence = false;
        p = id_lookup(first, len);
        no_new_control_sequence = nncs;
    }
    return tf_inj_token(cs_token_flag + p);
}

#define TF_INJ_UTF8 1
#define TF_INJ_HIGH_CAT(c) (iswalpha((wint_t) (c)) ? letter_cmd : other_char_cmd)
#include "tf_inject.h"

/* Tokenise `len` bytes and put them at the front of the input of the paused engine.  TF_INJ_*. */
__attribute__((used)) int tf_inject(const unsigned char *src, int len)
{
    int r;
    if (!tf_on(TF_MODE_SLICED) || !tf_resume_pending || len < 0)
        return TF_INJ_NOT_PAUSED;
    r = tf_inj_scan(src, len, 0);
    if (r != TF_INJ_OK)
        return r;
    tf_inj_head = null;
    r = tf_inj_scan(src, len, 1);   /* the text passed the check: cannot fail */
    if (tf_inj_head != null)
        begin_token_list(tf_inj_head, inserted);
    return r;
}
''')
