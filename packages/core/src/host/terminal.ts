/**
 * The engine's terminal, kept per timeline (docs/03 "Logs"), and what it says when a run stops
 * (docs/03 "When the engine stops").
 *
 * Emscripten hands the terminal over a line at a time: the bytes of a line not yet ended wait
 * outside linear memory, so the engine keeps them in its host state (`EngineHostState.terminal`),
 * which a checkpoint holds and `setHostState` puts back: the transcript after a rollback is the
 * one a run without it prints. A mark here is only the count of lines ended. A timeline brought
 * back by `restore` (a kept rerun's) has its own unfinished bytes, which the engine, having run
 * another timeline since, does not hold: the transcript keeps them until the engine is made to
 * match the timeline again (a checkpoint restored, or the run's own memory put back).
 * An engine whose host state has no terminal (a test's fake) has no unfinished line here.
 */
import type { ContextLevel, EngineInstance } from '@texforge/protocol';

/** Lines kept from the start of a run, and from its end; the rest is left out. */
const HEAD_LINES = 2_000;
const TAIL_LINES = 20_000;

/** Where a transcript stood: the lines ended (the engine's host state has the line begun). */
export interface TranscriptMark {
  readonly lines: number;
}

/** The bytes of the lines the engine has begun and not ended (stdout, stderr), or null. */
function begun(engine: EngineInstance | null): number[][] | null {
  return engine?.hostState().terminal ?? null;
}

/** What `Transcript.save` records (opaque). */
export interface TranscriptSave {
  readonly head: string[];
  readonly tail: string[];
  readonly tailStart: number;
  readonly count: number;
  readonly pending: number[][] | null;
}

export class Transcript {
  #head: string[] = [];
  #tail: string[] = [];
  /** Absolute index of `#tail[0]`. */
  #tailStart = 0;
  #count = 0;
  /** The lines begun of a timeline brought back by `restore`, until a checkpoint is restored. */
  #kept: number[][] | null = null;

  /** Lines ended so far in this timeline. */
  get count(): number {
    return this.#count;
  }

  reset(): void {
    this.#head = [];
    this.#tail = [];
    this.#tailStart = 0;
    this.#count = 0;
    this.#kept = null;
  }

  push(line: string): void {
    if (this.#head.length < HEAD_LINES) this.#head.push(line);
    else {
      if (this.#tail.length === 0) this.#tailStart = this.#count;
      this.#tail.push(line);
      if (this.#tail.length > TAIL_LINES * 1.25) {
        const drop = this.#tail.length - TAIL_LINES;
        this.#tail.splice(0, drop);
        this.#tailStart += drop;
      }
    }
    this.#count++;
  }

  mark(): TranscriptMark {
    return { lines: this.#count };
  }

  /** Everything held now, for `restore` after a run on another timeline. */
  save(engine: EngineInstance | null): TranscriptSave {
    const p = this.#kept ?? begun(engine);
    return { head: this.#head.slice(), tail: this.#tail.slice(), tailStart: this.#tailStart, count: this.#count, pending: p ? p.map((x) => x.slice()) : null };
  }

  /** Back to a timeline `save` kept: its lines, and its line begun until the engine matches it. */
  restore(s: TranscriptSave): void {
    this.#head = s.head.slice();
    this.#tail = s.tail.slice();
    this.#tailStart = s.tailStart;
    this.#count = s.count;
    this.#kept = s.pending ? s.pending.map((x) => x.slice()) : [];
  }

  /**
   * Back to `m`, with the engine restored to the same checkpoint (its host state holds the line
   * begun then): later lines go.
   */
  truncate(m: TranscriptMark): void {
    if (m.lines < this.#count) {
      if (m.lines <= HEAD_LINES) {
        this.#head.length = Math.min(this.#head.length, m.lines);
        this.#tail = [];
        this.#tailStart = m.lines;
      } else {
        const keep = Math.max(0, m.lines - this.#tailStart);
        this.#tail.length = Math.min(this.#tail.length, keep);
        if (this.#tail.length === 0) this.#tailStart = m.lines;
      }
      this.#count = m.lines;
    }
    this.#kept = null;
  }

  /**
   * The engine's memory and host state were put back as the run of the timeline brought back by
   * `restore` left them (`EngineHost.restoreMemory`): the engine holds the line begun again, and
   * an unfinished run goes on writing it.
   */
  engineRestored(): void {
    this.#kept = null;
  }

  /** The line begun and not ended, if any (what a stopped engine never ended). */
  pending(engine: EngineInstance | null): string {
    const t = this.#kept ?? begun(engine);
    if (!t) return '';
    return t
      .map((x) => new TextDecoder().decode(new Uint8Array(x)))
      .filter((s) => s !== '')
      .join('\n');
  }

  /** The last `n` lines, with the line begun at the end. */
  last(n: number, engine: EngineInstance | null): string[] {
    const all = this.#tail.length > 0 ? this.#tail : this.#head;
    const lines = all.slice(Math.max(0, all.length - n));
    if (this.#tail.length > 0 && lines.length < n) lines.unshift(...this.#head.slice(Math.max(0, this.#head.length - (n - lines.length))));
    const p = this.pending(engine);
    if (p !== '') {
      lines.push(p);
      if (lines.length > n) lines.shift();
    }
    return lines;
  }

  /**
   * At most `n` lines from line `start` (0-based, counting every line ended in this timeline),
   * with the line begun at the end; nothing when those lines were left out.
   */
  from(start: number, n: number, engine: EngineInstance | null): string[] {
    if (start < 0 || start > this.#count) return [];
    let lines: string[];
    if (start < this.#head.length) lines = this.#head.slice(start, start + n);
    else if (start >= this.#tailStart && this.#tail.length > 0) lines = this.#tail.slice(start - this.#tailStart, start - this.#tailStart + n);
    else if (start === this.#count) lines = [];
    else return [];
    if (lines.length < n && start < this.#head.length && this.#tail.length > 0 && this.#tailStart === this.#head.length) {
      lines.push(...this.#tail.slice(0, n - lines.length));
    }
    const p = this.pending(engine);
    if (p !== '' && lines.length < n && start + lines.length === this.#count) lines.push(p);
    return lines;
  }

  /** The whole transcript as text: its start, a line saying how many were left out, its end. */
  text(engine: EngineInstance | null): string {
    const parts = [...this.#head];
    const gap = this.#tailStart - this.#head.length;
    if (this.#tail.length > 0 && gap > 0) parts.push(`[TeXforge: ${gap} lines left out]`);
    parts.push(...this.#tail);
    const p = this.pending(engine);
    if (p !== '') parts.push(p);
    return parts.length > 0 ? parts.join('\n') + '\n' : '';
  }
}

// ------------------------------------------------------------------ an error's context

/** Lines read after an error's message for its context, at most. */
export const CONTEXT_LINES = 40;

/**
 * TeX's context of an error (show_context), from the lines the terminal shows from the error's
 * message on: each level is two lines, the first ending where TeX stood and the second starting
 * with as many spaces as the first is long. Innermost level first, ending with the file's line
 * (`l.N`); empty when none is shown (`\batchmode` prints nothing on the terminal).
 */
export function errorContextOf(lines: readonly string[]): ContextLevel[] {
  const out: ContextLevel[] = [];
  for (let i = 0; i + 1 < lines.length; i++) {
    const a = lines[i]!;
    const b = lines[i + 1]!;
    const pair = a.trim() !== '' && b.length >= a.length && b.slice(0, a.length).trim() === '' && !a.startsWith('!');
    if (!pair) {
      if (out.length > 0) break;
      continue;
    }
    out.push({ ...levelOf(a), after: b.slice(a.length) });
    i++;
    if (out.at(-1)!.where.startsWith('l.')) break;
  }
  return out;
}

/** The level's name and what was read of it, from the first of its two lines. */
function levelOf(a: string): { where: string; before: string } {
  let m = /^(l\.\d+) (.*)$/s.exec(a);
  if (m) return { where: m[1]!, before: m[2]! };
  m = /^(<[^<>]*>) ?(.*)$/s.exec(a);
  if (m) return { where: m[1]!, before: m[2]! };
  if (a.trim() === '...') return { where: '...', before: '' };
  if (a.startsWith('\\')) {
    const arrow = a.indexOf('->');
    if (arrow > 0) return { where: a.slice(0, arrow + 2), before: a.slice(arrow + 2) };
    m = /^(\\(?:[A-Za-z@]+|.)) ?(.*)$/s.exec(a);
    if (m) return { where: m[1]!, before: m[2]! };
  }
  return { where: '', before: a };
}

// ------------------------------------------------------------------ why a run stopped

/** The engine's name for messages. */
export function engineName(kind: 'pdftex' | 'luatex' | 'xetex' | 'luametatex'): string {
  return kind === 'luatex' ? 'LuaTeX' : kind === 'xetex' ? 'XeTeX' : kind === 'luametatex' ? 'ConTeXt' : 'pdfTeX';
}

/**
 * LuaTeX's fatal errors (`normal_error`: "error:  (file x.jpg) (readjpg): message") in the form
 * the other messages have: "x.jpg: message (readjpg)". Other text is returned as it is.
 */
export function cleanLuatexError(message: string): string {
  const m = /^error:\s*(?:\(file (.+?)\)\s*)?(?:\(([^()]*)\))?\s*:\s*(.*)$/s.exec(message);
  if (!m) return message;
  const [, file, where, text] = m;
  const body = text!.trim() || 'fatal error';
  return `${file && !body.includes(file) ? `${file}: ` : ''}${body}${where ? ` (${where})` : ''}`;
}

/**
 * The reason in the engine's own words, from the end of the terminal: pdfTeX's
 * `!pdfTeX error: <program> (file <f>): <text>` (pdftex_fail, always fatal) or LuaTeX's
 * `! error: …`, without the program path. Null when the terminal shows none: an earlier TeX
 * error is not taken for the reason (TeX's own fatal errors come through the error hook).
 */
export function reasonFromTerminal(lines: readonly string[]): { message: string; line: string } | null {
  for (let i = lines.length - 1; i >= Math.max(0, lines.length - 40); i--) {
    const l = lines[i]!;
    // A rollback can leave the start of a line from another timeline: the marker is searched
    // for, not expected at the start (Transcript restores those bytes, so this is a safeguard).
    const k = l.indexOf('!pdfTeX error: ');
    if (k >= 0) {
      const m = /^!pdfTeX error: \S+(?: \(file (.+?)\))?: (.*)$/.exec(l.slice(k));
      if (m) {
        const [, file, text] = m;
        return { message: file && !text!.includes(file) ? `${file}: ${text}` : text!, line: l.slice(k) };
      }
    }
    // LuaTeX's fatal errors (its error hook reports them too; this is for a run without).
    const j = l.indexOf('! error: ');
    if (j >= 0) return { message: cleanLuatexError(l.slice(j + 2)), line: l.slice(j) };
  }
  return null;
}

/**
 * What a run that stopped reading from the terminal was asking for (TeX's fatal error "***
 * (cannot \read from terminal in nonstop modes)"), from the last lines it printed before:
 * - LaTeX's missing-file prompt (`\@missingfileerror`): "! LaTeX Error: File `x.sty' not found.";
 * - iftex's `\RequireLuaTeX` and its kin, which print "* LuaTeX is required to compile this
 *   document." in a box of asterisks and then read from the terminal on purpose, to stop the run.
 * Null when neither shows: nothing is guessed (a document may read from the terminal itself).
 */
export type TerminalRead = { missing: string } | { engine: string };

export function terminalReadOf(lines: readonly string[]): TerminalRead | null {
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i]!;
    const f = /^! LaTeX Error: File `(.+?)' not found\./.exec(l);
    if (f) return { missing: f[1]! };
    const e = /^\s*\* (\S.*?) is required to compile this document\.\s*$/.exec(l);
    if (e) return { engine: e[1]! };
  }
  return null;
}

/** iftex's commands, by the engine name its box prints (iftex.sty, `\IFTEX@Require`). */
const IFTEX_REQUIRE: Readonly<Record<string, string>> = {
  LuaTeX: '\\RequireLuaTeX',
  LuaHBTeX: '\\RequireLuaHBTeX',
  XeTeX: '\\RequireXeTeX',
  'LuaTeX or XeTeX': '\\RequireTUTeX',
  pdfTeX: '\\RequirePDFTeX',
  eTeX: '\\RequireeTeX',
  pTeX: '\\RequirepTeX',
  upTeX: '\\RequireupTeX',
  'pTeX-ng': '\\RequirepTeXng',
  VTeX: '\\RequireVTeX',
  Aleph: '\\RequireAlephTeX',
  LuaMetaTeX: '\\RequireLuaMetaTeX',
};

/** The TeXforge engines that are what iftex asks for: for a LaTeX document, then for plain TeX. */
const ENGINES_FOR: Readonly<Record<string, readonly [string, string]>> = {
  LuaTeX: ['LuaLaTeX', 'LuaTeX'],
  XeTeX: ['XeLaTeX', 'XeTeX'],
  'LuaTeX or XeTeX': ['LuaLaTeX or XeLaTeX', 'LuaTeX or XeTeX'],
  pdfTeX: ['pdfLaTeX', 'pdfTeX'],
  eTeX: ['pdfLaTeX', 'pdfTeX'],
};

/**
 * The words for a run stopped by iftex's `\Require…` (`what`: the engine its box names): the
 * document needs another engine, and which of TeXforge's is it. `ran`: the engine of this run
 * (`engineName`); `latex`: whether the document is a LaTeX one (LuaLaTeX rather than LuaTeX).
 */
export function engineNeedWords(what: string, ran: string, latex: boolean): { message: string; help: string } {
  const macro = IFTEX_REQUIRE[what];
  const message = `${what} is required to compile this document${macro ? ` (iftex's ${macro})` : ''}`;
  const asks = macro ? `asks for ${what} with iftex's ${macro}` : `says that ${what} is required`;
  let then: string;
  const use = ENGINES_FOR[what];
  if (use) then = `Typeset it with ${use[latex ? 0 : 1]}.`;
  else if (what === 'LuaHBTeX') {
    then = "It needs LuaTeX with HarfBuzz (LuaHBTeX), which TeXforge does not have yet: its LuaLaTeX has no HarfBuzz, so this document cannot be typeset in TeXforge.";
  } else then = `TeXforge has no ${what}, so this document cannot be typeset in TeXforge.`;
  return { message, help: `The document, or a package it loads, ${asks}, and stops under any other engine; this run used ${ran}. No file is missing. ${then}` };
}

/**
 * The program a run asked to read from with `\input|"command"` (a pipe), when TeX stopped
 * because it could not (its fatal error "*** (job aborted, file error in nonstop mode)" after
 * "! I can't find file `"|command"'."): TeXforge's engines open no pipes. From the last lines
 * the terminal showed; `l3backend`: whether expl3's XeTeX driver was the file being read. Null
 * when the file TeX could not find was an ordinary one.
 */
export interface PipeInput {
  command: string;
  l3backend: boolean;
}

export function pipeInputOf(lines: readonly string[]): PipeInput | null {
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i]!;
    if (!l.startsWith("! I can't find file `")) continue;
    const m = /^! I can't find file `"?\|(.*?)"?'\.?\s*$/.exec(l);
    if (!m) return null;
    // the file being read: the last one TeX opened on the terminal before the error, unclosed
    const before = lines.slice(0, i).join(' ');
    const opened = before.slice(before.lastIndexOf('(') + 1);
    return { command: m[1]!.trim(), l3backend: /l3backend-xetex\.def\s*$/.test(opened) };
  }
  return null;
}

/**
 * The words for a run stopped by `\input|"command"` (`pipeInputOf`). `ran`: the engine of this
 * run, as the user knows it (XeLaTeX). The one case known to come from TeX Live itself: expl3's
 * XeTeX driver in TeX Live 2021 and earlier (l3backend-xetex.def, 2022-01-12 and before) asks for
 * dvipdfmx's version with `extractbb --version`; the driver from TeX Live 2022 on asks nothing.
 */
export function pipeInputWords(p: PipeInput, ran: string): { message: string; help: string } {
  const program = p.command.split(/\s+/)[0] ?? p.command;
  const how = `TeXforge's engines run no program for \\input| (they open no pipes), so the read failed and TeX stopped.`;
  if (p.l3backend && program === 'extractbb') {
    return {
      message: `${ran} needs TeX Live 2022 or later: this TeX Live's l3backend-xetex.def runs extractbb`,
      help:
        `expl3's XeTeX driver (l3backend-xetex.def) in this TeX Live, from 2021 or earlier, asks for dvipdfmx's version by reading the output of \`${p.command}\` with \\input|. ${how} ` +
        `The driver asks only when shell escape is on: set shell escape to "off" in Project Settings (TikZ's figures and minted need it), or use a TeX Live from 2022 or later, whose driver never asks. No file is missing.`,
    };
  }
  return {
    message: `\\input| is not run: the document reads the output of \`${program}\``,
    help: `The document, or a package it loads, reads the output of \`${p.command}\` with \\input| (a pipe to a program). ${how} No file is missing.`,
  };
}

/** What a JavaScript error out of the engine says about the crash, or null if it is not one. */
export function crashOf(e: unknown): string | null {
  const msg = e instanceof Error ? e.message : String(e);
  if (/Aborted\(OOM\)|out of memory|Cannot enlarge memory|Maximum memory size exceeded|Array buffer allocation failed/i.test(msg)) return 'the engine ran out of memory';
  if (e instanceof RangeError && /call stack/i.test(msg)) return 'the engine crashed (its stack overflowed)';
  if (e instanceof WebAssembly.RuntimeError) return `the engine crashed (WebAssembly trap: ${msg.replace(/^Aborted\((.*)\)$/s, 'abort: $1')})`;
  return null;
}

/** At most `n` characters, with "…" when cut. */
export function shorten(s: string, n: number): string {
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length <= n ? one : one.slice(0, n - 1).trimEnd() + '…';
}
