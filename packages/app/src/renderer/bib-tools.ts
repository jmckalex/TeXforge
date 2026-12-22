/**
 * The bibliography for a submission, the window's side (docs/11 §5f; shared/commands/bibliography.ts):
 *
 * - Extract Cited References…: the cited keys and data files from the session's bibliography
 *   files (object -6, docs/03 "The bibliography's files"; shared/bib-cited.ts), handed to main,
 *   which reads the `.bib` files, asks where to save and writes the new one (main/bib-tools.ts).
 *   Its notice offers to point `\bibliography{…}` at the new file: a separate choice, one undo
 *   step in the editor; the document is never changed otherwise.
 * - Inline Bibliography from .bbl, Remove Inlined Bibliography: the `.bbl` of the session's
 *   generation (never on disk) put in place of `\bibliography{…}` and taken out
 *   (shared/bib-inline.ts), as edits in the editor, in whichever of the document's files has the
 *   line (open or not: one not open is opened without being shown, as `\usepackage` offers do).
 *
 * The bibliography files are asked for when a command runs; while the session is still typesetting
 * the command waits for it to finish (a notice says so), so the files are a finished run's.
 */

import type { BibliographyFiles, FileId, Request, Resources, SessionMessage } from '@texforge/protocol';
import type { FileRead } from '@texforge/editor';

import type { ProjectInfo, TexforgeApi } from '../shared/api.ts';
import { bytesToText, citedKeys } from '../shared/bib-cited.ts';
import { bblToInline, hasInlined, INLINED_ALREADY, planInline, planRepoint, planRestore, type Change, type SourceText } from '../shared/bib-inline.ts';
import type { TextFormat } from '../shared/text-format.ts';
import type { WindowCommandFn } from './commands/handlers.ts';
import type { Notices } from './notices.ts';

/** The session's object for the bibliography's files (core/src/session/bibliography.ts). */
export const BIBLIOGRAPHY_FILES = -6;
/** How the commands' edits are told apart in the editor's history (not typing: the hard wrap refills nothing). */
export const BIB_EVENT = 'input.bibliography';
/** The longest the commands wait for the typesetting to finish, and for the session's answer (ms). */
const FINISH_WAIT_MS = 180_000;
const ANSWER_WAIT_MS = 15_000;
const NOTICE = 'bib-tools';

/** What of the editor pane the commands use (packages/editor's TexEditorPane has it all). */
interface BibEditor {
  textOf(file: FileId): string | null;
  replaceIn(file: FileId, changes: ReadonlyArray<{ from: number; to: number; insert: string }>, userEvent: string): boolean;
  open(file: FileRead, show?: boolean): void;
  buffers(): Array<{ file: FileId; format: TextFormat }>;
}

export interface BibToolsHost {
  api: TexforgeApi;
  editor: unknown;
  notices: Notices;
  send(m: Request): void;
  project(): ProjectInfo | null;
  /** Open the file if needed and put the cursor at the line (1-based). */
  reveal(file: FileId, line: number): void | Promise<void>;
}

/** `to` relative to the folder `from` (both project-relative, '/'-separated), as handlers.ts's relativePath. */
function relativeTo(from: string, to: string): string {
  const a = from ? from.split('/') : [];
  const b = to.split('/');
  let i = 0;
  while (i < a.length && i < b.length - 1 && a[i] === b[i]) i++;
  return [...Array<string>(a.length - i).fill('..'), ...b.slice(i)].join('/');
}

/** The document's own files that can hold `\bibliography` (not its .bib files, pictures, fonts). */
const TEXT_INPUT = /(^|\/)[^/.]+$|\.(tex|ltx|latex|inc|txt)$/i;

let instance: BibTools | null = null;

export class BibTools {
  readonly #host: BibToolsHost;
  #inputs: FileId[] = [];
  #phase: string | null = null;
  #answers: Array<(s: BibliographyFiles) => void> = [];
  #finishes: Array<() => void> = [];
  #busy = false;

  constructor(host: BibToolsHost) {
    this.#host = host;
    instance = this;
  }

  /** Every session message: the document's files from `structure`, the phase from `status`. */
  receive(m: SessionMessage): void {
    if (m.type === 'structure') this.#inputs = m.inputs;
    if (m.type === 'status') {
      this.#phase = m.phase;
      if (m.phase === 'settled' || m.phase === 'failed') for (const f of this.#finishes.splice(0)) f();
    }
  }

  /** Take the bibliography files out of a `resources` message; the rest, or null when nothing is left. */
  take(m: Resources): Resources | null {
    const mine = m.objects.find((o) => o.num === BIBLIOGRAPHY_FILES);
    if (!mine) return m;
    let state: BibliographyFiles | null = null;
    try {
      state = JSON.parse(new TextDecoder().decode(mine.bytes)) as BibliographyFiles;
    } catch {
      state = null;
    }
    if (state) for (const f of this.#answers.splice(0)) f(state);
    const rest = m.objects.filter((o) => o.num !== BIBLIOGRAPHY_FILES);
    return rest.length ? { ...m, objects: rest } : null;
  }

  projectChanged(): void {
    this.#inputs = [];
    this.#phase = null;
  }

  // ---------------------------------------------------------------- the commands

  async extract(): Promise<void> {
    await this.#once(async () => {
      const s = await this.#finished();
      if (!s) return;
      if (!s.program) return this.#refuse('The document was last typeset with no bibliography: nothing in its .aux or .bcf says what it cites.');
      const cited = citedKeys(s.program, s.files, s.job);
      if (!cited) return this.#refuse('The latest typesetting left no record of the citations.');
      if (cited.keys.length === 0 && !cited.all) return this.#refuse('The document cites no entries.');
      const reply = await this.#host.api.bibTools.extract({ job: s.job, data: cited.data, keys: cited.keys, all: cited.all });
      if (reply.kind === 'cancelled') return;
      const unreadLine = reply.unread.length ? `Not read: ${reply.unread.map((u) => `${u.name} (${u.message})`).join('; ')}.` : '';
      if (reply.kind === 'refused') return this.#refuse(reply.message, unreadLine);
      const counted = [`${reply.entries} ${reply.entries === 1 ? 'entry' : 'entries'}`];
      if (reply.strings) counted.push(`${reply.strings} @string ${reply.strings === 1 ? 'definition' : 'definitions'}`);
      if (reply.preambles) counted.push(`${reply.preambles === 1 ? 'the' : reply.preambles} @preamble`);
      const detail = [
        reply.missing.length ? `Cited but in no .bib file: ${reply.missing.map(bytesToText).join(', ')}.` : '',
        reply.linkedMissing.length ? `Named by an entry but in no .bib file: ${reply.linkedMissing.map((l) => `${bytesToText(l.key)} (${l.field} of ${bytesToText(l.from)})`).join(', ')}.` : '',
        unreadLine,
        cited.unsupported.length ? `Data sources that are not .bib files, left out: ${cited.unsupported.map(bytesToText).join(', ')}.` : '',
        reply.problems.length ? `Skipped, could not be read: ${reply.problems.map((p) => `${p.file}, line ${p.line}: ${p.message}`).join('; ')}.` : '',
      ]
        .filter(Boolean)
        .join(' ');
      const actions = [];
      if (reply.inProject) {
        const file = reply.file;
        actions.push({ label: 'Open', testId: 'bib-extract-open', run: () => void this.#host.reveal(file, 1) });
        if (s.program === 'bibtex') {
          const main = this.#host.project()?.main ?? '';
          const name = relativeTo(main.includes('/') ? main.slice(0, main.lastIndexOf('/')) : '', file).replace(/\.bib$/i, '');
          actions.push({ label: `Use in \\bibliography`, testId: 'bib-extract-use', run: () => void this.#repoint(name) });
        }
      }
      this.#host.notices.show({
        id: NOTICE,
        tone: detail && (reply.missing.length || reply.linkedMissing.length || reply.unread.length || reply.problems.length) ? 'warning' : 'info',
        text: `Wrote ${reply.file}: ${counted.join(', ')}.`,
        ...(detail ? { detail } : {}),
        actions,
        // its buttons stay until it is closed; a plain report goes by itself
        ...(detail || actions.length ? {} : { timeoutMs: 15_000 }),
      });
    });
  }

  async inline(): Promise<void> {
    await this.#once(async () => {
      const s = await this.#finished();
      if (!s) return;
      const files = await this.#sources();
      // inlined already: its run has no \bibdata, so this comes before what the run allows
      if (hasInlined(files.texts)) return this.#refuse(INLINED_ALREADY);
      // what the run's files allow, before the document's lines are looked at (biblatex has no \bibliography)
      const allowed = bblToInline(s, 'latin1');
      if (!allowed.ok) return this.#refuse(allowed.reason);
      const where = planInline(files.texts, '', s.job);
      if (!where.ok) return this.#refuse(where.reason);
      const bbl = bblToInline(s, files.formats.get(where.file)?.encoding ?? 'utf-8');
      if (!bbl.ok) return this.#refuse(bbl.reason);
      const plan = planInline(files.texts, bbl.bbl, s.job);
      if (!plan.ok) return this.#refuse(plan.reason);
      if (!(await this.#apply(plan.file, plan.changes, files.texts))) return;
      const file = plan.file;
      const line = plan.line;
      this.#host.notices.show({
        id: NOTICE,
        tone: 'info',
        text: plan.commented
          ? `Put ${s.job}.bbl into ${file} after the commented-out \\bibliography (line ${line}).`
          : `Put ${s.job}.bbl into ${file} in place of \\bibliography (line ${line}, now commented out). \\bibliographystyle stays: it sets the citations’ punctuation.`,
        detail: 'Remove Inlined Bibliography, in the Project menu, takes it out again.',
        actions: [{ label: 'Show', testId: 'bib-inline-show', run: () => void this.#host.reveal(file, line + 1) }],
        timeoutMs: 15_000,
      });
    });
  }

  async removeInlined(): Promise<void> {
    await this.#once(async () => {
      const files = await this.#sources();
      const plan = planRestore(files.texts);
      if (!plan.ok) return this.#refuse(plan.reason);
      for (const e of plan.edits) if (!(await this.#apply(e.file, e.changes, files.texts))) return;
      const where = plan.edits.map((e) => e.file).join(', ');
      this.#host.notices.show({
        id: NOTICE,
        tone: 'info',
        text: plan.uncommented ? `Took the inlined bibliography out of ${where}; \\bibliography is back as it was.` : `Took the inlined bibliography out of ${where}.`,
        timeoutMs: 10_000,
      });
    });
  }

  // ---------------------------------------------------------------- helpers

  async #once(f: () => Promise<void>): Promise<void> {
    if (this.#busy || !this.#host.project()) return;
    this.#busy = true;
    try {
      await f();
    } catch (err) {
      this.#refuse(err instanceof Error ? err.message : String(err));
    } finally {
      this.#busy = false;
    }
  }

  #refuse(text: string, detail = ''): void {
    this.#host.notices.show({ id: NOTICE, tone: 'warning', text, ...(detail ? { detail } : {}) });
  }

  /** Ask the session for its bibliography files. */
  #ask(): Promise<BibliographyFiles | null> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.#answers = this.#answers.filter((f) => f !== done);
        resolve(null);
      }, ANSWER_WAIT_MS);
      const done = (s: BibliographyFiles): void => {
        clearTimeout(timer);
        resolve(s);
      };
      this.#answers.push(done);
      this.#host.send({ type: 'resource', objects: [BIBLIOGRAPHY_FILES] });
    });
  }

  /** The bibliography files of a finished run: waits for the typesetting under way; null (said why) without. */
  async #finished(): Promise<BibliographyFiles | null> {
    let s = await this.#ask();
    for (let tries = 0; s && !s.settled && this.#phase !== 'failed' && tries < 3; tries++) {
      this.#host.notices.show({ id: NOTICE, tone: 'info', text: 'Waiting for the typesetting to finish…', sticky: true, progress: null });
      const finished = await new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => {
          this.#finishes = this.#finishes.filter((f) => f !== done);
          resolve(false);
        }, FINISH_WAIT_MS);
        const done = (): void => {
          clearTimeout(timer);
          resolve(true);
        };
        this.#finishes.push(done);
      });
      this.#host.notices.close(NOTICE);
      if (!finished) break;
      s = await this.#ask();
    }
    if (!s) {
      this.#refuse('The session did not answer: try again once the document has typeset.');
      return null;
    }
    if (!s.settled) {
      this.#refuse(this.#phase === 'failed' ? 'The latest typesetting stopped with an error: fix it (see Problems), then try again.' : 'The document has not finished typesetting: try again once it has.');
      return null;
    }
    return s;
  }

  /** The texts of the document's own files (the main file first) as the session has them, and their formats. */
  async #sources(): Promise<{ texts: SourceText[]; formats: Map<FileId, TextFormat> }> {
    const ed = this.#editor();
    const main = this.#host.project()?.main ?? null;
    const names = [...new Set([...(main ? [main] : []), ...this.#inputs.filter((f) => TEXT_INPUT.test(f))])];
    const texts: SourceText[] = [];
    const formats = new Map<FileId, TextFormat>();
    const open = new Map((ed?.buffers() ?? []).map((b) => [b.file, b.format]));
    for (const file of names) {
      const text = ed?.textOf(file) ?? null;
      if (text !== null) {
        texts.push({ file, text });
        const f = open.get(file);
        if (f) formats.set(file, f);
        continue;
      }
      try {
        const read = await this.#host.api.fs.read(file);
        texts.push({ file, text: read.text });
        formats.set(file, read.format);
      } catch {
        // gone, or outside the project: not one of the files the commands may edit
      }
    }
    return { texts, formats };
  }

  /** Apply edits to a file through the editor (opened without being shown if need be): one undo step. */
  async #apply(file: FileId, changes: readonly Change[], planned: readonly SourceText[]): Promise<boolean> {
    const ed = this.#editor();
    if (!ed) {
      this.#refuse('The editor is not ready.');
      return false;
    }
    if (ed.textOf(file) === null) ed.open(await this.#host.api.fs.read(file), false);
    const now = ed.textOf(file);
    if (now === null || now !== planned.find((t) => t.file === file)?.text) {
      this.#refuse(`${file} changed meanwhile: nothing was done. Try again.`);
      return false;
    }
    if (!ed.replaceIn(file, [...changes].sort((a, b) => a.from - b.from), BIB_EVENT)) {
      this.#refuse(`${file} could not be edited.`);
      return false;
    }
    return true;
  }

  /** Point the one `\bibliography{…}` at the extracted file (the notice's Use in \bibliography). */
  async #repoint(name: string): Promise<void> {
    await this.#once(async () => {
      const files = await this.#sources();
      const plan = planRepoint(files.texts, name);
      if (!plan.ok) return this.#refuse(plan.reason);
      if (!(await this.#apply(plan.file, plan.changes, files.texts))) return;
      this.#host.notices.show({ id: NOTICE, tone: 'info', text: `${plan.file}, line ${plan.line}: \\bibliography{${name}}.`, timeoutMs: 8000 });
    });
  }

  #editor(): BibEditor | null {
    const p = this.#host.editor as Partial<BibEditor> | null;
    return p && typeof p.textOf === 'function' && typeof p.replaceIn === 'function' && typeof p.open === 'function' && typeof p.buffers === 'function' ? (p as BibEditor) : null;
  }
}

/** The window's bibliography tools if made (window commands, tests). */
export function currentBibTools(): BibTools | null {
  return instance;
}

const withTools =
  (f: (t: BibTools) => Promise<void>): WindowCommandFn =>
  () => {
    const t = currentBibTools();
    return t ? f(t) : undefined;
  };

export const BIB_TOOLS_WINDOW_COMMANDS: Record<string, WindowCommandFn> = {
  'bib.extract-cited': withTools((t) => t.extract()),
  'bib.inline': withTools((t) => t.inline()),
  'bib.remove-inlined': withTools((t) => t.removeInlined()),
};
