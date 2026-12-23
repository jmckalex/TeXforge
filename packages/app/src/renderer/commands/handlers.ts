/**
 * Functions of the window for the command registry's `run: 'window'` entries
 * (shared/commands/; handover/ui-insert.md "Adding a command"). The key is the command's id.
 *
 * To add yours: add an entry here, or spread a record from your own module. `CommandContext` is
 * what a window command may use; ask for more there rather than reaching into the shell.
 */

import type { InsertSpec } from '@texforge/editor';
import { environmentsUsed } from '@texforge/editor';
import { languageForFile } from '@texforge/codehl';

import type { TexforgeApi, ProjectInfo } from '../../shared/api.ts';
import type { PickPurpose } from '../../shared/commands-api.ts';
import { BIB_TOOLS_WINDOW_COMMANDS } from '../bib-tools.ts';
import { PROJECT_TOOLS_WINDOW_COMMANDS } from '../project-tools/commands.ts';
import { RENAME_WINDOW_COMMANDS } from '../project-tools/rename-commands.ts';
import { BIB_FETCH_WINDOW_COMMANDS } from '../project-tools/bib-fetch-commands.ts';
import { SCRIPTS_WINDOW_COMMANDS } from '../scripts/commands.ts';
import type { RegistryEditor, Source } from './runner.ts';

export interface CommandContext {
  api: TexforgeApi;
  editor: RegistryEditor;
  project(): ProjectInfo | null;
  /** Insert a construct (offering the `\usepackage` line it needs). */
  insert(spec: InsertSpec): void;
  /** Packages the document loads (and implies). */
  packages(): string[];
  /** How the command was chosen. */
  source: Source;
  ui: {
    toggleLog(): void;
    commandPalette(): void;
    shortcuts(): void;
    /** The rows × columns picker, by the toolbar's button for `commandId` if it is shown. */
    pickSize(commandId: string): Promise<{ rows: number; cols: number } | null>;
    /** Ask for a name, offering `suggestions`. */
    askName(title: string, label: string, suggestions: readonly string[]): Promise<string | null>;
    nextProblem(dir: 1 | -1): void;
    /** Apply Fix: the fix of the error on the cursor's line (a menu when there are several). */
    applyFix(): void;
    /** The tab on screen closes (saved first); with one tab or none, the window. */
    closeTab(): void;
    /** The next (1) or previous (-1) tab, wrapping round. */
    cycleTab(step: number): boolean;
    /** Choose a menu.ts item by its id, as if clicked (`'export-pdf'`). */
    menuItem(id: string): void;
    /** File → Open TeX Installation File…: the field for a name (renderer/tex-file-picker.ts). */
    openTexFile(): void;
    /** View → Fit Editor to Fill Column (shell.ts). */
    fitEditor(): Promise<void>;
    notice(text: string, tone?: 'info' | 'error'): void;
  };
}

export type WindowCommandFn = (c: CommandContext) => void | Promise<void>;

// ---------------------------------------------------------------- paths

function dirname(p: string): string {
  const i = p.lastIndexOf('/');
  return i < 0 ? '' : p.slice(0, i);
}

/** `to` relative to the folder `from` (both relative to the project root, '/' separated). */
export function relativePath(from: string, to: string): string {
  const a = from ? from.split('/') : [];
  const b = to.split('/');
  let i = 0;
  while (i < a.length && i < b.length - 1 && a[i] === b[i]) i++;
  return [...Array(a.length - i).fill('..'), ...b.slice(i)].join('/');
}

/**
 * How a chosen file is named in the main file: relative to the main file's folder when it is in
 * the project, else its full path. TeX wants '/' and no spaces trouble; the path is as it is.
 */
export function pathForDocument(abs: string, project: ProjectInfo | null): string {
  if (!project) return abs;
  const root = project.root.endsWith('/') ? project.root : `${project.root}/`;
  if (!abs.startsWith(root)) return abs;
  const inProject = abs.slice(root.length);
  return relativePath(dirname(project.main ?? ''), inProject);
}

const withoutTex = (p: string): string => p.replace(/\.tex$/i, '');

async function pick(c: CommandContext, purpose: PickPurpose): Promise<string | null> {
  const abs = await c.api.commands.pickFile(purpose);
  if (!abs) return null;
  return pathForDocument(abs, c.project());
}

/** A path as template text (templates have no escapes; a path with `${` in it is not one TeX takes either). */
const literal = (s: string): string => s;

// ---------------------------------------------------------------- tables

export function tabularTemplate(rows: number, cols: number, booktabs: boolean): string {
  let n = 1;
  const lines: string[] = [`\\begin{tabular}{${'l'.repeat(cols)}}`];
  lines.push(booktabs ? '\t\\toprule' : '\t\\hline');
  for (let r = 0; r < rows; r++) {
    const cells = Array.from({ length: cols }, () => `\${${n++}}`);
    lines.push(`\t${cells.join(' & ')} \\\\`);
    if (r === 0 && rows > 1) lines.push(booktabs ? '\t\\midrule' : '\t\\hline');
  }
  lines.push(booktabs ? '\t\\bottomrule' : '\t\\hline');
  lines.push('\\end{tabular}');
  return lines.join('\n');
}

function renumber(template: string, from: number): string {
  return template.replace(/\$\{(\d+)/g, (_m, d: string) => `\${${Number(d) + from}`);
}

// ---------------------------------------------------------------- the commands

const COMMON_ENVIRONMENTS = [
  'itemize', 'enumerate', 'description', 'equation', 'equation*', 'align', 'align*', 'gather', 'figure', 'table', 'tabular', 'center', 'quote', 'quotation',
  'verbatim', 'abstract', 'theorem', 'lemma', 'proof', 'definition', 'minipage', 'flushleft', 'flushright', 'cases', 'matrix', 'pmatrix', 'array',
];

export const WINDOW_COMMANDS: Record<string, WindowCommandFn> = {
  'app.command-palette': (c) => c.ui.commandPalette(),
  'app.keyboard-shortcuts': (c) => c.ui.shortcuts(),
  'typeset.show-log': (c) => c.ui.toggleLog(),
  'file.close-tab': (c) => c.ui.closeTab(),
  'view.next-tab': (c) => void c.ui.cycleTab(1),
  'view.previous-tab': (c) => void c.ui.cycleTab(-1),
  'typeset.next-problem': (c) => c.ui.nextProblem(1),
  'typeset.previous-problem': (c) => c.ui.nextProblem(-1),
  'typeset.apply-fix': (c) => c.ui.applyFix(),
  'file.export-pdf': (c) => c.ui.menuItem('export-pdf'),
  'file.open-tex-file': (c) => c.ui.openTexFile(),
  'view.fit-editor': (c) => c.ui.fitEditor(),
  // the package or class named at the cursor; elsewhere, the documentation window's field
  'help.package-docs-at-cursor': async (c) => {
    const name = c.editor.packageAtCursor();
    if (name) await c.api.docs.open(name);
    else await c.api.commands.run('help.package-docs');
  },
  // Find in Project, the preview's layout, change marks, the word count (project-tools/commands.ts)
  ...PROJECT_TOOLS_WINDOW_COMMANDS,
  ...RENAME_WINDOW_COMMANDS,
  // Add Entry from DOI or arXiv… (bib-fetch.ts)
  ...BIB_FETCH_WINDOW_COMMANDS,
  ...SCRIPTS_WINDOW_COMMANDS,
  // Extract Cited References…, Inline Bibliography from .bbl, Remove Inlined Bibliography (bib-tools.ts)
  ...BIB_TOOLS_WINDOW_COMMANDS,

  'insert.environment': async (c) => {
    const main = c.project()?.main;
    const here = c.editor.active ? (c.editor.textOf(c.editor.active) ?? '') : '';
    const mainText = main && main !== c.editor.active ? (c.editor.textOf(main) ?? '') : '';
    const used = environmentsUsed(`${here}\n${mainText}`).filter((e) => e !== 'document');
    const suggestions = [...used, ...COMMON_ENVIRONMENTS.filter((e) => !used.includes(e))];
    const name = await c.ui.askName('Insert Environment', 'Environment', suggestions);
    c.editor.focus();
    if (!name) return;
    const clean = name.trim().replace(/[{}\\%\s]/g, '');
    if (!clean) return;
    c.insert({ template: `\\begin{${clean}}\n\t\${1}\n\\end{${clean}}`, block: true });
  },

  'insert.figure': async (c) => {
    const p = await pick(c, 'graphics');
    c.editor.focus();
    if (!p) return;
    c.insert({
      template: `\\begin{figure}[htbp]\n\t\\centering\n\t\\includegraphics[width=\${1:0.8\\linewidth}]{${literal(p)}}\n\t\\caption{\${2}}\n\t\\label{fig:\${3}}\n\\end{figure}`,
      block: true,
      wrap: 2,
      package: 'graphicx',
    });
  },

  'insert.graphics': async (c) => {
    const p = await pick(c, 'graphics');
    c.editor.focus();
    if (!p) return;
    c.insert({ template: `\\includegraphics[width=\${1:\\linewidth}]{${literal(p)}}`, wrap: 0, package: 'graphicx' });
  },

  'insert.table': async (c) => {
    const size = await c.ui.pickSize('insert.table');
    c.editor.focus();
    if (!size) return;
    const booktabs = c.packages().includes('booktabs');
    const cells = size.rows * size.cols;
    const tab = tabularTemplate(size.rows, size.cols, booktabs).split('\n').map((l) => `\t${l}`).join('\n');
    c.insert({
      template: `\\begin{table}[htbp]\n\t\\centering\n${tab}\n\t\\caption{\${${cells + 1}}}\n\t\\label{tab:\${${cells + 2}}}\n\\end{table}`,
      block: true,
      wrap: cells + 1,
    });
  },

  'insert.tabular': async (c) => {
    const size = await c.ui.pickSize('insert.tabular');
    c.editor.focus();
    if (!size) return;
    c.insert({ template: renumber(tabularTemplate(size.rows, size.cols, c.packages().includes('booktabs')), 0), block: true, wrap: 1 });
  },

  'insert.input': async (c) => {
    const p = await pick(c, 'input');
    c.editor.focus();
    if (p) c.insert({ template: `\\input{${literal(withoutTex(p))}}`, line: true });
  },

  'insert.include': async (c) => {
    const p = await pick(c, 'include');
    c.editor.focus();
    if (p) c.insert({ template: `\\include{${literal(withoutTex(p))}}`, line: true });
  },

  // A file of code (docs/17): its language guessed from its name, in the first field.
  'insert.inputminted': async (c) => {
    const p = await pick(c, 'code');
    c.editor.focus();
    const lang = p ? (languageForFile(p)?.pygments[0] ?? 'text') : '';
    if (p) c.insert({ template: `\\inputminted{\${1:${lang}}}{${literal(p)}}`, line: true, package: 'minted' });
  },

  'insert.lstinputlisting': async (c) => {
    const p = await pick(c, 'code');
    c.editor.focus();
    const lang = p ? languageForFile(p)?.listings[0] : undefined;
    if (p) c.insert({ template: lang ? `\\lstinputlisting[language=\${1:${lang}}]{${literal(p)}}` : `\\lstinputlisting{${literal(p)}}`, line: true, package: 'listings' });
  },
};
