/**
 * Completion in a `.bib` file (docs/09 §7, "Bibliography files"), the pure part: where the cursor
 * is (an entry type being typed, a field name, a value) and what to offer there: entry types; field
 * names suited to the entry's type (required, then optional, then others the file uses); in values,
 * names and values the project's `.bib` files already use, `@string` names, months, keys. The
 * editor's side is bib/write.ts. Pure.
 */

import type { BibBlock, BibEntry, BibValuePart } from './scan.ts';
import { entryTypes, groupWords, typeFields, type Dialect } from './types.ts';
import { KEY_FIELDS, NAME_FIELDS, VALUE_FIELDS, type BibValues } from './values.ts';

export type BibPlace =
  /** `@art|` where a block may start: `template` when nothing follows on the line. */
  | { kind: 'type'; from: number; to: number; template: boolean }
  /** A field name being typed in an entry; `equals`: an `=` follows already (only the name changes). */
  | { kind: 'name'; from: number; to: number; entry: BibEntry; equals: boolean }
  /**
   * In a value: `braced` inside `{…}` or `"…"` (from the part's first character inside), else a
   * bare word (`jan`, a macro, a number) or nothing yet after `=`.
   */
  | { kind: 'value'; field: string; from: number; to: number; braced: boolean; part: BibValuePart | null; entry: BibEntry };

const WORD = /[A-Za-z][\w:.+-]*$/;

/**
 * Where `pos` is. `block`: the block holding `pos` (from ≤ pos ≤ to), scanned, or null between
 * blocks; `before`/`after`: the text of `pos`'s line before and after it; `charBefore(at)`: the
 * character at a position (to look back past blank space).
 */
export function bibPlaceAt(block: BibBlock | null, pos: number, before: string, after: string, charBefore: (at: number) => string): BibPlace | null {
  // an entry type, where a block may begin
  const at = /^\s*(@[A-Za-z]*)$/.exec(before);
  if (at && (!block || block.kind === 'text' || block.from === pos - at[1]!.length)) {
    const from = pos - at[1]!.length;
    const rest = after.trim();
    return { kind: 'type', from, to: pos + (/^[A-Za-z]*/.exec(after)![0].length), template: rest === '' };
  }
  if (!block || block.kind !== 'entry') return null;
  const e = block;
  const bodyFrom = e.keyComma >= 0 ? e.keyComma + 1 : -1;
  if (bodyFrom < 0 || pos < bodyFrom || (e.closeAt >= 0 && pos > e.closeAt)) return null;
  // in a value?
  for (const f of e.fields) {
    const v = f.value;
    const field = f.name.toLowerCase();
    if (v) {
      for (const p of v.parts) {
        if ((p.kind === 'braced' || p.kind === 'quoted') && p.from < pos && pos < p.to) return { kind: 'value', field, from: p.from + 1, to: p.to - 1, braced: true, part: p, entry: e };
        if ((p.kind === 'macro' || p.kind === 'number') && p.from <= pos && pos <= p.to) return { kind: 'value', field, from: p.from, to: p.to, braced: false, part: p, entry: e };
      }
      if (f.eq >= 0 && pos > f.eq && pos <= v.from && /^\s*$/.test(before.slice(Math.max(0, before.length - (pos - f.eq - 1))))) return { kind: 'value', field, from: pos, to: pos, braced: false, part: null, entry: e };
    } else if (f.eq >= 0 && pos > f.eq) {
      // `name =` and nothing yet
      const between = before.slice(Math.max(0, before.length - (pos - f.eq - 1)));
      if (/^\s*$/.test(between)) return { kind: 'value', field, from: pos, to: pos, braced: false, part: null, entry: e };
    }
  }
  // a field name: a word (or nothing) after a comma, or at the start of a line after a value
  const word = WORD.exec(before)?.[0] ?? '';
  const from = pos - word.length;
  if (word === '' && !/^\s*$/.test(before)) {
    // nothing typed yet: only right after a comma, or at a line's start
    if (!/,\s*$/.test(before)) return null;
  }
  let k = from - 1;
  let newline = false;
  for (; k >= bodyFrom - 1; k--) {
    const c = charBefore(k);
    if (c === '\n') newline = true;
    else if (!/\s/.test(c)) break;
  }
  const prev = charBefore(k);
  if (prev !== ',' && !(newline && (prev === '}' || prev === '"' || /[\w]/.test(prev)))) return null;
  const tail = /^[\w:.+-]*/.exec(after)![0];
  return { kind: 'name', from, to: pos + tail.length, entry: e, equals: /^[\w:.+-]*\s*=/.test(after) };
}

// ---------------------------------------------------------------- what to offer

export interface BibOption {
  label: string;
  /** What goes in (the label when absent). */
  insert?: string;
  detail?: string;
  /** Where the list groups it: `Required`, `Optional`, `In this file`, `In the project`, … */
  section?: string;
  /** Higher first within a section (-99 to 99). */
  boost?: number;
  /** In place of the whole delimited value (a month in braces becomes the bare `jan`). */
  replacePart?: boolean;
}

/** Entry types for `@`: the dialect's, then types the file uses that are not among them. */
export function typeOptions(dialect: Dialect, used: ReadonlyMap<string, number> = new Map()): BibOption[] {
  const out: BibOption[] = [];
  const seen = new Set<string>();
  entryTypes(dialect).forEach((t, i) => {
    seen.add(t);
    const f = typeFields(t, dialect);
    out.push({ label: `@${t}`, detail: f && f.required.length ? f.required.map(groupWords).join(', ') : 'nothing required', boost: (used.get(t) ?? 0) > 0 ? 40 - i : -i });
  });
  for (const [t, n] of used) if (!seen.has(t) && /^[a-z][\w-]*$/.test(t)) out.push({ label: `@${t}`, detail: 'used in this file', boost: Math.min(n, 30) - 60 });
  out.push({ label: '@string', detail: 'an abbreviation: @string{name = {text}}', boost: -80 });
  return out;
}

/**
 * Field names for an entry of `type`: its required fields (a group's names each, with the others
 * named), then its optional ones, then other names the file uses; none the entry has already.
 */
export function nameOptions(type: string, dialect: Dialect, present: ReadonlySet<string>, fileNames: ReadonlyMap<string, number>): BibOption[] {
  const out: BibOption[] = [];
  const seen = new Set<string>(present);
  const t = typeFields(type, dialect) ?? typeFields(type, dialect === 'biblatex' ? 'bibtex' : 'biblatex');
  if (t) {
    t.required.forEach((grp, i) => {
      // a group one of whose names the entry has is satisfied: its other names are optional
      const done = grp.some((n) => present.has(n));
      for (const n of grp) {
        if (seen.has(n)) continue;
        seen.add(n);
        const others = grp.filter((x) => x !== n);
        out.push({ label: n, section: done ? 'Optional' : 'Required', detail: others.length ? `or ${groupWords(others)}` : undefined, boost: 100 - i });
      }
    });
    t.optional.forEach((n, i) => {
      if (seen.has(n)) return;
      seen.add(n);
      out.push({ label: n, section: 'Optional', boost: 50 - i - (fileNames.has(n) ? 0 : 20) });
    });
  }
  const rest = [...fileNames].filter(([n]) => !seen.has(n) && /^[a-z][\w:.+-]*$/.test(n)).sort((a, b) => b[1] - a[1]);
  rest.forEach(([n, count]) => out.push({ label: n, section: 'In this file', detail: `${count} ${count === 1 ? 'entry' : 'entries'}`, boost: Math.min(count, 99) }));
  return out;
}

export const MONTHS: readonly string[] = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** The most used first, as options of one section. */
function counted(m: ReadonlyMap<string, number> | undefined, section: string, limit = 500): BibOption[] {
  if (!m) return [];
  return [...m]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([v, n], i) => ({ label: v, section, detail: n > 1 ? `${n}×` : undefined, boost: Math.max(-99, -i) }));
}

/**
 * What to offer in a value of `place.field`: names (a whole name, as written), values used before,
 * months, keys, and in a bare value the `@string` names. `values`: the project's `.bib` files'.
 * In a bare place, a name or value goes in delimited (`delimiter` of the file's layout).
 */
export function valueOptions(place: Extract<BibPlace, { kind: 'value' }>, values: BibValues, delimiter: '{' | '"' = '{'): BibOption[] {
  const f = place.field;
  const wrap = (s: string): string => (delimiter === '"' && !/["{}]/.test(s) ? `"${s}"` : `{${s}}`);
  let out: BibOption[] = [];
  if (NAME_FIELDS.has(f)) out = counted(values.names, 'Names in the project');
  else if (VALUE_FIELDS.has(f)) {
    // journal and journaltitle, address and location, school and institution: one list
    const twins: Record<string, string> = { journal: 'journaltitle', journaltitle: 'journal', address: 'location', location: 'address', school: 'institution', institution: 'school' };
    const merged = new Map(values.values.get(f) ?? []);
    for (const [v, n] of values.values.get(twins[f] ?? '') ?? []) merged.set(v, (merged.get(v) ?? 0) + n);
    out = counted(merged, 'Used in the project');
  } else if (KEY_FIELDS.has(f)) out = values.keys.map((k) => ({ label: k, section: 'Keys' }));
  if (!place.braced) out = out.map((o) => ({ ...o, insert: wrap(o.label) }));
  if (f === 'month') {
    const months = MONTHS.map((m, i) => ({ label: m, detail: MONTH_NAMES[i], section: 'Months', boost: 12 - i, ...(place.braced ? { replacePart: true } : {}) }));
    out = [...months, ...out];
  }
  if (!place.braced) {
    const seen = new Set(MONTHS);
    const macros = values.macros.filter((m) => !seen.has(m.toLowerCase()));
    out.push(...macros.map((m) => ({ label: m, section: '@string', detail: 'abbreviation' })));
  }
  return out;
}

/** The fields an entry has, in lower case. */
export function presentFields(e: BibEntry, except?: { from: number; to: number }): Set<string> {
  const out = new Set<string>();
  for (const f of e.fields) if (!except || f.nameFrom !== except.from) out.add(f.name.toLowerCase());
  return out;
}
