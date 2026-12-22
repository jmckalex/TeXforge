/**
 * What completion knows of the whole project (docs/09 §7, "Assistance"): every `.tex` file's
 * scan (project-scan.ts), from the open buffers as they are now and from the disk for the rest,
 * and the bibliographies the document names, which main reads and parses off the interface
 * thread (packages/app/src/main/assist/bib-service.ts) and hands over packed.
 *
 * Open buffers are scanned again only when their text changed (CodeMirror's documents are
 * immutable: the same object means the same text). Files on disk are read once and again when
 * main says they changed. Everything here is asynchronous and never on a keystroke's path.
 */

import type { Text } from '@codemirror/state';
import type { PackedBib } from './bib.ts';
import type { BibSource, LabelOption } from './completion.ts';
import type { ProjectCommands } from './engine-names.ts';
import { scanFile, type FileScan } from './project-scan.ts';

/** What main answers for one bibliography name (shared/assist-api.ts in the app, structurally). */
export interface BibResult {
  name: string;
  path: string | null;
  status: 'ok' | 'same' | 'missing' | 'refused' | 'error';
  message?: string;
  stamp?: string;
  packed?: PackedBib;
  count?: number;
}

/** The parts of `window.texforge` the index uses; all optional (tests give stubs). */
export interface IndexApi {
  project?: {
    current(): Promise<{ root: string; main: string | null } | null>;
    files?(): Promise<Array<{ path: string; kind?: string; size?: number }>>;
  };
  fs?: { read(path: string): Promise<{ text: string }> };
  on?(event: 'files-changed' | 'project' | 'settings', listener: (payload: unknown) => void): () => void;
  assist?: {
    bibs(names: string[], known: Record<string, string>): Promise<BibResult[]>;
    onBibChanged?(listener: (path: string) => void): () => void;
  };
}

export interface OpenBuffer {
  file: string;
  doc: Text;
}

const TEX = /\.(tex|ltx|sty|cls|dtx)$/i;
const MAX_FILES = 600;
const MAX_BYTES = 4 * 1024 * 1024;

export class ProjectIndex implements BibSource {
  readonly #api: IndexApi;
  readonly #buffers: () => Iterable<OpenBuffer>;
  readonly #open = new Map<string, { doc: Text; scan: FileScan }>();
  readonly #disk = new Map<string, FileScan>();
  #listing: Promise<string[]> | null = null;
  #reading: Promise<void> | null = null;
  #stale = new Set<string>();
  #main: string | null = null;
  #bibs = new Map<string, { stamp: string; packed: PackedBib }>();
  #bibOrder: string[] = [];
  #bibNames = '';
  #bibStale = true;
  #bibPending: Promise<void> | null = null;
  #bibProblems: BibResult[] = [];
  /** The names the document gives each bibliography, by path. */
  #bibNameOf = new Map<string, string>();
  /** The document names its bibliographies (else every `.bib` of the project stands in). */
  #bibNamed = false;
  #unsubscribe: Array<() => void> = [];

  constructor(api: IndexApi, buffers: () => Iterable<OpenBuffer>) {
    this.#api = api;
    this.#buffers = buffers;
    const on = api.on?.bind(api);
    if (on) {
      this.#unsubscribe.push(
        on('files-changed', ((p: { paths: string[]; listing: boolean }) => {
          for (const f of p.paths) {
            if (TEX.test(f)) this.#stale.add(f);
            if (/\.bib$/i.test(f)) this.#bibStale = true;
          }
          if (p.listing) this.#listing = null;
        }) as (payload: unknown) => void),
        on('project', ((p: { main: string | null }) => {
          this.#main = p.main;
          this.#listing = null;
          this.#disk.clear();
          this.#bibStale = true;
        }) as (payload: unknown) => void),
      );
    }
    const off = api.assist?.onBibChanged?.(() => {
      this.#bibStale = true;
    });
    if (off) this.#unsubscribe.push(off);
  }

  dispose(): void {
    for (const u of this.#unsubscribe) u();
  }

  /** Read and scan the project's files ahead of the first completion. */
  warm(): void {
    void this.scans().then(() => this.refresh());
  }

  // ---------------------------------------------------------------- scans

  #scanOpen(): Map<string, FileScan> {
    const out = new Map<string, FileScan>();
    for (const b of this.#buffers()) {
      if (!TEX.test(b.file)) continue;
      const known = this.#open.get(b.file);
      if (known && known.doc === b.doc) {
        out.set(b.file, known.scan);
        continue;
      }
      const scan = scanFile(b.doc.toString(), b.file);
      this.#open.set(b.file, { doc: b.doc, scan });
      out.set(b.file, scan);
    }
    return out;
  }

  async #files(): Promise<string[]> {
    this.#listing ??= (async () => {
      const p = await this.#api.project?.current().catch(() => null);
      if (p) this.#main = p.main;
      const list = (await this.#api.project?.files?.().catch(() => [])) ?? [];
      return list.filter((f) => TEX.test(f.path) && (f.size ?? 0) <= MAX_BYTES).slice(0, MAX_FILES).map((f) => f.path);
    })();
    return this.#listing;
  }

  /** Every `.tex` file's scan: open buffers as they are, the rest as on disk. Main file first. */
  async scans(): Promise<FileScan[]> {
    const files = await this.#files();
    const open = this.#scanOpen();
    const missing = files.filter((f) => !open.has(f) && (!this.#disk.has(f) || this.#stale.has(f)));
    if (missing.length > 0 && this.#api.fs) {
      this.#reading ??= (async () => {
        for (const f of missing) {
          try {
            const r = await this.#api.fs!.read(f);
            this.#disk.set(f, scanFile(r.text, f));
          } catch {
            this.#disk.delete(f);
          }
          this.#stale.delete(f);
        }
      })().finally(() => {
        this.#reading = null;
      });
      await this.#reading;
    }
    const all = new Map<string, FileScan>();
    for (const f of files) {
      const s = open.get(f) ?? this.#disk.get(f);
      if (s) all.set(f, s);
    }
    for (const [f, s] of open) all.set(f, s);
    const main = this.#main;
    return [...all.entries()].sort((a, b) => (a[0] === main ? -1 : b[0] === main ? 1 : 0)).map(([, s]) => s);
  }

  async labels(): Promise<LabelOption[]> {
    const out: LabelOption[] = [];
    const seen = new Set<string>();
    for (const s of await this.scans()) {
      for (const l of s.labels) {
        if (seen.has(l.key)) continue;
        seen.add(l.key);
        out.push({ key: l.key, ...(l.context ? { context: l.context } : {}), ...(l.kind ? { kind: l.kind } : {}) });
      }
    }
    return out;
  }

  async environments(): Promise<{ packages: string[]; defined: string[]; used: string[] }> {
    const packages = new Set<string>();
    const defined = new Set<string>();
    const used = new Set<string>();
    for (const s of await this.scans()) {
      for (const p of s.packages) packages.add(p);
      for (const d of s.defined) defined.add(d);
      for (const u of s.used) used.add(u);
    }
    return { packages: [...packages], defined: [...defined], used: [...used] };
  }

  #commands: { scans: FileScan[]; value: ProjectCommands } | null = null;

  /**
   * The commands the project defines, and how often each command is written, across the project:
   * the same object while no file's scan has changed (completion makes its list once for each).
   */
  async commands(): Promise<ProjectCommands> {
    const scans = await this.scans();
    const kept = this.#commands;
    if (kept && kept.scans.length === scans.length && kept.scans.every((s, i) => s === scans[i])) return kept.value;
    const defined = new Set<string>();
    const counts = new Map<string, number>();
    for (const s of scans) {
      for (const c of s.commands) defined.add(c);
      for (const [c, k] of s.uses) counts.set(c, (counts.get(c) ?? 0) + k);
    }
    this.#commands = { scans, value: { defined, counts } };
    return this.#commands.value;
  }

  /** The first folder of the main file's `\graphicspath`, or null. */
  async graphicsPath(): Promise<string | null> {
    if (this.#main === null) await this.#files();
    const main = this.#main;
    if (main === null) return null;
    let text: string | null = null;
    for (const b of this.#buffers()) if (b.file === main) text = b.doc.toString();
    if (text === null) text = (await this.#api.fs?.read(main).catch(() => null))?.text ?? null;
    const m = text ? /^[^%\n]*\\graphicspath\s*\{\s*\{([^{}]*)\}/m.exec(text) : null;
    return m ? m[1]!.trim() || null : null;
  }

  // ---------------------------------------------------------------- bibliographies

  current(): readonly PackedBib[] {
    return this.#bibOrder.map((p) => this.#bibs.get(p)?.packed).filter((p): p is PackedBib => p !== undefined);
  }

  /** The bibliographies read, in order: each one's path, the name the document gives it, its packed entries. */
  bibFiles(): Array<{ path: string; name: string; packed: PackedBib }> {
    const out: Array<{ path: string; name: string; packed: PackedBib }> = [];
    for (const p of this.#bibOrder) {
      const b = this.#bibs.get(p);
      if (b) out.push({ path: p, name: this.#bibNameOf.get(p) ?? p, packed: b.packed });
    }
    return out;
  }

  /** Whether the bibliographies are the ones the document names (not every `.bib` of the project, for want of names). */
  get bibNamed(): boolean {
    return this.#bibNamed;
  }

  /** Why some bibliography gives no keys (missing, outside and not allowed), for a notice. */
  problems(): readonly BibResult[] {
    return this.#bibProblems;
  }

  /** Ask main for the bibliographies when the names changed or a file did; `force`: in any case. */
  refresh(force = false): Promise<void> | null {
    if (this.#bibPending) return force ? this.#bibPending.then(() => this.refresh(true) ?? undefined) : this.#bibPending;
    if (force) this.#bibStale = true;
    if (!this.#api.assist) return null;
    // the names may have changed with the last keystrokes: compare them first (cheap: open buffers rescanned only if changed)
    this.#bibPending = (async () => {
      const scans = await this.scans();
      let names = [...new Set(scans.flatMap((s) => s.bibliographies))];
      const named = names.length > 0;
      if (names.length === 0) {
        const list = (await this.#api.project?.files?.().catch(() => [])) ?? [];
        names = list.filter((f) => /\.bib$/i.test(f.path)).map((f) => f.path);
      }
      const key = names.join('\n');
      this.#bibNamed = named;
      if (key === this.#bibNames && !this.#bibStale) return;
      const known: Record<string, string> = {};
      for (const [p, b] of this.#bibs) known[p] = b.stamp;
      this.#bibStale = false;
      const results = await this.#api.assist!.bibs(names, known);
      const order: string[] = [];
      const problems: BibResult[] = [];
      for (const r of results) {
        if (r.status === 'ok' && r.path && r.packed && r.stamp) {
          this.#bibs.set(r.path, { stamp: r.stamp, packed: r.packed });
          order.push(r.path);
        } else if (r.status === 'same' && r.path && this.#bibs.has(r.path)) order.push(r.path);
        else problems.push(r);
        if (r.path) this.#bibNameOf.set(r.path, r.name);
      }
      for (const p of [...this.#bibs.keys()]) if (!order.includes(p)) this.#bibs.delete(p);
      this.#bibOrder = order;
      this.#bibProblems = problems;
      this.#bibNames = key;
    })()
      .catch(() => undefined)
      .finally(() => {
        this.#bibPending = null;
      });
    return this.#bibPending;
  }
}
