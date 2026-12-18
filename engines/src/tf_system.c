/* tf_system.c -- system() and popen() for every engine (docs/04-engine-abi.md
 * §10, docs/10 §6), linked into tfpdftex.wasm, tfluatex.wasm and tfxetex.wasm.
 *
 * It replaces, at link time, libc's two ways of starting a process with
 * versions that ask the host through the tf_system import.  It is linked
 * instead of mp-tikz-wasm's nosystem.c (c-nosystem for pdfTeX, stub-nosystem
 * for LuaTeX, nosystem.o for XeTeX), which refused system() without asking
 * anyone.  (XeTeX without -no-pdf would popen() xdvipdfmx: refused.)  The engine has
 * already applied TeX Live's own checks (texmf.cnf shell_escape and, when
 * restricted, shell_escape_commands); what reaches the host is the command
 * pdfTeX's runsystem() or LuaTeX's os.execute would have run, and the host
 * decides again by its own policy.
 */
#include <emscripten.h>
#include <errno.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "tf_system.h"

EM_JS(int, tf_system, (const char *cmd, int len, int how), {
    return Module['tfHost'].system(cmd, len, how);
});

int system(const char *command)
{
    int r;
    if (!command) return 0;   /* "is there a command processor?": not one we can reach */
    r = tf_system(command, (int) strlen(command), TF_SYS_SYSTEM);
    if (r == -1) errno = EPERM;
    return r;
}

/* There is no pipe to give back even when the host runs the command, so a popen() always fails;
 * the host is still asked, so that it sees (and refuses) the request. */
FILE *popen(const char *command, const char *mode)
{
    int r = command ? tf_system(command, (int) strlen(command),
                                mode && mode[0] == 'w' ? TF_SYS_POPEN_WRITE : TF_SYS_POPEN_READ) : -1;
    errno = r == -1 ? EPERM : ENOSYS;
    return NULL;
}

int pclose(FILE *f)
{
    (void) f;
    errno = ECHILD;
    return -1;
}
