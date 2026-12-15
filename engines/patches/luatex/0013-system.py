"""0013 -- Process requests go to the host, LuaTeX (docs/04-engine-abi.md §8, docs/10 §6).

What: LuaTeX starts processes in four ways, all after its own shell-escape
checks (shell_escape, shell_escape_commands in texmf.cnf):
  * os.execute calls system();
  * io.popen (which luatex-core.lua makes os.kpsepopen), \\input|cmd and
    \\openin|cmd call popen();
  * os.spawn forks and execs (spawn_command);
  * os.exec execs (exec_command).
system() and popen() are replaced at link time by engines/src/tf_glue_luatex.c,
which asks the host through the import tf_system(cmd, len, how).  This patch
makes spawn_command and exec_command ask it too, with the argument vector
joined into one command line (tf_system_argv).  The host returns the exit
status or -1 (refused, errno EPERM); os.exec can never succeed, there being
no process to replace, and a popen() never returns a stream.

The engine therefore contains no way to start a process: there is no fork,
exec or spawn left in tfluatex.wasm (Emscripten's are stubs that fail) and
no call of them.  With the stock texmf.cnf (shell_escape = f) LuaTeX refuses
before any of this is reached.
"""

insert_after('luatexdir/lua/loslibext.c', '#include <time.h>', '''
#include "tf_luatex.h"   /* TeXforge 0013 */
''')

insert_after('luatexdir/lua/loslibext.c', '''
static int exec_command(const char *file, char *const *av, char *const *envp)
{
    char *path;
    const char *searchpath, *esp;
    size_t prefixlen, filelen, totallen;
''', '''
    {   /* TeXforge 0013: no process to replace; the host hears of it and refuses */
        int r = tf_system_argv(av, TF_SYS_EXEC);
        (void) file;
        (void) envp;
        errno = r == -1 ? EPERM : ENOSYS;
        return -1;
    }
''')

insert_after('luatexdir/lua/loslibext.c', '''
static int spawn_command(const char *file, char *const *av, char *const *envp)
{
    pid_t pid, wait_pid;
    int status;''', '''
    (void) file;
    (void) envp;
    return tf_system_argv(av, TF_SYS_SPAWN);   /* TeXforge 0013: the host runs it, or refuses (-1) */''')
