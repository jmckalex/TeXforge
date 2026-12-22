/* tf_luatex.h -- the parts of the TeXforge engine interface only LuaTeX has
 * (docs/04-engine-abi.md §8, §10).  Included by the patched LuaTeX sources
 * (engines/patches/luatex) and by engines/src/tf_glue_luatex.c.
 *
 * Like tf_abi.h it must not include <emscripten.h>.
 */
#ifndef TF_LUATEX_H
#define TF_LUATEX_H

#include "tf_abi.h"
#include "tf_system.h"

/* TF_ON for LuaTeX's sources, several of which define `mode` as a macro (the
 * semantic nest's mode), which would capture tf_ctl_block.mode at the place of
 * use.  This header is included before those definitions. */
static inline int tf_mode(void) { return tf_ctl_block.mode; }
static inline int tf_on(int m) { return (tf_ctl_block.mode & m) != 0; }

/* 0013: tf_system for an argument vector (os.spawn, os.exec): the words are
 * joined with spaces, a word with a space or a quote in it is put in double
 * quotes. */
extern int tf_system_argv(char *const *av, int how);

/* 0003: the Lua VM instructions between two calls of tf_poll() from the count
 * hook that luastuff.c sets on the main Lua state (and so on every coroutine
 * made after it), which is what interrupts a Lua loop that never returns to
 * TeX. */
#define TF_LUA_POLL_COUNT 100000

/* 0006, in errors.c: the capture of what TeX prints between print_err and
 * error() (and of box reports), hooked into print_char and tprint. */
extern int tf_cap_on;
extern void tf_cap_char(int c);
extern void tf_cap_str(const char *s);
extern void tf_cap_begin(int kind);
extern void tf_diag_box(int packline, int lastline);

/* 0060, in expand.c (engines/src/tf_date_cells.h): expl3's date constants. */
extern int tf_dc_min, tf_dc_max, tf_dc_held, tf_dc_boot, tf_dc_fetch;
extern void tf_dc_read(int kind);
extern void tf_dc_touch(int p);
extern void tf_dc_dispatch(void);
extern void tf_dc_line(void);
extern void tf_dc_defined(int p);
extern int tf_dc_set_now(void);
#define tf_dc_seen(p) do { if ((p) >= tf_dc_min && (p) <= tf_dc_max) tf_dc_touch(p); } while (0)
/* 0060: the Lua function reading the wall clock now is one whose time cannot reach the output. */
extern int tf_clock_known(void);

#endif /* TF_LUATEX_H */
