/**
 * `latexminted`, minted 3's program, answered in-process by codehl (docs/17 §2) rather than run:
 * the files it reads and writes go through the runner's view of the overlay, as the engine sees
 * it, and its writes come back as outputs for the runner to put into the overlay.
 *
 * Names are TeX's: relative ones are in the job's directory (/p); absolute ones are the engine's
 * own (a file outside the project is named by its host path, which the view resolves as the
 * engine does). Writes go only under /p; minted never asks for others, and latexminted itself
 * refuses to write outside the working directory.
 */

import { createHash } from 'node:crypto';

import { latexminted, type MintedFiles } from '@texforge/codehl';

import { normalizePath } from '../hash.ts';
import type { ToolWorld } from '../tools/wasm.ts';

export interface BuiltinRun {
  status: number;
  stdout: string;
  /** Engine paths read (or looked for), in order, without repeats. */
  reads: string[];
  /** Engine paths written (their bytes) or removed (null): each path's last state. */
  outputs: Array<[string, Uint8Array | null]>;
}

const enc = new TextEncoder();

function enginePath(p: string): string {
  return normalizePath(p.startsWith('/') ? p : `/p/${p}`);
}

/**
 * Run latexminted with `args` over `view`. `find` is kpathsea's lookup (for `\inputminted` of a
 * file in a tree), as the runner's kpsewhich answers it.
 */
export function runLatexminted(args: readonly string[], view: ToolWorld, find?: (name: string) => string | null): BuiltinRun {
  const written = new Map<string, Uint8Array | null>();
  const reads: string[] = [];
  const seen = new Set<string>();
  const note = (p: string) => {
    if (!seen.has(p) && !written.has(p)) {
      seen.add(p);
      reads.push(p);
    }
  };
  const files: MintedFiles = {
    read(path) {
      const p = enginePath(path);
      if (written.has(p)) return written.get(p) ?? null;
      note(p);
      return view.kind(p) === 'file' ? view.read(p) : null;
    },
    write(path, text) {
      const p = enginePath(path);
      if (!p.startsWith('/p/')) throw new Error(`latexminted may not write ${path}`);
      written.set(p, enc.encode(text));
    },
    remove(path) {
      const p = enginePath(path);
      if (!p.startsWith('/p/')) return;
      if (written.get(p) === null) return;
      if (written.has(p) || view.kind(p) === 'file') written.set(p, null);
    },
    list(dir) {
      const d = enginePath(dir || '.');
      note(d);
      const names = new Set(view.list(d) ?? []);
      for (const [p, b] of written) {
        if (!p.startsWith(d + '/') || p.slice(d.length + 1).includes('/')) continue;
        if (b === null) names.delete(p.slice(d.length + 1));
        else names.add(p.slice(d.length + 1));
      }
      return names.size > 0 || view.kind(d) === 'dir' ? [...names].sort() : null;
    },
    md5: (data) => createHash('md5').update(data).digest('hex'),
    ...(find ? { find } : {}),
  };
  let r: { status: number; stdout: string };
  try {
    r = latexminted(args, files);
  } catch (e) {
    r = { status: 1, stdout: `latexminted: ${e instanceof Error ? e.message : String(e)}\n` };
  }
  return { ...r, reads, outputs: [...written] };
}
