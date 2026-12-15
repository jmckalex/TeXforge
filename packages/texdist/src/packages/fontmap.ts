/**
 * The font map of the per-user tree (docs/10 §4, step 3). pdfTeX and LuaTeX read `pdftex.map`,
 * which TeX Live's updmap assembles from the `Map` and `MixedMap` files of every installed font
 * package. The per-user tree comes first in TEXMF, so a `pdftex.map` there replaces the base
 * tree's: it is the base map followed by the map files of the packages installed on demand.
 */
import * as fs from 'node:fs';
import * as nodePath from 'node:path';
import { createHash } from 'node:crypto';
import type { UserTreeState } from '../usertree.ts';
import { writeFileAtomic } from '../usertree.ts';

/** Where updmap puts pdftex.map, relative to a tree (TeX Live: TEXMFSYSVAR). */
export const PDFTEX_MAP = 'fonts/map/pdftex/updmap/pdftex.map';

export interface BaseMap {
  /** Where it came from (host path or description), recorded in the header. */
  source: string;
  bytes: Uint8Array;
}

/** The text of the per-user pdftex.map, or null if no installed package registers a map. */
export function composeFontMap(treeDir: string, state: UserTreeState, base: BaseMap | null, findMap?: (file: string) => Uint8Array | null): { text: string; missing: string[] } | null {
  const parts: string[] = [];
  const missing: string[] = [];
  const names = Object.keys(state.packages).sort();
  for (const name of names) {
    const pkg = state.packages[name]!;
    for (const m of pkg.maps) {
      if (m.kind === 'KanjiMap') continue; // dvipdfmx's kanjix.map; not read by pdfTeX
      const own = pkg.files.find((f) => f.endsWith('/' + m.file));
      let bytes: Uint8Array | null = null;
      if (own) {
        try {
          bytes = fs.readFileSync(nodePath.join(treeDir, ...own.split('/')));
        } catch {
          bytes = null;
        }
      }
      bytes ??= findMap?.(m.file) ?? null;
      if (!bytes) {
        missing.push(m.file);
        continue;
      }
      parts.push(`% ${m.kind} ${m.file} (${name})\n` + new TextDecoder().decode(bytes).replace(/\n?$/, '\n'));
    }
  }
  if (parts.length === 0) return null;
  const head = [
    '% pdftex.map of the TeXforge per-user tree. Generated; do not edit.',
    `% Base: ${base ? `${base.source} (sha256 ${createHash('sha256').update(base.bytes).digest('hex').slice(0, 16)})` : 'none found'}`,
    '',
  ].join('\n');
  const baseText = base ? new TextDecoder().decode(base.bytes).replace(/\n?$/, '\n') : '';
  return { text: head + baseText + parts.join(''), missing };
}

/**
 * Write (or remove) the per-user pdftex.map. Returns the map files that could not be found.
 * The caller updates ls-R afterwards.
 */
export function writeFontMap(treeDir: string, state: UserTreeState, base: BaseMap | null, findMap?: (file: string) => Uint8Array | null): string[] {
  const file = nodePath.join(treeDir, ...PDFTEX_MAP.split('/'));
  const composed = composeFontMap(treeDir, state, base, findMap);
  if (!composed) {
    fs.rmSync(file, { force: true });
    return [];
  }
  fs.mkdirSync(nodePath.dirname(file), { recursive: true });
  writeFileAtomic(file, composed.text);
  return composed.missing;
}
