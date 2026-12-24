/**
 * Named styles (docs/22 §2.3, §5 "Named styles"): the styles a picture can use, read from where
 * TikZ takes them (the picture's options, a scope's, `\tikzset` and `\tikzstyle` in the picture, and
 * the paper's preamble), applied to items and taken off them by name, made from a selection, and
 * edited key by key where they are defined.
 *
 * A style is pgfkeys' `name/.style={…}` under `/tikz/`, in TeX's order: `/.style` (and `/.estyle`,
 * `/.style 2 args`, `/.style n args`, `/.style args`) sets it afresh, `/.append style` and
 * `/.prefix style` add to it, `/.default` gives its argument a default, `/.code` makes it code (read
 * only). `\tikzstyle{name}=[…]` is `/.style`, `+=` `/.append style`. A style is visible from its
 * definition to the end of the group it is in (the picture, a scope); the preamble's everywhere.
 * `every …` styles apply by themselves and are listed as such.
 *
 * Every edit is a list of replacements in the picture's text, plus, for a definition in the
 * preamble, replacements in the main file's text (its preamble is its start), which the project
 * window computes again from a small intent (`PreambleStyleIntent`), as it does a library.
 */
import { documentColours } from './colours.ts';
import type { Replacement } from './edit.ts';
import { applyReplacements, optionsOf, setOption } from './edit.ts';
import type { Item, Option, Options, Picture, Scope, Span, Statement } from './parse.ts';
import { flatItems } from './parse.ts';
import type { Shading, StyleField } from './style.ts';
import { fieldOf, isColour, setShading, setStyle } from './style.ts';
import { mannerOf } from './write.ts';

// ---------------------------------------------------------------- what is read

export type StyleHandler = 'style' | 'append style' | 'prefix style' | 'add style' | 'code' | 'add code' | 'default' | 'value required';

/** One definition of a style, where it is written. */
export interface StyleDef {
  name: string;
  /** pgfkeys' handler as it acts: `style` sets the style afresh (also `/.estyle`, `/.style n args`, …). */
  handler: StyleHandler;
  /** The handler as written (`style 2 args`, `estyle`, `code`, …; `\tikzstyle`'s as the handler it stands for). */
  written: string;
  /** The text it is in: the picture's, or the preamble (the main file's text up to `\begin{document}`). */
  text: 'picture' | 'preamble';
  where: 'picture' | 'scope' | 'preamble';
  /** How: in an option list (the picture's or a scope's), `\tikzset{…}`, `\tikzstyle…=[…]`, `\pgfkeys{/tikz/…}`. */
  form: 'option' | 'tikzset' | 'tikzstyle' | 'pgfkeys';
  /** The whole definition: `box/.style={…}`, or `\tikzstyle{box}=[…]`. */
  span: Span;
  /** The keys: with their braces or brackets (`delimited`), or a bare value (`box/.style=red`). */
  list: Span;
  delimited: boolean;
  /** Arguments: 2 for `/.style 2 args`, n for `/.style n args`, the `#k` of `/.style args`' pattern, 1 for `#1` in `/.style`. */
  args: number;
  /** `/.style args`' pattern (`#1 and #2`). */
  pattern: string | null;
  /** `/.default`'s value. */
  value: string | null;
  /** Its keys can be edited here (not code, not `/.add style`). */
  editable: boolean;
  /** `/.add style`'s first group (the keys put before the style's). */
  prefix?: Span;
  /** The scope it is local to (its span in the picture), null for the picture's top level and the preamble. */
  container: Span | null;
  /** From where it applies, in the picture's text (-1 for the preamble). */
  at: number;
}

/** What a style sets that the style panel shows (style.ts's fields), as its keys write it. */
export interface StyleSetting {
  field: StyleField;
  value: string;
}

export interface NamedStyle {
  name: string;
  /** Every definition, in TeX's order (the preamble's first). */
  defs: StyleDef[];
  /** The definitions in effect: the last that sets it afresh, and those that add to it after. */
  chain: StyleDef[];
  /** Where its definition in effect is: the last that sets it afresh (else its first). */
  where: 'picture' | 'scope' | 'preamble';
  /** Its keys, merged in TeX's order, as text: `draw=ink, fill=soft`. */
  keys: string;
  entries: string[];
  /** What it sets that the style panel understands: stroke, fill, width, dash, tips, shape, … (the last key for each wins), with the styles it uses by name opened in place. */
  sets: StyleSetting[];
  /** Shading keys it sets (`top color=…`), as text. */
  shading: string[];
  /** For a swatch: the stroke and fill colours as xcolor expressions (resolve them with colours.ts `colourHex`). */
  swatch: { stroke: string | null; fill: string | null };
  /** Other named styles it uses by name. */
  uses: string[];
  /** The arguments it takes (0: none). */
  args: number;
  pattern: string | null;
  /** Its argument's default (`/.default`): with one, it can be applied without an argument. */
  default: string | null;
  /** `every node`, `every path`, …: TikZ applies it by itself; it is never added to an item. */
  automatic: boolean;
  /** Defined only inside scopes: only items in them can take it. */
  scoped: boolean;
  /** Can be put on an item by name (with arguments asked for when `args > 0` and there is no default). */
  applicable: boolean;
  /** Its keys can be edited here. */
  editable: boolean;
  /** Why it is not applicable or not editable. */
  why?: string;
}

// ---------------------------------------------------------------- helpers copied from parse.ts and style.ts

const isBlank = (c: string | undefined): boolean => c === ' ' || c === '\t' || c === '\n' || c === '\r';

/** Text with its comments blanked to spaces (offsets kept): a `%` not escaped, to the end of its line. */
export function blankComments(s: string): string {
  let out = '';
  let last = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '\\') i++;
    else if (c === '%') {
      let j = i;
      while (j < s.length && s[j] !== '\n') j++;
      out += s.slice(last, i) + ' '.repeat(j - i);
      last = j;
      i = j - 1;
    }
  }
  return out + s.slice(last);
}

/**
 * The end of the group opening at `open` (`{`, `[` or `(`): the index after its close, or -1 (as
 * parse.ts's Reader.group: braces nest inside all three, `\x` skipped; comments already blanked).
 */
function groupEnd(s: string, open: number, end = s.length): number {
  const o = s[open];
  const close = o === '{' ? '}' : o === '[' ? ']' : ')';
  let depth = 0;
  for (let j = open; j < end; ) {
    const c = s[j]!;
    if (c === '\\') j += 2;
    else if (c === '{' && o !== '{') {
      j = groupEnd(s, j, end);
      if (j < 0) return -1;
    } else {
      if (c === o) depth++;
      else if (c === close && --depth === 0) return j + 1;
      j++;
    }
  }
  return -1;
}

function trimmed(s: string, from: number, to: number): Span {
  while (from < to && isBlank(s[from])) from++;
  while (to > from && isBlank(s[to - 1])) to--;
  return { from, to };
}

/** The comma-separated entries between `from` and `to`, as parse.ts's `options` splits a list (keys, values, spans). */
function entriesIn(s: string, from: number, to: number): Option[] {
  const list: Option[] = [];
  const push = (a: number, b: number): void => {
    const sp = trimmed(s, a, b);
    if (sp.to === sp.from) return;
    let eq = -1;
    let d = 0;
    for (let k = sp.from; k < sp.to; k++) {
      const c = s[k]!;
      if (c === '\\') k++;
      else if (c === '{' || c === '(' || c === '[') d++;
      else if (c === '}' || c === ')' || c === ']') d--;
      else if (c === '=' && d === 0) {
        eq = k;
        break;
      }
    }
    if (eq < 0) list.push({ kind: 'option', span: sp, key: s.slice(sp.from, sp.to), keySpan: sp });
    else {
      const keySpan = trimmed(s, sp.from, eq);
      list.push({ kind: 'option', span: sp, key: s.slice(keySpan.from, keySpan.to), keySpan, value: trimmed(s, eq + 1, sp.to) });
    }
  };
  let depth = 0;
  let start = from;
  for (let j = from; j < to; j++) {
    const c = s[j]!;
    if (c === '\\') j++;
    else if (c === '{' || c === '(' || c === '[') depth++;
    else if (c === '}' || c === ')' || c === ']') depth--;
    else if (c === ',' && depth === 0) {
      push(start, j);
      start = j + 1;
    }
  }
  push(start, to);
  return list;
}

/**
 * The keys `matches` of `list` made into `entry` (the first replaced, the others removed), or
 * removed (`entry` null); `entry` added at the end when there are none (a list made at `at`).
 * Copied from style.ts (`editList`, not exported there), unchanged.
 */
function editList(text: string, list: Options | undefined, all: readonly Option[], matches: readonly Option[], entry: string | null, at: number): Replacement[] {
  if (matches.length === 0) {
    if (entry === null) return [];
    if (!list) return [{ from: at, to: at, insert: `[${entry}]` }];
    const last = all[all.length - 1];
    if (!last) return [{ from: list.span.from + 1, to: list.span.to - 1, insert: entry }];
    const sep = /,\s/.test(text.slice(list.span.from, list.span.to)) || all.length === 1 ? ', ' : ',';
    return [{ from: last.span.to, to: last.span.to, insert: `${sep}${entry}` }];
  }
  const out: Replacement[] = [];
  const kept = new Set(all.filter((o) => !matches.includes(o)));
  if (entry !== null) {
    const first = matches[0]!;
    if (text.slice(first.span.from, first.span.to) !== entry) out.push({ from: first.span.from, to: first.span.to, insert: entry });
    kept.add(first);
  }
  if (kept.size === 0) return [{ from: list!.span.from, to: list!.span.to, insert: '' }];
  let seenKept = false;
  all.forEach((o, i) => {
    if (kept.has(o)) {
      seenKept = true;
      return;
    }
    // before the first kept key a key goes with the comma after it, after one with the comma before it
    if (seenKept) out.push({ from: all[i - 1]!.span.to, to: o.span.to, insert: '' });
    else out.push({ from: o.span.from, to: all[i + 1]!.span.from, insert: '' });
  });
  return out;
}

/** Whether braces pair in a text (`\{` and `\}` apart). */
function balanced(s: string): boolean {
  let d = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '\\') i++;
    else if (c === '{') d++;
    else if (c === '}' && --d < 0) return false;
  }
  return d === 0;
}

const lineIndent = (s: string, offset: number): string => /^[ \t]*/.exec(s.slice(s.lastIndexOf('\n', offset - 1) + 1))![0];

// ---------------------------------------------------------------- reading definitions

/** At most this many definitions are read from one text (a hostile preamble costs nothing more). */
const MAX_DEFS = 4000;

const HANDLERS: Record<string, { handler: StyleHandler; args?: 'two' | 'n' | 'pattern' }> = {
  style: { handler: 'style' },
  estyle: { handler: 'style' },
  'style 2 args': { handler: 'style', args: 'two' },
  'style n args': { handler: 'style', args: 'n' },
  'style args': { handler: 'style', args: 'pattern' },
  'estyle args': { handler: 'style', args: 'pattern' },
  'append style': { handler: 'append style' },
  'prefix style': { handler: 'prefix style' },
  'add style': { handler: 'add style' },
  code: { handler: 'code' },
  ecode: { handler: 'code' },
  'code 2 args': { handler: 'code' },
  'code n args': { handler: 'code' },
  'code args': { handler: 'code' },
  'ecode args': { handler: 'code' },
  'append code': { handler: 'add code' },
  'prefix code': { handler: 'add code' },
  'add code': { handler: 'add code' },
  default: { handler: 'default' },
  'value required': { handler: 'value required' },
};

/** A name a style may have here: no TeX or pgfkeys syntax in it. */
const plainName = (n: string): boolean => n.length > 0 && n.length <= 80 && !/[#\\{}=,[\]%/\n\r]/.test(n);

interface Where {
  text: 'picture' | 'preamble';
  where: StyleDef['where'];
  form: StyleDef['form'];
  container: Span | null;
  at: number;
}

/** The highest `#k` in a text. */
function argsIn(s: string): number {
  let n = 0;
  for (const m of s.matchAll(/#+([1-9])/g)) n = Math.max(n, Number(m[1]));
  return n;
}

/** A group at i (after blanks), or one token: its span. */
function argAt(s: string, i: number, end: number): Span | null {
  const k = trimmed(s, i, end).from;
  if (k >= end) return null;
  if (s[k] === '{') {
    const g = groupEnd(s, k, end);
    return g < 0 ? null : { from: k, to: g };
  }
  return { from: k, to: k + 1 };
}

/**
 * The definitions in one option list's entries (`s` blanked), with pgfkeys' default path (`/tikz/`
 * for TikZ's options and `\tikzset`, `/` for `\pgfkeys`), which `….cd` changes.
 */
function defsIn(s: string, entries: readonly Option[], w: Where, path: string, out: StyleDef[]): void {
  for (const o of entries) {
    if (out.length >= MAX_DEFS) return;
    const m = /^(.*)\/\.([a-z][a-z0-9 ]*)$/.exec(o.key);
    if (!m) continue;
    const full = m[1]!.startsWith('/') ? m[1]! : path + m[1]!;
    if (m[2] === 'cd') {
      path = (full.endsWith('/') ? full : full + '/').replace(/\/{2,}/g, '/');
      continue;
    }
    const h = HANDLERS[m[2]!];
    if (!h || !full.startsWith('/tikz/')) continue;
    const name = full.slice(6).trim();
    if (!plainName(name)) continue;
    const def: StyleDef = { name, handler: h.handler, written: m[2]!, text: w.text, where: w.where, form: w.form, span: o.span, list: o.value ?? { from: o.span.to, to: o.span.to }, delimited: false, args: 0, pattern: null, value: null, editable: false, container: w.container, at: w.at };
    const v = o.value;
    if (h.handler === 'value required') {
      out.push(def);
      continue;
    }
    if (!v || v.to <= v.from) continue;
    const whole = s[v.from] === '{' && groupEnd(s, v.from, v.to) === v.to;
    if (h.handler === 'default') def.value = whole ? s.slice(v.from + 1, v.to - 1) : s.slice(v.from, v.to);
    else if (h.handler === 'code' || h.handler === 'add code') def.list = v;
    else if (h.args === 'n' || h.args === 'pattern' || h.handler === 'add style') {
      // two arguments: `{2}{…}`, `{#1 and #2}{…}`, `{prefix}{suffix}`
      const a = argAt(s, v.from, v.to);
      const b = a ? argAt(s, a.to, v.to) : null;
      if (!a || !b || b.to !== v.to || s[b.from] !== '{') continue;
      const first = s[a.from] === '{' ? s.slice(a.from + 1, a.to - 1) : s.slice(a.from, a.to);
      def.list = b;
      def.delimited = true;
      if (h.args === 'n') {
        if (!/^\s*\d\s*$/.test(first)) continue;
        def.args = Number(first.trim());
      } else if (h.args === 'pattern') {
        def.pattern = first;
        def.args = argsIn(first);
      } else if (s[a.from] === '{') def.prefix = a;
      def.editable = h.handler !== 'add style';
    } else {
      def.list = v;
      def.delimited = whole;
      def.args = h.args === 'two' ? 2 : argsIn(whole ? s.slice(v.from + 1, v.to - 1) : s.slice(v.from, v.to)) > 0 ? 1 : 0;
      def.editable = true;
    }
    out.push(def);
  }
}

/**
 * The command at i (`\tikzset{…}`, `\pgfkeys{…}`, `\tikzstyle…=[…]`) read for definitions; the
 * index after it, or -1 when it is none of them or does not close.
 */
function commandAt(s: string, i: number, w: Omit<Where, 'form'>, out: StyleDef[]): number {
  const name = /^\\(tikzset|pgfkeys|tikzstyle)(?![A-Za-z@])/.exec(s.slice(i, i + 12))?.[1];
  if (!name) return -1;
  let k = i + 1 + name.length;
  while (k < s.length && isBlank(s[k])) k++;
  if (name !== 'tikzstyle') {
    if (s[k] !== '{') return -1;
    const g = groupEnd(s, k);
    if (g < 0) return -1;
    defsIn(s, entriesIn(s, k + 1, g - 1), { ...w, form: name === 'tikzset' ? 'tikzset' : 'pgfkeys' }, name === 'tikzset' ? '/tikz/' : '/', out);
    return g;
  }
  // \tikzstyle{name}[default]+=[keys], \tikzstyle name=[keys] (tikz.code.tex: the keys run to the first `]` outside braces)
  let styleName: string;
  if (s[k] === '{') {
    const g = groupEnd(s, k);
    if (g < 0) return -1;
    styleName = s.slice(k + 1, g - 1).trim();
    k = g;
  } else {
    const eq = s.indexOf('=', k);
    if (eq < 0 || eq - k > 80) return -1;
    styleName = s.slice(k, eq).trim();
    k = eq;
  }
  const eq = s.indexOf('=', k);
  if (eq < 0 || eq - k > 200) return -1;
  const between = s.slice(k, eq);
  let open = eq + 1;
  while (open < s.length && isBlank(s[open])) open++;
  if (s[open] !== '[') return -1;
  let close = -1;
  let d = 0;
  for (let j = open + 1; j < s.length; j++) {
    const c = s[j];
    if (c === '\\') j++;
    else if (c === '{') d++;
    else if (c === '}') d--;
    else if (c === ']' && d === 0) {
      close = j;
      break;
    }
  }
  if (close < 0) return -1;
  if (!plainName(styleName) || out.length >= MAX_DEFS) return close + 1;
  const span = { from: i, to: close + 1 };
  const base = { name: styleName, text: w.text, where: w.where, form: 'tikzstyle' as const, span, container: w.container, at: w.at, pattern: null, value: null };
  const dm = /\[([^\]]*)\]/.exec(between);
  if (dm) out.push({ ...base, handler: 'default', written: 'default', list: span, delimited: false, args: 0, editable: false, value: dm[1]! });
  const list = { from: open, to: close + 1 };
  const handler = between.includes('+') ? 'append style' : 'style';
  out.push({ ...base, handler, written: handler, list, delimited: true, args: argsIn(s.slice(open + 1, close)) > 0 ? 1 : 0, editable: true });
  return close + 1;
}

/** The definitions of a preamble (the main file's text up to `\begin{document}`; a whole main file may be given). */
export function preambleStyleDefs(preamble: string): StyleDef[] {
  const cut = preamble.search(/\\begin\s*\{document\}/);
  const s = blankComments(cut >= 0 ? preamble.slice(0, cut) : preamble);
  const out: StyleDef[] = [];
  const re = /\\(?:tikzset|pgfkeys|tikzstyle)(?![A-Za-z@])/g;
  for (let m = re.exec(s); m && out.length < MAX_DEFS; m = re.exec(s)) {
    // an escaped backslash before it: not a command
    let b = 0;
    for (let j = m.index - 1; j >= 0 && s[j] === '\\'; j--) b++;
    if (b % 2) continue;
    const end = commandAt(s, m.index, { text: 'preamble', where: 'preamble', container: null, at: -1 }, out);
    if (end > 0) re.lastIndex = end;
  }
  return out;
}

/** The definitions of a picture: its options, its scopes' options, its `\tikzset`, `\tikzstyle` and `\pgfkeys` items. */
export function pictureStyleDefs(pic: Picture): StyleDef[] {
  const s = blankComments(pic.text);
  const out: StyleDef[] = [];
  if (pic.options) defsIn(s, pic.options.list, { text: 'picture', where: 'picture', form: 'option', container: null, at: pic.options.span.from }, '/tikz/', out);
  for (const { item, scopes } of flatItems(pic.items)) {
    const inner = scopes[scopes.length - 1];
    if (item.kind === 'scope' && item.options) defsIn(s, item.options.list, { text: 'picture', where: 'scope', form: 'option', container: item.span, at: item.options.span.from }, '/tikz/', out);
    else if (item.kind === 'opaque' && (item.name === 'tikzset' || item.name === 'tikzstyle' || item.name === 'pgfkeys')) {
      commandAt(s, item.span.from, { text: 'picture', where: inner ? 'scope' : 'picture', container: inner ? inner.span : null, at: item.span.from }, out);
    }
    if (out.length >= MAX_DEFS) break;
  }
  return out;
}

// ---------------------------------------------------------------- styles

const FIELDS: readonly StyleField[] = ['color', 'width', 'dash', 'arrows', 'fill', 'pattern', 'patternColor', 'opacity', 'corners', 'shape', 'sides', 'innerSep', 'minSize', 'textWidth', 'align'];
const SHADING_KEYS = new Set(['top color', 'bottom color', 'left color', 'right color', 'middle color', 'ball color', 'shading angle', 'shading', 'inner color', 'outer color']);

interface Entry {
  o: Option;
  /** The (blanked) text it is in. */
  s: string;
}

const entryText = (e: Entry): string => e.s.slice(e.o.span.from, e.o.span.to);
const valueText = (e: Entry): string | null => (e.o.value ? e.s.slice(e.o.value.from, e.o.value.to) : null);

/** A definition's keys as entries of the (blanked) text they are in. */
function entriesOf(def: StyleDef, s: string): Entry[] {
  if (!def.editable && def.handler !== 'add style') return [];
  const from = def.delimited ? def.list.from + 1 : def.list.from;
  const to = def.delimited ? def.list.to - 1 : def.list.to;
  return entriesIn(s, from, to).map((o) => ({ o, s }));
}

/** What entries set, field by field (the last for each; `draw=` before a bare colour for the stroke). */
function settingsOf(entries: readonly Entry[], colours?: ReadonlySet<string>): StyleSetting[] {
  const out: StyleSetting[] = [];
  for (const field of FIELDS) {
    const found = entries.filter((e) => fieldOf(e.o, colours) === field);
    if (found.length === 0) continue;
    const e = field === 'color' ? ([...found].reverse().find((x) => x.o.key === 'draw') ?? found[found.length - 1]!) : found[found.length - 1]!;
    let value = valueText(e) ?? e.o.key;
    if (field === 'fill' && !e.o.value) value = 'fill';
    if (field === 'corners') value = entryText(e).replace(/\s*=\s*/, '=');
    out.push({ field, value });
  }
  return out;
}

/** A style from its definitions in TeX's order (all of one name). */
function foldStyle(name: string, defs: readonly StyleDef[], texts: { picture: string; preamble: string }, names: ReadonlySet<string>, colours: ReadonlySet<string>): { style: NamedStyle; entries: Entry[] } {
  const textOf = (d: StyleDef): string => (d.text === 'picture' ? texts.picture : texts.preamble);
  let parts: Entry[][] = [];
  let chain: StyleDef[] = [];
  let base: StyleDef | null = null;
  let args = 0;
  let pattern: string | null = null;
  let dflt: string | null = null;
  let code = false;
  let addedCode = false;
  for (const d of defs) {
    switch (d.handler) {
      case 'style':
        parts = [entriesOf(d, textOf(d))];
        chain = [d];
        base = d;
        args = d.args;
        pattern = d.pattern;
        code = false;
        addedCode = false;
        break;
      case 'append style':
        parts.push(entriesOf(d, textOf(d)));
        chain.push(d);
        break;
      case 'prefix style':
        parts.unshift(entriesOf(d, textOf(d)));
        chain.push(d);
        break;
      case 'add style': {
        // `{prefix}{suffix}`: the first part before, the second after
        const s = textOf(d);
        if (d.prefix) parts.unshift(entriesIn(s, d.prefix.from + 1, d.prefix.to - 1).map((o) => ({ o, s })));
        parts.push(entriesOf(d, s));
        chain.push(d);
        break;
      }
      case 'code':
        parts = [];
        chain = [d];
        base = d;
        code = true;
        break;
      case 'add code':
        addedCode = true;
        chain.push(d);
        break;
      case 'default':
        dflt = d.value;
        break;
      case 'value required':
        dflt = null;
        break;
    }
  }
  const entries = parts.flat();
  const sets = settingsOf(entries, colours);
  const automatic = /^every\s/.test(name);
  const defined = defs.filter((d) => d.handler !== 'default' && d.handler !== 'value required');
  const scoped = defined.length > 0 && defined.every((d) => d.container !== null);
  const editable = !code && base !== null && chain.every((d) => d.editable);
  const applicable = !automatic && !code && base !== null;
  let why: string | undefined;
  if (code) why = 'defined by code (/.code), not by keys';
  else if (base === null) why = 'only added to (/.append style), never set: its first part is elsewhere';
  else if (automatic) why = 'TikZ applies it by itself';
  else if (!editable) why = 'defined with /.add style: change it in the source';
  else if (addedCode) why = 'has code added (/.append code): only its keys are shown';
  const uses = [...new Set(entries.filter((e) => names.has(e.o.key) && e.o.key !== name).map((e) => e.o.key))];
  const style: NamedStyle = {
    name,
    defs: [...defs],
    chain,
    where: (base ?? defs[0]!).where,
    keys: entries.map(entryText).join(', '),
    entries: entries.map(entryText),
    sets,
    shading: entries.filter((e) => SHADING_KEYS.has(e.o.key)).map(entryText),
    swatch: swatchOf(sets),
    uses,
    args,
    pattern,
    default: dflt,
    automatic,
    scoped,
    applicable,
    editable,
    ...(why ? { why } : {}),
  };
  return { style, entries };
}

/** A swatch's colours from what a style sets. */
function swatchOf(sets: readonly StyleSetting[]): NamedStyle['swatch'] {
  const colour = (v: string | undefined): string | null => (v && isColour(v) && v !== 'fill' ? v : null);
  return { stroke: colour(sets.find((x) => x.field === 'color')?.value), fill: colour(sets.find((x) => x.field === 'fill')?.value) };
}

/** Every colour name a paper knows (colours.ts: xcolor's, the name sets loaded, the document's own). */
function colourNames(preamble: string, pic: Picture | null): Set<string> {
  return new Set(documentColours(preamble, pic).colours.map((c) => c.name));
}

/** Whether a definition is in force at an offset of the picture (the preamble's always). */
function visibleAt(d: StyleDef, at: number): boolean {
  if (d.text === 'preamble') return true;
  if (d.at > at) return false;
  return d.container === null || (d.container.from <= at && at < d.container.to);
}

/**
 * The named styles a picture can use: those of the paper's preamble (its text up to
 * `\begin{document}`; '' for none) and of the picture, one per name, in the order a list shows
 * them (the picture's and its scopes' first, then the preamble's, styles that apply by themselves
 * last). With `at` (an offset in the picture's text, an item's start), only the definitions in
 * force there: the styles an item there can take, as they are there.
 */
export function namedStyles(pic: Picture | null, preamble = '', o: { at?: number; colours?: ReadonlySet<string> } = {}): NamedStyle[] {
  const cut = preamble.search(/\\begin\s*\{document\}/);
  const pre = cut >= 0 ? preamble.slice(0, cut) : preamble;
  let defs = [...preambleStyleDefs(pre), ...(pic ? pictureStyleDefs(pic) : [])];
  if (o.at !== undefined) defs = defs.filter((d) => visibleAt(d, o.at!));
  const texts = { picture: pic ? blankComments(pic.text) : '', preamble: blankComments(pre) };
  const byName = new Map<string, StyleDef[]>();
  for (const d of defs) {
    const l = byName.get(d.name);
    if (l) l.push(d);
    else byName.set(d.name, [d]);
  }
  const names = new Set(byName.keys());
  const colours = o.colours ?? colourNames(pre, pic);
  const folded = [...byName].map(([name, ds]) => foldStyle(name, ds, texts, names, colours));
  // what a style sets, with the styles it uses by name opened where they are named (no arguments, no loops, bounded)
  const own = new Map(folded.map((f) => [f.style.name, f]));
  let budget = 4000;
  const expand = (entries: readonly Entry[], seen: ReadonlySet<string>): Entry[] =>
    entries.flatMap((e) => {
      const f = e.o.value ? undefined : own.get(e.o.key);
      if (!f || seen.has(e.o.key) || seen.size > 8 || f.style.args > 0 || (budget -= f.entries.length) < 0) return [e];
      return expand(f.entries, new Set([...seen, e.o.key]));
    });
  for (const f of folded) {
    if (f.style.uses.length === 0) continue;
    f.style.sets = settingsOf(expand(f.entries, new Set([f.style.name])), colours);
    f.style.swatch = swatchOf(f.style.sets);
  }
  const styles = folded.map((f) => f.style);
  const rank = (s: NamedStyle): number => (s.automatic ? 2 : s.where === 'preamble' ? 1 : 0);
  const first = (s: NamedStyle): number => (s.defs[0]!.text === 'preamble' ? s.defs[0]!.span.from : s.defs.find((d) => d.text === 'picture')!.span.from);
  return styles.sort((a, b) => rank(a) - rank(b) || first(a) - first(b));
}

/** The named styles an item can take: those in force where it is. */
export function stylesAt(pic: Picture, preamble: string, item: Item): NamedStyle[] {
  return namedStyles(pic, preamble, { at: item.span.from });
}

// ---------------------------------------------------------------- applying and removing

/** The option list an item's style names go in (a statement's own, a scope's); null for what takes none. */
function ownerOf(item: Item): Statement | Scope | null {
  if (item.kind === 'opaque') return null;
  if (item.kind === 'scope') return item.env === 'scope' ? item : null;
  // a statement read only in part (`\matrix`, `\pic`, an operation outside the subset) whose first part is no option list: where a list would go is not known
  if (!item.whole && item.ops[0]?.kind !== 'options' && item.ops[0]?.kind !== 'nodespec') return null;
  return item;
}

/** A value as pgfkeys takes it after `=`: braced when it has a comma, an `=` or blanks at its ends. */
function argText(v: string): string {
  let d = 0;
  let plain = v.length > 0 && v.trim() === v;
  for (let i = 0; i < v.length && plain; i++) {
    const c = v[i];
    if (c === '\\') i++;
    else if (c === '{') d++;
    else if (c === '}') d--;
    else if ((c === ',' || c === '=') && d === 0) plain = false;
  }
  return plain ? v : `{${v}}`;
}

/** The entry naming a style: `box`, `dot=red`, `pair={a}{b}`, `between=a and b` (a `/.style args` pattern filled). */
export function styleEntry(style: Pick<NamedStyle, 'name' | 'args' | 'pattern'>, value?: string | readonly string[]): string {
  if (value === undefined) return style.name;
  if (typeof value === 'string') return `${style.name}=${argText(value)}`;
  if (style.pattern !== null) {
    const filled = style.pattern.replace(/#([1-9])/g, (_, k: string) => value[Number(k) - 1] ?? '');
    return `${style.name}=${argText(filled)}`;
  }
  return `${style.name}=${value.map((v) => `{${v}}`).join('')}`;
}

/** The entries of an item's own option list that name `name` (bare, or with an argument). */
function namedIn(list: Options | undefined, name: string): Option[] {
  return tikzKeys(list).filter((o) => o.key === name);
}

/** An option list's keys in TikZ's own path: those before a `….cd`, after which keys are another family's. */
function tikzKeys(list: Options | undefined): Option[] {
  const all = list?.list ?? [];
  const cd = all.findIndex((o) => /(?:^|\/)\.cd$/.test(o.key));
  return cd < 0 ? [...all] : all.slice(0, cd);
}

/**
 * Put a named style on an item: the bare name (or the name with its arguments) first in the item's
 * own option list, where a person writes a style, so that the item's own keys after it still win;
 * the list made when there is none. Nothing when the item already has it as asked; its argument
 * replaced when it has it with another. Null when the item takes no options, the style applies by
 * itself or is code, or it needs arguments and none are given.
 */
export function applyStyle(pic: Picture, item: Item, style: NamedStyle | string, value?: string | readonly string[]): Replacement[] | null {
  const owner = ownerOf(item);
  if (!owner) return null;
  const s = typeof style === 'string' ? { name: style, args: 0, pattern: null, default: null, applicable: true, automatic: false } : style;
  if (!s.applicable || s.automatic || !plainName(s.name)) return null;
  if (s.args > 0 && s.default === null && value === undefined) return null;
  const entry = styleEntry(s, value);
  const text = pic.text;
  const { list, at } = optionsOf(owner);
  const there = namedIn(list, s.name);
  if (there.length > 0) {
    const first = there[0]!;
    return text.slice(first.span.from, first.span.to) === entry ? [] : [{ from: first.span.from, to: first.span.to, insert: entry }];
  }
  if (!list) return [{ from: at, to: at, insert: `[${entry}]` }];
  const firstKey = list.list[0];
  if (!firstKey) return [{ from: list.span.from + 1, to: list.span.to - 1, insert: entry }];
  const sep = list.list.length > 1 ? (/,\s/.test(text.slice(list.span.from, list.span.to)) ? ', ' : ',') : mannerOf(pic).comma;
  return [{ from: firstKey.span.from, to: firstKey.span.from, insert: `${entry}${sep}` }];
}

/** Take a named style off an item: every entry naming it in its own option list, with its comma (the brackets when none is left). */
export function removeStyle(pic: Picture, item: Item, name: string): Replacement[] {
  const owner = ownerOf(item);
  if (!owner) return [];
  const { list, at } = optionsOf(owner);
  return editList(pic.text, list, list?.list ?? [], namedIn(list, name), null, at);
}

/** The named styles an item has in its own option list (bare or with an argument), in order. */
export function appliedStyles(pic: Picture, item: Item, styles: readonly NamedStyle[] | ReadonlySet<string>): Array<{ name: string; value: string | null }> {
  const owner = ownerOf(item);
  if (!owner) return [];
  const names = styles instanceof Set ? styles : new Set((styles as readonly NamedStyle[]).map((s) => s.name));
  return tikzKeys(optionsOf(owner).list).filter((o) => names.has(o.key)).map((o) => ({ name: o.key, value: o.value ? pic.text.slice(o.value.from, o.value.to) : null }));
}

/** Put a style on several items, one transaction; those that cannot take it are said. */
export function applyStyleToItems(pic: Picture, items: readonly Item[], style: NamedStyle | string, value?: string | readonly string[]): { reps: Replacement[]; skipped: Item[] } {
  const reps: Replacement[] = [];
  const skipped: Item[] = [];
  for (const it of items) {
    const r = applyStyle(pic, it, style, value);
    if (r === null) skipped.push(it);
    else reps.push(...r);
  }
  return { reps, skipped };
}

/** Take a style off several items, one transaction. */
export function removeStyleFromItems(pic: Picture, items: readonly Item[], name: string): Replacement[] {
  return items.flatMap((it) => removeStyle(pic, it, name));
}

/**
 * The keys of an item's own option list that a style on it now covers: those that set a field the
 * style sets (style.ts's fields: stroke, fill, width, …), or the same key with a value
 * (`minimum width=…`), or the same bare key. Style names are never among them. `colours`: the
 * document's colour names (colours.ts), so that a bare `ink` counts as a stroke colour.
 */
export function coveredKeys(pic: Picture, item: Item, style: NamedStyle, colours?: ReadonlySet<string>): Option[] {
  const owner = ownerOf(item);
  if (!owner) return [];
  const fields = new Set(style.sets.map((x) => x.field));
  const keyed = new Set<string>();
  const bare = new Set<string>();
  const s = blankComments(style.keys);
  for (const o of entriesIn(s, 0, s.length)) (o.value ? keyed : bare).add(o.key);
  return tikzKeys(optionsOf(owner).list).filter((o) => {
    if (o.key === style.name || o.key.includes('/.')) return false;
    const f = fieldOf(o, colours);
    if (f && fields.has(f)) return true;
    return o.value ? keyed.has(o.key) : bare.has(o.key);
  });
}

/**
 * Drop the keys a style on an item now covers (`coveredKeys`), offered after `applyStyle` as an
 * edit of its own (computed on the text with the style on). Their commas go with them.
 */
export function dropCoveredKeys(pic: Picture, item: Item, style: NamedStyle, colours?: ReadonlySet<string>): Replacement[] {
  const owner = ownerOf(item);
  if (!owner) return [];
  const covered = coveredKeys(pic, item, style, colours);
  const { list, at } = optionsOf(owner);
  return editList(pic.text, list, list?.list ?? [], covered, null, at);
}

// ---------------------------------------------------------------- making a style from a selection

/** Keys that place or turn an item, name it, or belong to its path's shape: never part of a style made from it. */
const NOT_STYLE = new Set([
  // transformations (write.ts's TRANSFORMS)
  'shift', 'xshift', 'yshift', 'scale', 'xscale', 'yscale', 'rotate', 'rotate around', 'x', 'y', 'z', 'cm', 'xslant', 'yslant', 'transform canvas', 'reset cm', 'shift only', 'turn',
  // placing a node
  'at', 'anchor', 'above', 'below', 'left', 'right', 'above left', 'above right', 'below left', 'below right', 'on grid', 'node distance',
  'pos', 'midway', 'near start', 'near end', 'very near start', 'very near end', 'at start', 'at end', 'sloped', 'auto', 'swap', "'", 'allow upside down',
  // naming it and what it holds
  'name', 'alias', 'label', 'pin', 'node contents', 'remember picture', 'overlay', 'use as bounding box', 'visible on',
  // a to-path's or a plot's shape
  'bend left', 'bend right', 'bend angle', 'in', 'out', 'looseness', 'relative', 'out looseness', 'in looseness', 'domain', 'samples', 'samples at', 'variable', 'smooth', 'sharp plot', 'const plot', 'ycomb', 'xcomb', 'polar comb', 'only marks',
]);

/** Whether an option is a style key: not a placement, a transformation, a name or a definition. */
function isStyleKey(o: Option): boolean {
  return !NOT_STYLE.has(o.key) && !o.key.includes('/.') && o.key !== '';
}

/** An entry's text with its blanks evened out (`fill = red` and `fill=red` are one key). */
function norm(s: string, o: Option): string {
  const k = o.key.replace(/\s+/g, ' ').trim();
  return o.value ? `${k}=${s.slice(o.value.from, o.value.to).replace(/\s+/g, ' ').trim()}` : k;
}

/** The style keys of an item's own option list, as written. */
export function styleKeysOf(pic: Picture, item: Item): string[] {
  const owner = ownerOf(item);
  if (!owner) return [];
  return tikzKeys(optionsOf(owner).list).filter(isStyleKey).map((o) => pic.text.slice(o.span.from, o.span.to));
}

/** A name a new style may take: plain words (letters first; digits, blanks, `-`, `_`, `.`), at most 40 characters. */
export const STYLE_NAME = /^[A-Za-z][A-Za-z0-9 _.-]{0,39}$/;

/** TikZ's own keys a style must not be named after (the style panel's words and the common keys). */
const TIKZ_WORDS = new Set([
  'draw', 'fill', 'color', 'pattern', 'shade', 'clip', 'path', 'node', 'coordinate', 'circle', 'rectangle', 'ellipse', 'diamond', 'star', 'trapezium', 'semicircle', 'cylinder', 'regular polygon', 'isosceles triangle', 'rounded rectangle',
  'thin', 'thick', 'very thin', 'very thick', 'ultra thin', 'ultra thick', 'semithick', 'solid', 'dashed', 'dotted', 'densely dashed', 'loosely dashed', 'densely dotted', 'loosely dotted', 'dash dot', 'densely dash dot', 'loosely dash dot', 'dash dot dot',
  'mark', 'mark options', 'step', 'grid', 'plot', 'edge', 'to', 'in', 'out', 'loop', 'decorate', 'decoration', 'shading', 'matrix', 'pic', 'nodes', 'every', 'style', 'cap', 'join', 'tips',
  'rounded corners', 'sharp corners', 'help lines', 'opacity', 'transparent', 'double', 'line width', 'inner sep', 'outer sep', 'minimum size', 'minimum width', 'minimum height', 'text', 'font', 'align', 'text width', 'shape', 'arrows', 'scale', 'rotate', 'shift', 'name', 'label', 'pin', 'at', 'anchor', 'every node', 'every path',
  'black', 'darkgray', 'gray', 'lightgray', 'white', 'red', 'orange', 'brown', 'yellow', 'olive', 'lime', 'green', 'teal', 'cyan', 'blue', 'violet', 'purple', 'magenta', 'pink',
]);

/**
 * Why a new style may not take a name: not a plain name, TikZ's own key, a style the picture can
 * already use, or one of the document's colours. Null when it may.
 */
export function styleNameProblem(name: string, styles: readonly NamedStyle[], colours?: ReadonlySet<string>): string | null {
  if (!STYLE_NAME.test(name) || name !== name.trim() || /\s{2}/.test(name)) return 'a style’s name is plain words: a letter first, then letters, digits, spaces, “-”, “_” or “.” (at most 40)';
  if (/^every\s/.test(name)) return '“every …” styles apply by themselves';
  if (TIKZ_WORDS.has(name)) return `“${name}” is TikZ’s own key`;
  if (styles.some((s) => s.name === name)) return `there is a style “${name}” already`;
  if (colours?.has(name)) return `“${name}” is a colour of the document`;
  return null;
}

/** A name for a new style not taken: from the item (`box` for a node, `arrow` for a path with tips, else `line`), numbered when taken. */
export function proposeStyleName(pic: Picture, item: Item | null, styles: readonly NamedStyle[], colours?: ReadonlySet<string>): string {
  let word = 'style';
  if (item?.kind === 'statement') {
    const own = optionsOf(item).list?.list ?? [];
    word = item.command === 'node' ? 'box' : own.some((o) => fieldOf(o) === 'arrows') ? 'arrow' : 'line';
  }
  if (styleNameProblem(word, styles, colours) === null) return word;
  for (let n = 2; ; n++) if (styleNameProblem(`${word}${n}`, styles, colours) === null) return `${word}${n}`;
}

/** What `makeStyle` writes. */
export interface MadeStyle {
  name: string;
  /** `name/.style={keys}` */
  definition: string;
  keys: string[];
  /** The picture's edit: the definition when it goes there, and the keys replaced by the name on each item; one transaction. */
  picture: Replacement[];
  /** When the definition goes into the preamble: its change to the main file's text, and the intent the project window computes it from again. */
  preamble: Replacement[];
  intent: PreambleStyleIntent | null;
  /** Selected items left as they are: they lack some of the keys, or take no options. */
  skipped: Item[];
}

/** Where a new entry goes in a list (after `after`, the list's last entry by default), in its manner: a line of its own when its entries are on lines of their own. */
function entryAfter(s: string, list: Span, entries: readonly Option[], after: Option, entry: string, comma: string): Replacement {
  const first = entries[0]!;
  const multiline = entries.length > 1 ? s.slice(first.span.from, entries[entries.length - 1]!.span.from).includes('\n') : s.slice(list.from, first.span.from).includes('\n');
  if (multiline) return { from: after.span.to, to: after.span.to, insert: `,\n${lineIndent(s, after.span.from)}${entry}` };
  return { from: after.span.to, to: after.span.to, insert: `${comma}${entry}` };
}

/**
 * Make a named style from selected items: the style keys common to all of them (or `keys`, which
 * the first must have), written `name/.style={…}` in the picture's options (after the styles
 * already there, else at the end; the options made after `\begin{tikzpicture}` when there are
 * none), or, with `where: 'preamble'`, in the preamble's last `\tikzset` (or a new
 * `\tikzset{…}` line where Apply puts a library). On each item that has all the keys, they are
 * replaced by the name (where the first of them was), as one edit with the definition. An error in
 * words when the name may not be taken or there are no keys.
 */
export function makeStyle(pic: Picture, items: readonly Item[], name: string, o: { where?: 'picture' | 'preamble'; preamble?: string; keys?: readonly string[]; colours?: ReadonlySet<string> } = {}): MadeStyle | { error: string } {
  const preamble = o.preamble ?? '';
  const problem = styleNameProblem(name, namedStyles(pic, preamble), o.colours);
  if (problem) return { error: problem };
  const text = pic.text;
  const lists = items.map((it) => {
    const owner = ownerOf(it);
    return owner ? tikzKeys(optionsOf(owner).list) : null;
  });
  const first = lists.find((l) => l !== null);
  if (!first) return { error: 'nothing selected takes options' };
  let keys: Option[];
  if (o.keys) {
    const want = o.keys.map((k) => {
      const s = blankComments(k);
      const e = entriesIn(s, 0, s.length)[0];
      return e ? norm(s, e) : '';
    });
    keys = want.map((w) => first.find((x) => norm(text, x) === w)).filter((x): x is Option => x !== undefined);
    if (keys.length !== want.length || keys.length === 0) return { error: 'the keys are not all on the first selected item' };
  } else {
    const others = lists.filter((l): l is Option[] => l !== null).slice(1);
    keys = first.filter((x) => isStyleKey(x) && others.every((l) => l.some((y) => norm(text, y) === norm(text, x))));
    if (keys.length === 0) return { error: lists.filter(Boolean).length > 1 ? 'the selected items share no style keys' : 'the item has no style keys' };
  }
  const want = new Set(keys.map((k) => norm(text, k)));
  const m = mannerOf(pic);
  const keysText = keys.map((k) => text.slice(k.span.from, k.span.to));
  const definition = `${name}/.style={${keysText.join(m.comma)}}`;
  const reps: Replacement[] = [];
  const skipped: Item[] = [];
  items.forEach((it, i) => {
    const l = lists[i];
    const owner = ownerOf(it);
    if (!l || !owner) {
      skipped.push(it);
      return;
    }
    const matches: Option[] = [];
    for (const w of want) {
      const x = l.find((y) => norm(text, y) === w && !matches.includes(y));
      if (x) matches.push(x);
    }
    if (matches.length !== want.size) {
      skipped.push(it);
      return;
    }
    matches.sort((a, b) => a.span.from - b.span.from);
    const { list, at } = optionsOf(owner);
    reps.push(...editList(text, list, list?.list ?? [], matches, name, at));
  });
  if (o.where === 'preamble') {
    const intent: PreambleStyleIntent = { kind: 'define', name, keys: keysText };
    const pre = preambleStyleChange(preamble, intent);
    if (!pre) return { error: 'the preamble has no place for it' };
    return { name, definition, keys: keysText, picture: reps, preamble: pre, intent, skipped };
  }
  const put = pictureDefinition(pic, definition);
  if (!put) return { error: 'the picture has no options to put it in: write it in the preamble' };
  return { name, definition, keys: keysText, picture: [...put, ...reps], preamble: [], intent: null, skipped };
}

/** A definition put into the picture's options: after its last style definition, else at the end; the list made when there is none. */
function pictureDefinition(pic: Picture, definition: string): Replacement[] | null {
  const opts = pic.options;
  if (!opts) return pic.begin ? [{ from: pic.begin.to, to: pic.begin.to, insert: `[${definition}]` }] : null;
  const list = opts.list;
  if (list.length === 0) return [{ from: opts.span.from + 1, to: opts.span.to - 1, insert: definition }];
  const after = [...list].reverse().find((x) => x.key.includes('/.')) ?? list[list.length - 1]!;
  const comma = list.length > 1 ? (/,\s/.test(pic.text.slice(opts.span.from, opts.span.to)) ? ', ' : ',') : mannerOf(pic).comma;
  return [entryAfter(pic.text, opts.span, list, after, definition, comma)];
}

// ---------------------------------------------------------------- editing a style's keys

/** A definition's keys as an option list in its text, for style.ts's and edit.ts's writers. */
function listOfDef(def: StyleDef, s: string): Options {
  const from = def.delimited ? def.list.from + 1 : def.list.from;
  const to = def.delimited ? def.list.to - 1 : def.list.to;
  return { kind: 'options', span: def.list, list: entriesIn(s, from, to) };
}

/** A statement standing for a definition's keys (style.ts reads and writes a statement's own list): a node's, or a path's for tips. */
function asStatement(list: Options, command: 'node' | 'path'): Statement {
  return { kind: 'statement', span: list.span, command, commandSpan: { from: list.span.from, to: list.span.from }, ops: [list], semicolon: null, whole: true };
}

/** A scope standing for a definition's keys (edit.ts's `setOption` writes a scope's list). */
function asScope(list: Options): Scope {
  return { kind: 'scope', span: list.span, env: 'scope', begin: { from: list.span.from, to: list.span.from }, options: list, items: [], end: null };
}

/**
 * A writer's replacements made fit for a definition's keys: a list emptied keeps its braces (or
 * brackets); keys written into a bare value (`box/.style=red`) brace it, so that a comma stays
 * inside the style.
 */
function fitted(def: StyleDef, raw: string, reps: Replacement[]): Replacement[] {
  const l = def.list;
  const out = reps.map((r) => (def.delimited && r.from === l.from && r.to === l.to && r.insert === '' ? { from: l.from + 1, to: l.to - 1, insert: '' } : r));
  if (def.delimited || out.length === 0) return out;
  const body = applyReplacements(raw.slice(l.from, l.to), out.map((r) => ({ from: r.from - l.from, to: r.to - l.from, insert: r.insert })));
  const s = blankComments(body);
  return entriesIn(s, 0, s.length).length > 1 ? [{ from: l.from, to: l.to, insert: `{${body}}` }] : out;
}

/** The texts a style's definitions are in. */
interface Texts {
  picture: string;
  preamble: string;
}

/** A style edit: the picture's replacements, the preamble's (in the main file's text), and the intent the project window computes the preamble's from again. */
export interface StyleEdit {
  picture: Replacement[];
  preamble: Replacement[];
  intent: PreambleStyleIntent | null;
}

/** Run a writer over the definitions of a style it changes; null when one refuses (a value the field does not take). */
function editDefs(texts: Texts, targets: readonly StyleDef[], write: (raw: string, def: StyleDef, list: Options) => Replacement[] | null): StyleEdit | null {
  const out: StyleEdit = { picture: [], preamble: [], intent: null };
  for (const d of targets) {
    const raw = d.text === 'picture' ? texts.picture : texts.preamble;
    const list = listOfDef(d, blankComments(raw));
    const reps = write(raw, d, list);
    if (reps === null) return null;
    (d.text === 'picture' ? out.picture : out.preamble).push(...fitted(d, raw, reps));
  }
  return out;
}

const findStyle = (pic: Picture | null, preamble: string, style: NamedStyle | string): NamedStyle | null => (typeof style === 'string' ? (namedStyles(pic, preamble).find((s) => s.name === style) ?? null) : style);

/** The definitions of a style's chain whose keys pass `test`. */
function settersOf(s: NamedStyle, texts: Texts, test: (o: Option) => boolean): StyleDef[] {
  return s.chain.filter((d) => d.editable && listOfDef(d, blankComments(d.text === 'picture' ? texts.picture : texts.preamble)).list.some(test));
}

/**
 * Set a style panel field in a named style, where it is defined (style.ts's `setStyle` on its
 * keys): a value in the last definition in effect that sets the field (so that it wins), else in
 * the last definition in effect; null (TikZ's default) removes the field's keys from every
 * definition in effect. Null when the style cannot be edited or the value is not one the field takes.
 */
export function setStyleField(pic: Picture | null, preamble: string, style: NamedStyle | string, field: StyleField, value: string | null, o: { colours?: ReadonlySet<string> } = {}): StyleEdit | null {
  const s = findStyle(pic, preamble, style);
  if (!s || !s.editable || s.chain.length === 0) return null;
  const texts = { picture: pic?.text ?? '', preamble };
  const colours = field === 'color' ? (o.colours ?? colourNames(preamble, pic)) : undefined;
  const command = field === 'arrows' ? 'path' : 'node';
  const setters = settersOf(s, texts, (x) => fieldOf(x, colours) === field);
  const targets = value === null ? setters : [setters[setters.length - 1] ?? s.chain[s.chain.length - 1]!];
  const edit = editDefs(texts, targets, (raw, _d, list) => (field === 'color' ? setColour(raw, list, value, colours) : setStyle(raw, asStatement(list, command), field, value)));
  if (edit && edit.preamble.length) edit.intent = { kind: 'set', name: s.name, field, value };
  return edit;
}

/**
 * The stroke colour set in a definition's keys, as style.ts's `setStyle` sets it, with the document's
 * own colours known as bare keys (`ink`): a `draw=` or `color=` value replaced, else the bare colours
 * made into the one (or removed; `draw=` stays, it still draws).
 */
function setColour(text: string, list: Options, value: string | null, colours?: ReadonlySet<string>): Replacement[] | null {
  if (value !== null && !isColour(value)) return null;
  let matches = list.list.filter((x) => fieldOf(x, colours) === 'color');
  const target = matches.find((x) => x.key === 'draw' && x.value) ?? matches.find((x) => x.key === 'color' && x.value);
  if (target && value !== null) return text.slice(target.value!.from, target.value!.to) === value ? [] : [{ from: target.value!.from, to: target.value!.to, insert: value }];
  if (value === null) matches = matches.filter((x) => x.key !== 'draw');
  return editList(text, list, list.list, matches, value, list.span.from);
}

/**
 * Set any key in a named style (edit.ts's `setOption` on its keys): `true` for the key alone, null
 * to remove it. As `setStyleField`: the last definition in effect that has the key, else the last.
 */
export function setStyleKey(pic: Picture | null, preamble: string, style: NamedStyle | string, key: string, value: string | true | null): StyleEdit | null {
  const s = findStyle(pic, preamble, style);
  if (!s || !s.editable || s.chain.length === 0 || !/^[A-Za-z][A-Za-z0-9 .-]{0,59}$/.test(key)) return null;
  const texts = { picture: pic?.text ?? '', preamble };
  const setters = settersOf(s, texts, (o) => o.key === key);
  const targets = value === null ? setters : [setters[setters.length - 1] ?? s.chain[s.chain.length - 1]!];
  const edit = editDefs(texts, targets, (raw, _d, list) => setOption(raw, asScope(list), key, value));
  if (edit && edit.preamble.length) edit.intent = { kind: 'key', name: s.name, key, value };
  return edit;
}

/** Set a named style's shading (style.ts's `setShading` on its keys; null removes it). */
export function setStyleShading(pic: Picture | null, preamble: string, style: NamedStyle | string, shading: Shading | null, replaceFill = false): StyleEdit | null {
  const s = findStyle(pic, preamble, style);
  if (!s || !s.editable || s.chain.length === 0) return null;
  const texts = { picture: pic?.text ?? '', preamble };
  const setters = settersOf(s, texts, (o) => SHADING_KEYS.has(o.key));
  const targets = shading === null ? setters : [setters[setters.length - 1] ?? s.chain[s.chain.length - 1]!];
  const edit = editDefs(texts, targets, (raw, _d, list) => setShading(raw, asStatement(list, 'node'), shading, replaceFill));
  if (edit && edit.preamble.length) edit.intent = { kind: 'shading', name: s.name, shading, replaceFill };
  return edit;
}

// ---------------------------------------------------------------- the preamble's side

/**
 * A change to a style in the preamble, as data the project window checks (`checkStyleIntent`) and
 * computes again against the main file's current text (`preambleStyleChange`), as it does a
 * library: a new style (`define`), a field set (`set`, style.ts's values), a key set (`key`).
 */
export type PreambleStyleIntent =
  | { kind: 'define'; name: string; keys: string[] }
  | { kind: 'set'; name: string; field: StyleField; value: string | null }
  | { kind: 'key'; name: string; key: string; value: string | true | null }
  | { kind: 'shading'; name: string; shading: Shading | null; replaceFill: boolean };

const INTENT_KEY = /^[A-Za-z][A-Za-z0-9 .-]{0,59}$/;

/** A key's text that may cross into the preamble: one line, braces paired, no comment, at most 300 characters. */
function keyTextOk(s: unknown): s is string {
  if (typeof s !== 'string' || s.length === 0 || s.length > 300 || /[\0\n\r]/.test(s) || !balanced(s)) return false;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '\\') i++;
    else if (s[i] === '%') return false;
  }
  // nothing that ends the preamble or the document
  return !/\\(?:begin|end)\s*\{\s*document\s*\}|\\(?:endinput|end|stop|bye|dump)(?![A-Za-z@])/.test(s);
}

/** An intent from another process, checked field by field; null when it does not pass. */
export function checkStyleIntent(x: unknown): PreambleStyleIntent | null {
  if (typeof x !== 'object' || x === null) return null;
  const r = x as Record<string, unknown>;
  if (typeof r.name !== 'string' || !plainName(r.name) || r.name !== r.name.trim()) return null;
  if (r.kind === 'define') {
    if (!STYLE_NAME.test(r.name) || !Array.isArray(r.keys) || r.keys.length === 0 || r.keys.length > 40 || !r.keys.every(keyTextOk)) return null;
    return { kind: 'define', name: r.name, keys: [...(r.keys as string[])] };
  }
  if (r.kind === 'set') {
    if (typeof r.field !== 'string' || !FIELDS.includes(r.field as StyleField)) return null;
    if (r.value !== null && !keyTextOk(r.value)) return null;
    return { kind: 'set', name: r.name, field: r.field as StyleField, value: r.value as string | null };
  }
  if (r.kind === 'key') {
    if (typeof r.key !== 'string' || !INTENT_KEY.test(r.key)) return null;
    if (r.value !== null && r.value !== true && !keyTextOk(r.value)) return null;
    return { kind: 'key', name: r.name, key: r.key, value: r.value as string | true | null };
  }
  if (r.kind === 'shading') {
    if (typeof r.replaceFill !== 'boolean') return null;
    if (r.shading === null) return { kind: 'shading', name: r.name, shading: null, replaceFill: r.replaceFill };
    const h = r.shading as Record<string, unknown>;
    if (typeof h !== 'object' || h === null || !['vertical', 'horizontal', 'ball'].includes(h.kind as string)) return null;
    const colour = (v: unknown, may: boolean): boolean => (may && (v === undefined || v === null)) || (typeof v === 'string' && v.length <= 60 && isColour(v));
    if (!colour(h.from, false) || !colour(h.to, true) || !colour(h.middle, true)) return null;
    if (h.angle !== undefined && h.angle !== null && !(typeof h.angle === 'string' && /^-?\d{1,3}(?:\.\d+)?$/.test(h.angle))) return null;
    const shading: Shading = { kind: h.kind as Shading['kind'], from: h.from as string, to: (h.to as string | null | undefined) ?? null, middle: (h.middle as string | null | undefined) ?? null, angle: (h.angle as string | null | undefined) ?? null };
    return { kind: 'shading', name: r.name, shading, replaceFill: r.replaceFill };
  }
  return null;
}

/** The end of the last line of the preamble matching `re`, or -1 (as libraries.ts places `\usetikzlibrary`). */
function lastLineEnd(pre: string, re: RegExp): number {
  let at = -1;
  for (let m = re.exec(pre); m !== null; m = re.exec(pre)) at = m.index + m[0].length;
  return at;
}

/**
 * The replacements in a main file's text (or its preamble) that make an intent: a new style as an
 * entry of the preamble's last `\tikzset{…}` (on a line of its own when its entries are), else as
 * a new line `\tikzset{name/.style={…}}` after the last `\tikzset`, `\usetikzlibrary`, the line
 * loading tikz, the last `\usepackage` or `\documentclass`; a field or a key set in the preamble's
 * definitions of the style (as `setStyleField`, `setStyleKey`). Null when it cannot be made (the
 * name taken, no such style, a value the field does not take).
 */
export function preambleStyleChange(text: string, intent: PreambleStyleIntent, o: { colours?: ReadonlySet<string> } = {}): Replacement[] | null {
  const cut = text.search(/\\begin\s*\{document\}/);
  const pre = cut >= 0 ? text.slice(0, cut) : text;
  const colours = o.colours;
  if (intent.kind === 'set') return setStyleField(null, pre, intent.name, intent.field, intent.value, { colours })?.preamble ?? null;
  if (intent.kind === 'key') return setStyleKey(null, pre, intent.name, intent.key, intent.value)?.preamble ?? null;
  if (intent.kind === 'shading') return setStyleShading(null, pre, intent.name, intent.shading, intent.replaceFill)?.preamble ?? null;
  if (namedStyles(null, pre).some((s) => s.name === intent.name) || !intent.keys.every(keyTextOk)) return null;
  const s = blankComments(pre);
  const def = `${intent.name}/.style={${intent.keys.join(', ')}}`;
  // the last \tikzset at the start of a line
  let last: { open: number; close: number } | null = null;
  const re = /^[ \t]*\\tikzset\s*\{/gm;
  for (let m = re.exec(s); m; m = re.exec(s)) {
    const open = m.index + m[0].length - 1;
    const close = groupEnd(s, open);
    if (close > 0) last = { open, close };
  }
  if (last) {
    const entries = entriesIn(s, last.open + 1, last.close - 1);
    const after = entries[entries.length - 1];
    if (!after) return [{ from: last.open + 1, to: last.close - 1, insert: def }];
    const comma = /,\s/.test(s.slice(last.open, last.close)) || entries.length === 1 ? ', ' : ',';
    return [entryAfter(s, { from: last.open, to: last.close }, entries, after, def, comma)];
  }
  let at = lastLineEnd(s, /^[ \t]*\\usetikzlibrary\b.*$/gm);
  if (at < 0) at = lastLineEnd(s, /^[ \t]*\\(?:usepackage|RequirePackage)\s*(?:\[[^\]]*\])?\s*\{[^}]*\btikz\b[^}]*\}.*$/gm);
  if (at < 0) at = lastLineEnd(s, /^[ \t]*\\usepackage\b.*$/gm);
  if (at < 0) at = lastLineEnd(s, /^[ \t]*\\documentclass\b.*$/gm);
  if (at < 0) return null;
  return [{ from: at, to: at, insert: `\n\\tikzset{${def}}` }];
}

/**
 * What the picture session runs at `\begin{document}` (beside libraries.ts's libraries line) so that
 * the working copy typesets with preamble styles not applied yet: each intent's style as the
 * preamble would have it after the change, set afresh (`name/.style={…}`, its merged keys). ''
 * when there is nothing to run.
 */
export function stylesLine(preamble: string, intents: readonly PreambleStyleIntent[]): string {
  const cut = preamble.search(/\\begin\s*\{document\}/);
  let pre = cut >= 0 ? preamble.slice(0, cut) : preamble;
  const names: string[] = [];
  for (const it of intents) {
    const reps = preambleStyleChange(pre, it);
    if (!reps) continue;
    pre = applyReplacements(pre, reps);
    if (!names.includes(it.name)) names.push(it.name);
  }
  const styles = namedStyles(null, pre).filter((s) => names.includes(s.name) && s.editable);
  if (styles.length === 0) return '';
  const defs = styles.map((s) => (s.args > 0 && s.chain[0]?.written === 'style 2 args' ? `${s.name}/.style 2 args={${s.keys}}` : s.args > 1 && s.pattern === null ? `${s.name}/.style n args={${s.args}}{${s.keys}}` : s.pattern !== null ? `${s.name}/.style args={${s.pattern}}{${s.keys}}` : `${s.name}/.style={${s.keys}}`));
  return `\\AtBeginDocument{\\tikzset{${defs.join(',')}}}`;
}
