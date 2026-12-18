/* tf_glue_luatex.c -- LuaTeX's own glue for the TeXforge engine interface
 * (docs/04-engine-abi.md §8, §10), linked into tfluatex.wasm beside tf_glue.c.
 *
 * Kept apart from tf_glue.c so that tfpdftex.wasm is not changed by it.
 *
 * tf_system_argv, for os.spawn and os.exec (patched in loslibext.c, patch
 * 0013).  system() and popen(), which ask the host, are engines/src/tf_system.c,
 * linked into both engines.
 */
#include <emscripten.h>
#include <errno.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "tf_luatex.h"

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
