/**
 * Hover previews of references (docs/09 §7, "Reference previews"): the pointer resting on a
 * `\ref`, `\eqref`, `\cref`, `\autoref`, `\pageref`, `\nameref`, `\vref` or a citation command
 * (natbib's and biblatex's alike) shows what it points to, typeset: the equation, the figure, the
 * heading and its first lines, the bibliography entry, cut from the preview's page. For a list of
 * keys, the key under the pointer.
 *
 * This module finds the reference and the key under a position (`referenceAt`), and the source
 * block a label belongs to (`labelBlock`: the environment around it, or its heading); the tooltip
 * shows what the pane's source (`referencePreviewSource`) answers. The picture is made elsewhere
 * (the preview, through the app's shell); here it is only placed. CodeMirror's `hoverTooltip`,
 * after 350 ms; it goes when the pointer leaves or a key is pressed. A click in it shows the
 * target in the preview.
 */

import { Compartment, Facet, type Extension, type Text } from '@codemirror/state';
import { closeHoverTooltips, EditorView, hasHoverTooltips, hoverTooltip, ViewPlugin, type Tooltip } from '@codemirror/view';

// ---------------------------------------------------------------- the reference under a position

export interface ReferenceAt {
  kind: 'ref' | 'cite';
  /** The command's name, without the backslash: `eqref`, `citep`. */
  command: string;
  key: string;
  /** Where the key is in the document. */
  from: number;
  to: number;
  /** The part of the text this answer is about (the tooltip's range): the key, or the command and its options. */
  spanFrom: number;
  spanTo: number;
}

/** Cross-reference commands (hyperref's, cleveref's, varioref's, fancyref's, zref's, and common short forms). */
const REF_COMMANDS = new Set([
  'ref', 'eqref', 'pageref', 'autoref', 'Autoref', 'nameref', 'Nameref', 'vref', 'Vref', 'vpageref', 'Vpageref',
  'cref', 'Cref', 'cpageref', 'Cpageref', 'namecref', 'nameCref', 'lcnamecref', 'labelcref', 'labelcpageref',
  'crefrange', 'Crefrange', 'cpagerefrange', 'Cpagerefrange', 'zcref', 'zref', 'subref', 'fref', 'Fref',
  'figref', 'tabref', 'secref', 'eqnref', 'thmref', 'hyperref',
]);
/** Commands with `cite` in their name that take no keys. */
const NOT_CITE = new Set(['citestyle', 'citealias', 'defcitealias', 'citetalias', 'citepalias', 'citeindextrue', 'citeindexfalse', 'citesetup']);
const isCite = (name: string): boolean => /^[A-Za-z]*cite[A-Za-z]*$/i.test(name) && !NOT_CITE.has(name);
/** Commands whose keys come in several groups: biblatex's multicite commands, cleveref's ranges. */
const MULTI = /^(?:[A-Za-z]*cites|crefrange|Crefrange|cpagerefrange|Cpagerefrange)$/;

/** How far back from the position a command may start (a long list of keys over several lines). */
const LOOK_BACK = 600;

const isLetter = (c: number): boolean => (c >= 65 && c <= 90) || (c >= 97 && c <= 122);

/** Whether position `at` of `text` is inside a comment (a `%` before it on its line, not escaped). */
function inComment(text: string, at: number): boolean {
  const start = text.lastIndexOf('\n', at - 1) + 1;
  for (let i = start; i < at; i++) {
    const c = text[i];
    if (c === '\\') i++;
    else if (c === '%') return true;
  }
  return false;
}

/** The index after a group opened at `i` (`{`, `[` or `(`), braces nested; -1 if unclosed within `limit`. */
function closeOf(text: string, i: number, limit: number): number {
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

interface Parsed {
  kind: 'ref' | 'cite';
  command: string;
  start: number;
  /** After the command's name and its star. */
  head: number;
  /** The groups that hold keys: [open, close) of each, braces included. */
  keys: Array<[number, number]>;
  end: number;
}

/** The reference command starting at `s` (a backslash), with its key groups; or null. */
function parseCommand(text: string, s: number, limit: number): Parsed | null {
  let i = s + 1;
  while (i < limit && isLetter(text.charCodeAt(i))) i++;
  const command = text.slice(s + 1, i);
  const kind = REF_COMMANDS.has(command) ? 'ref' : isCite(command) ? 'cite' : null;
  if (!kind) return null;
  if (text[i] === '*') i++;
  const head = i;
  const keys: Array<[number, number]> = [];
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
        keys.push([k, e]);
        i = e;
        break;
      }
      i = e;
      continue;
    }
    if (c === '{') {
      const e = closeOf(text, k, limit);
      if (e < 0) break;
      keys.push([k, e]);
      i = e;
      if (!multi || (keys.length === 2 && !/cites$/.test(command))) break;
      continue;
    }
    break;
  }
  if (keys.length === 0) return null;
  return { kind, command, start: s, head, keys, end: i };
}

/** The keys of a group (`{a, b}`), with their places in the text. */
function keysOf(text: string, group: [number, number]): Array<{ key: string; from: number; to: number }> {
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

/**
 * The reference at character `at` of a document (the character the pointer is over): the command
 * around it and the key under it, or for a pointer on the command's name or options, its first key.
 * Null outside reference commands, in comments, and on keys that cannot be labels (`*`).
 */
export function referenceAt(doc: Text | string, at: number): ReferenceAt | null {
  const length = typeof doc === 'string' ? doc.length : doc.length;
  if (at < 0 || at >= length) return null;
  const base = Math.max(0, at - LOOK_BACK);
  const limit = Math.min(length, at + LOOK_BACK);
  const text = typeof doc === 'string' ? doc.slice(base, limit) : doc.sliceString(base, limit);
  const pos = at - base;
  if (text[pos] === '\n') return null;
  for (let s = text.lastIndexOf('\\', pos); s >= 0; s = s > 0 ? text.lastIndexOf('\\', s - 1) : -1) {
    // a paragraph's end between: no reference reaches here
    if (text.indexOf('\n\n', s) >= 0 && text.indexOf('\n\n', s) < pos) break;
    if (s > 0 && text[s - 1] === '\\' && !(s > 1 && text[s - 2] === '\\')) continue;
    const p = parseCommand(text, s, text.length);
    if (!p || pos >= p.end) continue;
    if (inComment(text, s)) return null;
    let found: { key: string; from: number; to: number } | null = null;
    let span: [number, number] | null = null;
    for (const g of p.keys) {
      if (pos < g[0] || pos >= g[1]) continue;
      const keys = keysOf(text, g);
      if (keys.length === 0) return null;
      // the key under the pointer, or on a comma or a space the nearest one
      found = keys.find((k) => pos >= k.from && pos < k.to) ?? keys.reduce((best, k) => (Math.min(Math.abs(pos - k.from), Math.abs(pos - k.to)) < Math.min(Math.abs(pos - best.from), Math.abs(pos - best.to)) ? k : best));
      span = [found.from, found.to];
      break;
    }
    if (!found) {
      // on the command's name, its star or its options: its first key
      const first = p.keys.map((g) => keysOf(text, g)).find((k) => k.length > 0)?.[0];
      if (!first) return null;
      found = first;
      span = [p.start, p.keys[0]![0] + 1];
    }
    return { kind: p.kind, command: p.command, key: found.key, from: base + found.from, to: base + found.to, spanFrom: base + span![0], spanTo: base + span![1] };
  }
  return null;
}

// ---------------------------------------------------------------- the block a label belongs to

export interface LabelBlock {
  /** The environment's name (`equation`, `figure`, `theorem`), the heading's (`section`), `item`, or '' for a label in running text. */
  kind: string;
  /** 1-based lines: the block's first and last, and the label's own. */
  from: number;
  to: number;
  line: number;
}

/** Environments a label inside belongs to the environment around them: inner mathematics, tables' bodies, alignment. */
const TRANSPARENT = /^(split|aligned|alignedat|gathered|multlined|cases|dcases|rcases|[pbBvV]?matrix\*?|smallmatrix|array|tabular[x*y]?|tabularx|tabulary|tabu|center|flushleft|flushright|centering|raggedright|small|footnotesize|scriptsize|tiny|large|Large|normalsize|adjustbox|resizebox|scope|tikzpicture)$/;
const LISTS = /^(enumerate|itemize|description|compactenum|inparaenum|asparaenum)\*?$/;
const VERBATIM = /^(verbatim|Verbatim|BVerbatim|LVerbatim|lstlisting|minted|comment|filecontents|alltt)\*?$/;
const HEADING = /^(part|chapter|section|subsection|subsubsection|paragraph|subparagraph)\*?$/;

/**
 * The source block of the `\label` at offset `at` of `text`: the innermost environment around it
 * that a label names (not an inner alignment or a table's body), the item of a list it is in, the
 * heading it follows; else its own line. Comments and verbatim are skipped.
 */
export function labelBlock(text: string, at: number): LabelBlock {
  const starts: number[] = [0];
  for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) starts.push(i + 1);
  const lineOf = (pos: number): number => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid]! <= pos) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };
  const line = lineOf(at);
  const stack: Array<{ name: string; at: number; item: number | null }> = [];
  let heading: { name: string; at: number; end: number } | null = null;
  const nameAt = (i: number): { name: string; end: number } | null => {
    const m = /^\s*\{([^{}\s]+)\}/.exec(text.slice(i, i + 80));
    return m ? { name: m[1]!, end: i + m[0].length } : null;
  };
  for (let i = 0; i < at; i++) {
    const c = text[i];
    if (c === '%') {
      const nl = text.indexOf('\n', i);
      if (nl < 0 || nl >= at) break;
      i = nl;
      continue;
    }
    if (c !== '\\') continue;
    let j = i + 1;
    while (j < text.length && isLetter(text.charCodeAt(j))) j++;
    if (j === i + 1) {
      i++;
      continue;
    }
    const cmd = text.slice(i + 1, j);
    if (cmd === 'begin') {
      const n = nameAt(j);
      if (!n) continue;
      if (VERBATIM.test(n.name)) {
        const close = text.indexOf(`\\end{${n.name}}`, n.end);
        if (close < 0 || close >= at) break;
        i = close;
        continue;
      }
      stack.push({ name: n.name, at: i, item: null });
      i = n.end - 1;
    } else if (cmd === 'end') {
      const n = nameAt(j);
      if (!n) continue;
      const k = stack.map((e) => e.name).lastIndexOf(n.name);
      if (k >= 0) stack.length = k;
      i = n.end - 1;
    } else if (cmd === 'item') {
      const list = stack.at(-1);
      if (list && LISTS.test(list.name)) list.item = i;
      i = j - 1;
    } else if (HEADING.test(cmd)) {
      // the heading's title: after a star and an optional short title
      let k = j;
      if (text[k] === '*') k++;
      while (/\s/.test(text[k] ?? '')) k++;
      if (text[k] === '[') {
        const e = closeOf(text, k, text.length);
        if (e > 0) k = e;
      }
      while (/\s/.test(text[k] ?? '')) k++;
      const e = text[k] === '{' ? closeOf(text, k, text.length) : -1;
      heading = { name: cmd, at: i, end: e < 0 ? j : e };
      i = j - 1;
    } else i = j - 1;
  }
  const env = [...stack].reverse().find((e) => e.name !== 'document' && !TRANSPARENT.test(e.name.replace(/\*$/, '')));
  // a label in a heading's title, or after it with nothing but blanks and other labels between
  if (heading && (!env || env.at < heading.at)) {
    const between = at <= heading.end ? '' : text.slice(heading.end, at).replace(/\\label\s*\{[^{}]*\}/g, '').replace(/%[^\n]*/g, '');
    if (at <= heading.end || between.trim() === '') return { kind: heading.name.replace(/\*$/, ''), from: lineOf(heading.at), to: line, line };
  }
  if (!env) return { kind: '', from: line, to: line, line };
  if (LISTS.test(env.name) && env.item !== null) {
    // the item: up to the next item of the same list or its end
    let depth = 0;
    let to = text.length;
    const re = /\\(begin|end)\s*\{([^{}\s]+)\}|\\item(?![A-Za-z])/g;
    re.lastIndex = at;
    for (let m = re.exec(text); m; m = re.exec(text)) {
      if (inComment(text, m.index)) continue;
      if (m[1] === 'begin') depth++;
      else if (m[1] === 'end') {
        if (depth === 0) {
          to = m.index;
          break;
        }
        depth--;
      } else if (depth === 0) {
        to = m.index;
        break;
      }
    }
    return { kind: 'item', from: lineOf(env.item), to: Math.max(line, lineOf(Math.max(env.item, to - 1))), line };
  }
  // the environment's end: its \end at the same depth
  let depth = 0;
  let end = text.length;
  const re = /\\(begin|end)\s*\{([^{}\s]+)\}/g;
  re.lastIndex = at;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m[2] !== env.name || inComment(text, m.index)) continue;
    if (m[1] === 'begin') depth++;
    else if (depth === 0) {
      end = m.index;
      break;
    } else depth--;
  }
  return { kind: env.name.replace(/\*$/, ''), from: lineOf(env.at), to: lineOf(Math.min(end, text.length - 1)), line };
}

/** The offset of `\label{key}` on 1-based line `line` of `text` (or anywhere, if not on it), or -1. */
export function labelOffset(text: string, key: string, line: number): number {
  const re = new RegExp(`\\\\label\\s*(?:\\[[^\\]]*\\])?\\s*\\{\\s*${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\}`, 'g');
  let first = -1;
  let current = 1;
  let counted = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (inComment(text, m.index)) continue;
    for (let k = text.indexOf('\n', counted); k >= 0 && k < m.index; k = text.indexOf('\n', k + 1)) {
      current++;
      counted = k + 1;
    }
    if (current === line) return m.index;
    if (first < 0) first = m.index;
  }
  return first;
}

// ---------------------------------------------------------------- the tooltip

/** What a hover shows: the target as typeset, a `.bib` entry as text, or one line saying why there is neither. */
export type ReferencePreview =
  | {
      kind: 'picture';
      /** The picture (a canvas), sized in CSS pixels by its own style. */
      image: HTMLElement;
      /** A line under it: what and where (`Equation (2) · page 3`). */
      caption: string;
      /** Taller than shown: its foot fades out. */
      cut?: boolean;
      /** Show the target in the preview (a click on the tooltip). */
      go(): void;
    }
  | { kind: 'entry'; head: string; title: string; detail: string }
  | { kind: 'message'; text: string };

export type ReferencePreviewSource = (ref: ReferenceAt) => Promise<ReferencePreview | null>;

/** The pane's answer to a hover over a reference. Without one, nothing is shown. */
export const referencePreviewSource = Facet.define<ReferencePreviewSource, ReferencePreviewSource | null>({ combine: (v) => v[0] ?? null });

/** On or off (`editor.referencePreviews`), for every open file (setup.ts). */
export const referencePreviewCompartment = new Compartment();

/** How long the pointer rests on a reference before its preview shows (ms). */
export const REFERENCE_HOVER_MS = 350;

function render(view: EditorView, p: ReferencePreview): HTMLElement {
  const doc = view.dom.ownerDocument;
  const el = (cls: string, text?: string): HTMLElement => {
    const e = doc.createElement('div');
    e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  };
  const dom = el('tf-ref-preview');
  dom.dataset['testid'] = 'ref-preview';
  dom.dataset['kind'] = p.kind;
  if (p.kind === 'picture') {
    const frame = el(p.cut ? 'tf-ref-preview-picture tf-ref-preview-cut' : 'tf-ref-preview-picture');
    frame.append(p.image);
    dom.append(frame, el('tf-ref-preview-caption', p.caption));
    // a click shows it in the preview (the help says so; a title would be a tooltip on the tooltip)
    dom.classList.add('tf-ref-preview-link');
    // the editor keeps the keyboard and its selection
    dom.addEventListener('mousedown', (ev) => ev.preventDefault());
    dom.addEventListener('click', (ev) => {
      ev.preventDefault();
      p.go();
      view.dispatch({ effects: closeHoverTooltips });
    });
  } else if (p.kind === 'entry') {
    dom.append(el('tf-ref-preview-head', p.head), el('tf-ref-preview-title', p.title));
    if (p.detail) dom.append(el('tf-ref-preview-detail', p.detail));
  } else dom.append(el('tf-ref-preview-message', p.text));
  return dom;
}

const theme = EditorView.theme({
  // the tooltip itself has the app's colours (setup.ts baseTheme, `.cm-tooltip`)
  '.tf-ref-preview': { padding: '6px', fontFamily: 'var(--ui, system-ui, sans-serif)', fontSize: '12px', lineHeight: '1.35', maxWidth: '600px' },
  '.tf-ref-preview-link': { cursor: 'pointer' },
  '.tf-ref-preview-picture': { borderRadius: '3px', overflow: 'hidden', lineHeight: '0' },
  '.tf-ref-preview-picture canvas': { display: 'block' },
  '.tf-ref-preview-cut': { maskImage: 'linear-gradient(to bottom, #000 80%, transparent)' },
  '.tf-ref-preview-caption': { color: 'var(--muted, #6b6b70)', fontSize: '11px', marginTop: '4px' },
  '.tf-ref-preview-head': { fontWeight: '600' },
  '.tf-ref-preview-title': { fontStyle: 'italic' },
  '.tf-ref-preview-detail, .tf-ref-preview-message': { color: 'var(--muted, #6b6b70)' },
});

/** A key pressed anywhere in the window takes the preview away (the text it showed may be changing). */
const closeOnKeys = ViewPlugin.define((view) => {
  const win = view.dom.ownerDocument.defaultView;
  const keydown = (): void => {
    if (hasHoverTooltips(view.state)) view.dispatch({ effects: closeHoverTooltips });
  };
  win?.addEventListener('keydown', keydown, true);
  return { destroy: () => win?.removeEventListener('keydown', keydown, true) };
});

/** Hover previews of references, on or off. */
export function referencePreviews(on: boolean): Extension {
  if (!on) return [];
  const hover = hoverTooltip(
    async (view, pos, side): Promise<Tooltip | null> => {
      const source = view.state.facet(referencePreviewSource);
      if (!source) return null;
      const ref = referenceAt(view.state.doc, side < 0 ? pos - 1 : pos);
      if (!ref) return null;
      const answer = await source(ref).catch(() => null);
      if (!answer) return null;
      return { pos: ref.spanFrom, end: ref.spanTo, above: false, create: (v) => ({ dom: render(v, answer) }) };
    },
    { hoverTime: REFERENCE_HOVER_MS, hideOnChange: true },
  );
  return [hover, theme, closeOnKeys];
}
