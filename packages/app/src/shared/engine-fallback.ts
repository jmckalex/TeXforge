/**
 * After a run: did pdfTeX (pdfLaTeX, or LaTeX on the dvips route) stop because the document needs
 * LuaTeX or XeTeX? What the preamble scan cannot see (a package that loads fontspec only at
 * `\begin{document}`, a command that calls `\directlua` when used) shows in the run's messages.
 * When the engine was chosen automatically, the window then typesets the document once more with
 * the engine asked for (renderer/shell.ts `#checkRun`); never over an engine the user or the
 * document named.
 *
 * Only these messages count, each from a named source; nothing else is read as a request:
 *
 * - fontspec's fatal error: "The fontspec package requires either XeTeX or LuaTeX";
 * - luacode's, luatextra's and luatodonotes': "LuaTeX is required for this package";
 * - "This package requires LuaTeX" (pixelart) or "Lua(HB)(La)TeX" (luatexja);
 * - lua-ul's "LuaLaTeX required" and luacas' "Not running under LuaLaTeX";
 * - "XeLaTeX is required to compile this document" (bjfuthesis and the like);
 * - in the log: iftex's `\RequireLuaTeX`, `\RequireLuaHBTeX`, `\RequireXeTeX` and
 *   `\RequireTUTeX` ("LuaTeX is required to compile this document", in a box of asterisks);
 * - in the log: an undefined `\directlua` or `\latelua`, or an undefined XeTeX primitive
 *   (`\XeTeXinterchartoks`), at the end of the error's first line of context.
 */

import type { Diagnostic, DocumentEngine as EngineName } from '@texforge/protocol';
import type { EngineSource } from './api.ts';

/** What a run asked for: the engine, what asked for it (a package, `\directlua`), and its words. */
export interface RunNeed {
  engine: 'lualatex' | 'xelatex';
  found: string;
  said: string;
}

/** Engines and reasons the fallback may replace: pdfTeX's, chosen automatically. */
export function mayFallBack(engine: EngineName, source: EngineSource): boolean {
  return (engine === 'pdflatex' || engine === 'latex') && (source === 'default' || source === 'pstricks');
}

interface Named {
  re: RegExp;
  engine: RunNeed['engine'];
  /** Who asked, when the message itself does not say (`Package x Error`). */
  who?: string;
}

const MESSAGES: readonly Named[] = [
  { re: /The fontspec package requires either XeTeX or LuaTeX/, engine: 'lualatex', who: 'fontspec' },
  { re: /LuaTeX is required for this package/, engine: 'lualatex' },
  { re: /This package requires (?:LuaTeX|Lua\(HB\)\(La\)TeX)\b/, engine: 'lualatex' },
  { re: /^LuaLaTeX required\b/, engine: 'lualatex' },
  { re: /^Not running under LuaLaTeX\b/, engine: 'lualatex' },
  { re: /^XeLaTeX is required to compile this document\b/, engine: 'xelatex' },
];

/**
 * A message as one line: LaTeX's continuation prefixes (`(fontspec)   `) and line breaks out, and
 * its `Package x Error: ` or `Class x Error: ` head taken apart.
 */
function plain(message: string): { who: string | null; text: string } {
  const one = message.split(/\n\s*\n/)[0]!.replace(/\n\([A-Za-z0-9@._-]+\)\s*/g, ' ').replace(/\s+/g, ' ').trim();
  const m = /^(?:Fatal )?(?:Package|Class) ([A-Za-z0-9@._-]+) Error: (.*)$/.exec(one);
  return m ? { who: m[1]!, text: m[2]! } : { who: null, text: one };
}

/** The first sentence of a message, ending with its full stop. */
function sentence(text: string): string {
  const s = /^.*?[.!](?=\s|$)/.exec(text)?.[0] ?? text;
  return (s.length > 160 ? `${s.slice(0, 159)}…` : /[.!…]$/.test(s) ? s : `${s}.`);
}

/** The first error of the run that names an engine it needs, or null. */
export function runNeedOf(diagnostics: readonly Diagnostic[]): RunNeed | null {
  for (const d of diagnostics) {
    if (d.severity !== 'error') continue;
    const { who, text } = plain(d.message);
    for (const n of MESSAGES) {
      if (n.re.test(text)) return { engine: n.engine, found: n.who ?? who ?? 'a package', said: sentence(text) };
    }
  }
  return null;
}

const IFTEX = /^\s*\* (LuaTeX|LuaHBTeX|XeTeX|LuaTeX or XeTeX) is required to compile this document\.\s*$/m;
const UNDEFINED = /^! Undefined control sequence\.\n([^\n]*)$/gm;

/** An engine's log (the stopped run's, or the last one's): iftex's request, or an undefined primitive of LuaTeX or XeTeX. */
export function runNeedInLog(log: string): RunNeed | null {
  const iftex = IFTEX.exec(log);
  if (iftex) {
    const e = iftex[1]!;
    const engine = e === 'XeTeX' ? 'xelatex' : 'lualatex';
    const found = e === 'XeTeX' ? '\\RequireXeTeX' : e === 'LuaHBTeX' ? '\\RequireLuaHBTeX' : e === 'LuaTeX' ? '\\RequireLuaTeX' : '\\RequireTUTeX';
    return { engine, found, said: `${e} is required to compile this document.` };
  }
  let n = 0;
  for (const m of log.matchAll(UNDEFINED)) {
    if (++n > 20) break;
    // TeX's first line of context ends with the undefined control sequence
    const cs = /\\([A-Za-z]+)\s*$/.exec(m[1]!)?.[1];
    if (cs === 'directlua' || cs === 'latelua') return { engine: 'lualatex', found: `\\${cs}`, said: `Undefined control sequence \\${cs}.` };
    if (cs && /^XeTeX[a-z][a-zA-Z]*$/.test(cs)) return { engine: 'xelatex', found: `\\${cs}`, said: `Undefined control sequence \\${cs}.` };
  }
  return null;
}

/** The most of a file read for its preamble (main's engine choice reads as much, main-file.ts). */
const PREAMBLE_CHARS = 256 * 1024;

/** A line without its comment: from the first `%` not escaped by a backslash. */
function uncommented(line: string): string {
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '\\') i++;
    else if (line[i] === '%') return line.slice(0, i);
  }
  return line;
}

/**
 * A fingerprint of a document's preamble, what stands before `\begin{document}` (all of a file
 * without one, up to 256 KiB), its comments and spacing left out: a switch a run asked for is kept
 * for the next window only while this is the same (renderer/shell.ts `#afterRuns`), so that a
 * preamble changed since, which may no longer need the engine, is tried with the automatic choice
 * again. Commenting a line out changes it; a comment or a blank line added does not.
 */
export function preambleKey(text: string): string {
  const parts: string[] = [];
  for (const raw of text.slice(0, PREAMBLE_CHARS).split('\n')) {
    const line = uncommented(raw);
    const begin = /\\begin\s*\{document\}/.exec(line);
    parts.push(begin ? line.slice(0, begin.index) : line);
    if (begin) break;
  }
  const plain = parts.join(' ').replace(/\s+/g, ' ').trim();
  // cyrb53: 53 bits, enough to tell two preambles apart
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < plain.length; i++) {
    const c = plain.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, '0');
}
