/**
 * Writing TikZ's figures into the project folder (docs/19 §6): the one write into a project
 * folder TeXforge makes, and only of bytes its own figure jobs made. W1 to W7 are the rule; a
 * figure that fails any of them is not written at all, keeps working from memory, and is said once.
 *
 * W5 is the heart of it: a file already at a figure's name is replaced only if its content is in
 * TeXforge's ledger (W7) as a figure file TeXforge wrote under that name. A project's TeX code
 * chooses the names, so without it a document could have TeXforge overwrite any PDF in its folder.
 */
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import nodePath from 'node:path';
import { figureNameProblem } from '@texforge/texdist';

/** One figure to write: its name N and its files' bytes. */
export interface FigureFiles {
  name: string;
  pdf: Uint8Array;
  /** Absent when the job wrote none. */
  dpth: Uint8Array | null;
  md5: Uint8Array;
}

export interface WriteRefusal {
  /** The file, project-relative ('figures/main-figure0.pdf'), or the figure's name. */
  file: string;
  /** With `foreign`: every file of the figure TeXforge did not write (`file` is the first). */
  files?: string[];
  why: string;
  /** A regular file TeXforge did not write (W5): the user deletes it once. */
  foreign: boolean;
}

export interface WriteOutcome {
  /** Project-relative files written. */
  written: string[];
  refused: WriteRefusal[];
}

const sha256 = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

// ---------------------------------------------------------------- W7, the ledger

const LEDGER_MAX = 50_000;
const ledgers = new Map<string, FigureLedger>();

/**
 * W7: SHA-256 → basenames of every figure file TeXforge wrote, in TeXforge's data folder
 * (`tikz-figures.json`), never in a project; oldest first, at most 50,000 entries. One per file
 * per process (`FigureLedger.at`), so that sessions of one project do not race on it.
 */
export class FigureLedger {
  readonly file: string | null;
  /** `sha:basename`, in the order written (a Set keeps insertion order). */
  readonly #entries = new Set<string>();

  /** The ledger at `file` (shared within the process); null: in memory only (tests). */
  static at(file: string | null): FigureLedger {
    if (file === null) return new FigureLedger(null);
    let l = ledgers.get(file);
    if (!l) ledgers.set(file, (l = new FigureLedger(file)));
    return l;
  }

  private constructor(file: string | null) {
    this.file = file;
    if (!file) return;
    try {
      const j = JSON.parse(fs.readFileSync(file, 'utf8')) as { version?: number; entries?: Array<[string, string]> };
      for (const [h, b] of j.entries ?? []) if (typeof h === 'string' && typeof b === 'string') this.#entries.add(`${h}:${b}`);
    } catch {
      // Absent or unreadable: an empty ledger (nothing is replaced that it does not name).
    }
  }

  has(hash: string, basename: string): boolean {
    return this.#entries.has(`${hash}:${basename}`);
  }

  add(hash: string, basename: string): void {
    const k = `${hash}:${basename}`;
    this.#entries.delete(k);
    this.#entries.add(k);
    while (this.#entries.size > LEDGER_MAX) this.#entries.delete(this.#entries.values().next().value!);
  }

  /** Written atomically: a temporary file beside it, then renamed. */
  save(): void {
    if (!this.file) return;
    const entries = [...this.#entries].map((k) => {
      const i = k.indexOf(':');
      return [k.slice(0, i), k.slice(i + 1)];
    });
    fs.mkdirSync(nodePath.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, entries }));
    fs.renameSync(tmp, this.file);
  }
}

// ---------------------------------------------------------------- the rule

/** A target's state as W5 saw it, checked again just before the rename (W6). */
type Seen = { kind: 'absent' } | { kind: 'file'; dev: number; ino: number; size: number; mtimeMs: number };

function realpathOrNull(p: string): string | null {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return null;
  }
}

function lstatOrNull(p: string): fs.Stats | null {
  try {
    return fs.lstatSync(p);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw e;
  }
}

/** W3: the figure's folder, resolved, inside the project and not hidden; or why not. */
function folderOf(root: string, name: string): { rr: string; rd: string } | { why: string } {
  const rr = realpathOrNull(root);
  if (!rr) return { why: 'the project folder cannot be found' };
  const dir = nodePath.posix.dirname(name);
  const rd = realpathOrNull(nodePath.join(root, dir));
  if (!rd) return { why: `the folder ${dir === '.' ? 'of the project' : `${dir}/`} does not exist (TeXforge does not make it; TikZ needs it on the command line too)` };
  let st: fs.Stats;
  try {
    st = fs.statSync(rd);
  } catch {
    return { why: `the folder ${dir}/ cannot be read` };
  }
  if (!st.isDirectory()) return { why: `${dir} is not a folder` };
  if (rd !== rr && !(rd + nodePath.sep).startsWith(rr + nodePath.sep)) return { why: `the folder ${dir}/ leads out of the project` };
  const below = rd === rr ? [] : rd.slice(rr.length + 1).split(nodePath.sep);
  if (below.some((c) => c.startsWith('.'))) return { why: `the folder ${dir}/ is a hidden folder` };
  return { rr, rd };
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/**
 * Write the figures `figures` into the project at `root` as W1 to W7 say. Each figure's files are
 * all checked (W3 to W5) before any is written; then `.dpth`, `.pdf`, `.md5` last (W6). The
 * caller has checked W1 and W2 (what, and when).
 */
export function writeFigures(root: string, jobname: string, figures: readonly FigureFiles[], ledger: FigureLedger): WriteOutcome {
  const out: WriteOutcome = { written: [], refused: [] };
  let wroteAny = false;
  for (const f of figures) {
    const refuse = (file: string, why: string, foreign = false) => void out.refused.push({ file, why, foreign });
    // W4: the name, again.
    const bad = figureNameProblem(f.name, jobname);
    if (bad) {
      refuse(f.name, `its name is not allowed: ${bad}`);
      continue;
    }
    const base = nodePath.posix.basename(f.name);
    const files: Array<{ ext: string; bytes: Uint8Array }> = [
      ...(f.dpth ? [{ ext: 'dpth', bytes: f.dpth }] : []),
      { ext: 'pdf', bytes: f.pdf },
      { ext: 'md5', bytes: f.md5 },
    ];
    if (files.some((x) => Buffer.byteLength(`${base}.${x.ext}`) > 255)) {
      refuse(f.name, 'a file name would be longer than 255 bytes');
      continue;
    }
    // W3.
    const where = folderOf(root, f.name);
    if ('why' in where) {
      refuse(`${f.name}.pdf`, where.why);
      continue;
    }
    // W5, for all three before any is written.
    const plan: Array<{ rel: string; target: string; basename: string; bytes: Uint8Array; seen: Seen }> = [];
    const foreign: string[] = [];
    let ok = true;
    for (const x of files) {
      const basename = `${base}.${x.ext}`;
      const rel = `${f.name}.${x.ext}`;
      const target = nodePath.join(where.rd, basename);
      const st = lstatOrNull(target);
      if (st === null) {
        plan.push({ rel, target, basename, bytes: x.bytes, seen: { kind: 'absent' } });
        continue;
      }
      if (st.isSymbolicLink()) {
        refuse(rel, 'it is a symbolic link, which TeXforge never writes through or replaces');
        ok = false;
        break;
      }
      if (!st.isFile()) {
        refuse(rel, st.isDirectory() ? 'a folder has that name' : 'something other than a file has that name');
        ok = false;
        break;
      }
      const now = new Uint8Array(fs.readFileSync(target));
      // Exactly the bytes to be written: nothing to do (W2).
      if (sameBytes(now, x.bytes)) continue;
      if (!ledger.has(sha256(now), basename)) {
        foreign.push(rel);
        continue;
      }
      plan.push({ rel, target, basename, bytes: x.bytes, seen: { kind: 'file', dev: st.dev, ino: st.ino, size: st.size, mtimeMs: st.mtimeMs } });
    }
    if (!ok) continue;
    if (foreign.length > 0) {
      out.refused.push({ file: foreign[0]!, files: foreign, why: 'TeXforge did not write it', foreign: true });
      continue;
    }
    // W6.
    for (const p of plan) {
      const tmp = nodePath.join(where.rd, `.${p.basename}.texforge-${randomBytes(8).toString('hex')}.tmp`);
      let fd: number | null = null;
      try {
        fd = fs.openSync(tmp, 'wx', 0o666);
        fs.writeSync(fd, p.bytes);
        fs.fsyncSync(fd);
        fs.closeSync(fd);
        fd = null;
        if (realpathOrNull(nodePath.join(root, nodePath.posix.dirname(f.name))) !== where.rd) throw new Error('the folder changed while the figure was written');
        const st = lstatOrNull(p.target);
        const same =
          p.seen.kind === 'absent' ? st === null : st !== null && st.isFile() && !st.isSymbolicLink() && st.dev === p.seen.dev && st.ino === p.seen.ino && st.size === p.seen.size && st.mtimeMs === p.seen.mtimeMs;
        if (!same) throw new Error('the file changed while the figure was written');
        fs.renameSync(tmp, p.target);
        ledger.add(sha256(p.bytes), p.basename);
        wroteAny = true;
        out.written.push(p.rel);
      } catch (e) {
        if (fd !== null) fs.closeSync(fd);
        fs.rmSync(tmp, { force: true });
        refuse(p.rel, `it could not be written: ${(e as Error).message}`);
        break;
      }
    }
  }
  if (wroteAny) ledger.save();
  return out;
}

/** The warning for a refusal (docs/19 §6): the file, and what to do. */
export function refusalMessage(r: WriteRefusal): { message: string; help: string } {
  if (r.foreign) {
    const files = r.files ?? [r.file];
    const list = files.length === 1 ? files[0]! : `${files.slice(0, -1).join(', ')} and ${files.at(-1)!}`;
    const it = files.length === 1 ? 'it' : 'them';
    return {
      message: `TikZ figure ${files.length === 1 ? 'file' : 'files'} ${list} not saved: TeXforge did not make the ${files.length === 1 ? 'file' : 'files'} already there`,
      help: `TeXforge saves TikZ's figures in the project folder, but never replaces a file it did not make itself (a figure made earlier by pdflatex, say). It shows its own figure meanwhile. Delete ${list} once, and from then on TeXforge keeps ${it} up to date.`,
    };
  }
  return {
    message: `TikZ figure file ${r.file} was not saved: ${r.why}`,
    help: 'TeXforge uses the figure it made, in memory, and saves nothing for it. See TikZ figures in the help.',
  };
}
