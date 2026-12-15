/**
 * The file list of an asar archive, read from its header (no dependency): a 16-byte Chromium
 * pickle prefix, then the header JSON, `{ files: { name: { files } | { size, offset, … } } }`.
 */

import { closeSync, openSync, readSync } from 'node:fs';

interface AsarNode {
  files?: Record<string, AsarNode>;
  size?: number;
  link?: string;
  unpacked?: boolean;
}

/** The header's JSON text, as stored (Electron's asar integrity hash is SHA-256 of it). */
export function readAsarHeaderText(file: string): string {
  const fd = openSync(file, 'r');
  try {
    const prefix = Buffer.alloc(16);
    readSync(fd, prefix, 0, 16, 0);
    const jsonLength = prefix.readUInt32LE(12);
    const json = Buffer.alloc(jsonLength);
    readSync(fd, json, 0, jsonLength, 16);
    return json.toString('utf8');
  } finally {
    closeSync(fd);
  }
}

export function readAsarHeader(file: string): AsarNode {
  return JSON.parse(readAsarHeaderText(file)) as AsarNode;
}

/** Every entry of the archive: files with their size, links marked, sorted by path. */
export function listAsar(file: string): Array<{ path: string; size: number; unpacked: boolean; link?: string }> {
  const out: Array<{ path: string; size: number; unpacked: boolean; link?: string }> = [];
  const walk = (node: AsarNode, prefix: string): void => {
    for (const [name, child] of Object.entries(node.files ?? {})) {
      const p = prefix ? `${prefix}/${name}` : name;
      if (child.files) walk(child, p);
      else out.push({ path: p, size: child.size ?? 0, unpacked: child.unpacked === true, ...(child.link ? { link: child.link } : {}) });
    }
  };
  walk(readAsarHeader(file), '');
  return out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}
