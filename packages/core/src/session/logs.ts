/**
 * The logs a client can read through `resource` (docs/03 "Logs"): the engine's log and terminal
 * transcript of the current timeline's run, the same two of the last run that stopped, and the
 * tools' logs, under object numbers below zero, with an index at -1.
 *
 * The current timeline's two are served as far as the timeline has gone in this epoch. A
 * reposition (the cursor's checkpoints, docs/07 §3) takes the engine back on its timeline and
 * parks it there, in the same epoch: the world is the same, the client keeps the pages and
 * diagnostics the timeline had made past the park, and so the logs it is served are the ones it
 * had reached (`keepReached`), with their places, until the engine is there again or the epoch
 * changes. Without that, a click on a problem's line parked the engine before the error, and Show
 * in Log showed a log cut there, without the errors listed.
 */
import { createHash } from 'node:crypto';
import type { PdfObject } from '@texforge/protocol';
import type { DiagRecord, EngineHost } from '../host/engine-host.ts';

export const LOG_INDEX = -1;
export const LOG_TERMINAL = -2;
export const LOG_ENGINE = -3;
export const LOG_FAILED_ENGINE = -4;
export const LOG_FAILED_TERMINAL = -5;
/** Tool logs get numbers from here down, by name, fixed for the session. */
export const LOG_TOOLS_FROM = -16;

/** A text over LOG_LIMIT is served as its first LOG_HEAD bytes, a line, and its last LOG_TAIL. */
export const LOG_LIMIT = 1 << 20;
export const LOG_HEAD = 256 << 10;
export const LOG_TAIL = 768 << 10;

export interface LogEntry {
  num: number;
  name: string;
  kind: 'engine' | 'terminal' | 'tool';
  tool?: 'bibtex' | 'biber' | 'makeindex' | 'citeproc';
  failed?: true;
  epoch: number;
  stamp: string;
  size: number;
  cut: boolean;
}

export interface LogPlace {
  order: number;
  message: string;
  log: string;
  line: number;
}

export interface LogIndex {
  logs: LogEntry[];
  places: LogPlace[];
}

interface Text {
  entry: LogEntry;
  bytes: Uint8Array;
}

const enc = new TextEncoder();

/** At most LOG_LIMIT bytes: the head and the tail, cut at line ends, and a line between. */
export function bounded(bytes: Uint8Array): { bytes: Uint8Array; cut: boolean } {
  if (bytes.length <= LOG_LIMIT) return { bytes, cut: false };
  let h = LOG_HEAD;
  const nl = bytes.lastIndexOf(0x0a, h - 1);
  if (nl > LOG_HEAD / 2) h = nl + 1;
  let t = bytes.length - LOG_TAIL;
  const nl2 = bytes.indexOf(0x0a, t);
  if (nl2 >= 0 && nl2 < t + LOG_TAIL / 2) t = nl2 + 1;
  const mid = enc.encode(`${h > 0 && bytes[h - 1] !== 0x0a ? '\n' : ''}[TeXforge: ${t - h} bytes left out]\n`);
  const out = new Uint8Array(h + mid.length + (bytes.length - t));
  out.set(bytes.subarray(0, h), 0);
  out.set(mid, h);
  out.set(bytes.subarray(t), h + mid.length);
  return { bytes: out, cut: true };
}

function stampOf(bytes: Uint8Array): string {
  return createHash('sha1').update(bytes).digest('hex').slice(0, 16);
}

/** The note a stopped run's log ends with: the engine never wrote its last lines. */
export const STOPPED_NOTE = "\n[TeXforge: the run stopped here. The engine's last lines, if they are missing above, are at the end of the terminal transcript.]\n";

function toolOf(name: string, bytes: Uint8Array): LogEntry['tool'] {
  if (name.endsWith('.ilg')) return 'makeindex';
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 400));
  if (/^This is citeproc-lua/.test(head)) return 'citeproc';
  // biblify's BibTeX modes begin "This is biblify, compatible with BibTeX 0.99d" (bibtexu, bibtex8
  // likewise); the old route's bibtex.wasm and a native BibTeX begin "This is BibTeX".
  return /^This is (?:BibTeX|biblify, compatible with)/.test(head) || !/biber/i.test(head) ? 'bibtex' : 'biber';
}

function text(num: number, name: string, kind: LogEntry['kind'], raw: Uint8Array, epoch: number, extra: Partial<LogEntry> = {}): Text {
  const b = bounded(raw);
  return { entry: { num, name, kind, ...extra, epoch, stamp: stampOf(b.bytes), size: raw.length, cut: b.cut }, bytes: b.bytes };
}

/** The engine's log and terminal of a host's current timeline, as served. */
function engineTexts(host: EngineHost, epoch: number, failed: boolean): Text[] {
  const out: Text[] = [];
  const name = `${host.jobname}.log`;
  const stopped = host.status === 'dead' || (host.status === 'finished' && host.history >= 3 && host.stopReason !== null);
  let log = host.vfs.overlayFile(`/p/${name}`) ?? host.vfs.generation.get(`/p/${name}`)?.bytes ?? null;
  if (log && stopped && host.status === 'dead') {
    const note = enc.encode(STOPPED_NOTE);
    const l = new Uint8Array(log.length + note.length);
    l.set(log, 0);
    l.set(note, log.length);
    log = l;
  } else if (log) log = log.slice();
  const f = failed ? ({ failed: true } as const) : {};
  if (log) out.push(text(failed ? LOG_FAILED_ENGINE : LOG_ENGINE, failed ? `failed: ${name}` : name, 'engine', log, epoch, f));
  if (host.engine || host.terminal.count > 0) out.push(text(failed ? LOG_FAILED_TERMINAL : LOG_TERMINAL, failed ? 'failed: terminal' : 'terminal', 'terminal', enc.encode(host.terminal.text(host.engine)), epoch, f));
  return out;
}

const KINDS_PLACED = new Set<DiagRecord['kind']>(['error', 'fatal', 'exit', 'overfull-hbox', 'underfull-hbox', 'overfull-vbox', 'underfull-vbox']);

function firstLine(s: string): string {
  const nl = s.indexOf('\n');
  return nl < 0 ? s : s.slice(0, nl);
}

/**
 * Each engine diagnostic paired with a line of the served engine log, in order: TeX's errors as
 * `! <text>` lines, box warnings as their text; a stop the log never reached, in the terminal.
 * A message of several lines is found by its first: LaTeX's errors carry the lines the log puts
 * under the `! LaTeX Error: …` line ("See the LaTeX manual…"), and were never found until
 * 2026-12-18, so Show in Log opened their log at its first line.
 */
function placesOf(diagnostics: readonly DiagRecord[], texts: Text[], messageOf: (d: DiagRecord) => string): LogPlace[] {
  const lines = (t: Text | undefined) => (t ? new TextDecoder('latin1').decode(t.bytes).split('\n') : []);
  const log = texts.find((t) => t.entry.num === LOG_ENGINE);
  const term = texts.find((t) => t.entry.num === LOG_TERMINAL);
  const ll = lines(log);
  const tl = lines(term);
  const out: LogPlace[] = [];
  let at = 0;
  for (const d of diagnostics) {
    if (!KINDS_PLACED.has(d.kind)) continue;
    const raw = d.kind === 'exit' ? null : firstLine(d.kind === 'error' || d.kind === 'fatal' ? `! ${d.logText ?? d.message}` : d.message).slice(0, 60);
    const match = (l: string) => (raw !== null ? l.startsWith(raw) : l.includes('!pdfTeX error: ') || l.includes('! error: '));
    let i = -1;
    for (let k = at; k < ll.length; k++) {
      if (match(ll[k]!)) {
        i = k;
        break;
      }
    }
    if (i >= 0) {
      out.push({ order: d.order, message: messageOf(d), log: log!.entry.name, line: i + 1 });
      at = i + 1;
    } else if (d.kind === 'fatal' || d.kind === 'exit') {
      for (let k = tl.length - 1; k >= 0; k--) {
        if (match(tl[k]!)) {
          out.push({ order: d.order, message: messageOf(d), log: term!.entry.name, line: k + 1 });
          break;
        }
      }
    }
  }
  return out;
}

/** The current timeline's logs where it had gone furthest in an epoch (Logs.keepReached). */
interface Reached {
  host: EngineHost;
  epoch: number;
  clock: number;
  texts: Text[];
  diagnostics: DiagRecord[];
}

export class Logs {
  readonly #toolNums = new Map<string, number>();
  #failed: Text[] = [];
  #reached: Reached | null = null;

  /** A run stopped: keep its engine log and terminal (until another stops). */
  keepFailed(host: EngineHost, epoch: number): void {
    this.#failed = engineTexts(host, epoch, true);
  }

  /**
   * The engine is about to be taken back on its timeline, in the same epoch (the conductor's
   * reposition): keep its log, terminal and diagnostics as far as they have gone, unless what is
   * kept for this epoch went further.
   */
  keepReached(host: EngineHost, epoch: number): void {
    const r = this.#reached;
    if (r && r.host === host && r.epoch === epoch && r.clock >= host.clockNow) return;
    this.#reached = { host, epoch, clock: host.clockNow, texts: engineTexts(host, epoch, false), diagnostics: host.diagnostics.slice() };
  }

  /** The engine's log and terminal served now, with the diagnostics their places are found for. */
  #engine(host: EngineHost | null, epoch: number): { texts: Text[]; diagnostics: readonly DiagRecord[] } {
    const r = this.#reached;
    if (r && host && r.host === host && r.epoch === epoch && host.clockNow < r.clock) return r;
    // A new epoch, or the engine is there again: what it has now is as far as the timeline went.
    this.#reached = null;
    return { texts: host ? engineTexts(host, epoch, false) : [], diagnostics: host?.diagnostics ?? [] };
  }

  #texts(engine: Text[], host: EngineHost | null, epoch: number): Text[] {
    const out: Text[] = [...engine];
    out.push(...this.#failed);
    if (host) {
      const gen = host.vfs.generation;
      for (const p of [...gen.paths()].sort()) {
        if (!p.startsWith('/p/') || !/\.(blg|ilg)$/.test(p)) continue;
        const name = p.slice(3);
        let num = this.#toolNums.get(name);
        if (num === undefined) {
          num = LOG_TOOLS_FROM - this.#toolNums.size;
          this.#toolNums.set(name, num);
        }
        const bytes = gen.get(p)!.bytes;
        out.push(text(num, name, 'tool', bytes.slice(), epoch, { tool: toolOf(name, bytes) }));
      }
    }
    return out;
  }

  /** The reply to `resource` for numbers below zero: the index (-1) and the texts asked for. */
  objects(nums: readonly number[], host: EngineHost | null, epoch: number, messageOf: (d: DiagRecord) => string): PdfObject[] {
    const engine = this.#engine(host, epoch);
    const texts = this.#texts(engine.texts, host, epoch);
    const out: PdfObject[] = [];
    for (const n of nums) {
      if (n === LOG_INDEX) {
        const index: LogIndex = { logs: texts.map((t) => t.entry), places: host ? placesOf(engine.diagnostics, texts, messageOf) : [] };
        out.push({ num: n, bytes: enc.encode(JSON.stringify(index)) });
        continue;
      }
      const t = texts.find((x) => x.entry.num === n);
      // A copy: the reply's buffers may be transferred, and the stopped run's texts are kept.
      if (t) out.push({ num: n, bytes: t.bytes.slice() });
    }
    return out;
  }
}
