/**
 * Words for something thrown, for a diagnostic or a log line.
 *
 * Emscripten's file system throws an `ErrnoError`, which recent Emscripten no longer makes an
 * `Error`: `String()` of it is "[object Object]". That is all the session showed when a tool's
 * `chdir` into a project under /home failed on Linux (handover/win-linux.md). It is named here by
 * its name and errno, with the errno's POSIX name when known.
 */

/** Emscripten's errno numbers (its WASI-based table), for the ones its file system throws. */
const EMSCRIPTEN_ERRNO: Readonly<Record<number, string>> = {
  2: 'EACCES',
  8: 'EBADF',
  10: 'EBUSY',
  20: 'EEXIST',
  28: 'EINVAL',
  29: 'EIO',
  31: 'EISDIR',
  32: 'ELOOP',
  33: 'EMFILE',
  34: 'EMLINK',
  37: 'ENAMETOOLONG',
  44: 'ENOENT',
  51: 'ENOSPC',
  52: 'ENOSYS',
  54: 'ENOTDIR',
  55: 'ENOTEMPTY',
  63: 'EPERM',
  69: 'EROFS',
  75: 'EXDEV',
};

/**
 * An `Error`'s stack (or its message, with `stack: false`); an object with a numeric `errno`
 * (Emscripten's `ErrnoError`) by its name and errno; any other object as JSON; anything else as
 * `String()` gives it.
 */
export function errorText(e: unknown, o: { stack?: boolean } = {}): string {
  if (e instanceof Error) return (o.stack !== false && e.stack) || e.message || e.name;
  if (e !== null && typeof e === 'object') {
    const x = e as { name?: unknown; errno?: unknown; message?: unknown; stack?: unknown };
    if (typeof x.errno === 'number') {
      const name = typeof x.name === 'string' && x.name ? x.name : 'error';
      const posix = EMSCRIPTEN_ERRNO[x.errno];
      const message = typeof x.message === 'string' && x.message ? `: ${x.message}` : '';
      const stack = o.stack !== false && typeof x.stack === 'string' && x.stack ? `\n${x.stack}` : '';
      return `${name} (errno ${x.errno}${posix ? `, ${posix}` : ''})${message}${stack}`;
    }
    if (typeof x.message === 'string' && x.message) return typeof x.name === 'string' && x.name ? `${x.name}: ${x.message}` : x.message;
    try {
      const json = JSON.stringify(e);
      if (json && json !== '{}') return json;
    } catch {
      // a cycle, or a value JSON cannot hold
    }
    const ctor = (e as { constructor?: { name?: unknown } }).constructor?.name;
    return typeof ctor === 'string' && ctor && ctor !== 'Object' ? `a ${ctor} with nothing to say` : String(e);
  }
  return String(e);
}
