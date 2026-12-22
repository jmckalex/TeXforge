/**
 * A scripted engine for deterministic conductor tests (docs/07 §10). It "typesets" a line into a
 * number of quiescent points that depends on its length, and ships a page every `linesPerPage`
 * lines. Everything it knows lives in its WebAssembly.Memory, so the real checkpoint store and
 * the real host checkpoint and restore it; it reads and writes only through EngineFs, so the real
 * VFS journals it. Its pages are a pure function of the text and of the `.aux` it read.
 *
 * Lines it understands:
 *   \input{f}      read f.tex (a size probe, as LaTeX's \input makes, then the lines)
 *   \label{x}      record the current page for x in the .aux written at the end (or, with
 *                  `auxAtShipout`, at the page's shipout, as LaTeX writes it)
 *   \ref{x}        typeset x's page from the .aux read at the start, or ??
 *   \cite{k}       (with `auxAtShipout`) write \citation{k} to the .aux at once and typeset k's
 *                  number from the .aux read at the start (its \bibcite line), or [?]
 *   \bibliography  read the .bbl's \bibitem{k} lines and write \bibcite{k}{N} for each
 *   \error         a TeX error diagnostic at this line
 *   \fatal         the engine exits (status 3)
 *   \spin          an endless loop in pure expansion (the poll watchdog)
 *   \loop          an endless loop through quiescent points (the clock watchdog)
 *   \end           the end of the document
 *
 * With `auxHooks`, patches 0018 and 0019 as the session uses them (docs/04 §2.5, §2.6): `\ref{x}`
 * records the name `r@<hash of x>`; `inject` takes the session's wrapper (its `\newlabel` lines and
 * undefines, carried out at the next step, then a quiescent point per line and two more, the
 * sentinel's record in the last) or its probe (the marker's record at the next step, no point
 * passed). Records and pending injections live in the memory, so checkpoints keep them.
 */
import type { EngineControl, EngineEvents, EngineFs, EngineHostState, EngineInstance, YieldReason } from '@texforge/protocol';
import type { HostedEngineOptions } from '../../src/host/engine-host.ts';
import { MemoryDisk } from '../../src/vfs/disk.ts';
import type { TexTree } from '../../src/host/tree.ts';
import type { Tool, ToolContext } from '../../src/generation/tools.ts';

const PAGE = 1;
// Int32 slots.
const CLOCK = 0, PHASE = 1, PAGES = 2, LINES = 3, LEFT = 4, HISTORY = 5, PDF = 6, PDFLEN = 7, DEPTH = 8, EVENT = 9;
const REASON = 10, LINEH = 11, LINEN = 12, WATCH = 13, BUF = 14, NLAB = 15, NREF = 16, BOUNDARY = 17, LOOPING = 18, AUXREAD = 19;
const AUXH = 20, AUXPOS = 21, AUXN = 22;
const INJLEFT = 23, PROBE = 24, UFILL = 25, UOVF = 26, UCAP = 27, UPREF = 28, INJN = 29;
const USES = 65536; // bytes: the records
const INJOPS = 25000; // Int32 slot: 64 × (op, hash, page)
const STACK = 32; // 16 × (handle, line number)
const LABELS = 128; // 64 × (hash, page)
const REFS = 512; // 64 × (hash, page)
const PAGEBUF = 4096; // bytes
const PAGEBUF_MAX = 60000;
const MEMORY_PAGES = 2; // 128 KiB
const REASONS: YieldReason[] = ['count', 'page', 'line', 'end'];

export interface FakeOptions {
  linesPerPage?: number;
  /** Quiescent points per line: 1 + floor(length / charsPerPoint). */
  charsPerPoint?: number;
  /**
   * Write the .aux as LaTeX does: opened when it has been read, each page's \newlabel lines
   * written at its shipout (the same file in the end). Default false: all of it at the end.
   */
  auxAtShipout?: boolean;
  /** Labels it keeps, at most 64: a state no page shows (a label added drops the last one). */
  maxLabels?: number;
  /** Patches 0018 and 0019 (inject, uses). Default false: a build without them. */
  auxHooks?: boolean;
  /** At the end, look up every label written, as LaTeX's `\@testdef` does when it reads the .aux again. */
  testdefAtEnd?: boolean;
  /** End the .aux with `\gdef \@abspage@last{<pages>}`, as LaTeX does: a line no injection gives. */
  abspage?: boolean;
  /** The \bibcite lines \bibliography writes: `\bibcite{k}{N}` (as the kernel does), or `{{N}}` (a form no rule reproduces). */
  bibciteForm?: 'kernel' | 'braced';
}

function hash(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return h | 0;
}

const enc = new TextEncoder();
const dec = new TextDecoder('latin1');

export class FakeEngine implements EngineInstance {
  readonly kind = 'pdftex' as const;
  readonly buildId = 'fake-1';
  readonly memory = new WebAssembly.Memory({ initial: MEMORY_PAGES });
  readonly ctl: EngineControl;
  readonly #fs: EngineFs;
  readonly #ev: Partial<EngineEvents>;
  readonly #lpp: number;
  readonly #cpp: number;
  readonly #auxShip: boolean;
  readonly #maxLabels: number;
  readonly #hooks: boolean;
  readonly #testdef: boolean;
  readonly #abspage: boolean;
  readonly #braced: boolean;
  #job = 'main';

  constructor(o: HostedEngineOptions, f: FakeOptions = {}) {
    this.#fs = o.fs;
    this.#ev = o.events;
    this.#lpp = f.linesPerPage ?? 5;
    this.#cpp = f.charsPerPoint ?? 16;
    this.#auxShip = f.auxAtShipout ?? false;
    this.#maxLabels = Math.min(64, f.maxLabels ?? 64);
    this.#hooks = f.auxHooks ?? false;
    this.#testdef = f.testdefAtEnd ?? false;
    this.#abspage = f.abspage ?? false;
    this.#braced = f.bibciteForm === 'braced';
    const self = this;
    this.ctl = {
      mode: 0,
      countdown: 0,
      poll: 4096,
      get watch() {
        return self.#i[WATCH]!;
      },
      set watch(v: number) {
        self.#i[WATCH] = v;
      },
      get event() {
        return self.#i[EVENT]!;
      },
      set event(v: number) {
        self.#i[EVENT] = v;
      },
      get reason() {
        return REASONS[self.#i[REASON]!]!;
      },
      get pages() {
        return self.#i[PAGES]!;
      },
      get history() {
        return self.#i[HISTORY]!;
      },
      get lineHandle() {
        return self.#i[LINEH]!;
      },
      get lineNumber() {
        return self.#i[LINEN]!;
      },
      get depth() {
        return self.#i[DEPTH]!;
      },
      get clock() {
        return BigInt(self.#i[CLOCK]!);
      },
      now: 0n,
    };
  }

  get #i(): Int32Array {
    return new Int32Array(this.memory.buffer);
  }
  get #u8(): Uint8Array {
    return new Uint8Array(this.memory.buffer);
  }

  boot(args: string[]): void {
    const main = args[args.length - 1]!;
    const jn = args.find((a) => a.startsWith('-jobname='));
    this.#job = jn ? jn.slice(9) : main.replace(/\.tex$/, '');
    const i = this.#i;
    i.fill(0);
    if (!this.#push(`/p/${main}`, 'probe')) throw { type: 'exit', status: 1 };
    const pdf = this.#fs.open(`/p/${this.#job}.pdf`, { read: false, write: true, create: true, truncate: true, append: false });
    i[PDF] = pdf;
    this.#write('%FAKE-PDF\n');
    i[PHASE] = 1;
  }

  /** Open a file onto the input stack. LaTeX's \input looks at its size; the main file is only probed. */
  #push(path: string, reason: 'probe' | 'full' = 'full'): boolean {
    const i = this.#i;
    if (!this.#fs.stat(path, reason)) return false;
    const h = this.#fs.open(path, { read: true, write: false, create: false, truncate: false, append: false, texInput: true });
    if (h < 0) return false;
    i[STACK + 2 * i[DEPTH]!] = h;
    i[STACK + 2 * i[DEPTH]! + 1] = 0;
    i[DEPTH]!++;
    return true;
  }

  #write(s: string | Uint8Array): void {
    const i = this.#i;
    const b = typeof s === 'string' ? enc.encode(s) : s;
    this.#fs.write(i[PDF]!, b, i[PDFLEN]!);
    i[PDFLEN]! += b.length;
  }

  #ship(): void {
    const i = this.#i;
    i[PAGES]!++;
    this.#write(`page ${i[PAGES]}\n`);
    this.#write(this.#u8.slice(PAGEBUF, PAGEBUF + i[BUF]!));
    this.#write(`endpage\n`);
    i[BUF] = 0;
    i[LINES] = 0;
    if (this.#auxShip && i[AUXH]! > 0) {
      for (; i[AUXN]! < i[NLAB]!; i[AUXN]!++) {
        const b = enc.encode(`\\newlabel{${i[LABELS + 2 * i[AUXN]!]}}{${i[LABELS + 2 * i[AUXN]! + 1]}}\n`);
        this.#fs.write(i[AUXH]!, b, i[AUXPOS]!);
        i[AUXPOS]! += b.length;
      }
    }
    i[EVENT] = i[EVENT]! | PAGE;
  }

  #append(s: string): void {
    const i = this.#i;
    const b = enc.encode(s + '\n');
    const n = Math.min(b.length, PAGEBUF_MAX - i[BUF]!);
    this.#u8.set(b.subarray(0, n), PAGEBUF + i[BUF]!);
    i[BUF]! += n;
  }

  /** The .aux of the previous run, read at the first quiescent step (as LaTeX reads it at \begin{document}). */
  #readAux(): void {
    const i = this.#i;
    const auxPath = `/p/${this.#job}.aux`;
    if (this.#fs.stat(auxPath, 'probe')) {
      const h = this.#fs.open(auxPath, { read: true, write: false, create: false, truncate: false, append: false, texInput: true });
      if (h >= 0) {
        const buf = new Uint8Array(256);
        for (;;) {
          const n = this.#fs.readLine(h, buf);
          if (n < 0) break;
          const l = dec.decode(buf.subarray(0, n));
          const m = /^\\newlabel\{(-?\d+)\}\{(\d+)\}$/.exec(l);
          const c = /^\\bibcite\{([^{}]+)\}\{\{?(\d+)\}?\}$/.exec(l);
          if ((m || c) && i[NREF]! < 64) {
            i[REFS + 2 * i[NREF]!] = m ? Number(m[1]) : hash(`b@${c![1]}`);
            i[REFS + 2 * i[NREF]! + 1] = Number(m ? m[2] : c![2]);
            i[NREF]!++;
          }
        }
        this.#fs.close(h);
      }
    }
    if (this.#auxShip) {
      i[AUXH] = this.#fs.open(auxPath, { read: false, write: true, create: true, truncate: true, append: false });
      i[AUXPOS] = 0;
      i[AUXN] = 0;
    }
  }

  /** Patch 0019: a record, if a prefix is set and it fits. */
  #use(name: string): void {
    const i = this.#i;
    // The session's prefixes, r@ and b@.
    if (!i[UPREF] || !(name.startsWith('r@') || name.startsWith('b@'))) return;
    const b = enc.encode(name);
    const size = 12 + ((b.length + 3) & ~3);
    if (i[UOVF]! > 0 || i[UFILL]! + size > i[UCAP]!) {
      i[UOVF]!++;
      return;
    }
    const at = USES + i[UFILL]!;
    const dv = new DataView(this.memory.buffer);
    dv.setUint32(at, i[CLOCK]!, true);
    dv.setInt32(at + 4, 0, true);
    dv.setInt32(at + 8, b.length, true);
    this.#u8.set(b, at + 12);
    i[UFILL]! += size;
  }

  get hasAuxHooks(): boolean {
    return this.#hooks;
  }

  setUsePrefixes(prefixes: readonly string[], capacity = 32768): void {
    const i = this.#i;
    i[UPREF] = prefixes.length;
    i[UCAP] = Math.max(i[UFILL]!, Math.min(32768, capacity));
  }

  takeUses(): { overflowed: boolean; lost: number; uses: Array<{ clock: number; name: string }> } {
    const i = this.#i;
    const dv = new DataView(this.memory.buffer);
    const uses: Array<{ clock: number; name: string }> = [];
    for (let p = USES; p < USES + i[UFILL]!; ) {
      const len = dv.getInt32(p + 8, true);
      uses.push({ clock: dv.getUint32(p, true), name: dec.decode(this.#u8.subarray(p + 12, p + 12 + len)) });
      p += 12 + ((len + 3) & ~3);
    }
    const lost = i[UOVF]!;
    i[UFILL] = 0;
    i[UOVF] = 0;
    return { overflowed: lost > 0, lost, uses };
  }

  inject(text: Uint8Array | string): 'ok' | 'not-paused' | 'unbalanced' | 'not-utf8' | 'name-too-long' {
    if (!this.#hooks) throw new Error('inject: no hook');
    const i = this.#i;
    if (i[PHASE] !== 1) return 'not-paused';
    const t = typeof text === 'string' ? text : dec.decode(text);
    if (t.includes('r@TF@end')) {
      let n = 0;
      for (const m of t.matchAll(/\\csname r@(-?\d+)\\endcsname\\@undefined/g)) {
        i[INJOPS + 3 * n] = 2;
        i[INJOPS + 3 * n + 1] = Number(m[1]);
        n++;
      }
      for (const m of t.matchAll(/\\csname b@([^\\]+)\\ifcsname/g)) {
        i[INJOPS + 3 * n] = 2;
        i[INJOPS + 3 * n + 1] = hash(`b@${m[1]}`);
        n++;
      }
      for (const m of t.matchAll(/\\newlabel\{(-?\d+)\}\{(\d+)\}/g)) {
        i[INJOPS + 3 * n] = 1;
        i[INJOPS + 3 * n + 1] = Number(m[1]);
        i[INJOPS + 3 * n + 2] = Number(m[2]);
        n++;
      }
      for (const m of t.matchAll(/\\bibcite\{([^{}]+)\}\{\{?(\d+)\}?\}/g)) {
        i[INJOPS + 3 * n] = 1;
        i[INJOPS + 3 * n + 1] = hash(`b@${m[1]}`);
        i[INJOPS + 3 * n + 2] = Number(m[2]);
        n++;
      }
      i[INJN] = n;
      i[INJLEFT] = 2 + n;
    } else if (t.includes('r@TF@probe')) i[PROBE] = 1;
    return 'ok';
  }

  /** The first step of an injected stretch: its lines, as \@newl@bel carries them out. */
  #injected(): void {
    const i = this.#i;
    for (let k = 0; k < i[INJN]!; k++) {
      const op = i[INJOPS + 3 * k]!;
      const h = i[INJOPS + 3 * k + 1]!;
      this.#use(`r@${h}`);
      let at = -1;
      for (let r = 0; r < i[NREF]!; r++) if (i[REFS + 2 * r] === h) at = r;
      if (op === 2 && at >= 0) {
        i[NREF]!--;
        i[REFS + 2 * at] = i[REFS + 2 * i[NREF]!]!;
        i[REFS + 2 * at + 1] = i[REFS + 2 * i[NREF]! + 1]!;
      } else if (op === 1) {
        if (at < 0 && i[NREF]! < 64) at = i[NREF]!++;
        if (at >= 0) {
          i[REFS + 2 * at] = h;
          i[REFS + 2 * at + 1] = i[INJOPS + 3 * k + 2]!;
        }
      }
    }
    i[INJN] = 0;
  }

  /** A line written to the .aux at once (`auxAtShipout`: the .aux is open while the run goes). */
  #auxWrite(s: string): void {
    const i = this.#i;
    if (!this.#auxShip || i[AUXH]! <= 0) return;
    const b = enc.encode(s);
    this.#fs.write(i[AUXH]!, b, i[AUXPOS]!);
    i[AUXPOS]! += b.length;
  }

  /** \bibliography: the .bbl's entries typeset, and a \bibcite line for each written to the .aux. */
  #bibliography(): void {
    const path = `/p/${this.#job}.bbl`;
    if (!this.#fs.stat(path, 'probe')) return;
    const h = this.#fs.open(path, { read: true, write: false, create: false, truncate: false, append: false, texInput: true });
    if (h < 0) return;
    const buf = new Uint8Array(256);
    let n = 0;
    for (;;) {
      const len = this.#fs.readLine(h, buf);
      if (len < 0) break;
      const m = /^\\bibitem\{([^{}]+)\}$/.exec(dec.decode(buf.subarray(0, len)));
      if (!m) continue;
      n++;
      this.#append(`[${n}] ${m[1]}`);
      this.#auxWrite(this.#braced ? `\\bibcite{${m[1]}}{{${n}}}\n` : `\\bibcite{${m[1]}}{${n}}\n`);
    }
    this.#fs.close(h);
  }

  /** One quiescent step: true if the document ended. */
  #work(): boolean {
    const i = this.#i;
    if (i[PROBE]) {
      i[PROBE] = 0;
      this.#use('r@TF@probe');
    }
    if (i[INJLEFT]! > 0) {
      if (i[INJN]! > 0) this.#injected();
      if (--i[INJLEFT]! === 0) this.#use('r@TF@end');
      return false;
    }
    if (i[LOOPING]) return false;
    if (!i[AUXREAD]) {
      i[AUXREAD] = 1;
      this.#readAux();
      return false;
    }
    if (i[LEFT]! > 0) {
      i[LEFT]!--;
      return false;
    }
    for (;;) {
      if (i[DEPTH] === 0) return this.#end();
      const top = STACK + 2 * (i[DEPTH]! - 1);
      const h = i[top]!;
      const buf = new Uint8Array(4096);
      const n = this.#fs.readLine(h, buf);
      if (n === -1) {
        this.#fs.close(h);
        i[DEPTH]!--;
        continue;
      }
      i[top + 1]!++;
      i[BOUNDARY] = 1;
      const line = dec.decode(buf.subarray(0, Math.max(0, n)));
      const t = line.trim();
      let m: RegExpExecArray | null;
      if ((m = /^\\input\{([^}]*)\}$/.exec(t))) {
        const f = m[1]!.endsWith('.tex') ? m[1]! : `${m[1]}.tex`;
        if (!this.#push(`/p/${f}`)) {
          this.#ev.diagnostic?.({ kind: 'error', message: `File ${f} not found`, help: '', handle: h, line: i[top + 1]! });
        }
        return false;
      }
      if (t === '\\end') return this.#end();
      if (t === '\\bibliography') {
        this.#bibliography();
        return false;
      }
      if (t === '\\fatal') throw { type: 'exit', status: 3 };
      if (t === '\\loop') {
        i[LOOPING] = 1;
        return false;
      }
      if (t === '\\spin') {
        for (;;) if (this.#ev.poll?.() === 'abort') throw { type: 'abort', why: 'poll' };
      }
      if (t === '\\error') this.#ev.diagnostic?.({ kind: 'error', message: 'Undefined control sequence.', help: 'fake', handle: h, line: i[top + 1]! });
      let text = line;
      if ((m = /\\label\{([^}]*)\}/.exec(line)) && i[NLAB]! < this.#maxLabels) {
        i[LABELS + 2 * i[NLAB]!] = hash(m[1]!);
        i[LABELS + 2 * i[NLAB]! + 1] = i[PAGES]! + 1;
        i[NLAB]!++;
      }
      text = text.replace(/\\ref\{([^}]*)\}/g, (_x, name: string) => {
        const hh = hash(name);
        this.#use(`r@${hh}`);
        for (let k = 0; k < i[NREF]!; k++) if (i[REFS + 2 * k] === hh) return String(i[REFS + 2 * k + 1]);
        return '??';
      });
      text = text.replace(/\\cite\{([^}]*)\}/g, (_x, key: string) => {
        this.#use(`b@${key}`);
        this.#auxWrite(`\\citation{${key}}\n`);
        const hh = hash(`b@${key}`);
        for (let k = 0; k < i[NREF]!; k++) if (i[REFS + 2 * k] === hh) return `[${i[REFS + 2 * k + 1]}]`;
        return '[?]';
      });
      this.#append(text);
      i[LINES]!++;
      i[LEFT] = Math.floor(line.length / this.#cpp);
      if (i[LINES]! >= this.#lpp) this.#ship();
      return false;
    }
  }

  #end(): boolean {
    const i = this.#i;
    if (i[BUF]! > 0) this.#ship();
    for (let k = i[DEPTH]! - 1; k >= 0; k--) this.#fs.close(i[STACK + 2 * k]!);
    i[DEPTH] = 0;
    this.#write(`trailer ${i[PAGES]}\n`);
    this.#fs.close(i[PDF]!);
    if (this.#testdef) for (let k = 0; k < i[NLAB]!; k++) this.#use(`r@${i[LABELS + 2 * k]}`);
    if (this.#abspage && this.#auxShip && i[AUXH]! > 0) {
      const b = enc.encode(`\\gdef \\@abspage@last{${i[PAGES]}}\n`);
      this.#fs.write(i[AUXH]!, b, i[AUXPOS]!);
      i[AUXPOS]! += b.length;
    }
    if (this.#auxShip) {
      if (i[AUXH]! > 0) this.#fs.close(i[AUXH]!);
      i[PHASE] = 2;
      return true;
    }
    const aux = this.#fs.open(`/p/${this.#job}.aux`, { read: false, write: true, create: true, truncate: true, append: false });
    let pos = 0;
    const labels: string[] = [];
    // Names are not kept, only hashes: the aux of the fake names labels by their hash.
    for (let k = 0; k < i[NLAB]!; k++) labels.push(`\\newlabel{${i[LABELS + 2 * k]}}{${i[LABELS + 2 * k + 1]}}`);
    if (this.#abspage) labels.push(`\\gdef \\@abspage@last{${i[PAGES]}}`);
    for (const l of labels) {
      const b = enc.encode(l + '\n');
      this.#fs.write(aux, b, pos);
      pos += b.length;
    }
    this.#fs.close(aux);
    i[PHASE] = 2;
    return true;
  }

  run(countdown: number): 'yield' | 'end' {
    const i = this.#i;
    if (i[PHASE] !== 1) throw new Error('fake: not running');
    const target = i[CLOCK]! + countdown;
    for (;;) {
      i[BOUNDARY] = 0;
      if (this.#work()) {
        i[REASON] = 3;
        return 'end';
      }
      i[CLOCK]!++;
      if (i[EVENT]! & PAGE) {
        i[REASON] = 1;
        return 'yield';
      }
      if (i[WATCH] && i[BOUNDARY] && i[DEPTH]! > 0) {
        const top = STACK + 2 * (i[DEPTH]! - 1);
        i[LINEH] = i[top]!;
        i[LINEN] = i[top + 1]! + 1;
        i[REASON] = 2;
        return 'yield';
      }
      if (i[CLOCK]! >= target) {
        i[REASON] = 0;
        return 'yield';
      }
    }
  }

  finish(): number {
    return this.#i[HISTORY]!;
  }

  hostState(): EngineHostState {
    return { streams: [], cwd: '/p', memoryBytes: this.memory.buffer.byteLength };
  }

  setHostState(_s: EngineHostState): void {}

  ensureMemory(bytes: number): void {
    const have = this.memory.buffer.byteLength;
    if (bytes > have) this.memory.grow(Math.ceil((bytes - have) / 65536));
  }

  setNow(seconds: bigint): boolean {
    this.ctl.now = seconds;
    return true;
  }

  dispose(): void {}
}

export function fakeEngine(f: FakeOptions = {}) {
  return async (o: HostedEngineOptions): Promise<EngineInstance> => new FakeEngine(o, f);
}

export const FAKE_TREE: TexTree = {
  label: 'fake',
  kind: 'test',
  disks: [new MemoryDisk({})],
  fingerprints: ['fake-tree'],
  fingerprint: 'fake-tree',
  env: {},
  formats: { latex: { fmt: 'latex', progname: 'latex' }, plain: { fmt: 'etex', progname: 'etex' } },
};

/** A fake document of `lines` lines with labels and forward and backward references. */
export function fakeDocument(lines: number, seed = 1): Map<string, Uint8Array> {
  const out: string[] = [];
  let s = seed;
  const r = () => ((s = (Math.imul(s, 1103515245) + 12345) >>> 0) / 4294967296);
  for (let k = 0; k < lines; k++) {
    if (k % 17 === 3) out.push(`\\label{l${k}}`);
    else if (k % 23 === 5) out.push(`See page \\ref{l${(k * 7) % lines - ((k * 7) % lines) % 17 + 3}}.`);
    else out.push('word '.repeat(1 + Math.floor(r() * 12)).trim());
  }
  out.push('\\input{part}');
  out.push('After the part.');
  out.push('\\end');
  const part = ['Part line one.', 'Part line two, a little longer than the first.', '\\label{part}', 'Part \\ref{l3}.'];
  for (let k = 0; k < 12; k++) part.push(`Part text ${k} `.repeat(1 + (k % 4)));
  return new Map([
    ['main.tex', enc.encode(out.join('\n') + '\n')],
    ['part.tex', enc.encode(part.join('\n') + '\n')],
  ]);
}

/**
 * A scripted BibTeX for the rerun loop: the keys of the .aux's \citation lines, each once in the
 * order cited (as `unsrt` sorts), as \bibitem{k} lines of the .bbl. Null when nothing is cited.
 */
export function fakeBibtex(): Tool {
  const keys = (ctx: ToolContext) => {
    const a = ctx.read(`/p/${ctx.jobname}.aux`);
    if (!a) return [];
    const out: string[] = [];
    for (const m of dec.decode(a).matchAll(/^\\citation\{([^{}]*)\}$/gm)) for (const k of m[1]!.split(',')) if (k && !out.includes(k)) out.push(k);
    return out;
  };
  return {
    name: 'bibtex',
    fingerprint: (ctx) => {
      const k = keys(ctx);
      return k.length ? k.join(',') : null;
    },
    run: (ctx) => {
      const k = keys(ctx);
      return { outputs: { [`/p/${ctx.jobname}.bbl`]: enc.encode(`\\begin{thebibliography}{${k.length}}\n${k.map((x) => `\\bibitem{${x}}\n`).join('')}\\end{thebibliography}\n`) } };
    },
  };
}
