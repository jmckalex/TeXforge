/* tf_luametatex.h -- the parts of the TeXforge engine interface only LuaMetaTeX (ConTeXt LMTX's
 * engine) has (docs/04-engine-abi.md, "LuaMetaTeX").  Included by the patched LuaMetaTeX sources
 * (engines/patches/luametatex) and by engines/src/tf_glue_luametatex.c.
 *
 * LuaMetaTeX reads every file through Lua and writes its PDF in Lua, so the line input (0004) and
 * the preview back end (0007-0011) are not patches to its C: ConTeXt's own Lua calls TeXforge's
 * Lua module (engines/src/tf-lmtx.lua), which reaches the host through the library `texforge`
 * defined in tf_glue_luametatex.c.  What stays in C is what TeX itself does: the sliced run, line
 * boundaries, polls, the clock, diagnostics and stat hints.
 *
 * Like tf_abi.h it must not include <emscripten.h>.
 */
#ifndef TF_LUAMETATEX_H
#define TF_LUAMETATEX_H

#include "tf_abi.h"
#include "tf_system.h"

/* TF_ON for LuaMetaTeX's sources, which define `cur_mode` and friends as macros; a function keeps
 * clear of them. */
static inline int tf_mode(void) { return tf_ctl_block.mode; }
static inline int tf_on(int m) { return (tf_ctl_block.mode & m) != 0; }

/* 0003: the Lua VM instructions between two calls of tf_poll() from the count hook on the main
 * Lua state (and so on every coroutine made after it). */
#define TF_LUA_POLL_COUNT 100000

/* 0001: pages shipped so far, counted by texforge.page (the Lua page hook); the quiescent point
 * raises TF_EV_PAGE when it has grown since the last test. */
extern int tf_lmtx_pages;

/* 0002: the descriptor of the host line stream behind each input level (by in_stack slot), or -1:
 * a file read through texforge.openlines inside the open_data_file callback.  Levels at or past
 * TF_IN_MAX are never reported. */
#define TF_IN_MAX 1024
extern int tf_in_fd[TF_IN_MAX];
/* tex_lua_a_open_in brackets the open_data_file callback with tf_open_begin and tf_open_end;
 * texforge.openlines inside it notes its descriptor, which tf_open_end binds to the slot. */
extern void tf_open_begin(void);
extern void tf_open_end(int slot, int opened);
extern void tf_close_slot(int slot);
/* The descriptor and current line of the innermost input level that is a file, or -1 and 0. */
extern void tf_innermost_file(int *fd, int *line);

/* 0006, in tf_glue_luametatex.c: the capture of what TeX prints for an error. */
extern int tf_cap_on;
extern void tf_cap_char(int c);
extern void tf_cap_str(const char *s);
extern void tf_cap_mem(const char *s, int len);
extern void tf_cap_begin(int kind);
/* The captured message, `help` (may be null) and the innermost file and line, to tf_diag. */
extern void tf_diag_captured(int kind, const char *help);
/* A message given whole (a Lua error, a fatal normal_error), to tf_diag. */
extern void tf_diag_message(int kind, const char *msg, const char *help);

/* 0003: the Lua library `texforge` and the count hook, made when the Lua state is (mode != 0). */
struct lua_State;
extern void tf_lmtx_lua_open(struct lua_State *L);

#endif /* TF_LUAMETATEX_H */
