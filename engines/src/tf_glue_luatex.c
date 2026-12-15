/* tf_glue_luatex.c -- LuaTeX's own glue for the TeXforge engine interface
 * (docs/04-engine-abi.md §8, §10), linked into tfluatex.wasm beside tf_glue.c.
 *
 * Kept apart from tf_glue.c so that tfpdftex.wasm is not changed by it.
 *
 * It replaces, at link time, libc's two ways of starting a process -- system()
 * and popen() -- with versions that ask the host (patch 0013; os.spawn and
 * os.exec are patched in loslibext.c to call tf_system_argv).  It is linked
 * instead of mp-tikz-wasm's stub-nosystem, which refused system() without
 * asking anyone.
 */
#include <emscripten.h>
#include <errno.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "tf_luatex.h"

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

int tf_system_argv(char *const *av, int how)
{
    size_t n = 1, k = 0;
    char *cmd;
    int i, r;
    for (i = 0; av && av[i]; i++) n += 3 + 2 * strlen(av[i]);
    cmd = malloc(n);
    if (!cmd) { errno = ENOMEM; return -1; }
    for (i = 0; av && av[i]; i++) {
        const char *s = av[i];
        int quote = s[0] == 0 || strpbrk(s, " \t\"'") != NULL;
        if (i) cmd[k++] = ' ';
        if (quote) cmd[k++] = '"';
        for (; *s; s++) {
            if (quote && (*s == '"' || *s == '\\')) cmd[k++] = '\\';
            cmd[k++] = *s;
        }
        if (quote) cmd[k++] = '"';
    }
    cmd[k] = 0;
    r = tf_system(cmd, (int) k, how);
    free(cmd);
    if (r == -1) errno = EPERM;
    return r;
}
