/* tf_system.h -- shell escape in the TeXforge engine interface
 * (docs/04-engine-abi.md §10, docs/10 §6): the one way an engine can ask to
 * start a process.  Included by tf_luatex.h and engines/src/tf_system.c.
 *
 * Like tf_abi.h it must not include <emscripten.h>.
 */
#ifndef TF_SYSTEM_H
#define TF_SYSTEM_H

/* tf_system's `how`: what the engine was about to do with the command. */
#define TF_SYS_SYSTEM      0   /* system(): \write18, os.execute; the result is the exit status */
#define TF_SYS_POPEN_READ  1   /* popen(cmd, "r"): io.popen, os.kpsepopen, \input|cmd */
#define TF_SYS_POPEN_WRITE 2   /* popen(cmd, "w") */
#define TF_SYS_SPAWN       3   /* os.spawn: run, wait, the result is the exit status */
#define TF_SYS_EXEC        4   /* os.exec: replace the process (never possible here) */

/* Import (LuaTeX patch 0013; pdfTeX by linking engines/src/tf_system.c): a
 * request to run `cmd` (len bytes, not terminated).  Returns the exit status,
 * or -1 if the host refused (docs/10 §6).  The engines contain no other way to
 * start a process. */
extern int tf_system(const char *cmd, int len, int how);

#endif
