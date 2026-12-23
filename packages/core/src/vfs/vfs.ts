/**
 * The VFS (docs/05): what the engine sees as its file system, served synchronously through
 * `EngineFs`, with every answer that depends on the world recorded in the journal.
 *
 * Resolution order for a path under /p (§1): the overlay (this run's writes), the generation,
 * then the project (editor buffers over the disk) unless the path is generated. /t/<n> are the
 * trees, /v the engine's cache (written through, never journalled, never rolled back), /tmp
 * scratch in the overlay.
 *
 * What is journalled: answers from the world under /p and /t. Not journalled: answers from the
 * overlay (functions of the run's own earlier state), /tmp's empty world, /v (a cache valid in any
 * world, docs/04 §10), and line or byte reads of tree files (a tree file cannot change while its
 * fingerprint stands, and the open that bound the handle already depends on the fingerprint).
 */
import type { EngineFs, FileChange, FileStat, OpenFlags, StatReason } from '@texforge/protocol';
import { Errno } from '@texforge/protocol';
import { Generation } from '../generation/generation.ts';
import { describeChange, sameBytes } from '../journal/change.ts';
import type { FileKey, ProbeAnswer, Resolution } from '../journal/entries.ts';
import { listAnswer } from '../journal/entries.ts';
import { Journal } from '../journal/journal.ts';
import type { JournalSave, ReadSeq } from '../journal/journal.ts';
import { scanLine } from '../journal/lines.ts';
import { applyEdits, Content, EMPTY } from './content.ts';
import { xxh64Hex } from './hash.ts';
import type { DiskSource, WritableDisk } from './disk.ts';
import { CachedTree, ProjectLayer, RecentBytes } from './layers.ts';
import type { TreeRead } from './layers.ts';
import { Overlay, OverlayNode, Stream } from './overlay.ts';
import type { OverlayMark, WriteBelowMark } from './overlay.ts';
import { classify, normalize, parentPath, projectPath } from './paths.ts';
import type { Mount } from './paths.ts';
import type { OutsideAccess } from './outside.ts';

/**
 * docs/05 §1: `<jobname>.<ext>` for these is generated. Every `.aux` is generated too. Not the
 * tools' finished outputs that a project may ship (`.bbl`, `.ind`, `.gls`): those are read from
 * the folder until a tool has produced one into a generation.
 */
export const GENERATED_EXTENSIONS: readonly string[] = [
  'aux', 'toc', 'lof', 'lot', 'out', 'log', 'nav', 'snm', 'vrb', 'idx', 'ilg', 'glo',
  'glg', 'bcf', 'run.xml', 'blg', 'synctex', 'brf', 'fls', 'fdb_latexmk',
];

/**
 * What graphicx tries for a picture named without an ending, one ending at a time over the whole
 * search path: pdfTeX's and LuaTeX's order, with epstopdf's EPS last.
 */
const PICTURE_ENDINGS: readonly string[] = ['pdf', 'png', 'jpg', 'mps', 'jpeg', 'jbig2', 'jb2', 'eps'];

/** The first journal entry that is invalid in the world as it now is, or null if none is. */
export type Invalidation = { journalIndex: number; cause: string } | null;

/** docs/05 §8: called by the conductor when the world changes. */
export interface World {
  /** Files changed (docs/03 §2). Edits are in the old version's offsets. */
  apply(changes: readonly FileChange[]): Invalidation;
  /** The time the engine is told, seconds since 1970 (`tf.now`). */
  setClock(seconds: number): Invalidation;
  /** Tree `tree` has a new fingerprint (a package was installed). */
  treeChanged(tree: number, fingerprint: string): Invalidation;
}

export interface VfsOptions {
  /** The project folder, /p. Read, never written. */
  project: DiskSource;
  /** The TeX trees, /t/0, /t/1, … in search order. */
  trees?: readonly DiskSource[];
  treeFingerprints?: readonly string[];
  /** The engine's writable cache tree, /v. */
  cache?: WritableDisk;
  /** The job name: `<jobname>.aux` and its siblings are generated. */
  jobname: string;
  /**
   * Other job names whose `<name>.aux` and siblings are generated too: a TikZ figure job's VFS
   * (figures/job.ts) treats the main job's files as the main job's VFS does, so that a path the
   * figure job reads resolves in it as in the main run.
   */
  otherJobs?: readonly string[];
  /** Added to GENERATED_EXTENSIONS (the project file can extend the set). */
  generatedExtensions?: readonly string[];
  /** `tf.now`, seconds since 1970. */
  clock?: number;
  /** Generation 0: what the cache held for the project. */
  generation?: Generation;
  /** What a write below a checkpoint mark does (overlay.ts). Default 'copy'. */
  writeBelowMark?: WriteBelowMark;
  /** The engine's `tf.clock`, to stamp journal entries. */
  engineClock?: () => number;
  /**
   * Overlay paths never promoted into a generation: outputs no run reads, too large to copy every
   * pass. Default `<jobname>.pdf`, `<jobname>.synctex`, `<jobname>.synctex.gz`.
   */
  promoteExclude?: readonly string[];
  /**
   * Files outside the project (vfs/outside.ts): host paths not under /p, /t, /tmp or /v, read as
   * this allows, journalled like project files, never written. Absent: none is found (as before).
   * In confined mode `project` should be `outside.project(disk)`, which refuses links out.
   */
  outside?: OutsideAccess;
  /** The engine asked for a path outside the project that `outside` does not allow (confined mode). */
  onOutsideMiss?: (path: string) => void;
  /**
   * The engine read a file that is there and could not be read (`DiskSource.failure`'s code: its
   * permissions, a protected folder, a cloud provider's file not on this computer), which it is
   * given as empty. Called at each handle's first read of it.
   */
  onUnreadable?: (path: string, code: string) => void;
  /** Bytes of recently used font files the trees keep (layers.ts `RecentBytes`; default 64 MiB). */
  recentFontBytes?: number;
}

type WorldTarget = { t: 'world'; layer: 'proj' | 'gen' | 'tree' | 'out'; path: string; key: FileKey; tree: number };
interface CacheFile {
  rel: string;
  data: Stream;
  dirty: boolean;
  /**
   * Created or truncated by this open: not on disk until `close`, which writes it whole (an
   * engine stopped between open and close leaves the cache as it was, never an empty file).
   */
  fresh: boolean;
}
type Target = WorldTarget | { t: 'overlay'; node: OverlayNode } | { t: 'cache'; file: CacheFile };

interface HandleRec {
  readonly id: number;
  readonly path: string;
  readonly flags: Readonly<OpenFlags>;
  readonly target: Target;
  readonly readable: boolean;
  readonly writable: boolean;
  /** Reads of this handle are journalled (a world file under /p). */
  readonly seq: ReadSeq | null;
  /** The frontier: the offset after the last line `readLine` returned. */
  linePos: number;
  /** A `whole` entry exists for this handle. */
  whole: boolean;
  /** A size entry exists for this handle. */
  sized: boolean;
  /** Its file could not be read, and the VFS's owner was told (`VfsOptions.onUnreadable`). */
  unreadable?: true;
}

/**
 * The VFS's half of a checkpoint's host state (docs/05 §8): journal index, overlay marks, open
 * handles with positions. Opaque apart from `journalIndex`. The engine's own half (its stream
 * table) is `EngineHostState` in protocol; the conductor keeps the two together.
 */
export class HostState {
  /** Entries before this index are what the engine had been told at the checkpoint. */
  readonly journalIndex: number;
  /** @internal */ readonly owner: object;
  /** @internal */ readonly serial: number;
  /** @internal */ readonly tailUid: number;
  /** @internal */ readonly handles: readonly HandleRec[];
  /** @internal */ readonly nextHandle: number;
  /** @internal */ readonly overlay: OverlayMark;

  constructor(owner: object, serial: number, journalIndex: number, tailUid: number, handles: readonly HandleRec[], nextHandle: number, overlay: OverlayMark) {
    this.owner = owner;
    this.serial = serial;
    this.journalIndex = journalIndex;
    this.tailUid = tailUid;
    this.handles = handles;
    this.nextHandle = nextHandle;
    this.overlay = overlay;
  }

  /** Open handles at the checkpoint, with their frontiers (for diagnostics and tests). */
  get openHandles(): ReadonlyArray<{ handle: number; path: string; position: number }> {
    return this.handles.map((h) => ({ handle: h.id, path: h.path, position: h.linePos }));
  }
}

/** What a tool between passes sees (generation/tools.ts): the world with a given generation. */
export interface WorldView {
  read(path: string): Uint8Array | null;
  kind(path: string): 'file' | 'dir' | null;
  list(dir: string): string[] | null;
  /**
   * Files outside the project (vfs/outside.ts): for a path a tool names (relative to /p, or a host
   * path), the host path to report if it exists and is not allowed (confined mode), else null.
   */
  denied?(path: string): string | null;
  /**
   * For a path `read` gave null: why, if a file is there that could not be read (`DiskSource.failure`'s
   * code), else null.
   */
  failure?(path: string): string | null;
  /** The project folder's host path, when files outside it can be read: tools mount /p there too. */
  root?: string;
}

const ABSENT: Resolution = { layer: 'absent' };
const DIR: Resolution = { layer: 'dir' };

function kindOf(r: Resolution): 'absent' | 'file' | 'dir' {
  return r.layer === 'absent' ? 'absent' : r.layer === 'dir' ? 'dir' : 'file';
}

function sameResolution(a: Resolution, b: Resolution): boolean {
  if (a.layer !== b.layer) return false;
  return !('key' in a) || a.key === (b as { key: FileKey }).key;
}

/**
 * What a stat with reason 'digits' depends on besides existence and kind: the number of decimal
 * digits of a file's size (docs/05 §5, level 1). Null where that is not all: not a file, or a size
 * of ten digits or more, which TeX's integers do not hold, so that its value is seen (a full stat).
 */
export function digitsOf(st: FileStat | null): number | null {
  return st !== null && st.kind === 'file' && st.size < 1e9 ? String(st.size).length : null;
}

function sameStat(a: FileStat | null, b: FileStat | null): boolean {
  if (a === null || b === null) return a === b;
  return a.kind === b.kind && a.size === b.size && a.mtime === b.mtime;
}

function sameNames(a: readonly string[] | null, b: readonly string[] | null): boolean {
  if (a === null || b === null) return a === b;
  return a.length === b.length && a.every((n, i) => n === b[i]);
}

/** Ancestors of an engine path below the mount root, nearest first: '/p/a/b/c' → '/p/a/b', '/p/a'. */
function ancestorsBelow(path: string, root: string): string[] {
  const out: string[] = [];
  for (let p = parentPath(path); p.length > root.length && p.startsWith(root + '/'); p = parentPath(p)) out.push(p);
  return out;
}

interface Answers {
  res: Resolution;
  stat: FileStat | null;
}

export class Vfs implements EngineFs, World {
  readonly journal = new Journal();
  readonly project: ProjectLayer;
  readonly trees: CachedTree[];
  readonly cache: WritableDisk | null;
  readonly jobname: string;
  readonly #otherJobs: readonly string[];
  /** Pending requests' keys (`recordPendingTool`) and the outputs held back from a candidate while they wait. */
  readonly #heldBack = new Map<string, readonly string[]>();
  readonly overlay: Overlay;
  /** The state before anything was read or written: rolling back to it starts from scratch. */
  readonly initial: HostState;

  readonly #fingerprints: string[];
  readonly #outside: OutsideAccess | null;
  /** Files outside the project, as read (cached until `refresh`). */
  readonly #out: CachedTree | null;
  /** The project folder's host path, split, and as a prefix: climbing out of /p continues there. */
  readonly #rootSegs: string[] | null;
  readonly #roots: string[];
  readonly #onMiss: ((path: string) => void) | null;
  /**
   * Outside paths the engine or a tool looked at, and project files read through a link out of the
   * project folder: what the session watches (`watched`). Never shrinks: watching too much is harmless.
   */
  readonly #seen = new Set<string>();
  /**
   * Engine paths of files found there and unreadable (`DiskSource.failure`): watched, whether in
   * the project or not, so that the run that follows their becoming readable reads them
   * (`outsideDiffers`, `outsideChanged`). Never forgotten: a path watched for nothing is harmless.
   */
  readonly #unreadable = new Set<string>();
  #onUnreadable: ((path: string, code: string) => void) | null = null;
  /**
   * Confined: project paths through a link out of the folder that may not be read, and the file
   * there to report, as first seen (the project's disk source hides it; `outsideDiffers` asks again).
   */
  readonly #deniedFile = new Map<string, string | null>();
  #outsideEpoch = 0;
  readonly #generatedExt: Set<string>;
  readonly #promoteExclude: Set<string>;
  #gen: Generation;
  #now: number;
  #handles = new Map<number, HandleRec>();
  /**
   * The content a handle on a tree file reads, held while the handle is open (a tree keeps a
   * font file's bytes only while recently used: two fonts read in turn must not be read again at
   * every call). Not part of the handles saved with a mark, so that no saved state holds a font.
   */
  #pins = new Map<number, Content>();
  #nextHandle = 1;
  #invalidFrom: number | null = null;
  #invalidCause = '';
  #editCount = 0;
  #serial = 0;
  #dead: Array<[number, number]> = [];

  constructor(options: VfsOptions) {
    this.project = new ProjectLayer(options.project);
    const recent = new RecentBytes(options.recentFontBytes);
    this.trees = (options.trees ?? []).map((t) => new CachedTree(t, { recent }));
    this.#fingerprints = [...(options.treeFingerprints ?? this.trees.map(() => ''))];
    this.#outside = options.outside ?? null;
    this.#out = this.#outside ? new CachedTree(this.#outside.disk) : null;
    this.#rootSegs = this.#outside ? this.#outside.root.split('/').filter(Boolean) : null;
    this.#roots = this.#outside ? [...new Set([this.#outside.root, this.#outside.realRoot])] : [];
    this.#onMiss = options.onOutsideMiss ?? null;
    this.#onUnreadable = options.onUnreadable ?? null;
    this.cache = options.cache ?? null;
    this.jobname = options.jobname;
    this.#otherJobs = options.otherJobs ?? [];
    this.#generatedExt = new Set([...GENERATED_EXTENSIONS, ...(options.generatedExtensions ?? [])]);
    this.#promoteExclude = new Set(
      (options.promoteExclude ?? [`${options.jobname}.pdf`, `${options.jobname}.synctex`, `${options.jobname}.synctex.gz`]).map(
        (p) => normalize(p),
      ),
    );
    this.#gen = options.generation ?? Generation.empty();
    this.#now = options.clock ?? 0;
    this.overlay = new Overlay(options.writeBelowMark ?? 'copy');
    if (options.engineClock) this.journal.clockSource = options.engineClock;
    this.initial = this.mark();
  }

  /**
   * An engine path, normalised: a path that climbs out of /p continues from the project folder's
   * parent (with `outside`), and a host path into the project folder is the project's own (/p/…),
   * so that it reads the editor's buffers like any project file.
   */
  #norm(path: string): string {
    const p = normalize(path, this.#rootSegs);
    if (!this.#outside || p.startsWith('/p/') || p === '/p') return p;
    for (const r of this.#roots) if (p === r || p.startsWith(r + '/')) return '/p' + p.slice(r.length);
    return p;
  }

  /**
   * Whether `path` (normalised) is outside the project and not allowed, with a file there: the
   * host path to report, or null. As the VFS has read the disk (`fresh`: as the disk is now): a
   * file coming or going there is a change it hears of (`outsideChanged`), as for any other file.
   */
  #denied(p: string, m: Mount | null, fresh = false): string | null {
    const a = this.#outside;
    if (!a || !m) return null;
    // Only a file that exists: allowing a missing one would change nothing.
    if (m.m === 'o') return !a.allowed(p) && (fresh ? a.disk.stat(m.rel)?.kind : this.#out!.kind(m.rel)) === 'file' ? p : null;
    if (m.m === 'p' && m.rel !== '' && !this.isGenerated(p) && this.project.overrides.get(m.rel) === undefined) {
      const d = (this.project.disk.source as { denied?: (rel: string) => string | null }).denied;
      if (!d) return null;
      const known = fresh ? undefined : this.#deniedFile.get(p);
      if (known !== undefined) return known;
      const r = d(m.rel);
      if (!fresh && !a.inProject(a.root + p.slice(2))) this.#deniedFile.set(p, r);
      return r;
    }
    return null;
  }

  /** Confined: whether the VFS saw a file it may not read at project path `p` (through a link out). */
  deniedFileSeen(p: string): boolean | undefined {
    const r = this.#deniedFile.get(p);
    return r === undefined ? undefined : r !== null;
  }

  /** The engine was told `path` does not exist: report it if that is because it is not allowed. */
  #noteAbsent(p: string, m: Mount | null, res: Resolution): void {
    if (!this.#onMiss || res.layer !== 'absent') return;
    const d = this.#denied(p, m);
    if (d) this.#onMiss(d);
  }

  // ================================================================== state

  get generation(): Generation {
    return this.#gen;
  }

  /** `tf.now`. */
  get clock(): number {
    return this.#now;
  }

  /** Counts changes to the world other than promotions: an edit, the clock, a tree. */
  get editCount(): number {
    return this.#editCount;
  }

  /** The first invalid journal index since the last rollback, or null. */
  get invalidation(): Invalidation {
    return this.#invalidFrom === null ? null : { journalIndex: this.#invalidFrom, cause: this.#invalidCause };
  }

  get openHandleCount(): number {
    return this.#handles.size;
  }

  /** The open handles: what each is bound to and its frontier. Changes nothing. */
  handles(): Array<{ handle: number; path: string; binding: 'proj' | 'gen' | 'tree' | 'out' | 'overlay' | 'cache'; position: number }> {
    return [...this.#handles.values()].map((h) => ({
      handle: h.id,
      path: h.path,
      binding: h.target.t === 'world' ? h.target.layer : h.target.t,
      position: h.linePos,
    }));
  }

  /** The client version of a project file last applied (for `Page.versions`). */
  versionOf(file: string): number | undefined {
    return this.project.versions.get(projectPath(file).slice(3));
  }

  /**
   * What this run has written at `path` so far: a view into the overlay, valid until the next
   * write or rollback. Null if the overlay holds nothing there (or this run deleted it).
   */
  overlayFile(path: string): Uint8Array | null {
    return this.overlay.lookup(normalize(path))?.stream.view() ?? null;
  }

  /**
   * Replace the `remove` bytes at `position` of what this run has written at `path` with `bytes`,
   * in a new stream (the checkpoints' marks keep the old one). False if nothing is there or it is
   * shorter. For the job's date in the log's first line, on a restore on another day
   * (engine-host.ts), which moves the engine's position in the file by the difference.
   */
  spliceOverlay(path: string, position: number, remove: number, bytes: Uint8Array): boolean {
    const node = this.overlay.lookup(normalize(path));
    if (!node || position < 0 || remove < 0 || position + remove > node.stream.length) return false;
    const old = node.stream.view();
    const s = node.stream.copy(old.length - remove + bytes.length);
    s.bytes.set(bytes, position);
    s.bytes.set(old.subarray(position + remove), position + bytes.length);
    node.stream = s;
    return true;
  }

  // ================================================================== resolution

  /** docs/05 §1, hidden files: resolved only through the overlay and the generation. */
  isGenerated(path: string, gen: Generation = this.#gen): boolean {
    if (!path.startsWith('/p/')) return false;
    if (gen.everHeld(path)) return true;
    const rel = path.slice(3);
    if (rel.endsWith('.aux')) return true;
    for (const name of [this.jobname, ...this.#otherJobs]) {
      const j = name + '.';
      if (rel.startsWith(j) && this.#generatedExt.has(rel.slice(j.length))) return true;
    }
    return false;
  }

  /** Where `path` resolves in the world (no overlay), with generation `gen`. */
  #resolve(path: string, gen: Generation = this.#gen, m: Mount | null = classify(path)): Resolution {
    if (!m) return ABSENT;
    switch (m.m) {
      case 'fixed':
        return DIR;
      case 'p': {
        if (gen.has(path)) return { layer: 'gen', key: 'gen:' + path };
        const genDir = gen.isDir(path);
        if (this.isGenerated(path, gen)) return genDir ? DIR : ABSENT;
        const k = this.project.kind(m.rel);
        if (k === 'file') return { layer: 'proj', key: 'proj:' + path };
        // (a paper's: a folder of the opened folder is there too, so that `\include{papers/one/chapter}`
        // has a place for its .aux; session/paper-folder.ts)
        return k === 'dir' || genDir || (this.#outside?.also.some((d) => this.#out!.kind(`${d}/${m.rel}`.slice(1)) === 'dir') ?? false) ? DIR : ABSENT;
      }
      case 't': {
        const k = this.trees[m.tree]?.kind(m.rel) ?? null;
        return k === 'file' ? { layer: 'tree', key: 'tree:' + path } : k === 'dir' ? DIR : ABSENT;
      }
      case 'tmp':
        return m.rel === '' ? DIR : ABSENT;
      case 'v': {
        const st = this.cache?.stat(m.rel) ?? null;
        return st === null ? ABSENT : st.kind === 'dir' ? DIR : ABSENT;
      }
      case 'o': {
        const a = this.#outside;
        if (!a) return ABSENT;
        // Confined: a directory outside is there, empty but for the names on the way to an allowed
        // path, so that a program walks down to the file it wants and that file is reported.
        if (!a.allowed(path)) return a.leadsTo(path) || this.#out!.kind(m.rel) === 'dir' ? DIR : ABSENT;
        if (a.also.some((d) => this.#leftByAnotherRun(d, path) || this.#beforeThePapersPicture(d, path))) return ABSENT;
        const k = this.#out!.kind(m.rel);
        return k === 'file' ? { layer: 'out', key: 'out:' + path } : k === 'dir' ? DIR : ABSENT;
      }
    }
  }

  #worldContent(t: { layer: 'proj' | 'gen' | 'tree' | 'out'; path: string }, gen: Generation = this.#gen): Content | null {
    switch (t.layer) {
      case 'proj':
        return this.project.file(t.path.slice(3));
      case 'out':
        return this.#out?.file(t.path.slice(1)) ?? null;
      case 'gen':
        return gen.get(t.path) ?? null;
      case 'tree': {
        const m = classify(t.path);
        return m?.m === 't' ? (this.trees[m.tree]?.file(m.rel) ?? null) : null;
      }
    }
  }

  #contentOfResolution(path: string, r: Resolution, gen: Generation = this.#gen): Content | null {
    return r.layer === 'proj' || r.layer === 'gen' || r.layer === 'tree' || r.layer === 'out' ? this.#worldContent({ layer: r.layer, path }, gen) : null;
  }

  /**
   * Why the world's file at `path` (resolved to `layer`) is there and has no content: the
   * `DiskSource.failure` its layer noted when it read the file, or null (read, or not read yet).
   */
  #failureOf(layer: 'proj' | 'gen' | 'tree' | 'out', path: string): string | null {
    switch (layer) {
      case 'proj':
        return this.project.failure(path.slice(3));
      case 'out':
        return this.#out?.failure(path.slice(1)) ?? null;
      case 'tree': {
        const m = classify(path);
        return m?.m === 't' ? (this.trees[m.tree]?.failure(m.rel) ?? null) : null;
      }
      case 'gen':
        return null;
    }
  }

  #mtime(path: string, m: Mount | null): number {
    if (m?.m === 't') return this.trees[m.tree]?.mtime(m.rel) ?? 0;
    return this.#now;
  }

  /**
   * The world's stat of a path. A tree file's size is the disk's stat, so that a lookup or a stat
   * does not read the file: a tree cannot change while its fingerprint stands, so it is the length
   * of the bytes a read would give. With `probe` (a lookup, journalled as its kind alone), a file
   * outside the project is not read either; its size, which no entry records, is the disk's.
   * Everything else, and a full stat outside, is sized by its content (read whole), as the
   * answers compared after a change are (`#answers`).
   */
  #worldStat(path: string, r: Resolution, gen: Generation = this.#gen, probe = false): FileStat | null {
    if (r.layer === 'absent') return null;
    const m = classify(path);
    if (r.layer === 'dir') return { kind: 'dir', size: 0, mtime: this.#mtime(path, m) };
    let size: number;
    if (r.layer === 'tree' && m?.m === 't') size = this.trees[m.tree]?.size(m.rel) ?? 0;
    else if (probe && r.layer === 'out' && m?.m === 'o') size = this.#out?.size(m.rel) ?? 0;
    else size = this.#contentOfResolution(path, r, gen)?.length ?? 0;
    return { kind: 'file', size, mtime: this.#mtime(path, m) };
  }

  /** The world's names in a directory (no overlay), or null if the world has no directory there. */
  #worldList(dir: string, gen: Generation = this.#gen): string[] | null {
    const m = classify(dir);
    if (!m) return null;
    switch (m.m) {
      case 'fixed':
        return dir === '/' ? ['p', 't', 'tmp', 'v'] : this.trees.map((_, i) => String(i));
      case 'p': {
        if (this.#resolve(dir, gen, m).layer !== 'dir') return null;
        const names = new Set(gen.children(dir));
        for (const n of this.project.list(m.rel) ?? []) {
          if (!this.isGenerated(dir === '/p' ? '/p/' + n : dir + '/' + n, gen)) names.add(n);
        }
        return [...names].sort();
      }
      case 't':
        return this.trees[m.tree]?.list(m.rel) ?? null;
      case 'tmp':
        return m.rel === '' ? [] : null;
      case 'o': {
        const a = this.#outside;
        if (!a) return null;
        if (!a.allowed(dir)) return a.leadsTo(dir) ?? (this.#out!.kind(m.rel) === 'dir' ? [] : null);
        return this.#out!.kind(m.rel) === 'dir' ? this.#out!.list(m.rel) : null;
      }
      case 'v': {
        const names = this.cache?.list(m.rel) ?? null;
        if (names === null) return null;
        const prefix = m.rel === '' ? '' : m.rel + '/';
        const more = [...this.#handles.values()].flatMap((h) => (h.target.t === 'cache' && h.target.file.fresh && h.target.file.rel.startsWith(prefix) && !h.target.file.rel.slice(prefix.length).includes('/') ? [h.target.file.rel.slice(prefix.length)] : []));
        return more.length === 0 ? names : [...new Set([...names, ...more])].sort();
      }
    }
  }

  #answers(path: string, gen: Generation = this.#gen): Answers {
    const res = this.#resolve(path, gen);
    return { res, stat: this.#worldStat(path, res, gen) };
  }

  /** A view of the world with generation `gen`, for tools between passes. Nothing is journalled. */
  view(gen: Generation = this.#gen): WorldView {
    return {
      read: (path) => {
        const p = this.#norm(path);
        const r = this.#resolve(p, gen);
        this.#see(p, classify(p), r);
        const c = this.#contentOfResolution(p, r, gen);
        if (!c && (r.layer === 'proj' || r.layer === 'out' || r.layer === 'tree') && this.#failureOf(r.layer, p) !== null) this.#unreadable.add(p);
        return c?.bytes ?? null;
      },
      kind: (path) => {
        const p = this.#norm(path);
        const r = this.#resolve(p, gen);
        this.#see(p, classify(p), r);
        const k = kindOf(r);
        return k === 'absent' ? null : k;
      },
      list: (dir) => this.#worldList(this.#norm(dir), gen),
      denied: (path) => {
        const p = this.#norm(path);
        return this.#denied(p, classify(p));
      },
      failure: (path) => {
        const p = this.#norm(path);
        const r = this.#resolve(p, gen);
        return r.layer === 'proj' || r.layer === 'out' || r.layer === 'tree' ? this.#failureOf(r.layer, p) : null;
      },
      ...(this.#outside ? { root: this.#outside.root } : {}),
      ...(this.#outside?.also.length ? { also: this.#outside.also } : {}),
    };
  }

  /** The engine or a tool looked at `p`: an outside path, or a project file through a link out, is watched. */
  #see(p: string, m: Mount | null, r: Resolution): void {
    const a = this.#outside;
    if (!a || !m || this.#seen.has(p)) return;
    if (m.m === 'o') this.#seen.add(p);
    else if (m.m === 'p' && r.layer === 'proj' && !a.inProject(a.root + p.slice(2))) this.#seen.add(p);
  }

  /** Changes to files outside the project applied so far (`outsideChanged`). */
  get outsideEpoch(): number {
    return this.#outsideEpoch;
  }

  /** Files outside the project as this VFS has read them (CachedTree.asRead), or null without any. */
  outsideAsRead(): DiskSource | null {
    return this.#out ? this.#out.asRead() : null;
  }

  /** The content of a file outside the project (its engine path), as this VFS has read it, or null. */
  outsideFile(path: string): Uint8Array | null {
    return this.#out?.file(path.slice(1))?.bytes ?? null;
  }

  /** How many paths `watched` has drawn from: it changes when there is more to watch. */
  get seenCount(): number {
    return this.#seen.size + this.#unreadable.size;
  }

  /**
   * What to watch on the host for changes the editor does not report (docs/03 "Files outside the
   * project"): every outside path the engine or a tool looked at (files, absent files, listed
   * directories), and project files read from disk whose real path is outside the project folder
   * (through a symbolic link). Engine paths, and the host path to watch for each.
   */
  watched(): Array<{ path: string; host: string }> {
    const a = this.#outside;
    if (!a) return [];
    const out = new Map<string, string>();
    for (const p of [...this.#seen, ...this.#deniedFile.keys()]) {
      const m = classify(p);
      // An outside path not allowed is watched too: a file there coming or going changes what is
      // reported (`outside-file`).
      if (m?.m === 'o') out.set(p, p);
      else if (m?.m === 'p' && m.rel !== '' && !this.isGenerated(p) && this.project.overrides.get(m.rel) === undefined) {
        const host = a.root + '/' + m.rel;
        if (!a.inProject(host)) out.set(p, host);
      }
    }
    // A file that could not be read, in the project too: the session hears when it can be. (A TeX
    // tree's is read again by the next session: its tree is not watched.)
    for (const p of this.#unreadable) {
      const m = classify(p);
      if (m?.m === 'o') out.set(p, p);
      else if (m?.m === 'p' && m.rel !== '' && this.project.overrides.get(m.rel) === undefined) out.set(p, a.root + '/' + m.rel);
    }
    return [...out].map(([path, host]) => ({ path, host }));
  }

  /**
   * Project files another program may have changed on disk (FileIds, as the client's watcher saw
   * them; protocol `disk`): the engine paths to look at again (`outsideDiffers`, then
   * `outsideChanged`). That is each one the project's disk layer has looked at (read, stated,
   * found absent, listed), and for a file it has not, the nearest folder above whose listing it
   * read (a file came or went there). Left out: a file the client has sent (its buffer is the file,
   * docs/03 §2), a generated path (never read from the disk; a TikZ figure's file is the conductor's,
   * `FigureWork.droppedOnDisk`), and a path that is not the project's. Nothing is read here, so a
   * file the document never looked at, however large, costs nothing.
   */
  diskPaths(files: readonly string[]): string[] {
    if (!this.#outside) return [];
    const out = new Set<string>();
    const disk = this.project.disk;
    for (const file of files) {
      if (typeof file !== 'string') continue;
      // (a paper's: a file elsewhere in the opened folder, session/paper-folder.ts, is outside the
      // project; looked at again, like the project's, when it was looked at)
      if (file.startsWith('../') && this.#outside.also.length > 0) {
        const at = normalize(`${this.#outside.root}/${file}`);
        if (this.#out!.looked(at.slice(1))) out.add(at);
        else if (this.#out!.listed(parentPath(at).slice(1))) out.add(parentPath(at));
        continue;
      }
      const p = projectPath(file);
      const m = classify(p);
      if (m?.m !== 'p' || m.rel === '' || this.isGenerated(p) || this.project.overrides.get(m.rel) !== undefined) continue;
      if (disk.looked(m.rel)) {
        out.add(p);
        continue;
      }
      for (let d = parentPath(p); d.startsWith('/p/'); d = parentPath(d)) {
        const rel = d.slice(3);
        if (disk.listed(rel)) {
          out.add(d);
          break;
        }
        if (disk.looked(rel)) break;
      }
    }
    return [...out];
  }

  // ================================================================== EngineFs

  stat(path: string, reason: StatReason): FileStat | null {
    const p = this.#norm(path);
    const m = classify(p);
    if (!m || (m.m === 'o' && !this.#outside)) return null;
    if (m.m === 'v') {
      const f = this.#freshCache(m.rel);
      if (f) return { kind: 'file', size: f.data.length, mtime: this.#now };
      const st = this.cache?.stat(m.rel) ?? null;
      return st && { kind: st.kind, size: st.size, mtime: st.mtime };
    }
    if (m.m === 'p' || m.m === 'tmp') {
      const o = this.overlay.lookup(p);
      if (o !== undefined) return o ? { kind: 'file', size: o.stream.length, mtime: this.#now } : null;
      if (this.overlay.dirs.has(p)) return { kind: 'dir', size: 0, mtime: this.#now };
    }
    const res = this.#resolve(p, this.#gen, m);
    const st = this.#worldStat(p, res, this.#gen, reason === 'probe');
    if (m.m === 'p' || m.m === 't' || m.m === 'o') {
      const tree = m.m === 't' ? m.tree : undefined;
      this.#see(p, m, res);
      const digits = reason === 'digits' ? digitsOf(st) : null;
      if (reason === 'probe') this.journal.probe(p, kindOf(res), tree);
      else if (digits !== null) this.journal.digits(p, digits, tree);
      // A project file's time is the session's date: observed only by a full stat (not 'size').
      else this.journal.stat(p, st, (m.m === 'p' || m.m === 'o') && st !== null && reason === 'full', tree);
      this.#noteAbsent(p, m, res);
    }
    return st;
  }

  readdir(path: string): string[] | null {
    const p = this.#norm(path);
    const m = classify(p);
    if (!m || (m.m === 'o' && !this.#outside)) return null;
    if (m.m === 'v' || m.m === 'fixed') return this.#worldList(p);
    let overlayDir = false;
    if (m.m === 'p' || m.m === 'tmp') {
      if (this.overlay.lookup(p) !== undefined) return null;
      overlayDir = this.overlay.dirs.has(p);
    }
    const world = this.#worldList(p);
    const children = m.m === 'p' || m.m === 'tmp' ? [...this.overlay.children(p)].sort() : [];
    const overlay = overlayDir || children.length > 0 ? { dir: overlayDir, children } : null;
    if (m.m === 'o') this.#seen.add(p);
    if (m.m === 'p' || m.m === 't' || m.m === 'o') this.journal.list(p, world, overlay, m.m === 't' ? m.tree : undefined);
    return listAnswer(world, overlay);
  }

  open(path: string, flags: OpenFlags): number {
    const p = this.#norm(path);
    const m = classify(p);
    if (!m || (m.m === 'o' && !this.#outside)) return -Errno.ENOENT;
    const writable = flags.write || flags.append || flags.truncate;
    const readable = flags.read || !writable;
    if (m.m === 'fixed') return -Errno.EISDIR;
    if (m.m === 'v') return this.#openCache(p, m.rel, flags, readable, writable);
    // Nothing outside the project is ever written (docs/03; TeX Live's openout_any = p).
    if ((m.m === 't' || m.m === 'o') && writable) return -Errno.EROFS;
    if (writable) return this.#openWrite(p, m as Mount & { rel: string }, flags, readable);

    if (m.m === 'p' || m.m === 'tmp') {
      const o = this.overlay.lookup(p);
      if (o) return this.#newHandle(p, flags, { t: 'overlay', node: o }, true, false, null);
      if (o === null) return -Errno.ENOENT;
      if (this.overlay.dirs.has(p)) return -Errno.EISDIR;
    }
    const res = this.#resolve(p, this.#gen, m);
    const ok = res.layer === 'proj' || res.layer === 'gen' || res.layer === 'tree' || res.layer === 'out';
    let openIndex = -1;
    if (m.m === 'p' || m.m === 't' || m.m === 'o') openIndex = this.journal.open(p, res, ok ? this.#nextHandle : -1, m.m === 't' ? m.tree : undefined);
    this.#see(p, m, res);
    this.#noteAbsent(p, m, res);
    if (res.layer === 'absent') return -Errno.ENOENT;
    if (res.layer === 'dir') return -Errno.EISDIR;
    if (!ok) return -Errno.ENOENT;
    const target: WorldTarget = { t: 'world', layer: res.layer, path: p, key: res.key, tree: m.m === 't' ? m.tree : -1 };
    // An outside file can change (the session watches it): its reads are journalled as a project file's.
    const seq = m.m === 'p' || m.m === 'o' ? this.journal.newSeq(this.#nextHandle, res.key, openIndex) : null;
    return this.#newHandle(p, flags, target, true, false, seq);
  }

  #newHandle(path: string, flags: OpenFlags, target: Target, readable: boolean, writable: boolean, seq: ReadSeq | null): number {
    const id = this.#nextHandle++;
    this.#handles.set(id, { id, path, flags: { ...flags }, target, readable, writable, seq, linePos: 0, whole: false, sized: false });
    return id;
  }

  /** Whether a directory exists to create a file in, journalling what the world said. */
  #parentExists(dir: string, m: Mount): boolean {
    if (dir === '/p' || dir === '/tmp') return true;
    const o = this.overlay.lookup(dir);
    if (o !== undefined) return false;
    if (this.overlay.dirs.has(dir)) return true;
    if (m.m !== 'p') return false;
    const res = this.#resolve(dir);
    this.journal.probe(dir, kindOf(res));
    return res.layer === 'dir';
  }

  /**
   * Whether `path` is, by its name, an output of this run lying in `dir`, a folder searched besides
   * the project's (a paper's opened folder): what some other run left there is not read. There the
   * tools' finished outputs (`.bbl`, `.ind`, `.gls`, `.acr`) are another document's too.
   */
  #leftByAnotherRun(dir: string, path: string): boolean {
    const name = path.startsWith(dir + '/') ? path.slice(dir.length + 1) : '/';
    return !name.includes('/') && [this.jobname, ...this.#otherJobs].some((j) => name === `${j}.aux` || (name.startsWith(`${j}.`) && (this.#generatedExt.has(name.slice(j.length + 1)) || /^(bbl|ind|gls|acr)$/.test(name.slice(j.length + 1)))));
  }

  /**
   * Whether `path` is a picture in `dir` that graphicx would take before the paper's own of the
   * same name: it asks for one ending at a time along the whole search path, so the opened folder's
   * `fig.pdf` came before the paper's `fig.png`. Only the resolved path is heard here: named with
   * its ending, or by a climbing path, it is not found either.
   */
  #beforeThePapersPicture(dir: string, path: string): boolean {
    if (!path.startsWith(dir + '/')) return false;
    const rel = path.slice(dir.length + 1);
    const at = rel.lastIndexOf('.') + 1;
    const i = PICTURE_ENDINGS.indexOf(rel.slice(at).toLowerCase());
    return at > 0 && i >= 0 && PICTURE_ENDINGS.slice(i + 1).some((e) => this.project.kind(rel.slice(0, at) + e) === 'file');
  }

  #openWrite(p: string, m: Mount & { rel: string }, flags: OpenFlags, readable: boolean): number {
    if (m.rel === '') return -Errno.EISDIR;
    const o = this.overlay.lookup(p);
    if (o) {
      if (flags.truncate) this.overlay.truncate(o, 0);
      return this.#newHandle(p, flags, { t: 'overlay', node: o }, readable, true, null);
    }
    if (this.overlay.dirs.has(p)) return -Errno.EISDIR;
    if (o === null) {
      // This run deleted it: the world below has no say.
      if (!flags.create) return -Errno.ENOENT;
      return this.#newHandle(p, flags, { t: 'overlay', node: this.overlay.create(p) }, readable, true, null);
    }
    if (!this.#parentExists(parentPath(p), m)) return -Errno.ENOENT;
    if (m.m === 'tmp') {
      if (!flags.create) return -Errno.ENOENT;
      return this.#newHandle(p, flags, { t: 'overlay', node: this.overlay.create(p) }, readable, true, null);
    }
    if (flags.create && flags.truncate) {
      // Succeeds, empty, whatever is there, unless it is a directory.
      const isDir = this.#resolve(p).layer === 'dir';
      const answer: ProbeAnswer = isDir ? 'dir' : 'nondir';
      this.journal.probe(p, answer);
      if (isDir) return -Errno.EISDIR;
      return this.#newHandle(p, flags, { t: 'overlay', node: this.overlay.create(p) }, readable, true, null);
    }
    // Without truncation the world's file, if any, is the starting content.
    const res = this.#resolve(p);
    const ok = res.layer !== 'dir' && (res.layer !== 'absent' || flags.create);
    this.journal.open(p, res, ok ? this.#nextHandle : -1);
    if (res.layer === 'dir') return -Errno.EISDIR;
    if (res.layer === 'absent') {
      if (!flags.create) return -Errno.ENOENT;
      return this.#newHandle(p, flags, { t: 'overlay', node: this.overlay.create(p) }, readable, true, null);
    }
    let start: Uint8Array = EMPTY;
    if (!flags.truncate) {
      const c = this.#contentOfResolution(p, res);
      if (c && 'key' in res) {
        this.journal.whole(this.#nextHandle, res.key, c);
        start = c.bytes;
      }
    }
    const stream = new Stream(new Uint8Array(Math.max(64, start.length)), start.length);
    stream.bytes.set(start);
    return this.#newHandle(p, flags, { t: 'overlay', node: this.overlay.create(p, stream) }, readable, true, null);
  }

  #openCache(p: string, rel: string, flags: OpenFlags, readable: boolean, writable: boolean): number {
    if (!this.cache) return writable ? -Errno.EROFS : -Errno.ENOENT;
    const st = this.cache.stat(rel);
    if (st?.kind === 'dir') return -Errno.EISDIR;
    if (!st && !(writable && flags.create)) return -Errno.ENOENT;
    if (!st || flags.truncate) {
      // Nothing is written now: the file is written whole at close (atomically, by the disk).
      const parent = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '';
      if (this.cache.stat(parent)?.kind !== 'dir') return -Errno.ENOENT;
      return this.#newHandle(p, flags, { t: 'cache', file: { rel, data: new Stream(), dirty: true, fresh: true } }, readable, writable, null);
    }
    const bytes = this.cache.read(rel) ?? EMPTY;
    const data = new Stream(new Uint8Array(Math.max(64, bytes.length)), bytes.length);
    data.bytes.set(bytes);
    return this.#newHandle(p, flags, { t: 'cache', file: { rel, data, dirty: false, fresh: false } }, readable, writable, null);
  }

  /** A cache file created or truncated by a handle still open (not on disk yet). */
  #freshCache(rel: string): CacheFile | null {
    for (const h of this.#handles.values()) if (h.target.t === 'cache' && h.target.file.fresh && h.target.file.rel === rel) return h.target.file;
    return null;
  }

  /** The bytes a handle reads now: a world file's current version, the overlay node, the cache file. */
  #bytes(rec: HandleRec): { bytes: Uint8Array; length: number } {
    const t = rec.target;
    if (t.t === 'overlay') return { bytes: t.node.stream.bytes, length: t.node.stream.length };
    if (t.t === 'cache') return { bytes: t.file.data.bytes, length: t.file.data.length };
    const c = this.#handleContent(rec.id, t);
    return c ? { bytes: c.bytes, length: c.length } : { bytes: EMPTY, length: 0 };
  }

  /** A world file's current content for a handle: a tree file's is held while the handle is open. */
  #handleContent(id: number, t: WorldTarget): Content | null {
    if (t.layer !== 'tree') return this.#worldContent(t) ?? this.#unreadableRead(id, t);
    const pinned = this.#pins.get(id);
    if (pinned) return pinned;
    const c = this.#worldContent(t);
    if (c) this.#pins.set(id, c);
    else this.#unreadableRead(id, t);
    return c;
  }

  /**
   * A handle read a world file that has no content: if it is there and could not be read, the
   * engine is given it as empty (as before), the path is watched, and the owner is told, once per
   * handle (`VfsOptions.onUnreadable`).
   */
  #unreadableRead(id: number, t: WorldTarget): null {
    const rec = this.#handles.get(id);
    if (!rec || rec.unreadable) return null;
    const code = this.#failureOf(t.layer, t.path);
    if (code === null) return null;
    rec.unreadable = true;
    this.#unreadable.add(t.path);
    this.#onUnreadable?.(t.path, code);
    return null;
  }

  close(handle: number): void {
    const rec = this.#handles.get(handle);
    if (!rec) return;
    this.#handles.delete(handle);
    this.#pins.delete(handle);
    if (rec.target.t === 'cache' && rec.target.file.dirty) {
      this.cache?.write(rec.target.file.rel, rec.target.file.data.view());
      rec.target.file.dirty = false;
      rec.target.file.fresh = false;
    }
  }

  readLine(handle: number, into: Uint8Array): number {
    const rec = this.#handles.get(handle);
    if (!rec || !rec.readable) return -Errno.EBADF;
    const { bytes, length } = this.#bytes(rec);
    const s = rec.linePos;
    const scan = scanLine(bytes, length, s, into.length);
    if (rec.seq) this.journal.line(rec.seq, s, into.length, scan, scan.kind === 'line' ? bytes[scan.t] : undefined);
    if (scan.kind === 'eof') return -1;
    if (scan.kind === 'overlong') return -2;
    into.set(bytes.subarray(s, scan.t));
    rec.linePos = scan.e;
    return scan.t - s;
  }

  read(handle: number, into: Uint8Array, position: number): number {
    const rec = this.#handles.get(handle);
    if (!rec || !rec.readable) return -Errno.EBADF;
    if (position < 0) return -Errno.EINVAL;
    const { bytes, length } = this.#bytes(rec);
    if (rec.seq && !rec.whole && rec.target.t === 'world') {
      const c = this.#worldContent(rec.target);
      if (c) {
        this.journal.whole(rec.id, rec.target.key, c);
        rec.whole = true;
      }
    }
    if (position >= length) return 0;
    const n = Math.min(into.length, length - position);
    into.set(bytes.subarray(position, position + n));
    return n;
  }

  write(handle: number, from: Uint8Array, position: number): number {
    const rec = this.#handles.get(handle);
    if (!rec || !rec.writable) return -Errno.EBADF;
    if (position < 0) return -Errno.EINVAL;
    const t = rec.target;
    if (t.t === 'overlay') return this.overlay.write(t.node, from, rec.flags.append ? t.node.stream.length : position);
    if (t.t === 'cache') {
      const d = t.file.data;
      const pos = rec.flags.append ? d.length : position;
      d.ensure(pos + from.length);
      if (pos > d.length) d.bytes.fill(0, d.length, pos);
      d.bytes.set(from, pos);
      d.length = Math.max(d.length, pos + from.length);
      t.file.dirty = true;
      return from.length;
    }
    return -Errno.EBADF;
  }

  size(handle: number): number {
    const rec = this.#handles.get(handle);
    if (!rec) return -Errno.EBADF;
    const t = rec.target;
    if (t.t === 'overlay') return t.node.stream.length;
    if (t.t === 'cache') return t.file.data.length;
    const n = this.#handleContent(rec.id, t)?.length ?? 0;
    if (rec.seq && !rec.sized) {
      this.journal.size(rec.path, rec.id, t.key, n);
      rec.sized = true;
    }
    return n;
  }

  truncate(handle: number, size: number): number {
    const rec = this.#handles.get(handle);
    if (!rec || !rec.writable) return -Errno.EBADF;
    if (size < 0) return -Errno.EINVAL;
    const t = rec.target;
    if (t.t === 'overlay') {
      this.overlay.truncate(t.node, size);
      return 0;
    }
    if (t.t === 'cache') {
      const d = t.file.data;
      d.ensure(size);
      if (size > d.length) d.bytes.fill(0, d.length, size);
      d.length = size;
      t.file.dirty = true;
      return 0;
    }
    return -Errno.EBADF;
  }

  unlink(path: string): number {
    const p = this.#norm(path);
    const m = classify(p);
    if (!m || m.m === 'fixed') return -Errno.EPERM;
    if (m.m === 't' || m.m === 'o') return -Errno.EROFS;
    if (m.m === 'v') return this.cache?.unlink(m.rel) ? 0 : -Errno.ENOENT;
    const o = this.overlay.lookup(p);
    if (o) {
      this.overlay.whiteout(p);
      return 0;
    }
    if (o === null) return -Errno.ENOENT;
    if (this.overlay.dirs.has(p)) return -Errno.EISDIR;
    if (m.m === 'tmp') return -Errno.ENOENT;
    const res = this.#resolve(p);
    this.journal.probe(p, kindOf(res));
    if (res.layer === 'absent') return -Errno.ENOENT;
    if (res.layer === 'dir') return -Errno.EISDIR;
    this.overlay.whiteout(p);
    return 0;
  }

  rename(from: string, to: string): number {
    const a = this.#norm(from);
    const b = this.#norm(to);
    const ma = classify(a);
    const mb = classify(b);
    if (!ma || !mb) return -Errno.ENOENT;
    if (ma.m === 'v' && mb.m === 'v') return this.cache?.rename(ma.rel, mb.rel) ? 0 : -Errno.ENOENT;
    if (!((ma.m === 'p' || ma.m === 'tmp') && (mb.m === 'p' || mb.m === 'tmp'))) return -Errno.EPERM;
    if (ma.rel === '' || mb.rel === '') return -Errno.EPERM;
    if (a === b) return 0;
    let node: OverlayNode;
    const o = this.overlay.lookup(a);
    if (o === null) return -Errno.ENOENT;
    if (o) node = o;
    else {
      if (this.overlay.dirs.has(a) || ma.m === 'tmp') return ma.m === 'tmp' ? -Errno.ENOENT : -Errno.EPERM;
      // A world file: its bytes are copied into the overlay, which is a read of them.
      const res = this.#resolve(a);
      this.journal.open(a, res, -1);
      if (res.layer === 'absent') return -Errno.ENOENT;
      if (res.layer === 'dir' || !('key' in res)) return -Errno.EPERM;
      const c = this.#contentOfResolution(a, res);
      if (!c) return -Errno.ENOENT;
      this.journal.whole(-1, res.key, c);
      const stream = new Stream(new Uint8Array(Math.max(64, c.length)), c.length);
      stream.bytes.set(c.bytes);
      node = new OverlayNode(stream);
    }
    if (!this.#parentExists(parentPath(b), mb)) return -Errno.ENOENT;
    if (this.overlay.dirs.has(b)) return -Errno.EISDIR;
    if (this.overlay.lookup(b) === undefined && mb.m === 'p') {
      const isDir = this.#resolve(b).layer === 'dir';
      this.journal.probe(b, isDir ? 'dir' : 'nondir');
      if (isDir) return -Errno.EISDIR;
    }
    this.overlay.paths.set(b, node);
    this.overlay.whiteout(a);
    return 0;
  }

  mkdir(path: string): number {
    const p = this.#norm(path);
    const m = classify(p);
    if (!m) return -Errno.ENOENT;
    if (m.m === 'fixed') return -Errno.EEXIST;
    if (m.m === 't' || m.m === 'o') return -Errno.EROFS;
    if (m.m === 'v') return this.cache?.mkdir(m.rel) ? 0 : -Errno.EEXIST;
    if (m.rel === '') return -Errno.EEXIST;
    const o = this.overlay.lookup(p);
    if (o || this.overlay.dirs.has(p)) return -Errno.EEXIST;
    if (!this.#parentExists(parentPath(p), m)) return -Errno.ENOENT;
    if (o === undefined && m.m === 'p') {
      const res = this.#resolve(p);
      this.journal.probe(p, kindOf(res));
      if (res.layer !== 'absent') return -Errno.EEXIST;
    }
    if (o === null) this.overlay.paths.delete(p);
    this.overlay.dirs.add(p);
    return 0;
  }

  // ================================================================== host-side records

  /** The document read the date or time (docs/04 §6, `EngineEvents.clockRead`). Returns `tf.now`. */
  clockRead(): number {
    this.journal.clock(this.#now);
    return this.#now;
  }

  /** A kpathsea search went to a tree (docs/05 §4). */
  recordLookup(name: string, format: number, result: string | null): void {
    this.journal.lookup(name, format, result);
  }

  /** A shell-escape request ran; `inputs` are the world files it read (docs/10 §6). */
  recordTool(command: string, inputs: readonly string[], outputs: readonly string[]): void {
    const ins = inputs.map((path) => {
      const p = this.#norm(path);
      return { path: p, hash: this.#contentOfResolution(p, this.#resolve(p))?.hash ?? null };
    });
    this.journal.tool(command, ins, outputs.map((o) => this.#norm(o)));
  }

  /**
   * A shell-escape request whose answer is not ready (a TikZ figure being made, docs/19 §4.1): a
   * `tool` entry whose only input is `key`, which no change to the world touches. `toolChanged`
   * invalidates it when the answer is ready.
   */
  recordPendingTool(command: string, key: string, holdBack: readonly string[] = []): void {
    this.journal.tool(command, [{ path: key, hash: 'pending' }], []);
    if (holdBack.length > 0) this.#heldBack.set(key, holdBack.map((p) => this.#norm(p)));
  }

  /** The keys of the pending requests the journal holds (`recordPendingTool`). */
  get pendingTools(): string[] {
    const out: string[] = [];
    // A pending request's key is not a path (`figure:<name>`); every other tool input is.
    for (const k of this.journal.toolInputPaths()) if (!k.startsWith('/') && this.hasPendingTool(k)) out.push(k);
    return out;
  }

  /**
   * This run's outputs for the rerun loop's candidate generation (docs/19 §4.6): `overlayOutputs`
   * without the outputs held back for requests still pending (a TikZ figure's `.md5`, which must
   * not reach the generation before its figure does).
   */
  candidateOutputs(): Array<[string, Uint8Array | null]> {
    const out = this.overlayOutputs();
    if (this.#heldBack.size === 0) return out;
    const held = new Set<string>();
    for (const [k, paths] of this.#heldBack) {
      if (this.hasPendingTool(k)) for (const p of paths) held.add(p);
      else this.#heldBack.delete(k);
    }
    return held.size === 0 ? out : out.filter(([p]) => !held.has(p));
  }

  /** Whether the journal holds a pending request for `key` (`recordPendingTool`). */
  hasPendingTool(key: string): boolean {
    return this.journal.firstTool(key, () => 'answered') !== undefined;
  }

  /** The answers to pending requests for `keys` are ready: their entries are invalid. */
  toolChanged(keys: readonly string[]): Invalidation {
    let best: { index: number; cause: string } | null = null;
    for (const k of keys) best = Vfs.#min(best, this.journal.firstTool(k, () => 'answered'), `answer to ${k}`);
    // A change to the world as the run sees it: the rerun loop counts its passes afresh.
    if (best) this.#editCount++;
    return this.#note(best);
  }

  // ================================================================== World

  #note(found: { index: number; cause: string } | null): Invalidation {
    if (found && (this.#invalidFrom === null || found.index < this.#invalidFrom)) {
      this.#invalidFrom = found.index;
      this.#invalidCause = found.cause;
    }
    return this.invalidation;
  }

  /** The best of `best` and a candidate. */
  static #min(best: { index: number; cause: string } | null, index: number | undefined, cause: string): { index: number; cause: string } | null {
    if (index === undefined) return best;
    return best === null || index < best.index ? { index, cause } : best;
  }

  /** Compare answers before and after for each path, and listings for each directory. */
  #compare(
    paths: Iterable<string>,
    before: (p: string) => Answers,
    after: (p: string) => Answers,
    dirs: Iterable<string>,
    listBefore: (d: string) => string[] | null,
    listAfter: (d: string) => string[] | null,
    onHit?: (p: string) => void,
  ): { index: number; cause: string } | null {
    let best: { index: number; cause: string } | null = null;
    const J = this.journal;
    for (const p of paths) {
      if (!J.hasPath(p)) continue;
      const x = before(p);
      const y = after(p);
      const prev: { index: number; cause: string } | null = best;
      if (!sameResolution(x.res, y.res)) best = Vfs.#min(best, J.firstPath(p, 'open'), `open ${p}`);
      if (kindOf(x.res) !== kindOf(y.res)) best = Vfs.#min(best, J.firstPath(p, 'probe'), `probe ${p}`);
      if ((x.res.layer === 'dir') !== (y.res.layer === 'dir')) best = Vfs.#min(best, J.firstPath(p, 'nondir'), `probe ${p}`);
      if (!sameStat(x.stat, y.stat)) best = Vfs.#min(best, J.firstPath(p, 'stat'), `stat ${p}`);
      if (digitsOf(x.stat) !== digitsOf(y.stat)) best = Vfs.#min(best, J.firstPath(p, 'digits'), `size digits ${p}`);
      if (best !== prev) onHit?.(p);
    }
    for (const d of dirs) {
      const entries = J.listEntries(d);
      if (entries.length === 0) continue;
      const wb = listBefore(d);
      const wa = listAfter(d);
      if (sameNames(wb, wa)) continue;
      // The engine got the world's names combined with the overlay's at the time: compare those.
      for (const i of entries) {
        if (best !== null && i >= best.index) break;
        const e = J.entries[i];
        if (e?.kind !== 'list') continue;
        if (!sameNames(listAnswer(wb, e.overlay), listAnswer(wa, e.overlay))) {
          best = { index: i, cause: `list ${d}` };
          onHit?.(d);
          break;
        }
      }
    }
    return best;
  }

  apply(changes: readonly FileChange[]): Invalidation {
    // Plan: per file, the content before the batch and after it.
    interface Plan { path: string; rel: string; old: Content | null; next: Content | null; start: number; end: number | undefined; steps: number; version: number }
    const plans = new Map<string, Plan>();
    for (const ch of changes) {
      const path = projectPath(ch.file);
      const rel = path.slice(3);
      if (!path.startsWith('/p/') || rel === '') throw new Error(`not a project file: ${ch.file}`);
      const known = plans.get(rel);
      const prevVersion = known?.version ?? this.project.versions.get(rel);
      if (prevVersion !== undefined && !(ch.version > prevVersion)) {
        throw new Error(`version ${ch.version} of ${ch.file} is not newer than ${prevVersion}`);
      }
      const old = known ? known.next : this.project.file(rel);
      let next: Content | null;
      let start = 0;
      let end: number | undefined;
      if (ch.deleted) next = null;
      else if (ch.text) next = old && sameBytes(old.bytes, ch.text) ? old : new Content(ch.text.slice());
      else if (ch.edits) {
        if (!old) throw new Error(`edits to ${ch.file}, which does not exist`);
        next = ch.edits.length === 0 ? old : new Content(applyEdits(old.bytes, ch.edits));
        start = ch.edits[0]?.from ?? old.length;
        end = ch.edits[ch.edits.length - 1]?.to;
      } else throw new Error(`change to ${ch.file} has no edits, text or deleted`);
      if (known) {
        known.next = next;
        known.start = Math.min(known.start, start);
        known.end = undefined;
        known.steps++;
        known.version = ch.version;
      } else plans.set(rel, { path, rel, old, next, start, end, steps: 1, version: ch.version });
    }

    // Which paths and directories can answer differently.
    const paths = new Set<string>();
    const dirs = new Set<string>();
    for (const pl of plans.values()) {
      if (pl.old === pl.next) continue;
      paths.add(pl.path);
      if ((pl.old === null) !== (pl.next === null)) {
        dirs.add(parentPath(pl.path));
        for (const a of ancestorsBelow(pl.path, '/p')) {
          paths.add(a);
          dirs.add(parentPath(a));
        }
      }
    }
    const before = new Map<string, Answers>();
    for (const p of paths) if (this.journal.hasPath(p)) before.set(p, this.#answers(p));
    const listsBefore = new Map<string, string[] | null>();
    for (const d of dirs) if (this.journal.firstList(d) !== undefined) listsBefore.set(d, this.#worldList(d));

    let changed = false;
    for (const pl of plans.values()) {
      this.project.versions.set(pl.rel, pl.version);
      if (pl.old === pl.next) continue;
      this.project.set(pl.rel, pl.next);
      changed = true;
    }
    if (changed) this.#editCount++;

    let best = this.#compare(
      paths,
      (p) => before.get(p)!,
      (p) => this.#answers(p),
      dirs,
      (d) => listsBefore.get(d) ?? null,
      (d) => this.#worldList(d),
    );
    for (const pl of plans.values()) {
      if (pl.old === pl.next) continue;
      if (pl.old && pl.next) {
        const ch = describeChange(pl.old.bytes, pl.next.bytes, pl.start, pl.steps === 1 ? pl.end : undefined);
        if (ch) best = Vfs.#min(best, this.journal.fileInvalidation('proj:' + pl.path, ch), `read of ${pl.path} at byte ${ch.d}`);
      }
      best = Vfs.#min(best, this.journal.firstTool(pl.path, () => this.#worldHash(pl.path)), `tool input ${pl.path}`);
    }
    return this.#note(best);
  }

  #worldHash(p: string, gen: Generation = this.#gen): string | null {
    return this.#contentOfResolution(p, this.#resolve(p, gen), gen)?.hash ?? null;
  }

  setClock(seconds: number): Invalidation {
    if (seconds === this.#now) return this.invalidation;
    this.#now = seconds;
    this.#editCount++;
    return this.#note(Vfs.#min(null, this.journal.firstClock(), 'clock'));
  }

  /**
   * Files outside the project changed on disk (the session watches what `watched` lists): engine
   * paths, outside ones and project files read through a link out. What the VFS had read of them
   * is forgotten and read again, and the first journal entry answered differently is invalid, as
   * for an edit. Symbolic links are resolved again (a link may have a new target).
   */
  /**
   * Of `paths` (engine paths from `watched`), those whose file on disk is not as the VFS read it:
   * there or not, its bytes. A watcher's event for a file that did not change (its time touched, a
   * save of the same bytes) is dropped here.
   */
  outsideDiffers(paths: readonly string[]): string[] {
    const a = this.#outside;
    if (!a) return [];
    const out: string[] = [];
    for (const p of paths) {
      const m = classify(p);
      let tree: CachedTree;
      let rel: string;
      if (m?.m === 'o') {
        tree = this.#out!;
        rel = m.rel;
      } else if (m?.m === 'p' && m.rel !== '' && this.project.overrides.get(m.rel) === undefined) {
        const was = this.#deniedFile.get(p);
        if (was !== undefined && was !== this.#denied(p, m, true)) {
          out.push(p);
          continue;
        }
        tree = this.project.disk;
        rel = m.rel;
      } else continue;
      const st = tree.source.stat(rel);
      const k = tree.kind(rel);
      if ((st?.kind ?? null) !== k) out.push(p);
      else if (k === 'file') {
        // Its bytes, and whether it could be read at all (an empty file made readable is a change:
        // the run was told why it could not read it).
        const had = tree.file(rel);
        const now = tree.source.read(rel);
        const fails = now ? null : (tree.source.failure?.(rel) ?? null);
        if (!sameBytes(had?.bytes ?? EMPTY, now ?? EMPTY) || fails !== tree.failure(rel)) out.push(p);
      } else if (k === 'dir' && [...(tree.list(rel) ?? [])].sort().join('/') !== [...(tree.source.list(rel) ?? [])].sort().join('/')) out.push(p);
    }
    return out;
  }

  outsideChanged(changed: readonly string[]): Invalidation {
    const a = this.#outside;
    if (!a || changed.length === 0) return this.invalidation;
    const paths = new Set<string>();
    const dirs = new Set<string>();
    const files = new Map<string, { key: FileKey; old: Content | null; failure: string | null }>();
    for (const raw of changed) {
      const p = this.#norm(raw);
      const m = classify(p);
      if (m?.m !== 'o' && !(m?.m === 'p' && m.rel !== '' && this.project.overrides.get(m.rel) === undefined)) continue;
      paths.add(p);
      // a folder that was listed: its names (a file came or went in it)
      dirs.add(p);
      dirs.add(parentPath(p));
      const up: string[] = [];
      if (m.m === 'p') up.push(...ancestorsBelow(p, '/p'));
      else for (let x = parentPath(p); x.length > 1; x = parentPath(x)) up.push(x);
      for (const x of up) {
        paths.add(x);
        dirs.add(parentPath(x));
      }
      const r = this.#resolve(p);
      if (r.layer === 'out' || r.layer === 'proj') files.set(p, { key: r.key, old: this.#worldContent({ layer: r.layer, path: p }), failure: this.#failureOf(r.layer, p) });
    }
    const before = new Map<string, Answers>();
    for (const p of paths) if (this.journal.hasPath(p)) before.set(p, this.#answers(p));
    const listsBefore = new Map<string, string[] | null>();
    for (const d of dirs) if (this.journal.firstList(d) !== undefined) listsBefore.set(d, this.#worldList(d));

    a.forget();
    for (const p of [...paths, ...dirs]) {
      const m = classify(p);
      if (m?.m === 'o') this.#out!.forget(m.rel);
      else if (m?.m === 'p' && m.rel !== '') this.project.disk.forget(m.rel);
    }

    let best = this.#compare(
      paths,
      (p) => before.get(p)!,
      (p) => this.#answers(p),
      dirs,
      (d) => listsBefore.get(d) ?? null,
      (d) => this.#worldList(d),
    );
    // A path not allowed: no entry's answer changes (it is "not found" either way), but whether a
    // file is there to report does; the runs from its first look are invalid.
    for (const p of paths) {
      const m = classify(p);
      if (!(m?.m === 'o' && !a.allowed(p)) && !this.#deniedFile.has(p)) continue;
      for (const k of ['probe', 'open', 'stat', 'digits'] as const) best = Vfs.#min(best, this.journal.firstPath(p, k), `outside file ${p}`);
      this.#deniedFile.delete(p);
    }
    for (const [p, f] of files) {
      const r = this.#resolve(p);
      const next = r.layer === 'out' || r.layer === 'proj' ? this.#worldContent({ layer: r.layer, path: p }) : null;
      if (f.old && next && f.old !== next && !sameBytes(f.old.bytes, next.bytes)) {
        const ch = describeChange(f.old.bytes, next.bytes);
        if (ch) best = Vfs.#min(best, this.journal.fileInvalidation(f.key, ch), `read of ${p} at byte ${ch.d}`);
      }
      // A file that could not be read and now can (or the other way, or for another reason): the
      // runs from its first opening were told something else, whatever its bytes.
      const failure = r.layer === 'out' || r.layer === 'proj' ? this.#failureOf(r.layer, p) : null;
      if (failure !== f.failure) best = Vfs.#min(best, this.journal.firstPath(p, 'open'), `${p} ${failure === null ? 'readable' : 'unreadable'}`);
      best = Vfs.#min(best, this.journal.firstTool(p, () => this.#worldHash(p)), `tool input ${p}`);
    }
    // An edit even if the engine read nothing that changed: a tool's input (a .bib) may have, and
    // the rerun loop asks the tools again (generation/rerun.ts `finishRun`).
    this.#editCount++;
    this.#outsideEpoch++;
    return this.#note(best);
  }

  treeChanged(tree: number, fingerprint: string): Invalidation {
    if (this.#fingerprints[tree] === fingerprint) return this.invalidation;
    this.#fingerprints[tree] = fingerprint;
    this.trees[tree]?.clear();
    this.#pins.clear();
    this.#editCount++;
    return this.#note(Vfs.#min(null, this.journal.firstTree(tree), `tree ${tree}`));
  }

  /**
   * What replacing the generation by `next` would invalidate, without doing it: the first entry,
   * and the generated paths whose change invalidates something (docs/05 §6, step 3).
   */
  generationInvalidation(next: Generation, o?: GenerationJudgement): { journalIndex: number; cause: string; paths: string[] } | null {
    if (next === this.#gen) return null;
    const old = o?.old ?? this.#gen;
    const touched = new Set([...Generation.changedPaths(old, next), ...Generation.newlyHeld(old, next)]);
    for (const p of o?.exclude ?? []) touched.delete(p);
    const hits = new Set<string>();
    let best: { index: number; cause: string } | null = null;
    for (const p of touched) {
      const paths = [p, ...ancestorsBelow(p, '/p')];
      const dirs = paths.map(parentPath);
      const found = this.#compare(paths, (q) => this.#answers(q, old), (q) => this.#answers(q, next), dirs, (d) => this.#worldList(d, old), (d) => this.#worldList(d, next));
      let mine = found;
      const a = old.get(p);
      const b = next.get(p);
      if (a && b && a !== b) {
        const ch = describeChange(a.bytes, b.bytes);
        if (ch) mine = Vfs.#min(mine, this.journal.fileInvalidation('gen:' + p, ch), `read of ${p} at byte ${ch.d}`);
      }
      mine = Vfs.#min(mine, this.journal.firstTool(p, () => this.#worldHash(p, next)), `tool input ${p}`);
      if (mine) {
        hits.add(p);
        if (best === null || mine.index < best.index) best = mine;
      }
    }
    return best ? { journalIndex: best.index, cause: best.cause, paths: [...hits].sort() } : null;
  }

  /** Make `next` the generation in force. Returns the first invalid journal index (docs/05 §6, step 5). */
  promote(next: Generation, o?: GenerationJudgement): Invalidation {
    const q = this.generationInvalidation(next, o);
    this.#gen = next;
    let found = q && { index: q.journalIndex, cause: q.cause };
    const pt = o?.point;
    if (pt && (!found || pt.journalIndex < found.index)) found = { index: pt.journalIndex, cause: pt.cause };
    return this.#note(found);
  }

  /** The first entry with a clock at or after `clock` (the journal's length if none): entries are in clock order. */
  indexAtClock(clock: number): number {
    const e = this.journal.entries;
    let lo = 0;
    let hi = e.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (e[mid]!.clock < clock) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  /**
   * What `path` is, as one string, for a TikZ figure job's record (figures/record.ts): `absent`,
   * `dir`, or the content's hash; `list:` and the names for a directory's listing (`list`). With
   * `overlay`, as the run sees it now (its outputs over the world, as a shell-escape program sees
   * it: texdist `runView`); without, the world alone. Nothing is journalled.
   */
  identity(path: string, o: { overlay: boolean; list?: boolean }): string {
    const p = this.#norm(path);
    const ov = o.overlay && p.startsWith('/p/') && !this.#promoteExclude.has(p) ? this.overlay.paths : null;
    if (o.list) {
      const names = new Set(this.#worldList(p) ?? []);
      let dir = names.size > 0 || kindOf(this.#resolve(p)) === 'dir';
      if (ov) {
        for (const [q, node] of ov) {
          if (!q.startsWith(p + '/') || this.#promoteExclude.has(q)) continue;
          const rest = q.slice(p.length + 1);
          const first = rest.split('/')[0]!;
          if (node === null && !rest.includes('/')) names.delete(first);
          else if (node !== null) {
            names.add(first);
            dir = true;
          }
        }
      }
      return dir ? `list:${[...names].sort().join('/')}` : 'list:none';
    }
    if (ov?.has(p)) {
      const node = ov.get(p);
      return node ? xxh64Hex(node.stream.view()) : 'absent';
    }
    const r = this.#resolve(p);
    const k = kindOf(r);
    if (k === 'dir') return 'dir';
    return this.#contentOfResolution(p, r)?.hash ?? 'absent';
  }

  /** This run's final outputs under /p, for the next generation: bytes, or null for deleted. */
  overlayOutputs(): Array<[string, Uint8Array | null]> {
    const out: Array<[string, Uint8Array | null]> = [];
    for (const [p, node] of this.overlay.paths) {
      if (!p.startsWith('/p/') || this.#promoteExclude.has(p)) continue;
      out.push([p, node ? node.stream.view().slice() : null]);
    }
    return out.sort((x, y) => (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0));
  }

  /** The length of each output `overlayOutputs` lists, as it stands, or -1 for one deleted. */
  outputLengths(): Map<string, number> {
    const out = new Map<string, number>();
    for (const [p, node] of this.overlay.paths) {
      if (!p.startsWith('/p/') || this.#promoteExclude.has(p)) continue;
      out.set(p, node ? node.stream.length : -1);
    }
    return out;
  }

  // ================================================================== persist/ (docs/06 §7)

  /**
   * The world as this VFS has read it, and its counters, for persist/: what a saved session keeps
   * beside its timeline. The editor's buffers are written as the project's files, as the journal
   * saw them: when the session is opened again, what is on disk is compared with them.
   */
  /**
   * Whether an editor buffer holds text the disk does not (unsaved changes, or a buffer for a file
   * the disk lacks). A session in that state is not saved (persist/): its saved typesetting would
   * keep text the user may yet discard, in TeXforge's data folder, and is never read back as it
   * was anyway, since reopening compares with the disk.
   */
  hasUnsavedText(): boolean {
    for (const [rel, c] of this.project.overrides) {
      const disk = this.project.disk.source.read(rel);
      if (c === null ? disk !== null : disk === null || !sameBytes(c.bytes, disk)) return true;
    }
    return false;
  }

  persistWorld(): VfsWorld {
    let project = this.project.disk.snapshot();
    if (this.project.overrides.size > 0) {
      const kinds = new Map(project.kinds);
      const content = new Map(project.content);
      const lists = new Map(project.lists);
      const sizes = new Map(project.sizes);
      const failures = new Map(project.failures);
      for (const [rel, c] of this.project.overrides) {
        content.set(rel, c?.bytes ?? null);
        kinds.set(rel, this.project.kind(rel));
        if (c) sizes.set(rel, c.length);
        else sizes.delete(rel);
        failures.delete(rel);
      }
      for (const rel of kinds.keys()) kinds.set(rel, this.project.kind(rel));
      for (const rel of lists.keys()) lists.set(rel, this.project.list(rel));
      project = { kinds, content, lists, mtimes: project.mtimes, sizes, failures };
    }
    return {
      project,
      out: this.#out?.snapshot() ?? null,
      seen: [...this.#seen],
      unreadable: [...this.#unreadable],
      deniedFile: [...this.#deniedFile],
      now: this.#now,
      editCount: this.#editCount,
      serial: this.#serial,
      outsideEpoch: this.#outsideEpoch,
      fingerprints: [...this.#fingerprints],
    };
  }

  /**
   * A world `persistWorld` wrote, taken as what this VFS has read (before anything is read or
   * applied): its answers are the saved session's until `outsideChanged` is told what differs on
   * disk now (`adoptedPaths`, `outsideDiffers`), and its clock is the saved session's until
   * `setClock`. Serial numbers go on after the saved ones, so that a timeline read back
   * (`restoreTimeline`) and its marks are told from new ones.
   */
  adoptWorld(w: VfsWorld): void {
    if (this.project.overrides.size > 0 || this.journal.length > 0) throw new Error('adoptWorld: this VFS has been used');
    this.project.disk.seed(w.project);
    if (this.#out && w.out) this.#out.seed(w.out);
    for (const p of w.seen) this.#seen.add(p);
    for (const p of w.unreadable) this.#unreadable.add(p);
    for (const [p, f] of w.deniedFile) this.#deniedFile.set(p, f);
    this.#now = w.now;
    this.#editCount = w.editCount;
    this.#outsideEpoch = w.outsideEpoch;
    if (w.serial > this.#serial) this.#serial = w.serial;
  }

  /**
   * After `adoptWorld`: the engine paths of everything read from the project's folder and outside
   * it, and of the files found unreadable or not allowed, to compare with the disk now.
   */
  adoptedPaths(): string[] {
    const out = new Set<string>();
    for (const rel of this.project.disk.lookedPaths()) if (rel !== '') out.add('/p/' + rel);
    if (this.#out) for (const rel of this.#out.lookedPaths()) if (rel !== '') out.add('/' + rel);
    for (const p of this.#unreadable) out.add(p);
    for (const p of this.#deniedFile.keys()) out.add(p);
    return [...out];
  }

  // ================================================================== Timeline: marks

  /** The host state at this moment, for a checkpoint taken now (docs/05 §8). */
  mark(): HostState {
    const extra: OverlayNode[] = [];
    for (const h of this.#handles.values()) if (h.target.t === 'overlay') extra.push(h.target.node);
    const handles = [...this.#handles.values()].map((h) => ({ ...h }));
    return new HostState(this, ++this.#serial, this.journal.length, this.journal.tailUid(), handles, this.#nextHandle, this.overlay.mark(extra));
  }

  /**
   * Return to a checkpoint's host state: the journal truncated to its index, the overlay to its
   * marks, the handles to their positions then. The world is not rolled back. Checkpoints taken
   * after `state` are discarded with the run they described.
   */
  rollback(state: HostState): void {
    if (state.owner !== this) throw new Error('host state from another VFS');
    if (this.#dead.some(([a, b]) => state.serial >= a && state.serial <= b)) {
      throw new Error('rollback to a checkpoint of an abandoned timeline');
    }
    if (state.journalIndex > this.journal.length || this.journal.tailUid(state.journalIndex) !== state.tailUid) {
      throw new Error('rollback to a checkpoint whose journal no longer exists');
    }
    if (this.#invalidFrom !== null && state.journalIndex > this.#invalidFrom) {
      throw new Error(`checkpoint at journal index ${state.journalIndex} is invalid: ${this.#invalidCause} (index ${this.#invalidFrom})`);
    }
    this.journal.truncate(state.journalIndex);
    this.#invalidFrom = null;
    this.#invalidCause = '';
    this.#handles = new Map(state.handles.map((h) => [h.id, { ...h }]));
    this.#pins.clear();
    this.#nextHandle = state.nextHandle;
    this.overlay.rollback(state.overlay);
    if (this.#serial > state.serial) this.#dead.push([state.serial + 1, this.#serial]);
  }

  // ================================================================== Timeline: a timeline kept

  /**
   * The whole timeline as it stands (journal, overlay, handles, the generation in force), kept
   * across the rollbacks and the run that follow until `restoreTimeline` or `dropTimeline`: a
   * rerun pass runs on a new timeline, and if a change abandons it, this one comes back with its
   * checkpoints (docs/05 §6). The world is not part of it (the caller applies no change between).
   */
  saveTimeline(): VfsTimeline {
    const extra: OverlayNode[] = [];
    for (const h of this.#handles.values()) if (h.target.t === 'overlay') extra.push(h.target.node);
    const t: VfsTimeline = {
      owner: this,
      journal: this.journal.save(),
      overlay: this.overlay.mark(extra),
      handles: [...this.#handles.values()].map((h) => ({ ...h })),
      nextHandle: this.#nextHandle,
      gen: this.#gen,
      invalidFrom: this.#invalidFrom,
      invalidCause: this.#invalidCause,
      serial: this.#serial,
      dead: this.#dead.map(([a, b]) => [a, b] as [number, number]),
    };
    this.overlay.keep();
    return t;
  }

  /**
   * Back to a timeline `saveTimeline` kept: its checkpoints are valid again, and those taken
   * since it was saved are not. With `keep` it stays kept (`dropTimeline` lets it go).
   */
  restoreTimeline(t: VfsTimeline, keep = false): void {
    if (t.owner !== this) throw new Error('timeline from another VFS');
    if (!keep) this.overlay.release();
    this.journal.restore(t.journal);
    this.overlay.rollback(t.overlay);
    this.#handles = new Map(t.handles.map((h) => [h.id, { ...h }]));
    this.#pins.clear();
    this.#nextHandle = t.nextHandle;
    this.#gen = t.gen;
    this.#invalidFrom = t.invalidFrom;
    this.#invalidCause = t.invalidCause;
    this.#dead = t.dead.map(([a, b]) => [a, b] as [number, number]);
    if (this.#serial > t.serial) this.#dead.push([t.serial + 1, this.#serial]);
  }

  /** The kept timeline will not come back (the pass was adopted). */
  dropTimeline(): void {
    this.overlay.release();
  }
}

/**
 * How the rerun loop compares a candidate generation with the one in force when some `.aux`
 * changes need no pass from where the file was read (docs/05 §6 "Injectable lines"): those paths
 * are left out of the journal's comparison, and the stretch that used a name they change is
 * invalid from `point` on.
 */
export interface GenerationJudgement {
  /** Generated paths the journal does not compare. */
  readonly exclude?: ReadonlySet<string>;
  /** The generation the journal's reads were made from, when it is not the one in force (their offsets are its). */
  readonly old?: Generation;
  /** The first use of a changed name: invalid from this entry, and from this clock. */
  readonly point?: { journalIndex: number; clock: number; cause: string; paths: string[] } | null;
  /**
   * With no point (no pass): how much further a run reading the new files gets, in quiescent
   * points and journal entries, than the finished run that read the old ones (aux-state.ts clockShift).
   */
  readonly shift?: { clock: number; entries: number };
}

/** What `Vfs.persistWorld` writes (plain data). */
export interface VfsWorld {
  readonly project: TreeRead;
  readonly out: TreeRead | null;
  readonly seen: readonly string[];
  readonly unreadable: readonly string[];
  readonly deniedFile: ReadonlyArray<readonly [string, string | null]>;
  readonly now: number;
  readonly editCount: number;
  readonly serial: number;
  readonly outsideEpoch: number;
  readonly fingerprints: readonly string[];
}

/** What `Vfs.saveTimeline` keeps (opaque). */
export interface VfsTimeline {
  readonly owner: object;
  readonly journal: JournalSave;
  readonly overlay: OverlayMark;
  readonly handles: readonly HandleRec[];
  readonly nextHandle: number;
  readonly gen: Generation;
  readonly invalidFrom: number | null;
  readonly invalidCause: string;
  readonly serial: number;
  readonly dead: ReadonlyArray<readonly [number, number]>;
}
