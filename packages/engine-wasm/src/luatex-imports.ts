/**
 * The imports of tfluatex.wasm that would reach the world outside the host through Emscripten's
 * JavaScript library, replaced (docs/04-engine-abi.md §6, §8, §10).
 *
 * pdfTeX takes every time it is told from tf.now through its C patches (0005). LuaTeX's Lua has
 * more ways to the clock than the patches can reasonably cover -- os.time and os.date through libc's
 * time() and localtime(), os.clock through clock(), os.gettimeofday and socket.gettime through
 * gettimeofday(), Lua's string-hash seed through time(), luaotfload's timestamps through all of
 * them -- and every one of them ends in one of four imports. With TfMode.CLOCK on, those read
 * tf.now and tf.clock instead of the host's clock and time zone:
 *
 *   emscripten_date_now()     tf.now (time(), gettimeofday(): the wall clock stands still)
 *   clock_time_get(id)        CLOCK_REALTIME: the same; every other clock: tf.clock microseconds,
 *                             the elapsed time (clock(), os.clock, CLOCK_MONOTONIC)
 *   _localtime_js, _mktime_js UTC, as gmtime and timegm (os.date without "!", os.time{...})
 *   _tzset_js                 UTC, no daylight saving time
 *
 * emscripten_get_now (performance.now) is left alone: libc's sleep functions spin on it, and with
 * it frozen os.sleep would never return.
 *
 * Every wall-clock read during a run (inside EngineInstance.run) is reported as a clock read
 * (events.clockRead): the Lua functions above can show the date to a document. Reads at boot (Lua's
 * hash seed) and in finish are not. LuaTeX's own uses of the date (\time and its siblings, the PDF
 * dates, tex.year) do not come here: patch 0005 takes them from tf.now and reports their reads.
 *
 * In preview mode some wall-clock reads are served engine time instead (tf.clock microseconds, as
 * CLOCK_MONOTONIC) and are not reported (patch 0060, docs/05 §5): those at boot (Lua's string-hash
 * seed, so that a table's order does not depend on the date), and those whose Lua caller is one
 * patch 0060's tf_clock_known names (luaotfload's and lualibs' timings, lualibs' random seed and
 * time zone, expl3.lua's time zone and \sys_timer). Nothing derived from engine time can carry the
 * date, so a checkpoint taken after them stays valid on another day.
 *
 * The network: LuaTeX links luasocket. It is closed unless the engine is started with --socket or
 * with unrestricted shell escape, but either can happen, so every socket call, getaddrinfo and
 * getnameinfo is refused here (EACCES, EAI_FAIL) in every mode: the host offers no network.
 */
import { Errno } from '@texforge/protocol';
import { TfMode } from './abi.ts';

export interface LuatexClock {
  /**
   * The control block's mode, now (seconds) and clock (quiescent points), or undefined before the
   * engine exists. A mode with TfMode.CLOCK makes the clocks read now and clock.
   */
  ctl(): { mode: number; now: bigint; clock: bigint } | undefined;
  memory(): ArrayBuffer;
  /** The wall clock was read (time(), gettimeofday(), CLOCK_REALTIME) with TfMode.CLOCK on. */
  wallClockRead?(): void;
  /**
   * Whether a wall-clock read with TfMode.CLOCK on is served the date (tf.now, and wallClockRead
   * is called) or engine time (tf.clock microseconds, not reported). Default: the date.
   */
  wallClock?(): 'date' | 'engine';
}

const SOCKET_SYSCALLS = [
  '__syscall_socket',
  '__syscall_connect',
  '__syscall_bind',
  '__syscall_listen',
  '__syscall_accept4',
  '__syscall_getpeername',
  '__syscall_getsockname',
  '__syscall_getsockopt',
  '__syscall_setsockopt',
  '__syscall_recvfrom',
  '__syscall_sendto',
  '__syscall_shutdown',
];
const EAI_FAIL = -4;

/** UTC fields of `seconds` into a struct tm at `ptr` (musl/Emscripten wasm32 layout). */
function writeTmUtc(dv: DataView, ptr: number, seconds: number): void {
  const d = new Date(seconds * 1000);
  const set = (off: number, v: number) => dv.setInt32(ptr + off, v, true);
  set(0, d.getUTCSeconds());
  set(4, d.getUTCMinutes());
  set(8, d.getUTCHours());
  set(12, d.getUTCDate());
  set(16, d.getUTCMonth());
  set(20, d.getUTCFullYear() - 1900);
  set(24, d.getUTCDay());
  set(28, Math.floor((d.getTime() - Date.UTC(d.getUTCFullYear(), 0, 1)) / 86400000));
  set(32, 0);   // tm_isdst
  set(36, 0);   // tm_gmtoff
}

/** Copy `imports` with the clock, time-zone and network imports replaced. */
export function wrapLuatexImports(imports: WebAssembly.Imports, src: LuatexClock): WebAssembly.Imports {
  const env = { ...(imports.env as Record<string, (...a: never[]) => unknown>) };
  const wasi = { ...(imports.wasi_snapshot_preview1 as Record<string, (...a: never[]) => unknown>) };
  const clocked = () => {
    const c = src.ctl();
    return c && c.mode & TfMode.CLOCK ? c : undefined;
  };
  const dv = () => new DataView(src.memory());

  const dateNow = env.emscripten_date_now as () => number;
  env.emscripten_date_now = () => {
    const c = clocked();
    if (!c) return dateNow();
    if (src.wallClock?.() === 'engine') return Number(c.clock) / 1000;
    src.wallClockRead?.();
    return Number(c.now) * 1000;
  };

  const clockTimeGet = wasi.clock_time_get as (id: number, prec: bigint, ptr: number) => number;
  wasi.clock_time_get = (id: number, prec: bigint, ptr: number) => {
    const c = clocked();
    if (!c || id < 0 || id > 3) return clockTimeGet(id, prec, ptr);
    const date = id === 0 && src.wallClock?.() !== 'engine';
    if (date) src.wallClockRead?.();
    const ns = date ? c.now * 1000000000n : c.clock * 1000n;
    dv().setBigInt64(ptr, ns, true);
    return 0;
  };

  const localtime = env._localtime_js as (t: bigint, ptr: number) => number;
  env._localtime_js = (t: bigint, ptr: number) => {
    if (!clocked()) return localtime(t, ptr);
    const s = Number(t);
    if (!Number.isFinite(s) || Math.abs(s) > 8.64e12) return 1;
    writeTmUtc(dv(), ptr, s);
    return 0;
  };

  const mktime = env._mktime_js as (ptr: number) => bigint;
  env._mktime_js = (ptr: number) => {
    if (!clocked()) return mktime(ptr);
    const d = dv();
    const get = (off: number) => d.getInt32(ptr + off, true);
    const ms = Date.UTC(get(20) + 1900, get(16), get(12), get(8), get(4), get(0));
    if (Number.isNaN(ms)) return -1n;
    writeTmUtc(d, ptr, ms / 1000);
    return BigInt(Math.floor(ms / 1000));
  };

  const tzset = env._tzset_js as (tz: number, dl: number, std: number, dst: number) => void;
  env._tzset_js = (tz: number, dl: number, std: number, dst: number) => {
    if (!clocked()) return tzset(tz, dl, std, dst);
    const d = dv();
    d.setUint32(tz, 0, true);
    d.setInt32(dl, 0, true);
    const heap = new Uint8Array(src.memory());
    for (const p of [std, dst]) heap.set([0x55, 0x54, 0x43, 0], p);   // "UTC"
  };

  for (const name of SOCKET_SYSCALLS) if (name in env) env[name] = () => -Errno.EACCES;
  if ('getaddrinfo' in env) env.getaddrinfo = () => EAI_FAIL;
  if ('getnameinfo' in env) env.getnameinfo = () => EAI_FAIL;
  if ('_emscripten_lookup_name' in env) env._emscripten_lookup_name = () => 0;

  return { ...imports, env, wasi_snapshot_preview1: wasi };
}
