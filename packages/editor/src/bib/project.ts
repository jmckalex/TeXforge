/**
 * The project's `.bib` files, for writing in one (docs/09 §7, "Bibliography files"): their keys
 * (a new or pasted key must not be taken), what they use (completion offers names, journals and
 * the like again), and whether the documents load biblatex (which types and fields to offer).
 * Open files are read as they stand, the rest from the disk; each file is scanned once per text
 * (an open file at most every few seconds while it is typed in); never on a keystroke's path.
 */

import { Facet } from '@codemirror/state';
import type { PackedBib } from '../assist/bib.ts';
import type { IndexApi, OpenBuffer } from '../assist/project-index.ts';
import type { KeyPatterns } from './key.ts';
import { scanBib } from './scan.ts';
import type { Dialect } from './types.ts';
import { collectValues, mergeValues, type BibValues } from './values.ts';

const BIB = /\.bib$/i;
const MAX_FILES = 64;
const MAX_BYTES = 8 * 1024 * 1024;
/** An open file typed in is scanned again at most this often. */
const OPEN_RESCAN_MS = 3000;

export interface BibProjectData {
  /** Every file's collection, by path. */
  files: ReadonlyMap<string, BibValues>;
  /** All of them as one. */
  all: BibValues;
  /** Keys of the bibliographies the documents name, besides (completion's index; some may be outside the project). */
  named: readonly string[];
  /** biblatex when a document loads it, BibTeX otherwise; null when no document was read. */
  dialect: Dialect | null;
}

export interface BibProjectSource {
  api: IndexApi;
  buffers(): Iterable<OpenBuffer>;
  /** The packages the project's documents load (completion's index). */
  packages?(): Promise<string[]>;
  /** The bibliographies the documents name, as completion's index has them. */
  named?(): readonly PackedBib[];
  /** The file shown. */
  file?(): string | null;
}

/** The keys of a packed bibliography (bib panel's form), each `key \x01 …` entry's first part. */
function packedKeys(p: PackedBib): string[] {
  const out: string[] = [];
  for (let i = 0; i < p.count; i++) {
    const s = p.dStarts[i]!;
    const e = p.display.indexOf('\x01', s);
    out.push(p.display.slice(s, e < 0 ? p.dStarts[i + 1]! : e));
  }
  return out;
}

export class BibProject {
  readonly #src: BibProjectSource;
  readonly #files = new Map<string, { text: unknown; time: number; values: BibValues }>();
  #listing: Promise<string[]> | null = null;
  readonly #stale = new Set<string>();
  #latest: BibProjectData | null = null;
  #pending: Promise<BibProjectData> | null = null;
  readonly #packed = new WeakMap<PackedBib, string[]>();
  /** `bib.fieldOrder`, read by Tidy, templates and pastes. */
  fieldOrder: string[] = [];
  /** `bib.layOutPastes`: pasted entries are written in the file's layout. */
  layOutPastes = true;
  /** `bib.keyPattern*`: the patterns new keys are made from (key.ts `makeKey`); undefined: `%a%y%t`. */
  keyPatterns: KeyPatterns | undefined = undefined;

  constructor(src: BibProjectSource) {
    this.#src = src;
    const on = src.api.on?.bind(src.api);
    on?.('files-changed', ((p: { paths: string[]; listing: boolean }) => {
      for (const f of p.paths) if (BIB.test(f)) this.#stale.add(f);
      if (p.listing) this.#listing = null;
    }) as (payload: unknown) => void);
    on?.('project', (() => {
      this.#listing = null;
      this.#files.clear();
    }) as (payload: unknown) => void);
  }

  /** The file shown (whose field names completion offers as "In this file"). */
  file(): string | null {
    return this.#src.file?.() ?? null;
  }

  /** The newest data, or null before the first read (what a command uses at once). */
  latest(): BibProjectData | null {
    return this.#latest;
  }

  async #list(): Promise<string[]> {
    this.#listing ??= (async () => {
      const list = (await this.#src.api.project?.files?.().catch(() => [])) ?? [];
      return list.filter((f) => BIB.test(f.path) && (f.size ?? 0) <= MAX_BYTES).slice(0, MAX_FILES).map((f) => f.path);
    })();
    return this.#listing;
  }

  /** Read what changed and gather it (one read at a time; callers share it). */
  data(): Promise<BibProjectData> {
    this.#pending ??= this.#read().finally(() => {
      this.#pending = null;
    });
    return this.#pending;
  }

  async #read(): Promise<BibProjectData> {
    const files = new Map<string, BibValues>();
    const now = Date.now();
    const open = new Map<string, OpenBuffer>();
    for (const b of this.#src.buffers()) if (BIB.test(b.file)) open.set(b.file, b);
    for (const [path, b] of open) {
      const known = this.#files.get(path);
      if (known && (known.text === b.doc || now - known.time < OPEN_RESCAN_MS)) {
        files.set(path, known.values);
        continue;
      }
      const values = collectValues(scanBib(b.doc.toString()));
      this.#files.set(path, { text: b.doc, time: now, values });
      files.set(path, values);
    }
    for (const path of await this.#list()) {
      if (open.has(path)) continue;
      const known = this.#files.get(path);
      if (known && typeof known.text === 'string' && !this.#stale.has(path)) {
        files.set(path, known.values);
        continue;
      }
      const text = (await this.#src.api.fs?.read(path).catch(() => null))?.text;
      if (typeof text !== 'string') continue;
      this.#stale.delete(path);
      const values = collectValues(scanBib(text));
      this.#files.set(path, { text, time: now, values });
      files.set(path, values);
    }
    const named: string[] = [];
    for (const p of this.#src.named?.() ?? []) {
      let keys = this.#packed.get(p);
      if (!keys) this.#packed.set(p, (keys = packedKeys(p)));
      named.push(...keys);
    }
    let dialect: Dialect | null = this.#latest?.dialect ?? null;
    const packages = await this.#src.packages?.().catch(() => null);
    if (packages) dialect = packages.includes('biblatex') ? 'biblatex' : packages.length > 0 ? 'bibtex' : dialect;
    this.#latest = { files, all: mergeValues([...files.values()]), named, dialect };
    return this.#latest;
  }
}

/** Every key in use: the project's `.bib` files' and the named bibliographies', in lower case. */
export function takenKeys(d: BibProjectData | null, except?: { path: string }): Set<string> {
  const out = new Set<string>();
  if (!d) return out;
  for (const [path, v] of d.files) if (path !== except?.path) for (const k of v.keys) out.add(k.toLowerCase());
  for (const k of d.named) out.add(k.toLowerCase());
  return out;
}

/** The project's `.bib` files and the `bib.*` settings, for every state (EditorAssist gives it; bib/write.ts reads it). */
export const bibProjectHost = Facet.define<BibProject | null, BibProject | null>({ combine: (v) => v.find((x) => x !== null) ?? null });
