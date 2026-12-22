/**
 * Package names in the source, for their documentation (docs/09 §7 "Package documentation"):
 * Help → Documentation for Package at Cursor asks for the name under the cursor, and a right click
 * on one offers its documentation (context-menu.ts: the shell asks main, which shows the native
 * menu; the editor only finds the name).
 *
 * The commands read: `\usepackage[options]{a,b}[date]`, `\RequirePackage`, `\documentclass`,
 * `\LoadClass`, their `WithOptions` forms, and `\PassOptionsToPackage{options}{a,b}` (and
 * `…ToClass`), whose second group holds the names. In a list, the name the position is on; on the
 * command itself, its name when it has only one.
 */

import type { EditorState } from '@codemirror/state';

import { closeOf, isLetter, keysOf } from './key-sites.ts';

/** Commands that name packages or classes, and which of their brace groups holds the names. */
const NAMING: ReadonlyMap<string, number> = new Map([
  ['usepackage', 0],
  ['RequirePackage', 0],
  ['RequirePackageWithOptions', 0],
  ['documentclass', 0],
  ['LoadClass', 0],
  ['LoadClassWithOptions', 0],
  ['PassOptionsToPackage', 1],
  ['PassOptionsToClass', 1],
]);

/** A name as a package or class can be called (no paths, no macros). */
const NAME = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,99}$/;
/** How far back the command may start, and how many backslashes are looked at on the way. */
const REACH = 1500;
const TRIES = 6;

export interface PackageAt {
  name: string;
  /** A class's command (`\documentclass`, `\LoadClass`, `\PassOptionsToClass`): its file is `name.cls`, else `name.sty`. */
  class: boolean;
  /** Every name the command gives, in order. */
  names: string[];
  from: number;
  to: number;
}

/** The package (or class) name at `pos` in `text`, with the command's other names; null if `pos` is in no such command. */
export function packageAt(text: string, pos: number): PackageAt | null {
  let s = text.lastIndexOf('\\', Math.min(pos, text.length - 1));
  const floor = Math.max(0, pos - REACH);
  for (let tries = 0; s >= floor && tries < TRIES; tries++, s = s > 0 ? text.lastIndexOf('\\', s - 1) : -1) {
    const found = parseAt(text, s, pos);
    if (found !== undefined) return found;
  }
  return null;
}

/** At the backslash `s`: the answer if `s` starts a naming command around `pos` (null: around it, but on no name), undefined if not. */
function parseAt(text: string, s: number, pos: number): PackageAt | null | undefined {
  let i = s + 1;
  while (i < text.length && isLetter(text.charCodeAt(i))) i++;
  const command = text.slice(s + 1, i);
  const group = NAMING.get(command);
  if (group === undefined) return undefined;
  const limit = Math.min(text.length, pos + REACH);
  const braces: Array<[number, number]> = [];
  let end = i;
  for (;;) {
    let k = end;
    while (k < limit && (text[k] === ' ' || text[k] === '\t' || (text[k] === '\n' && text[k + 1] !== '\n'))) k++;
    const c = text[k];
    if (c !== '[' && c !== '{') break;
    const e = closeOf(text, k, limit);
    if (e < 0) {
      if (braces.length > group) break;
      return undefined;
    }
    end = e;
    if (c !== '{') continue;
    braces.push([k, e]);
    if (braces.length <= group) continue;
    // the names' group, then perhaps a date (`\usepackage{x}[2020/01/01]`), end the command
    let d = end;
    while (d < limit && (text[d] === ' ' || text[d] === '\t')) d++;
    if (text[d] === '[') {
      const de = closeOf(text, d, limit);
      if (de > 0) end = de;
    }
    break;
  }
  const names = braces[group];
  if (!names || pos < s || pos > end) return undefined;
  const keys = keysOf(text, names).filter((k) => NAME.test(k.key));
  if (keys.length === 0) return null;
  const on = keys.find((k) => pos >= k.from && pos <= k.to);
  const pick = on ?? (keys.length === 1 ? keys[0]! : null);
  return pick ? { name: pick.key, class: /Class$|^documentclass$|^LoadClassWithOptions$/.test(command), names: keys.map((k) => k.key), from: pick.from, to: pick.to } : null;
}

/** The package name at a position of the editor's document (a window of text around it is read). */
export function packageAtPos(state: EditorState, pos: number): PackageAt | null {
  const from = Math.max(0, pos - REACH - 200);
  const to = Math.min(state.doc.length, pos + REACH + 200);
  const found = packageAt(state.sliceDoc(from, to), pos - from);
  return found ? { ...found, from: found.from + from, to: found.to + from } : null;
}
