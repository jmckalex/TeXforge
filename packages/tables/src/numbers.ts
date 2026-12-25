/**
 * Numbers in table cells (docs/25 §4, stage 6): what a cell's text says as a number, and how it is
 * written, part by part, so that an edit can change the digits and keep the rest.
 *
 * A cell reads as one of:
 * - `empty`: blanks only;
 * - `missing`: a mark for a missing value (`--`, `---`, `–`, `n/a`, `NA`, `?`, `\dots`, `$-$` alone…);
 * - `number`: an optional comparator (`<`, `$\approx$`), currency (`\$`, `€`, `\pounds`), sign
 *   (`-`, `+`, `$-$`, `\textminus`, `−`, `--`, or accounting's parentheses), the mantissa with
 *   group separators (`,` `.` `\,` `~` `'` and thin spaces) and a decimal marker (`.` or `,`, per
 *   column), an uncertainty (`1.23(4)`, `1.23 \pm 0.04`, `1.23 $\pm$ 0.04`), an exponent (`e5`,
 *   `\times 10^{5}`, `$\times 10^{-3}$`), marks (`*`, `$^{a}$`, `\tnote{a}`, `\rlap{\tnote{a}}`), and
 *   a suffix (a percent sign, a currency, a unit `3.2\,cm`). The whole may be in `$…$`, in
 *   `\num{…}`, in `\qty{…}{unit}` or `\SI`, in braces or in `\textbf{…}` and the like;
 * - `text`: anything else.
 *
 * The reading is lenient (it reads `1.23 \pm 0.04` outside math too, which TeX would refuse in a
 * text column) and keeps every part's place in the text, so that a rewrite is minimal. The value
 * is exact (decimal.ts).
 */
import type { Dec } from './decimal.ts';
import { compareDec, makeDec, partsOf, shift } from './decimal.ts';
import { groupEnd, isLetter } from './scan.ts';

/** Offsets into the text a reading was made from. */
export interface Part {
  from: number;
  to: number;
}

/**
 * How a sign is written: `ascii` `-1.2` (siunitx's input; a hyphen in a text column), `math`
 * `$-$1.2`, `inmath` the sign inside the number's math (`$-1.2$`), `textminus` `\textminus 1.2`,
 * `unicode` `−1.2`, `endash` `--1.2` or `–1.2`, `paren` accounting's `(1.2)`.
 */
export type SignStyle = 'ascii' | 'math' | 'inmath' | 'textminus' | 'unicode' | 'endash' | 'paren';

export interface Sign {
  char: '-' | '+';
  style: SignStyle;
  /** The sign as written (for `math`, from its `$` to its `$`; for `paren`, the `(`). */
  part: Part;
  /** For `paren`: the closing `)`. */
  close?: Part;
}

export interface Uncertainty {
  /** `compact` `1.23(4)`; `separate` `1.23 \pm 0.04`. */
  style: 'compact' | 'separate';
  /** The absolute uncertainty, in the mantissa's units. */
  value: Dec;
  /** As written: from `(` to `)`, or from the blanks before `\pm` to the uncertainty's last digit. */
  part: Part;
  /** The digits inside: `4`, `12`, `0.04`. */
  valuePart: Part;
  /** For `separate`: the sign as written (`\pm`, `$\pm$`, `±`, `\textpm`, `+-`). */
  pm?: string;
}

export interface Exponent {
  /** `e` (`e`, `E`, `d`, `D` and their sign and digits) or `times` (`\times 10^{…}`, `\cdot 10^{…}`). */
  style: 'e' | 'times';
  /** The power of ten. */
  value: number;
  /** From the marker to the end (`e5`, ` \times 10^{5}`, `$\times 10^{-3}$`). */
  part: Part;
  /** The signed digits of the power. */
  valuePart: Part;
}

export interface Suffix {
  kind: 'percent' | 'currency' | 'unit';
  /** The unit as written (without the space before it): `\%`, `cm`, `\si{\metre}`, `\euro`. */
  text: string;
  /** What separates it from the number: '', ' ', '\\,', '~'… */
  sep: string;
  /** The separator and the suffix. */
  part: Part;
  /** The unit's argument when it comes from `\qty{…}{unit}`, `\SI`, `\si{…}` or `\unit{…}`. */
  macro?: 'qty' | 'SI' | 'si' | 'unit';
  /** For a macro: the argument's inside. */
  unit?: string;
}

export interface Wrapper {
  /** `{}`, `$`, `\(`, or a command's name with its backslash (`\textbf`, `\num`, `\qty`). */
  name: string;
  open: Part;
  close: Part;
}

export interface NumberReading {
  kind: 'number';
  text: string;
  /** The mantissa's value as written, its sign included; the exponent apart. */
  mantissa: Dec;
  /** The mantissa's integer digits without separators ('' for `.5`), and its decimals (null without a marker). */
  integer: string;
  decimals: string | null;
  /** The mantissa: from its first digit (or marker) to its last digit. */
  digits: Part;
  marker: '.' | ',' | '{,}' | null;
  /** The group separator as written (`,`, `\,`, ` `, `{,}`…), or null. */
  group: string | null;
  sign: Sign | null;
  comparator: { text: string; part: Part } | null;
  /** A currency before the number, and what follows it (`\$`, `\$\,`, `€ `). */
  prefix: { text: string; part: Part } | null;
  uncertainty: Uncertainty | null;
  exponent: Exponent | null;
  suffix: Suffix | null;
  /** Footnote marks and significance stars after the number. */
  marks: Part | null;
  /** `none`, `whole` (the number and its parts in one `$…$`), or `inline` (`$` pieces among text). */
  math: 'none' | 'whole' | 'inline';
  /** What holds the number, outside in. */
  wrappers: Wrapper[];
  /** Font or colour commands before it (`\bfseries`, `\cellcolor{…}`), kept as they are. */
  decor: Part | null;
  /** Parentheses round a number that are not a sign (`(0.045)`, a standard error under a coefficient). */
  enclosed: { open: Part; close: Part } | null;
  /** The math toggles (`$`, `\(`, `\)`) of the number, in order. */
  toggles: Part[];
  /** Whether the whole cell is one brace group (an `S` column then takes it as text). */
  braced: boolean;
}

export type Reading =
  | { kind: 'empty' }
  | { kind: 'missing'; text: string; braced: boolean }
  | { kind: 'text'; braced: boolean }
  | NumberReading;

export interface ReadOptions {
  /** The decimal marker of the column (`,` for a decimal comma); default `.`. */
  decimal?: '.' | ',';
  /**
   * What parentheses round a number mean: `negative` (accounting's `(1.2)` = −1.2, the default) or
   * `plain` (a standard error under a coefficient: the number as it is, `enclosed`).
   */
  parens?: 'negative' | 'plain';
}

// ------------------------------------------------------------------------------------ tokens

type TokKind = 'math' | 'cs' | 'sym' | 'group' | 'digits' | 'blank' | 'char';

interface Tok {
  kind: TokKind;
  from: number;
  to: number;
  /** For `cs` and `sym`: the name without its backslash. */
  name?: string;
  /** For `group`: its inside. */
  inner?: Part;
}

/** The tokens of text[from, to): math toggles (`$`, `\(`, `\)`), control words (with the blanks after them), control symbols, brace groups, digit runs, blank runs and characters. */
function tokens(s: string, from: number, to: number): Tok[] {
  const out: Tok[] = [];
  let i = from;
  while (i < to) {
    const c = s[i]!;
    if (c === '$') {
      out.push({ kind: 'math', from: i, to: i + 1 });
      i++;
    } else if (c === '\\') {
      const n = s[i + 1];
      if (n === undefined || i + 1 >= to) {
        out.push({ kind: 'char', from: i, to: i + 1 });
        i++;
      } else if (n === '(' || n === ')') {
        out.push({ kind: 'math', from: i, to: i + 2 });
        i += 2;
      } else if (isLetter(n)) {
        let j = i + 1;
        while (j < to && isLetter(s[j])) j++;
        const name = s.slice(i + 1, j);
        let k = j;
        while (k < to && (s[k] === ' ' || s[k] === '\t')) k++;
        out.push({ kind: 'cs', from: i, to: k, name });
        i = k;
      } else {
        out.push({ kind: 'sym', from: i, to: i + 2, name: n });
        i += 2;
      }
    } else if (c === '{') {
      const g = groupEnd(s, i, to);
      const end = g < 0 ? to : g;
      out.push({ kind: 'group', from: i, to: end, inner: { from: i + 1, to: g < 0 ? to : g - 1 } });
      i = end;
    } else if (c >= '0' && c <= '9') {
      let j = i;
      while (j < to && s[j]! >= '0' && s[j]! <= '9') j++;
      out.push({ kind: 'digits', from: i, to: j });
      i = j;
    } else if (c === ' ' || c === '\t' || c === '\n' || c === '\r') {
      let j = i;
      while (j < to && /[ \t\n\r]/.test(s[j]!)) j++;
      out.push({ kind: 'blank', from: i, to: j });
      i = j;
    } else if (c === '%') {
      // a comment to the line's end: a blank as far as the reading goes
      let j = s.indexOf('\n', i);
      if (j < 0 || j > to) j = to;
      out.push({ kind: 'blank', from: i, to: j });
      i = j;
    } else {
      const cp = s.codePointAt(i)!;
      const w = cp > 0xffff ? 2 : 1;
      out.push({ kind: 'char', from: i, to: i + w });
      i += w;
    }
  }
  return out;
}

// ------------------------------------------------------------------------------------ the vocabulary

/** Commands that hold a whole cell's number and print it (a font, a colour, siunitx's `\num`). */
const WRAPS: Readonly<Record<string, number>> = {
  textbf: 1, textit: 1, textsl: 1, textsc: 1, textrm: 1, textsf: 1, texttt: 1, textup: 1, textmd: 1, emph: 1, underline: 1, mbox: 1, text: 1,
  mathbf: 1, mathit: 1, mathrm: 1, boldsymbol: 1, bm: 1, ensuremath: 1, textcolor: 2, colorbox: 2, num: 1, tablenum: 1,
};
/** Declarations and colour commands before a cell's text: kept as they are. */
const DECOR: Readonly<Record<string, number>> = {
  bfseries: 0, itshape: 0, slshape: 0, scshape: 0, upshape: 0, mdseries: 0, rmfamily: 0, sffamily: 0, ttfamily: 0, boldmath: 0, unboldmath: 0, bf: 0, it: 0, em: 0, rm: 0, sf: 0, tt: 0, normalfont: 0,
  small: 0, footnotesize: 0, scriptsize: 0, tiny: 0, large: 0, Large: 0, color: 1, cellcolor: 1, rowcolor: 1, columncolor: 1, hfill: 0, centering: 0, raggedleft: 0, raggedright: 0,
};
/** Missing-value marks, as their text reads once blanks and braces are gone. */
const MISSING = new Set(['-', '--', '---', '–', '—', '−', '\\textendash', '\\textemdash', '\\textminus', '$-$', '$--$', '$\\cdot$', '\\cdot', '?', '??', '\\dots', '\\ldots', '\\cdots', '$\\dots$', '$\\ldots$', '$\\cdots$', '…', '--{}', '---{}', '-{}-', 'n/a', 'n.a.', 'na', 'nan', 'n.d.', 'nd', 'n/d', 'none', 'nil', '·', '\\textperiodcentered', '$\\times$', '×', '\\texttimes', '{}', '\\emptyset', '$\\emptyset$']);
const COMPARATORS: Readonly<Record<string, string>> = { '<': '<', '>': '>', '=': '=', '≈': '≈', '≤': '≤', '≥': '≥', '~': '~' };
const COMPARATOR_CS = new Set(['approx', 'sim', 'le', 'leq', 'ge', 'geq', 'll', 'gg', 'lesssim', 'gtrsim', 'textless', 'textgreater', 'simeq']);
const CURRENCY_CS = new Set(['$', 'textdollar', 'euro', 'texteuro', 'EUR', 'pounds', 'textsterling', 'textyen', 'yen', 'textwon', 'textcent', 'textlira']);
const CURRENCY_CODES = new Set(['EUR', 'USD', 'GBP', 'CHF', 'JPY', 'CNY', 'CAD', 'AUD', 'NZD', 'SEK', 'NOK', 'DKK', 'PLN', 'CZK', 'HUF', 'INR', 'BRL', 'MXN', 'ZAR', 'KRW', 'RUB', 'TRY', 'HKD', 'SGD']);
const CURRENCY_CHARS = new Set(['€', '£', '¥', '₹', '₩', '¢', '₽', '₺']);
const PM_CS = new Set(['pm', 'textpm']);
const SPACES_CS = new Set([',', ' ', ';', ':', '!']);
const SPACE_WORDS = new Set(['thinspace', 'enspace', 'quad', 'nobreakspace', 'space']);
const UNICODE_SPACES = new Set(['\u00a0', '\u2009', '\u202f', '\u2006', '\u2008']);
const MARK_CS = new Set(['tnote', 'footnotemark', 'textsuperscript', 'dagger', 'ddagger', 'textdagger', 'textdaggerdbl', 'S', 'P', 'ast', 'star', 'textasteriskcentered', 'tablefootnote', 'footnote', 'sym', 'rlap']);
/** Unit symbols written right after the number with no space (`5kg`); with a space before it any short word is a unit. */
const TIGHT_UNITS = new Set(['m', 'cm', 'mm', 'km', 'nm', 'um', 'µm', 'kg', 'g', 'mg', 's', 'ms', 'ns', 'h', 'min', 'K', 'A', 'mA', 'V', 'mV', 'kV', 'W', 'kW', 'MW', 'Hz', 'kHz', 'MHz', 'GHz', 'J', 'kJ', 'N', 'Pa', 'kPa', 'MPa', 'GPa', 'L', 'mL', 'l', 'ml', 'mol', 'eV', 'keV', 'MeV', 'GeV', 'TeV', 'dB', 'kB', 'MB', 'GB', 'TB', 'bp', 'kb', 'Mb', 'x']);

// ------------------------------------------------------------------------------------ the reader

class Reader {
  k = 0;
  math = false;
  toggles = 0;
  /** Whether a `$` was skipped inside an element (`10$^{5}$`, `$-$`). */
  readonly s: string;
  readonly t: Tok[];
  readonly decimal: '.' | ',';
  readonly parens: 'negative' | 'plain';
  constructor(s: string, t: Tok[], decimal: '.' | ',', parens: 'negative' | 'plain' = 'negative') {
    this.s = s;
    this.t = t;
    this.decimal = decimal;
    this.parens = parens;
  }

  get tok(): Tok | undefined {
    return this.t[this.k];
  }
  at(k: number): Tok | undefined {
    return this.t[k];
  }
  text(x: Tok | Part): string {
    return this.s.slice(x.from, x.to);
  }
  done(): boolean {
    return this.k >= this.t.length;
  }
  isCs(name: string, k = this.k): boolean {
    const x = this.t[k];
    return x !== undefined && x.kind === 'cs' && x.name === name;
  }
  isChar(c: string, k = this.k): boolean {
    const x = this.t[k];
    return x !== undefined && x.kind === 'char' && this.s.slice(x.from, x.to) === c;
  }
  isSym(c: string, k = this.k): boolean {
    const x = this.t[k];
    return x !== undefined && x.kind === 'sym' && x.name === c;
  }
  skipBlank(): void {
    while (this.tok?.kind === 'blank') this.k++;
  }
  /** Skip blanks and math toggles; true when it moved. */
  skipLoose(): boolean {
    const k0 = this.k;
    for (;;) {
      const x = this.tok;
      if (!x) break;
      if (x.kind === 'blank') this.k++;
      else if (x.kind === 'math') {
        this.math = !this.math;
        this.toggles++;
        this.k++;
      } else break;
    }
    return this.k !== k0;
  }
  save(): { k: number; math: boolean; toggles: number } {
    return { k: this.k, math: this.math, toggles: this.toggles };
  }
  restore(x: { k: number; math: boolean; toggles: number }): void {
    this.k = x.k;
    this.math = x.math;
    this.toggles = x.toggles;
  }
  /** A spacing command or blank (`\,`, `~`, `\ `, `\thinspace`, a thin space). */
  isSpace(k = this.k): boolean {
    const x = this.t[k];
    if (!x) return false;
    if (x.kind === 'blank') return true;
    if (x.kind === 'sym') return SPACES_CS.has(x.name!);
    if (x.kind === 'cs') return SPACE_WORDS.has(x.name!);
    if (x.kind === 'char') return this.text(x) === '~' || UNICODE_SPACES.has(this.text(x));
    return false;
  }
  /** Skip spacing; the text skipped. */
  skipSpaces(): string {
    const k0 = this.k;
    while (this.isSpace()) this.k++;
    if (this.k === k0) return '';
    return this.s.slice(this.t[k0]!.from, this.t[this.k - 1]!.to);
  }
}

/** The text with blanks and outer braces gone, for comparing with the marks of missing values. */
function squeeze(s: string): string {
  let t = s.replace(/\s+/g, '');
  while (t.length >= 2 && t.startsWith('{') && groupEnd(t, 0) === t.length) t = t.slice(1, -1);
  return t;
}

/** Trim blanks and comments at both ends of [from, to). */
function trim(s: string, from: number, to: number): Part {
  let a = from;
  let b = to;
  for (;;) {
    while (a < b && /[ \t\n\r]/.test(s[a]!)) a++;
    if (s[a] === '%' && a < b) {
      const nl = s.indexOf('\n', a);
      a = nl < 0 || nl > b ? b : nl;
      continue;
    }
    break;
  }
  while (b > a && /[ \t\n\r]/.test(s[b - 1]!)) b--;
  return { from: a, to: b };
}

/**
 * Read a cell's text (or text[from, to) of a longer text: offsets are the text's) as a number, a
 * missing value, empty or text.
 */
export function readCell(text: string, o: ReadOptions = {}, from = 0, to = text.length): Reading {
  const decimal = o.decimal ?? '.';
  const sp = trim(text, from, to);
  if (sp.from >= sp.to) return { kind: 'empty' };
  const braced = text[sp.from] === '{' && groupEnd(text, sp.from, sp.to) === sp.to;
  const sq = squeeze(text.slice(sp.from, sp.to));
  if (sq === '') return { kind: 'empty' };
  const bare = sq.replace(/(?:\\[,;:! ]|~|\\quad|\\thinspace)+$/, '');
  if (MISSING.has(sq) || MISSING.has(bare) || MISSING.has(sq.toLowerCase()) || MISSING.has(stripMarkup(sq).toLowerCase())) return { kind: 'missing', text: text.slice(sp.from, sp.to), braced };
  const n = readNumber(text, sp.from, sp.to, decimal, o.parens ?? 'negative');
  if (n) return { ...n, braced };
  return { kind: 'text', braced };
}

/** The text with `\textbf{…}`-like wrappers and `$` removed (`\textit{n/a}` → `n/a`). */
function stripMarkup(t: string): string {
  let x = t;
  for (let n = 0; n < 4; n++) {
    const m = /^\\(?:textbf|textit|emph|textrm|textsf|texttt|textsc|mbox|text)\{(.*)\}$/.exec(x);
    if (!m) break;
    x = m[1]!;
  }
  return x.replace(/^\$(.*)\$$/, '$1');
}

/** A number in text[from, to), or null. */
function readNumber(s: string, from: number, to: number, decimal: '.' | ',', parens: 'negative' | 'plain'): Omit<NumberReading, 'braced'> | null {
  const wrappers: Wrapper[] = [];
  let a = from;
  let b = to;
  // whole wrappers: {…}, \textbf{…}, \num[…]{…}, \textcolor{c}{…}, \ensuremath{…}; a whole $…$ is read as math toggles
  for (let n = 0; n < 6; n++) {
    const sp = trim(s, a, b);
    a = sp.from;
    b = sp.to;
    if (s[a] === '{' && groupEnd(s, a, b) === b) {
      wrappers.push({ name: '{}', open: { from: a, to: a + 1 }, close: { from: b - 1, to: b } });
      a++;
      b--;
      continue;
    }
    const m = /^\\([A-Za-z]+)\s*/.exec(s.slice(a, b));
    if (m && WRAPS[m[1]!] !== undefined) {
      let k = a + m[0].length;
      if (s[k] === '[') {
        const g = groupEnd(s, k, b);
        if (g < 0) break;
        k = g;
        while (s[k] === ' ') k++;
      }
      let ok = true;
      let lastOpen = -1;
      for (let j = 0; j < WRAPS[m[1]!]!; j++) {
        while (s[k] === ' ') k++;
        if (s[k] !== '{') {
          ok = false;
          break;
        }
        lastOpen = k;
        const g = groupEnd(s, k, b);
        if (g < 0) {
          ok = false;
          break;
        }
        k = g;
      }
      if (ok && k === b && lastOpen >= 0) {
        wrappers.push({ name: `\\${m[1]}`, open: { from: a, to: lastOpen + 1 }, close: { from: b - 1, to: b } });
        a = lastOpen + 1;
        b = b - 1;
        continue;
      }
    }
    break;
  }
  const sp = trim(s, a, b);
  if (sp.from >= sp.to) return null;
  const t = tokens(s, sp.from, sp.to);
  const r = new Reader(s, t, decimal, parens);
  const got = readParts(r, sp.from, sp.to, true);
  if (!got) return null;
  return { ...got, text: s, wrappers: [...wrappers, ...got.wrappers] };
}

type Core = Omit<NumberReading, 'braced' | 'text'>;

/** The parts of a number from the reader's tokens; `top`: the cell's level (a suffix and marks may follow). */
function readParts(r: Reader, from: number, to: number, top: boolean): Core | null {
  const s = r.s;
  const wrappers: Wrapper[] = [];
  const firstMath = r.tok?.kind === 'math';
  // decorations: \bfseries, \cellcolor{…}, \color{…}
  let decor: Part | null = null;
  let decorFrom = -1;
  for (;;) {
    const x = r.tok;
    if (!x || x.kind !== 'cs' || DECOR[x.name!] === undefined) break;
    const start = x.from;
    r.k++;
    if (r.tok?.kind === 'char' && r.text(r.tok) === '[') {
      // \cellcolor[HTML]{…}: an optional argument, as characters up to `]`
      while (r.tok && !(r.tok.kind === 'char' && r.text(r.tok) === ']')) r.k++;
      r.k++;
    }
    for (let n = 0; n < DECOR[x.name!]!; n++) {
      r.skipBlank();
      if (r.tok?.kind === 'group') r.k++;
    }
    r.skipBlank();
    if (decorFrom < 0) decorFrom = start;
    decor = { from: decorFrom, to: r.tok?.from ?? to };
  }
  r.skipBlank();
  // comparator
  let comparator: Core['comparator'] = null;
  {
    const save = r.save();
    let open: Tok | null = null;
    if (r.tok?.kind === 'math' && !r.math) {
      open = r.tok;
      r.math = true;
      r.toggles++;
      r.k++;
      r.skipBlank();
    }
    const x = r.tok;
    if (x && ((x.kind === 'char' && COMPARATORS[r.text(x)] !== undefined && r.text(x) !== '~') || (x.kind === 'cs' && COMPARATOR_CS.has(x.name!)))) {
      r.k++;
      r.skipBlank();
      // `$<$`: the closing toggle belongs to the comparator
      let end = x.to;
      if (open && r.tok?.kind === 'math') {
        end = r.tok.to;
        r.math = false;
        r.toggles++;
        r.k++;
      }
      comparator = { text: r.text(x).trim(), part: { from: open?.from ?? x.from, to: end } };
      if (!readAhead(r)) {
        r.restore(save);
        comparator = null;
      } else r.skipBlank();
    } else r.restore(save);
  }
  // currency and sign, in either order
  let prefix: Core['prefix'] = null;
  let sign: Sign | null = null;
  const readPrefix = (): void => {
    if (prefix) return;
    const x = r.tok;
    if (!x) return;
    const isCur = (x.kind === 'sym' && x.name === '$') || (x.kind === 'cs' && CURRENCY_CS.has(x.name!)) || (x.kind === 'char' && CURRENCY_CHARS.has(r.text(x)));
    const us = x.kind === 'char' && /^[A-Z]$/.test(r.text(x)) && r.isSym('$', r.k + 1);
    if (!isCur && !us) return;
    const start = x.from;
    r.k += us ? 2 : 1;
    if (r.tok?.kind === 'group' && r.text(r.tok) === '{}') r.k++;
    r.skipSpaces();
    prefix = { text: s.slice(start, r.tok?.from ?? to).trim(), part: { from: start, to: r.tok?.from ?? to } };
  };
  readPrefix();
  sign = readSign(r, firstMath);
  let enclosed: Core['enclosed'] = null;
  if (sign?.style === 'paren') {
    // `(-0.05)`: a sign inside parentheses makes them plain ones
    const inside = readSign(r, false);
    if (inside?.style === 'paren') return null;
    if (inside || r.parens === 'plain') {
      enclosed = { open: sign.part, close: sign.part };
      sign = inside;
    }
  }
  readPrefix();
  // the mantissa, or \num{…} / \qty{…}{…} / \SI{…}{…} standing for it
  let inner: Core | null = null;
  let suffix: Suffix | null = null;
  const x = r.tok;
  if (x && x.kind === 'cs' && (x.name === 'num' || x.name === 'tablenum' || x.name === 'qty' || x.name === 'SI' || x.name === 'SIrange')) {
    if (sign || comparator) return null;
    const name = x.name;
    const start = x.from;
    r.k++;
    if (r.tok?.kind === 'char' && r.text(r.tok) === '[') {
      while (r.tok && !(r.tok.kind === 'char' && r.text(r.tok) === ']')) r.k++;
      r.k++;
      r.skipBlank();
    }
    const g = r.tok;
    if (!g || g.kind !== 'group') return null;
    r.k++;
    const it = tokens(s, g.inner!.from, g.inner!.to);
    const ir = new Reader(s, it, r.decimal, r.parens);
    inner = readParts(ir, g.inner!.from, g.inner!.to, false);
    if (!inner || !ir.done()) return null;
    let close = { from: g.to - 1, to: g.to };
    if (name === 'qty' || name === 'SI') {
      r.skipBlank();
      if (r.tok?.kind === 'char' && r.text(r.tok) === '[') {
        while (r.tok && !(r.tok.kind === 'char' && r.text(r.tok) === ']')) r.k++;
        r.k++;
        r.skipBlank();
      }
      const u = r.tok;
      if (!u || u.kind !== 'group') return null;
      r.k++;
      // the unit is the second argument: its part runs from the first argument's end to the end
      suffix = { kind: 'unit', text: s.slice(u.inner!.from, u.inner!.to), sep: '', part: { from: g.to, to: u.to }, macro: name, unit: s.slice(u.inner!.from, u.inner!.to) };
      if (/^\\percent\s*$/.test(suffix.unit!)) suffix.kind = 'percent';
      close = { from: g.to - 1, to: g.to };
    }
    wrappers.push({ name: `\\${name}`, open: { from: start, to: g.inner!.from }, close });
  }
  let mant: { integer: string; decimals: string | null; marker: NumberReading['marker']; group: string | null; part: Part } | null = null;
  let uncertainty: Uncertainty | null = null;
  let exponent: Exponent | null = null;
  if (!inner) {
    r.skipLoose();
    // a bare power of ten: $10^{-3}$
    exponent = readPower(r);
    if (exponent) mant = { integer: '1', decimals: null, marker: null, group: null, part: { from: exponent.part.from, to: exponent.part.from } };
    else {
      mant = readMantissa(r);
      if (!mant) return null;
      uncertainty = readUncertainty(r, mant);
      exponent = readExponent(r);
    }
    // accounting's (1.2): the parenthesis closes after the number
    if (sign?.style === 'paren' || enclosed) {
      r.skipBlank();
      if (!r.isChar(')')) return null;
      const close = { from: r.tok!.from, to: r.tok!.to };
      if (enclosed) enclosed.close = close;
      else sign!.close = close;
      r.k++;
    }
  }
  // marks and the suffix
  let marks: Part | null = null;
  const readMarks = (): void => {
    const m = readMarksAt(r);
    if (m) marks = marks ? { from: marks.from, to: m.to } : m;
  };
  // the number's math closing before marks or a suffix in text (`$-0.061$**`, `$1.2$\,cm`)
  if (r.math && r.tok?.kind === 'math' && r.k + 1 < r.t.length && (top || inner === null)) {
    r.math = false;
    r.toggles++;
    r.k++;
  }
  if (top || inner === null) readMarks();
  if (top && !suffix) {
    suffix = readSuffix(r);
    if (suffix) readMarks();
  } else if (top) readMarks();
  r.skipLoose();
  if (!r.done() || r.math) return null;
  // the value
  const core = inner;
  const integer = core ? core.integer : mant!.integer;
  const decimals = core ? core.decimals : mant!.decimals;
  const theSign = core ? core.sign : sign;
  const neg = theSign?.char === '-';
  const mantissa = makeDec(neg, integer + (decimals ?? ''), (decimals ?? '').length);
  const toggles = r.toggles;
  const math: NumberReading['math'] = core ? core.math : toggles === 0 ? 'none' : firstMath && toggles === 2 && s.slice(r.t[r.t.length - 1]!.from, r.t[r.t.length - 1]!.to).match(/^(\$|\\\))$/) ? 'whole' : 'inline';
  // a sign inside a whole $…$ is `inmath`, even when it was read as `$-$`
  if (theSign && math === 'whole' && theSign.style === 'math') theSign.style = 'inmath';
  return {
    kind: 'number',
    mantissa,
    integer,
    decimals,
    digits: core ? core.digits : mant!.part,
    marker: core ? core.marker : mant!.marker,
    group: core ? core.group : mant!.group,
    sign: theSign,
    comparator: core ? core.comparator ?? comparator : comparator,
    prefix: core ? core.prefix ?? prefix : prefix,
    uncertainty: core ? core.uncertainty : uncertainty,
    exponent: core ? core.exponent : exponent,
    suffix: suffix ?? core?.suffix ?? null,
    marks: marks ?? core?.marks ?? null,
    math,
    wrappers: [...wrappers, ...(core?.wrappers ?? [])],
    decor: decor ?? core?.decor ?? null,
    enclosed: core ? core.enclosed : enclosed,
    toggles: r.t.filter((y) => y.kind === 'math').map((y) => ({ from: y.from, to: y.to })),
  };
}

/** Whether a digit, a decimal marker, a sign or a currency follows (after blanks and toggles). */
function readAhead(r: Reader): boolean {
  const save = r.save();
  r.skipLoose();
  const x = r.tok;
  r.restore(save);
  return x !== undefined && x.kind !== 'blank';
}

/** A sign: `-`, `+`, `$-$`, `\textminus`, `−`, `–`, `--`, or `(` for accounting. */
function readSign(r: Reader, firstMath: boolean): Sign | null {
  const save = r.save();
  // `$-$`: a toggle, the sign, a toggle
  let openMath: Tok | null = null;
  if (r.tok?.kind === 'math' && !r.math) {
    openMath = r.tok;
    r.math = true;
    r.toggles++;
    r.k++;
    r.skipBlank();
  }
  const x = r.tok;
  if (!x) {
    r.restore(save);
    return null;
  }
  let char: '-' | '+' | null = null;
  let style: SignStyle = r.math ? 'inmath' : 'ascii';
  let end = x.to;
  const tx = r.text(x);
  if (x.kind === 'char' && (tx === '-' || tx === '+')) {
    // `--` before a digit is an en dash used as a minus
    if (tx === '-' && r.isChar('-', r.k + 1) && !r.math) {
      char = '-';
      style = 'endash';
      end = r.at(r.k + 1)!.to;
      r.k += 2;
    } else {
      char = tx as '-' | '+';
      r.k++;
    }
  } else if (x.kind === 'char' && (tx === '−' || tx === '–')) {
    char = '-';
    style = tx === '−' ? 'unicode' : 'endash';
    r.k++;
  } else if (x.kind === 'cs' && (x.name === 'textminus' || x.name === 'textendash' || x.name === 'textplus')) {
    char = x.name === 'textplus' ? '+' : '-';
    style = x.name === 'textendash' ? 'endash' : 'textminus';
    r.k++;
    if (r.tok?.kind === 'group' && r.text(r.tok) === '{}') r.k++;
    end = r.at(r.k - 1)!.to;
  } else if (x.kind === 'cs' && (x.name === 'mp' || x.name === 'pm')) {
    r.restore(save);
    return null;
  } else if (x.kind === 'char' && tx === '(' && !openMath) {
    // accounting's negative, if a number and `)` follow
    r.k++;
    return { char: '-', style: 'paren', part: { from: x.from, to: x.to } };
  }
  if (!char) {
    r.restore(save);
    return null;
  }
  let from = x.from;
  if (openMath) {
    // `$-$`: the sign alone in its math
    r.skipBlank();
    if (r.tok?.kind === 'math') {
      end = r.tok.to;
      from = openMath.from;
      r.math = false;
      r.toggles++;
      r.k++;
      style = 'math';
    } else style = 'inmath';
  }
  void firstMath;
  r.skipBlank();
  return { char, style, part: { from, to: end } };
}

/** Whether token k is a group separator candidate: what it is as written. */
function separatorAt(r: Reader, k: number): string | null {
  const x = r.at(k);
  if (!x) return null;
  const t = r.text(x);
  if (x.kind === 'char') {
    if (t === "'" || t === '~' || UNICODE_SPACES.has(t)) return t;
    if ((t === ',' && r.decimal === '.') || (t === '.' && r.decimal === ',')) return t;
    return null;
  }
  if (x.kind === 'sym' && (x.name === ',' || x.name === ' ')) return t;
  if (x.kind === 'cs' && x.name === 'thinspace') return t.trim();
  if (x.kind === 'group' && (t === '{,}' || t === '{\\,}' || t === '{.}') && !(t === '{,}' && r.decimal === ',')) return t;
  if (x.kind === 'blank' && t === ' ') return ' ';
  return null;
}

/** Whether token k is the decimal marker. */
function markerAt(r: Reader, k: number): NumberReading['marker'] {
  const x = r.at(k);
  if (!x) return null;
  const t = r.text(x);
  if (x.kind === 'char' && t === r.decimal) return t as '.' | ',';
  if (x.kind === 'group' && t === '{,}' && r.decimal === ',') return '{,}';
  return null;
}

/** The mantissa: digits in groups of three after the first, a marker, decimals. */
function readMantissa(r: Reader): { integer: string; decimals: string | null; marker: NumberReading['marker']; group: string | null; part: Part } | null {
  const start = r.k;
  let integer = '';
  let group: string | null = null;
  const x = r.tok;
  if (x?.kind === 'digits') {
    integer = r.text(x);
    r.k++;
    // groups: a separator, then exactly three digits, while the same separator repeats
    if (integer.length <= 3) {
      for (;;) {
        const sep = separatorAt(r, r.k);
        const d = r.at(r.k + 1);
        if (sep === null || !d || d.kind !== 'digits' || r.text(d).length !== 3 || (group !== null && sep !== group)) break;
        // a group must not be followed by more digits glued on (`1,2345`)
        group = sep;
        integer += r.text(d);
        r.k += 2;
      }
    }
  }
  let marker: NumberReading['marker'] = null;
  let decimals: string | null = null;
  const m = markerAt(r, r.k);
  if (m) {
    const d = r.at(r.k + 1);
    if (d?.kind === 'digits') {
      marker = m;
      decimals = r.text(d);
      r.k += 2;
      // decimals grouped too (3.141\,592)
      for (;;) {
        const sep = separatorAt(r, r.k);
        const e = r.at(r.k + 1);
        if (sep === null || sep !== (group ?? sep) || sep === ' ' || !e || e.kind !== 'digits' || r.text(e).length > 3 || decimals.length % 3 !== 0) break;
        decimals += r.text(e);
        r.k += 2;
      }
    } else if (integer !== '') {
      // `5.`: a marker with no decimals
      marker = m;
      decimals = '';
      r.k++;
    }
  }
  if (integer === '' && decimals === null) {
    r.k = start;
    return null;
  }
  const first = r.at(start)!;
  const last = r.at(r.k - 1)!;
  return { integer, decimals, marker, group, part: { from: first.from, to: last.to } };
}

/** An uncertainty after the mantissa: `(4)`, `(0.04)`, `\pm 0.04`, `$\pm$ 0.04`, `± 0.04`, `+- 0.04`. */
function readUncertainty(r: Reader, mant: { integer: string; decimals: string | null }): Uncertainty | null {
  const save = r.save();
  const startTok = r.tok;
  if (!startTok) return null;
  r.skipBlank();
  // compact
  if (r.isChar('(')) {
    const open = r.tok!;
    r.k++;
    const inner = readMantissa(r);
    if (inner && r.isChar(')') && inner.group === null) {
      const close = r.tok!;
      r.k++;
      const places = (mant.decimals ?? '').length;
      const value = inner.marker ? makeDec(false, inner.integer + (inner.decimals ?? ''), (inner.decimals ?? '').length) : makeDec(false, inner.integer, places);
      return { style: 'compact', value, part: { from: open.from, to: close.to }, valuePart: inner.part };
    }
    r.restore(save);
    return null;
  }
  // separate
  let pm: string | null = null;
  const x = r.tok;
  if (x?.kind === 'math' && !r.math && r.isCs('pm', r.k + 1)) {
    // `$\pm$`
    const close = r.at(r.k + 2);
    if (close?.kind === 'math') {
      pm = r.s.slice(x.from, close.to).replace(/\s+\$$/, '$');
      r.k += 3;
    } else {
      // `$\pm 0.04$`
      r.math = true;
      r.toggles++;
      r.k++;
      pm = '\\pm';
      r.k++;
    }
  } else if (x?.kind === 'cs' && PM_CS.has(x.name!)) {
    pm = `\\${x.name}`;
    r.k++;
    if (r.tok?.kind === 'group' && r.text(r.tok) === '{}') r.k++;
  } else if (x?.kind === 'char' && r.text(x) === '±') {
    pm = '±';
    r.k++;
  } else if (r.isChar('+') && r.isChar('-', r.k + 1)) {
    pm = '+-';
    r.k += 2;
  }
  if (!pm) {
    r.restore(save);
    return null;
  }
  r.skipBlank();
  const u = readMantissa(r);
  if (!u) {
    r.restore(save);
    return null;
  }
  const value = makeDec(false, u.integer + (u.decimals ?? ''), (u.decimals ?? '').length);
  return { style: 'separate', value, part: { from: startTok.from, to: u.part.to }, valuePart: u.part, pm };
}

/** `^{…}` or `^5` in math (or `\textsuperscript{…}` in text): the signed power, or null. */
function readSuperscript(r: Reader): { value: number; part: Part } | null {
  const save = r.save();
  if (r.tok?.kind === 'math' && !r.math) {
    r.math = true;
    r.toggles++;
    r.k++;
  }
  if (r.isChar('^')) {
    r.k++;
    const x = r.tok;
    if (x?.kind === 'digits' && r.text(x).length >= 1) {
      // `^5`: one digit only, as TeX takes it
      r.k++;
      const v = Number(r.text(x)[0]);
      if (r.text(x).length > 1) {
        r.restore(save);
        return null;
      }
      return { value: v, part: { from: x.from, to: x.to } };
    }
    if (x?.kind === 'group') {
      const m = /^\s*([-+−]|\\textminus\s*|\\minus\s*)?\s*(\d+)\s*$/.exec(r.s.slice(x.inner!.from, x.inner!.to));
      if (m) {
        r.k++;
        const neg = m[1] !== undefined && m[1].trim() !== '+';
        return { value: (neg ? -1 : 1) * Number(m[2]), part: x.inner! };
      }
    }
    r.restore(save);
    return null;
  }
  if (r.isCs('textsuperscript') && !r.math) {
    r.k++;
    const x = r.tok;
    if (x?.kind === 'group') {
      const m = /^\s*([-+−]|\\textminus\s*)?\s*(\d+)\s*$/.exec(r.s.slice(x.inner!.from, x.inner!.to));
      if (m) {
        r.k++;
        const neg = m[1] !== undefined && m[1].trim() !== '+';
        return { value: (neg ? -1 : 1) * Number(m[2]), part: x.inner! };
      }
    }
  }
  r.restore(save);
  return null;
}

/** `10^{…}` (after `\times` or alone); `owns`: the math the power stands in opened inside the exponent (`$\times 10^{5}$`), so its closing toggle is the exponent's. */
function readPower(r: Reader, owns = false): Exponent | null {
  const save = r.save();
  const startTok = r.tok;
  if (!startTok) return null;
  const mathBefore = r.math;
  r.skipLoose();
  const opened = owns || (!mathBefore && r.math);
  const ten = r.tok;
  if (ten?.kind !== 'digits' || r.text(ten) !== '10') {
    r.restore(save);
    return null;
  }
  r.k++;
  const sup = readSuperscript(r);
  if (!sup) {
    r.restore(save);
    return null;
  }
  // a closing toggle right after the superscript belongs to it, when the exponent opened the math
  const end = r.at(r.k - 1)!.to;
  let to = end;
  if (opened && r.tok?.kind === 'math' && r.math) {
    to = r.tok.to;
    r.math = false;
    r.toggles++;
    r.k++;
  }
  return { style: 'times', value: sup.value, part: { from: startTok.from, to }, valuePart: sup.part };
}

/** An exponent: `e5`, `E-03`, `d2`, ` \times 10^{5}`, `$\times 10^{-3}$`, `\,\cdot\,10^{4}`, `×10\textsuperscript{5}`. */
function readExponent(r: Reader): Exponent | null {
  const save = r.save();
  const x = r.tok;
  if (!x) return null;
  // e-notation: right after the mantissa (or its uncertainty)
  if (x.kind === 'char' && /^[eEdD]$/.test(r.text(x))) {
    let k = r.k + 1;
    let signTok: Tok | undefined;
    if (r.isChar('-', k) || r.isChar('+', k)) {
      signTok = r.at(k);
      k++;
    }
    const d = r.at(k);
    if (d?.kind === 'digits') {
      r.k = k + 1;
      const v = Number(r.text(d)) * (signTok && r.text(signTok) === '-' ? -1 : 1);
      return { style: 'e', value: v, part: { from: x.from, to: d.to }, valuePart: { from: (signTok ?? d).from, to: d.to } };
    }
    return null;
  }
  // \times 10^{…}
  const mathBefore = r.math;
  r.skipLoose();
  r.skipSpaces();
  r.skipLoose();
  const t = r.tok;
  const times = t && ((t.kind === 'cs' && (t.name === 'times' || t.name === 'cdot' || t.name === 'texttimes' || t.name === 'textperiodcentered')) || (t.kind === 'char' && (r.text(t) === '×' || r.text(t) === '·')));
  if (!times) {
    r.restore(save);
    return null;
  }
  r.k++;
  r.skipSpaces();
  const p = readPower(r, !mathBefore && r.math);
  if (!p) {
    r.restore(save);
    return null;
  }
  return { style: 'times', value: p.value, part: { from: x.from, to: p.part.to }, valuePart: p.valuePart };
}

/** Footnote marks and significance stars: `*`, `**`, `$^{a}$`, `^{\dagger}`, `\tnote{a}`, `\textsuperscript{b}`; `\rlap{…}` round a mark (it takes no width). */
function readMarksAt(r: Reader): Part | null {
  const save = r.save();
  let from = -1;
  let to = -1;
  for (;;) {
    const s0 = r.save();
    r.skipBlank();
    const x = r.tok;
    if (!x) {
      r.restore(s0);
      break;
    }
    if (x.kind === 'char' && (r.text(x) === '*' || r.text(x) === '†' || r.text(x) === '‡')) {
      if (from < 0) from = x.from;
      to = x.to;
      r.k++;
      continue;
    }
    if (x.kind === 'cs' && MARK_CS.has(x.name!)) {
      if (from < 0) from = x.from;
      r.k++;
      if (r.tok?.kind === 'char' && r.text(r.tok) === '[') {
        while (r.tok && !(r.tok.kind === 'char' && r.text(r.tok) === ']')) r.k++;
        r.k++;
      }
      if (r.tok?.kind === 'group') r.k++;
      to = r.at(r.k - 1)!.to;
      continue;
    }
    // ^{…} in math, or $^{…}$ / $^\dagger$ in text
    let k = r.k;
    let opened = false;
    if (x.kind === 'math' && !r.math) {
      k++;
      opened = true;
    }
    if ((r.math || opened) && r.isChar('^', k)) {
      const y = r.at(k + 1);
      if (y && (y.kind === 'group' || y.kind === 'cs' || (y.kind === 'char' && /^[*a-z]$/.test(r.text(y))))) {
        // not a power of ten
        let e = k + 2;
        if (opened) {
          if (r.at(e)?.kind !== 'math') {
            r.restore(s0);
            break;
          }
          e++;
        }
        if (from < 0) from = x.from;
        to = r.at(e - 1)!.to;
        r.k = e;
        continue;
      }
    }
    r.restore(s0);
    break;
  }
  if (from < 0) {
    r.restore(save);
    return null;
  }
  return { from, to };
}

/** What may follow the number: a percent sign, a currency, a unit. */
function readSuffix(r: Reader): Suffix | null {
  const save = r.save();
  const startTok = r.tok;
  if (!startTok) return null;
  const sepFrom = startTok.from;
  const sep = r.skipSpaces();
  const x = r.tok;
  if (!x) {
    r.restore(save);
    return null;
  }
  const mk = (kind: Suffix['kind'], from: number, extra: Partial<Suffix> = {}): Suffix => {
    const to = r.at(r.k - 1)!.to;
    return { kind, text: r.s.slice(from, to).trim(), sep, part: { from: sepFrom, to }, ...extra };
  };
  // a suffix in braces, as an S column needs it (`{\,cm}`, `{~EUR}`, `{\%}`), or in `\mbox`, as a D column needs it
  const boxed = x.kind === 'cs' && (x.name === 'mbox' || x.name === 'text' || x.name === 'textrm') && r.at(r.k + 1)?.kind === 'group' ? r.at(r.k + 1)! : null;
  const grp = boxed ?? (x.kind === 'group' ? x : null);
  if (grp?.inner) {
    const inner = r.s.slice(grp.inner.from, grp.inner.to);
    const m = /^((?:\\[,;: ]|\\thinspace\s*|~|\s)*)([\s\S]*)$/.exec(inner)!;
    const body = m[2]!.trim();
    const macro = /^\\(si|unit)\s*\{([\s\S]*)\}$/.exec(body);
    const kind: Suffix['kind'] | null = /^\\%(\{\})?$|^\\percent$/.test(body)
      ? 'percent'
      : CURRENCY_CODES.has(body) || /^\\(\$|euro|texteuro|textdollar|pounds|textsterling|yen|textyen)(\{\})?$/.test(body) || CURRENCY_CHARS.has(body)
        ? 'currency'
        : macro || /^[\p{L}°Ω](?:[\p{L}°Ω/.^0-9{}\-]|\\[,;:]|\\(?:cdot|mu|circ|Omega)\b|\s){0,24}$/u.test(body)
          ? 'unit'
          : null;
    if (kind) {
      r.k += boxed ? 2 : 1;
      return { kind, text: body, sep: sep + m[1]!, part: { from: sepFrom, to: grp.to }, ...(macro ? { macro: macro[1] as 'si' | 'unit', unit: macro[2]! } : {}) };
    }
  }
  if ((x.kind === 'sym' && x.name === '%') || (x.kind === 'cs' && (x.name === 'percent' || x.name === 'textperthousand' || x.name === 'permil')) || (x.kind === 'char' && (r.text(x) === '‰' || r.text(x) === '％'))) {
    r.k++;
    if (r.tok?.kind === 'group' && r.text(r.tok) === '{}') r.k++;
    return mk('percent', x.from);
  }
  if ((x.kind === 'cs' && CURRENCY_CS.has(x.name!)) || (x.kind === 'char' && CURRENCY_CHARS.has(r.text(x))) || (x.kind === 'sym' && x.name === '$')) {
    r.k++;
    if (r.tok?.kind === 'group' && r.text(r.tok) === '{}') r.k++;
    return mk('currency', x.from);
  }
  // \si{…} or \unit{…}
  if (x.kind === 'cs' && (x.name === 'si' || x.name === 'unit')) {
    r.k++;
    if (r.tok?.kind === 'char' && r.text(r.tok) === '[') {
      while (r.tok && !(r.tok.kind === 'char' && r.text(r.tok) === ']')) r.k++;
      r.k++;
    }
    const g = r.tok;
    if (g?.kind === 'group') {
      r.k++;
      return mk('unit', x.from, { macro: x.name as 'si' | 'unit', unit: r.s.slice(g.inner!.from, g.inner!.to) });
    }
    r.restore(save);
    return null;
  }
  // a currency code (`12~EUR`, `3.50 USD`)
  if (x.kind === 'char' && /^[A-Z]$/.test(r.text(x))) {
    let k = r.k;
    let word = '';
    while (k < r.t.length && r.t[k]!.kind === 'char' && /^[A-Z]$/.test(r.text(r.t[k]!))) word += r.text(r.t[k++]!);
    if (CURRENCY_CODES.has(word) && (k >= r.t.length || !(r.t[k]!.kind === 'char' && /^\p{L}$/u.test(r.text(r.t[k]!))))) {
      r.k = k;
      return mk('currency', x.from);
    }
  }
  // a unit as text: short words of letters, with `/`, `\,`, `.`, `\cdot`, `^{…}`, `$…$` pieces and unit macros
  const from = x.from;
  let words = 0;
  let letters = 0;
  let inWord = false;
  let wordLen = 0;
  let k = r.k;
  let math = r.math;
  let lastGood = -1;
  for (; k < r.t.length; k++) {
    const y = r.t[k]!;
    const ty = r.text(y);
    if (y.kind === 'char' && /^[\p{L}°Ω]$/u.test(ty)) {
      if (!inWord) {
        words++;
        wordLen = 0;
      }
      inWord = true;
      letters++;
      wordLen++;
      if (wordLen > 8) break;
      lastGood = k;
      continue;
    }
    inWord = false;
    if (y.kind === 'char' && (ty === '/' || ty === '.' || ty === '-' && math)) continue;
    if (y.kind === 'char' && ty === '^' && math) continue;
    if (y.kind === 'digits' && math) {
      lastGood = k;
      continue;
    }
    if (y.kind === 'group' && (math || r.t[k - 1]?.kind === 'cs')) {
      lastGood = k;
      continue;
    }
    if (y.kind === 'math') {
      math = !math;
      if (!math) lastGood = k;
      continue;
    }
    if (y.kind === 'cs' && (/^(text(mu|degree|ohm|celsius|micro)|mu|Omega|circ|degree|micro|celsius|ohm|mathrm|text|textrm|cdot|AA|angstrom|si|unit|per|squared|cubed|kilo|milli|centi|metre|meter|gram|second|kilogram|litre|liter|percent)$/.test(y.name!))) {
      letters++;
      lastGood = k;
      continue;
    }
    if (y.kind === 'sym' && (y.name === ',' || y.name === ' ')) continue;
    if (y.kind === 'blank') continue;
    break;
  }
  if (lastGood < 0 || letters === 0 || words > 3 || k < r.t.length && r.t[k]!.kind !== 'blank') {
    r.restore(save);
    return null;
  }
  // a unit needs a space before it unless it is a known symbol written tight (5kg)
  const text = r.s.slice(from, r.t[lastGood]!.to);
  if (sep === '' && !TIGHT_UNITS.has(text) && !/^(\\text(mu|degree|celsius)|\$\^\\circ\$|°)/.test(text)) {
    r.restore(save);
    return null;
  }
  // math must balance inside the unit
  const toggles = r.t.slice(r.k, lastGood + 1).filter((y) => y.kind === 'math').length;
  if (toggles % 2 !== 0 && !(r.math && toggles === 1)) {
    r.restore(save);
    return null;
  }
  r.k = lastGood + 1;
  if (r.math && toggles % 2 === 1) r.math = !r.math;
  r.toggles += toggles;
  return { kind: 'unit', text, sep, part: { from: sepFrom, to: r.t[lastGood]!.to } };
}

// ------------------------------------------------------------------------------------ helpers for callers

/** The number's whole value (mantissa × 10^exponent). */
export function valueOf(n: NumberReading): Dec {
  return n.exponent ? shift(n.mantissa, n.exponent.value) : n.mantissa;
}

/**
 * Evidence of a cell's decimal marker: `.` (`1.25`, `1,234.5`, `1,234,567`), `,` (`1,25`, `1.234,5`,
 * `3{,}14`) or null when it cannot say (`1,234`, `1.234`, `12`).
 */
export function decimalEvidence(text: string): '.' | ',' | null {
  const t = text.replace(/\{,\}/g, ',');
  if (/\d,\d{3}(?:,\d{3})*\.\d/.test(t) || /\d,\d{3},\d{3}(?!\d)/.test(t)) return '.';
  if (/\d\.\d{3}(?:\.\d{3})*,\d/.test(t) || /\d\.\d{3}\.\d{3}(?!\d)/.test(t)) return ',';
  if (/(?:^|[^\d.,])\d*\.(?:\d{1,2}|\d{4,})(?![\d,.])/.test(t)) return '.';
  if (/(?:^|[^\d.,])\d*,(?:\d{1,2}|\d{4,})(?![\d,.])/.test(t)) return ',';
  // `{,}` before exactly three digits may group thousands in math: it says nothing then
  if (/\{,\}(?!\d{3}(?!\d))/.test(text)) return ',';
  return null;
}

/** The decimal marker most cells say: `,` only when more cells say so than say `.`. */
export function decimalOf(texts: readonly string[]): '.' | ',' {
  let dot = 0;
  let comma = 0;
  for (const t of texts) {
    const e = decimalEvidence(t);
    if (e === '.') dot++;
    else if (e === ',') comma++;
  }
  return comma > dot ? ',' : '.';
}

/**
 * The integer digits written with a group separator every three digits from the right, when there
 * are at least `min` of them (`1234567`, `\,` → `1\,234\,567`).
 */
export function groupDigits(integer: string, sep: string | null, min = 4): string {
  if (!sep || integer.length < min) return integer;
  const out: string[] = [];
  for (let i = integer.length; i > 0; i -= 3) out.unshift(integer.slice(Math.max(0, i - 3), i));
  return out.join(sep);
}

/** A mantissa written as the cell writes one: `integer` grouped, then the marker and decimals. */
export function writeMantissa(d: Dec, o: { marker: string | null; group: string | null; groupMin?: number; leadingZero?: boolean; decimal?: '.' | ',' }): string {
  const { integer, decimals } = partsOf(d);
  const int = o.leadingZero === false && integer === '0' && decimals !== '' ? '' : groupDigits(integer, o.group, o.groupMin ?? 4);
  if (decimals === '' && d.scale <= 0) return int;
  return `${int}${o.marker ?? o.decimal ?? '.'}${decimals}`;
}

// ------------------------------------------------------------------------------------ sorting

/** A cell's key for sorting: a number by value, then text, then missing values, then empty cells. */
export type NumericKey = { kind: 'number'; value: Dec } | { kind: 'text'; text: string } | { kind: 'missing' } | { kind: 'empty' };

/** A cell's sorting key (markup is left in the text of a text cell; callers strip it if they wish). */
export function numericKey(text: string, o: ReadOptions = {}): NumericKey {
  const r = readCell(text, o);
  if (r.kind === 'number') return { kind: 'number', value: valueOf(r) };
  if (r.kind === 'missing') return { kind: 'missing' };
  if (r.kind === 'empty') return { kind: 'empty' };
  return { kind: 'text', text: text.trim() };
}

const RANK = { number: 0, text: 1, missing: 2, empty: 3 } as const;

/**
 * Compare two keys: numbers by value (ascending, or descending), then text (by code point), then
 * missing values, then empty cells: missing values and empty cells stay last either way.
 */
export function compareKeys(a: NumericKey, b: NumericKey, descending = false): number {
  if (a.kind !== b.kind) return RANK[a.kind] - RANK[b.kind];
  const dir = descending ? -1 : 1;
  if (a.kind === 'number' && b.kind === 'number') return dir * compareDec(a.value, b.value);
  if (a.kind === 'text' && b.kind === 'text') return dir * (a.text < b.text ? -1 : a.text > b.text ? 1 : 0);
  return 0;
}

/** A comparator of cell texts for a numeric sort (missing values and empty cells last). */
export function compareNumeric(o: ReadOptions & { descending?: boolean } = {}): (a: string, b: string) => number {
  return (a, b) => compareKeys(numericKey(a, o), numericKey(b, o), o.descending ?? false);
}
