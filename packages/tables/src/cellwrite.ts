/**
 * Small writes inside a cell's number (docs/25 §4, stage 6): each edit of numbers is a list of
 * replacements of a number's parts (its sign, digits, uncertainty, exponent, the math toggles round
 * it), so that the rest of the cell keeps its bytes. In a table whose `&` are lined up, the blanks
 * after the cell grow or shrink so that the next `&` stays put, as `setCellText` does.
 */
import type { Dec } from './decimal.ts';
import { partsOf } from './decimal.ts';
import type { Grid } from './grid.ts';
import type { EditResult, Replacement } from './edit.ts';
import { mannerOf } from './manner.ts';
import type { Manner } from './manner.ts';
import type { NumberReading, Part, SignStyle } from './numbers.ts';
import { groupDigits } from './numbers.ts';
import { displayWidth } from './scan.ts';
import type { Span } from './scan.ts';

export const okResult = (text: string, reps: Replacement[]): EditResult & { ok: true } => ({ ok: true, replacements: reps.filter((r) => text.slice(r.from, r.to) !== r.insert) });
export const refusal = (why: string): EditResult & { ok: false } => ({ ok: false, why });

/** The text with replacements made (the edit.ts helper, for local use on a cell's text). */
export function applyLocal(text: string, reps: readonly Replacement[]): string {
  let out = text;
  for (const r of [...reps].sort((a, b) => b.from - a.from || b.to - a.to)) out = out.slice(0, r.from) + r.insert + out.slice(r.to);
  return out;
}

/** Whether replacements overlap (they must not, to be applied together). */
export function overlapping(reps: readonly Replacement[]): boolean {
  const s = [...reps].sort((a, b) => a.from - b.from || a.to - b.to);
  for (let i = 1; i < s.length; i++) if (s[i]!.from < s[i - 1]!.to || (s[i]!.from === s[i - 1]!.from && s[i]!.from === s[i]!.to && s[i - 1]!.from === s[i - 1]!.to)) return true;
  return false;
}

/**
 * The replacements of a cell's parts, and in a lined-up table the blanks after the cell adjusted so
 * that the next `&` (or the row end) stands where it stands in the other rows (after edit.ts
 * `setCellText`, which replaces a cell's whole text: here only parts change). Aiming at the other
 * rows' column, rather than at this row's, makes an edit and its inverse give the text back even when
 * the first could not keep the column (a cell grown past it).
 */
export function withPadding(g: Grid, row: number, text: Span, reps: Replacement[], m: Manner = mannerOf(g)): Replacement[] {
  if (!reps.length || !m.aligned) return reps;
  const s = g.table.text;
  const gr = g.rows[row]!;
  const k = gr.row.cells.findIndex((x) => x.content.from === text.from && x.content.to === text.to);
  if (k < 0) return reps;
  const c = gr.row.cells[k]!;
  const stopOf = (cells: typeof gr.row.cells, i: number, end: typeof gr.row.end): number => {
    const x = cells[i]!;
    return x.amp ? x.amp.from : end && i === cells.length - 1 ? end.span.from : -1;
  };
  const stop = stopOf(gr.row.cells, k, gr.row.end);
  if (stop < 0 || !/^[ \t]*$/.test(s.slice(c.content.to, stop))) return reps;
  const local = reps.map((r) => ({ from: r.from - text.from, to: r.to - text.from, insert: r.insert }));
  const now = applyLocal(s.slice(text.from, text.to), local);
  if (now.includes('\n')) return reps;
  const gap = s.slice(c.content.to, stop);
  if (gap.includes('\t') || gap.length < 1) return reps;
  const lineStart = (i: number): number => s.lastIndexOf('\n', i - 1) + 1;
  const colOf = (i: number): number => displayWidth(s.slice(lineStart(i), i));
  // where the same stop stands in the other rows (the commonest column), on rows of one line
  const cols = new Map<number, number>();
  for (const other of g.rows) {
    if (other === gr || other.row.cells.length !== gr.row.cells.length) continue;
    const st = stopOf(other.row.cells, k, other.row.end);
    if (st < 0 || s.slice(lineStart(other.row.cells[0]!.span.from), st).includes('\n')) continue;
    const x = colOf(st);
    cols.set(x, (cols.get(x) ?? 0) + 1);
  }
  let target = -1;
  let best = 0;
  for (const [x, n] of cols) if (n > best) [target, best] = [x, n];
  const startCol = colOf(text.from);
  const want = target >= 0 ? target - startCol - displayWidth(now) : gap.length + displayWidth(s.slice(text.from, text.to)) - displayWidth(now);
  const pad = Math.max(1, want);
  if (pad === gap.length) return reps;
  return [...reps, { from: c.content.to, to: stop, insert: ' '.repeat(pad) }];
}

/** Where a number's core starts and ends: its sign (or comparator) to its last digit, uncertainty or exponent. */
export function coreOf(n: NumberReading): Part {
  const from = Math.min(n.sign?.part.from ?? Infinity, n.digits.from, n.exponent?.part.from ?? Infinity);
  const to = Math.max(n.digits.to, n.uncertainty?.part.to ?? 0, n.exponent?.part.to ?? 0, n.sign?.close?.to ?? 0);
  return { from, to };
}

/** A sign as written in a style outside math (`inmath` is a plain `-` inside math the caller provides). */
export function signText(style: SignStyle, char: '-' | '+'): string {
  if (char === '+') return style === 'math' ? '$+$' : '+';
  switch (style) {
    case 'ascii':
    case 'inmath':
      return '-';
    case 'math':
      return '$-$';
    case 'textminus':
      return '\\textminus ';
    case 'unicode':
      return '−';
    case 'endash':
      return '--';
    case 'paren':
      return '(';
  }
}

/** Whether the number holds parts that need math and are not in `$…$` of their own (`\pm`, `\times 10^{…}`, `^{*}`): it cannot leave its math. */
export function needsMath(n: NumberReading): boolean {
  const u = n.uncertainty;
  const e = n.exponent;
  const bare = (p: Part): boolean => !n.text.slice(p.from, p.to).includes('$');
  return (u?.style === 'separate' && u.pm === '\\pm' && bare(u.part)) || (e?.style === 'times' && bare(e.part)) || (n.marks !== null && n.text.slice(n.marks.from, n.marks.to).includes('^') && bare(n.marks)) || (n.suffix !== null && /\^|\\mu\b|\\circ\b|\\Omega\b/.test(n.suffix.text) && bare(n.suffix.part) && !n.suffix.macro);
}

/**
 * The replacements that write a number's sign in `style`, or null when the cell cannot be changed
 * so (a number in math with parts that need it, going out of math). A number without a sign, or
 * already in the style, gives no replacement.
 */
export function signReplacements(n: NumberReading, style: SignStyle): Replacement[] | null {
  const sg = n.sign;
  if (!sg || (sg.style === style && !(style === 'inmath' && n.math !== 'whole'))) return [];
  const core = coreOf(n);
  const reps: Replacement[] = [];
  const toggles = n.toggles.filter((t) => t.from >= core.from - 1 && t.to <= core.to + 1);
  const wholeToggles = n.math === 'whole' ? [n.toggles[0]!, n.toggles[n.toggles.length - 1]!] : [];
  // out of the number's math: only when nothing else in it needs math
  if (sg.style === 'inmath') {
    if (style === 'inmath') return [];
    if (n.math !== 'whole' || n.toggles.length !== 2 || needsMath(n)) return null;
    for (const t of wholeToggles) reps.push({ from: t.from, to: t.to, insert: '' });
    if (style === 'paren') {
      reps.push({ from: sg.part.from, to: sg.part.to, insert: '(' });
      reps.push({ from: core.to, to: core.to, insert: ')' });
    } else reps.push({ from: sg.part.from, to: sg.part.to, insert: signText(style, sg.char) });
    return reps;
  }
  // from parentheses: the `(` becomes the sign, the `)` goes
  const close = sg.style === 'paren' ? sg.close : undefined;
  if (style === 'inmath') {
    // into math: `$-1.2$`, the core's own toggles (`$\pm$`, `$\times 10^{5}$`) merged into one
    if (n.math === 'whole') return [{ from: sg.part.from, to: sg.part.to, insert: '-' }];
    if (toggles.length % 2 !== 0) return null;
    for (const t of toggles) if (t.from > sg.part.to || t.to < sg.part.from) reps.push({ from: t.from, to: t.to, insert: '' });
    reps.push({ from: sg.part.from, to: sg.part.to, insert: `$${sg.char}` });
    const end = close ? close.from : core.to;
    if (close) reps.push({ from: close.from, to: close.to, insert: '$' });
    else reps.push({ from: end, to: end, insert: '$' });
    return reps;
  }
  reps.push({ from: sg.part.from, to: sg.part.to, insert: signText(style, sg.char) });
  if (close) reps.push({ from: close.from, to: close.to, insert: '' });
  if (style === 'paren' && sg.char === '-') reps.push({ from: core.to, to: core.to, insert: ')' });
  if (style === 'paren' && sg.char === '+') return [];
  return reps;
}

/** A mantissa (|d|) written as `n` writes its own: its marker, its group separator, a leading zero or not. */
export function mantissaLike(d: Dec, n: Pick<NumberReading, 'marker' | 'group' | 'integer' | 'decimals'>, o: { group?: string | null; groupMin?: number; decimal?: '.' | ',' } = {}): string {
  const { integer, decimals } = partsOf({ ...d, neg: false });
  const group = n.group ?? o.group ?? null;
  const leadingZero = !(n.integer === '' && n.decimals !== null);
  const int = !leadingZero && integer === '0' && decimals !== '' ? '' : groupDigits(integer, group, n.group ? Math.min(4, o.groupMin ?? 4) : (o.groupMin ?? 4));
  if (decimals === '') return int;
  return `${int}${n.marker ?? o.decimal ?? '.'}${decimals}`;
}
