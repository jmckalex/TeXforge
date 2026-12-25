/**
 * The project window's side of the table windows (docs/25 §5; main/table-window.ts): Edit → Table →
 * Edit Table (or the editor's right click in a table) links the table at the cursor in the editor
 * (the float around it when the float holds that one table, else its environment; editor
 * table-link.ts) and asks main for its window. A table window's Apply comes back from main as
 * `table-apply`, which the editor makes as one Undo step (or refuses, saying why), with the
 * packages the window's edits need added to the main file's preamble: in the same step when the
 * table is in the main file, else as a step of its own there. The window is sent the paper's
 * preamble when it opens (to read its packages and colours). Its closing drops the link. While a
 * window is open its table has a mark in the editor's gutter, amber while the window has changes
 * not applied (`table-pending`); a click on the mark brings the window forward (`focus`). A
 * window's Rename Everywhere opens the project's Rename for its label (`table-rename`), which finds
 * and lists the label's uses before it changes them; the window follows the paper's change.
 */

import type { FileRead, TableAtCursor } from '@texforge/editor';
import type { FileId } from '@texforge/protocol';

import type { TexforgeApi } from '../shared/api.ts';
import { paperPreamble } from '../shared/picture-api.ts';
import type { TableApplyResult } from '../shared/table-api.ts';
import type { PackageAdded } from './panes.ts';

/** What the editor pane gives (TexEditorPane). */
export interface TableEditor {
  tableAtCursor(): TableAtCursor | { error: string };
  applyTable(id: number, base: string, text: string, more?: { packages?: readonly string[]; main?: FileId | null }): { ok: true; added: string[]; missing: string[]; notes: string[] } | { ok: false; reason: string };
  setTablePending(id: number, pending: boolean): void;
  dropTable(id: number): void;
  textOf(file: FileId): string | null;
}

export interface TableLinksHost {
  api: TexforgeApi;
  editor(): Partial<TableEditor> | null;
  /** The slot of the session that typesets the document shown, or null without one. */
  slot(): number | null;
  /** The project's main file, or null. */
  main(): FileId | null;
  notice(text: string, tone: 'info' | 'error'): void;
  /** A package in the main file's preamble, as an edit of its own there (renderer/extras.ts `addTablePackage`). */
  addPackage(pkg: string): Promise<PackageAdded>;
  /** The project's Rename dialog opened for a label, `to` in its field (project-tools rename.ts `offer`). */
  renameLabel(key: string, to: string): void;
}

const line = (pkg: string): string => (pkg === 'xcolor' ? '\\usepackage[table]{xcolor}' : pkg.startsWith('tblr-') ? `\\UseTblrLibrary{${pkg.slice(5)}}` : `\\usepackage{${pkg}}`);

export class TableLinks {
  readonly #host: TableLinksHost;

  constructor(host: TableLinksHost) {
    this.#host = host;
    host.api.on('table-apply', ({ nonce, link, base, text, packages }) => {
      void this.#apply(link, base, text, packages ?? []).then((result) => host.api.table.applied(nonce, result));
    });
    host.api.on('table-closed', ({ link }) => this.#editor()?.dropTable(link));
    host.api.on('table-pending', ({ link, pending }) => this.#editor()?.setTablePending?.(link, pending));
    host.api.on('table-rename', ({ key, to }) => host.renameLabel(key, to));
  }

  /** A click on a table's gutter mark: its window brought forward. */
  focus(link: number): void {
    this.#host.api.table.focus(link);
  }

  #editor(): TableEditor | null {
    const ed = this.#host.editor();
    return ed && typeof ed.tableAtCursor === 'function' && typeof ed.applyTable === 'function' && typeof ed.dropTable === 'function' && typeof ed.setTablePending === 'function' && typeof ed.textOf === 'function' ? (ed as TableEditor) : null;
  }

  async #apply(link: number, base: string, text: string, packages: string[]): Promise<TableApplyResult> {
    const ed = this.#editor();
    if (!ed) return { ok: false, reason: 'The paper’s editor is not ready.' };
    const main = this.#host.main();
    const r = ed.applyTable(link, base, text, { packages, main });
    if (!r.ok) return r;
    const said: string[] = [];
    if (r.added.length > 0) said.push(`Added ${r.added.map(line).join(' and ')} to the preamble; Undo takes ${r.added.length > 1 ? 'them' : 'it'} away with the table’s change.`);
    // the table in another file: the main file's preamble as a change of its own
    for (const pkg of r.missing) {
      const a = await this.#host.addPackage(pkg).catch((e: unknown) => ({ error: e instanceof Error ? e.message : String(e) }));
      if ('added' in a) said.push(`Added ${a.added} to ${a.file}.`);
      else if ('error' in a) said.push(`The paper needs ${line(pkg)}: ${a.error}.`);
    }
    said.push(...r.notes);
    // the packages the TeX tree lacks (the built-in tree has no tabularray, tabulary, xltabular, pdflscape…): said
    const names = [...new Set(packages.map((p) => (p.startsWith('tblr-') ? 'tabularray' : p)))];
    if (names.length > 0) {
      const assist = this.#host.api.assist as Partial<TexforgeApi['assist']> | undefined;
      const have = assist?.installed ? await assist.installed(names).catch(() => names) : names;
      const lacking = names.filter((n) => !have.includes(n));
      if (lacking.length > 0) said.push(`The TeX tree the paper is typeset with has no ${lacking.join(', ')}: install ${lacking.length > 1 ? 'them' : 'it'}, or choose a TeX Live in Settings, or the paper will not typeset.`);
    }
    if (said.length > 0) this.#host.notice(said.join(' '), 'info');
    return { ok: true };
  }

  /** Edit → Table → Edit Table: the table at the cursor in its window (a new one, or its own brought forward). */
  async editAtCursor(): Promise<void> {
    const ed = this.#editor();
    if (!ed) return;
    const slot = this.#host.slot();
    if (slot === null) {
      this.#host.notice('The paper has no session yet: open it, and Edit Table again once it is typeset.', 'info');
      return;
    }
    const t = ed.tableAtCursor();
    if ('error' in t) {
      this.#host.notice(t.error, 'info');
      return;
    }
    const main = this.#host.main();
    const mainText = main ? (ed.textOf(main) ?? ((await this.#host.api.fs.read(main).catch(() => null)) as FileRead | null)?.text ?? null) : null;
    const preamble = mainText === null ? '' : paperPreamble(mainText);
    const answer = await this.#host.api.table
      .open({ link: t.id, file: t.file, slot, version: Math.max(1, t.version), from: t.bytes.from, to: t.bytes.to, text: t.text, line: t.line, label: t.label, preamble })
      .catch(() => 'refused' as const);
    if (answer === 'refused') {
      if (!t.existing) ed.dropTable(t.id);
      this.#host.notice('The table window could not be opened.', 'error');
    }
  }
}
