/**
 * The project window's side of the picture windows (docs/22 §3.1, §2.4; main/picture-window.ts):
 * Edit → Edit Picture links the `tikzpicture` (or inline `\tikz`) at the cursor in the editor and
 * asks main for its window; Insert → Picture… links an empty place at the cursor for a new picture.
 * A picture window's Apply comes back from main as `picture-apply`, which the editor makes as one
 * Undo step (or refuses, saying why), with the TikZ libraries the picture needs and the layers'
 * preamble lines (`\pgfdeclarelayer`, `\pgfsetlayers`) added to the main file's preamble: in the
 * same step when the picture is in the main file, else as a step of its own there. Named styles'
 * intents and new colours (packages/tikz preamble-edits.ts) go the same way; they need the main
 * file, and one that cannot be made against its text refuses the whole Apply (nothing changes).
 * The window is sent the paper's preamble when it opens (to read its layers, styles and colours).
 * Save as Figure File… comes back as `picture-figure`: the file is written through the project
 * write path (inside the project, never over a file), then the picture is replaced by its `\input`.
 * The window's closing drops the link. While a window is open its picture has a mark in the
 * editor's gutter, amber while the window has changes not applied (`picture-pending`); a click on
 * the mark brings the window forward (`focus`). A right click in the preview on a picture offers
 * Edit Picture (`previewMenu`, through SyncTeX's records), which opens the picture's file at the
 * picture and runs Edit Picture there.
 */

import type { FileRead, PictureAtCursor, PictureOnLine, PictureWrap } from '@texforge/editor';
import { packagesLoaded, picturesOnLine, usepackageChange } from '@texforge/editor';
import type { SourceLine, SourcePoint } from '@texforge/preview/pane';
import { isDiagramPicture, packagesNeeded } from '@texforge/tikz';

import type { FileId } from '@texforge/protocol';
import { checkPreambleExtra, preambleEdits } from '@texforge/tikz';
import type { NewColour, PreambleStyleIntent } from '@texforge/tikz';
import type { TexforgeApi } from '../shared/api.ts';
import { DATA_EDIT_MAX, dataPathOf, paperPreamble, type DiagramTemplate, type PictureApplyResult, type PictureDataFile, type PictureDataRead } from '../shared/picture-api.ts';
import { TIKZ_EDITOR } from '../shared/features.ts';

/** What the editor pane gives (TexEditorPane). */
export interface PictureEditor {
  pictureAtCursor(): PictureAtCursor | { error: string };
  newPictureAtCursor(): PictureAtCursor | { error: string };
  applyPicture(
    id: number,
    base: string,
    text: string,
    more?: { libraries?: readonly string[]; preamble?: readonly string[]; styles?: readonly PreambleStyleIntent[]; colours?: readonly NewColour[]; packages?: readonly string[]; main?: FileId | null; wrap?: PictureWrap | null; files?: ReadonlyArray<{ file: FileId; base: string; text: string }> },
  ): { ok: true; libraries?: string[]; preamble?: string[]; packages?: string[] } | { ok: false; reason: string };
  addTikzLibraries(file: FileId, libraries: readonly string[]): string[] | null;
  addPreambleLines(file: FileId, lines: readonly string[]): string[] | null;
  addPreambleEdits?(file: FileId, edits: { libraries?: readonly string[]; lines?: readonly string[]; styles?: readonly PreambleStyleIntent[]; colours?: readonly NewColour[] }): { libraries: string[]; lines: string[]; styles: string[]; colours: string[] } | { error: string } | null;
  addPicturePackages?(file: FileId, packages: readonly string[]): string[] | null;
  dropPicture(id: number): void;
  textOf(file: FileId): string | null;
  insertInto(file: FileId, from: number, insert: string): boolean;
  open(read: FileRead, show?: boolean): void;
  show(file: FileId): boolean;
  /** The gutter mark of link `id`: whether its window has changes not applied. */
  setPicturePending?(id: number, pending: boolean): void;
  /** A line of an earlier version of an open file, in its text now. */
  lineNow?(file: FileId, line: number, version: number | undefined): number;
}

export interface PictureLinksHost {
  api: TexforgeApi;
  editor(): Partial<PictureEditor> | null;
  /** The slot of the session that typesets the document shown, or null without one. */
  slot(): number | null;
  /** The project's main file, or null. */
  main(): FileId | null;
  notice(text: string, tone: 'info' | 'error'): void;
  /** Open a project file (if it is not open) and put the cursor at a line and column (1-based), as an inverse search does. */
  reveal?(file: FileId, line: number, column: number): Promise<void>;
}

/** Packages that load TikZ themselves. */
const LOADS_TIKZ = ['tikz', 'pgfplots', 'tikz-cd', 'circuitikz', 'forest', 'tkz-euclide', 'tikzpeople'];

export class PictureLinks {
  readonly #host: PictureLinksHost;

  constructor(host: PictureLinksHost) {
    this.#host = host;
    host.api.on('picture-apply', ({ nonce, link, base, text, libraries, preamble, styles, colours, wrap, files }) => {
      void this.#apply(link, base, text, libraries ?? [], preamble ?? [], wrap ?? null, styles, colours, files ?? []).then((result) => host.api.picture.applied(nonce, result));
    });
    host.api.on('picture-figure', ({ nonce, link, base, text, name, libraries, preamble, styles, colours }) => {
      void this.#figure(link, base, text, name, libraries ?? [], preamble ?? [], styles, colours).then((result) => host.api.picture.applied(nonce, result));
    });
    host.api.on('picture-read-data', ({ nonce, path }) => {
      void this.#readData(path).then((result) => host.api.picture.applied(nonce, result));
    });
    host.api.on('picture-closed', ({ link }) => this.#editor()?.dropPicture(link));
    host.api.on('picture-pending', ({ link, pending }) => this.#editor()?.setPicturePending?.(link, pending));
  }

  /** A click on a picture's gutter mark: its window brought forward. */
  focus(link: number): void {
    this.#host.api.picture.focus(link);
  }

  /** A file's text: the editor's when it is open, else read (null: not a project file, such as beamer's `.vrb`). */
  async #textOf(ed: PictureEditor, file: FileId): Promise<string | null> {
    if (!/\.(tex|ltx|tikz|pgf)$/i.test(file)) return null;
    return ed.textOf(file) ?? ((await this.#host.api.fs.read(file).catch(() => null)) as FileRead | null)?.text ?? null;
  }

  /**
   * The pictures a right click in the preview is on (`point`: SyncTeX's line under the pointer and
   * the page's lines; packages/preview controller `placeUnder`): the picture whose range covers the
   * line under the pointer (a drawing has the line of its `\end{tikzpicture}`, a node's text its
   * own); in a beamer frame not `fragile`, whose slides all have the `\end{frame}` line, the
   * frame's pictures; in a `fragile` frame, typeset from beamer's `.vrb` file, those of the frame
   * whose `\end{frame}` line the page's other records have. Lines are carried to the editor's text now.
   */
  async picturesAt(point: SourcePoint): Promise<{ file: FileId; pictures: PictureOnLine[] } | null> {
    const ed = this.#editor();
    if (!ed) return null;
    const tries: Array<{ at: SourceLine; frameOnly: boolean }> = [];
    if (point.at) tries.push({ at: point.at, frameOnly: false });
    // the frame of a fragile frame's slide (its own lines are the .vrb file's)
    if (!point.at || !/\.(tex|ltx|tikz|pgf)$/i.test(point.at.file)) for (const at of point.page.slice(0, 4)) tries.push({ at, frameOnly: true });
    for (const t of tries) {
      const text = await this.#textOf(ed, t.at.file);
      if (text === null) continue;
      const line = ed.lineNow ? ed.lineNow(t.at.file, t.at.line, t.at.version) : t.at.line;
      const pictures = picturesOnLine(text, line, { frameOnly: t.frameOnly });
      if (pictures.length > 0) return { file: t.at.file, pictures: pictures.slice(0, 8) };
    }
    return null;
  }

  /**
   * The preview's right click (shell.ts): on a picture, main's menu (Edit Picture, or one item per
   * picture of a beamer frame); the one chosen opened as Edit Picture opens the picture at the
   * cursor, after its file is shown with the cursor at its start. False when the point is on no picture.
   */
  async previewMenu(point: SourcePoint): Promise<boolean> {
    // held back from this release (shared/features.ts): no Edit Picture on a page
    if (!TIKZ_EDITOR) return false;
    const found = await this.picturesAt(point);
    if (!found || !this.#host.reveal) return false;
    const choice = await this.#host.api.window.previewMenu(found.pictures.map((p) => p.line)).catch(() => null);
    const chosen = choice === null ? undefined : found.pictures[choice];
    if (!chosen) return true;
    // the text as it is now (the menu waited for the user)
    const now = await this.picturesAt(point);
    const p = now?.file === found.file ? now.pictures.find((x) => x.line === chosen.line) : undefined;
    const ed = this.#editor();
    const text = p && ed ? await this.#textOf(ed, found.file) : null;
    if (!p || text === null) return true;
    const column = p.from - (text.lastIndexOf('\n', p.from - 1) + 1) + 1;
    await this.#host.reveal(found.file, p.line, column);
    await this.editAtCursor();
    return true;
  }

  #editor(): PictureEditor | null {
    const ed = this.#host.editor();
    return ed && ed.pictureAtCursor && ed.applyPicture && ed.dropPicture ? (ed as PictureEditor) : null;
  }

  /** The main file's text, opened in the editor (not shown) if it is not open yet. */
  async #mainText(ed: PictureEditor, main: FileId): Promise<string | null> {
    let text = ed.textOf(main);
    if (text === null) {
      const read = (await this.#host.api.fs.read(main).catch(() => null)) as FileRead | null;
      if (!read) return null;
      ed.open(read, false);
      text = ed.textOf(main);
    }
    return text;
  }

  async #apply(
    link: number,
    base: string,
    text: string,
    libraries: string[],
    preamble: string[],
    wrap: PictureWrap | null,
    rawStyles?: unknown,
    rawColours?: unknown,
    files: readonly PictureDataFile[] = [],
  ): Promise<PictureApplyResult> {
    const ed = this.#editor();
    if (!ed) return { ok: false, reason: 'The paper’s editor is not ready.' };
    const main = this.#host.main();
    // named styles and new colours: checked again here (main checked them), and they need the main file's preamble
    const extra = checkPreambleExtra(rawStyles ?? [], rawColours ?? []);
    if (!extra) return { ok: false, reason: 'The named styles or the new colours for the preamble cannot be applied.' };
    const { styles, colours } = extra;
    const intents = styles.length > 0 || colours.length > 0;
    if (intents) {
      if (!main) return { ok: false, reason: 'Not applied: the styles and colours go in the main file’s preamble, and the main window has no main file now. Show the paper there, then Apply.' };
      const mainText = await this.#mainText(ed, main);
      if (mainText === null) return { ok: false, reason: `Not applied: the styles and colours go in ${main}’s preamble, which could not be read. Open it in the main window, then Apply.` };
      // one that cannot be made refuses the whole, before anything changes
      const check = preambleEdits(mainText, { libraries, lines: preamble, styles, colours });
      if ('error' in check) return { ok: false, reason: `Not applied: ${check.error}.` };
    }
    // data files (docs/26 P5): the changed ones opened in the editor (not shown), to change in their tabs with the picture
    const changed: Array<{ file: FileId; base: string; text: string }> = [];
    for (const f of files) {
      if (f.base === null) continue;
      if (ed.textOf(f.path) === null) {
        const read = (await this.#host.api.fs.read(f.path).catch(() => null)) as FileRead | null;
        if (!read) return { ok: false, reason: `${f.path} could not be read.` };
        ed.open(read, false);
      }
      changed.push({ file: f.path, base: f.base, text: f.text });
    }
    // new ones (Insert → Plot…'s CSV): written first, through the project's write path, only where no file is
    const made: string[] = [];
    for (const f of files) {
      if (f.base !== null) continue;
      const written = await this.#host.api.fs.write(f.path, f.text, null, null).catch((e: unknown) => ({ ok: false as const, message: e instanceof Error ? e.message : String(e) }));
      if (!written.ok) return { ok: false, reason: `${f.path} was not written: ${'message' in written ? written.message : 'refused'}.${made.length ? ` (${made.join(', ')} ${made.length === 1 ? 'was' : 'were'} written.)` : ''}` };
      made.push(f.path);
    }
    // a new diagram in a paper without tikz-cd: \usepackage{tikz-cd} with it (docs/24 §5)
    const mainText = main && isDiagramPicture(text) ? await this.#mainText(ed, main) : null;
    const packages = mainText !== null ? packagesNeeded(mainText, text) : [];
    const r = ed.applyPicture(link, base, text, { libraries, preamble, ...(intents ? { styles, colours } : {}), ...(packages.length > 0 ? { packages } : {}), main, wrap, ...(changed.length > 0 ? { files: changed } : {}) });
    if (!r.ok) return made.length ? { ok: false, reason: `${made.join(', ')} ${made.length === 1 ? 'was' : 'were'} written, but the picture was not applied: ${r.reason}` } : r;
    if (made.length) this.#host.notice(`The plot’s data are in ${made.join(', ')}.`, 'info');
    let added = r.libraries ?? [];
    let lines = r.preamble ?? [];
    let packageLines = r.packages ?? [];
    let named: string[] = r.libraries !== undefined ? styles.map((x) => x.name) : [];
    let defined: string[] = r.libraries !== undefined ? colours.map((x) => x.name) : [];
    // the picture in another file: the main file's preamble as a change of its own (the package; libraries, the layers' lines, styles, colours)
    if ((libraries.length > 0 || preamble.length > 0 || intents || packages.length > 0) && main && r.libraries === undefined) {
      if ((await this.#mainText(ed, main)) !== null) {
        if (packages.length > 0 && ed.addPicturePackages) packageLines = ed.addPicturePackages(main, packages) ?? [];
        if (libraries.length === 0 && preamble.length === 0 && !intents) {
          // the package alone
        } else if (ed.addPreambleEdits) {
          const e = ed.addPreambleEdits(main, { libraries, lines: preamble, styles, colours });
          if (e && 'error' in e) this.#host.notice(`The picture was applied, but ${main}’s preamble was not changed: ${e.error}.`, 'error');
          else if (e) [added, lines, named, defined] = [e.libraries, e.lines, e.styles, e.colours];
        } else {
          if (libraries.length > 0) added = ed.addTikzLibraries(main, libraries) ?? [];
          if (preamble.length > 0 && ed.addPreambleLines) lines = ed.addPreambleLines(main, preamble) ?? [];
        }
      }
    }
    const what = [
      ...packageLines,
      ...(added.length > 0 ? [`\\usetikzlibrary{${added.join(',')}}`] : []),
      ...lines,
      ...(named.length > 0 ? [`the style${named.length > 1 ? 's' : ''} ${[...new Set(named)].join(', ')}`] : []),
      ...(defined.length > 0 ? [`the colour${defined.length > 1 ? 's' : ''} ${defined.join(', ')}`] : []),
    ];
    if (what.length > 0) this.#host.notice(named.length > 0 || defined.length > 0 ? `${main}’s preamble: ${what.join(', ')}.` : `Added ${what.join(', ')} to ${main}.`, 'info');
    return { ok: true };
  }

  /**
   * A data file a picture's plot reads (docs/26 P5), named as the picture writes it: its project
   * path and text, the editor's when it is open there, else the disk's (null: no such file); why
   * not, when it is outside the project, not a data file, or longer than a window edits.
   */
  async #readData(written: string): Promise<PictureDataRead> {
    const p = dataPathOf(written);
    if ('why' in p) return { ok: false, reason: p.why };
    const ed = this.#editor();
    const open = ed?.textOf(p.path) ?? null;
    let text = open;
    if (text === null) {
      const read = await this.#host.api.fs.read(p.path).then(
        (r) => r as FileRead,
        (e: unknown) => (/\(missing\)|ENOENT|not found|no such/i.test(e instanceof Error ? e.message : String(e)) ? null : undefined),
      );
      if (read === undefined) return { ok: false, reason: 'it could not be read' };
      text = read?.text ?? null;
    }
    if (text !== null && text.length > DATA_EDIT_MAX) return { ok: false, reason: 'longer than 1 MiB: typeset, not edited here' };
    return { ok: true, path: p.path, text, open: open !== null };
  }

  async #figure(link: number, base: string, text: string, name: string, libraries: string[], preamble: string[], styles?: unknown, colours?: unknown): Promise<PictureApplyResult> {
    const ed = this.#editor();
    if (!ed) return { ok: false, reason: 'The paper’s editor is not ready.' };
    const rel = `figures/${name}.tex`;
    const body = text.endsWith('\n') ? text : `${text}\n`;
    const written = await this.#host.api.fs.write(rel, body, null, null).catch((e: unknown) => ({ ok: false as const, message: e instanceof Error ? e.message : String(e) }));
    if (!written.ok) return { ok: false, reason: `${rel} was not written: ${'message' in written ? written.message : 'refused'}.` };
    const r = await this.#apply(link, base, `\\input{figures/${name}}`, libraries, preamble, null, styles, colours);
    if (!r.ok) return { ok: false, reason: `${rel} was written, but the picture was not replaced: ${r.reason}` };
    this.#host.notice(`The picture is in ${rel} now; the paper has \\input{figures/${name}} in its place.`, 'info');
    return { ok: true };
  }

  async #open(p: PictureAtCursor, ed: PictureEditor, o: { template?: DiagramTemplate | undefined; plot?: boolean } = {}): Promise<void> {
    const slot = this.#host.slot();
    if (slot === null) {
      if (!p.existing) ed.dropPicture(p.id);
      this.#host.notice('The paper has no session yet: open it, and try again once it is typeset.', 'info');
      return;
    }
    // the paper's preamble, for the window to read its layers (the main file read, not opened, when it is not open)
    const main = this.#host.main();
    const mainText = main ? (ed.textOf(main) ?? ((await this.#host.api.fs.read(main).catch(() => null)) as FileRead | null)?.text ?? null) : null;
    const preamble = mainText === null ? '' : paperPreamble(mainText);
    const answer = await this.#host.api.picture
      .open({ link: p.id, file: p.file, slot, version: Math.max(1, p.version), from: p.bytes.from, to: p.bytes.to, text: p.text, line: p.line, label: p.label, preamble, ...(o.template && !p.existing ? { template: o.template } : {}), ...(o.plot ? { plot: true } : {}) })
      .catch(() => 'refused' as const);
    if (answer === 'refused') {
      if (!p.existing) ed.dropPicture(p.id);
      this.#host.notice('The picture window could not be opened.', 'error');
    }
  }

  /** Edit → Edit Picture: the picture at the cursor in its window (a new one, or its own brought forward). */
  async editAtCursor(): Promise<void> {
    // held back from this release (shared/features.ts): every way in ends here (menu, key, right clicks)
    if (!TIKZ_EDITOR) return;
    const ed = this.#editor();
    if (!ed) return;
    if (this.#host.slot() === null) {
      this.#host.notice('The paper has no session yet: open it, and Edit Picture again once it is typeset.', 'info');
      return;
    }
    const p = ed.pictureAtCursor();
    if ('error' in p) {
      this.#host.notice(p.error, 'info');
      return;
    }
    await this.#open(p, ed);
  }

  /**
   * Insert → Picture…: a picture window with an empty picture for the place at the cursor. A main
   * file without TikZ gets `\usepackage{tikz}` first (one Undo step, as Insert adds packages).
   * Insert → Commutative Diagram… (`template`): the window starts with the template's diagram, and
   * the paper is left alone until Apply, which adds `\usepackage{tikz-cd}` in the picture's Undo
   * step when the paper lacks it (docs/24 §5).
   */
  /** Insert → Plot…: a new picture with an axis at the cursor (pgfplots goes into the preamble on Apply, so tikz is not added first). */
  async newPlotAtCursor(): Promise<void> {
    if (!TIKZ_EDITOR) return;
    const ed = this.#editor();
    if (!ed || !ed.newPictureAtCursor) return;
    const p = ed.newPictureAtCursor();
    if ('error' in p) {
      this.#host.notice(p.error, 'info');
      return;
    }
    await this.#open(p, ed, { plot: true });
  }

  /** Insert → Picture…, and Insert → Commutative Diagram… with a template (tikz-cd goes in on Apply, so tikz is not added first). */
  async newAtCursor(template?: DiagramTemplate): Promise<void> {
    if (!TIKZ_EDITOR) return;
    const ed = this.#editor();
    if (!ed || !ed.newPictureAtCursor) return;
    const main = this.#host.main();
    if (main && !template) {
      const text = await this.#mainText(ed, main);
      if (text !== null && !LOADS_TIKZ.some((p) => packagesLoaded(text).has(p))) {
        const change = usepackageChange(text, 'tikz');
        if (change && ed.insertInto(main, change.from, change.insert)) this.#host.notice(`Added \\usepackage{tikz} to ${main}.`, 'info');
      }
    }
    const p = ed.newPictureAtCursor();
    if ('error' in p) {
      this.#host.notice(p.error, 'info');
      return;
    }
    await this.#open(p, ed, { template });
  }
}
