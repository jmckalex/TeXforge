/**
 * Formats and transformations (docs/18 §3.3): the `format` of `${1/regex/format/flags}`, as
 * TextMate and VS Code read it, with UltiSnips' conditionals.
 *
 *   `$1`, `${1}`                       a group of the match
 *   `${1:/upcase}` (`downcase`, `capitalize`, `camelcase`, `pascalcase`)
 *   `${1:+if}`, `${1:-else}`, `${1:else}`, `${1:?if:else}`
 *   `(?1:if:else)`                     UltiSnips' conditional
 *   `\u` `\l` the next character; `\U` `\L` until `\E`
 *   `\n` `\t` a line break, a tab; `\\` `\$` `\(` `\)` `\:` `\}` the character
 */

import type { Transform } from './body.ts';

type Case = 'upper' | 'lower' | null;

function caseOf(name: string, v: string): string {
  switch (name) {
    case 'upcase':
      return v.toUpperCase();
    case 'downcase':
      return v.toLowerCase();
    case 'capitalize':
      return v.charAt(0).toUpperCase() + v.slice(1);
    case 'camelcase': {
      const p = pascal(v);
      return p.charAt(0).toLowerCase() + p.slice(1);
    }
    case 'pascalcase':
      return pascal(v);
    default:
      return v;
  }
}

function pascal(v: string): string {
  return v
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join('');
}

/** Expand `format` for one match (`m[0]` the whole match, `m[n]` the groups). */
export function formatMatch(format: string, m: ReadonlyArray<string | undefined>): string {
  let out = '';
  let fold: Case = null;
  let once: Case = null;
  const emit = (s: string): void => {
    for (const ch of s) {
      let c = fold === 'upper' ? ch.toUpperCase() : fold === 'lower' ? ch.toLowerCase() : ch;
      if (once) {
        c = once === 'upper' ? c.toUpperCase() : c.toLowerCase();
        once = null;
      }
      out += c;
    }
  };
  const group = (n: number): string => m[n] ?? '';
  const f = format;
  let i = 0;
  while (i < f.length) {
    const c = f[i]!;
    if (c === '\\') {
      const d = f[i + 1];
      i += 2;
      if (d === undefined) {
        emit('\\');
        break;
      }
      if (d === 'u') once = 'upper';
      else if (d === 'l') once = 'lower';
      else if (d === 'U') fold = 'upper';
      else if (d === 'L') fold = 'lower';
      else if (d === 'E') fold = null;
      else if (d === 'n') emit('\n');
      else if (d === 't') emit('\t');
      else if ('\\$():}/?'.includes(d)) emit(d);
      else emit('\\' + d);
      continue;
    }
    if (c === '$') {
      const bare = /^\$(\d+)/.exec(f.slice(i));
      if (bare) {
        emit(group(Number(bare[1])));
        i += bare[0].length;
        continue;
      }
      if (f[i + 1] === '{') {
        const r = /^\$\{(\d+)(?:(:\/)(upcase|downcase|capitalize|camelcase|pascalcase)|(:\+|:\?|:-|:))?/.exec(f.slice(i));
        if (r) {
          const n = Number(r[1]);
          const k = i + r[0].length;
          if (r[2]) {
            if (f[k] === '}') {
              emit(caseOf(r[3]!, group(n)));
              i = k + 1;
              continue;
            }
          } else if (!r[4]) {
            if (f[k] === '}') {
              emit(group(n));
              i = k + 1;
              continue;
            }
          } else {
            // the rest up to the matching `}`: an if / else text, itself a format
            const parts = splitConditional(f, k, r[4] === ':?');
            if (parts) {
              const v = m[n];
              const has = v !== undefined && v !== '';
              if (r[4] === ':+') emit(has ? formatMatch(parts.texts[0]!, m) : '');
              else if (r[4] === ':?') emit(formatMatch(has ? parts.texts[0]! : (parts.texts[1] ?? ''), m));
              else emit(has ? v! : formatMatch(parts.texts[0]!, m));
              i = parts.end;
              continue;
            }
          }
        }
      }
      emit('$');
      i++;
      continue;
    }
    if (c === '(' && f[i + 1] === '?') {
      const r = /^\(\?(\d+):/.exec(f.slice(i));
      if (r) {
        const parts = splitUltiConditional(f, i + r[0].length);
        if (parts) {
          const v = m[Number(r[1])];
          const has = v !== undefined && v !== '';
          emit(formatMatch(has ? parts.yes : parts.no, m));
          i = parts.end;
          continue;
        }
      }
    }
    emit(c);
    i++;
  }
  return out;
}

/** `if:else}` (`:?`) or `text}`: the texts and the index after the `}`. Nested `${…}` are kept. */
function splitConditional(f: string, k: number, colon: boolean): { texts: string[]; end: number } | null {
  const texts: string[] = [];
  let cur = '';
  let depth = 0;
  for (let i = k; i < f.length; i++) {
    const c = f[i]!;
    if (c === '\\' && i + 1 < f.length) {
      cur += c + f[i + 1];
      i++;
      continue;
    }
    if (c === '{') depth++;
    if (c === '}') {
      if (depth === 0) {
        texts.push(cur);
        return { texts, end: i + 1 };
      }
      depth--;
    }
    if (colon && c === ':' && depth === 0 && texts.length === 0) {
      texts.push(cur);
      cur = '';
      continue;
    }
    cur += c;
  }
  return null;
}

/** UltiSnips' `(?1:yes:no)`: the two texts and the index after the `)`. */
function splitUltiConditional(f: string, k: number): { yes: string; no: string; end: number } | null {
  let yes = '';
  let cur = '';
  let inNo = false;
  let depth = 0;
  for (let i = k; i < f.length; i++) {
    const c = f[i]!;
    if (c === '\\' && i + 1 < f.length) {
      cur += c + f[i + 1];
      i++;
      continue;
    }
    if (c === '(') depth++;
    if (c === ')') {
      if (depth === 0) return inNo ? { yes, no: cur, end: i + 1 } : { yes: cur, no: '', end: i + 1 };
      depth--;
    }
    if (c === ':' && depth === 0 && !inNo) {
      yes = cur;
      cur = '';
      inNo = true;
      continue;
    }
    cur += c;
  }
  return null;
}

const cache = new Map<string, RegExp | null>();

function compile(t: Transform): RegExp | null {
  const flags = t.flags.replace(/[^gimsuy]/g, '');
  const key = `${flags}/${t.re}`;
  let re = cache.get(key);
  if (re === undefined) {
    try {
      re = new RegExp(t.re, flags);
    } catch {
      re = null;
    }
    if (cache.size > 500) cache.clear();
    cache.set(key, re);
  }
  if (re) re.lastIndex = 0;
  return re;
}

/**
 * Apply a transformation to `text`: each match (the first, or all with `g`) is replaced by the
 * format; text that does not match stays. A regular expression that cannot be read leaves the
 * text as it is.
 */
export function applyTransform(text: string, t: Transform): string {
  const re = compile(t);
  if (!re) return text;
  return text.replace(re, (...args: unknown[]) => {
    // replace's arguments: the match, the groups, the offset, the string (and named groups)
    const end = typeof args[args.length - 1] === 'object' ? args.length - 3 : args.length - 2;
    const m = args.slice(0, end) as Array<string | undefined>;
    return formatMatch(t.format, m);
  });
}
