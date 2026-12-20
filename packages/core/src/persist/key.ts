/**
 * What a saved session depends on beyond the files its run read (docs/06 §7): the code that wrote
 * it and will read it back, the engine build, the format, the TeX trees, the computer's fonts and
 * the font caches' state, the document and its build settings. A saved session is used only under
 * the same key; the files the run read are compared one by one when it is read back (vfs.ts
 * `adoptWorld`, `outsideDiffers`), and the date is compared with the day's (the clock entries).
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { STATE_FORMAT } from './state.ts';
import { CACHE_FORMAT } from './cache.ts';

/** This module's own path, as host/locate.ts finds it (an ES module, or the app's bundle). */
function hereFile(): string | null {
  try {
    const u = import.meta.url as string | undefined;
    if (typeof u === 'string' && u.startsWith('file:')) return fileURLToPath(u);
  } catch {
    // not an ES module
  }
  return typeof __filename === 'string' ? __filename : null;
}

let code: string | null = null;

/**
 * The identity of the code that reads and writes saved sessions, and runs them: in the app's
 * bundle, the bundle file; from the sources (development, tests), every source file of the
 * packages that typeset (core, engine-wasm, protocol, texdist). Once per process.
 */
export function codeIdentity(): string {
  if (code !== null) return code;
  const h = createHash('sha256');
  const here = hereFile();
  try {
    if (here && /\.ts$/.test(here)) {
      const packages = path.resolve(path.dirname(here), '..', '..', '..');
      for (const p of ['core', 'engine-wasm', 'protocol', 'texdist']) hashTree(h, path.join(packages, p, 'src'));
    } else if (here) h.update(fs.readFileSync(here));
    else h.update('unknown');
  } catch {
    h.update(`unreadable ${Date.now()}`);
  }
  return (code = h.digest('hex'));
}

function hashTree(h: ReturnType<typeof createHash>, dir: string): void {
  let names: string[];
  try {
    names = fs.readdirSync(dir).sort();
  } catch {
    return;
  }
  for (const n of names) {
    const p = path.join(dir, n);
    const st = fs.statSync(p);
    if (st.isDirectory()) hashTree(h, p);
    else if (/\.(ts|js|json|lua|tex)$/.test(n)) {
      h.update(`${n}\0`);
      h.update(fs.readFileSync(p));
    }
  }
}

const formatHashes = new WeakMap<Uint8Array, string>();

/** A format's bytes, hashed once per process for each format read. */
export function formatIdentity(bytes: Uint8Array): string {
  let h = formatHashes.get(bytes);
  if (!h) {
    h = createHash('sha256').update(bytes).digest('hex');
    formatHashes.set(bytes, h);
  }
  return h;
}

/** A folder's files by name, size and time (the tools' programs): cheap, and changes when they are replaced. */
export function folderIdentity(dir: string | null | undefined): string {
  if (!dir) return '';
  const h = createHash('sha256');
  try {
    for (const n of fs.readdirSync(dir).sort()) {
      const st = fs.statSync(path.join(dir, n));
      h.update(`${n} ${st.size} ${Math.round(st.mtimeMs)}\n`);
    }
  } catch {
    return 'none';
  }
  return h.digest('hex');
}

/** JSON with every object's keys in order, so that equal parts give equal text. */
export function canonical(x: unknown): string {
  if (x === undefined) return 'null';
  if (x === null || typeof x !== 'object') return JSON.stringify(x);
  if (Array.isArray(x)) return `[${x.map(canonical).join(',')}]`;
  const o = x as Record<string, unknown>;
  return `{${Object.keys(o)
    .filter((k) => o[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`)
    .join(',')}}`;
}

/** The key: a SHA-256 of the parts, each named, with the formats and the code's identity. */
export function savedKey(parts: Record<string, unknown>): string {
  return createHash('sha256')
    .update(canonical({ state: STATE_FORMAT, cache: CACHE_FORMAT, code: codeIdentity(), ...parts }))
    .digest('hex');
}
