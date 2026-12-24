/**
 * A cell's TeX as plain text or Markdown, for export (docs/25 §4 "Export a table as CSV or
 * Markdown", stage 9). What it does:
 *
 * - escaped characters are the characters (`\%` → `%`), accents and letters are Unicode (`\"o`,
 *   `\ss`), TeX's ligatures are their characters (`--` → –, ``` `` ``` → “), `~` and spacing
 *   commands are spaces, comments go;
 * - commands that only dress their text give the text (`\textbf{x}` → `x`; in Markdown `**x**`,
 *   `\emph` → `*x*`, `\texttt` → `` `x` ``): `\multicolumn`, `\multirow`, `\makecell`, colours,
 *   boxes; siunitx's `\num`, `\SI`, `\qty`, `\si`, `\unit` give their number and unit;
 * - commands that add nothing to the text go: font and size declarations, `\label`, notes
 *   (`\footnote`, `\tnote`), spaces, struts, `\cellcolor`;
 * - math is kept as written (`$x^2$`), or with `math: 'strip'` read: its delimiters gone, its
 *   common symbols as Unicode (`\pm` → ±, `^{2}` → ²), the rest as written;
 * - any other command is kept as written with its arguments (`\cite{key}`), so nothing is lost.
 *
 * It never throws, and its work is linear in the text (nesting deeper than 64 groups is kept as
 * written).
 */
import { escapeMarkdown } from './markdown.ts';

export interface DetexOptions {
  /** Math kept as written with its delimiters (default) or read into text. */
  math?: 'keep' | 'strip';
  /** Plain text (default), or Markdown carrying bold, italic and code. */
  markup?: 'plain' | 'markdown';
}

const SYMBOLS: Readonly<Record<string, string>> = {
  ss: 'ß', o: 'ø', O: 'Ø', aa: 'å', AA: 'Å', ae: 'æ', AE: 'Æ', oe: 'œ', OE: 'Œ', l: 'ł', L: 'Ł', i: 'ı', j: 'ȷ',
  dots: '…', ldots: '…', textellipsis: '…', textendash: '–', textemdash: '—', textbackslash: '\\', textasciitilde: '~',
  textasciicircum: '^', textless: '<', textgreater: '>', textbar: '|', textunderscore: '_', textdollar: '$', textbraceleft: '{',
  textbraceright: '}', textregistered: '®', copyright: '©', textcopyright: '©', texttrademark: '™', textdegree: '°', degree: '°',
  pounds: '£', textsterling: '£', euro: '€', texteuro: '€', textminus: '−', S: '§', P: '¶', dag: '†', ddag: '‡', textdagger: '†',
  textdaggerdbl: '‡', textbullet: '•', textperiodcentered: '·', textquoteleft: '‘', textquoteright: '’', textquotedblleft: '“',
  textquotedblright: '”', guillemotleft: '«', guillemotright: '»', textmu: 'µ', textpm: '±', texttimes: '×', textdiv: '÷',
  TeX: 'TeX', LaTeX: 'LaTeX', LaTeXe: 'LaTeX2e', checkmark: '✓', textperthousand: '‰', textonehalf: '½', textonequarter: '¼',
  textthreequarters: '¾', textsuperscript: '', quad: ' ', qquad: ' ', enspace: ' ', thinspace: ' ', space: ' ', par: ' ',
  newline: ' ', linebreak: ' ', hfill: ' ', hfil: ' ', break: ' ', enskip: ' ', medskip: ' ', smallskip: ' ', bigskip: ' ',
};

const MATH_SYMBOLS: Readonly<Record<string, string>> = {
  pm: '±', mp: '∓', times: '×', cdot: '·', div: '÷', le: '≤', leq: '≤', ge: '≥', geq: '≥', neq: '≠', ne: '≠', approx: '≈',
  sim: '∼', simeq: '≃', equiv: '≡', propto: '∝', infty: '∞', circ: '∘', degree: '°', partial: '∂', nabla: '∇', sum: '∑', prod: '∏',
  int: '∫', to: '→', rightarrow: '→', leftarrow: '←', Rightarrow: '⇒', Leftarrow: '⇐', leftrightarrow: '↔', uparrow: '↑',
  downarrow: '↓', ldots: '…', cdots: '⋯', dots: '…', ll: '≪', gg: '≫', in: '∈', notin: '∉', subset: '⊂', supset: '⊃', cup: '∪',
  cap: '∩', emptyset: '∅', forall: '∀', exists: '∃', neg: '¬', wedge: '∧', vee: '∨', prime: '′', star: '⋆', ast: '∗', bullet: '•',
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', varepsilon: 'ε', zeta: 'ζ', eta: 'η', theta: 'θ', vartheta: 'ϑ',
  iota: 'ι', kappa: 'κ', lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ', pi: 'π', varpi: 'ϖ', rho: 'ρ', varrho: 'ϱ', sigma: 'σ', varsigma: 'ς',
  tau: 'τ', upsilon: 'υ', phi: 'φ', varphi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω', Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ',
  Xi: 'Ξ', Pi: 'Π', Sigma: 'Σ', Upsilon: 'Υ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω', ell: 'ℓ', hbar: 'ℏ', Re: 'ℜ', Im: 'ℑ', aleph: 'ℵ',
  quad: ' ', qquad: ' ', ',': ' ', ':': ' ', ';': ' ', '!': '', ' ': ' ', '%': '%', '{': '{', '}': '}', '#': '#', '&': '&', $: '$', _: '_',
  lbrace: '{', rbrace: '}', langle: '⟨', rangle: '⟩', vert: '|', mid: '|', lvert: '|', rvert: '|', left: '', right: '', big: '', Big: '',
  bigl: '', bigr: '', Bigl: '', Bigr: '', displaystyle: '', textstyle: '', scriptstyle: '', limits: '', nolimits: '', minus: '−',
  percent: '%', perthousand: '‰', micro: 'µ', textdegree: '°', cdotp: '·', colon: ':', backslash: '\\',
};

const SUPERSCRIPT: Readonly<Record<string, string>> = { '0': '⁰', '1': '¹', '2': '²', '3': '³', '4': '⁴', '5': '⁵', '6': '⁶', '7': '⁷', '8': '⁸', '9': '⁹', '+': '⁺', '-': '⁻', '−': '⁻', '(': '⁽', ')': '⁾', n: 'ⁿ', i: 'ⁱ' };
const SUBSCRIPT: Readonly<Record<string, string>> = { '0': '₀', '1': '₁', '2': '₂', '3': '₃', '4': '₄', '5': '₅', '6': '₆', '7': '₇', '8': '₈', '9': '₉', '+': '₊', '-': '₋', '−': '₋', '(': '₍', ')': '₎', a: 'ₐ', e: 'ₑ', h: 'ₕ', i: 'ᵢ', j: 'ⱼ', k: 'ₖ', l: 'ₗ', m: 'ₘ', n: 'ₙ', o: 'ₒ', p: 'ₚ', r: 'ᵣ', s: 'ₛ', t: 'ₜ', u: 'ᵤ', v: 'ᵥ', x: 'ₓ' };

const ACCENTS: Readonly<Record<string, string>> = { "'": '\u0301', '`': '\u0300', '^': '\u0302', '"': '\u0308', '~': '\u0303', '=': '\u0304', '.': '\u0307', u: '\u0306', v: '\u030c', H: '\u030b', c: '\u0327', k: '\u0328', r: '\u030a', d: '\u0323', b: '\u0331', t: '\u0361' };

/** Commands whose last argument is their text: name → [optional args before, mandatory args skipped before the text]. */
const WRAPPERS: Readonly<Record<string, readonly [number, number]>> = {
  textbf: [0, 0], textit: [0, 0], emph: [0, 0], textsl: [0, 0], textsc: [0, 0], texttt: [0, 0], textrm: [0, 0], textsf: [0, 0],
  textup: [0, 0], textmd: [0, 0], textnormal: [0, 0], text: [0, 0], mbox: [0, 0], hbox: [0, 0], underline: [0, 0], uline: [0, 0],
  textsubscript: [0, 0], thead: [1, 0], makecell: [1, 0], shortstack: [1, 0], textcolor: [1, 1], colorbox: [1, 1], fcolorbox: [1, 2],
  href: [1, 1], url: [0, 0], nolinkurl: [0, 0], multicolumn: [0, 2], makebox: [2, 0], framebox: [2, 0], fbox: [0, 0],
  parbox: [3, 1], raisebox: [0, 1], rotatebox: [1, 1], scalebox: [0, 1], resizebox: [0, 2], tablenum: [1, 0], num: [1, 0],
  ensuremath: [0, 0], mathrm: [0, 0], mathbf: [0, 0], mathit: [0, 0], mathsf: [0, 0], mathtt: [0, 0], mathnormal: [0, 0],
  boldsymbol: [0, 0], bm: [0, 0], operatorname: [0, 0], textsuperscript: [0, 0], enquote: [0, 0], foreignlanguage: [1, 1],
  textlatin: [0, 0], mathcal: [0, 0], mathbb: [0, 0], mathfrak: [0, 0], smash: [1, 0], tnote: [0, 0], diagbox: [1, 1],
};

/** Commands that go with their arguments: name → [optional args, mandatory args]. */
const DROPPED: Readonly<Record<string, readonly [number, number]>> = {
  label: [0, 1], footnote: [1, 1], footnotemark: [1, 0], tnote: [0, 1], tablefootnote: [1, 1], hspace: [0, 1], vspace: [0, 1], rule: [1, 2],
  phantom: [0, 1], hphantom: [0, 1], vphantom: [0, 1], cellcolor: [1, 1], rowcolor: [1, 1], color: [1, 1], strut: [0, 0], centering: [0, 0],
  raggedright: [0, 0], raggedleft: [0, 0], arraybackslash: [0, 0], bfseries: [0, 0], itshape: [0, 0], scshape: [0, 0], slshape: [0, 0],
  upshape: [0, 0], mdseries: [0, 0], ttfamily: [0, 0], sffamily: [0, 0], rmfamily: [0, 0], normalfont: [0, 0], selectfont: [0, 0],
  tiny: [0, 0], scriptsize: [0, 0], footnotesize: [0, 0], small: [0, 0], normalsize: [0, 0], large: [0, 0], Large: [0, 0], LARGE: [0, 0],
  huge: [0, 0], Huge: [0, 0], em: [0, 0], bf: [0, 0], it: [0, 0], rm: [0, 0], sf: [0, 0], tt: [0, 0], sc: [0, 0], sl: [0, 0],
  noindent: [0, 0], relax: [0, 0], protect: [0, 0], nobreak: [0, 0], allowbreak: [0, 0], hline: [0, 0], index: [1, 1], nocite: [0, 1],
  vfill: [0, 0], null: [0, 0], leavevmode: [0, 0], unskip: [0, 0], ignorespaces: [0, 0], addlinespace: [1, 0], bigstrut: [1, 0],
  centerline: [0, 0], arrayrulecolor: [1, 1], setlength: [0, 2], linewidth: [0, 0], textwidth: [0, 0],
};

const UNIT_PREFIXES: Readonly<Record<string, string>> = {
  yocto: 'y', zepto: 'z', atto: 'a', femto: 'f', pico: 'p', nano: 'n', micro: 'µ', milli: 'm', centi: 'c', deci: 'd', deca: 'da', deka: 'da',
  hecto: 'h', kilo: 'k', mega: 'M', giga: 'G', tera: 'T', peta: 'P', exa: 'E', zetta: 'Z', yotta: 'Y', kibi: 'Ki', mebi: 'Mi', gibi: 'Gi',
};
const UNITS: Readonly<Record<string, string>> = {
  metre: 'm', meter: 'm', gram: 'g', second: 's', ampere: 'A', kelvin: 'K', mole: 'mol', candela: 'cd', hertz: 'Hz', newton: 'N',
  pascal: 'Pa', joule: 'J', watt: 'W', coulomb: 'C', volt: 'V', ohm: 'Ω', farad: 'F', siemens: 'S', weber: 'Wb', tesla: 'T', henry: 'H',
  lumen: 'lm', lux: 'lx', becquerel: 'Bq', gray: 'Gy', sievert: 'Sv', katal: 'kat', litre: 'L', liter: 'L', celsius: '°C',
  degreeCelsius: '°C', percent: '%', degree: '°', arcminute: '′', arcsecond: '″', minute: 'min', hour: 'h', day: 'd', electronvolt: 'eV',
  bel: 'B', decibel: 'dB', neper: 'Np', tonne: 't', hectare: 'ha', dalton: 'Da', angstrom: 'Å', bar: 'bar', barn: 'b', bit: 'bit',
  byte: 'B', astronomicalunit: 'au', atomicmassunit: 'u', mmHg: 'mmHg', radian: 'rad', steradian: 'sr', clight: 'c', elementarycharge: 'e',
};

/** siunitx's unit macros as text: `\kilo\gram\metre\per\square\second` → `kg m/s²`; literal units as written. */
function unitText(u: string): string {
  if (!u.includes('\\')) return u.replace(/~/g, ' ').replace(/(\p{L})\.(\p{L})/gu, '$1 $2').trim();
  const out: string[] = [];
  let prefix = '';
  let per = false;
  let power = '';
  const re = /\\([A-Za-z]+)|([^\\\s{}]+)/g;
  for (let m = re.exec(u); m; m = re.exec(u)) {
    const name = m[1];
    if (!name) {
      if (m[2] !== '{' && m[2] !== '}') out.push(`${prefix}${m[2]}`);
      prefix = '';
      continue;
    }
    if (UNIT_PREFIXES[name]) prefix += UNIT_PREFIXES[name];
    else if (name === 'per') per = true;
    else if (name === 'square') power = '²';
    else if (name === 'cubic') power = '³';
    else if (name === 'squared' || name === 'cubed') {
      if (out.length > 0) out[out.length - 1] += name === 'squared' ? '²' : '³';
    } else {
      const sym = `${prefix}${UNITS[name] ?? name}${power}`;
      prefix = '';
      power = '';
      if (per) {
        out.push(`/${sym}`);
        per = false;
      } else out.push(sym);
    }
  }
  return out.join(' ').replace(/ \//g, '/');
}

/** The end of a `[…]` or `{…}` group opening at i (index after its close), or -1. Linear; braces nest, comments are skipped. */
function groupClose(s: string, i: number, to: number): number {
  const open = s[i];
  const close = open === '{' ? '}' : open === '[' ? ']' : '';
  if (!close) return -1;
  let depth = 0;
  // an optional argument is short: a `[` without its `]` nearby is a character, so repeated ones stay linear
  const end = open === '[' ? Math.min(to, i + 4096) : to;
  for (let k = i; k < end; k++) {
    const c = s[k]!;
    if (c === '\\') {
      k++;
      continue;
    }
    if (c === '%') {
      const nl = s.indexOf('\n', k);
      if (nl < 0 || nl >= end) return -1;
      k = nl;
      continue;
    }
    if (open === '[' && c === '{') {
      const g = groupClose(s, k, end);
      if (g < 0) return -1;
      k = g - 1;
      continue;
    }
    if (c === open && open === '{') depth++;
    else if (c === close) {
      if (open === '[') return k + 1;
      depth--;
      if (depth === 0) return k + 1;
    }
  }
  return -1;
}

const isLetter = (c: string | undefined): boolean => c !== undefined && /[A-Za-z@]/.test(c);
const skipBlanks = (s: string, i: number, to: number): number => {
  let k = i;
  while (k < to && (s[k] === ' ' || s[k] === '\t' || s[k] === '\n' || s[k] === '\r')) k++;
  return k;
};

interface Ctx {
  s: string;
  o: Required<DetexOptions>;
  depth: number;
}

/** Arguments after a command at i: up to `opt` optional `[…]` then `mand` `{…}` (or single tokens). Their spans, and the index after. */
function argsAfter(c: Ctx, i: number, to: number, opt: number, mand: number): { opts: Array<[number, number]>; mands: Array<[number, number]>; end: number } | null {
  const s = c.s;
  let k = i;
  const opts: Array<[number, number]> = [];
  const mands: Array<[number, number]> = [];
  for (let n = 0; n < opt; n++) {
    const at = skipBlanks(s, k, to);
    if (s[at] === '*' && n === 0 && opt > 0) k = at + 1;
    const a = skipBlanks(s, k, to);
    if (s[a] !== '[') break;
    const e = groupClose(s, a, to);
    if (e < 0) return null;
    opts.push([a + 1, e - 1]);
    k = e;
  }
  for (let n = 0; n < mand; n++) {
    const a = skipBlanks(s, k, to);
    if (a >= to) return null;
    if (s[a] === '{') {
      const e = groupClose(s, a, to);
      if (e < 0) return null;
      mands.push([a + 1, e - 1]);
      k = e;
    } else if (s[a] === '\\') {
      let e = a + 1;
      if (isLetter(s[e])) while (isLetter(s[e])) e++;
      else e++;
      mands.push([a, e]);
      k = e;
    } else {
      mands.push([a, a + 1]);
      k = a + 1;
    }
    // optional arguments between mandatory ones (\multirow{n}[v]{w}, \SI{x}[pre]{u}) are skipped
    const b = skipBlanks(s, k, to);
    if (n < mand - 1 && s[b] === '[') {
      const e = groupClose(s, b, to);
      if (e < 0) return null;
      k = e;
    }
  }
  return { opts, mands, end: k };
}

/** The text of s[from, to) in text mode. */
function textRun(c: Ctx, from: number, to: number): string {
  const s = c.s;
  if (c.depth > 64) return s.slice(from, to);
  const md = c.o.markup === 'markdown';
  const out: string[] = [];
  const plain = (t: string): void => {
    out.push(md ? escapeMarkdown(t) : t);
  };
  const inner = (a: number, b: number): string => {
    c.depth++;
    const t = textRun(c, a, b);
    c.depth--;
    return t;
  };
  let i = from;
  while (i < to) {
    const ch = s[i]!;
    if (ch === '%') {
      // a comment and its line end, and the blanks starting the next line
      const nl = s.indexOf('\n', i);
      i = nl < 0 || nl >= to ? to : skipBlanks(s, nl + 1, to);
      continue;
    }
    if (ch === '{') {
      const e = groupClose(s, i, to);
      if (e < 0) {
        plain(s.slice(i, to));
        break;
      }
      out.push(inner(i + 1, e - 1));
      i = e;
      continue;
    }
    if (ch === '}') {
      i++;
      continue;
    }
    if (ch === '~') {
      out.push(' ');
      i++;
      continue;
    }
    if (ch === '$' || (ch === '\\' && (s[i + 1] === '(' || s[i + 1] === '['))) {
      const display = ch === '$' && s[i + 1] === '$';
      const open = ch === '$' ? (display ? '$$' : '$') : s.slice(i, i + 2);
      const close = open === '$' ? '$' : open === '$$' ? '$$' : open === '\\(' ? '\\)' : '\\]';
      let e = i + open.length;
      for (; e < to; e++) {
        if (s[e] === '\\' && !s.startsWith(close, e)) {
          e++;
          continue;
        }
        if (s.startsWith(close, e)) break;
      }
      if (e >= to) {
        plain(s.slice(i, to));
        break;
      }
      if (c.o.math === 'keep') out.push(md ? s.slice(i, e + close.length).replace(/(?<!\\)\|/g, '\\|') : s.slice(i, e + close.length));
      else plain(mathRun(c, i + open.length, e));
      i = e + close.length;
      continue;
    }
    if (ch === '-' && s[i + 1] === '-') {
      if (s[i + 2] === '-') {
        out.push('—');
        i += 3;
      } else {
        out.push('–');
        i += 2;
      }
      continue;
    }
    if (ch === '`' && s[i + 1] === '`') {
      out.push('“');
      i += 2;
      continue;
    }
    if (ch === "'" && s[i + 1] === "'") {
      out.push('”');
      i += 2;
      continue;
    }
    if (ch !== '\\') {
      // a run of ordinary characters
      let k = i + 1;
      while (k < to && !'\\{}%~$-`\''.includes(s[k]!)) k++;
      plain(s.slice(i, k));
      i = k;
      continue;
    }
    // a control sequence
    const j = i + 1;
    if (j >= to) {
      plain('\\');
      break;
    }
    if (!isLetter(s[j])) {
      const sym = s[j]!;
      if ('%&$#_{}'.includes(sym)) plain(sym);
      else if (sym === '\\') {
        // a line break in the cell; its optional [len] goes
        out.push(' ');
        let k = j + 1;
        if (s[k] === '*') k++;
        const b = skipBlanks(s, k, to);
        if (s[b] === '[') {
          const e = groupClose(s, b, to);
          if (e > 0) k = e;
        }
        i = k;
        continue;
      } else if (sym === ' ' || sym === ',' || sym === ';' || sym === ':' || sym === '\n' || sym === '\t') out.push(' ');
      else if (sym === '-' || sym === '/' || sym === '!' || sym === '@') {
        /* a discretionary hyphen, italic correction, negative space, spacing hint: nothing */
      } else if (ACCENTS[sym]) {
        const r = accentAt(c, j + 1, to, sym);
        out.push(r.text);
        i = r.end;
        continue;
      } else plain(`\\${sym}`);
      i = j + 1;
      continue;
    }
    let k = j;
    while (k < to && isLetter(s[k])) k++;
    const name = s.slice(j, k);
    let after = k;
    if (s[after] === '*' && (WRAPPERS[name] || DROPPED[name])) after++;
    if (ACCENTS[name] && name.length === 1) {
      const r = accentAt(c, skipBlanks(s, after, to), to, name);
      out.push(r.text);
      i = r.end;
      continue;
    }
    if (SYMBOLS[name] !== undefined) {
      out.push(md ? escapeMarkdown(SYMBOLS[name]!) : SYMBOLS[name]!);
      // a control word eats the blanks after it, and an empty group `{}`
      i = skipBlanks(s, after, to);
      if (s[i] === '{' && s[i + 1] === '}') i += 2;
      continue;
    }
    if (name === 'multirow') {
      // \multirow[v]{n}[bigstrut]{width}[fixup]{text}
      const a = argsAfter(c, after, to, 1, 3);
      if (a) {
        const [x, y] = a.mands[2]!;
        out.push(inner(x, y));
        i = a.end;
        continue;
      }
    }
    if (name === 'SI' || name === 'qty' || name === 'SIrange' || name === 'qtyrange') {
      const range = name.endsWith('range');
      const a = argsAfter(c, after, to, 1, range ? 3 : 2);
      if (a) {
        const num = s.slice(a.mands[0]![0], a.mands[0]![1]).trim();
        const unit = unitText(s.slice(a.mands[range ? 2 : 1]![0], a.mands[range ? 2 : 1]![1]));
        const value = range ? `${num}–${s.slice(a.mands[1]![0], a.mands[1]![1]).trim()}` : num;
        plain(unit === '' ? value : `${value} ${unit}`.replace(' %', '%').replace(' °', '°'));
        i = a.end;
        continue;
      }
    }
    if (name === 'si' || name === 'unit') {
      const a = argsAfter(c, after, to, 1, 1);
      if (a) {
        plain(unitText(s.slice(a.mands[0]![0], a.mands[0]![1])));
        i = a.end;
        continue;
      }
    }
    if (name === 'ang') {
      const a = argsAfter(c, after, to, 1, 1);
      if (a) {
        plain(`${s.slice(a.mands[0]![0], a.mands[0]![1]).trim()}°`);
        i = a.end;
        continue;
      }
    }
    const w = WRAPPERS[name];
    if (w) {
      const a = argsAfter(c, after, to, w[0], w[1] + 1);
      if (a) {
        const [x, y] = a.mands[w[1]]!;
        let t = name === 'url' || name === 'nolinkurl' ? s.slice(x, y) : inner(x, y);
        if (md && t.trim() !== '') {
          if (name === 'textbf' || name === 'boldsymbol' || name === 'bm' || name === 'mathbf') t = `**${t.trim()}**`;
          else if (name === 'textit' || name === 'emph' || name === 'textsl' || name === 'mathit') t = `*${t.trim()}*`;
          else if (name === 'texttt' || name === 'mathtt') t = `\`${s.slice(x, y).trim()}\``;
        }
        out.push(t);
        i = a.end;
        continue;
      }
    }
    const d = DROPPED[name];
    if (d) {
      const a = argsAfter(c, after, to, d[0], d[1]);
      if (a) {
        i = d[1] === 0 && d[0] === 0 ? skipBlanks(s, a.end, to) : a.end;
        continue;
      }
    }
    // any other command: kept as written, with the groups that follow it
    let e = after;
    for (;;) {
      if (s[e] === '{' || s[e] === '[') {
        const g = groupClose(s, e, to);
        if (g < 0) break;
        e = g;
        continue;
      }
      break;
    }
    out.push(s.slice(i, e).replace(/(?<!\\)\|/g, md ? '\\|' : '|'));
    i = e;
  }
  return out.join('');
}

/** An accent command's letter at i (`\"o`, `\"{o}`, `\c c`), composed. */
function accentAt(c: Ctx, i: number, to: number, accent: string): { text: string; end: number } {
  const s = c.s;
  let letter = '';
  let end = i;
  if (s[i] === '{') {
    const e = groupClose(s, i, to);
    if (e > 0) {
      letter = s.slice(i + 1, e - 1).trim();
      end = e;
    }
  } else if (i < to) {
    letter = s[i]!;
    end = i + 1;
  }
  if (letter === '\\i') letter = 'i';
  if (letter === '\\j') letter = 'j';
  if (letter.length !== 1) return { text: letter, end };
  return { text: (letter + ACCENTS[accent]!).normalize('NFC'), end };
}

/** Math read into text: delimiters gone, symbols as Unicode, `\frac{a}{b}` as a/b, scripts as Unicode where they exist. */
function mathRun(c: Ctx, from: number, to: number): string {
  const s = c.s;
  if (c.depth > 64) return s.slice(from, to);
  const out: string[] = [];
  const inner = (a: number, b: number): string => {
    c.depth++;
    const t = mathRun(c, a, b);
    c.depth--;
    return t;
  };
  /** The next atom at i: a group's text, a command's symbol, or a character. */
  const atom = (i: number): { text: string; end: number } => {
    const k = skipBlanks(s, i, to);
    if (s[k] === '{') {
      const e = groupClose(s, k, to);
      if (e > 0) return { text: inner(k + 1, e - 1), end: e };
    }
    if (s[k] === '\\') {
      let e = k + 1;
      if (isLetter(s[e])) while (isLetter(s[e])) e++;
      else e++;
      const name = s.slice(k + 1, e);
      return { text: MATH_SYMBOLS[name] ?? s.slice(k, e), end: e };
    }
    return { text: s[k] ?? '', end: Math.min(to, k + 1) };
  };
  let i = from;
  while (i < to) {
    const ch = s[i]!;
    if (ch === '{') {
      const e = groupClose(s, i, to);
      if (e < 0) {
        out.push(s.slice(i, to));
        break;
      }
      out.push(inner(i + 1, e - 1));
      i = e;
      continue;
    }
    if (ch === '}') {
      i++;
      continue;
    }
    if (ch === '^' || ch === '_') {
      const a = atom(i + 1);
      const map = ch === '^' ? SUPERSCRIPT : SUBSCRIPT;
      const t = a.text.trim();
      const all = [...t].every((x) => map[x] !== undefined);
      out.push(t !== '' && all ? [...t].map((x) => map[x]).join('') : ch === '^' && (t === '∘' || t === '\\circ') ? '°' : `${ch}${t.length > 1 ? `{${t}}` : t}`);
      i = a.end;
      continue;
    }
    if (ch === '~') {
      out.push(' ');
      i++;
      continue;
    }
    if (ch !== '\\') {
      let k = i + 1;
      while (k < to && !'\\{}^_~'.includes(s[k]!)) k++;
      out.push(s.slice(i, k).replace(/\s+/g, ' '));
      i = k;
      continue;
    }
    let k = i + 1;
    if (isLetter(s[k])) while (k < to && isLetter(s[k])) k++;
    else k++;
    const name = s.slice(i + 1, k);
    if (MATH_SYMBOLS[name] !== undefined) {
      out.push(MATH_SYMBOLS[name]!);
      i = k;
      continue;
    }
    if (name === 'frac' || name === 'dfrac' || name === 'tfrac') {
      const a = atom(k);
      const b = atom(a.end);
      const wrap = (t: string): string => (/^[\p{L}\p{N}.]+$/u.test(t.trim()) ? t.trim() : `(${t.trim()})`);
      out.push(`${wrap(a.text)}/${wrap(b.text)}`);
      i = b.end;
      continue;
    }
    if (name === 'sqrt') {
      const a = atom(k);
      out.push(`√${a.text.length > 1 ? `(${a.text})` : a.text}`);
      i = a.end;
      continue;
    }
    const w = WRAPPERS[name];
    if (w) {
      const a = argsAfter(c, k, to, w[0], w[1] + 1);
      if (a) {
        const [x, y] = a.mands[w[1]]!;
        out.push(name === 'text' || name === 'mbox' || name.startsWith('text') ? textRun({ ...c, depth: c.depth + 1 }, x, y) : inner(x, y));
        i = a.end;
        continue;
      }
    }
    if (name === 'SI' || name === 'qty' || name === 'num' || name === 'si' || name === 'unit') {
      // siunitx in math: as in text
      const e = argsAfter(c, k, to, 1, name === 'SI' || name === 'qty' ? 2 : 1);
      if (e) {
        out.push(textRun({ ...c, depth: c.depth + 1 }, i, e.end));
        i = e.end;
        continue;
      }
    }
    out.push(s.slice(i, k));
    i = k;
  }
  return out.join('');
}

/** A cell's TeX as plain text (or Markdown): blank space collapsed, trimmed. */
export function detex(tex: string, o: DetexOptions = {}): string {
  try {
    const c: Ctx = { s: tex, o: { math: o.math ?? 'keep', markup: o.markup ?? 'plain' }, depth: 0 };
    return textRun(c, 0, tex.length).replace(/[ \t\r\n]+/g, ' ').trim();
  } catch {
    return tex.trim();
  }
}
