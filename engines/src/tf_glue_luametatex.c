/* tf_glue_luametatex.c -- LuaMetaTeX's own glue for the TeXforge engine interface
 * (docs/04-engine-abi.md, "LuaMetaTeX"), linked into the LuaMetaTeX module beside tf_glue.c and
 * tf_system.c.  Compiled with LuaMetaTeX's own include paths: it reads the input stack.
 *
 *  - The Lua library `texforge` (made when the Lua state is, with TF_MODE_LINES, DIAG or PREVIEW;
 *    patch 0003): what
 *    TeXforge's Lua module (engines/src/tf-lmtx.lua) needs from the host.
 *      texforge.mode()                     tf_ctl.mode
 *      texforge.openlines(name)            a descriptor read by lines (tf_open_hint around open),
 *                                          or nil: the same read access io.open(name, "r") has
 *      texforge.readline(fd)               the next line without its terminator, or nil at the end
 *                                          (tf_read_line: nothing read ahead, the host keeps the
 *                                          frontier)
 *      texforge.closelines(fd)
 *      texforge.object(num, offset)        tf_pdf_object: object `num` starts at `offset`
 *      texforge.page(index, pageobj, parentobj, width, height, maxobject, counts, inherited)
 *                                          everything is written and flushed: tf_page, and the
 *                                          quiescent point raises TF_EV_PAGE
 *      texforge.dest(name, page, x, y)     tf_dest
 *    None of them opens anything for writing, starts a process or reaches a file the engine could
 *    not open with io.open.
 *  - 0002: which input levels are host line streams, for line boundaries and diagnostics.
 *  - 0006: the capture of error messages and tf_diag.
 *  - 0005: tf_set_now.
 */
#include "luametatex.h"
#include <fcntl.h>
#include <unistd.h>
#include "tf_luametatex.h"

int tf_lmtx_pages;

/* ---- 0002: line streams by input level -------------------------------------------------------- */

int tf_in_fd[TF_IN_MAX];
static int tf_opening;      /* inside tex_lua_a_open_in's callback */
static int tf_opened_fd;    /* the descriptor texforge.openlines gave there, or -1 */

void tf_open_begin(void)
{
    tf_opening = 1;
    tf_opened_fd = -1;
}

void tf_open_end(int slot, int opened)
{
    tf_opening = 0;
    if (slot >= 0 && slot < TF_IN_MAX)
        tf_in_fd[slot] = opened ? tf_opened_fd : -1;
    tf_opened_fd = -1;
}

void tf_close_slot(int slot)
{
    if (slot >= 0 && slot < TF_IN_MAX)
        tf_in_fd[slot] = -1;
}

static int tf_fd_of_slot(int slot)
{
    return (slot >= 0 && slot < TF_IN_MAX) ? tf_in_fd[slot] : -1;
}

/* The current line of the file level whose in_stack slot is `slot` (texinputstack.c's rule). */
static int tf_line_of_slot(int slot)
{
    return slot == lmt_input_state.in_stack_data.ptr ? lmt_input_state.input_line
                                                     : lmt_input_state.in_stack[slot + 1].line;
}

void tf_innermost_file(int *fd, int *line)
{
    in_state_record *in = &lmt_input_state.cur_input;
    int k = lmt_input_state.input_stack_data.ptr;
    for (;;) {
        if (in->state != token_list_state && io_file_input(in->name)) {
            *fd = tf_fd_of_slot(in->index);
            *line = tf_line_of_slot(in->index);
            return;
        }
        if (k <= 0)
            break;
        in = &lmt_input_state.input_stack[--k];
    }
    *fd = -1;
    *line = 0;
}

/* ---- 0006: diagnostics ------------------------------------------------------------------------ */

#define TF_CAP_SIZE 4096
int tf_cap_on;
static char tf_cap[TF_CAP_SIZE];
static int tf_cap_len;

void tf_cap_char(int c)
{
    if (tf_cap_len < TF_CAP_SIZE)
        tf_cap[tf_cap_len++] = (char) c;
}

void tf_cap_str(const char *s)
{
    while (s && *s && tf_cap_len < TF_CAP_SIZE)
        tf_cap[tf_cap_len++] = *s++;
}

void tf_cap_mem(const char *s, int len)
{
    while (len-- > 0 && tf_cap_len < TF_CAP_SIZE)
        tf_cap[tf_cap_len++] = *s++;
}

void tf_cap_begin(int kind)
{
    (void) kind;
    if (!tf_on(TF_MODE_DIAG))
        return;
    tf_cap_on = 1;
    tf_cap_len = 0;
}

static void tf_diag_send(int kind, const char *msg, int len, const char *help)
{
    int fd, line;
    tf_innermost_file(&fd, &line);
    tf_diag(kind, msg, len, fd, line, line, help ? help : "", help ? (int) strlen(help) : 0);
}

void tf_diag_captured(int kind, const char *help)
{
    int len = tf_cap_len;
    if (!tf_cap_on)
        return;
    tf_cap_on = 0;
    while (len > 0 && (tf_cap[len - 1] == '\n' || tf_cap[len - 1] == ' '))
        len--;
    tf_diag_send(kind, tf_cap, len, help);
}

void tf_diag_message(int kind, const char *msg, const char *help)
{
    if (!tf_on(TF_MODE_DIAG))
        return;
    tf_cap_on = 0;
    tf_diag_send(kind, msg ? msg : "", msg ? (int) strlen(msg) : 0, help);
}

/* ---- 0005: the host tells a new time ---------------------------------------------------------- */

/* After restoring a checkpoint taken before the document read the clock: \time, \day, \month and
 * \year follow at once (UTC, as with TF_MODE_CLOCK).  ConTeXt's Lua reads the date through libc,
 * which the host serves (luatex-imports.ts).  Never refuses: there are no date cells (0060). */
__attribute__((used)) int tf_set_now(double seconds)
{
    tf_ctl_block.now = (int64_t) seconds;
    if (tf_on(TF_MODE_CLOCK)) {
        int utc = 1;
        aux_get_date_and_time(&time_par, &day_par, &month_par, &year_par, &utc);
    }
    return 0;
}

/* ---- the Lua library -------------------------------------------------------------------------- */

static unsigned char *tf_line_buf;
static int tf_line_cap;
#define TF_LINE_MAX (64 * 1024 * 1024)

static int tf_l_mode(lua_State *L)
{
    lua_pushinteger(L, tf_ctl_block.mode);
    return 1;
}

static int tf_l_openlines(lua_State *L)
{
    const char *name = luaL_checkstring(L, 1);
    int fd;
    tf_open_hint(1);
    fd = open(name, O_RDONLY);
    tf_open_hint(0);
    if (fd < 0) {
        lua_pushnil(L);
        return 1;
    }
    if (tf_opening && tf_opened_fd < 0)
        tf_opened_fd = fd;
    lua_pushinteger(L, fd);
    return 1;
}

static int tf_l_readline(lua_State *L)
{
    int fd = (int) luaL_checkinteger(L, 1);
    for (;;) {
        int n;
        if (!tf_line_buf) {
            tf_line_cap = 64 * 1024;
            tf_line_buf = malloc((size_t) tf_line_cap);
            if (!tf_line_buf)
                return luaL_error(L, "texforge: out of memory");
        }
        n = tf_read_line(fd, tf_line_buf, tf_line_cap);
        if (n >= 0) {
            lua_pushlstring(L, (const char *) tf_line_buf, (size_t) n);
            return 1;
        }
        if (n == -1) {
            lua_pushnil(L);
            return 1;
        }
        if (n == -2 && tf_line_cap < TF_LINE_MAX) {   /* nothing consumed: a larger buffer, again */
            unsigned char *b = realloc(tf_line_buf, (size_t) tf_line_cap * 2);
            if (!b)
                return luaL_error(L, "texforge: out of memory");
            tf_line_buf = b;
            tf_line_cap *= 2;
            continue;
        }
        return luaL_error(L, "texforge: descriptor %d is not a line stream (%d)", fd, n);
    }
}

static int tf_l_closelines(lua_State *L)
{
    int fd = (int) luaL_checkinteger(L, 1);
    if (fd == tf_opened_fd)
        tf_opened_fd = -1;
    close(fd);
    return 0;
}

static int tf_l_object(lua_State *L)
{
    if (tf_on(TF_MODE_PREVIEW))
        tf_pdf_object((int) luaL_checkinteger(L, 1), TF_OBJ_PLAIN, (double) luaL_checkinteger(L, 2));
    return 0;
}

static int tf_l_page(lua_State *L)
{
    tf_page_info info;
    size_t ilen = 0;
    const char *inherited;
    int index = (int) luaL_checkinteger(L, 1);
    int pageobj = (int) luaL_checkinteger(L, 2);
    int parentobj = (int) luaL_checkinteger(L, 3);
    memset(&info, 0, sizeof info);
    info.box[2] = (int32_t) luaL_checkinteger(L, 4);
    info.box[3] = (int32_t) luaL_checkinteger(L, 5);
    info.max_object = (int32_t) luaL_checkinteger(L, 6);
    if (lua_type(L, 7) == LUA_TTABLE) {
        for (int i = 0; i < 10; i++) {
            lua_rawgeti(L, 7, i);
            info.counts[i] = (int32_t) lua_tointeger(L, -1);
            lua_pop(L, 1);
        }
    }
    inherited = luaL_optlstring(L, 8, "", &ilen);
    info.inherited = ilen ? (int32_t) (intptr_t) inherited : 0;
    info.inherited_len = (int32_t) ilen;
    info.mag = 1000;
    fflush(NULL);   /* every byte of the page, and of the SyncTeX file, is in the overlay */
    tf_lmtx_pages++;
    if (tf_on(TF_MODE_PREVIEW))
        tf_page(index, pageobj, parentobj, &info);
    return 0;
}

static int tf_l_dest(lua_State *L)
{
    size_t len;
    const char *name = luaL_checklstring(L, 1, &len);
    if (tf_on(TF_MODE_PREVIEW))
        tf_dest(name, (int) len, (int) luaL_checkinteger(L, 2), (int) luaL_checkinteger(L, 3),
                (int) luaL_checkinteger(L, 4));
    return 0;
}

static const luaL_Reg tf_lib[] = {
    { "mode",       tf_l_mode },
    { "openlines",  tf_l_openlines },
    { "readline",   tf_l_readline },
    { "closelines", tf_l_closelines },
    { "object",     tf_l_object },
    { "page",       tf_l_page },
    { "dest",       tf_l_dest },
    { NULL,         NULL },
};

/* 0003: every TF_LUA_POLL_COUNT Lua instructions, let the host look at the clock. */
static void tf_lua_count_hook(lua_State *L, lua_Debug *ar)
{
    (void) L;
    (void) ar;
    (void) tf_poll();
}

void tf_lmtx_lua_open(lua_State *L)
{
    for (int i = 0; i < TF_IN_MAX; i++)
        tf_in_fd[i] = -1;
    lua_sethook(L, tf_lua_count_hook, LUA_MASKCOUNT, TF_LUA_POLL_COUNT);
    /* The library only for what the module does: a run with the clock alone (ConTeXt's own
       stub, a whole run) has no `texforge` among its globals. */
    if (tf_on(TF_MODE_LINES | TF_MODE_DIAG | TF_MODE_PREVIEW)) {
        luaL_newlib(L, tf_lib);
        lua_setglobal(L, "texforge");
    }
}
