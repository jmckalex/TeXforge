/**
 * TeX Live's package archives (`archive/<pkg>.tar.xz`): xz decompression (xz-decompress, a wasm
 * build of xz-embedded) and a tar reader that only ever yields regular files at safe relative
 * paths. Nothing here touches the disk.
 */
type XzStreamCtor = new (s: ReadableStream<Uint8Array>) => ReadableStream<Uint8Array>;
let XzStream: XzStreamCtor | null = null;

/** Decompress an .xz file. Throws on corrupt data or if the result would exceed `maxBytes`. */
export async function xzDecompress(data: Uint8Array, maxBytes = 512 * 1024 * 1024): Promise<Uint8Array> {
  // A literal import(): resolved from this package as any dependency is, and followed by a bundler
  // (not a `require` rooted in a directory found at run time).
  if (!XzStream) {
    const m = (await import('xz-decompress')) as { XzReadableStream?: XzStreamCtor; default?: { XzReadableStream: XzStreamCtor } };
    XzStream = m.XzReadableStream ?? m.default!.XzReadableStream;
  }
  const input = new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(data);
      c.close();
    },
  });
  const reader = new XzStream(input).getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > maxBytes) {
      await reader.cancel();
      throw new Error(`archive expands to more than ${maxBytes} bytes`);
    }
    chunks.push(value.slice());
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
}

export interface TarEntry {
  path: string;
  data: Uint8Array;
  mode: number;
}

export interface TarContents {
  files: TarEntry[];
  /** Entries not taken (links, devices), with the reason. Never written anywhere. */
  skipped: Array<{ path: string; reason: string }>;
}

const dec = new TextDecoder();

function cstr(b: Uint8Array, off: number, len: number): string {
  let end = off;
  while (end < off + len && b[end] !== 0) end++;
  return dec.decode(b.subarray(off, end));
}

function octal(b: Uint8Array, off: number, len: number): number {
  // GNU base-256 for large sizes.
  if (b[off]! & 0x80) {
    let n = b[off]! & 0x7f;
    for (let i = 1; i < len; i++) n = n * 256 + b[off + i]!;
    return n;
  }
  const s = cstr(b, off, len).trim();
  if (s === '') return 0;
  if (!/^[0-7]+$/.test(s)) throw new Error(`bad number in tar header: ${JSON.stringify(s)}`);
  return parseInt(s, 8);
}

function checksumOk(h: Uint8Array): boolean {
  const stored = octal(h, 148, 8);
  let sum = 0;
  for (let i = 0; i < 512; i++) sum += i >= 148 && i < 156 ? 32 : h[i]!;
  return sum === stored;
}

function parsePax(data: Uint8Array): Record<string, string> {
  const out: Record<string, string> = {};
  let off = 0;
  while (off < data.length) {
    let sp = off;
    while (sp < data.length && data[sp] !== 0x20) sp++;
    const len = parseInt(dec.decode(data.subarray(off, sp)), 10);
    if (!(len > 0) || off + len > data.length) throw new Error('bad pax header');
    const rec = dec.decode(data.subarray(sp + 1, off + len - 1));
    const eq = rec.indexOf('=');
    if (eq > 0) out[rec.slice(0, eq)] = rec.slice(eq + 1);
    off += len;
  }
  return out;
}

/** Why a path from an archive may not be used, or null if it is a safe relative path. */
export function unsafeArchivePath(p: string): string | null {
  if (p === '') return 'empty name';
  if (p.includes('\0')) return 'NUL in name';
  if (p.includes('\\')) return 'backslash in name';
  if (p.startsWith('/')) return 'absolute path';
  if (/^[A-Za-z]:/.test(p)) return 'drive letter';
  const parts = p.replace(/\/+$/, '').split('/');
  for (const s of parts) {
    if (s === '..') return 'parent directory (..)';
    if (s === '' ) return 'empty path component';
  }
  return null;
}

/**
 * Read a tar archive (ustar, pax, GNU long names). Throws if the archive is malformed or names a
 * file outside its own root; links and special files are skipped, never followed.
 */
export function readTar(tar: Uint8Array, limits: { maxFiles?: number } = {}): TarContents {
  const files: TarEntry[] = [];
  const skipped: TarContents['skipped'] = [];
  let off = 0;
  let longName: string | null = null;
  let pax: Record<string, string> = {};
  const maxFiles = limits.maxFiles ?? 100_000;
  let ended = false;
  while (off + 512 <= tar.length) {
    const h = tar.subarray(off, off + 512);
    if (h.every((x) => x === 0)) {
      ended = true;
      break;
    }
    if (!checksumOk(h)) throw new Error(`tar header checksum mismatch at offset ${off}`);
    const type = String.fromCharCode(h[156]!) || '0';
    let size = octal(h, 124, 12);
    if (pax.size !== undefined) size = Number(pax.size);
    const dataStart = off + 512;
    const dataEnd = dataStart + size;
    if (!Number.isSafeInteger(size) || size < 0 || dataEnd > tar.length) throw new Error(`tar entry at offset ${off} runs past the end of the archive`);
    const data = tar.subarray(dataStart, dataEnd);
    off = dataStart + Math.ceil(size / 512) * 512;
    if (type === 'x') {
      pax = parsePax(data);
      continue;
    }
    if (type === 'g') continue;
    if (type === 'L') {
      longName = cstr(data, 0, data.length);
      continue;
    }
    if (type === 'K') continue;
    const magic = cstr(h, 257, 6);
    const prefix = magic.startsWith('ustar') ? cstr(h, 345, 155) : '';
    let name = pax.path ?? longName ?? (prefix ? `${prefix}/${cstr(h, 0, 100)}` : cstr(h, 0, 100));
    pax = {};
    longName = null;
    name = name.replace(/^(\.\/)+/, '');
    if (name === '' || name === '.') continue;
    const why = unsafeArchivePath(name);
    if (why) throw new Error(`archive entry ${JSON.stringify(name)}: ${why}`);
    if (type === '5') continue;
    if (type === '0' || type === '\0' || type === '7') {
      if (files.length >= maxFiles) throw new Error(`archive has more than ${maxFiles} files`);
      files.push({ path: name, data: data.slice(), mode: octal(h, 100, 8) });
      continue;
    }
    skipped.push({ path: name, reason: type === '2' ? 'symbolic link' : type === '1' ? 'hard link' : `entry type ${JSON.stringify(type)}` });
  }
  if (!ended && off < tar.length) throw new Error('truncated tar archive');
  return { files, skipped };
}
