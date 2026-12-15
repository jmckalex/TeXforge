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
import type { EngineInstance } from '@texforge/protocol';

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

// ------------------------------------------------------------------ why a run stopped

/** The engine's name for messages. */
export function engineName(kind: 'pdftex' | 'luatex'): string {
  return kind === 'luatex' ? 'LuaTeX' : 'pdfTeX';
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
