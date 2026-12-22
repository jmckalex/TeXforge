/**
 * Where labels and citation keys are written (docs/09 §7, "Renaming a label or a citation key"):
 * every `\label`, every reference to one, every citation, every `\bibitem`, and in a `.bib` file
 * every entry key and every field that names another entry. Pure: no DOM and no CodeMirror, so
 * that main (which checks what it writes outside the project) can use it as the window does.
 *
 * The reference and citation commands, and how their arguments are read, are the hover previews'
 * too (ref-preview.ts): one list, so that what a hover shows and what a rename changes agree.
 *
 * Offsets are UTF-16 code units of the text given, as the editor and main's file layer hold it.
 */

// ---------------------------------------------------------------- the commands

/** Cross-reference commands (hyperref's, cleveref's, varioref's, fancyref's, zref's, prettyref's, and common short forms). */
export const REF_COMMANDS: ReadonlySet<string> = new Set([
  'ref', 'eqref', 'pageref', 'autoref', 'Autoref', 'nameref', 'Nameref', 'vref', 'Vref', 'vpageref', 'Vpageref',
  'vrefrange', 'Vrefrange', 'vpagerefrange', 'Vpagerefrange', 'fullref',
  'cref', 'Cref', 'cpageref', 'Cpageref', 'namecref', 'nameCref', 'lcnamecref', 'labelcref', 'labelcpageref',
  'crefrange', 'Crefrange', 'cpagerefrange', 'Cpagerefrange', 'zcref', 'zref', 'zpageref', 'zvref', 'zvpageref', 'zfullref',
  'subref', 'fref', 'Fref', 'prettyref', 'figref', 'tabref', 'secref', 'eqnref', 'thmref', 'hyperref',
]);

/** Commands with `cite` in their name that take no keys. */
const NOT_CITE = new Set(['citestyle', 'citealias', 'citeindextrue', 'citeindexfalse', 'citesetup', 'citereset', 'citetrackertrue', 'citetrackerfalse']);

/**
 * Whether a command takes citation keys: every natbib, biblatex, apacite and CSL citation command
 * (`\cite`, `\citep`, `\parencite`, `\textcites`, `\nocite`, natbib's `\citetalias`…), and
 * bibentry's `\bibentry`.
 */
export const isCite = (name: string): boolean => name === 'bibentry' || (/^[A-Za-z]*cite[A-Za-z]*$/i.test(name) && !NOT_CITE.has(name));

/** Commands whose keys come in several groups: biblatex's multicite commands, the ranges, biblatex's `\volcite` (volume, then key). */
const MULTI = /^(?:[A-Za-z]*cites|[A-Za-z]*volcite|crefrange|Crefrange|cpagerefrange|Cpagerefrange|vrefrange|Vrefrange|vpagerefrange|Vpagerefrange)$/;

/** biblatex's volume citations: `\volcite[pre]{volume}[pages]{key}`; every other group is a volume. */
const VOLUME = /^[A-Za-z]*volcites?$/;

/** Commands that set a label: LaTeX's and zref's. */
const LABEL_COMMANDS: ReadonlySet<string> = new Set(['label', 'zlabel']);

/** Environments and commands whose options may set a label with `label=` (listings, tcolorbox). */
const LABEL_OPTION_ENVIRONMENTS: ReadonlySet<string> = new Set(['lstlisting', 'tcolorbox', 'tcblisting']);
const LABEL_OPTION_COMMANDS: ReadonlySet<string> = new Set(['lstinputlisting', 'tcbinputlisting', 'tcbox']);

/** Environments whose body is not TeX (nothing in them is a key), and `comment`, whose body is commented out. */
const VERBATIM = /^(verbatim|Verbatim|BVerbatim|LVerbatim|lstlisting|tcblisting|minted|comment|filecontents)\*?$/;

export const isLetter = (c: number): boolean => (c >= 65 && c <= 90) || (c >= 97 && c <= 122);

/** The index after a group opened at `i` (`{`, `[` or `(`), braces nested; -1 if unclosed within `limit`. */
export function closeOf(text: string, i: number, limit: number): number {
  const open = text[i];
  const close = open === '{' ? '}' : open === '[' ? ']' : ')';
  let depth = 0;
  for (let k = i + 1; k < limit; k++) {
    const c = text[k];
    if (c === '\\') {
      k++;
      continue;
    }
    if (c === '\n' && text[k + 1] === '\n') return -1;
    if (c === '{') depth++;
    else if (c === '}') {
      if (depth === 0) return open === '{' ? k + 1 : -1;
      depth--;
    } else if (depth === 0 && c === close) return k + 1;
  }
  return -1;
}

export interface ParsedReference {
  kind: 'ref' | 'cite';
  command: string;
  start: number;
  /** After the command's name and its star. */
  head: number;
  /** The groups that hold keys: [open, close) of each, braces included. */
  keys: Array<[number, number]>;
  end: number;
}

/** The reference or citation command starting at `s` (a backslash), with its key groups; or null. */
export function parseReference(text: string, s: number, limit: number): ParsedReference | null {
  let i = s + 1;
  while (i < limit && isLetter(text.charCodeAt(i))) i++;
  const command = text.slice(s + 1, i);
  const kind = REF_COMMANDS.has(command) ? 'ref' : isCite(command) ? 'cite' : null;
  if (!kind) return null;
  if (text[i] === '*') i++;
  const head = i;
  const groups: Array<[number, number]> = [];
  const multi = MULTI.test(command);
  for (;;) {
    let k = i;
    while (k < limit && (text[k] === ' ' || text[k] === '\t' || (text[k] === '\n' && text[k + 1] !== '\n'))) k++;
    const c = text[k];
    if (c === '[' || (c === '(' && kind === 'cite')) {
      const e = closeOf(text, k, limit);
      if (e < 0) break;
      // \hyperref[label]{text}: the key is the optional argument
      if (command === 'hyperref' && c === '[') {
        groups.push([k, e]);
        i = e;
        break;
      }
      i = e;
      continue;
    }
    if (c === '{') {
      const e = closeOf(text, k, limit);
      if (e < 0) break;
      groups.push([k, e]);
      i = e;
      if (!multi || (groups.length === 2 && !/cites$/.test(command))) break;
      continue;
    }
    break;
  }
  // a volume citation's volumes are not keys
  const keys = VOLUME.test(command) ? groups.filter((_, n) => n % 2 === 1) : groups;
  if (keys.length === 0) return null;
  return { kind, command, start: s, head, keys, end: i };
}

/** The keys of a group (`{a, b}`), with their places in the text. */
export function keysOf(text: string, group: [number, number]): Array<{ key: string; from: number; to: number }> {
  const out: Array<{ key: string; from: number; to: number }> = [];
  let from = group[0] + 1;
  const end = group[1] - 1;
  for (let k = from; k <= end; k++) {
    if (k < end && text[k] !== ',') continue;
    let a = from;
    let b = k;
    while (a < b && /\s/.test(text[a]!)) a++;
    while (b > a && /\s/.test(text[b - 1]!)) b--;
    const key = text.slice(a, b);
    // not a key: `*` (\nocite{*}), a macro's parameter (`#1`), anything with braces or commands
    if (key && key !== '*' && !/[{}\\%#]/.test(key)) out.push({ key, from: a, to: b });
    from = k + 1;
  }
  return out;
}

// ---------------------------------------------------------------- sites

export type KeyKind = 'label' | 'cite';

export interface KeySite {
  kind: KeyKind;
  key: string;
  from: number;
  to: number;
  /** A `\label`, a `\bibitem`, a `.bib` entry's key (or one of its `ids`); or a reference to one. */
  role: 'definition' | 'reference';
  /** What holds it, for people: `label`, `cref`, `citep`, `bibitem`, `label=`, `@article`, `crossref`. */
  where: string;
  /** In a comment: after `%`, or in a `comment` environment. */
  comment: boolean;
}

/** TeX sources whose keys are found (by name); `.bib` files are read as bibliographies. */
export const TEX_SOURCE = /\.(tex|ltx|latex|sty|cls|dtx|ins|tikz|pgf|Rnw|Rtex)$/i;
export const BIB_FILE = /\.bib$/i;

/** Every key site of a file, read as its name says (TeX source, `.bib`); none for other files. */
export function keySites(text: string, file: string): KeySite[] {
  if (BIB_FILE.test(file)) return bibKeySites(text);
  if (TEX_SOURCE.test(file)) return texKeySites(text);
  return [];
}

type Range = { from: number; to: number; type: 'comment' | 'note' | 'verbatim' | 'bib' };

/**
 * The parts of a TeX source that are not plain TeX: comments (`%` to the end of the line), the
 * bodies of verbatim environments and `\verb`, the `comment` environment's body (`note`), and the
 * body of a `filecontents` environment that writes a `.bib` file (`bib`).
 */
function texRanges(text: string): Range[] {
  const out: Range[] = [];
  const n = text.length;
  let i = 0;
  while (i < n) {
    const c = text.charCodeAt(i);
    if (c === 37 /* % */) {
      const nl = text.indexOf('\n', i);
      const end = nl < 0 ? n : nl;
      out.push({ from: i, to: end, type: 'comment' });
      i = end;
      continue;
    }
    if (c !== 92 /* \ */) {
      i++;
      continue;
    }
    let j = i + 1;
    while (j < n && isLetter(text.charCodeAt(j))) j++;
    if (j === i + 1) {
      i += 2;
      continue;
    }
    const name = text.slice(i + 1, j);
    if (name === 'verb') {
      const s = text[j] === '*' ? j + 1 : j;
      const d = text[s];
      const e = d === undefined || /[\sA-Za-z]/.test(d) ? -1 : text.indexOf(d, s + 1);
      if (e >= 0 && text.lastIndexOf('\n', e) < s) {
        out.push({ from: s + 1, to: e, type: 'verbatim' });
        i = e + 1;
        continue;
      }
      i = j;
      continue;
    }
    if (name === 'begin') {
      const m = /^\s*\{([A-Za-z]+\*?)\}/.exec(text.slice(j, j + 60));
      if (!m || !VERBATIM.test(m[1]!)) {
        i = j;
        continue;
      }
      const env = m[1]!;
      let body = j + m[0].length;
      // the \begin's own options and argument are not the body: [label=…], minted's {language}, filecontents' {name.bib}
      const options = /^(lstlisting|tcblisting|Verbatim|BVerbatim|LVerbatim|minted|filecontents)\*?$/.test(env);
      const argument = /^(minted|filecontents)\*?$/.test(env);
      let target = '';
      for (;;) {
        const lead = /^[ \t]*/.exec(text.slice(body, body + 40))![0].length;
        const open = text[body + lead];
        if (!((open === '[' && options) || (open === '{' && argument))) break;
        const start = body + lead;
        const e = closeOf(text, start, Math.min(n, start + 2000));
        if (e < 0 || text.slice(start, e).includes('\n\n')) break;
        body = e;
        if (open === '{') {
          target = text.slice(start + 1, e - 1).trim();
          break;
        }
      }
      const endTag = `\\end{${env}}`;
      const e = text.indexOf(endTag, body);
      const end = e < 0 ? n : e;
      const type: Range['type'] = env === 'comment' ? 'note' : /^filecontents\*?$/.test(env) && /\.bib$/i.test(target) ? 'bib' : 'verbatim';
      out.push({ from: body, to: end, type });
      i = e < 0 ? n : e + endTag.length;
      continue;
    }
    i = j;
  }
  return out;
}

/**
 * Two texts the length of `text`: the TeX that is read (comments and verbatim blanked), and what
 * is commented out (everything else blanked, the `%` too). Line ends stay in both, so places and
 * lines are the original's.
 */
function texViews(text: string, ranges: readonly Range[]): { code: string; notes: string } {
  const blank = (s: string): string => s.replace(/[^\n]/g, ' ');
  let code = '';
  let notes = '';
  let at = 0;
  for (const r of ranges) {
    const before = text.slice(at, r.from);
    code += before;
    notes += blank(before);
    const body = text.slice(r.from, r.to);
    code += blank(body);
    if (r.type === 'comment') notes += ' ' + body.slice(1);
    else if (r.type === 'note') notes += body;
    else notes += blank(body);
    at = r.to;
  }
  const rest = text.slice(at);
  return { code: code + rest, notes: notes + blank(rest) };
}

/** The `label=` keys in an options group `[…]` at [open, close). */
function labelOptions(view: string, open: number, close: number, comment: boolean, where: string, out: KeySite[]): void {
  let start = open + 1;
  let depth = 0;
  const end = close - 1;
  for (let k = open + 1; k <= end; k++) {
    const c = view[k];
    if (c === '\\') {
      k++;
      continue;
    }
    if (c === '{') depth++;
    else if (c === '}') depth--;
    if (k < end && (c !== ',' || depth !== 0)) continue;
    const item = view.slice(start, k);
    const m = /^(\s*label\s*=\s*)(\{?)\s*([^{}\s,][^{}\n,]*?)\s*\}?\s*$/.exec(item);
    if (m && (m[2] === '' || item.trimEnd().endsWith('}'))) {
      const key = m[3]!;
      const from = start + item.indexOf(key, m[1]!.length);
      if (!/[\\%#]/.test(key)) out.push({ kind: 'label', key, from, to: from + key.length, role: 'definition', where: `${where} label=`, comment });
    }
    start = k + 1;
  }
}

/** The key sites of the commands written in one view of a TeX text. */
function scanCommands(view: string, comment: boolean, out: KeySite[], citesOnly = false): void {
  const n = view.length;
  for (let s = view.indexOf('\\'); s >= 0 && s < n; s = view.indexOf('\\', s + 1)) {
    let j = s + 1;
    while (j < n && isLetter(view.charCodeAt(j))) j++;
    if (j === s + 1) {
      // \\ or \% and the like: the next character is not a command's start
      s++;
      continue;
    }
    const name = view.slice(s + 1, j);
    if (!citesOnly) {
      if (LABEL_COMMANDS.has(name) || name === 'bibitem') {
        let k = j;
        if (view[k] === '*') k++;
        for (;;) {
          while (k < n && /\s/.test(view[k]!) && !(view[k] === '\n' && view[k + 1] === '\n')) k++;
          if (view[k] !== '[') break;
          const e = closeOf(view, k, Math.min(n, k + 2000));
          if (e < 0) break;
          k = e;
        }
        if (view[k] !== '{') continue;
        const e = closeOf(view, k, Math.min(n, k + 2000));
        if (e < 0) continue;
        let a = k + 1;
        let b = e - 1;
        while (a < b && /\s/.test(view[a]!)) a++;
        while (b > a && /\s/.test(view[b - 1]!)) b--;
        const key = view.slice(a, b);
        if (key && !/[{}\\%#]/.test(key)) out.push({ kind: name === 'bibitem' ? 'cite' : 'label', key, from: a, to: b, role: 'definition', where: name, comment });
        s = e - 1;
        continue;
      }
      if (name === 'begin' || LABEL_OPTION_COMMANDS.has(name)) {
        let k = j;
        let where = name;
        if (name === 'begin') {
          const m = /^\s*\{([A-Za-z]+\*?)\}/.exec(view.slice(j, j + 60));
          if (!m || !LABEL_OPTION_ENVIRONMENTS.has(m[1]!)) continue;
          where = m[1]!;
          k = j + m[0].length;
        }
        while (k < n && (view[k] === ' ' || view[k] === '\t')) k++;
        if (view[k] !== '[') continue;
        const e = closeOf(view, k, Math.min(n, k + 4000));
        if (e > 0) labelOptions(view, k, e, comment, where, out);
        continue;
      }
    }
    const p = parseReference(view, s, Math.min(n, s + 20_000));
    if (!p || (citesOnly && p.kind !== 'cite')) continue;
    for (const g of p.keys) {
      for (const k of keysOf(view, g)) out.push({ kind: p.kind === 'ref' ? 'label' : 'cite', key: k.key, from: k.from, to: k.to, role: 'reference', where: p.command, comment });
    }
    // the keys are read; the next command may be inside a group (\hyperref[a]{see \ref{b}}): go on from the head
    s = p.head - 1;
  }
}

/** Every label and citation key of a TeX source, in order; verbatim text has none. */
export function texKeySites(text: string): KeySite[] {
  const ranges = texRanges(text);
  const { code, notes } = texViews(text, ranges);
  const out: KeySite[] = [];
  scanCommands(code, false, out);
  scanCommands(notes, true, out);
  for (const r of ranges) {
    if (r.type !== 'bib') continue;
    for (const site of bibKeySites(text.slice(r.from, r.to))) out.push({ ...site, from: site.from + r.from, to: site.to + r.from });
  }
  return out.sort((a, b) => a.from - b.from);
}

// ---------------------------------------------------------------- .bib files

/** Fields that name other entries: one key, or a list of keys. `ids` are an entry's other keys (biblatex). */
const KEY_FIELDS: ReadonlyMap<string, 'one' | 'list'> = new Map([
  ['crossref', 'one'],
  ['xref', 'one'],
  ['xdata', 'list'],
  ['related', 'list'],
  ['entryset', 'list'],
  ['ids', 'list'],
]);

const isSpace = (c: string | undefined): boolean => c === ' ' || c === '\t' || c === '\n' || c === '\r';
const isNameChar = (c: string | undefined): boolean => c !== undefined && /[A-Za-z0-9_\-:.+/]/.test(c);

/** The index after a braced group at `i` (`{`), or after a quoted string (`"`, braces inside kept whole); -1 if unclosed. */
function bibGroupEnd(text: string, i: number): number {
  const quote = text[i] === '"';
  let depth = 0;
  for (let k = i + 1; k < text.length; k++) {
    const c = text[k];
    if (c === '\\') {
      k++;
      continue;
    }
    if (c === '{') depth++;
    else if (c === '}') {
      if (depth === 0) return quote ? -1 : k + 1;
      depth--;
    } else if (quote && c === '"' && depth === 0) return k + 1;
  }
  return -1;
}

/** The keys of a field's value at [from, to): one, or a comma-separated list. */
function fieldKeys(text: string, from: number, to: number, list: boolean): Array<{ key: string; from: number; to: number }> {
  const out: Array<{ key: string; from: number; to: number }> = [];
  const parts = list ? text.slice(from, to).split(',') : [text.slice(from, to)];
  let at = from;
  for (const part of parts) {
    const lead = part.length - part.trimStart().length;
    const key = part.trim();
    if (key && !/[{}\\%#\s"]/.test(key)) out.push({ key, from: at + lead, to: at + lead + key.length });
    at += part.length + 1;
  }
  return out;
}

/** The entries of one view of a `.bib` file. */
function scanEntries(view: string, comment: boolean, out: KeySite[]): void {
  const n = view.length;
  let i = 0;
  while (i < n) {
    const at = view.indexOf('@', i);
    if (at < 0) break;
    let k = at + 1;
    while (k < n && isSpace(view[k])) k++;
    const t0 = k;
    while (k < n && /[A-Za-z]/.test(view[k]!)) k++;
    const type = view.slice(t0, k).toLowerCase();
    while (k < n && isSpace(view[k])) k++;
    const open = view[k];
    if (type === '' || (open !== '{' && open !== '(')) {
      i = at + 1;
      continue;
    }
    const close = open === '{' ? '}' : ')';
    if (type === 'comment' || type === 'preamble' || type === 'string') {
      const e = open === '{' ? bibGroupEnd(view, k) : view.indexOf(')', k);
      i = e < 0 ? at + 1 : e;
      continue;
    }
    k++;
    while (k < n && isSpace(view[k])) k++;
    const k0 = k;
    while (k < n && view[k] !== ',' && view[k] !== close && !isSpace(view[k])) k++;
    const key = view.slice(k0, k);
    if (key && !/[{}\\%#"@]/.test(key)) out.push({ kind: 'cite', key, from: k0, to: k, role: 'definition', where: `@${type}`, comment });
    // fields: name = value (# value)*, separated by commas, up to the entry's close
    for (;;) {
      while (k < n && (isSpace(view[k]) || view[k] === ',')) k++;
      if (k >= n || view[k] === close) {
        k++;
        break;
      }
      const f0 = k;
      while (k < n && isNameChar(view[k])) k++;
      const name = view.slice(f0, k).toLowerCase();
      while (k < n && isSpace(view[k])) k++;
      if (name === '' || view[k] !== '=') break;
      k++;
      const wanted = KEY_FIELDS.get(name);
      let ok = true;
      for (;;) {
        while (k < n && isSpace(view[k])) k++;
        const c = view[k];
        let from: number;
        let to: number;
        if (c === '{' || c === '"') {
          const e = bibGroupEnd(view, k);
          if (e < 0) {
            ok = false;
            break;
          }
          from = k + 1;
          to = e - 1;
          k = e;
        } else {
          from = k;
          while (k < n && view[k] !== ',' && view[k] !== '#' && view[k] !== close && !isSpace(view[k])) k++;
          to = k;
          if (to === from) {
            ok = false;
            break;
          }
        }
        if (wanted) {
          for (const f of fieldKeys(view, from, to, wanted === 'list')) out.push({ kind: 'cite', key: f.key, from: f.from, to: f.to, role: name === 'ids' ? 'definition' : 'reference', where: name, comment });
        }
        while (k < n && isSpace(view[k])) k++;
        if (view[k] !== '#') break;
        k++;
      }
      if (!ok) break;
    }
    i = Math.max(k, at + 1);
  }
}

/**
 * Every key of a `.bib` file: entry keys, `ids`, the fields that name other entries (`crossref`,
 * `xref`, `xdata`, `related`, `entryset`) and citations in field values (`note = {see \cite{x}}`).
 * A line starting with `%` is a comment (biber's reading; BibTeX ignores text outside entries).
 */
export function bibKeySites(text: string): KeySite[] {
  const ranges: Range[] = [];
  for (let at = 0; at < text.length; ) {
    const nl = text.indexOf('\n', at);
    const end = nl < 0 ? text.length : nl;
    const lead = /^[ \t]*/.exec(text.slice(at, end))![0].length;
    if (text[at + lead] === '%') ranges.push({ from: at + lead, to: end, type: 'comment' });
    at = end + 1;
  }
  const { code, notes } = texViews(text, ranges);
  const out: KeySite[] = [];
  scanEntries(code, false, out);
  scanEntries(notes, true, out);
  scanCommands(code, false, out, true);
  scanCommands(notes, true, out, true);
  return out.sort((a, b) => a.from - b.from);
}

// ---------------------------------------------------------------- the key at the cursor

/** The key site at `pos` in a file (the cursor on it, or just after it), or null. */
export function keySiteAt(text: string, pos: number, file: string): KeySite | null {
  const sites = keySites(text, file);
  return sites.find((s) => s.from <= pos && pos < s.to) ?? sites.find((s) => s.to === pos) ?? null;
}

// ---------------------------------------------------------------- new names

/** Characters a new label may not have: they end the key or mean something in a list or a command. */
const LABEL_REFUSED = /[\s{}\\%#,[\]~$^&"]/u;
/** Characters a new citation key may not have: biber's refused set, and TeX's own. */
const CITE_REFUSED = /[\s{}\\%#,"'()=~$[\]]/u;
const CONTROL = /\p{Cc}/u;

/** Why `key` cannot be a new label or citation key, in words; null when it can. */
export function keyProblem(kind: KeyKind, key: string): string | null {
  const what = kind === 'label' ? 'A label' : 'A citation key';
  if (key === '') return 'Type the new name.';
  if (key.length > 200) return `${what} longer than 200 characters is refused.`;
  if (CONTROL.test(key)) return `${what} cannot contain control characters.`;
  if (/\s/u.test(key)) return `${what} cannot contain spaces.`;
  const bad = (kind === 'label' ? LABEL_REFUSED : CITE_REFUSED).exec(key);
  if (bad) return `${what} cannot contain “${bad[0]}”.`;
  if (key === '*') return '“*” is not a key.';
  return null;
}

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * A regular expression (source, for Find in Project's search with `u` and case) that matches a key
 * where keys are written: after `{`, `[`, `(`, `,`, `"` or `=`, and before `}`, `]`, `)`, `,` or `"`,
 * with blanks and comments between. It finds the files to read and is what a closed file's
 * replacement matches; which matches are keys is decided by the sites above.
 */
export function keySearchPattern(key: string): string {
  const gap = '(?:\\s|%[^\\n]*\\n)*';
  return `(?<=[{(\\[,"=]${gap})${escapeRe(key)}(?=${gap}[})\\],"])`;
}
