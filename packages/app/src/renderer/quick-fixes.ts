/**
 * One-click fixes for common LaTeX errors, the window's side (docs/09 §7 "Quick fixes"; the fixes
 * themselves are editor/src/fixes, plain functions of a diagnostic and the text). This keeps what
 * they are computed from (which installed packages define a name, asked of main once per name;
 * the project's files; the text of a file that is not open), offers them (a Problems row's
 * buttons, the error mark's tooltip, Apply Fix), and applies the one chosen: computed again
 * against the text as it is then, so that a fix never edits text that has changed under it.
 *
 * What the fixes need comes in the background; when it comes the problems are shown again
 * (`changed`), with their fixes. What came is kept (and kept while it is asked again), so a row
 * drawn again on the next run has the same buttons at once: nothing blinks.
 */

import type { Diagnostic, FileId, Names } from '@texforge/protocol';
import type { FileRead } from '@texforge/editor';
import { quickFixes, type DefinedNames, type FixWorld, type QuickFix } from '@texforge/editor/fixes';

import type { ProjectInfo, TexforgeApi } from '../shared/api.ts';
import { pathForDocument } from './commands/handlers.ts';
import type { EditorPane } from './panes.ts';

/** What of the editor pane the fixes use (editor/src/pane.ts has them all). */
interface FixEditor {
  textOf(file: FileId): string | null;
  replaceIn(file: FileId, changes: ReadonlyArray<{ from: number; to: number; insert: string }>, userEvent: string): boolean;
}

export interface QuickFixHost {
  api: TexforgeApi;
  editor: EditorPane;
  project(): ProjectInfo | null;
  /** The packages the main file loads, with what they imply (document-facts.ts). */
  packages(): readonly string[];
  /** Add `\usepackage[options]{pkg}` to the main file (extras.ts; one undo step there). */
  addPackage(pkg: string, options: string): Promise<void>;
  /** Open the file if needed and put the cursor at the line and column (1-based). */
  reveal(file: FileId, line: number, column: number): Promise<void>;
  notice(text: string, tone?: 'info' | 'warning'): void;
  /** The fixes of the problems shown may have changed: show them again. */
  changed(): void;
}

/** How an edit fix is told apart in the editor's history (not typing: the hard wrap refills nothing). */
export const FIX_EVENT = 'input.fix';

/** One pass over the problems: the world they are computed in, the texts read, the fixes found. */
interface Pass {
  world: FixWorld;
  texts: Map<FileId, string | null>;
  fixes: Map<Diagnostic, QuickFix[]>;
}

/** How long the project's file list is trusted before it is asked again (ms). */
const FILES_FRESH_MS = 5000;

export class QuickFixes {
  readonly #host: QuickFixHost;
  /** `kind:name` → the installed packages that define it, best first. */
  readonly #definers = new Map<string, string[]>();
  readonly #asking = new Set<string>();
  #files: { at: number; list: string[] } | null = null;
  #filesAsked = false;
  /** Files not open: their text on disk, kept while read again. */
  readonly #disk = new Map<FileId, { text: string; at: number }>();
  readonly #reading = new Set<FileId>();
  #problems: readonly Diagnostic[] = [];
  #defined: DefinedNames | null = null;
  #changedTimer: ReturnType<typeof setTimeout> | null = null;
  /**
   * One pass over the problems (the Problems rows and the error marks drawn together): the texts
   * read once, each problem's fixes once. Ends with the task that made it.
   */
  #pass: Pass | null = null;

  constructor(host: QuickFixHost) {
    this.#host = host;
  }

  /** The problems as the shell shows them now (before the editor and the Problems list draw them). */
  problemsShown(items: readonly Diagnostic[]): void {
    this.#problems = items;
    this.#pass = null;
    const now = Date.now();
    for (const [file, v] of this.#disk) if (now - v.at > FILES_FRESH_MS) this.#readSoon(file);
  }

  /** Another project: nothing learnt of the last one holds. */
  projectChanged(): void {
    this.#files = null;
    this.#disk.clear();
    this.#defined = null;
    // (a package installed meanwhile is found when a project is opened again)
    this.#definers.clear();
  }

  /**
   * The names the live engine defines now (the seam for its list of defined names): misspellings
   * are corrected to these as well. Null: not known.
   */
  setDefined(names: DefinedNames | null): void {
    this.#defined = names;
    this.#changedSoon();
  }

  /** The session's list of the names defined after the preamble (docs/03 "Defined names"); an empty one: not known. */
  namesReceived(m: Names): void {
    this.setDefined(definedOf(m));
  }

  /** The fixes for a problem now, best first; empty while what they need is being asked for. */
  fixesFor(d: Diagnostic): QuickFix[] {
    // a .bib file's own checks: their fixes come with them (editor bib/check.ts)
    if (d.kind === 'bib') return this.#host.editor.bibFixes?.(d) ?? [];
    // ChkTeX's warnings: their fix comes with them (editor lint/chktex.ts)
    if (d.kind === 'lint') return this.#host.editor.lintFixes?.(d) ?? [];
    if (d.severity !== 'error' || !d.file || d.line === undefined) return [];
    const pass = this.#passNow();
    let fixes = pass.fixes.get(d);
    if (!fixes) {
      fixes = quickFixes(d, pass.world);
      pass.fixes.set(d, fixes);
    }
    return fixes;
  }

  #passNow(): Pass {
    if (!this.#pass) {
      const texts = new Map<FileId, string | null>();
      this.#pass = { world: this.#world(texts), texts, fixes: new Map() };
      const pass = this.#pass;
      setTimeout(() => {
        if (this.#pass === pass) this.#pass = null;
      }, 0);
    }
    return this.#pass;
  }

  /** Apply the fix `id` of `d`: computed again against the text now; a notice when it no longer applies. */
  async apply(d: Diagnostic, id: string): Promise<void> {
    this.#pass = null;
    const fix = this.fixesFor(d).find((f) => f.id === id);
    if (!fix) {
      this.#host.notice('That fix no longer applies: the text has changed.', 'warning');
      return;
    }
    await this.#run(d, fix);
  }

  async #run(d: Diagnostic, fix: QuickFix): Promise<void> {
    const editor = this.#editor();
    switch (fix.kind) {
      case 'package':
        await this.#host.addPackage(fix.package, fix.options);
        return;
      case 'edit': {
        if (!editor || !(await this.#ensureOpen(fix.file))) return;
        editor.replaceIn(fix.file, [...fix.changes].sort((a, b) => a.from - b.from), FIX_EVENT);
        const text = editor.textOf(fix.file);
        if (text !== null) {
          // the cursor after the first change, as if it had been typed there
          const first = [...fix.changes].sort((a, b) => a.from - b.from)[0]!;
          const shift = fix.changes.filter((c) => c.from < first.from).reduce((n, c) => n + c.insert.length - (c.to - c.from), 0);
          const at = lineColumn(text, fix.select ? fix.select.head : first.from + shift + first.insert.length);
          await this.#host.reveal(fix.file, at.line, at.column);
        }
        return;
      }
      case 'goto': {
        const text = this.#text(fix.file);
        if (text === null) return;
        const at = lineColumn(text, fix.from);
        await this.#host.reveal(fix.file, at.line, at.column);
        return;
      }
      case 'choose-file': {
        const abs = await this.#host.api.commands.pickFile(fix.purpose);
        if (!abs) return;
        let ref = pathForDocument(abs, this.#host.project());
        if (fix.dropTex) ref = ref.replace(/\.tex$/i, '');
        if (!editor || !(await this.#ensureOpen(fix.file))) return;
        // the text may have changed while the dialog was open: where the argument is now
        this.#pass = null;
        const now = this.fixesFor(d).find((f) => f.id === fix.id);
        if (!now || now.kind !== 'choose-file') {
          this.#host.notice('That fix no longer applies: the text has changed.', 'warning');
          return;
        }
        editor.replaceIn(now.file, [{ from: now.from, to: now.to, insert: ref }], FIX_EVENT);
        const text = editor.textOf(now.file);
        if (text !== null) {
          const at = lineColumn(text, now.from + ref.length);
          await this.#host.reveal(now.file, at.line, at.column);
        }
        return;
      }
    }
  }

  // ---------------------------------------------------------------- what the fixes are computed from

  #world(texts: Map<FileId, string | null>): FixWorld {
    const project = this.#host.project();
    return {
      text: (file) => {
        if (!texts.has(file)) texts.set(file, this.#text(file));
        return texts.get(file)!;
      },
      lineNow: (d) => {
        if (!d.file || d.line === undefined) return null;
        // an open file's line is mapped through the edits since; a closed one's is as on disk
        return this.#host.editor.tabs().includes(d.file) ? this.#host.editor.lineNow(d.file, d.line, d.version) : d.line;
      },
      main: project?.main ?? null,
      packages: this.#host.packages(),
      definers: (name, kind) => this.#definersOf(name, kind),
      defined: () => this.#defined,
      files: () => this.#projectFiles(),
      all: this.#problems,
    };
  }

  #editor(): FixEditor | null {
    const p = this.#host.editor as unknown as Partial<FixEditor>;
    return typeof p.textOf === 'function' && typeof p.replaceIn === 'function' ? (p as FixEditor) : null;
  }

  /** A file's text: the editor's when it is open, else as last read from disk (read in the background). */
  #text(file: FileId): string | null {
    const open = this.#editor()?.textOf(file) ?? null;
    if (open !== null) return open;
    const kept = this.#disk.get(file);
    if (!kept) this.#readSoon(file);
    return kept?.text ?? null;
  }

  #readSoon(file: FileId): void {
    if (this.#reading.has(file)) return;
    this.#reading.add(file);
    void this.#host.api.fs
      .read(file)
      .then((r) => {
        const text = (r as FileRead).text;
        const before = this.#disk.get(file)?.text;
        this.#disk.set(file, { text, at: Date.now() });
        if (before !== text) this.#changedSoon();
      })
      .catch(() => undefined)
      .finally(() => this.#reading.delete(file));
  }

  #definersOf(name: string, kind: 'command' | 'environment'): readonly string[] | undefined {
    const key = `${kind}:${name}`;
    const kept = this.#definers.get(key);
    if (kept) return kept;
    if (!this.#asking.has(key) && /^[A-Za-z]{1,63}\*?$/.test(name)) {
      this.#asking.add(key);
      void this.#host.api.assist
        .definers([{ name, kind }])
        .then((answer) => {
          this.#definers.set(key, Array.isArray(answer[key]) ? answer[key] : []);
          this.#changedSoon();
        })
        .catch(() => this.#definers.set(key, []))
        .finally(() => this.#asking.delete(key));
    }
    return undefined;
  }

  #projectFiles(): readonly string[] | undefined {
    const now = Date.now();
    if ((!this.#files || now - this.#files.at > FILES_FRESH_MS) && !this.#filesAsked) {
      this.#filesAsked = true;
      void this.#host.api.project
        .files()
        .then((list) => {
          const paths = list.map((f) => f.path);
          const before = this.#files?.list.join('\n');
          this.#files = { at: Date.now(), list: paths };
          if (before !== paths.join('\n')) this.#changedSoon();
        })
        .catch(() => undefined)
        .finally(() => (this.#filesAsked = false));
    }
    return this.#files?.list;
  }

  async #ensureOpen(file: FileId): Promise<boolean> {
    const editor = this.#editor();
    if (!editor) return false;
    if (editor.textOf(file) !== null) return true;
    try {
      this.#host.editor.open((await this.#host.api.fs.read(file)) as FileRead, false);
    } catch {
      return false;
    }
    return editor.textOf(file) !== null;
  }

  /** Several answers in a row show the problems again once. */
  #changedSoon(): void {
    if (this.#changedTimer) return;
    this.#changedTimer = setTimeout(() => {
      this.#changedTimer = null;
      this.#host.changed();
    }, 30);
  }
}

/** Line and column (1-based) of an offset. */
function lineColumn(text: string, pos: number): { line: number; column: number } {
  const before = text.slice(0, Math.max(0, Math.min(pos, text.length)));
  const nl = before.lastIndexOf('\n');
  return { line: before.split('\n').length, column: before.length - nl };
}

/**
 * The commands and environments of the session's list of defined names, for "did you mean" (its
 * user-facing names: the internal ones are no one's misspelling). An empty list (another document
 * shown, no list yet): null.
 */
export function definedOf(m: Names): DefinedNames | null {
  if (m.names.length === 0) return null;
  const commands: string[] = [];
  const environments: string[] = [];
  for (const n of m.names) (n.kind === 'environment' ? environments : commands).push(n.name);
  return { commands, environments };
}
