/**
 * A small, tolerant HTML parser for clipboard HTML (docs/09 §7, "Formatted text as LaTeX"). The
 * clipboard is untrusted: its HTML is read here into a tree of plain objects, never into a DOM, so
 * that nothing in it can run, load or be drawn (no script, no image, no URL is ever touched), and
 * so that the same code runs in the window and in the tests.
 *
 * It follows HTML's parsing rules as far as the HTML word processors and browsers put on the
 * clipboard needs them: void elements; raw-text elements (`<style>` keeps its text, the others
 * are dropped whole); comments, and the "bogus comments" Word's downlevel-revealed conditionals
 * are (`<![if !supportLists]>` … `<![endif]>`), kept as comment nodes so that the reader can tell
 * what they enclose; end tags left out (`</p>`, `</li>`, `</td>` …) and the implied closing of a
 * paragraph by a block; character references. Namespaced names (`o:p`, `v:shape`, `m:oMath`) are
 * ordinary elements. Elements nest at most `MAX_DEPTH` deep: deeper ones add their content to the
 * deepest, so that no walk over the tree can overflow the stack.
 */

import { decodeEntities } from './table-read.ts';

export interface HElement {
  kind: 'element';
  /** Lower case, with its namespace prefix (`o:p`). The root is `#root`. */
  name: string;
  attrs: Map<string, string>;
  children: HNode[];
  parent: HElement | null;
  /** Where its start tag begins and its end (tag) ends in the source, for the reader's table HTML. */
  from: number;
  to: number;
}

export interface HText {
  kind: 'text';
  text: string;
}

export interface HComment {
  kind: 'comment';
  /** What the comment holds: `[if !supportLists]`, `[endif]`, `[if gte msEquation 12]>…<![endif]`. */
  data: string;
}

export type HNode = HElement | HText | HComment;

export const MAX_DEPTH = 200;

const VOID = new Set(['area', 'base', 'basefont', 'br', 'col', 'embed', 'frame', 'hr', 'img', 'input', 'keygen', 'link', 'meta', 'param', 'source', 'track', 'wbr', 'image']);
/** Elements whose content is text up to their end tag: `<style>` is kept (its class rules), the rest dropped. */
const RAW = new Set(['script', 'style', 'title', 'textarea', 'xmp', 'iframe', 'noembed', 'noframes', 'noscript', 'template', 'xml', 'plaintext']);
/** Start tags that close an open `<p>` (HTML's "close a p element" in button scope). */
const CLOSES_P = new Set([
  'address', 'article', 'aside', 'blockquote', 'center', 'details', 'dialog', 'dir', 'div', 'dl', 'dd', 'dt', 'fieldset', 'figcaption', 'figure', 'footer', 'form',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hgroup', 'hr', 'li', 'main', 'menu', 'nav', 'ol', 'p', 'pre', 'section', 'summary', 'table', 'ul',
]);
/** Elements a search for an open element to close does not look past. */
const SCOPE = new Set(['table', 'td', 'th', 'caption', 'button', 'object', 'marquee', 'applet', 'template', 'html']);
const HEADINGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6']);

/** A tag's attributes: quoted with `"` or `'`, unquoted (`class=MsoNormal`), or bare (`x:num`). */
export function parseAttrs(s: string): Map<string, string> {
  const out = new Map<string, string>();
  const re = /([^\s=/>"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"']+)))?/g;
  for (let m = re.exec(s); m !== null; m = re.exec(s)) {
    const key = m[1]!.toLowerCase();
    if (!out.has(key)) out.set(key, decodeEntities(m[2] ?? m[3] ?? m[4] ?? ''));
  }
  return out;
}

/** Parse clipboard HTML into an inert tree. */
export function parseHtml(src: string): HElement {
  const root: HElement = { kind: 'element', name: '#root', attrs: new Map(), children: [], parent: null, from: 0, to: src.length };
  const stack: HElement[] = [root];
  const top = (): HElement => stack[stack.length - 1]!;
  const append = (node: HNode): void => {
    const parent = top();
    const last = parent.children[parent.children.length - 1];
    if (node.kind === 'text' && last?.kind === 'text') last.text += node.text;
    else parent.children.push(node);
  };
  /** Close the elements from the innermost down to (and with) the one at `k`, ending them at `at`. */
  const closeTo = (k: number, at: number): void => {
    while (stack.length > k) {
      const el = stack.pop()!;
      el.to = at;
    }
  };
  /** The index of the innermost open element named one of `names`, not looking past `stop` (nor a scope boundary). */
  const openIndex = (names: ReadonlySet<string> | string, stop: ReadonlySet<string> = SCOPE): number => {
    for (let k = stack.length - 1; k > 0; k--) {
      const n = stack[k]!.name;
      if (typeof names === 'string' ? n === names : names.has(n)) return k;
      if (stop.has(n)) return -1;
    }
    return -1;
  };

  const lower = src.toLowerCase();
  const tagAt = /<(\/?)([A-Za-z][A-Za-z0-9:_.-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/y;
  const n = src.length;
  let i = 0;
  while (i < n) {
    const lt = src.indexOf('<', i);
    const end = lt < 0 ? n : lt;
    if (end > i) append({ kind: 'text', text: decodeEntities(src.slice(i, end)) });
    if (lt < 0) break;
    i = lt;
    if (src.startsWith('<!--', i)) {
      const close = src.indexOf('-->', i + 4);
      append({ kind: 'comment', data: src.slice(i + 4, close < 0 ? n : close) });
      i = close < 0 ? n : close + 3;
      continue;
    }
    if (src[i + 1] === '!' || src[i + 1] === '?') {
      // a doctype, a downlevel-revealed conditional (`<![if !vml]>`, `<![endif]>`), a processing instruction
      const close = src.indexOf('>', i);
      const body = src.slice(i + 2, close < 0 ? n : close);
      if (!/^doctype\b/i.test(body)) append({ kind: 'comment', data: body });
      i = close < 0 ? n : close + 1;
      continue;
    }
    tagAt.lastIndex = i;
    const m = tagAt.exec(src);
    if (!m) {
      append({ kind: 'text', text: '<' });
      i++;
      continue;
    }
    const start = i;
    i += m[0].length;
    const name = m[2]!.toLowerCase();
    if (m[1] === '/') {
      if (name === 'br') {
        append({ kind: 'element', name: 'br', attrs: new Map(), children: [], parent: top(), from: start, to: i });
        continue;
      }
      // an end tag closes the innermost open element of its name, if there is one
      const k = name === 'p' || name === 'li' || HEADINGS.has(name) || name === 'td' || name === 'th' || name === 'tr' ? openIndex(name) : openIndex(name, new Set());
      if (k > 0) closeTo(k, i);
      continue;
    }
    const attrs = parseAttrs(m[3]!);
    if (RAW.has(name)) {
      const close = lower.indexOf(`</${name}`, i);
      const bodyEnd = close < 0 ? n : close;
      const after = close < 0 ? n : (src.indexOf('>', close) + 1 || n);
      const el: HElement = { kind: 'element', name, attrs, children: [], parent: top(), from: start, to: after };
      if (name === 'style') el.children.push({ kind: 'text', text: src.slice(i, bodyEnd) });
      append(el);
      i = after;
      continue;
    }
    // what a start tag closes first
    if (CLOSES_P.has(name)) {
      const k = openIndex('p');
      if (k > 0) closeTo(k, start);
    }
    if (name === 'li') {
      const k = openIndex('li', new Set([...SCOPE, 'ul', 'ol', 'menu', 'dir']));
      if (k > 0) closeTo(k, start);
    } else if (name === 'dt' || name === 'dd') {
      const k = openIndex(new Set(['dt', 'dd']), new Set([...SCOPE, 'dl']));
      if (k > 0) closeTo(k, start);
    } else if (name === 'tr') {
      // the row open in this table, with its cells
      const k = openIndex('tr', new Set(['table', 'thead', 'tbody', 'tfoot']));
      if (k > 0) closeTo(k, start);
    } else if (name === 'td' || name === 'th') {
      const k = openIndex(new Set(['td', 'th']), new Set(['tr', 'table']));
      if (k > 0) closeTo(k, start);
    } else if (name === 'thead' || name === 'tbody' || name === 'tfoot') {
      const group = openIndex(new Set(['thead', 'tbody', 'tfoot']), new Set(['table']));
      const k = group > 0 ? group : openIndex('tr', new Set(['table']));
      if (k > 0) closeTo(k, start);
    } else if (HEADINGS.has(name) && HEADINGS.has(top().name)) {
      closeTo(stack.length - 1, start);
    } else if (name === 'a') {
      const k = openIndex('a');
      if (k > 0) closeTo(k, start);
    }
    const el: HElement = { kind: 'element', name, attrs, children: [], parent: top(), from: start, to: i };
    append(el);
    if (VOID.has(name) || /\/\s*$/.test(m[3]!)) continue;
    if (stack.length >= MAX_DEPTH) continue;
    stack.push(el);
  }
  closeTo(1, n);
  return root;
}

/** The element's text as it reads, without comments (block boundaries not marked). */
export function textOf(node: HNode): string {
  if (node.kind === 'text') return node.text;
  if (node.kind === 'comment') return '';
  if (node.name === 'style' || node.name === 'script') return '';
  let s = '';
  // iterative, so that no tree can overflow the stack
  const todo: HNode[] = [...node.children].reverse();
  while (todo.length > 0) {
    const x = todo.pop()!;
    if (x.kind === 'text') s += x.text;
    else if (x.kind === 'element' && x.name !== 'style' && x.name !== 'script') for (let k = x.children.length - 1; k >= 0; k--) todo.push(x.children[k]!);
  }
  return s;
}

/** Every element under `node` (itself included) for which `test` holds, in document order. */
export function findAll(node: HElement, test: (el: HElement) => boolean): HElement[] {
  const out: HElement[] = [];
  const todo: HElement[] = [node];
  while (todo.length > 0) {
    const el = todo.pop()!;
    if (test(el)) out.push(el);
    for (let k = el.children.length - 1; k >= 0; k--) {
      const c = el.children[k]!;
      if (c.kind === 'element') todo.push(c);
    }
  }
  return out;
}

/** Whether `inner` is `outer` or inside it. */
export function within(inner: HElement, outer: HElement): boolean {
  for (let e: HElement | null = inner; e; e = e.parent) if (e === outer) return true;
  return false;
}
