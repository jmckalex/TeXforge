"""0006 -- Errors reported through tf_diag, LuaMetaTeX (docs/04-engine-abi.md §8).

What: with TF_MODE_DIAG, as LuaTeX's 0006 for errors:
  * everything printed from the start of an error message
    (tex_aux_start_error: "! ", or the string ConTeXt's show_error_message
    callback would get) to the handling of the error is captured; the handling
    (tex_aux_do_handle_error_type) then calls the import tf_diag() with that
    message, the help text, and the descriptor and current line of the
    innermost input level that is a file read from the host by lines (0002's
    tf_in_fd; -1 for any other file).  The kind is TF_DIAG_FATAL for
    succumb_error_type (fatal_error, overflow, confusion), which ends the job,
    TF_DIAG_ERROR otherwise; warning_error_type is not reported;
  * tex_normal_error ("! error (t): p", which exits) is reported as
    TF_DIAG_FATAL just before it exits;
  * a Lua error (tex_normal_warning with "lua": an error in \\directlua, a
    Lua function call or a callback) is reported as TF_DIAG_ERROR with Lua's
    message, before ConTeXt's intercept_lua_error callback runs (without the
    callback it goes through tex_handle_error and is captured as above).

LuaMetaTeX prints through tex_print_char and tex_print_str, and through
tex_append_string for a pool string into the new-string selector, so the
capture hooks those three.  It changes nothing printed and none of TeX's
state.

Box warnings are not reported: ConTeXt sets the hpack_quality and
vpack_quality callbacks (typo-bld.lmt), so LuaMetaTeX prints no box report of
its own.
"""

insert_after('source/tex/texerrors.c', '# include "luametatex.h"', '''
# include "tf_luametatex.h"   /* TeXforge 0006 */
''')

edit('source/tex/texerrors.c', '''
    } else {
        tex_print_nlp();
        tex_print_str("! ");
    }
}''', '''
    } else {
        tex_print_nlp();
        tex_print_str("! ");
    }
    tf_cap_begin(TF_DIAG_ERROR);   /* TeXforge 0006: the message starts here */
}''')

insert_after('source/tex/texerrors.c', '''
static void tex_aux_do_handle_error_type(
    int type
) {''', '''
    if (tf_cap_on) {   /* TeXforge 0006: the message is what was printed since tex_aux_start_error */
        if (type == warning_error_type)
            tf_cap_on = 0;
        else
            tf_diag_captured(type == succumb_error_type ? TF_DIAG_FATAL : TF_DIAG_ERROR, lmt_error_state.help_text);
    }''')

edit('source/tex/texerrors.c', '''
    tex_aux_start_error();
    tex_print_str(message);
    if (tex_aux_error_callback_set()) {''', '''
    tex_aux_start_error();
    tex_print_str(message);
    tf_cap_on = 0;   /* TeXforge 0006: a message, not an error */
    if (tex_aux_error_callback_set()) {''')

edit('source/tex/texerrors.c', '''
        lmt_error_state.history = fatal_error_stop;
        tex_print_str("\\n");
    }
    return tex_aux_final_exit(EXIT_FAILURE);''', '''
        lmt_error_state.history = fatal_error_stop;
        tex_print_str("\\n");
        tf_diag_message(TF_DIAG_FATAL, p, t);   /* TeXforge 0006 */
    }
    return tex_aux_final_exit(EXIT_FAILURE);''')

edit('source/tex/texerrors.c', '''
        if (lmt_lua_state.lua_instance && callback_id) {
            (void) lmt_run_callback(lmt_lua_state.lua_instance, callback_id, "->");''', '''
        if (lmt_lua_state.lua_instance && callback_id) {
            tf_diag_message(TF_DIAG_ERROR, p ? p : "unspecified lua error", 0);   /* TeXforge 0006 */
            (void) lmt_run_callback(lmt_lua_state.lua_instance, callback_id, "->");''')

insert_after('source/tex/texprinting.c', '# include "luametatex.h"', '''
# include "tf_luametatex.h"   /* TeXforge 0006 */
''')

insert_after('source/tex/texprinting.c', '''
void tex_print_char(int s)
{''', '''
    if (tf_cap_on)   /* TeXforge 0006 */
        tf_cap_char(s);''')

insert_after('source/tex/texprinting.c', '''
void tex_print_str(const char *s)
{''', '''
    if (tf_cap_on)   /* TeXforge 0006 */
        tf_cap_str(s);''')

edit('source/tex/texprinting.c', '''
    } else if (lmt_print_state.selector == new_string_selector_code) {
        tex_append_string(str_string(s), (unsigned) str_length(s));''', '''
    } else if (lmt_print_state.selector == new_string_selector_code) {
        if (tf_cap_on)   /* TeXforge 0006 */
            tf_cap_mem((const char *) str_string(s), (int) str_length(s));
        tex_append_string(str_string(s), (unsigned) str_length(s));''')
