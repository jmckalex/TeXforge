/**
 * A minimal, bounded XML tokenizer for the parts of an xlsx file (docs/25 §4, §9): elements with
 * their attributes, end tags and text, given to callbacks by local name (the prefix dropped), in
 * one forward pass by a hand-written scanner, so the time is linear in the text.
 *
 * - A DTD is refused outright (`<!DOCTYPE`, `<!ENTITY` and any other `<!` declaration but comments
 *   and CDATA): no entity is ever defined, so none can expand.
 * - Only the five predefined entities and numeric character references are decoded; any other
 *   `&name;` is an error, as XML without a DTD makes it.
 * - Limits on the text's length, the nesting depth and the attributes of one element; the
 *   deadline is checked every few thousand tokens.
 * - Attributes are kept in a Map (never in a plain object, whose `__proto__` a file could name).
 * - Errors are values.
 */
import type { Deadline, IoResult } from './data.ts';
import { done, fail } from './data.ts';

export interface XmlLimits {
  /** Characters of the text. */
  maxLength: number;
  maxDepth: number;
  maxAttributes: number;
}

export const DEFAULT_XML_LIMITS: Readonly<XmlLimits> = { maxLength: 32 * 1024 * 1024, maxDepth: 256, maxAttributes: 256 };

export interface XmlHandler {
  /** An element begins: its local name and attributes by local name. `empty` for `<x/>` (no `close` follows). */
  open?(name: string, attrs: ReadonlyMap<string, string>, empty: boolean): void;
  close?(name: string): void;
  /** Character data, entities decoded (CDATA as it stands). */
  text?(text: string): void;
}

export interface XmlOptions {
  limits?: Partial<XmlLimits>;
  deadline?: Deadline;
}

class XmlError extends Error {}

/** Thrown by a handler to stop the reading with its message (a limit of the caller's own). */
export class XmlAbort extends Error {}

const localName = (q: string): string => {
  const k = q.lastIndexOf(':');
  return k < 0 ? q : q.slice(k + 1);
};

const isSpace = (c: number): boolean => c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d;
/** Characters that end a name. */
const endsName = (c: number): boolean => isSpace(c) || c === 0x2f || c === 0x3e || c === 0x3d || c === 0x3c || c === 0x22 || c === 0x27;

/** Text with the predefined entities and character references decoded; another reference is an error. */
export function decodeXmlText(s: string): string {
  if (s.indexOf('&') < 0) return s;
  let out = '';
  let i = 0;
  for (;;) {
    const amp = s.indexOf('&', i);
    if (amp < 0) return out + s.slice(i);
    out += s.slice(i, amp);
    const semi = s.indexOf(';', amp + 1);
    if (semi < 0 || semi - amp > 12) throw new XmlError('an "&" that begins no reference');
    const name = s.slice(amp + 1, semi);
    if (name === 'amp') out += '&';
    else if (name === 'lt') out += '<';
    else if (name === 'gt') out += '>';
    else if (name === 'quot') out += '"';
    else if (name === 'apos') out += "'";
    else if (/^#[0-9]{1,8}$/.test(name) || /^#x[0-9a-fA-F]{1,6}$/.test(name)) {
      const code = name[1] === 'x' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      if (!(code === 0x9 || code === 0xa || code === 0xd || (code >= 0x20 && code <= 0xd7ff) || (code >= 0xe000 && code <= 0xfffd) || (code >= 0x10000 && code <= 0x10ffff))) {
        throw new XmlError('a character reference to a character XML forbids');
      }
      out += String.fromCodePoint(code);
    } else throw new XmlError(`an undefined entity &${name.slice(0, 20)}; (no DTD is read)`);
    i = semi + 1;
  }
}

/** Read XML text, calling the handler for each element, end tag and run of text. */
export function scanXml(text: string, h: XmlHandler, o: XmlOptions = {}): IoResult<null> {
  const lim: XmlLimits = { ...DEFAULT_XML_LIMITS, ...o.limits };
  if (text.length > lim.maxLength) return fail(`an XML part longer than ${lim.maxLength} characters`);
  try {
    scan(text, h, lim, o.deadline);
    return done(null);
  } catch (e) {
    if (e instanceof XmlAbort) return fail(e.message);
    return fail(e instanceof XmlError ? `not well-formed XML: ${e.message}` : 'XML that could not be read');
  }
}

function scan(s: string, h: XmlHandler, lim: XmlLimits, dl: Deadline | undefined): void {
  const n = s.length;
  const stack: string[] = [];
  let i = s.charCodeAt(0) === 0xfeff ? 1 : 0;
  let tokens = 0;
  while (i < n) {
    if ((++tokens & 4095) === 0 && dl?.over()) throw new XmlError('it took too long to read');
    const lt = s.indexOf('<', i);
    const stop = lt < 0 ? n : lt;
    if (stop > i) {
      const t = s.slice(i, stop);
      if (stack.length > 0) h.text?.(decodeXmlText(t));
      else if (!/^[ \t\r\n]*$/.test(t)) throw new XmlError('text outside the root element');
    }
    if (lt < 0) break;
    i = lt;
    const c1 = s.charCodeAt(i + 1);
    if (c1 === 0x3f) {
      // a processing instruction or the XML declaration
      const close = s.indexOf('?>', i + 2);
      if (close < 0) throw new XmlError('an unclosed processing instruction');
      i = close + 2;
      continue;
    }
    if (c1 === 0x21) {
      if (s.startsWith('<!--', i)) {
        const close = s.indexOf('-->', i + 4);
        if (close < 0) throw new XmlError('an unclosed comment');
        i = close + 3;
        continue;
      }
      if (s.startsWith('<![CDATA[', i)) {
        const close = s.indexOf(']]>', i + 9);
        if (close < 0) throw new XmlError('an unclosed CDATA section');
        if (stack.length === 0) throw new XmlError('CDATA outside the root element');
        h.text?.(s.slice(i + 9, close));
        i = close + 3;
        continue;
      }
      throw new XmlError('a DTD or declaration (<!DOCTYPE, <!ENTITY…), which is refused');
    }
    if (c1 === 0x2f) {
      // an end tag
      let j = i + 2;
      while (j < n && !endsName(s.charCodeAt(j))) j++;
      const q = s.slice(i + 2, j);
      while (j < n && isSpace(s.charCodeAt(j))) j++;
      if (s.charCodeAt(j) !== 0x3e) throw new XmlError('an unclosed end tag');
      const top = stack.pop();
      if (top !== q) throw new XmlError(`</${q.slice(0, 40)}> does not close <${(top ?? '').slice(0, 40)}>`);
      h.close?.(localName(q));
      i = j + 1;
      continue;
    }
    // a start tag
    let j = i + 1;
    while (j < n && !endsName(s.charCodeAt(j))) j++;
    const q = s.slice(i + 1, j);
    if (q === '') throw new XmlError('a "<" that begins no tag');
    const attrs = new Map<string, string>();
    let count = 0;
    for (;;) {
      const before = j;
      while (j < n && isSpace(s.charCodeAt(j))) j++;
      const c = s.charCodeAt(j);
      if (j >= n) throw new XmlError('an unclosed tag');
      if (c === 0x3e || (c === 0x2f && s.charCodeAt(j + 1) === 0x3e)) break;
      if (j === before) throw new XmlError('attributes not separated by blanks');
      const a0 = j;
      while (j < n && !endsName(s.charCodeAt(j))) j++;
      const an = s.slice(a0, j);
      if (an === '') throw new XmlError('an attribute without a name');
      while (j < n && isSpace(s.charCodeAt(j))) j++;
      if (s.charCodeAt(j) !== 0x3d) throw new XmlError('an attribute without a value');
      j++;
      while (j < n && isSpace(s.charCodeAt(j))) j++;
      const quote = s.charCodeAt(j);
      if (quote !== 0x22 && quote !== 0x27) throw new XmlError('an attribute value without quotes');
      const close = s.indexOf(quote === 0x22 ? '"' : "'", j + 1);
      if (close < 0) throw new XmlError('an unclosed attribute value');
      const raw = s.slice(j + 1, close);
      if (raw.indexOf('<') >= 0) throw new XmlError('a "<" in an attribute value');
      if (++count > lim.maxAttributes) throw new XmlError(`an element with more than ${lim.maxAttributes} attributes`);
      const ln = localName(an);
      // xmlns declarations are not attributes of the document's data
      if (an !== 'xmlns' && !an.startsWith('xmlns:') && !attrs.has(ln)) attrs.set(ln, decodeXmlText(raw));
      j = close + 1;
    }
    const empty = s.charCodeAt(j) === 0x2f;
    i = j + (empty ? 2 : 1);
    if (!empty) {
      stack.push(q);
      if (stack.length > lim.maxDepth) throw new XmlError(`elements nested more than ${lim.maxDepth} deep`);
    }
    h.open?.(localName(q), attrs, empty);
  }
  if (stack.length > 0) throw new XmlError(`<${stack[stack.length - 1]!.slice(0, 40)}> is never closed`);
}

/** XML bytes as text: UTF-8 (with or without its byte order mark), or UTF-16 by its mark. */
export function xmlBytesToText(b: Uint8Array): string {
  if (b.length >= 2 && b[0] === 0xff && b[1] === 0xfe) return new TextDecoder('utf-16le').decode(b.subarray(2));
  if (b.length >= 2 && b[0] === 0xfe && b[1] === 0xff) return new TextDecoder('utf-16be').decode(b.subarray(2));
  return new TextDecoder('utf-8').decode(b);
}
