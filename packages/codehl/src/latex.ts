/**
 * Pygments' LaTeX output, ported from `pygments/formatters/latex.py` (Pygments 2.19.1,
 * BSD-2-Clause): the `Verbatim` of `\PYG{…}{…}` that minted inputs, the escapes of TeX's special
 * characters, the style definitions, and `LatexEmbeddedLexer` (minted's `escapeinside`). The
 * output is Pygments' byte for byte for the same tokens (test/latex.test.ts compares it with
 * Pygments' own, from test/fixtures/pygments.json).
 */

import { STANDARD_TYPES, STYLES, type PygmentsStyle } from './pygments-data.ts';

/** A token: a dotted Pygments type (`Name.Function`, `Text`, `Escape`) and its text. */
export interface Token {
  type: string;
  value: string;
}

/** True when `type` is `parent` or below it (`Comment.Single` is in `Comment`; everything is in ``). */
export function isIn(type: string, parent: string): boolean {
  return parent === '' || type === parent || type.startsWith(parent + '.');
}

/** `_get_ttype_name`: the standard short name, or the nearest standard ancestor's with the rest appended. */
export function ttypeName(type: string): string {
  const std = STANDARD_TYPES[type];
  if (std !== undefined) return std;
  const parts = type.split('.');
  let suffix = '';
  while (parts.length > 0) {
    suffix = parts.pop()! + suffix;
    const p = STANDARD_TYPES[parts.join('.')];
    if (p !== undefined) return p + suffix;
  }
  return suffix;
}

/** The `\PYG` name of a token type: its own and its ancestors' short names, root first (`n+nf`, `+w`). */
export function styleName(type: string): string {
  if (type === '') return '';
  const names: string[] = [];
  const parts = type.split('.');
  while (parts.length > 0) {
    names.push(ttypeName(parts.join('.')));
    parts.pop();
  }
  return names.reverse().join('+');
}

/** `escape_tex`. */
export function escapeTex(text: string, cp: string): string {
  return text
    .replace(/\\/g, '\x00')
    .replace(/\{/g, '\x01')
    .replace(/\}/g, '\x02')
    .replace(/\x00/g, `\\${cp}Zbs{}`)
    .replace(/\x01/g, `\\${cp}Zob{}`)
    .replace(/\x02/g, `\\${cp}Zcb{}`)
    .replace(/\^/g, `\\${cp}Zca{}`)
    .replace(/_/g, `\\${cp}Zus{}`)
    .replace(/&/g, `\\${cp}Zam{}`)
    .replace(/</g, `\\${cp}Zlt{}`)
    .replace(/>/g, `\\${cp}Zgt{}`)
    .replace(/#/g, `\\${cp}Zsh{}`)
    .replace(/%/g, `\\${cp}Zpc{}`)
    .replace(/\$/g, `\\${cp}Zdl{}`)
    .replace(/-/g, `\\${cp}Zhy{}`)
    .replace(/'/g, `\\${cp}Zsq{}`)
    .replace(/"/g, `\\${cp}Zdq{}`)
    .replace(/~/g, `\\${cp}Zti{}`);
}

/** Python's `str.partition`. */
function partition(s: string, sep: string): [string, string, string] {
  const i = s.indexOf(sep);
  return i < 0 ? [s, '', ''] : [s.slice(0, i), sep, s.slice(i + sep.length)];
}

export interface FormatOptions {
  /** Default `Verbatim`; minted gives `MintedVerbatim`. */
  envname?: string;
  /** Default `PY`, as Pygments'; minted gives `PYG`. */
  commandprefix?: string;
  mathescape?: boolean;
  texcomments?: boolean;
  /** Two characters, or empty. */
  escapeinside?: string;
}

/** `LatexFormatter.format_unencoded` (not `full`, `nowrap`, `linenos` or `verboptions`, which minted never sets). */
export function formatLatex(tokens: readonly Token[], o: FormatOptions = {}): string {
  const cp = o.commandprefix ?? 'PY';
  const env = o.envname ?? 'Verbatim';
  const esc = o.escapeinside && o.escapeinside.length === 2 ? o.escapeinside : '';
  const [left, right] = esc ? [esc[0]!, esc[1]!] : ['', ''];
  let out = `\\begin{${env}}[commandchars=\\\\\\{\\}`;
  if (o.mathescape || o.texcomments || esc) out += ',codes={\\catcode`\\$=3\\catcode`\\^=7\\catcode`\\_=8\\relax}';
  out += ']\n';
  for (const { type, value: raw } of tokens) {
    let value = raw;
    if (isIn(type, 'Comment')) {
      if (o.texcomments) {
        let start = value.slice(0, 1);
        for (let i = 1; i < value.length; i++) {
          if (start[0] !== value[i]) break;
          start += value[i];
        }
        value = escapeTex(start, cp) + value.slice(start.length);
      } else if (o.mathescape) {
        value = value
          .split('$')
          .map((part, i) => (i % 2 === 0 ? escapeTex(part, cp) : part))
          .join('$');
      } else if (esc) {
        let text = value;
        value = '';
        while (text) {
          const [a, sep1, rest] = partition(text, left);
          text = rest;
          if (sep1) {
            const [b, sep2, rest2] = partition(text, right);
            text = rest2;
            value += sep2 ? escapeTex(a, cp) + b : escapeTex(a + sep1 + b, cp);
          } else value += escapeTex(a, cp);
        }
      } else value = escapeTex(value, cp);
    } else if (!isIn(type, 'Escape')) value = escapeTex(value, cp);
    const name = styleName(type);
    if (name) {
      const lines = value.split('\n');
      for (const line of lines.slice(0, -1)) {
        if (line) out += `\\${cp}{${name}}{${line}}`;
        out += '\n';
      }
      const last = lines[lines.length - 1]!;
      if (last) out += `\\${cp}{${name}}{${last}}`;
    } else out += value;
  }
  out += `\\end{${env}}\n`;
  return out;
}

// ------------------------------------------------------------------------ style definitions

const STYLE_HEAD = `\\makeatletter
\\def\\$$@reset{\\let\\$$@it=\\relax \\let\\$$@bf=\\relax%
    \\let\\$$@ul=\\relax \\let\\$$@tc=\\relax%
    \\let\\$$@bc=\\relax \\let\\$$@ff=\\relax}
\\def\\$$@tok#1{\\csname $$@tok@#1\\endcsname}
\\def\\$$@toks#1+{\\ifx\\relax#1\\empty\\else%
    \\$$@tok{#1}\\expandafter\\$$@toks\\fi}
\\def\\$$@do#1{\\$$@bc{\\$$@tc{\\$$@ul{%
    \\$$@it{\\$$@bf{\\$$@ff{#1}}}}}}}
\\def\\$$#1#2{\\$$@reset\\$$@toks#1+\\relax+\\$$@do{#2}}

`;

const STYLE_TAIL = `

\\def\\$$Zbs{\\char\`\\\\}
\\def\\$$Zus{\\char\`\\_}
\\def\\$$Zob{\\char\`\\{}
\\def\\$$Zcb{\\char\`\\}}
\\def\\$$Zca{\\char\`\\^}
\\def\\$$Zam{\\char\`\\&}
\\def\\$$Zlt{\\char\`\\<}
\\def\\$$Zgt{\\char\`\\>}
\\def\\$$Zsh{\\char\`\\#}
\\def\\$$Zpc{\\char\`\\%}
\\def\\$$Zdl{\\char\`\\$}
\\def\\$$Zhy{\\char\`\\-}
\\def\\$$Zsq{\\char\`\\'}
\\def\\$$Zdq{\\char\`\\"}
\\def\\$$Zti{\\char\`\\~}
% for compatibility with earlier versions
\\def\\$$Zat{@}
\\def\\$$Zlb{[}
\\def\\$$Zrb{]}
\\makeatother
`;

function rgb(col: string): string {
  if (!col) return '1,1,1';
  return [0, 2, 4].map((i) => (parseInt(col.slice(i, i + 2), 16) / 255).toFixed(2)).join(',');
}

/** Python's `'%.2f' % x` rounds half to even on the binary value; `toFixed` agrees for these (n/255). */
function definition(flags: string, color: string, border: string, bgcolor: string): string {
  let d = '';
  if (flags.includes('b')) d += '\\let\\$$@bf=\\textbf';
  if (flags.includes('i')) d += '\\let\\$$@it=\\textit';
  if (flags.includes('u')) d += '\\let\\$$@ul=\\underline';
  if (flags.includes('r')) d += '\\let\\$$@ff=\\textrm';
  if (flags.includes('s')) d += '\\let\\$$@ff=\\textsf';
  if (flags.includes('m')) d += '\\let\\$$@ff=\\textsf';
  if (color) d += `\\def\\$$@tc##1{\\textcolor[rgb]{${rgb(color)}}{##1}}`;
  if (border) d += `\\def\\$$@bc##1{{\\setlength{\\fboxsep}{\\string -\\fboxrule}\\fcolorbox[rgb]{${rgb(border)}}{${rgb(bgcolor)}}{\\strut ##1}}}`;
  else if (bgcolor) d += `\\def\\$$@bc##1{{\\setlength{\\fboxsep}{0pt}\\colorbox[rgb]{${rgb(bgcolor)}}{\\strut ##1}}}`;
  return d;
}

export function hasStyle(name: string): boolean {
  return Object.hasOwn(STYLES, name);
}

export function styleNames(): string[] {
  return Object.keys(STYLES);
}

export function pygmentsStyle(name: string): PygmentsStyle | null {
  return Object.hasOwn(STYLES, name) ? STYLES[name]! : null;
}

/**
 * `LatexFormatter(style=name, commandprefix=cp).get_style_defs().lstrip()`, as latexminted writes
 * it; null for a style Pygments does not have.
 */
export function styleDefs(name: string, cp = 'PY'): string | null {
  const style = pygmentsStyle(name);
  if (!style) return null;
  const seen = new Map<string, string>();
  for (const [n, flags, color, border, bg] of style.entries) seen.set(n, definition(flags, color, border, bg));
  const lines = [...seen].map(([n, d]) => `\\@namedef{$$@tok@${n}}{${d}}`);
  return (STYLE_HEAD + lines.join('\n') + STYLE_TAIL).replace(/\$\$/g, cp);
}

// ------------------------------------------------------------------------ escapeinside

/** Python's `do_insertions`: the lexer's tokens with `insertions` (index into its text, tokens) spliced in. */
function doInsertions(insertions: ReadonlyArray<[number, Token[]]>, tokens: readonly Token[]): Token[] {
  if (insertions.length === 0) return [...tokens];
  const out: Token[] = [];
  let k = 0;
  let [index, itokens] = insertions[0]!;
  let insleft = true;
  const next = () => {
    k++;
    if (k < insertions.length) [index, itokens] = insertions[k]!;
    else insleft = false;
  };
  let i = 0;
  for (const t of tokens) {
    const v = t.value;
    let oldi = 0;
    while (insleft && i + v.length >= index) {
      const tmp = v.slice(oldi, index - i);
      if (tmp) out.push({ type: t.type, value: tmp });
      out.push(...itokens);
      oldi = index - i;
      next();
    }
    if (oldi < v.length) out.push({ type: t.type, value: v.slice(oldi) });
    i += v.length;
  }
  while (insleft) {
    out.push(...itokens);
    next();
  }
  return out;
}

/**
 * `LatexEmbeddedLexer`: text between `left` and `right` outside comments and strings becomes an
 * `Escape` token, given to TeX as it is; the rest is lexed without it.
 */
export function embedEscapes(text: string, left: string, right: string, lex: (code: string) => Token[]): Token[] {
  // _filter_to: comments and strings kept, everything between them merged
  const chunks: Array<{ keep: boolean; value: string }> = [];
  for (const t of lex(text)) {
    const keep = isIn(t.type, 'Comment') || isIn(t.type, 'Literal.String');
    const last = chunks[chunks.length - 1];
    if (!keep && last && !last.keep) last.value += t.value;
    else chunks.push({ keep, value: t.value });
  }
  let buffered = '';
  const insertions: Array<[number, Token[]]> = [];
  let pending: Token[] = [];
  const plain = (v: string) => {
    if (pending.length) {
      insertions.push([buffered.length, pending]);
      pending = [];
    }
    buffered += v;
  };
  for (const c of chunks) {
    if (c.keep) {
      plain(c.value);
      continue;
    }
    // _find_escape_tokens
    let rest = c.value;
    while (rest) {
      const [a, sep1, after] = partition(rest, left);
      rest = after;
      if (a) plain(a);
      if (sep1) {
        const [b, sep2, after2] = partition(rest, right);
        if (sep2) {
          pending.push({ type: 'Escape', value: b });
          rest = after2;
        } else {
          pending.push({ type: 'Error', value: sep1 });
          rest = b;
        }
      }
    }
  }
  if (pending.length) insertions.push([buffered.length, pending]);
  return doInsertions(insertions, lex(buffered));
}
