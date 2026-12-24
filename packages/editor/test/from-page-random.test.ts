/**
 * The random test of src/from-page.ts (docs/08 §6): documents are put together from pieces whose
 * page text and source are both known, so the truth of every drag comes from how the sample was
 * made, never from the code under test. The pages are broken into lines (hyphenating now and
 * then) and pages (with page numbers, running heads and footnotes), and each line is given the
 * source line SyncTeX would give it, also off by one. 2,000 drags over the decisive kinds of text,
 * and a second set over footnotes, \enquote, formulas, macros and tables, each reported apart.
 *
 * The share that is exactly right is printed. A selection that reaches into a paragraph the drag
 * did not touch is a failure of its own, whatever the share.
 */
import { describe, expect, test } from 'vitest';
import { findInSource, type PageText } from '../src/from-page.ts';
import { Rand } from './session.ts';

/** A character of the page as the sample is made. */
interface Ch {
  c: string;
  /** The source it stands for (the truth): of a sign or of what a command makes, the whole. */
  from: number;
  to: number;
  /** The source offset whose line SyncTeX gives it (the end of the argument it is in). */
  at: number;
  space?: boolean;
  /** A hyphen the line breaking added: nothing in the source. */
  soft?: boolean;
  /** The paragraph it is of (index into `Sample.paragraphs`). */
  para: number;
  /** A place in the source (false: a page number, a running head). */
  placed: boolean;
  /** Given by layout: the source line SyncTeX gives. */
  line?: number;
  /** A kind of piece, for the report. */
  kind: string;
  /** Where the sample writes what prints it, when that is not at `from`: the `}` of a closing quote. */
  made?: number;
}

interface Wrapper {
  start: number;
  open: number;
  close: number;
}

interface Block {
  chars: Ch[];
  footnotes: Ch[][];
  /** Set on a line of its own (a heading, an item, a table row). */
  own: boolean;
}

interface Options {
  wrap: boolean;
  numbered: boolean;
  /** Also footnotes, \enquote, formulas, macros and tables. */
  hard: boolean;
}

// (made-up words; the lists' lengths set what the seeded picks give)
const WORDS = 'the a of and to in that we this bread crumbs loaf flour kneaded fermentable temperature was were is are higher lower than with for when sourdough baking yeast their hearth wholemeal starters stonework proofings results crust sample measure salts grain reported significant tray analysis however further moreover into across between these findings suggest may can not only also'.split(' ');
const LONG = 'information relationship particularly caramelisation considerations responsibilities refrigeration fermentation understanding experimental characteristics'.split(' ');
const KOREAN = '제빵사 반죽 효모 온도 연구 결과 화덕 껍질 발효물 효과 통해 굽는다 높았다 낮았다 그리고 그러나 또한 매우 작았다 컸다 이웃 장인 통밀빵 굽기 의도 비교 완성도 관계 분석 모형'.split(' ');
const NAMES = ['Kim', 'Lee', 'Park', 'Choi', 'Jung', 'Smith', 'Garcia', 'Nguyen', 'Muller', 'Brown'];
const PHRASES = ['the crust of stone loaves', 'heat in the ovens was higher', 'among young sourdoughs', 'as expected from prior work', '반죽의 온도는 향을 높였다'];

class Sample {
  readonly r: Rand;
  readonly o: Options;
  src = '';
  #col = 0;
  readonly blocks: Block[] = [];
  readonly wrappers: Wrapper[] = [];
  readonly paragraphs: Array<{ from: number; to: number }> = [];
  #cur: Ch[] = [];
  #footnotes: Ch[][] = [];
  #kind = 'word';
  /** Characters of an argument take the line of its end: collected while inside one. */
  #args: Ch[][] = [];
  #commands = 0;

  constructor(seed: number, o: Options) {
    this.r = new Rand(seed);
    this.o = o;
    this.raw('\\documentclass{article}\n');
    if (o.hard) this.raw('\\newcommand{\\studyname}{Stone Oven Study}\n');
    this.raw('\\begin{document}\n');
    const n = 10 + this.r.int(8);
    for (let i = 0; i < n; i++) {
      const what = this.r.next();
      if (i === 0 || what < 0.12) this.heading();
      else if (what < 0.2) this.list();
      else if (o.hard && what < 0.26) this.table();
      else this.paragraph();
      this.raw('\n\n');
      this.#col = 0;
    }
    this.raw('\\end{document}\n');
  }

  raw(s: string): void {
    this.src += s;
    const nl = s.lastIndexOf('\n');
    this.#col = nl >= 0 ? s.length - nl - 1 : this.#col + s.length;
  }

  #push(c: string, from: number, to: number, extra: Partial<Ch> = {}): Ch {
    const ch: Ch = { c, from, to, at: to - 1, para: this.paragraphs.length, placed: true, kind: this.#kind, ...extra };
    this.#cur.push(ch);
    for (const a of this.#args) a.push(ch);
    return ch;
  }

  /** Text as it stands in the source. */
  lit(s: string): void {
    const at = this.src.length;
    let k = 0;
    for (const c of s) {
      this.#push(c, at + k, at + k + c.length);
      k += c.length;
    }
    this.raw(s);
  }

  /** `source` prints `shown`; all of it belongs to each character. */
  sign(source: string, shown: string): void {
    const from = this.src.length;
    for (const c of shown) this.#push(c, from, from + source.length, c === ' ' ? { space: true } : {});
    this.raw(source);
  }

  space(): void {
    const at = this.src.length;
    this.raw(this.o.wrap && this.#col > 58 + this.r.int(14) ? '\n' : ' ');
    this.#push(' ', at, at + 1, { space: true });
  }

  /** `\name{…}` with text inside. */
  wrap(name: string, inner: () => void): void {
    const start = this.src.length;
    this.raw(name);
    const open = this.src.length;
    this.raw('{');
    const chars: Ch[] = [];
    this.#args.push(chars);
    inner();
    this.#args.pop();
    const close = this.src.length;
    this.raw('}');
    for (const c of chars) c.at = close;
    this.wrappers.push({ start, open, close });
  }

  word(korean: boolean): void {
    this.lit(korean ? this.r.pick(KOREAN) : this.r.chance(0.06) ? this.r.pick(LONG) : this.r.pick(WORDS));
  }

  words(n: number, korean: boolean): void {
    for (let i = 0; i < n; i++) {
      if (i > 0) this.space();
      this.word(korean);
    }
  }

  /** One of the pieces a sentence is made of. */
  piece(korean: boolean): void {
    const r = this.r;
    const kinds = ['word', 'word', 'word', 'word', 'word', 'emph', 'cite', 'textcite', 'quote', 'dash', 'escape', 'stats', 'formula', 'ref', 'accent', 'tilde', 'ldots', 'phrase', 'phrase', 'label', 'nested', 'number'];
    const hard = ['footnote', 'enquote', 'math', 'macro', 'footnote', 'enquote'];
    const kind = this.o.hard && r.chance(0.2) ? r.pick(hard) : r.pick(kinds);
    this.#kind = kind;
    this.#commands++;
    const cite = (): string => `${r.pick(NAMES)}, ${1990 + r.int(36)}`;
    switch (kind) {
      case 'word':
        this.word(korean);
        break;
      case 'number':
        this.lit(r.chance(0.5) ? String(10 + r.int(990)) : `${1 + r.int(9)},${100 + r.int(900)}`);
        break;
      case 'emph': {
        const name = r.pick(['\\textit', '\\emph', '\\textbf']);
        this.wrap(name, () => this.words(1 + r.int(4), korean));
        break;
      }
      case 'nested':
        this.wrap('\\textbf', () => {
          this.word(korean);
          this.space();
          this.wrap('\\emph', () => this.words(1 + r.int(2), korean));
          if (r.chance(0.5)) {
            this.space();
            this.word(korean);
          }
        });
        break;
      case 'cite':
        this.word(korean);
        this.space();
        this.sign(`\\parencite{key${this.#commands}${r.chance(0.3) ? `, other${this.#commands}` : ''}}`, r.chance(0.3) ? `(${cite()}; ${cite()})` : `(${cite()})`);
        break;
      case 'textcite':
        this.sign(`\\textcite{key${this.#commands}}`, `${r.pick(NAMES)} (${1990 + r.int(36)})`);
        break;
      case 'quote': {
        this.sign('``', '“');
        this.words(1 + r.int(3), korean);
        this.sign("''", '”');
        break;
      }
      case 'dash':
        if (r.chance(0.5)) {
          this.lit(String(1 + r.int(9)));
          this.sign('--', '–');
          this.lit(String(11 + r.int(9)));
        } else {
          this.word(korean);
          this.sign('---', '—');
          this.word(korean);
        }
        break;
      case 'escape': {
        const e = r.pick(['%', '&', '$', '#']);
        if (e === '$') {
          this.sign('\\$', '$');
          this.lit(String(1 + r.int(99)));
        } else {
          this.lit(String(1 + r.int(99)));
          this.sign(`\\${e}`, e);
        }
        break;
      }
      case 'stats': {
        const letter = r.pick(['M', 'SD', 'b', 'F']);
        this.wrap('\\textit', () => this.lit(letter));
        this.space();
        this.lit('=');
        this.space();
        this.lit(`${r.int(9)}.${10 + r.int(89)}`);
        break;
      }
      case 'formula': {
        const p = `.${String(1 + r.int(99)).padStart(3, '0')}`;
        const which = r.int(3);
        const n = 100 + r.int(900);
        if (which === 0) this.sign(`$p < ${p}$`, `p < ${p}`);
        else if (which === 1) this.sign(`$\\beta = ${p}$`, `β = ${p}`);
        else this.sign(`\\(n = ${n}\\)`, `n = ${n}`);
        break;
      }
      case 'ref':
        this.lit(r.pick(['Table', 'Figure']));
        this.sign('~', ' ');
        this.sign(`\\ref{x:${this.#commands}}`, String(1 + r.int(12)));
        break;
      case 'accent': {
        const [source, shown] = r.pick([["\\'e", 'é'], ['\\"{o}', 'ö'], ['\\~n', 'ñ'], ['\\c{c}', 'ç']] as const);
        this.lit(r.pick(['na', 'caf', 'Sch']));
        this.sign(source, shown);
        this.lit(r.pick(['ve', 'n', 'r']));
        break;
      }
      case 'tilde':
        this.word(korean);
        this.sign('~', ' ');
        this.word(korean);
        break;
      case 'ldots':
        this.word(korean);
        this.sign('\\ldots', '...');
        this.raw('{}');
        break;
      case 'phrase': {
        const words = r.pick(PHRASES).split(' ');
        words.forEach((w, i) => {
          if (i > 0) this.space();
          this.lit(w);
        });
        break;
      }
      case 'label':
        this.word(korean);
        this.raw(`\\label{p:${this.#commands}}`);
        break;
      case 'footnote': {
        this.word(korean);
        const start = this.src.length;
        const mark = this.#push('7', start, start, { kind: 'footnote mark' });
        this.raw('\\footnote');
        const open = this.src.length;
        this.raw('{');
        const chars: Ch[] = [];
        const keep = this.#cur;
        this.#cur = chars;
        this.words(3 + r.int(5), korean);
        this.lit('.');
        this.#cur = keep;
        const close = this.src.length;
        this.raw('}');
        mark.to = close + 1;
        mark.at = close;
        for (const c of chars) c.at = close;
        const bottom: Ch = { c: '7', from: start, to: close + 1, at: close, para: this.paragraphs.length, placed: true, kind: 'footnote mark' };
        this.#footnotes.push([bottom, ...chars]);
        this.wrappers.push({ start, open, close });
        break;
      }
      case 'enquote': {
        const start = this.src.length;
        const q: Ch[] = [this.#push('“', start, start)];
        this.wrap('\\enquote', () => this.words(1 + r.int(3), korean));
        q.push(this.#push('”', start, this.src.length, { made: this.src.length - 1 }));
        for (const c of q) {
          c.to = this.src.length;
          c.at = this.src.length - 1;
        }
        break;
      }
      case 'math': {
        const which = r.int(3);
        if (which === 0) this.sign('$\\chi^2(3) = 12.6$', 'χ2(3) = 12.6');
        else if (which === 1) this.sign('$\\frac{a}{b} \\leq 1$', 'a b ≤ 1');
        else this.sign('$x_{i} \\times y_{i}$', 'xi × yi');
        break;
      }
      case 'macro':
        this.sign('\\studyname{}', 'Stone Oven Study');
        break;
    }
    this.#kind = 'word';
  }

  sentence(korean: boolean): void {
    const r = this.r;
    const n = 4 + r.int(12);
    for (let i = 0; i < n; i++) {
      if (i > 0) {
        if (r.chance(0.08)) this.lit(',');
        this.space();
      }
      if (i === 0 && !korean) this.lit(r.pick(['The', 'We', 'Our', 'In', 'This', 'These']));
      else this.piece(korean);
    }
    this.lit(r.chance(0.9) ? '.' : '?');
  }

  #block(own: boolean): void {
    this.blocks.push({ chars: this.#cur, footnotes: this.#footnotes, own });
    this.#cur = [];
    this.#footnotes = [];
  }

  #paragraphEnd(from: number): void {
    this.paragraphs.push({ from, to: this.src.length });
  }

  paragraph(): void {
    const from = this.src.length;
    const korean = this.r.chance(0.2);
    const n = 2 + this.r.int(4);
    for (let i = 0; i < n; i++) {
      if (i > 0) this.space();
      this.sentence(korean);
    }
    if (this.o.wrap && this.r.chance(0.15)) this.raw(' % a note to myself about this paragraph');
    this.#block(false);
    this.#paragraphEnd(from);
  }

  heading(): void {
    const from = this.src.length;
    const name = this.r.pick(['\\section', '\\subsection']);
    this.#kind = 'heading';
    let number: Ch | null = null;
    if (this.o.numbered) {
      number = this.#push(String(1 + this.r.int(9)), from, from);
      this.#push(' ', from, from, { space: true });
    }
    this.wrap(name, () => {
      const n = 1 + this.r.int(4);
      for (let i = 0; i < n; i++) {
        if (i > 0) this.space();
        this.lit(this.r.pick(['Method', 'Results', 'Flour', 'Loaf', 'Proofing', 'Fermented', 'Discussion', 'Measures', '연구', '결과']));
      }
    });
    if (number) {
      number.to = this.src.length;
      number.at = this.src.length - 1;
    }
    this.#kind = 'word';
    this.#block(true);
    this.#paragraphEnd(from);
  }

  list(): void {
    const from = this.src.length;
    const env = this.r.pick(['itemize', 'enumerate']);
    this.raw(`\\begin{${env}}\n`);
    const n = 2 + this.r.int(3);
    for (let i = 0; i < n; i++) {
      this.#kind = 'item mark';
      this.sign('\\item', env === 'itemize' ? '•' : `${i + 1}.`);
      this.#kind = 'word';
      this.space();
      this.sentence(this.r.chance(0.15));
      this.raw('\n');
      this.#col = 0;
      this.#block(true);
    }
    this.raw(`\\end{${env}}`);
    this.#paragraphEnd(from);
  }

  table(): void {
    const from = this.src.length;
    this.raw('\\begin{tabular}{lrr}\n\\hline\n');
    const n = 2 + this.r.int(3);
    for (let i = 0; i < n; i++) {
      this.#kind = 'table';
      this.lit(this.r.pick(['Alpha', 'Beta', 'Flour', 'Loaf', 'Gamma']));
      this.raw(' & ');
      this.#push(' ', this.src.length, this.src.length, { space: true });
      this.lit(`${this.r.int(9)}.${10 + this.r.int(89)}`);
      this.raw(' & ');
      this.#push(' ', this.src.length, this.src.length, { space: true });
      this.lit(`.${10 + this.r.int(89)}`);
      this.raw(' \\\\\n');
      this.#col = 0;
      this.#kind = 'word';
      this.#block(true);
    }
    this.raw('\\end{tabular}');
    this.#paragraphEnd(from);
  }

  /** The pages' lines: broken at spaces (and in long words), with page breaks and footnotes. */
  layout(): Ch[][] {
    const r = this.r;
    const lines: Ch[][] = [];
    const lineStarts = [0];
    for (let i = 0; i < this.src.length; i++) if (this.src[i] === '\n') lineStarts.push(i + 1);
    const lineOf = (at: number): number => {
      let lo = 0;
      let hi = lineStarts.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (lineStarts[mid]! <= at) lo = mid;
        else hi = mid - 1;
      }
      return lo + 1;
    };
    /** One typeset line: the source line SyncTeX gives its characters, now and then off by one. */
    const set = (chars: Ch[]): void => {
      if (chars.length === 0) return;
      const off = r.chance(0.12) ? (r.chance(0.5) ? 1 : -1) : 0;
      for (const c of chars) c.line = c.placed ? Math.max(1, lineOf(c.at) + off) : 0;
      lines.push(chars);
    };
    const width = 52 + r.int(40);
    let onPage = 0;
    let feet: Ch[][] = [];
    let page = 1;
    const perPage = 14 + r.int(14);
    const furniture = (text: string): Ch[] => [...text].map((c) => ({ c, from: -1, to: -1, at: 0, para: -1, placed: false, space: c === ' ', kind: 'furniture' }));
    const count = (): void => {
      if (++onPage < perPage) return;
      for (const f of feet) set(f);
      feet = [];
      set(furniture(String(page++)));
      set(furniture(`RUNNING HEAD ${page}`));
      onPage = 0;
    };
    for (const b of this.blocks) {
      feet.push(...b.footnotes);
      let cur: Ch[] = [];
      let i = 0;
      const chars = b.chars;
      while (i < chars.length) {
        if (chars[i]!.space) {
          cur.push(chars[i]!);
          i++;
          continue;
        }
        let j = i;
        while (j < chars.length && !chars[j]!.space) j++;
        const word = chars.slice(i, j);
        if (cur.length > 0 && cur.length + word.length > width && !b.own) {
          const room = width - cur.length;
          if (word.length >= 8 && room >= 4 && word.every((c) => /[a-z]/.test(c.c)) && r.chance(0.6)) {
            const k = Math.min(word.length - 3, Math.max(3, room - 1));
            cur.push(...word.slice(0, k), { ...word[k - 1]!, c: '-', soft: true });
            set(cur);
            count();
            cur = word.slice(k);
          } else {
            set(cur);
            count();
            cur = [...word];
          }
        } else cur.push(...word);
        i = j;
      }
      set(cur);
      count();
    }
    for (const f of feet) set(f);
    set(furniture(String(page)));
    return lines;
  }

  /** The source a drag from the page character `a` to `b` has to select (the brief's rule 6). */
  truth(a: Ch, b: Ch, printed: readonly Ch[]): [number, number] {
    // (an end in what a command makes stands for the whole command: its other side too)
    const from = Math.min(a.from, b.from);
    const to = Math.max(a.to, b.to);
    let s = from;
    let e = to;
    for (;;) {
      let ns = s;
      let ne = e;
      for (const w of this.wrappers) {
        const open = w.open >= s && w.open < e;
        const close = w.close >= s && w.close < e;
        if (close && !open && w.open < s) ns = Math.min(ns, w.start);
        if (open && !close && w.close >= e) ne = Math.max(ne, w.close + 1);
      }
      if (ns === s && ne === e) return [s, e];
      // nothing that prints may be taken for it
      const taken = (at: number): boolean => (at >= ns && at < s) || (at >= e && at < ne);
      if (printed.some((c) => taken(c.from) || (c.made !== undefined && taken(c.made)))) return [from, to];
      s = ns;
      e = ne;
    }
  }
}

interface Drag {
  page: PageText;
  want: [number, number];
  /** The kinds of the two edges. */
  kinds: [string, string];
  /** The paragraphs the drag touched, as source ranges. */
  allowed: [number, number];
}

function pageTextOf(lines: Ch[][], first: number, last: number, stream: Ch[], starts: number[], text: string, backward: boolean): PageText {
  // as the preview hands it over: the highlight and some text around it
  const from = starts[first]!;
  const to = starts[last]! + stream[last]!.c.length;
  const lo = Math.max(0, from - 400);
  const hi = Math.min(text.length, to + 400);
  const places: PageText['places'][number][] = [];
  let at = 0;
  for (const line of lines) {
    for (const c of line) {
      const end = at + c.c.length;
      if (c.line! > 0 && end > lo && at < hi) {
        const p = places[places.length - 1];
        if (p && p.line === c.line && p.to === at - lo) p.to = end - lo;
        else places.push({ from: Math.max(0, at - lo), to: end - lo, file: 'main.tex', line: c.line!, version: 0 });
      }
      at = end;
    }
    at += 1;
  }
  return { text: text.slice(lo, hi), places, from: from - lo, to: to - lo, backward };
}

function drags(sample: Sample, r: Rand, n: number): Drag[] {
  const lines = sample.layout();
  const stream: Ch[] = [];
  const starts: number[] = [];
  let text = '';
  for (const line of lines) {
    for (const c of line) {
      starts.push(text.length);
      stream.push(c);
      text += c.c;
    }
    text += '\n';
  }
  const edge = (c: Ch): boolean => !c.space && !c.soft && c.placed;
  const printed = stream.filter((c) => !c.space && c.placed);
  const out: Drag[] = [];
  while (out.length < n) {
    const i = r.int(stream.length);
    const what = r.next();
    const len = what < 0.4 ? 1 + r.int(15) : what < 0.75 ? 16 + r.int(105) : 121 + r.int(500);
    let j = Math.min(stream.length - 1, i + len - 1);
    let a = i;
    while (a < stream.length && !edge(stream[a]!)) a++;
    while (j >= 0 && !edge(stream[j]!)) j--;
    if (a > j || a >= stream.length) continue;
    const first = stream[a]!;
    const last = stream[j]!;
    // a footnote's text lies at the page's foot: a drag from the body into it has no one range
    if (first.from > last.from) continue;
    const want = sample.truth(first, last, printed);
    const pa = sample.paragraphs[first.para]!;
    const pb = sample.paragraphs[last.para]!;
    out.push({
      page: pageTextOf(lines, a, j, stream, starts, text, r.chance(0.3)),
      want,
      kinds: [first.kind, last.kind],
      allowed: [Math.min(pa.from, want[0]), Math.max(pb.to, want[1])],
    });
  }
  return out;
}

async function run(hard: boolean, docs: number, each: number): Promise<{ total: number; exact: number; lines: number; none: number; elsewhere: number; said: number; wrong: Map<string, number> }> {
  let total = 0;
  let exact = 0;
  let lines = 0;
  let none = 0;
  let elsewhere = 0;
  // exact selections of which something would be said besides
  let said = 0;
  const wrong = new Map<string, number>();
  for (let d = 0; d < docs; d++) {
    // (a busy machine: the test runner's messages get through between documents)
    await new Promise((resolve) => setImmediate(resolve));
    const r = new Rand(9000 + d * 17 + (hard ? 1 : 0));
    const sample = new Sample(100 + d * 31 + (hard ? 7 : 0), { wrap: d % 2 === 0, numbered: d % 3 !== 0, hard });
    for (const drag of drags(sample, r, each)) {
      total++;
      const found = findInSource(sample.src, drag.page, 'main.tex', (line) => line);
      if (!found) {
        none++;
        wrong.set(`none: ${drag.kinds.join(' … ')}`, (wrong.get(`none: ${drag.kinds.join(' … ')}`) ?? 0) + 1);
        continue;
      }
      if (found.kind === 'lines') lines++;
      else if (found.from < drag.allowed[0] || found.to > drag.allowed[1]) elsewhere++;
      if (found.kind === 'words' && found.from === drag.want[0] && found.to === drag.want[1]) {
        exact++;
        if (found.cutsNote) said++;
      } else {
        const key = `${found.kind}: ${found.from !== drag.want[0] ? drag.kinds[0] : '='} … ${found.to !== drag.want[1] ? drag.kinds[1] : '='}`;
        wrong.set(key, (wrong.get(key) ?? 0) + 1);
      }
    }
  }
  return { total, exact, lines, none, elsewhere, said, wrong };
}

describe('random drags', () => {
  test('2,000 drags over paragraphs, headings and lists', async () => {
    const res = await run(false, 100, 20);
    console.log(`decisive text: ${res.exact} of ${res.total} exact (${((100 * res.exact) / res.total).toFixed(2)} %), ${res.lines} whole lines, ${res.none} nothing, ${res.elsewhere} reaching another paragraph`);
    console.log([...res.wrong].sort((a, b) => b[1] - a[1]).slice(0, 12));
    expect(res.total).toBe(2000);
    expect(res.elsewhere).toBe(0);
    // (nothing is said after an exact selection in ordinary text)
    expect(res.said).toBe(0);
    expect(res.exact / res.total).toBeGreaterThanOrEqual(0.99);
  }, 300_000);

  test('600 drags with footnotes, \\enquote, formulas, macros and tables', async () => {
    const res = await run(true, 30, 20);
    console.log(`harder text: ${res.exact} of ${res.total} exact (${((100 * res.exact) / res.total).toFixed(2)} %), ${res.lines} whole lines, ${res.none} nothing, ${res.elsewhere} reaching another paragraph`);
    console.log([...res.wrong].sort((a, b) => b[1] - a[1]).slice(0, 12));
    expect(res.elsewhere).toBe(0);
    expect(res.exact / res.total).toBeGreaterThanOrEqual(0.95);
  }, 300_000);
});
