/**
 * What a `.bib` file already uses, for completion inside entries (docs/09 §7, "Bibliography
 * files"): its keys, entry types and field names; the names in its name fields, whole and as
 * written, so that a name is spelt the same way everywhere; the values of fields such as
 * `journal` and `publisher`; its `@string` names. Collected once per scan; several files'
 * collections merge. Pure.
 */

import { splitNames } from '../assist/bib.ts';
import type { BibScan, BibValue } from './scan.ts';

/** Fields that hold names (`Last, First and …`). */
export const NAME_FIELDS: ReadonlySet<string> = new Set([
  'author', 'editor', 'bookauthor', 'translator', 'editora', 'editorb', 'editorc', 'annotator', 'commentator', 'introduction', 'foreword', 'afterword', 'holder',
]);

/** Fields whose whole values are offered again (the same journal, publisher, place). */
export const VALUE_FIELDS: ReadonlySet<string> = new Set([
  'journal', 'journaltitle', 'booktitle', 'publisher', 'address', 'location', 'school', 'institution', 'organization', 'series', 'howpublished',
]);

/** Fields whose value is a key. */
export const KEY_FIELDS: ReadonlySet<string> = new Set(['crossref', 'xref']);

export interface BibValues {
  /** Keys as written, in file order. */
  keys: string[];
  /** Field names (lower case) and how many entries use each. */
  fieldNames: Map<string, number>;
  /** Names as written (blank space made single), and how often. */
  names: Map<string, number>;
  /** Per field of `VALUE_FIELDS`: values as written between their delimiters, and how often. */
  values: Map<string, Map<string, number>>;
  /** `@string` names as written. */
  macros: string[];
}

export function emptyValues(): BibValues {
  return { keys: [], fieldNames: new Map(), names: new Map(), values: new Map(), macros: [] };
}

const bump = (m: Map<string, number>, k: string, n = 1): void => {
  m.set(k, (m.get(k) ?? 0) + n);
};

/** The text inside a value of one braced or quoted part, or null. */
function single(v: BibValue | null): string | null {
  if (!v || v.parts.length !== 1) return null;
  const p = v.parts[0]!;
  return p.kind === 'braced' || p.kind === 'quoted' ? p.inner : null;
}

/** What one scanned file uses. */
export function collectValues(scan: BibScan): BibValues {
  const out = emptyValues();
  for (const b of scan.blocks) {
    if (b.kind === 'string') {
      for (const f of b.fields) out.macros.push(f.name);
      continue;
    }
    if (b.kind !== 'entry') continue;
    if (b.key) out.keys.push(b.key);
    for (const f of b.fields) {
      const name = f.name.toLowerCase();
      bump(out.fieldNames, name);
      const inner = single(f.value);
      if (inner === null) continue;
      if (NAME_FIELDS.has(name)) {
        for (const n of splitNames(inner)) {
          const one = n.replace(/\s+/g, ' ');
          if (one.toLowerCase() !== 'others' && one.length <= 120) bump(out.names, one);
        }
      } else if (VALUE_FIELDS.has(name)) {
        const v = inner.replace(/\s+/g, ' ').trim();
        if (v === '' || v.length > 200) continue;
        let m = out.values.get(name);
        if (!m) out.values.set(name, (m = new Map()));
        bump(m, v);
      }
    }
  }
  return out;
}

/** Several files' collections as one (counts added; keys and macros in order, each once). */
export function mergeValues(list: readonly BibValues[]): BibValues {
  if (list.length === 1) return list[0]!;
  const out = emptyValues();
  const keys = new Set<string>();
  const macros = new Set<string>();
  for (const v of list) {
    for (const k of v.keys) keys.add(k);
    for (const k of v.macros) macros.add(k);
    for (const [k, n] of v.fieldNames) bump(out.fieldNames, k, n);
    for (const [k, n] of v.names) bump(out.names, k, n);
    for (const [f, m] of v.values) {
      let o = out.values.get(f);
      if (!o) out.values.set(f, (o = new Map()));
      for (const [k, n] of m) bump(o, k, n);
    }
  }
  out.keys = [...keys];
  out.macros = [...macros];
  return out;
}
