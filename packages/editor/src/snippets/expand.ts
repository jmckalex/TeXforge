/**
 * A body made into text and fields (docs/18 §3.3, §4). Pure: the editor side (snippets/editor.ts)
 * turns the result into a transaction with live fields.
 *
 * Each stop number has one primary occurrence (the first with a default, else the first) and
 * mirrors (the others), which show the same text and are edited with it. Stops come in Tab order
 * (1, 2, …), and `$0` last (the body's end when there is none).
 */

import { parseBody, type BodyNode, type Transform } from './body.ts';
import { applyTransform } from './format.ts';

export interface ExpandEnv {
  /** One indentation unit (for a tab in the body). */
  unit: string;
  /** The indentation of the line the snippet starts on (for each line after the first). */
  indent: string;
  /** A tab is a tab (`t`). */
  literalTabs?: boolean;
  /** The selection the snippet wraps ('' none). */
  visual?: string;
  /** With a selection and no `${VISUAL}` in the body, the selection fills stop 1 (Insert Snippet…). */
  visualIntoFirst?: boolean;
  /** The trigger's match (`\0`…`\9`). */
  captures?: ReadonlyArray<string | undefined> | null;
  /** Other variables (`FILENAME`, `CURRENT_YEAR` …): null for one with no value. */
  variable?: (name: string) => string | null;
  /** Results of the body's one-time code, in order of appearance (snippet text, fields allowed). */
  code?: ReadonlyArray<string>;
}

export interface ExpandedStop {
  n: number;
  /** The primary first, then the mirrors. Offsets in `text`. */
  ranges: Array<[number, number]>;
  choices: string[] | null;
}

export interface Expansion {
  text: string;
  /** Tab order: 1, 2, …, then 0. The last is where the cursor ends. */
  stops: ExpandedStop[];
  transforms: Array<{ n: number; range: [number, number]; transform: Transform }>;
  /** Live code: computed as the fields change. */
  live: Array<{ range: [number, number]; source: string; line: number }>;
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const pad = (n: number): string => String(n).padStart(2, '0');

/** The variables that need nothing of the document: dates, random values, comment marks. */
export function standardVariable(name: string, now = new Date()): string | null {
  switch (name) {
    case 'CURRENT_YEAR':
      return String(now.getFullYear());
    case 'CURRENT_YEAR_SHORT':
      return String(now.getFullYear()).slice(-2);
    case 'CURRENT_MONTH':
      return pad(now.getMonth() + 1);
    case 'CURRENT_MONTH_NAME':
      return MONTHS[now.getMonth()]!;
    case 'CURRENT_MONTH_NAME_SHORT':
      return MONTHS[now.getMonth()]!.slice(0, 3);
    case 'CURRENT_DATE':
      return pad(now.getDate());
    case 'CURRENT_DAY_NAME':
      return DAYS[now.getDay()]!;
    case 'CURRENT_DAY_NAME_SHORT':
      return DAYS[now.getDay()]!.slice(0, 3);
    case 'CURRENT_HOUR':
      return pad(now.getHours());
    case 'CURRENT_MINUTE':
      return pad(now.getMinutes());
    case 'CURRENT_SECOND':
      return pad(now.getSeconds());
    case 'CURRENT_SECONDS_UNIX':
      return String(Math.floor(now.getTime() / 1000));
    case 'CURRENT_TIMEZONE_OFFSET': {
      const o = -now.getTimezoneOffset();
      return `${o >= 0 ? '+' : '-'}${pad(Math.floor(Math.abs(o) / 60))}:${pad(Math.abs(o) % 60)}`;
    }
    case 'RANDOM':
      return String(Math.floor(Math.random() * 1e6)).padStart(6, '0');
    case 'RANDOM_HEX':
      return Math.floor(Math.random() * 0xffffff).toString(16).padStart(6, '0');
    case 'UUID':
      return typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : '00000000-0000-4000-8000-000000000000';
    case 'LINE_COMMENT':
      return '%';
    case 'BLOCK_COMMENT_START':
    case 'BLOCK_COMMENT_END':
      return '';
    default:
      return null;
  }
}

const SELECTION_NAMES = new Set(['VISUAL', 'SELECTION', 'TM_SELECTED_TEXT', 'SELECTED_TEXT']);

/** Does the body take the selection (`${VISUAL}` or `$TM_SELECTED_TEXT`)? */
export function usesSelection(nodes: readonly BodyNode[]): boolean {
  for (const n of nodes) {
    if (n.kind === 'variable' && SELECTION_NAMES.has(n.name)) return true;
    if (n.kind === 'stop' && n.children && usesSelection(n.children)) return true;
    if (n.kind === 'variable' && n.fallback && usesSelection(n.fallback)) return true;
  }
  return false;
}

/** Make the text and fields of a parsed body. */
export function expandBody(nodes: readonly BodyNode[], env: ExpandEnv): Expansion {
  const visual = env.visual ?? '';
  // code's results are bodies of their own (fields allowed, no further code): spliced in
  let codeIndex = 0;
  const spliceCode = (ns: readonly BodyNode[]): BodyNode[] => {
    const out: BodyNode[] = [];
    for (const n of ns) {
      if (n.kind === 'code' && !n.live) {
        const result = env.code?.[codeIndex++] ?? '';
        out.push(...parseBody(result, { code: false, captures: false }).nodes);
      } else if (n.kind === 'stop' && n.children) out.push({ ...n, children: spliceCode(n.children) });
      else if (n.kind === 'variable' && n.fallback) out.push({ ...n, fallback: spliceCode(n.fallback) });
      else out.push(n);
    }
    return out;
  };
  let body = spliceCode(nodes);
  if (env.visualIntoFirst && visual && !usesSelection(body)) body = fillFirst(body, visual);

  // the primary of each number
  const primary = new Map<number, BodyNode>();
  const visit = (ns: readonly BodyNode[]): void => {
    for (const n of ns) {
      if (n.kind === 'stop' || n.kind === 'choice') {
        const p = primary.get(n.n);
        const hasDefault = n.kind === 'choice' || n.children !== null;
        if (!p || (p.kind === 'stop' && p.children === null && hasDefault)) primary.set(n.n, n);
      }
      if (n.kind === 'stop' && n.children) visit(n.children);
      if (n.kind === 'variable' && n.fallback) visit(n.fallback);
    }
  };
  visit(body);

  const variable = (name: string): string | null => {
    if (SELECTION_NAMES.has(name)) return visual === '' ? null : visual;
    return env.variable?.(name) ?? standardVariable(name);
  };

  // the plain text of a primary's default (for its mirrors and transformations)
  const plainCache = new Map<number, string>();
  const plainOf = (n: number): string => {
    const cached = plainCache.get(n);
    if (cached !== undefined) return cached;
    plainCache.set(n, '');
    const p = primary.get(n);
    let t = '';
    if (p?.kind === 'choice') t = p.options[0] ?? '';
    else if (p?.kind === 'stop' && p.children) t = plainText(p.children);
    plainCache.set(n, t);
    return t;
  };
  const plainText = (ns: readonly BodyNode[]): string => {
    let t = '';
    for (const n of ns) {
      if (n.kind === 'text') t += n.text;
      else if (n.kind === 'stop') t += n.children && primary.get(n.n) === n ? plainText(n.children) : plainOf(n.n);
      else if (n.kind === 'choice') t += plainOf(n.n);
      else if (n.kind === 'transform') t += applyTransform(plainOf(n.n), n.transform);
      else if (n.kind === 'variable') {
        const v = variable(n.name);
        t += v === null ? (n.fallback ? plainText(n.fallback) : '') : n.transform ? applyTransform(v, n.transform) : v;
      } else if (n.kind === 'capture') t += env.captures?.[n.n] ?? '';
    }
    return t;
  };

  let text = '';
  const ranges = new Map<number, Array<[number, number]>>();
  const choices = new Map<number, string[]>();
  const transforms: Expansion['transforms'] = [];
  const live: Expansion['live'] = [];
  const addRange = (n: number, r: [number, number], isPrimary: boolean): void => {
    const list = ranges.get(n) ?? [];
    if (isPrimary) list.unshift(r);
    else list.push(r);
    ranges.set(n, list);
  };
  /** Text from the body: line breaks take the line's indentation, tabs the unit. */
  const emitBody = (s: string): void => {
    for (const ch of s) {
      if (ch === '\n') text += '\n' + env.indent;
      else if (ch === '\t' && !env.literalTabs) text += env.unit;
      else text += ch;
    }
  };
  /** Inserted text (a selection, a variable's value): its lines take the indentation where it goes. */
  const emitValue = (s: string): void => {
    if (!s.includes('\n')) {
      text += s;
      return;
    }
    const lineStart = text.lastIndexOf('\n') + 1;
    const fieldIndent = /^[ \t]*/.exec(text.slice(lineStart))![0];
    text += s.replace(/\n/g, '\n' + fieldIndent);
  };
  const render = (ns: readonly BodyNode[]): void => {
    for (const n of ns) {
      switch (n.kind) {
        case 'text':
          emitBody(n.text);
          break;
        case 'stop': {
          const from = text.length;
          const isPrimary = primary.get(n.n) === n;
          if (isPrimary && n.children) render(n.children);
          else emitValue(plainOf(n.n));
          addRange(n.n, [from, text.length], isPrimary);
          break;
        }
        case 'choice': {
          const from = text.length;
          const isPrimary = primary.get(n.n) === n;
          emitValue(plainOf(n.n));
          addRange(n.n, [from, text.length], isPrimary);
          if (isPrimary) choices.set(n.n, n.options);
          break;
        }
        case 'transform': {
          const from = text.length;
          emitValue(applyTransform(plainOf(n.n), n.transform));
          transforms.push({ n: n.n, range: [from, text.length], transform: n.transform });
          break;
        }
        case 'variable': {
          const v = variable(n.name);
          if (v === null) {
            if (n.fallback) render(n.fallback);
          } else emitValue(n.transform ? applyTransform(v, n.transform) : v);
          break;
        }
        case 'capture':
          emitValue(env.captures?.[n.n] ?? '');
          break;
        case 'code':
          // live code (one-time code was spliced in above): empty until computed
          live.push({ range: [text.length, text.length], source: n.source, line: n.line });
          break;
      }
    }
  };
  render(body);

  const numbers = [...ranges.keys()].filter((n) => n !== 0).sort((a, b) => a - b);
  const stops: ExpandedStop[] = numbers.map((n) => ({ n, ranges: ranges.get(n)!, choices: choices.get(n) ?? null }));
  // transformations of a number with no stop (a mirror of nothing) are plain text
  const kept = transforms.filter((t) => ranges.has(t.n));
  const zero = ranges.get(0);
  stops.push({ n: 0, ranges: zero ? [zero[0]!] : [[text.length, text.length]], choices: choices.get(0) ?? null });
  return { text, stops, transforms: kept, live };
}

/**
 * The body with the selection in place of its first stop (every occurrence of it), as Insert's
 * constructs wrap a selection: that stop is then not a Tab stop. Without stops, at the end.
 */
function fillFirst(nodes: BodyNode[], visual: string): BodyNode[] {
  let done = false;
  const target = (() => {
    let min = Infinity;
    const scan = (ns: readonly BodyNode[]): void => {
      for (const n of ns) {
        if ((n.kind === 'stop' || n.kind === 'choice') && n.n > 0) min = Math.min(min, n.n);
        if (n.kind === 'stop' && n.children) scan(n.children);
      }
    };
    scan(nodes);
    return min === Infinity ? 0 : min;
  })();
  const sel: BodyNode = { kind: 'variable', name: 'VISUAL', fallback: null, transform: null };
  const fill = (ns: readonly BodyNode[]): BodyNode[] =>
    ns.map((n): BodyNode => {
      if ((n.kind === 'stop' || n.kind === 'choice') && n.n === target && target > 0) {
        done = true;
        return sel;
      }
      if (n.kind === 'stop' && n.children) return { ...n, children: fill(n.children) };
      return n;
    });
  const out = fill(nodes);
  return done ? out : [...out, sel];
}
