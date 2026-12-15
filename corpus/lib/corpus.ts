/**
 * The corpus on disk: list it, load a document's manifest and files, and materialise a document
 * into a scratch directory.
 *
 *   corpus/<name>/manifest.json         a document of docs/12 §6
 *   corpus/local/<name>/manifest.json   the owner's own documents (source kind "external")
 *   $TEXFORGE_CORPUS_LOCAL/<name>/…     the same, kept outside the repository
 *   corpus/.cache/                      generated documents and build outputs (git-ignored)
 */
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateBook300 } from './book300.ts';
import type { Manifest, Schedule } from './manifest.ts';
import { loadManifest } from './manifest.ts';

/** Absolute path of `corpus/`. */
export const CORPUS_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
/** Absolute path of `corpus/.cache/`. */
export const CACHE_DIR = join(CORPUS_DIR, '.cache');

export interface CorpusDocument {
  name: string;
  /** The directory holding `manifest.json`. */
  dir: string;
  manifest: Manifest;
  /** One of the owner's documents, from `corpus/local/` or `$TEXFORGE_CORPUS_LOCAL`. */
  local: boolean;
}

export interface ListOptions {
  /** Include the owner's documents. Default false. */
  local?: boolean;
  /** Only documents with one of these schedules. Default: all. */
  schedules?: readonly Schedule[];
}

function manifestDirs(parent: string): string[] {
  if (!existsSync(parent)) return [];
  return readdirSync(parent, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith('.') && existsSync(join(parent, d.name, 'manifest.json')))
    .map((d) => join(parent, d.name))
    .sort();
}

function load(dir: string, local: boolean): CorpusDocument {
  const manifest = loadManifest(join(dir, 'manifest.json'));
  const name = dir.split(sep).pop() as string;
  if (manifest.name !== name) throw new Error(`${dir}/manifest.json: name "${manifest.name}" does not match its directory "${name}"`);
  return { name, dir, manifest, local };
}

/** Every document of the corpus, sorted by name; the owner's documents last. */
export function listCorpus(options: ListOptions = {}): CorpusDocument[] {
  const docs = manifestDirs(CORPUS_DIR).map((d) => load(d, false));
  if (options.local) {
    const roots = [join(CORPUS_DIR, 'local')];
    if (process.env.TEXFORGE_CORPUS_LOCAL) roots.push(resolve(process.env.TEXFORGE_CORPUS_LOCAL));
    for (const r of roots) for (const d of manifestDirs(r)) docs.push(load(d, true));
  }
  const names = new Set<string>();
  for (const d of docs) {
    if (names.has(d.name)) throw new Error(`two corpus documents are called "${d.name}"`);
    names.add(d.name);
  }
  return options.schedules ? docs.filter((d) => options.schedules?.includes(d.manifest.schedule)) : docs;
}

/** One document by name (the owner's documents included). */
export function getDocument(name: string): CorpusDocument {
  const doc = listCorpus({ local: true }).find((d) => d.name === name);
  if (!doc) throw new Error(`no corpus document called "${name}"`);
  return doc;
}

function expandHome(p: string): string {
  return p === '~' ? homedir() : p.startsWith('~/') ? join(homedir(), p.slice(2)) : p;
}

const ALWAYS_SKIPPED = new Set(['.DS_Store', '.git', 'node_modules', '.cache']);

/** Files under `root`, as sorted project-relative paths with '/' separators. */
function walk(root: string, skip: (rel: string, name: string) => boolean): string[] {
  const out: string[] = [];
  const visit = (dir: string): void => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const abs = join(dir, e.name);
      const rel = relative(root, abs).split(sep).join('/');
      if (ALWAYS_SKIPPED.has(e.name) || skip(rel, e.name)) continue;
      if (e.isDirectory()) visit(abs);
      else if (e.isFile()) out.push(rel);
    }
  };
  visit(root);
  return out.sort();
}

/** SHA-256 over a file set: each path, a NUL, its length, a NUL, its bytes, in path order. */
export function fileSetHash(files: ReadonlyMap<string, Uint8Array>): string {
  const h = createHash('sha256');
  for (const path of [...files.keys()].sort()) {
    const bytes = files.get(path) as Uint8Array;
    h.update(`${path}\0${bytes.length}\0`);
    h.update(bytes);
  }
  return h.digest('hex');
}

const encoder = new TextEncoder();

/**
 * The document's project files, by project-relative path. For a generated document this runs the
 * generator (nothing is written). Documents that live in the TeX tree are not copied: use
 * `projectRoot` and build them in place.
 */
export function documentFiles(doc: CorpusDocument): Map<string, Uint8Array> {
  const src = doc.manifest.source;
  switch (src.kind) {
    case 'files': {
      const files = new Map<string, Uint8Array>();
      for (const rel of walk(doc.dir, (r) => r === 'manifest.json')) files.set(rel, readFileSync(join(doc.dir, rel)));
      return files;
    }
    case 'generated': {
      const files = new Map<string, Uint8Array>();
      for (const [path, text] of generateBook300({ seed: src.seed })) files.set(path, encoder.encode(text));
      return files;
    }
    case 'external': {
      const root = expandHome(src.root);
      const exclude = src.exclude ?? [];
      const files = new Map<string, Uint8Array>();
      for (const rel of walk(root, (r) => exclude.some((x) => r === x || r.startsWith(`${x}/`)))) files.set(rel, readFileSync(join(root, rel)));
      return files;
    }
    case 'texlive':
      throw new Error(`${doc.name} lives in the TeX tree (${src.root}); build it in place, it is not copied`);
  }
}

/**
 * The directory TeXforge would open as the project. For a generated document, the generator's
 * output in `corpus/.cache/<name>/`, written now if it is missing or out of date.
 */
export function projectRoot(doc: CorpusDocument): string {
  const src = doc.manifest.source;
  switch (src.kind) {
    case 'files':
      return doc.dir;
    case 'texlive':
      return src.root;
    case 'external':
      return expandHome(src.root);
    case 'generated': {
      const dir = join(CACHE_DIR, doc.name);
      const files = documentFiles(doc);
      const stamp = join(dir, '.generated');
      const hash = fileSetHash(files);
      if (existsSync(stamp) && readFileSync(stamp, 'utf8').trim() === hash) return dir;
      rmSync(dir, { recursive: true, force: true });
      writeFiles(dir, files);
      writeFileSync(stamp, `${hash}\n`);
      return dir;
    }
  }
}

/** Write a file set under `dir`, creating directories. */
export function writeFiles(dir: string, files: ReadonlyMap<string, Uint8Array | string>): void {
  for (const [rel, data] of files) {
    if (rel.startsWith('/') || rel.split('/').includes('..')) throw new Error(`not a project-relative path: ${rel}`);
    const abs = join(dir, ...rel.split('/'));
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, data);
  }
}

export interface Materialised {
  /** The scratch directory: the project root to build in. */
  root: string;
  /** Absolute path of the main file. For a TeX-tree document, the file in the tree. */
  main: string;
  /** Environment the build needs (e.g. `TEXINPUTS` for a TeX-tree document). */
  env: Record<string, string>;
}

/**
 * Copy a document into `dest` (emptied first) so it can be built without touching the corpus.
 * A TeX-tree document is not copied: `dest` is left empty and `env.TEXINPUTS` points at the tree
 * directory, so the build writes into `dest` and reads from the tree.
 */
export function materialise(doc: CorpusDocument, dest: string, main = doc.manifest.main): Materialised {
  rmSync(dest, { recursive: true, force: true });
  mkdirSync(dest, { recursive: true });
  const src = doc.manifest.source;
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(doc.manifest.build?.env ?? {})) env[k] = v.replaceAll('{root}', projectRoot(doc));
  if (src.kind === 'texlive') {
    if (!statSync(src.root, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`${doc.name}: ${src.root} is not a directory`);
    // Trailing ':' keeps the default search path after the document's own directory.
    env.TEXINPUTS = `${src.root}//:${env.TEXINPUTS ?? ''}`;
    return { root: dest, main: join(src.root, main), env };
  }
  if (src.kind === 'files') {
    for (const rel of walk(doc.dir, (r) => r === 'manifest.json')) {
      const to = join(dest, ...rel.split('/'));
      mkdirSync(dirname(to), { recursive: true });
      cpSync(join(doc.dir, rel), to);
    }
  } else {
    if (src.kind === 'generated') projectRoot(doc); // keep corpus/.cache/<name>/ current
    writeFiles(dest, documentFiles(doc));
  }
  return { root: dest, main: join(dest, ...main.split('/')), env };
}
