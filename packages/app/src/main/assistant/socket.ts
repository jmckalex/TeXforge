/**
 * Where main listens for an assistant, and how the MCP server finds it (docs/23 §8): a folder
 * `assistant` in TeXforge's data folder holding `endpoint.json`, written by main while it listens:
 *
 *   { "endpoint": <where>, "key": <256 bits, hex>, "pid": <main's process>, "version": 1 }
 *
 * - macOS and Linux: the endpoint is a Unix domain socket in that folder (`live.sock`); the
 *   folder is the user's own, mode 0700, not a link, and the socket and the file are mode 0600.
 * - Windows: the endpoint is a named pipe with a fresh random name each time main listens
 *   (`\\.\pipe\texforge-assistant-<128 bits, hex>`). Node cannot set a pipe's access list, and the
 *   default lets other accounts open it for reading, so the pipe is not the guard: the key is
 *   (auth.ts, a challenge-response both ways before anything else is said). The key is private
 *   because the file is in the user's profile, which Windows keeps to the user's account; a data
 *   folder elsewhere (moved, portable) is refused, with the reason in Settings.
 *
 * The key is a second layer on macOS and Linux, over the file modes. Used by main
 * (server.ts) and by the MCP server (mcp/live.ts), which reads the file with the same checks.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';

import { LIVE_DIR, LIVE_PROTOCOL, LIVE_SOCKET } from '../../shared/assistant-api.ts';
import { LineReader } from '../../mcp/jsonrpc.ts';
import { AUTH_MAX_BYTES, checkChallenge, clientProof, KEY_BYTES, newNonce } from './auth.ts';

/** The longest path a Unix domain socket may have (bytes; macOS's 104 with the terminating NUL). */
export const SOCKET_PATH_MAX = 103;
/** The file main writes while it listens. */
export const ENDPOINT_FILE = 'endpoint.json';
/** Its format. */
export const ENDPOINT_VERSION = 1;
/** A pipe name main makes, and the only kind the MCP server connects to on Windows. */
export const PIPE_NAME = /^\\\\\.\\pipe\\texforge-assistant-[0-9a-f]{32}$/;
/** Names main tries before it gives up (a name in use means another made it first). */
export const PIPE_TRIES = 3;
/** The biggest endpoint file read (bytes). */
const ENDPOINT_MAX = 4096;

export interface Endpoint {
  /** The socket's path, or the pipe's name. */
  endpoint: string;
  /** 32 bytes as 64 lowercase hex digits. */
  key: string;
  pid: number;
  version: number;
}

/** The assistant folder of a data folder. */
export const liveDir = (dataDir: string): string => path.join(dataDir, LIVE_DIR);
export const liveSocketPath = (dataDir: string): string => path.join(liveDir(dataDir), LIVE_SOCKET);
export const endpointFile = (dataDir: string): string => path.join(liveDir(dataDir), ENDPOINT_FILE);

/** A fresh pipe name: 128 random bits. */
export const newPipeName = (): string => `\\\\.\\pipe\\texforge-assistant-${crypto.randomBytes(16).toString('hex')}`;

export class SocketRefused extends Error {}

/** `\\?\C:\…` and `\\?\UNC\server\…`, as Windows' real paths may come, in their plain form. */
function plainWin(p: string): string {
  if (/^\\\\\?\\UNC\\/i.test(p)) return `\\\\${p.slice(8)}`;
  if (/^\\\\\?\\/.test(p)) return p.slice(4);
  return p;
}

/**
 * Whether `target` is `folder` or inside it, by name only (both already real paths). Windows:
 * case does not matter, another drive or a network path is outside.
 */
export function insideFolder(target: string, folder: string, platform: NodeJS.Platform): boolean {
  const p = platform === 'win32' ? path.win32 : path.posix;
  const norm = (s: string): string => (platform === 'win32' ? plainWin(s).toLowerCase() : s);
  const t = norm(target);
  const f = norm(folder);
  if (!p.isAbsolute(t) || !p.isAbsolute(f)) return false;
  const rel = p.relative(f, t);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${p.sep}`) && !p.isAbsolute(rel));
}

/** Where the folder holding the key is, on Windows: what must be inside the user's profile. */
export interface ProfilePlaces {
  /** The user's profile, %USERPROFILE% (os.homedir()). */
  home: string;
  /** TeXforge's settings folder (Electron's userData). */
  userData: string;
}

/** A real path, or null if it cannot be resolved. */
function real(p: string): string | null {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return null;
  }
}

/**
 * Windows: the settings folder and the assistant folder must be inside the user's profile, by
 * real path: Windows gives the profile to the user's account (and SYSTEM and administrators)
 * only. Throws `SocketRefused` with the reason, for Settings.
 */
export function checkProfile(dir: string, places: ProfilePlaces): void {
  const home = real(places.home);
  if (!home) throw new SocketRefused(`your user profile (${places.home}) cannot be found`);
  for (const [what, p] of [['TeXforge’s settings folder', places.userData], ['TeXforge’s data folder', dir]] as const) {
    const r = real(p);
    if (!r || !insideFolder(r, home, 'win32')) {
      throw new SocketRefused(`${what} (${r ?? p}) is not inside your user profile (${home}), the only place Windows keeps private to your account`);
    }
  }
}

/**
 * The assistant folder, made if need be and checked. macOS and Linux: a real folder (not a
 * link), the user's own, mode 0700. Windows: a real folder inside the user's profile (with the
 * settings folder). Throws `SocketRefused` with the reason when it cannot be made safe.
 */
export function prepareSocketDir(dir: string, platform: NodeJS.Platform = process.platform, places?: ProfilePlaces): void {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const st = fs.lstatSync(dir);
  if (!st.isDirectory() || st.isSymbolicLink()) throw new SocketRefused(`${dir} is not a folder`);
  if (platform === 'win32') {
    if (!places) throw new SocketRefused('your user profile is not known');
    checkProfile(dir, places);
    return;
  }
  if (typeof process.getuid === 'function' && st.uid !== process.getuid()) throw new SocketRefused(`${dir} belongs to another account`);
  if ((st.mode & 0o777) !== 0o700) fs.chmodSync(dir, 0o700);
  if ((fs.lstatSync(dir).mode & 0o777) !== 0o700) throw new SocketRefused(`${dir} cannot be made private`);
}

/** Whether something answers at an endpoint (a socket's path or a pipe's name), within a second. */
export function answers(endpoint: string): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const s = net.connect(endpoint);
    const done = (v: boolean): void => {
      s.destroy();
      resolve(v);
    };
    s.once('connect', () => done(true));
    s.once('error', () => done(false));
    setTimeout(() => done(false), 1000).unref();
  });
}

/**
 * Whether the listener at `endpoint` holds `keyHex` (a previous endpoint file's key): the
 * handshake as the MCP server makes it (auth.ts), within `ms`. Something that answers there
 * without proving the key is not that listener: on Windows, a pipe of the old name may have been
 * made by another account. Once main's proof has passed, the client's is sent too, so that a
 * TeXforge still listening counts no failed handshake, and the connection is closed.
 */
export function endpointProves(endpoint: string, keyHex: string, ms = 1000): Promise<boolean> {
  const key = Buffer.from(keyHex, 'hex');
  if (key.length !== KEY_BYTES) return Promise.resolve(false);
  return new Promise<boolean>((resolve) => {
    const s = net.connect(endpoint);
    const cn = newNonce();
    let settled = false;
    let read = 0;
    const done = (v: boolean): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (!v) s.destroy();
      resolve(v);
    };
    const timer = setTimeout(() => done(false), ms);
    timer.unref();
    const reader = new LineReader(
      (line) => {
        let raw: unknown = null;
        try {
          raw = JSON.parse(line);
        } catch {
          // not the challenge
        }
        const sn = checkChallenge(raw, key, cn);
        if (!sn) return done(false);
        done(true);
        s.end(`${JSON.stringify({ type: 'proof', proof: clientProof(key, sn, cn).toString('hex') })}\n`);
        setTimeout(() => s.destroy(), 1000).unref();
      },
      () => done(false),
      AUTH_MAX_BYTES,
    );
    s.once('connect', () => s.write(`${JSON.stringify({ type: 'hello', protocol: LIVE_PROTOCOL, nonce: cn.toString('hex') })}\n`));
    s.on('data', (chunk: Buffer) => {
      if (settled) return;
      if ((read += chunk.length) > AUTH_MAX_BYTES) return done(false);
      reader.push(chunk);
    });
    s.on('error', () => done(false));
    s.on('close', () => done(false));
  });
}

/**
 * Whatever is at the socket's path from before (a TeXforge that did not quit cleanly) goes. A
 * socket that still answers is another TeXforge's: it is left, and false returned.
 */
export async function clearStale(file: string): Promise<boolean> {
  let st: fs.Stats;
  try {
    st = fs.lstatSync(file);
  } catch {
    return true;
  }
  if (st.isSocket() && (await answers(file))) return false;
  fs.unlinkSync(file);
  return true;
}

/** Remove the socket (on quit or when the setting is turned off), and its folder if empty. */
export function removeSocket(file: string): void {
  try {
    if (fs.lstatSync(file).isSocket()) fs.unlinkSync(file);
  } catch {
    // gone already
  }
  removeDirIfEmpty(path.dirname(file));
}

export function removeDirIfEmpty(dir: string): void {
  try {
    fs.rmdirSync(dir);
  } catch {
    // not empty, or gone
  }
}

const HEX_KEY = new RegExp(`^[0-9a-f]{${KEY_BYTES * 2}}$`);

/** An endpoint file's contents, checked field by field; null if it is not one main writes. */
export function parseEndpoint(text: string, platform: NodeJS.Platform, socketPath: string): Endpoint | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  if (Object.keys(o).some((k) => !['endpoint', 'key', 'pid', 'version'].includes(k))) return null;
  if (o.version !== ENDPOINT_VERSION) return null;
  if (typeof o.key !== 'string' || !HEX_KEY.test(o.key)) return null;
  if (typeof o.pid !== 'number' || !Number.isSafeInteger(o.pid) || o.pid <= 0) return null;
  // only the endpoint main would have made: the socket beside the file, or a pipe of TeXforge's kind
  if (typeof o.endpoint !== 'string' || (platform === 'win32' ? !PIPE_NAME.test(o.endpoint) : o.endpoint !== socketPath)) return null;
  return { endpoint: o.endpoint, key: o.key, pid: o.pid, version: o.version };
}

/**
 * Write the endpoint file atomically (a new file of mode 0600 beside it, renamed over it), in a
 * folder `prepareSocketDir` has checked.
 */
export function writeEndpoint(file: string, e: Endpoint): void {
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  const fd = fs.openSync(tmp, 'wx', 0o600);
  try {
    fs.writeFileSync(fd, `${JSON.stringify(e)}\n`);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  try {
    if (process.platform !== 'win32' && (fs.lstatSync(tmp).mode & 0o777) !== 0o600) fs.chmodSync(tmp, 0o600);
    renameOver(tmp, file);
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    throw err;
  }
}

/** Windows refuses a rename over a file another process has open for a moment: tried a few times. */
function renameOver(from: string, to: string): void {
  for (let i = 0; ; i++) {
    try {
      fs.renameSync(from, to);
      return;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (i >= 9 || (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES')) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
  }
}

/**
 * Remove the endpoint file if it is still this listener's (its key), and the folder if empty.
 * Whatever is at the path is first renamed aside, in one step, and only then read: a file another
 * TeXforge renames into place between a read and an unlink cannot be the one removed. One that is
 * not this listener's (or is a link, or not a file) is put back, unless a newer one has taken its
 * place meanwhile.
 */
export function removeEndpoint(file: string, key: string): void {
  const aside = `${file}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.gone`;
  try {
    fs.renameSync(file, aside);
  } catch {
    // gone already
    removeDirIfEmpty(path.dirname(file));
    return;
  }
  let ours = false;
  try {
    const fd = fs.openSync(aside, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
    try {
      const st = fs.fstatSync(fd);
      if (st.isFile() && st.size <= ENDPOINT_MAX) ours = (JSON.parse(fs.readFileSync(fd, 'utf8')) as { key?: unknown } | null)?.key === key;
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    // a link, unreadable or not JSON: not ours
  }
  if (!ours) {
    try {
      // a hard link fails if a newer file is in its place; a symbolic link is renamed back only into an empty place
      if (fs.lstatSync(aside).isFile()) fs.linkSync(aside, file);
      else if (!lexists(file)) fs.renameSync(aside, file);
    } catch {
      // a newer one is in its place, or links are not to be had: the newer one stays
    }
  }
  fs.rmSync(aside, { force: true });
  removeDirIfEmpty(path.dirname(file));
}

function lexists(p: string): boolean {
  try {
    fs.lstatSync(p);
    return true;
  } catch {
    return false;
  }
}

export type EndpointRead = { ok: true; endpoint: Endpoint } | { ok: false; missing: boolean; why: string };

/**
 * The MCP server's side: read the endpoint file, with the checks main made when it wrote it. A
 * file that is not private, or not of the form main writes, is not used (and says why).
 */
export function readEndpoint(dataDir: string, platform: NodeJS.Platform = process.platform, profile?: string): EndpointRead {
  const dir = liveDir(dataDir);
  const file = endpointFile(dataDir);
  let text: string;
  try {
    const dst = fs.lstatSync(dir);
    if (!dst.isDirectory() || dst.isSymbolicLink()) return { ok: false, missing: false, why: `${dir} is not a folder` };
    if (platform === 'win32') {
      if (!profile) return { ok: false, missing: false, why: 'the user profile is not known' };
      const home = real(profile);
      const r = real(file);
      if (r === null) return { ok: false, missing: true, why: 'no endpoint file' };
      if (!home || !insideFolder(r, home, 'win32')) return { ok: false, missing: false, why: `TeXforge’s data folder (${dir}) is not inside the user profile (${profile})` };
      const st = fs.lstatSync(file);
      if (!st.isFile() || st.size > ENDPOINT_MAX) return { ok: false, missing: false, why: `${file} is not TeXforge’s` };
      text = fs.readFileSync(file, 'utf8');
    } else {
      const uid = typeof process.getuid === 'function' ? process.getuid() : null;
      if ((uid !== null && dst.uid !== uid) || (dst.mode & 0o777) !== 0o700) return { ok: false, missing: false, why: `${dir} is not private to this account` };
      const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
      try {
        const st = fs.fstatSync(fd);
        if (!st.isFile() || st.size > ENDPOINT_MAX) return { ok: false, missing: false, why: `${file} is not TeXforge’s` };
        if ((uid !== null && st.uid !== uid) || (st.mode & 0o077) !== 0) return { ok: false, missing: false, why: `${file} is not private to this account` };
        text = fs.readFileSync(fd, 'utf8');
      } finally {
        fs.closeSync(fd);
      }
    }
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return { ok: false, missing: true, why: 'no endpoint file' };
    return { ok: false, missing: false, why: `${file} cannot be read (${code ?? (e as Error).message})` };
  }
  const endpoint = parseEndpoint(text, platform, liveSocketPath(dataDir));
  return endpoint ? { ok: true, endpoint } : { ok: false, missing: false, why: `${file} is not as TeXforge writes it` };
}
