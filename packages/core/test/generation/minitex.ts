/**
 * A scripted engine for the generation tests: a tiny deterministic "TeX" that reads its input
 * line by line through the VFS, writes an output file and an `.aux`, and can be checkpointed
 * between lines. Its state is a plain object, so a checkpoint is a copy of it plus the VFS's
 * host state, as a real checkpoint is the engine's memory plus the host state.
 *
 * Lines it understands (anything else is "typeset" as text):
 *   \begin            read doc.aux (labels, counts, citations), then open it for writing
 *   \input{x}         probe /p/x.tex; if it exists, read it (at most 4 deep)
 *   \label{k}         write \newlabel{k}{<page>} to the aux
 *   \ref{k}           typeset the label's page, or ??
 *   \step{mode}       write \newcount{n} to the aux from the count read: conv3 (min(n+1,3)), osc, div
 *   \cite{k}          write \citation{k}; typeset the number from \bibcite, or ?
 *   \bibliography{b}  write \bibdata{b}; read doc.bbl and write \bibcite for each \bibitem
 *   \size{f} \exists{f} \bin{f} \ls \today   observe a file's size, existence, bytes, the project
 *                                            directory, the clock
 * Three typeset lines make a page.
 */
import type { OpenFlags } from '@texforge/protocol';
import type { Vfs } from '../../src/vfs/vfs.ts';

const TEX: OpenFlags = { read: true, write: false, create: false, truncate: false, append: false, texInput: true };
const READ: OpenFlags = { read: true, write: false, create: false, truncate: false, append: false };
const WRITE: OpenFlags = { read: false, write: true, create: true, truncate: true, append: false };
const dec = new TextDecoder();
const enc = new TextEncoder();

export interface MiniState {
  booted: boolean;
  done: boolean;
  stack: number[];
  out: number;
  outPos: number;
  aux: number;
  auxPos: number;
  labels: Record<string, string>;
  cites: Record<string, string>;
  count: number;
  lines: number;
}

export function initialState(): MiniState {
  return { booted: false, done: false, stack: [], out: -1, outPos: 0, aux: -1, auxPos: 0, labels: {}, cites: {}, count: 0, lines: 0 };
}

export class MiniTeX {
  readonly fs: Vfs;
  state: MiniState = initialState();
  #buf = new Uint8Array(4096);

  constructor(fs: Vfs) {
    this.fs = fs;
  }

  snapshot(): MiniState {
    return structuredClone(this.state);
  }

  restore(s: MiniState): void {
    this.state = structuredClone(s);
  }

  #line(h: number): string | null {
    const n = this.fs.readLine(h, this.#buf);
    return n < 0 ? null : dec.decode(this.#buf.subarray(0, n));
  }

  #emit(text: string): void {
    const s = this.state;
    const page = Math.floor(s.lines / 3) + 1;
    s.lines++;
    const b = enc.encode(`${page}: ${text}\n`);
    this.fs.write(s.out, b, s.outPos);
    s.outPos += b.length;
  }

  #aux(text: string): void {
    const s = this.state;
    if (s.aux < 0) return;
    const b = enc.encode(text + '\n');
    this.fs.write(s.aux, b, s.auxPos);
    s.auxPos += b.length;
  }

  get page(): number {
    return Math.floor(this.state.lines / 3) + 1;
  }

  /** One step: boot, or one line of input. False once the run has ended. */
  step(): boolean {
    const s = this.state;
    const fs = this.fs;
    if (s.done) return false;
    if (!s.booted) {
      s.booted = true;
      s.out = fs.open('/p/doc.out', WRITE);
      const h = fs.open('/p/main.tex', TEX);
      if (h >= 0) s.stack.push(h);
      else this.#emit('no main.tex');
      return true;
    }
    const top = s.stack[s.stack.length - 1];
    if (top === undefined) {
      this.#emit('end');
      if (s.aux >= 0) fs.close(s.aux);
      fs.close(s.out);
      s.done = true;
      return false;
    }
    const line = this.#line(top);
    if (line === null) {
      fs.close(top);
      s.stack.pop();
      return true;
    }
    const arg = /^\\[a-z]+\{([^}]*)\}/.exec(line)?.[1] ?? '';
    if (line.startsWith('\\begin')) {
      const h = fs.open('/p/doc.aux', TEX);
      if (h >= 0) {
        for (let l = this.#line(h); l !== null; l = this.#line(h)) {
          let m = /^\\newlabel\{([^}]*)\}\{([^}]*)\}/.exec(l);
          if (m) s.labels[m[1]!] = m[2]!;
          m = /^\\newcount\{(\d+)\}/.exec(l);
          if (m) s.count = Number(m[1]);
          m = /^\\bibcite\{([^}]*)\}\{([^}]*)\}/.exec(l);
          if (m) s.cites[m[1]!] = m[2]!;
        }
        fs.close(h);
      }
      s.aux = fs.open('/p/doc.aux', WRITE);
      s.auxPos = 0;
      this.#emit('begin');
    } else if (line.startsWith('\\input{')) {
      if (s.stack.length >= 4) this.#emit('too deep');
      else if (fs.stat(`/p/${arg}.tex`, 'probe')?.kind === 'file') {
        const h = fs.open(`/p/${arg}.tex`, TEX);
        if (h >= 0) s.stack.push(h);
      } else this.#emit(`no ${arg}`);
    } else if (line.startsWith('\\label{')) {
      this.#aux(`\\newlabel{${arg}}{${this.page}}`);
    } else if (line.startsWith('\\ref{')) {
      this.#emit(`ref ${s.labels[arg] ?? '??'}`);
    } else if (line.startsWith('\\step{')) {
      const n = s.count;
      const next = arg === 'conv3' ? Math.min(n + 1, 3) : arg === 'osc' ? 1 - n : n + 1;
      this.#aux(`\\newcount{${next}}`);
      this.#emit(`count ${n}`);
    } else if (line.startsWith('\\cite{')) {
      this.#aux(`\\citation{${arg}}`);
      this.#emit(`cite ${s.cites[arg] ?? '?'}`);
    } else if (line.startsWith('\\bibliography{')) {
      this.#aux(`\\bibdata{${arg}}`);
      const h = fs.open('/p/doc.bbl', TEX);
      if (h >= 0) {
        for (let l = this.#line(h); l !== null; l = this.#line(h)) {
          const m = /^\\bibitem\{([^}]*)\}\{([^}]*)\}/.exec(l);
          if (m) {
            this.#aux(`\\bibcite{${m[1]}}{${m[2]}}`);
            this.#emit(`[${m[2]}] ${m[1]}`);
          }
        }
        fs.close(h);
      } else this.#emit('no bbl');
    } else if (line.startsWith('\\size{')) {
      this.#emit(`size ${fs.stat(`/p/${arg}`, 'full')?.size ?? -1}`);
    } else if (line.startsWith('\\exists{')) {
      this.#emit(`exists ${fs.stat(`/p/${arg}`, 'probe')?.kind ?? 'no'}`);
    } else if (line.startsWith('\\bin{')) {
      const h = fs.open(`/p/${arg}`, READ);
      if (h >= 0) {
        const b = new Uint8Array(fs.size(h));
        fs.read(h, b, 0);
        fs.close(h);
        this.#emit(`bin ${b.length} ${b.reduce((a, x) => (a * 31 + x) % 65521, 7)}`);
      } else this.#emit('bin none');
    } else if (line.startsWith('\\ls')) {
      this.#emit(`ls ${(fs.readdir('/p') ?? []).join(',')}`);
    } else if (line.startsWith('\\today')) {
      this.#emit(`today ${fs.clockRead()}`);
    } else {
      this.#emit(line);
    }
    return true;
  }
}
