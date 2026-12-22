/**
 * Where the project cites each key (docs/09 §7, "Bibliography files"): the "cited here" marks
 * in a `.bib` file's margin list these. Read from the TeX sources as they stand (open buffers
 * with their unsaved edits), with the same reading of citation commands as Rename and the hover
 * previews (key-sites.ts): comments and verbatim text cite nothing. `\nocite{*}`, which puts
 * every entry in the bibliography, is kept apart (`star`). Pure.
 */

import { texKeySites } from '../key-sites.ts';

/** One citation of a key: the file, its line (1-based), and the line's text around it. */
export interface CiteUse {
  key: string;
  file: string;
  line: number;
  snippet: string;
}

export interface Citations {
  /** By key, as written (BibTeX warns about a key cited in another case; biber does not find it). */
  byKey: ReadonlyMap<string, readonly CiteUse[]>;
  /** Each `\nocite{*}`. */
  star: readonly CiteUse[];
}

export const NO_CITATIONS: Citations = { byKey: new Map(), star: [] };

const NOCITE_ALL = /\\nocite\s*\{\s*\*\s*\}/g;

/** The line's text round `from`–`to`, cut to a readable length. */
function snippetAt(text: string, lineFrom: number, from: number, to: number): string {
  let lineTo = text.indexOf('\n', from);
  if (lineTo < 0) lineTo = text.length;
  const a = Math.max(lineFrom, from - 40);
  const b = Math.min(lineTo, to + 50);
  return `${a > lineFrom ? '…' : ''}${text.slice(a, b).trim()}${b < lineTo ? '…' : ''}`.replace(/\s+/g, ' ');
}

/** Where `\nocite{*}` is written outside comments. */
function nociteAll(text: string): Array<{ from: number; to: number }> {
  const out: Array<{ from: number; to: number }> = [];
  if (!text.includes('nocite')) return out;
  for (const m of text.matchAll(NOCITE_ALL)) {
    const at = m.index;
    const lineFrom = text.lastIndexOf('\n', at - 1) + 1;
    // a % before it on its line (not \%) makes it a comment
    if (/(^|[^\\])%/.test(text.slice(lineFrom, at))) continue;
    out.push({ from: at, to: at + m[0].length });
  }
  return out;
}

/** Every citation in a TeX source, in order; `\nocite{*}` as the key `*`. */
export function citeUsesOf(text: string, file: string): CiteUse[] {
  const sites: Array<{ key: string; from: number; to: number }> = texKeySites(text).filter((s) => s.kind === 'cite' && s.role === 'reference' && !s.comment);
  for (const s of nociteAll(text)) sites.push({ key: '*', ...s });
  sites.sort((a, b) => a.from - b.from);
  const out: CiteUse[] = [];
  let line = 1;
  let lineFrom = 0;
  for (const s of sites) {
    for (let nl = text.indexOf('\n', lineFrom); nl !== -1 && nl < s.from; nl = text.indexOf('\n', nl + 1)) {
      line++;
      lineFrom = nl + 1;
    }
    out.push({ key: s.key, file, line, snippet: snippetAt(text, lineFrom, s.from, s.to) });
  }
  return out;
}

/** The citations of several files gathered by key. */
export function gatherCitations(uses: Iterable<readonly CiteUse[]>): Citations {
  const byKey = new Map<string, CiteUse[]>();
  const star: CiteUse[] = [];
  for (const list of uses) {
    for (const u of list) {
      if (u.key === '*') {
        star.push(u);
        continue;
      }
      const l = byKey.get(u.key);
      if (l) l.push(u);
      else byKey.set(u.key, [u]);
    }
  }
  return { byKey, star };
}

/** A string that is the same exactly when two gatherings are (to tell whether anything changed). */
export function citationsSignature(c: Citations): string {
  const parts: string[] = [];
  for (const [k, l] of c.byKey) for (const u of l) parts.push(`${k}\u0001${u.file}\u0001${u.line}\u0001${u.snippet}`);
  for (const u of c.star) parts.push(`*\u0001${u.file}\u0001${u.line}`);
  return parts.join('\u0002');
}
