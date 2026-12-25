/**
 * Program code in a listing, coloured as minted colours it in the PDF (docs/17 §4): the contents
 * of minted's environments and commands and of listings', tokenized by `@texforge/codehl`, which
 * also answers minted's `latexminted` when the document is typeset. The colours are Pygments'
 * `default` style in light and `github-dark` in dark, chosen by CSS `light-dark()` from the
 * color-scheme the editor inherits.
 *
 * Only the visible part of a file is looked at, with a look back for a listing that began above
 * it. A listing's tokens are kept by its language and text, so scrolling costs nothing new.
 */
import { Prec, type Extension, type Range, type Text } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import { languageForListings, languageForPygments, pygmentsStyle, tokenize, ttypeName, type Language, type Token } from '@texforge/codehl';
import { syn, type SyntaxRole } from './theme-colors.ts';

/** How far above the visible text a listing's beginning is looked for. */
const LOOK_BACK = 60_000;
/** The most of a listing tokenized: a longer one is coloured up to here. */
const MAX_CODE = 200_000;
/** The part of a file searched for `\newminted` (the preamble). */
const PREAMBLE = 100_000;

/** A listing's code: where it is in the file and its language. */
export interface CodeRegion {
  from: number;
  to: number;
  lang: Language;
}

/** The text after `at` that is `[…]`, balanced, or null; up to `limit` characters. */
function bracketed(s: string, at: number, open: string, close: string, limit = 2000): { text: string; end: number } | null {
  if (s[at] !== open) return null;
  let depth = 0;
  for (let i = at; i < s.length && i - at < limit; i++) {
    const c = s[i];
    if (c === '\\') {
      i++;
      continue;
    }
    if (c === open) depth++;
    else if (c === close && --depth === 0) return { text: s.slice(at + 1, i), end: i + 1 };
  }
  return null;
}

function skipSpace(s: string, at: number): number {
  while (at < s.length && (s[at] === ' ' || s[at] === '\t' || s[at] === '\n' || s[at] === '\r')) at++;
  return at;
}

/** Whether `at` in `s` is after an unescaped `%` on its line. */
function commented(s: string, at: number): boolean {
  const start = s.lastIndexOf('\n', at - 1) + 1;
  for (let i = start; i < at; i++) {
    if (s[i] === '\\') i++;
    else if (s[i] === '%') return true;
  }
  return false;
}

/** The value of `language=` in a listings key list (`{[Sharp]C}`, `[LaTeX]TeX`, `Python`), or null. */
export function listingsLanguageOption(options: string): string | null {
  const m = /(?:^|,)\s*language\s*=\s*(\{[^{}]*\}|\[[^\]]*\][^,]*|[^,]*)/.exec(options);
  return m ? m[1]!.trim() : null;
}

/** The environments `\newminted` defines in the preamble: name → minted language. */
export function newMintedEnvironments(doc: Text): Map<string, string> {
  const head = doc.sliceString(0, Math.min(doc.length, PREAMBLE));
  const end = head.indexOf('\\begin{document}');
  const pre = end < 0 ? head : head.slice(0, end);
  const out = new Map<string, string>();
  for (const m of pre.matchAll(/\\newminted\s*(?:\[\s*([A-Za-z@]+)\s*\])?\s*\{\s*([^{}\s]+)\s*\}/g)) {
    if (commented(pre, m.index)) continue;
    const env = m[1] ?? `${m[2]}code`;
    out.set(env, m[2]!);
    out.set(`${env}*`, m[2]!);
  }
  return out;
}

/** The language of the last `\lstset{… language=… }` before `pos`, or null. */
function lstsetLanguage(doc: Text, pos: number): string | null {
  for (let end = pos; end > 0; ) {
    const start = Math.max(0, end - 200_000);
    const s = doc.sliceString(start, Math.min(doc.length, end + 2000));
    let at = s.lastIndexOf('\\lstset', end - start);
    while (at >= 0) {
      const b = bracketed(s, skipSpace(s, at + 7), '{', '}');
      if (b && !commented(s, at)) {
        const l = listingsLanguageOption(b.text);
        if (l) return l;
      }
      at = at > 0 ? s.lastIndexOf('\\lstset', at - 1) : -1;
    }
    end = start;
  }
  return null;
}

const OPENER = /\\begin\s*\{([A-Za-z@]+\*?)\}|\\(mintinline|mint|lstinline)(?![A-Za-z@])/g;

/**
 * The listings whose code meets `from`…`to`: minted's environment, `\mint`, `\mintinline`, the
 * environments `\newminted` made, listings' `lstlisting` and `\lstinline` (with `language=`, or the
 * last `\lstset`'s). A listing whose language TeXforge does not know is left out.
 */
export function codeRegions(doc: Text, from: number, to: number, minted: Map<string, string> = newMintedEnvironments(doc)): CodeRegion[] {
  const start = doc.lineAt(Math.max(0, from - LOOK_BACK)).from;
  const end = Math.min(doc.length, to + MAX_CODE);
  const s = doc.sliceString(start, end);
  const out: CodeRegion[] = [];
  OPENER.lastIndex = 0;
  for (let m = OPENER.exec(s); m; m = OPENER.exec(s)) {
    if (start + m.index > to) break;
    if (commented(s, m.index)) continue;
    let at = m.index + m[0].length;
    let lang: Language | null = null;
    let codeFrom: number;
    let codeTo: number;
    if (m[1] !== undefined) {
      const env = m[1];
      if (env === 'minted') {
        at = skipSpace(s, at);
        const opts = bracketed(s, at, '[', ']');
        if (opts) at = skipSpace(s, opts.end);
        const l = bracketed(s, at, '{', '}');
        if (!l) continue;
        lang = languageForPygments(l.text.trim());
        at = l.end;
      } else if (env === 'lstlisting') {
        const opts = bracketed(s, skipSpace(s, at), '[', ']');
        if (opts) at = opts.end;
        const name = (opts && listingsLanguageOption(opts.text)) ?? lstsetLanguage(doc, start + m.index);
        lang = name ? languageForListings(name) : null;
      } else if (minted.has(env)) {
        lang = languageForPygments(minted.get(env)!);
      } else continue;
      // The code starts on the line after \begin{…} and its arguments; it ends before \end{env}.
      const nl = s.indexOf('\n', at);
      if (nl < 0) continue;
      codeFrom = nl + 1;
      const close = s.indexOf(`\\end{${env}}`, codeFrom);
      codeTo = close < 0 ? Math.min(s.length, codeFrom + MAX_CODE) : close;
      const lineStart = s.lastIndexOf('\n', codeTo - 1) + 1;
      if (lineStart >= codeFrom && /^[ \t]*$/.test(s.slice(lineStart, codeTo))) codeTo = lineStart;
      OPENER.lastIndex = Math.max(OPENER.lastIndex, close < 0 ? codeTo : close);
    } else {
      // \mint[opts]{lang}|code|, \mintinline[opts]{lang}{code}, \lstinline[opts]|code|
      const cmd = m[2]!;
      at = skipSpace(s, at);
      const opts = bracketed(s, at, '[', ']');
      if (opts) at = skipSpace(s, opts.end);
      if (cmd === 'lstinline') {
        const name = (opts && listingsLanguageOption(opts.text)) ?? lstsetLanguage(doc, start + m.index);
        lang = name ? languageForListings(name) : null;
      } else {
        const l = bracketed(s, at, '{', '}');
        if (!l) continue;
        lang = languageForPygments(l.text.trim());
        at = skipSpace(s, l.end);
      }
      const delim = s[at];
      if (delim === undefined || delim === '\n') continue;
      if (delim === '{') {
        const b = bracketed(s, at, '{', '}');
        if (!b) continue;
        codeFrom = at + 1;
        codeTo = b.end - 1;
      } else {
        const close = s.indexOf(delim, at + 1);
        const eol = s.indexOf('\n', at + 1);
        if (close < 0 || (eol >= 0 && eol < close)) continue;
        codeFrom = at + 1;
        codeTo = close;
      }
      OPENER.lastIndex = Math.max(OPENER.lastIndex, codeTo);
    }
    if (!lang || codeTo <= codeFrom) continue;
    if (start + codeTo < from) continue;
    out.push({ from: start + codeFrom, to: start + codeTo, lang });
  }
  return out;
}

// ------------------------------------------------------------------------------------- colours

const LIGHT = 'default';
const DARK = 'github-dark';

/** The token classes that take each of a colour theme's syntax colours (theme-colors.ts); the others, `code`'s. */
const ROLES: Partial<Record<SyntaxRole, string>> = {
  comment: 'c c1 ch cm cs go gp',
  meta: 'cp cpf nd',
  keyword: 'k kd kn kp kr ow',
  constant: 'kc no',
  type: 'kt nc ne nn nt',
  command: 'nb bp nf fm',
  variable: 'n nv nx vc vg vi vm',
  property: 'na py',
  label: 'nl',
  escape: 'ni esc',
  string: 's s1 s2 sa sb sc sd sh dl',
  'string-special': 'se si sr ss sx',
  number: 'm mb mf mh mi mo il',
  operator: 'o',
  punctuation: 'p pm',
  heading: 'gh gu',
  inserted: 'gi',
  deleted: 'gd',
  invalid: 'err gr gt',
};
const roleOf = new Map(Object.entries(ROLES).flatMap(([role, names]) => names.split(' ').map((name) => [name, role as SyntaxRole] as const)));

function colours(style: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const [name, , colour] of pygmentsStyle(style)?.entries ?? []) if (colour) out.set(name, `#${colour}`);
  return out;
}

/**
 * `.cm-tf-c`, every token of code, in the style's own text colour (not the verbatim grey around
 * it), then one rule a token class, `.cm-tf-c-<short name>`, coloured light-dark(default,
 * github-dark). Same specificity: the later rule wins. A colour theme's colour, italics and
 * weight for the class come before them.
 */
function codeThemeSpec(): Record<string, Record<string, string>> {
  const light = colours(LIGHT);
  const dark = colours(DARK);
  const lightText = light.get('') ?? 'var(--fg, #1c1c1e)';
  const darkText = dark.get('') ?? 'var(--fg, #e6e6e6)';
  const spec: Record<string, Record<string, string>> = { '.cm-tf-c': syn('code', `light-dark(${lightText}, ${darkText})`) };
  for (const name of new Set([...light.keys(), ...dark.keys(), ...roleOf.keys()])) {
    if (name === '') continue;
    spec[`.cm-tf-c-${name}`] = syn(roleOf.get(name) ?? 'code', `light-dark(${light.get(name) ?? lightText}, ${dark.get(name) ?? darkText})`);
  }
  return spec;
}

const codeTheme = EditorView.baseTheme(codeThemeSpec());

// ------------------------------------------------------------------------------- decorations

const marks = new Map<string, Decoration>();
function markFor(short: string): Decoration {
  let d = marks.get(short);
  if (!d) marks.set(short, (d = Decoration.mark({ class: short ? `cm-tf-c cm-tf-c-${short}` : 'cm-tf-c' })));
  return d;
}

/** Tokens by language and text: a few listings' worth, the most recently used kept. */
const tokenCache = new Map<string, Token[]>();
function tokensOf(code: string, lang: Language): Token[] {
  const key = `${lang.name}\u0000${code}`;
  let t = tokenCache.get(key);
  if (t) {
    tokenCache.delete(key);
  } else {
    t = tokenize(code, lang);
    if (tokenCache.size >= 64) tokenCache.delete(tokenCache.keys().next().value!);
  }
  tokenCache.set(key, t);
  return t;
}

/** The marks for the code in `from`…`to`: one per token that is not white space. */
export function codeMarks(doc: Text, ranges: ReadonlyArray<{ from: number; to: number }>, minted?: Map<string, string>): Range<Decoration>[] {
  const out: Range<Decoration>[] = [];
  const done = new Set<number>();
  const envs = minted ?? newMintedEnvironments(doc);
  for (const r of ranges) {
    for (const region of codeRegions(doc, r.from, r.to, envs)) {
      if (done.has(region.from)) continue;
      done.add(region.from);
      const code = doc.sliceString(region.from, Math.min(region.to, region.from + MAX_CODE));
      let pos = region.from;
      for (const t of tokensOf(code, region.lang)) {
        const a = pos;
        pos += t.value.length;
        if (pos <= r.from - LOOK_BACK || a >= r.to + 1000) continue;
        const short = ttypeName(t.type);
        if (short === 'w' || t.value.trim() === '') continue;
        out.push(markFor(short).range(a, pos));
      }
    }
  }
  return out;
}

const codePlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    #minted: Map<string, string> | null = null;
    constructor(view: EditorView) {
      this.decorations = this.#build(view);
    }
    update(u: ViewUpdate): void {
      if (u.docChanged) {
        let preamble = false;
        u.changes.iterChangedRanges((fromA) => {
          if (fromA < PREAMBLE) preamble = true;
        });
        if (preamble) this.#minted = null;
      }
      if (u.docChanged || u.viewportChanged) this.decorations = this.#build(u.view);
    }
    #build(view: EditorView): DecorationSet {
      this.#minted ??= newMintedEnvironments(view.state.doc);
      return Decoration.set(codeMarks(view.state.doc, view.visibleRanges, this.#minted), true);
    }
  },
  { decorations: (v) => v.decorations },
);

/**
 * Colours the code in listings. The highest precedence, so that a token's span is inside the
 * syntax highlighting's verbatim span (whose colour it overrides; its background stays): the
 * tree highlighter is itself Prec.high, and a mark of higher precedence is the inner element.
 */
export function codeHighlighting(): Extension {
  return [Prec.highest(codePlugin), codeTheme];
}
