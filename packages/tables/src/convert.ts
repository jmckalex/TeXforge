/**
 * Converting a column between text, siunitx's `S` and dcolumn's `D` (docs/25 §4, stage 6), as a
 * minimal list of replacements:
 *
 * - **to S**: the spec entry becomes `S[table-format=…]` (with the options that keep the column's
 *   look: a decimal comma, a thousands separator, bracketed negatives, separate uncertainties,
 *   explicit plus signs, parentheses round standard errors); headers, missing values and text are
 *   braced; numbers are written as siunitx reads them (a bare `-`, no `$`, `e5`).
 * - **to D**: `D{<in>}{<out>}{<left>.<right>}` (or the document's own `d{…}`); text cells go in
 *   `\multicolumn{1}{c}{…}`; numbers are written as dcolumn sets them (dcolumn.ts).
 * - **to text** (`r`, `c`, `l`): the letter; the braces or `\multicolumn{1}{c}{…}` the conversion put
 *   on come off; numbers are written for text (a minus as `$-$` by default, `\pm` in math), with
 *   the decimal comma and separators the `S` options or the D column printed.
 *
 * Each result says what the document needs (`siunitx`, `dcolumn`), which rows were wrapped or
 * unwrapped (so that the way back is exact), and notes for the window.
 */
import type { AnalyzeOptions, ColumnNumbers } from './columns.ts';
import { analyzeColumn, bodyNumbers, formatOf, formatText, parseFormat } from './columns.ts';
import { okResult, refusal, withPadding, overlapping } from './cellwrite.ts';
import { boldNumber, dPlacesFor, dPlacesOfNumbers, formatForPlaces } from './dcolumn.ts';
import type { EditResult, Replacement } from './edit.ts';
import type { ColumnKind, Target } from './forms.ts';
import { optionValue, rewriteNumber, unbraced } from './forms.ts';
import type { Grid } from './grid.ts';
import { mannerOf } from './manner.ts';
import type { NumberReading, SignStyle } from './numbers.ts';
import type { Span } from './scan.ts';
import { tablesIn } from './find.ts';
import { parseTable } from './parse.ts';
import { columnTypesIn } from './spec.ts';

export interface ConvertOptions extends AnalyzeOptions {
  /** A text target's letter (`r` by default). */
  letter?: string;
  /** A text target's sign style (`math` by default; `paren` when the S column bracketed its negatives). */
  sign?: SignStyle;
  /** A text target's group separator (null: none); default as the S column prints (`\,` from five digits) or as written. */
  group?: string | null;
  /** A text target's decimal marker (`.`, `,`, `{,}`); default the one the S or D column prints. */
  marker?: string;
  /** A text target's uncertainties (compact by default from D, which writes them so; as written otherwise). */
  uncertainty?: { style: 'compact' | 'separate'; pm?: string };
  /** A text target's exponents (`times` by default from S, as siunitx prints them; else as written). */
  exponent?: 'e' | 'times';
  /** siunitx's version, for option names (`uncertainty-mode=separate` in 3, `separate-uncertainty` in 2). */
  version?: 2 | 3;
  /** For D: a column type of the document's standing for `D{in}{out}{#1}`, written instead (`d`). */
  dType?: string;
  /** Rows whose braces or `\multicolumn{1}{c}{…}` to take off, going back; default: headers, missing values and text. */
  unwrap?: readonly number[];
  /** Keep the column's look with options (true by default). */
  keepLook?: boolean;
}

export type NumbersEdit =
  | { ok: true; replacements: Replacement[]; needs: string[]; notes: string[]; wrapped: number[]; spec: string }
  | { ok: false; why: string };

/** Why a column's spec entry cannot be rewritten, or null. */
function specRefusal(g: Grid, col: number): string | null {
  if (g.table.begin === null) return 'not a table environment';
  if (g.uncounted) return 'the column spec cannot be counted';
  const shown = g.rows.find((r) => r.shown);
  if (shown) return `a row is shown, not editable: ${shown.shown}`;
  // stage 7: tabularray takes S through its siunitx library and refuses \multicolumn
  if (g.table.tblr) return "a tblr table: its S column type is tabularray's siunitx library's (a later stage)";
  const c = g.table.columns[col];
  if (!c) return `no column ${col + 1}`;
  if (c.entry.columns !== 1) return 'a column made by a column type of several columns';
  if (c.repeats.length > 1) return 'a column inside a nested *{…}{…}';
  const R = c.repeats[0]?.entry;
  if (R && (R.count === null || R.entries.filter((e) => e.kind === 'column').length !== 1 || R.entries.some((e) => e.kind === 'repeat'))) return 'a column inside a repeated group of several columns';
  return null;
}

/** The replacement of column `col`'s spec entry by `text` (a repeat of one column unrolled round it). */
function specReplacement(g: Grid, col: number, text: string, dropMath: boolean): Replacement {
  const s = g.table.text;
  const c = g.table.columns[col]!;
  const e = c.entry;
  const mathOnly = (a: { inner: Span }): boolean => /^\s*(\$|\\\(|\\\))\s*$/.test(s.slice(a.inner.from, a.inner.to));
  const whole = dropMath && (e.pre.length > 0 || e.post.length > 0) && e.pre.every(mathOnly) && e.post.every(mathOnly);
  const R = c.repeats[0]?.entry;
  if (!R) return whole ? { from: e.span.from, to: e.span.to, insert: text } : { from: e.core.from, to: e.core.to, insert: text };
  const unit = s.slice(R.body.inner.from, R.body.inner.to);
  const k = c.repeats[0]!.copy;
  return { from: R.span.from, to: R.span.to, insert: `${unit.repeat(k)}${text}${unit.repeat(R.count! - k - 1)}` };
}

/** The column's numbers' table-format as siunitx needs it, and the options that keep the column's look. */
function sOptions(a: ColumnNumbers, o: ConvertOptions): { list: string[]; notes: string[]; braceEnclosed: boolean } {
  const nums = bodyNumbers(a).map((x) => x.n);
  // from D: the table-format its places stand for
  const f = a.kind.kind === 'D' ? formatForPlaces(a.kind.places, formatOf(nums)!) : formatOf(nums)!;
  const notes: string[] = [];
  const extra: string[] = [];
  const m = a.manner;
  const keep = o.keepLook ?? true;
  const compact = nums.some((n) => n.uncertainty?.style === 'compact');
  const enclosed = nums.some((n) => n.enclosed);
  const braceEnclosed = enclosed && compact;
  if (braceEnclosed) {
    f.before = '';
    f.after = f.after === '{)}' ? '' : f.after;
  }
  if (keep) {
    const out = a.kind.kind === 'D' && a.kind.output !== a.kind.input ? a.kind.output : a.decimal === ',' ? ',' : null;
    if (out) {
      extra.push(`output-decimal-marker={${unbraced(out)}}`);
      notes.push(`the decimal marker ${unbraced(out)} kept with output-decimal-marker`);
    }
    const sep = m.group === ',' || m.group === '{,}' ? ',' : m.group === '.' || m.group === '{.}' ? '.' : m.group === "'" ? "'" : m.group === '~' ? '~' : null;
    if (sep) extra.push(`group-separator={${sep}}`);
    if (m.group && m.groupMin <= 4) extra.push('group-minimum-digits=4');
    if (sep || (m.group && m.groupMin <= 4)) notes.push('the thousands separator kept with group-separator and group-minimum-digits');
    // siunitx groups five digits or more on both sides of the marker by default: ungrouped numbers stay so
    // (a number in \num or \qty was grouped by siunitx already)
    const plain = nums.filter((n) => !n.wrappers.some((w) => w.name === '\\num' || w.name === '\\qty' || w.name === '\\SI'));
    const longInt = plain.some((n) => n.integer.length >= 5);
    const longDec = plain.some((n) => (n.decimals ?? '').length >= 5);
    if (!m.group && (longInt || longDec)) {
      extra.push((o.version ?? 3) === 2 ? 'group-digits=false' : 'group-digits=none');
      notes.push('long numbers kept ungrouped with group-digits');
    } else if (m.group && longDec) extra.push('group-digits=integer');
    if (nums.some((n) => n.sign?.style === 'paren')) {
      extra.push('bracket-negative-numbers');
      notes.push('negatives in parentheses written as -1.2 with bracket-negative-numbers');
    }
    if (m.uncertainty === 'separate') extra.push((o.version ?? 3) === 2 ? 'separate-uncertainty' : 'uncertainty-mode=separate');
    if (m.plus) extra.push('retain-explicit-plus');
  }
  if (enclosed && !compact) {
    extra.push('input-open-uncertainty=', 'input-close-uncertainty=');
    notes.push('numbers in parentheses (standard errors) kept, with ( and ) read as text');
  }
  return { list: [`table-format=${formatText(f)}`, ...extra], notes, braceEnclosed };
}

/** The D column's separators and places for the column's numbers. */
function dSpec(a: ColumnNumbers, o: ConvertOptions): { text: string; notes: string[] } {
  const nums = bodyNumbers(a).map((x) => x.n);
  const k = a.kind;
  const input = a.decimal;
  // dcolumn sets the output separator in braces itself (`${#2}`): a comma needs none
  let output: string = input;
  let f = formatOf(nums)!;
  if (k.kind === 'S') {
    const dm = unbraced(optionValue(k.options, 'output-decimal-marker'));
    if (dm) output = dm;
    const tf = optionValue(k.options, 'table-format');
    const parsed = tf ? parseFormat(unbraced(tf) ?? '') : null;
    if (parsed) f = { ...f, integer: Math.max(parsed.integer, f.integer), decimals: Math.max(parsed.decimals, f.decimals), sign: parsed.sign || f.sign };
  }
  // from S: the places the table-format stands for; from text: the cells' own widths
  const places = k.kind === 'S' ? dPlacesFor(f, { bold: nums.some(boldNumber) }) : dPlacesOfNumbers(nums);
  const notes = [places === '-1' ? 'exponents: the separator centred (-1)' : `places ${places}: digits left and right of the separator, so the numbers sit as a block centred under the header`];
  const alias = o.dType ?? (o.types ? [...o.types].find(([, t]) => t.args === 1 && new RegExp(`^\\s*D\\s*\\{\\s*${escape(input)}\\s*\\}\\s*\\{\\s*${escape(output)}\\s*\\}\\s*\\{\\s*#1\\s*\\}\\s*$`).test(t.body))?.[0] : undefined);
  return { text: alias ? `${alias}{${places}}` : `D{${input}}{${output}}{${places}}`, notes };
}

const escape = (t: string): string => t.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');

/** The text target's options from the column it leaves: its sign style, decimal marker and separators as the column printed them. */
function textTarget(k: ColumnKind, o: ConvertOptions): Extract<Target, { kind: 'text' }> {
  if (k.kind === 'S') {
    const marker = unbraced(optionValue(k.options, 'output-decimal-marker'));
    const group = unbraced(optionValue(k.options, 'group-separator'));
    const min = optionValue(k.options, 'group-minimum-digits');
    const digits = optionValue(k.options, 'group-digits');
    const off = digits === 'none' || digits === 'false';
    const brackets = optionValue(k.options, 'bracket-negative-numbers');
    return {
      kind: 'text', sign: o.sign ?? (brackets !== undefined && brackets !== 'false' ? 'paren' : 'math'), exponent: o.exponent ?? 'times', ...(o.uncertainty ? { uncertainty: o.uncertainty } : {}),
      ...(o.marker ? { marker: o.marker } : marker === ',' || marker === '.' ? { marker } : {}),
      // siunitx groups integers of five digits or more with `\,` unless told otherwise
      ...(o.group !== undefined ? { group: o.group } : off ? { group: null } : { group: group ?? '\\,', groupMin: min ? Number(min) : 5 }),
    };
  }
  if (k.kind === 'D') {
    const out = unbraced(k.output) ?? k.output;
    return { kind: 'text', sign: o.sign ?? 'math', ...(o.exponent ? { exponent: o.exponent } : {}), ...(o.uncertainty ? { uncertainty: o.uncertainty } : {}), ...(o.marker ? { marker: o.marker } : out !== k.input && (out === ',' || out === '.') ? { marker: out } : {}) };
  }
  return { kind: 'text', sign: o.sign ?? 'math', ...(o.exponent ? { exponent: o.exponent } : {}), ...(o.uncertainty ? { uncertainty: o.uncertainty } : {}) };
}

/** Options an `S` column has that a text or D column cannot keep. */
function droppedOptions(k: ColumnKind): string[] {
  if (k.kind !== 'S') return [];
  const kept = new Set(['table-format', 'output-decimal-marker', 'group-separator', 'group-minimum-digits', 'group-digits', 'bracket-negative-numbers', 'uncertainty-mode', 'separate-uncertainty', 'retain-explicit-plus', 'input-open-uncertainty', 'input-close-uncertainty', 'table-number-alignment', 'table-text-alignment', 'table-alignment', 'table-alignment-mode']);
  return k.options.filter((x) => !kept.has(x.key)).map((x) => x.key);
}

/**
 * Convert column `col` to `S`, `D` or a text letter. Refused for a column already of that kind, a
 * column without numbers (to S or D), and a spec the grid cannot vouch for.
 */
export function convertColumn(g: Grid, col: number, to: 'S' | 'D' | 'text', o: ConvertOptions = {}): NumbersEdit {
  const why = specRefusal(g, col);
  if (why) return refusal(why);
  const s = g.table.text;
  const a = analyzeColumn(g, col, o);
  const from = a.kind.kind;
  if (from === to) return refusal(to === 'text' ? 'not an S or D column' : `already ${to === 'S' ? 'an S' : 'a D'} column`);
  if (to !== 'text' && a.numbers === 0) return refusal('the column has no numbers');
  const m = mannerOf(g);
  const reps: Replacement[] = [];
  const notes: string[] = [];
  const wrapped: number[] = [];
  let rewritten = 0;
  // the spec
  let spec: string;
  let braceEnclosed = false;
  if (to === 'S') {
    const so = sOptions(a, o);
    spec = `S[${so.list.join(', ')}]`;
    notes.push(...so.notes);
    braceEnclosed = so.braceEnclosed;
    if (from === 'D') notes.push('table-format from the D column\'s places and the numbers');
  } else if (to === 'D') {
    const d = dSpec(a, o);
    spec = d.text;
    notes.push(...d.notes);
    if (bodyNumbers(a).some((x) => x.n.sign?.style === 'paren')) notes.push('negatives in parentheses written with a minus: in a D column the ) would stand where the separator goes');
  } else spec = o.letter ?? 'r';
  const shown = a.kind.kind === 'D' ? unbraced(a.kind.output) : a.kind.kind === 'S' ? unbraced(optionValue(a.kind.options, 'output-decimal-marker')) : null;
  if (to === 'text' && shown && shown !== '.' && shown !== ',') notes.push(`the decimal marker ${shown} is not kept in a text column: the numbers keep the one they are written with`);
  const dropped = droppedOptions(a.kind);
  if (to !== 'S' && dropped.length) notes.push(`options the S column had and ${to === 'D' ? 'a D' : 'a text'} column cannot keep: ${dropped.join(', ')}`);
  reps.push(specReplacement(g, col, spec, to !== 'text'));
  const target: Target = to === 'S' ? { kind: 'S' } : to === 'D' ? { kind: 'D', sep: a.decimal } : textTarget(a.kind, o);
  const unwrapAuto = o.unwrap === undefined;
  for (const c of a.cells) {
    if (!c.text || !c.cell || c.kind === 'shown' || c.kind === 'absent' || c.kind === 'covered' || c.kind === 'empty') continue;
    const r = c.reading;
    const cellReps: Replacement[] = [];
    const mc = c.cell.cell.multicolumn;
    if (c.kind === 'span') {
      // `\multicolumn{1}{c}{…}`, as D columns hold text: braces in S, nothing in text
      if (from !== 'D' || !mc || mc.n !== 1 || !/^\s*[clr]\s*$/.test(s.slice(mc.spec.inner.from, mc.spec.inner.to)) || c.cell.col !== col) continue;
      const isNumber = r?.kind === 'number' && c.role === 'body';
      if (unwrapAuto ? isNumber : !o.unwrap!.includes(c.row)) continue;
      if (to === 'S') cellReps.push({ from: mc.span.from, to: mc.body.inner.from, insert: '{' });
      else {
        const inner = s.slice(mc.body.inner.from, mc.body.inner.to);
        if (col === 0 && c.row > 0 && /^\s*[[*]/.test(inner)) continue;
        cellReps.push({ from: mc.span.from, to: mc.body.inner.from, insert: '' }, { from: mc.body.inner.to, to: mc.body.span.to, insert: '' });
      }
      wrapped.push(c.row);
      reps.push(...withPadding(g, c.row, c.text, cellReps, m));
      continue;
    }
    if (!r || r.kind === 'empty') continue;
    const asText = c.role !== 'body' || c.multirow || r.kind !== 'number' || (braceEnclosed && r.enclosed !== null);
    let numberReps: Replacement[] | null = null;
    if (!asText && r.kind === 'number') numberReps = rewriteNumber(r, target);
    if (asText || numberReps === null) {
      const braced = r.braced;
      const t = c.text;
      if (to === 'S') {
        if (!braced) {
          cellReps.push({ from: t.from, to: t.from, insert: '{' }, { from: t.to, to: t.to, insert: '}' });
          wrapped.push(c.row);
        }
      } else if (to === 'D') {
        if (braced) cellReps.push({ from: t.from, to: t.from + 1, insert: '\\multicolumn{1}{c}{' });
        else cellReps.push({ from: t.from, to: t.from, insert: '\\multicolumn{1}{c}{' }, { from: t.to, to: t.to, insert: '}' });
        wrapped.push(c.row);
      } else if (braced && (unwrapAuto ? from === 'S' : o.unwrap!.includes(c.row))) {
        const inner = s.slice(t.from + 1, t.to - 1);
        if (!(col === 0 && c.row > 0 && /^\s*[[*]/.test(inner))) {
          cellReps.push({ from: t.from, to: t.from + 1, insert: '' }, { from: t.to - 1, to: t.to, insert: '' });
          wrapped.push(c.row);
        }
      }
    } else if (numberReps.length) {
      cellReps.push(...numberReps);
      rewritten++;
    }
    reps.push(...withPadding(g, c.row, c.text, cellReps, m));
  }
  if (rewritten) notes.push(`${rewritten} number${rewritten === 1 ? '' : 's'} written as ${to === 'S' ? 'siunitx reads them' : to === 'D' ? 'dcolumn sets them' : 'text'}`);
  if (overlapping(reps)) return refusal('the conversion would write overlapping changes (a bug: please report the table)');
  const res = okResult(s, reps);
  return { ok: true, replacements: res.replacements, needs: to === 'S' ? ['siunitx'] : to === 'D' ? ['dcolumn'] : [], notes, wrapped, spec };
}

/** Column `col` as an `S` column. */
export const toSColumn = (g: Grid, col: number, o: ConvertOptions = {}): NumbersEdit => convertColumn(g, col, 'S', o);
/** Column `col` as a D column. */
export const toDColumn = (g: Grid, col: number, o: ConvertOptions = {}): NumbersEdit => convertColumn(g, col, 'D', o);
/** An `S` or D column back to a text letter (`r` by default). */
export const toTextColumn = (g: Grid, col: number, o: ConvertOptions = {}): NumbersEdit => convertColumn(g, col, 'text', o);

/** An edit result with the needs and notes left off (for callers that only apply it). */
export function plain(r: NumbersEdit): EditResult {
  return r.ok ? { ok: true, replacements: r.replacements } : r;
}

export type { NumberReading };

/** Packages that load array (and so stop expanding macros in a column spec). */
const LOADS_ARRAY = ['array', 'siunitx', 'dcolumn', 'tabularx', 'tabulary', 'colortbl', 'makecell', 'nicematrix', 'tabu', 'arydshln', 'hhline'];

/**
 * What a conversion's package needs in the paper: the line to add to the preamble (null when the
 * paper loads it), and what adding it may break. siunitx and dcolumn load array, which does not
 * expand a macro written in a column spec (`\begin{tabular}{\threecols}`) as LaTeX's own tabular
 * does: such a table then fails, and is named.
 */
export function preambleNeeds(doc: string, pkg: 'siunitx' | 'dcolumn'): { add: string | null; notes: string[] } {
  const loads = (name: string): boolean => new RegExp(`\\\\(?:usepackage|RequirePackage)\\s*(?:\\[[^\\]]*\\])?\\s*\\{[^}]*\\b${name}\\b[^}]*\\}`).test(doc);
  const notes: string[] = [];
  if (!LOADS_ARRAY.some(loads)) {
    const types = columnTypesIn(doc);
    for (const f of tablesIn(doc)) {
      if (f.kind !== 'environment' || f.inDefinition || !f.closed) continue;
      const t = parseTable(doc.slice(f.from, f.to), { types });
      const macro = t.spec.find((e) => e.kind === 'unknown' && /^\\[A-Za-z@]+$/.test(e.text.trim()));
      if (macro && macro.kind === 'unknown') notes.push(`${pkg} loads the array package, which does not expand ${macro.text.trim()} in the column spec of the table at line ${f.line}: write its columns out, or that table fails`);
    }
  }
  return { add: loads(pkg) ? null : `\\usepackage{${pkg}}`, notes };
}
