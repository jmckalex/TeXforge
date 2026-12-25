/**
 * Tables in a buffer (docs/25 §1.1, §1.4): each table environment outside comments, verbatim text
 * and other tables, with what holds it (a float, `center`, `threeparttable`, `adjustbox`, a
 * `\resizebox`…), the float's captions and labels, and whether it lies in a macro's definition
 * (then it is typeset where the macro is used, and is not linked to its text here). Tables made by
 * a command (csvsimple, pgfplotstable, datatool) are found too, as generated. A table inside a
 * table's cell belongs to the outer one and is not listed.
 */
import type { Span } from './scan.ts';
import { argAt, beginAt, commentEnd, csAt, csEnd, envEnd, groupEnd, lineCounter, skipSpaces, verbEnd } from './scan.ts';
import { TABLE_ENVS } from './parse.ts';

export interface Container {
  /** An environment's name, or a command's (`\resizebox`) with its backslash. */
  name: string;
  from: number;
  to: number;
}

export interface FoundTable {
  /** environment: a table environment; generated: a command that makes a table from data. */
  kind: 'environment' | 'generated';
  /** The environment's name, or the command's (with its backslash). */
  env: string;
  from: number;
  to: number;
  closed: boolean;
  /** 1-based line of `from`. */
  line: number;
  inDefinition: boolean;
  /** What holds it, outermost first. */
  containers: Container[];
  /** The nearest float (`table`, `table*`, `sidewaystable`, `wraptable`, …) holding it, with its captions and labels. */
  float: { env: string; from: number; to: number; captions: Span[]; labels: Span[] } | null;
}

const VERBATIM = new Set(['verbatim', 'verbatim*', 'Verbatim', 'Verbatim*', 'lstlisting', 'minted', 'comment', 'filecontents', 'filecontents*', 'BVerbatim', 'LVerbatim', 'alltt', 'luacode', 'luacode*']);
const DEFINING = new Set(['def', 'gdef', 'edef', 'xdef', 'newcommand', 'renewcommand', 'providecommand', 'DeclareRobustCommand', 'NewDocumentCommand', 'RenewDocumentCommand', 'ProvideDocumentCommand', 'DeclareDocumentCommand', 'newenvironment', 'renewenvironment', 'NewDocumentEnvironment', 'RenewDocumentEnvironment', 'newsavebox', 'sbox', 'savebox']);
export const FLOATS: ReadonlySet<string> = new Set(['table', 'table*', 'sidewaystable', 'sidewaystable*', 'wraptable', 'SCtable', 'margintable', 'figure', 'figure*', 'subtable', 'longtable']);
/** Commands whose last argument may hold a table: containers. */
const BOXES: Readonly<Record<string, number>> = { resizebox: 3, 'resizebox*': 3, scalebox: 2, adjustbox: 2, rotatebox: 2, makebox: 1, parbox: 2, fbox: 1, framebox: 1, colorbox: 2, raisebox: 2, centerline: 1, mbox: 1 };
/** Commands that make a whole table from a data file or database. */
const GENERATORS: ReadonlySet<string> = new Set(['pgfplotstabletypeset', 'pgfplotstabletypesetfile', 'csvautotabular', 'csvautobooktabular', 'csvautolongtable', 'csvautobooklongtable', 'DTLdisplaydb', 'DTLdisplaylongdb']);

/** The end of a definition command's arguments starting at i (after its name). */
function definitionEnd(s: string, i: number, name: string): number {
  let j = i;
  if (s[j] === '*') j++;
  const tex = name === 'def' || name === 'gdef' || name === 'edef' || name === 'xdef';
  for (;;) {
    let k = j;
    while (k < s.length && (s[k] === ' ' || s[k] === '\t' || (s[k] === '\n' && s[k + 1] !== '\n'))) k++;
    const c = s[k];
    if (c === '{' || c === '[') {
      const g = groupEnd(s, k);
      if (g < 0) return s.length;
      j = g;
      if (tex && c === '{') return j;
    } else if (c === '\\' && j === i + (s[i] === '*' ? 1 : 0)) j = k + 1 + (csAt(s, k)?.length ?? 0);
    else if (tex && c === '#') j = k + 2;
    else if (tex && c !== undefined && k < s.length) j = k + 1;
    else return j;
  }
}

/** A `\csvreader[…]` whose options ask for a whole table (`tabular=`, `longtable=`, `centered tabular=`…). */
function csvTable(s: string, i: number, after: number): number {
  const at = skipSpaces(s, after);
  if (s[at] !== '[') return -1;
  const a = argAt(s, at);
  if (!a || !/(?:^|[,\s])(?:centered\s+)?(?:tabular|tabularray|longtable|tabbing|tabular\*)\s*=/.test(s.slice(a.inner.from, a.inner.to))) return -1;
  let k = a.span.to;
  for (let n = 0; n < 3; n++) {
    const b = skipSpaces(s, k);
    if (s[b] !== '{') return -1;
    const g = groupEnd(s, b);
    if (g < 0) return -1;
    k = g;
  }
  return k;
}

/** The tables of a buffer, in order. */
export function tablesIn(s: string): FoundTable[] {
  const out: FoundTable[] = [];
  const defs: Span[] = [];
  const boxes: Container[] = [];
  const stack: Container[] = [];
  const lineOf = lineCounter(s);
  const inDef = (at: number): boolean => defs.some((d) => d.from <= at && at < d.to);
  const found = (kind: FoundTable['kind'], env: string, from: number, to: number, closed: boolean): void => {
    const containers = [...stack.map((c) => ({ ...c })), ...boxes.filter((b) => b.from < from && to <= b.to)].sort((a, b) => a.from - b.from);
    let float: FoundTable['float'] = null;
    for (let k = containers.length - 1; k >= 0; k--) {
      const c = containers[k]!;
      if (!FLOATS.has(c.name)) continue;
      float = { env: c.name, from: c.from, to: c.to, captions: [], labels: [] };
      break;
    }
    if (float) {
      // captions and labels of the float outside the table itself
      const re = /\\(caption|label)(?![A-Za-z@])\*?/g;
      re.lastIndex = float.from;
      for (let m = re.exec(s); m && m.index < float.to; m = re.exec(s)) {
        if (m.index >= from && m.index < to) continue;
        let k = skipSpaces(s, re.lastIndex);
        if (s[k] === '[') k = skipSpaces(s, groupEnd(s, k) < 0 ? k : groupEnd(s, k));
        const a = s[k] === '{' ? argAt(s, k) : null;
        if (a) (m[1] === 'caption' ? float.captions : float.labels).push(a.span);
      }
    }
    out.push({ kind, env, from, to, closed, line: lineOf(from), inDefinition: inDef(from), containers, float });
  };
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (c === '%') {
      i = commentEnd(s, i);
      continue;
    }
    if (c !== '\\') continue;
    const name = csAt(s, i);
    if (name === null) continue;
    const after = csEnd(i, name);
    if (name === 'verb') {
      i = verbEnd(s, i) - 1;
      continue;
    }
    if (DEFINING.has(name)) {
      defs.push({ from: after, to: definitionEnd(s, after, name) });
      i = after - 1;
      continue;
    }
    if (BOXES[name] !== undefined) {
      // the last argument of a box command is a container while it is open
      let k = after;
      if (s[k] === '*') k++;
      let last: Span | null = null;
      let mandatory = 0;
      while (mandatory < BOXES[name]!) {
        const at = skipSpaces(s, k);
        if (s[at] === '[') {
          const g = groupEnd(s, at);
          if (g < 0) break;
          k = g;
          continue;
        }
        if (s[at] !== '{') break;
        const g = groupEnd(s, at);
        if (g < 0) break;
        last = { from: at, to: g };
        k = g;
        mandatory++;
      }
      if (mandatory < BOXES[name]!) last = null;
      if (last) boxes.push({ name: `\\${name}`, from: i, to: last.to });
      i = after - 1;
      continue;
    }
    if (GENERATORS.has(name) || name === 'csvreader') {
      let to = -1;
      if (name === 'csvreader') to = csvTable(s, i, after);
      else {
        let k = skipSpaces(s, after);
        if (s[k] === '[') k = skipSpaces(s, groupEnd(s, k) < 0 ? k : groupEnd(s, k));
        if (s[k] === '{') to = groupEnd(s, k);
        else if (s[k] === '\\') to = csEnd(k, csAt(s, k) ?? '');
      }
      if (to > 0) {
        found('generated', `\\${name}`, i, to, true);
        i = to - 1;
      } else i = after - 1;
      continue;
    }
    if (name === 'begin') {
      const b = beginAt(s, i);
      if (!b) continue;
      if (VERBATIM.has(b.name)) {
        const e = envEnd(s, b.name, b.after);
        i = e < 0 ? s.length : e + b.name.length + 5;
        continue;
      }
      if (TABLE_ENVS[b.name] !== undefined) {
        const e = envEnd(s, b.name, b.after);
        const to = e < 0 ? s.length : e + `\\end{${b.name}}`.length;
        found('environment', b.name, i, to, e >= 0);
        i = to - 1;
        continue;
      }
      const e = envEnd(s, b.name, b.after);
      if (b.name !== 'document') stack.push({ name: b.name, from: i, to: e < 0 ? s.length : e + `\\end{${b.name}}`.length });
      i = b.after - 1;
      continue;
    }
    if (name === 'end') {
      const b = beginAt(s, i, 'end');
      if (b) {
        for (let k = stack.length - 1; k >= 0; k--)
          if (stack[k]!.name === b.name) {
            stack.length = k;
            break;
          }
        i = b.after - 1;
      }
      continue;
    }
    i = after - 1;
  }
  return out;
}

/** The table at an offset of the buffer (the cursor in it), or null. */
export function tableAt(s: string, offset: number): FoundTable | null {
  return tablesIn(s).find((t) => t.from <= offset && offset <= t.to) ?? null;
}

