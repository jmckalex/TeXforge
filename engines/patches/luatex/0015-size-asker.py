"""0015 -- Say who asked for a file's size, LuaTeX (docs/05-vfs-and-journal.md §5, level 1).

What: lfs.attributes(file, "size") describes the request to the host before
its stat(), with the import tf_size_asker (engines/src/tf_size_asker.h makes
the description; tf_abi.h has its format), as pdfTeX's getfilesize does
(pdftex/0015), with one line more: hashes of the bytecode of the Lua
functions one, two and three levels up (luatex-core.lua's wrapper of
lfs.attributes, expl3.lua's filesize, the function of \\tex_filesize:D), and
the name asked about taken from the first local of the function two levels
up (filesize's name).  main_control and local_control count the commands
they dispatch.  As in pdfTeX: no request while \\tracingmacros is positive,
and show_context and runaway (luatexdir/tex/inputstack.c: errors,
tex.show_context()) first have the engine stat again, in full, the files of
narrowed requests made since the last command.

Why: in LuaLaTeX, expl3's \\tex_filesize:D is a Lua function (expl3.lua):
kpse.find_file(name, "tex", true), then lfs.attributes(file, "size").  It is
what \\__file_full_name_aux:n calls, as in pdfTeX, and the same reasoning
holds: when the host recognises the caller, only the number of digits of the
size can matter to the run.
"""

# main_control and local_control (which tex.runtoks uses inside an expansion) count every command
# they dispatch.
edit('luatexdir/tex/maincontrol.c', '''
        /*tex run the command */
        (jump_table[(abs(mode) + cur_cmd)])();''', '''
        /*tex run the command */
        tf_size_commands++;   /* TeXforge 0015 */
        (jump_table[(abs(mode) + cur_cmd)])();''')
edit('luatexdir/tex/maincontrol.c', '''
        (jump_table[(abs(mode) + cur_cmd)])();
        if (local_level <= ll) {''', '''
        tf_size_commands++;   /* TeXforge 0015 */
        (jump_table[(abs(mode) + cur_cmd)])();
        if (local_level <= ll) {''')
insert_after('luatexdir/tex/maincontrol.c', 'static int tf_quiescent ( void ) ;', '''
extern int tf_size_commands;   /* TeXforge 0015: tf_size_asker.h */
''')

append('luatexdir/tex/expand.c', r'''
/* ---- TeXforge 0015: who asked for a file's size (docs/05-vfs-and-journal.md section 5) ---- */
#include "tf_luatex.h"

#define TF_SA_NULL               null
#define TF_SA_INFO(q)            token_info(q)
#define TF_SA_LINK(q)            token_link(q)
#define TF_SA_CS_FLAG            cs_token_flag
#define TF_SA_CMD(t)             token_cmd(t)
#define TF_SA_CHR(t)             token_chr(t)
#define TF_SA_MATCH              match_token
#define TF_SA_END_MATCH          end_match_token
#define TF_SA_PROTECTED          protected_token
#define TF_SA_EQ_TYPE(p)         eq_type(p)
#define TF_SA_EQUIV(p)           equiv(p)
#define TF_SA_IS_MACRO(type)     ((type) >= call_cmd && (type) <= long_outer_call_cmd)
#define TF_SA_MAX_CS             (eqtb_size + hash_extra)
#define TF_SA_RECORD             in_state_record
#define TF_SA_INPUT_PTR          input_ptr
#define TF_SA_LEVEL(l)           ((l) == input_ptr ? &cur_input : &input_stack[l])
#define TF_SA_IS_MACRO_FRAME(r)  ((r)->state_field == token_list && (r)->index_field == macro)
#define TF_SA_FRAME_START(r)     (r)->start_field
#define TF_SA_FRAME_NAME(r)      (r)->name_field
#define TF_SA_FRAME_PARAMS(r)    (r)->limit_field
#define TF_SA_PARAM_PTR          param_ptr
#define TF_SA_PARAM(k)           param_stack[k]
#define TF_SA_PUT_CHR(o, c)      tf_sa_put_utf8(o, c)
#define TF_SA_TRACING_MACROS     tracing_macros_par

/* As print_cs finds a name. Strings below STRING_OFFSET are single characters. */
static int tf_sa_name(int p, const unsigned char **s, int *l, int *c)
{
    str_number t;
    if (p < hash_base) { *c = p; return 1; }
    if (p >= undefined_control_sequence && (p <= eqtb_size || p > eqtb_size + hash_extra)) return 0;
    t = cs_text(p);
    if (t <= 0 || t >= str_ptr) return 0;
    if (t < STRING_OFFSET) { *c = 0x10000000 + t; return 1; }
    *s = (const unsigned char *) str_string(t);
    *l = (int) str_length(t);
    return 2;
}

static int tf_sa_lookup(const char *s, int l)
{
    boolean saved = no_new_control_sequence;
    pointer p;
    no_new_control_sequence = true;
    p = string_lookup(s, (size_t) l);
    no_new_control_sequence = saved;
    return p == undefined_control_sequence ? 0 : p;
}

#include "tf_size_asker.h"

static int tf_sa_dump_writer(lua_State *L, const void *p, size_t sz, void *ud)
{
    (void) L;
    *(tf_sa_hash *) ud = tf_sa_fnv(*(tf_sa_hash *) ud, p, (int) sz);
    return 0;
}

/* The Lua function `level` levels up from lfs.attributes: the hash of its bytecode without debug
 * information, 'c' for a C function, '-' if there is none. */
static void tf_sa_lua_level(lua_State *L, int level, char *into, int cap)
{
    lua_Debug ar;
    tf_sa_hash h = TF_SA_BASIS;
    if (!lua_getstack(L, level, &ar)) { snprintf(into, cap, "-"); return; }
    lua_getinfo(L, "f", &ar);
    if (lua_iscfunction(L, -1) || lua_dump(L, tf_sa_dump_writer, &h, 1) != 0) snprintf(into, cap, "c");
    else snprintf(into, cap, "%016llx", h);
    lua_pop(L, 1);
}

/* lfs.attributes(file, "size"), file at index 1 of L. With kpathsea, luatex-core.lua wraps
 * lfs.attributes (luatex_lfs_attributes, which checks the name and calls the original), so the
 * Lua functions above this one are that wrapper, expl3.lua's filesize(name) and the function of
 * \tex_filesize:D that calls it: their hashes go in the description, and the name asked about is
 * the first local two levels up (filesize's name), if it is a string. The host narrows only if all
 * three hashes are the known ones. */
int tf_size_asker_lua(lua_State *L)
{
    lua_Debug ar;
    char h1[20], h2[20], h3[20], line[80];
    const char *asked = "";
    size_t alen = 0;
    int pushed = 0, verdict;
    const char *found = lua_tostring(L, 1);
    if (found == NULL) return 0;
    tf_sa_lua_level(L, 1, h1, sizeof h1);
    tf_sa_lua_level(L, 2, h2, sizeof h2);
    tf_sa_lua_level(L, 3, h3, sizeof h3);
    snprintf(line, sizeof line, "lua %s %s %s", h1, h2, h3);
    if (lua_getstack(L, 2, &ar) && lua_getlocal(L, &ar, 1) != NULL) {
        pushed = 1;
        if (lua_type(L, -1) == LUA_TSTRING) asked = lua_tolstring(L, -1, &alen);
    }
    verdict = tf_sa_ask(asked, (int) alen, found, line);
    if (pushed) lua_pop(L, 1);
    return verdict;
}
''')

# show_context prints the input stack: the arguments TeX is reading, a size's digits among them if
# a narrowed request was made since the last command (errors, and tex.show_context()); runaway
# prints the argument being scanned, before the error's show_context.
insert_after('luatexdir/tex/inputstack.c', '#include "ptexlib.h"', '''
#include "tf_luatex.h"   /* TeXforge 0015 */
extern void tf_size_context(void);   /* TeXforge 0015: luatexdir/tex/expand.c */
''')
edit('luatexdir/tex/inputstack.c', '''
    pointer p = null;
    if (scanner_status > skipping) {''', '''
    pointer p = null;
    if (tf_mode() != 0)   /* TeXforge 0015: a narrowed size may be printed */
        tf_size_context();
    if (scanner_status > skipping) {''')
edit('luatexdir/tex/inputstack.c', '''
    /*tex Used in sanitizer: */
    int c;
    base_ptr = input_ptr;''', '''
    /*tex Used in sanitizer: */
    int c;
    if (tf_mode() != 0)   /* TeXforge 0015: a narrowed size may be printed */
        tf_size_context();
    base_ptr = input_ptr;''')

insert_after('luatexdir/luafilesystem/src/lfs.c', '#include "lfs.h"', '''
#include "tf_luatex.h"   /* TeXforge 0015 */
extern int tf_size_asker_lua(lua_State *L);   /* TeXforge 0015: luatexdir/tex/expand.c */
''')

# Before the declarations 0016 edits, so that its anchor stays as it is.
edit('luatexdir/luafilesystem/src/lfs.c', '''
static int _file_info_ (lua_State *L, int (*st)(const char*, STAT_STRUCT*)) {
        STAT_STRUCT info;''', '''
static int _file_info_ (lua_State *L, int (*st)(const char*, STAT_STRUCT*)) {
        STAT_STRUCT info;
        /* TeXforge 0015: who asked for a file's size */
        if (tf_mode() != 0 && lua_type(L, 1) == LUA_TSTRING && lua_type(L, 2) == LUA_TSTRING
            && strcmp(lua_tostring(L, 2), "size") == 0)
                tf_size_asker_lua(L);''')
