/**
 * The MCP server's tools (docs/23-mcp.md §3, §8). None writes, deletes or renames a project
 * file, saves or closes a tab, changes a setting or a permission, or starts a program.
 * `open_in_app` asks TeXforge to show a project file. Paths in arguments are project-relative and
 * confined to the project by real path (workspace.ts `resolve`). Answers are bounded: text, items
 * and pixels each have a cap, and say when something was left out.
 *
 * Connected to the open window (live.ts, stage B), the tools about the document answer from the
 * window's own typesetting of its buffers (unsaved text included) when it is the window's
 * document, and five more act there: `editor_state`, `read_buffer`, and the edits
 * `edit_buffer`, `insert_at_cursor`, `replace_selection`, each one Undo step in the editor,
 * refused when the text it replaces changed since it was read. Without the window they work as
 * in stage A, on the files on disk, and the five say why they cannot.
 */

import fs from 'node:fs';
import path from 'node:path';

import { PACKAGE_NAME, PackageDocs, docSource, findTexLive, nodeHost, texLiveRootSource, type DocLookup } from '@texforge/texdist';
import type { Diagnostic, FileId, Structure } from '@texforge/protocol';
import { parseWarningList } from '@texforge/editor/lint';
import { scanBib } from '@texforge/editor/bibfile';
import { keySites, TEX_SOURCE, type KeySite } from '@texforge/editor/key-sites';

import { texFacts } from '../shared/standalone.ts';
import { isHidden } from '../main/ai/own-names.ts';
import { BibService, type BibContext } from '../main/assist/bib-service.ts';
import { ChktexService, projectRc } from '../main/assist/chktex-service.ts';
import { warningOptions } from '../main/assist/chktex-run.ts';
import { isWithin, toFileId } from '../main/paths.ts';
import { LIVE_MAX_EDITS, LIVE_MAX_TEXT } from '../shared/assistant-api.ts';
import { askToOpen, readTabs } from './app-link.ts';
import { DocSession, type Outcome } from './doc-session.ts';
import { LiveError, livePagePdf, type LiveLink } from './live.ts';
import { ownReading } from './own-reading.ts';
import { crop, encodePng, inkBox } from './png.ts';
import { drawPdfPage, pdfText, type Region } from './render.ts';
import { toolError, type Content, type ToolContext, type ToolDef, type ToolResult } from './server.ts';
import type { Schema } from './schema.ts';
import { grantedOutside, READ_LIMIT, type Workspace } from './workspace.ts';

/** The most characters of text in one answer. */
export const MAX_TEXT = 60_000;
/** The most lines `read_file` returns at once. */
export const MAX_LINES = 2000;
/** The most pixels in a picture, and the most bytes of its PNG. */
export const MAX_PIXELS = 4_000_000;
export const MAX_PNG_BYTES = 6 << 20;
export const MAX_DPI = 300;
/** How long a tool waits for a run by default, and at most (seconds). */
export const DEFAULT_WAIT_S = 120;
export const MAX_WAIT_S = 600;
/** The longest snippet `render_snippet` takes (characters). */
export const MAX_SNIPPET = 65_536;

export interface ToolsOptions {
  /** The app's executable (and arguments before ours) for `open_in_app`; null: not available. */
  appCommand: readonly string[] | null;
  /** ChkTeX's module folder and its worker's file, for the lint in `diagnostics`; null: none. */
  chktex: { dir: string | null; workerFile: string | null };
  /** A TeX Live root for package documentation in place of the one found (TEXFORGE_DOC_TREE; development and tests). */
  docTree?: string | null;
  /** The link to the open window (stage B); null or absent: the files on disk only. */
  live?: LiveLink | null;
  /** The AI side bar's own reading rules hold (docs/27 §3): render_snippet reads no more than the model may. */
  own?: boolean;
}

// ------------------------------------------------------------------ helpers

function capped(s: string, max = MAX_TEXT): string {
  return s.length <= max ? s : `${s.slice(0, max)}\n[… ${s.length - max} more characters left out]`;
}

const text = (s: string): Content => ({ type: 'text', text: capped(s) });
const ok = (...content: Content[]): ToolResult => ({ content });
const json = (v: unknown): Content => text(JSON.stringify(v, null, 1));

const DOCUMENT: Schema = { type: 'string', maxLength: 1024, description: 'A TeX document of the project (path relative to the project folder), when it is not the main document. Default: the main document.' };
const TIMEOUT: Schema = { type: 'integer', minimum: 1, maximum: MAX_WAIT_S, description: `How long to wait for typesetting to finish, in seconds (default ${DEFAULT_WAIT_S}).` };
const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;

function waitMs(args: Record<string, unknown>): number {
  return 1000 * ((args.timeout_seconds as number | undefined) ?? DEFAULT_WAIT_S);
}

const statusWords = (outcome: string): string =>
  outcome === 'settled' ? 'settled: every page is what a complete clean build would give' : outcome === 'failed' ? 'failed: the run stopped (see the errors)' : outcome === 'timeout' ? 'still typesetting when the time limit came: the answer is about the pages made so far' : 'cancelled';

/** One diagnostic for the model: where, what, and TeX's context line when it has one. */
function diagnosticOut(d: Diagnostic): Record<string, unknown> {
  const level = d.context?.find((c) => /^l\.\d+/.test(c.where));
  return {
    severity: d.severity,
    kind: d.kind,
    ...(d.file ? { file: d.file } : {}),
    ...(d.line ? { line: d.line } : {}),
    message: capped(d.message, 2000),
    ...(d.help ? { help: capped(d.help, 1000) } : {}),
    ...(d.page !== undefined ? { page: d.page + 1 } : {}),
    ...(level ? { context: `${level.where} ${level.before}⟨here⟩${level.after}`.slice(0, 400) } : {}),
    ...(d.needs ? { needs: d.needs === 'outside-file' ? 'permission to read a file outside the project: the user gives it in TeXforge’s window (Allow This File, in the notice it shows); the server never grants it' : d.needs === 'native-programs' ? 'permission to run programs installed on the computer (the MCP server never runs them)' : d.needs } : {}),
    ...(d.path ? { path: d.path } : {}),
    ...(d.fatal ? { fatal: true } : {}),
  };
}

/** What the document needs the user to allow (files outside the project, programs): said whatever their severity. */
const needs = (ds: readonly Diagnostic[]): Array<Record<string, unknown>> => ds.filter((d) => d.needs).slice(0, 10).map(diagnosticOut);

const counts = (ds: readonly Diagnostic[]): { errors: number; warnings: number } => ({
  errors: ds.filter((d) => d.severity === 'error').length,
  warnings: ds.filter((d) => d.severity === 'warning').length,
});

/** The line (1-based) holding character `offset`. */
function lineAt(text: string, offset: number): number {
  let n = 1;
  for (let i = text.indexOf('\n'); i >= 0 && i < offset; i = text.indexOf('\n', i + 1)) n++;
  return n;
}

/**
 * A document as the tools about it see it: typeset by the window (its buffers, unsaved text
 * included) or by the server (the files on disk), the same either way.
 */
interface DocView {
  /** Typeset by TeXforge's window. */
  live: boolean;
  main: FileId;
  engine: string;
  outcome: Outcome | 'busy';
  ms: number;
  /** Files found changed on disk before the answer (the server's sessions only). */
  changed: number | null;
  notes: string[];
  pageCount: number;
  diagnostics: Diagnostic[];
  structure: Structure | null;
  detail?: string;
  /** The window's: open files with unsaved changes that it typeset as they are saved. */
  asSaved?: string[];
  failed: boolean;
  pagePdf(index: number): Promise<{ pdf: Uint8Array; pageInFile: number; label: string }>;
  forward(file: FileId, line: number): Promise<Array<{ page: number; rect: [number, number, number, number] }>>;
  inverse(page: number, x: number, y: number): Promise<{ file: string; line: number } | null>;
  /** The engine's log by number (-3, -4); null: not from here. */
  log: ((num: number) => Promise<string | null>) | null;
  /** A source file's text as typeset: the buffer's when the window typesets, else the disk's. */
  text(file: FileId): Promise<string | null>;
}

/** A project file's text from disk, or null. */
async function diskText(ws: Workspace, file: string): Promise<string | null> {
  try {
    const { abs } = await ws.resolve(file);
    const st = await fs.promises.stat(abs);
    if (!st.isFile() || st.size > READ_LIMIT) return null;
    return await fs.promises.readFile(abs, 'utf8');
  } catch {
    return null;
  }
}

/** The text a document's run read: its TeX sources in the project (main first), as the structure lists them. */
async function sourcesOf(ws: Workspace, view: DocView): Promise<Array<{ file: FileId; text: string }>> {
  const files = [view.main, ...(view.structure?.inputs ?? []).filter((f) => f !== view.main && TEX_SOURCE.test(f))].slice(0, 500);
  const out: Array<{ file: FileId; text: string }> = [];
  for (const f of files) {
    let id: FileId;
    try {
      id = (await ws.resolve(f)).id;
    } catch {
      continue; // gone, or out of the project
    }
    const t = await view.text(id);
    if (t !== null) out.push({ file: id, text: t });
  }
  return out;
}

/** The window's link if it is connected (connecting if it can), else null. */
async function liveLink(o: ToolsOptions): Promise<LiveLink | null> {
  const l = o.live;
  return l && (await l.ensure()) ? l : null;
}

const asNumber = (v: unknown, d = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : d);

/**
 * The document brought up to date, for the tools that report on its last run: the window's, when
 * connected and it is the document asked about (or none is named); else the server's own session
 * of it, brought up to date with the disk.
 */
async function ready(ws: Workspace, o: ToolsOptions, args: Record<string, unknown>, ctx: ToolContext): Promise<DocView> {
  const link = await liveLink(o);
  if (link) {
    let other: string | null = null;
    if (args.document !== undefined) {
      const { id } = await ws.resolve(args.document as string);
      const peek = (await link.request({ op: 'doc', wait: false }, ctx.signal)) as { document?: unknown };
      // the window typesets another document (none yet: it is the window's to typeset)
      if (typeof peek.document === 'string' && peek.document !== id) other = peek.document;
    }
    if (other === null) {
      const wait = waitMs(args);
      const d = (await link.request({ op: 'doc', wait: true, timeoutMs: wait }, ctx.signal, wait)) as Record<string, unknown>;
      const diags = Array.isArray(d.diagnostics) ? (d.diagnostics as Diagnostic[]) : [];
      return {
        live: true,
        main: String(d.document),
        engine: String(d.engine),
        outcome: d.outcome === 'settled' || d.outcome === 'failed' || d.outcome === 'timeout' ? d.outcome : 'busy',
        ms: asNumber(d.ms),
        changed: null,
        notes: [],
        pageCount: asNumber(d.pages),
        diagnostics: diags,
        structure: (d.structure as Structure | null) ?? null,
        ...(typeof d.detail === 'string' ? { detail: d.detail } : {}),
        ...(Array.isArray(d.as_saved) ? { asSaved: d.as_saved.filter((f): f is string => typeof f === 'string') } : {}),
        failed: d.phase === 'failed',
        pagePdf: async (index) => livePagePdf(await link.request({ op: 'page', index }, ctx.signal)),
        forward: async (file, line) => {
          const r = (await link.request({ op: 'forward', file, line }, ctx.signal)) as { hits?: unknown };
          return Array.isArray(r.hits) ? (r.hits as Array<{ page: number; rect: [number, number, number, number] }>) : [];
        },
        inverse: async (page, x, y) => {
          const r = (await link.request({ op: 'inverse', page, x, y }, ctx.signal)) as { file?: unknown; line?: unknown };
          return typeof r.file === 'string' && r.file !== '' && typeof r.line === 'number' ? { file: r.file, line: r.line } : null;
        },
        log: null,
        text: async (file) => {
          try {
            const b = (await link.request({ op: 'read', file }, ctx.signal)) as { text?: unknown };
            if (typeof b.text === 'string') return b.text;
          } catch {
            // not open in the window: the session read it from disk
          }
          return diskText(ws, file);
        },
      };
    }
    const d = await stageA(ws, args, ctx);
    d.notes.unshift(`Typeset by the MCP server from the files on disk: TeXforge’s window typesets ${other || 'another document'}, not this one.`);
    return d;
  }
  return stageA(ws, args, ctx);
}

/** The server's own session of the document, brought up to date with the disk. */
async function stageA(ws: Workspace, args: Record<string, unknown>, ctx: ToolContext): Promise<DocView> {
  const d = await ws.document(args.document as string | undefined);
  const r = await ws.current(d.doc, waitMs(args), ctx.signal);
  const doc = d.doc;
  return {
    live: false,
    main: d.main,
    engine: d.engine,
    outcome: r.outcome,
    ms: r.ms,
    changed: r.changed,
    notes: [...d.notes],
    pageCount: doc.pageCount,
    diagnostics: doc.diagnostics,
    structure: doc.structure,
    ...(doc.status?.detail ? { detail: doc.status.detail } : {}),
    failed: doc.status?.phase === 'failed',
    pagePdf: async (index) => {
      const p = await doc.pagePdf(index);
      return { pdf: p.pdf, pageInFile: p.pageInFile, label: p.page.label };
    },
    forward: async (file, line) => doc.forward(file, line),
    inverse: async (page, x, y) => doc.inverse(page, x, y),
    log: (num) => doc.log(num),
    text: (file) => diskText(ws, file),
  };
}

/** Which typesetting answered, for the model. */
function typesetBy(v: DocView): string {
  if (!v.live) return 'the MCP server: the files as they are on disk';
  const words = 'TeXforge’s window: the open buffers, unsaved changes included';
  const saved = v.asSaved ?? [];
  if (saved.length === 0) return words;
  // a paper in a subfolder: a file outside its folder is read as it is saved (core session/paper-folder.ts)
  const names = saved.length < 3 ? saved.join(' and ') : `${saved.slice(0, -1).join(', ')}, and ${saved.at(-1)}`;
  return saved.length === 1
    ? `${words}, but ${names} as it is saved: it lies outside the document’s folder, so its unsaved changes are typeset once the user saves it`
    : `${words}, but ${names} as they are saved: they lie outside the document’s folder, so their unsaved changes are typeset once the user saves them`;
}

/** Why the window cannot be used, and how it could be. */
function notLive(o: ToolsOptions): ToolResult {
  const why = o.live ? o.live.why : 'this server was started without a link to the app';
  return toolError(`Not connected to TeXforge’s window (${why}). This tool needs it: TeXforge must be running with the project open, its setting “Let an AI assistant connect to the window” on (Settings → AI Assistant), and the user must allow it for this project when TeXforge asks. Meanwhile, edit the files with your own tools; the other tools work on the files on disk.`);
}

/** A LiveError (the window's refusal, in its words) as a tool error; anything else is thrown on. */
async function viaWindow(f: () => Promise<ToolResult>): Promise<ToolResult> {
  try {
    return await f();
  } catch (e) {
    if (e instanceof LiveError) return toolError(e.message);
    throw e;
  }
}

/** Numbered lines of a text, from_line/to_line as read_file takes them, capped. */
export function numbered(name: string, source: string, args: Record<string, unknown>, head = ''): ToolResult {
  const lines = source.split(/\r\n|\n|\r/);
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
  const from = (args.from_line as number | undefined) ?? 1;
  const to = Math.min(lines.length, (args.to_line as number | undefined) ?? from + MAX_LINES - 1, from + MAX_LINES - 1);
  if (from > lines.length) return toolError(`${name} has ${lines.length} lines.`);
  const width = String(to).length;
  const withNumbers = args.line_numbers !== false;
  let body = lines.slice(from - 1, to).map((l, i) => (withNumbers ? `${String(from + i).padStart(width)}  ${l}` : l)).join('\n');
  let shownTo = to;
  if (body.length > MAX_TEXT) {
    body = body.slice(0, MAX_TEXT);
    body = body.slice(0, body.lastIndexOf('\n'));
    shownTo = from + body.split('\n').length - 1;
  }
  const more = shownTo < lines.length ? `; lines ${shownTo + 1}–${lines.length} not shown (ask with from_line ${shownTo + 1})` : '';
  return ok(text(`${name}${head}: lines ${from}–${shownTo} of ${lines.length}${more}\n${body}`));
}

// ------------------------------------------------------------------ the tools

export function makeTools(ws: Workspace, o: ToolsOptions): ToolDef[] {
  let chktex: ChktexService | null = null;
  const lint = (): ChktexService => (chktex ??= new ChktexService({ dir: o.chktex.dir, workerFile: o.chktex.workerFile }));
  let docs: PackageDocs | null = null;
  const documentation = (): PackageDocs => {
    if (docs) return docs;
    const host = nodeHost({ allowRun: false });
    if (o.docTree) return (docs = new PackageDocs(host, texLiveRootSource(host, o.docTree)));
    let d: ReturnType<typeof findTexLive>;
    try {
      d = findTexLive(host);
    } catch {
      d = { kind: 'none', searched: [] };
    }
    return (docs = new PackageDocs(host, docSource(host, d)));
  };

  const tools: ToolDef[] = [
    {
      name: 'project_info',
      title: 'Project information',
      description:
        'The TeXforge project this server works on: its folder, the main document and why it was chosen, the engine and why, the documents of their own in it, the build settings the server typesets with, warnings about .texforge.toml, and the TeX installation. Start here.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      annotations: READ_ONLY,
      async run() {
        const info = await ws.project();
        const files = await ws.files();
        const documents: FileId[] = [];
        for (const f of files.filter((x) => x.kind === 'tex' && /\.(tex|ltx)$/i.test(x.path)).slice(0, 300)) {
          try {
            const head = (await fs.promises.readFile(path.join(ws.root, ...f.path.split('/')))).subarray(0, 256 * 1024).toString('utf8');
            if (texFacts(head).kind !== 'part') documents.push(f.path);
          } catch {
            // unreadable
          }
        }
        const allowed = ws.allowed();
        const { notes } = (await import('./workspace.ts')).serverBuild(info.build);
        return ok(
          json({
            folder: info.root,
            name: info.name,
            main: info.main,
            main_chosen_by: info.mainSource,
            engine: info.engine,
            engine_chosen_by: info.engineSource,
            ...(info.engineFound ? { engine_because_of: info.engineFound } : {}),
            documents,
            files: files.length,
            build: {
              shell_escape: info.build.shellEscape === 'full' ? 'restricted (the project asks for full)' : info.build.shellEscape,
              bibliography: info.build.bibliography,
              reading_outside_the_project: allowed.outside === 'any' ? 'allowed (TeXforge’s setting “Files outside the project: allow”)' : allowed.outside.length > 0 ? `only the ${allowed.outside.length} paths the user allowed` : 'not allowed (no grant)',
              programs_on_the_computer: 'never started by the MCP server',
              tikz_figures: 'kept in memory (never written into the project)',
            },
            server_notes: notes,
            warnings: info.warnings,
            tex_installation: ws.installation(),
            window: await windowInfo(o),
          }),
        );
      },
    },
    {
      name: 'list_files',
      title: 'List project files',
      description: 'The files of the project, as TeXforge’s file list shows them (dot folders left out, links that lead out of the project not listed), with their sizes and kinds. Optionally only those under a folder.',
      inputSchema: {
        type: 'object',
        properties: {
          folder: { type: 'string', maxLength: 1024, description: 'Only files under this folder of the project.' },
          max_items: { type: 'integer', minimum: 1, maximum: 5000, description: 'At most this many (default 1000).' },
        },
        additionalProperties: false,
      },
      annotations: READ_ONLY,
      async run(args) {
        let prefix = '';
        if (args.folder !== undefined && args.folder !== '' && args.folder !== '.') {
          const { abs, id } = await ws.resolve(args.folder as string);
          if (!(await fs.promises.stat(abs)).isDirectory()) return toolError(`${id} is not a folder.`);
          prefix = `${id}/`;
        }
        const max = (args.max_items as number | undefined) ?? 1000;
        const all = (await ws.files()).filter((f) => f.path.startsWith(prefix));
        return ok(json({ files: all.slice(0, max).map((f) => ({ path: f.path, size: f.size, kind: f.kind })), total: all.length, ...(all.length > max ? { left_out: all.length - max } : {}) }));
      },
    },
    {
      name: 'read_file',
      title: 'Read a file',
      description:
        'The text of a project file (path relative to the project folder), or of a file of the TeX installation by name (tex_file, e.g. "siunitx.sty", found as kpsewhich would find it in the TeX trees), optionally a range of lines. Read only. Connected to TeXforge’s window, a file open there is read from its buffer (unsaved changes included) and the answer gives its version for edit_buffer; otherwise what is on disk.',
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', maxLength: 1024, description: 'A project file, relative to the project folder.' },
          tex_file: { type: 'string', maxLength: 100, pattern: '^[A-Za-z0-9][A-Za-z0-9._+-]*\\.[A-Za-z0-9]+$', description: 'A file of the TeX installation by its name (siunitx.sty, article.cls).' },
          from_line: { type: 'integer', minimum: 1, maximum: 10_000_000, description: 'First line (1-based; default 1).' },
          to_line: { type: 'integer', minimum: 1, maximum: 10_000_000, description: `Last line (default: ${MAX_LINES} lines on).` },
          line_numbers: { type: 'boolean', description: 'Number the lines (default true).' },
        },
        additionalProperties: false,
      },
      annotations: READ_ONLY,
      async run(args, ctx) {
        if ((args.path === undefined) === (args.tex_file === undefined)) return toolError('Give exactly one of "path" and "tex_file".');
        let name: string;
        let bytes: Uint8Array;
        if (args.path !== undefined) {
          const { abs, id } = await ws.resolve(args.path as string);
          const link = await liveLink(o);
          if (link) {
            const tabs = (await link.request({ op: 'state' }, ctx.signal)) as { tabs?: Array<{ file: string }> };
            if (tabs.tabs?.some((t) => t.file === id)) {
              return viaWindow(async () => {
                const b = (await link.request({ op: 'read', file: id }, ctx.signal)) as { text: string; version: number; unsaved: boolean };
                return numbered(id, b.text, args, ` (TeXforge’s buffer, version ${b.version}${b.unsaved ? ', unsaved changes' : ''})`);
              });
            }
          }
          const st = await fs.promises.stat(abs);
          if (!st.isFile()) return toolError(`${id} is not a file.`);
          if (st.size > READ_LIMIT) return toolError(`${id} is ${st.size} bytes, more than the ${READ_LIMIT} bytes read_file reads.`);
          name = id;
          bytes = await fs.promises.readFile(abs);
        } else {
          const found = await texFile(ws, args.tex_file as string, ctx);
          if (!found) return toolError(`${String(args.tex_file)} is not in the TeX installation’s trees.`);
          if (found.bytes.length > READ_LIMIT) return toolError(`${found.path} is more than ${READ_LIMIT} bytes.`);
          name = found.path;
          bytes = found.bytes;
        }
        if (bytes.subarray(0, 8192).includes(0)) return toolError(`${name} is not a text file.`);
        return numbered(name, new TextDecoder().decode(bytes), args);
      },
    },
    {
      name: 'typeset',
      title: 'Typeset',
      description:
        'Typesets the main document (or another document of the project) from the files as they are on disk now, and waits until it settles (every page as a complete clean build would give it, the rerun loop and bibliography done). Returns the outcome, the page count, the time taken, and the number of errors and warnings with the first errors. Call it after editing files; the other tools also bring the document up to date before answering.',
      inputSchema: { type: 'object', properties: { document: DOCUMENT, timeout_seconds: TIMEOUT }, additionalProperties: false },
      annotations: { ...READ_ONLY, idempotentHint: true },
      async run(args, ctx) {
        return viaWindow(async () => {
          const r = await ready(ws, o, args, ctx);
          const c = counts(r.diagnostics);
          return ok(
            json({
              document: r.main,
              engine: r.engine,
              typeset_by: typesetBy(r),
              status: r.outcome,
              meaning: statusWords(r.outcome),
              ...(r.detail ? { detail: r.detail } : {}),
              pages: r.pageCount,
              ...(r.changed !== null ? { files_changed_since_last_time: r.changed } : {}),
              seconds: Math.round(r.ms) / 1000,
              errors: c.errors,
              warnings: c.warnings,
              first_errors: r.diagnostics.filter((d) => d.severity === 'error').slice(0, 5).map(diagnosticOut),
              ...(needs(r.diagnostics).length ? { needs_permission: needs(r.diagnostics) } : {}),
              ...(r.notes.length ? { notes: r.notes } : {}),
            }),
          );
        });
      },
    },
    {
      name: 'diagnostics',
      title: 'Diagnostics',
      description:
        'TeX’s errors and warnings from the document’s last run (file, line, message, TeX’s context at an error, and what it means), after bringing it up to date with the disk. Optionally ChkTeX’s hints for one TeX file of the project (lint_file), and the end of the engine’s log (log_tail_lines).',
      inputSchema: {
        type: 'object',
        properties: {
          document: DOCUMENT,
          severity: { type: 'string', enum: ['errors', 'warnings', 'all'], description: 'Which to list (default all; information messages only with all).' },
          max_items: { type: 'integer', minimum: 1, maximum: 200, description: 'At most this many (default 50).' },
          lint_file: { type: 'string', maxLength: 1024, description: 'A TeX file of the project to check with ChkTeX (as TeXforge’s editor does).' },
          log_tail_lines: { type: 'integer', minimum: 1, maximum: 400, description: 'Also the last lines of the engine’s log.' },
          timeout_seconds: TIMEOUT,
        },
        additionalProperties: false,
      },
      annotations: READ_ONLY,
      async run(args, ctx) {
        return viaWindow(async () => {
          const r = await ready(ws, o, args, ctx);
          const sev = (args.severity as string | undefined) ?? 'all';
          const max = (args.max_items as number | undefined) ?? 50;
          const all = r.diagnostics.filter((d) => d.kind !== 'lint' && d.kind !== 'bib');
          const chosen = all.filter((d) => (sev === 'errors' ? d.severity === 'error' : sev === 'warnings' ? d.severity === 'warning' : true));
          const out: Record<string, unknown> = {
            document: r.main,
            typeset_by: typesetBy(r),
            status: r.outcome,
            ...counts(all),
            items: chosen.slice(0, max).map(diagnosticOut),
            ...(chosen.length > max ? { left_out: chosen.length - max } : {}),
          };
          if (args.lint_file !== undefined) out.chktex = await chktexHints(ws, lint, args.lint_file as string, r);
          if (args.log_tail_lines !== undefined) {
            if (!r.log) out.log_tail = 'The window’s log is in its Log panel; it is not read from here.';
            else {
              const log = (r.failed ? await r.log(-4) : null) ?? (await r.log(-3));
              out.log_tail = log === null ? 'no log yet' : log.split('\n').slice(-(args.log_tail_lines as number)).join('\n');
            }
          }
          return ok(json(out));
        });
      },
    },
    {
      name: 'page_image',
      title: 'Page image',
      description:
        'A page of the typeset document as a PNG picture, after bringing it up to date with the disk. Resolution in dots per inch (default 100, at most 300; large pages are drawn smaller to stay within 4 megapixels). Optionally only a region, in PDF points (1/72 inch) from the page’s top left corner, as source_to_page reports them.',
      inputSchema: {
        type: 'object',
        properties: {
          page: { type: 'integer', minimum: 1, maximum: 100_000, description: 'The page, from 1.' },
          document: DOCUMENT,
          dpi: { type: 'integer', minimum: 20, maximum: MAX_DPI, description: 'Dots per inch (default 100).' },
          region: {
            type: 'object',
            properties: {
              x: { type: 'number', minimum: 0, maximum: 20_000 },
              y: { type: 'number', minimum: 0, maximum: 20_000 },
              width: { type: 'number', minimum: 1, maximum: 20_000 },
              height: { type: 'number', minimum: 1, maximum: 20_000 },
            },
            required: ['x', 'y', 'width', 'height'],
            additionalProperties: false,
            description: 'A part of the page in points from its top left: x, y, width, height.',
          },
          timeout_seconds: TIMEOUT,
        },
        required: ['page'],
        additionalProperties: false,
      },
      annotations: READ_ONLY,
      async run(args, ctx) {
        return viaWindow(async () => {
        const r = await ready(ws, o, args, ctx);
        const index = (args.page as number) - 1;
        if (index >= r.pageCount) return toolError(`The document has ${r.pageCount} pages (status: ${r.outcome}).`);
        const { pdf, pageInFile, label } = await r.pagePdf(index);
        const g = args.region as { x: number; y: number; width: number; height: number } | undefined;
        const region: Region | undefined = g ? [g.x, g.y, g.width, g.height] : undefined;
        const { png, drawn } = picture(pdf, pageInFile, ((args.dpi as number | undefined) ?? 100) / 72, region);
        return ok(
          { type: 'image', data: Buffer.from(png).toString('base64'), mimeType: 'image/png' },
          json({
            page: index + 1,
            label,
            pages: r.pageCount,
            typeset_by: typesetBy(r),
            status: r.outcome,
            page_size_pt: drawn.page.map((v) => Math.round(v * 10) / 10),
            region_pt: drawn.region.map((v) => Math.round(v * 10) / 10),
            dpi: Math.round(drawn.scale * 72),
            pixels: [drawn.img.width, drawn.img.height],
          }),
        );
        });
      },
    },
    {
      name: 'source_to_page',
      title: 'Source to page (SyncTeX forward)',
      description: 'Where a line of a source file was typeset: the pages and rectangles (PDF points from the page’s top left: x, y, width, height), from SyncTeX, after bringing the document up to date. Pass a rectangle to page_image as its region to see it.',
      inputSchema: {
        type: 'object',
        properties: { file: { type: 'string', maxLength: 1024, description: 'A source file of the project.' }, line: { type: 'integer', minimum: 1, maximum: 10_000_000 }, document: DOCUMENT, timeout_seconds: TIMEOUT },
        required: ['file', 'line'],
        additionalProperties: false,
      },
      annotations: READ_ONLY,
      async run(args, ctx) {
        return viaWindow(async () => {
        const { id } = await ws.resolve(args.file as string);
        const r = await ready(ws, o, args, ctx);
        const hits = (await r.forward(id, args.line as number)).slice(0, 20);
        if (hits.length === 0) return ok(json({ file: id, line: args.line, status: r.outcome, hits: [], note: 'No typeset place was recorded for this line or a line near it (a comment, the preamble, or a file the document does not read).' }));
        return ok(json({ file: id, line: args.line, status: r.outcome, hits: hits.map((h) => ({ page: h.page + 1, x: round(h.rect[0]), y: round(h.rect[1]), width: round(h.rect[2] - h.rect[0]), height: round(h.rect[3] - h.rect[1]) })) }));
        });
      },
    },
    {
      name: 'page_to_source',
      title: 'Page to source (SyncTeX inverse)',
      description: 'The source file and line typeset at a point of a page (PDF points from the page’s top left), from SyncTeX, after bringing the document up to date.',
      inputSchema: {
        type: 'object',
        properties: { page: { type: 'integer', minimum: 1, maximum: 100_000 }, x: { type: 'number', minimum: 0, maximum: 20_000 }, y: { type: 'number', minimum: 0, maximum: 20_000 }, document: DOCUMENT, timeout_seconds: TIMEOUT },
        required: ['page', 'x', 'y'],
        additionalProperties: false,
      },
      annotations: READ_ONLY,
      async run(args, ctx) {
        return viaWindow(async () => {
        const r = await ready(ws, o, args, ctx);
        const index = (args.page as number) - 1;
        if (index >= r.pageCount) return toolError(`The document has ${r.pageCount} pages.`);
        const hit = await r.inverse(index, args.x as number, args.y as number);
        if (!hit) return ok(json({ page: index + 1, status: r.outcome, found: false, note: 'Nothing typeset there has a recorded source line.' }));
        const outside = hit.file.startsWith('/');
        return ok(json({ page: index + 1, status: r.outcome, file: outside ? path.basename(hit.file) : hit.file, line: hit.line, ...(outside ? { outside_the_project: true } : {}) }));
        });
      },
    },
    {
      name: 'outline',
      title: 'Outline',
      description: 'The document’s headings (parts, chapters, sections…) with their level, title, page and source line, from its last run, after bringing it up to date.',
      inputSchema: { type: 'object', properties: { document: DOCUMENT, timeout_seconds: TIMEOUT }, additionalProperties: false },
      annotations: READ_ONLY,
      async run(args, ctx) {
        return viaWindow(async () => {
          const r = await ready(ws, o, args, ctx);
          const list = r.structure?.outline ?? [];
          return ok(json({ document: r.main, status: r.outcome, headings: list.slice(0, 500).map((h) => ({ level: h.level, title: h.title, page: h.page + 1, ...(h.file ? { file: h.file } : {}), ...(h.line ? { line: h.line } : {}) })), ...(list.length > 500 ? { left_out: list.length - 500 } : {}) }));
        });
      },
    },
    {
      name: 'labels',
      title: 'Labels and references',
      description:
        'The document’s labels: for each, the number and page it printed, where it is defined (\\label) and where it is referenced (\\ref, \\eqref, \\cref, …), from the last run and the source files it read; and references to labels that are not defined.',
      inputSchema: {
        type: 'object',
        properties: { document: DOCUMENT, key: { type: 'string', maxLength: 256, description: 'Only this label.' }, max_items: { type: 'integer', minimum: 1, maximum: 1000, description: 'At most this many labels (default 300).' }, timeout_seconds: TIMEOUT },
        additionalProperties: false,
      },
      annotations: READ_ONLY,
      async run(args, ctx) {
        return viaWindow(async () => {
        const r = await ready(ws, o, args, ctx);
        const sites = await keyPlaces(ws, r, 'label');
        const aux = new Map((r.structure?.labels ?? []).map((l) => [l.key, l]));
        const keys = new Set([...aux.keys(), ...sites.keys()]);
        const want = args.key as string | undefined;
        const max = (args.max_items as number | undefined) ?? 300;
        const list = [...keys].filter((k) => want === undefined || k === want).sort();
        const labels = list.slice(0, max).map((key) => {
          const a = aux.get(key);
          const s = sites.get(key);
          return {
            key,
            ...(a ? { printed: a.text, page: a.page, ...(a.kind ? { kind: a.kind } : {}) } : { printed: null }),
            defined_at: (s?.definitions ?? []).slice(0, 10),
            referenced_at: (s?.references ?? []).slice(0, 20),
            ...((s?.references.length ?? 0) > 20 ? { more_references: s!.references.length - 20 } : {}),
          };
        });
        const undefinedRefs = list.filter((k) => !aux.has(k) && !(sites.get(k)?.definitions.length)).map((k) => ({ key: k, referenced_at: (sites.get(k)?.references ?? []).slice(0, 5) }));
        return ok(json({ document: r.main, status: r.outcome, labels, ...(list.length > max ? { left_out: list.length - max } : {}), undefined_references: undefinedRefs.slice(0, 100) }));
        });
      },
    },
    {
      name: 'citations',
      title: 'Citations',
      description: 'The citation keys the document uses, where each is cited, the label it printed, and its bibliography entry (the .bib file, line and entry text, or \\bibitem); keys with no entry are listed as missing.',
      inputSchema: {
        type: 'object',
        properties: { document: DOCUMENT, key: { type: 'string', maxLength: 256, description: 'Only this key.' }, entries: { type: 'boolean', description: 'Include each entry’s text (default true).' }, max_items: { type: 'integer', minimum: 1, maximum: 1000, description: 'At most this many keys (default 300).' }, timeout_seconds: TIMEOUT },
        additionalProperties: false,
      },
      annotations: READ_ONLY,
      async run(args, ctx) {
        return viaWindow(async () => {
        const r = await ready(ws, o, args, ctx);
        const sources = await sourcesOf(ws, r);
        const sites = await keyPlaces(ws, r, 'cite', sources);
        const printed = new Map((r.structure?.citations ?? []).map((c) => [c.key, c.label]));
        const entries = await bibEntries(ws, r.main, sources);
        const keys = [...new Set([...printed.keys(), ...[...sites].filter(([, s]) => s.references.length > 0).map(([k]) => k)])].filter((k) => k !== '*');
        const want = args.key as string | undefined;
        const max = (args.max_items as number | undefined) ?? 300;
        const list = keys.filter((k) => want === undefined || k === want).sort();
        const withText = args.entries !== false;
        const out = list.slice(0, max).map((key) => {
          const e = entries.get(key) ?? (sites.get(key)?.definitions[0] ? { file: sites.get(key)!.definitions[0]!.file, line: sites.get(key)!.definitions[0]!.line, text: '(\\bibitem)' } : undefined);
          return {
            key,
            ...(printed.get(key) ? { printed: printed.get(key) } : {}),
            cited_at: (sites.get(key)?.references ?? []).slice(0, 10),
            ...(e ? { entry: { file: e.file, line: e.line, ...(withText ? { text: capped(e.text, 3000) } : {}) } } : { entry: null, missing: true }),
          };
        });
        return ok(json({ document: r.main, status: r.outcome, citations: out, ...(list.length > max ? { left_out: list.length - max } : {}), bibliography_files: [...new Set([...entries.values()].map((e) => e.file))] }));
        });
      },
    },
    {
      name: 'render_snippet',
      title: 'Render a LaTeX snippet',
      description:
        'Typesets a fragment of LaTeX (a tikzpicture, an equation, a table…) with the main document’s preamble (its packages and macros) and returns it as a PNG cropped to what was drawn, with any errors (lines counted in the snippet). Nothing is written into the project: the snippet lives only in TeXforge’s memory. Use it to try out a diagram or a formula before putting it in a file.',
      inputSchema: {
        type: 'object',
        properties: {
          latex: { type: 'string', minLength: 1, maxLength: MAX_SNIPPET, description: 'The LaTeX to put between \\begin{document} and \\end{document}.' },
          document: { ...DOCUMENT, description: 'The document whose preamble is used (default the main document).' },
          dpi: { type: 'integer', minimum: 50, maximum: MAX_DPI, description: 'Dots per inch (default 150).' },
          timeout_seconds: TIMEOUT,
        },
        required: ['latex'],
        additionalProperties: false,
      },
      annotations: READ_ONLY,
      async run(args, ctx) {
        // one at a time: the snippet's session holds one text, and each answer is to be about its own
        return (await ws.inTurn(ctx.signal, () => renderSnippet(ws, o, args, ctx))) ?? ok(json({ status: 'cancelled', meaning: statusWords('cancelled') }));
      },
    },
    {
      name: 'package_docs',
      title: 'Package documentation',
      description:
        'Where a LaTeX package’s documentation is in the TeX installation (as texdoc finds it), and its text: a README in full (up to the text cap), or a range of pages of its PDF manual (pdf_pages, e.g. "1-3", at most 10 pages at once).',
      inputSchema: {
        type: 'object',
        properties: {
          package: { type: 'string', maxLength: 100, pattern: PACKAGE_NAME.source, description: 'The package’s name, as \\usepackage names it (siunitx, tikz, biblatex).' },
          pdf_pages: { type: 'string', maxLength: 20, pattern: '^[0-9]{1,5}(-[0-9]{1,5})?$', description: 'Pages of the first PDF manual to return as text, e.g. "1-3".' },
        },
        required: ['package'],
        additionalProperties: false,
      },
      annotations: READ_ONLY,
      async run(args) {
        const r: DocLookup = documentation().lookup(args.package as string);
        if (r.status === 'missing') {
          const why: Record<string, string> = {
            builtin: 'no TeX installation was found (TeXforge’s own tree has no documentation)',
            'no-doc-install': 'TeX Live was installed without documentation',
            'files-missing': 'the package database lists documentation, but the files are not there',
            'none-in-package': 'the package comes without documentation',
            'not-known': 'no package or documentation of that name is known',
          };
          return toolError(`No documentation for ${r.name}: ${why[r.reason] ?? r.reason}.`);
        }
        const out: Record<string, unknown> = { package: r.package ?? r.name, files: r.files.slice(0, 20).map((f) => ({ path: f.path, kind: f.kind, ...(f.details ? { details: f.details } : {}), ...(f.language ? { language: f.language } : {}) })) };
        const readme = r.files.find((f) => f.kind === 'text');
        if (args.pdf_pages !== undefined) {
          const pdf = r.files.find((f) => f.kind === 'pdf');
          if (!pdf) return toolError(`${r.name} has no PDF manual.`);
          const [a, b] = (args.pdf_pages as string).split('-').map(Number) as [number, number | undefined];
          const from = Math.max(1, a), to = Math.min(from + 9, b ?? a);
          if (to < from) return toolError('pdf_pages: the last page is before the first.');
          const st = await fs.promises.stat(pdf.path);
          if (st.size > 64 << 20) return toolError(`${pdf.name} is too large to read here.`);
          const t = pdfText(await fs.promises.readFile(pdf.path), from - 1, to - 1);
          out.manual = { file: pdf.path, pages: t.pages, text: t.text.map((p) => `--- page ${p.page + 1} ---\n${p.text}`).join('\n') };
        } else if (readme) {
          const st = await fs.promises.stat(readme.path);
          out.readme = { file: readme.path, text: capped((await fs.promises.readFile(readme.path)).subarray(0, Math.min(st.size, 256 * 1024)).toString('utf8'), 40_000) };
        }
        return ok(json(out));
      },
    },
    {
      name: 'list_tabs',
      title: 'Open tabs in TeXforge',
      description:
        'The tabs TeXforge’s window has open for this project: each file, which one is shown, and which have unsaved changes (their text on disk is older than what the user sees). Read from what the window records; says whether TeXforge is running.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      annotations: READ_ONLY,
      async run(_args, ctx) {
        const link = await liveLink(o);
        if (link) {
          return viaWindow(async () => {
            const st = (await link.request({ op: 'state' }, ctx.signal)) as { tabs: unknown };
            return ok(json({ texforge_running: true, connected_to_window: true, tabs: st.tabs, note: 'From the window now (editor_state also gives the cursor and the selection).' }));
          });
        }
        const userData = ws.options.userData;
        if (!userData) return toolError('TeXforge’s settings folder is not known to this server.');
        const v = readTabs(userData, ws.root);
        return ok(
          json({
            texforge_running: v.running,
            recorded_at: v.recordedAt,
            tabs: v.tabs,
            note: v.running
              ? 'As the window last recorded them (it does so a moment after each change).'
              : v.tabs.length > 0
                ? 'TeXforge is not running: these are the tabs it will reopen with the project.'
                : 'TeXforge is not running, and has no tabs recorded for this project.',
          }),
        );
      },
    },
    {
      name: 'open_in_app',
      title: 'Open in TeXforge',
      description: 'Asks TeXforge to show a project file in its editor, at a line if given (starting TeXforge if it is not running). It opens the file only: nothing is edited, saved or closed.',
      inputSchema: {
        type: 'object',
        properties: { file: { type: 'string', maxLength: 1024, description: 'A project file, relative to the project folder.' }, line: { type: 'integer', minimum: 1, maximum: 10_000_000 } },
        required: ['file'],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      async run(args, ctx) {
        const { abs, id } = await ws.resolve(args.file as string);
        if (!(await fs.promises.stat(abs)).isFile()) return toolError(`${id} is not a file.`);
        const link = await liveLink(o);
        if (link) {
          return viaWindow(async () => {
            await link.request({ op: 'open', file: id, ...(args.line !== undefined ? { line: args.line as number } : {}) }, ctx.signal);
            let shown = false;
            for (let i = 0; i < 20 && !shown; i++) {
              const st = (await link.request({ op: 'state' }, ctx.signal)) as { front?: unknown };
              shown = st.front === id;
              if (!shown) await new Promise((r) => setTimeout(r, 150));
            }
            return ok(json({ file: id, ...(args.line !== undefined ? { line: args.line } : {}), asked: true, shown }));
          });
        }
        if (!o.appCommand) return toolError('This server does not know where TeXforge is (run the server from the TeXforge app: TeXforge.app/Contents/Resources/bin/texforge-mcp).');
        askToOpen({ command: o.appCommand, file: abs, root: ws.root, ...(args.line !== undefined ? { line: args.line as number } : {}) });
        // the window records its tabs a moment after a change: see whether the file came up
        const userData = ws.options.userData;
        let shown = false;
        for (let i = 0; userData && i < 20 && !shown; i++) {
          await new Promise((r) => setTimeout(r, 250));
          shown = readTabs(userData, ws.root).tabs.some((t) => t.file === id && t.shown);
        }
        return ok(json({ file: id, ...(args.line !== undefined ? { line: args.line } : {}), asked: true, shown, ...(shown ? {} : { note: 'TeXforge was asked; the window had not yet shown the file when the server stopped waiting (it may be starting).' }) }));
      },
    },
    ...windowTools(ws, o),
  ];
  return tools;
}

/** What project_info says about the open window. */
async function windowInfo(o: ToolsOptions): Promise<unknown> {
  const link = await liveLink(o);
  if (link) {
    return {
      connected: true,
      meaning: 'Connected to TeXforge’s window for this project: the tools read its buffers (unsaved changes included) and its typesetting, and editor_state, read_buffer, edit_buffer, insert_at_cursor and replace_selection work there. Each edit is one Undo step for the user.',
      edits_reviewed_first: link.review,
    };
  }
  return {
    connected: false,
    why: o.live ? o.live.why : 'this server was started without a link to the app',
    meaning: 'Working on the files as they are on disk (stage A): unsaved changes in the window are not seen, and the editing tools are not available.',
  };
}

const VERSION = { type: 'integer', minimum: 0, maximum: 2 ** 31, description: 'The buffer’s version from read_buffer or editor_state: the edit is refused if the text it replaces changed since.' } as const;
const EDIT_WAIT = { type: 'integer', minimum: 1, maximum: 600, description: 'With “review first” on, how long to wait for the user to accept or reject (default 300).' } as const;

/** The tools that act in the window (stage B); without it they say why they cannot. */
function windowTools(ws: Workspace, o: ToolsOptions): ToolDef[] {
  const edited = (r: unknown): ToolResult => {
    const x = r as { outcome?: unknown };
    return ok(json({ ...(r as object), note: x.outcome === 'applied' || x.outcome === 'accepted by the user' ? 'In the buffer now (not saved: the user saves). One Edit → Undo takes it back.' : undefined }));
  };
  const viaLink = (f: (link: LiveLink) => Promise<ToolResult>) => async (): Promise<ToolResult> => {
    const link = await liveLink(o);
    return link ? viaWindow(() => f(link)) : notLive(o);
  };
  const waitOf = (args: Record<string, unknown>): number => ((args.timeout_seconds as number | undefined) ?? 300) * 1000;
  return [
    {
      name: 'editor_state',
      title: 'Editor state',
      description: 'TeXforge’s window now: its open tabs with each one’s version and whether it has unsaved changes, the file in front, the cursor (line and column) and the selection with its text, and the document the window typesets. Needs the connection to the window (see project_info).',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      annotations: READ_ONLY,
      run: (_args, ctx) => viaLink(async (link) => ok(json(await link.request({ op: 'state' }, ctx.signal))))(),
    },
    {
      name: 'read_buffer',
      title: 'Read a buffer',
      description: 'The text of a file open in TeXforge’s window as the user sees it now, unsaved changes included, with its version (give it to edit_buffer). Default: the file in front. Optionally a range of lines.',
      inputSchema: {
        type: 'object',
        properties: {
          file: { type: 'string', maxLength: 1024, description: 'An open file, relative to the project folder (default the one in front).' },
          from_line: { type: 'integer', minimum: 1, maximum: 10_000_000, description: 'First line (1-based; default 1).' },
          to_line: { type: 'integer', minimum: 1, maximum: 10_000_000, description: `Last line (default: ${MAX_LINES} lines on).` },
          line_numbers: { type: 'boolean', description: 'Number the lines (default true).' },
        },
        additionalProperties: false,
      },
      annotations: READ_ONLY,
      run: (args, ctx) =>
        viaLink(async (link) => {
          const file = args.file !== undefined ? (await ws.resolve(args.file as string)).id : undefined;
          const b = (await link.request({ op: 'read', ...(file !== undefined ? { file } : {}) }, ctx.signal)) as { file: string; version: number; unsaved: boolean; text: string };
          return numbered(b.file, b.text, args, ` (version ${b.version}${b.unsaved ? ', unsaved changes' : ''})`);
        })(),
    },
    {
      name: 'edit_buffer',
      title: 'Edit a buffer',
      description:
        'Replaces text in a file open in TeXforge’s window: each replacement gives the exact text it replaces (old, which must occur once in the buffer, or give the line it begins on) and the new text. All of them are made together as one step the user can take back with Edit → Undo, and highlighted for a moment. Refused, with nothing changed, if the text a replacement replaces is no longer there as it was at the version given: read the buffer again then. Nothing is saved: the user saves. To add text, replace a nearby line with itself plus the new text.',
      inputSchema: {
        type: 'object',
        properties: {
          file: { type: 'string', maxLength: 1024, description: 'An open file, relative to the project folder.' },
          version: VERSION,
          edits: {
            type: 'array',
            minItems: 1,
            maxItems: LIVE_MAX_EDITS,
            items: {
              type: 'object',
              properties: {
                old: { type: 'string', maxLength: LIVE_MAX_TEXT, description: 'The exact text replaced (as read_buffer gave it, without line numbers); empty only for a file that has no text yet.' },
                new: { type: 'string', maxLength: LIVE_MAX_TEXT, description: 'The text put in its place.' },
                line: { type: 'integer', minimum: 1, maximum: 10_000_000, description: 'The line old begins on, at the version given (needed when old occurs more than once).' },
              },
              required: ['old', 'new'],
              additionalProperties: false,
            },
          },
          timeout_seconds: EDIT_WAIT,
        },
        required: ['file', 'version', 'edits'],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      run: (args, ctx) =>
        viaLink(async (link) => {
          const { id } = await ws.resolve(args.file as string);
          const edits = (args.edits as Array<{ old: string; new: string; line?: number }>).map((e) => ({ old: e.old, new: e.new, ...(e.line !== undefined ? { line: e.line } : {}) }));
          return edited(await link.request({ op: 'edit', file: id, version: args.version as number, edits, timeoutMs: waitOf(args) }, ctx.signal, waitOf(args)));
        })(),
    },
    {
      name: 'insert_at_cursor',
      title: 'Insert at the cursor',
      description: 'Inserts text at the cursor of the file in front in TeXforge’s window (where the user’s cursor is; a selection is left as it is and the text goes at its end), as one Undo step, highlighted for a moment. With version, refused if the buffer changed since. Nothing is saved.',
      inputSchema: {
        type: 'object',
        properties: {
          text: { type: 'string', minLength: 1, maxLength: LIVE_MAX_TEXT, description: 'The text to insert.' },
          file: { type: 'string', maxLength: 1024, description: 'The file you expect to be in front: refused if another is.' },
          version: { ...VERSION, description: 'The front buffer’s version you read: refused if it changed since (the cursor may have moved).' },
          timeout_seconds: EDIT_WAIT,
        },
        required: ['text'],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      run: (args, ctx) =>
        viaLink(async (link) => {
          const file = args.file !== undefined ? (await ws.resolve(args.file as string)).id : undefined;
          return edited(await link.request({ op: 'insert', text: args.text as string, ...(file !== undefined ? { file } : {}), ...(args.version !== undefined ? { version: args.version as number } : {}), timeoutMs: waitOf(args) }, ctx.signal, waitOf(args)));
        })(),
    },
    {
      name: 'replace_selection',
      title: 'Replace the selection',
      description: 'Replaces the text the user has selected in the file in front in TeXforge’s window, as one Undo step. expected must be the selected text as editor_state gave it: refused if the selection is now something else.',
      inputSchema: {
        type: 'object',
        properties: {
          text: { type: 'string', maxLength: LIVE_MAX_TEXT, description: 'The text put in place of the selection.' },
          expected: { type: 'string', minLength: 1, maxLength: LIVE_MAX_TEXT, description: 'The selected text, as editor_state gave it.' },
          file: { type: 'string', maxLength: 1024, description: 'The file you expect to be in front.' },
          version: VERSION,
          timeout_seconds: EDIT_WAIT,
        },
        required: ['text', 'expected'],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      run: (args, ctx) =>
        viaLink(async (link) => {
          const file = args.file !== undefined ? (await ws.resolve(args.file as string)).id : undefined;
          return edited(await link.request({ op: 'replace-selection', text: args.text as string, expected: args.expected as string, ...(file !== undefined ? { file } : {}), ...(args.version !== undefined ? { version: args.version as number } : {}), timeoutMs: waitOf(args) }, ctx.signal, waitOf(args)));
        })(),
    },
  ];
}

const round = (v: number): number => Math.round(v * 10) / 10;

/** A page drawn and encoded, made smaller until its PNG is within the cap. */
function picture(pdf: Uint8Array, pageInFile: number, scale: number, region?: Region) {
  let s = scale;
  for (let i = 0; ; i++) {
    const drawn = drawPdfPage(pdf, pageInFile, s, MAX_PIXELS, region);
    const png = encodePng(drawn.img);
    if (png.length <= MAX_PNG_BYTES || i >= 3) return { png, drawn };
    s = drawn.scale * 0.7;
  }
}

/** A file of the TeX trees by name, through the main document's session (its distribution). */
async function texFile(ws: Workspace, name: string, ctx: ToolContext): Promise<{ path: string; bytes: Uint8Array } | null> {
  const { doc } = await ws.document();
  for (let i = 0; i < 600 && !doc.session.session?.distribution && !ctx.signal.aborted; i++) await new Promise((r) => setTimeout(r, 100));
  const set = doc.session.session?.distribution?.treeSet;
  if (!set) throw new Error('the TeX installation is not open yet; try again in a moment');
  return set.findInBaseTrees(name, (d) => d.startsWith('tex/latex') || d.startsWith('tex/generic'));
}

/** ChkTeX's hints for a project file, with the user's lint settings and the project's .chktexrc. */
async function chktexHints(ws: Workspace, lint: () => ChktexService, file: string, view: DocView): Promise<unknown> {
  const { abs, id } = await ws.resolve(file);
  const allowed = ws.allowed();
  if (!allowed.lint.chktex) return { file: id, note: 'The lint is turned off in TeXforge’s settings (Settings → Lint).' };
  const service = lint();
  if (!service.available()) return { file: id, note: 'ChkTeX is not among this TeXforge’s resources.' };
  const st = await fs.promises.stat(abs);
  if (st.size > 8 << 20) return { file: id, note: 'The file is too long for the lint.' };
  const list = parseWarningList(allowed.lint.warnings) ?? { off: [], on: [] };
  // the buffer's text when the window typesets (unsaved changes included), else the disk's
  const source = view.live ? await view.text(id) : await fs.promises.readFile(abs, 'utf8');
  if (source === null) return { file: id, note: 'The file cannot be read.' };
  const result = await service.check(`mcp:${id}`, { text: source, rc: await projectRc(ws.root), options: warningOptions(list) });
  if (!result.ok) return { file: id, note: `ChkTeX did not finish: ${result.message}` };
  return { file: id, hints: result.out.warnings.slice(0, 200).map((w) => ({ line: w.line, column: w.column, code: w.code, kind: w.kind, message: w.message })), ...(result.out.warnings.length > 200 ? { left_out: result.out.warnings.length - 200 } : {}), ...(result.out.notes.length ? { notes: result.out.notes } : {}) };
}

interface Places {
  definitions: Array<{ file: FileId; line: number }>;
  references: Array<{ file: FileId; line: number }>;
}

/** Where each label (or citation key) is defined and referenced in the sources the document read (comments left out). */
async function keyPlaces(ws: Workspace, view: DocView, kind: KeySite['kind'], given?: Array<{ file: FileId; text: string }>): Promise<Map<string, Places>> {
  const out = new Map<string, Places>();
  for (const { file, text: t } of given ?? (await sourcesOf(ws, view))) {
    for (const s of keySites(t, file)) {
      if (s.kind !== kind || s.comment) continue;
      let p = out.get(s.key);
      if (!p) out.set(s.key, (p = { definitions: [], references: [] }));
      (s.role === 'definition' ? p.definitions : p.references).push({ file, line: lineAt(t, s.from) });
    }
  }
  return out;
}

/** Finds a .bib by the name a document gives it, as the window does (main/assist/bib-service.ts); nothing is parsed or watched. */
const bibliographies = new BibService({ workerFile: null, notify: () => undefined });

/** The bibliography entries of the .bib files the sources name (\bibliography, \addbibresource), inside the project or as the project may read outside it. */
async function bibEntries(ws: Workspace, main: FileId, sources: Array<{ file: FileId; text: string }>): Promise<Map<string, { file: string; line: number; text: string }>> {
  const names = new Set<string>();
  for (const { text: t } of sources) {
    const plain = t.replace(/(^|[^\\])%.*$/gm, '$1');
    for (const m of plain.matchAll(/\\(?:bibliography|addbibresource|addglobalbib|addsectionbib)\s*(?:\[[^\]]*\])?\s*\{([^}]*)\}/g)) {
      for (const raw of m[1]!.split(',')) {
        const n = raw.trim();
        if (!n) continue;
        const withExt = /\.bib$/i.test(n) ? n : `${n}.bib`;
        names.add(withExt);
      }
    }
  }
  const allowed = ws.allowed().outside;
  // BibTeX and biber look in the folder the document is typeset in, its own, and then in the
  // project's (a paper in a subfolder, core session/paper-folder.ts)
  const context: BibContext = { root: ws.root, main, outside: allowed, covers: (p) => allowed !== 'any' && allowed.some((g) => isWithin(g, p)) };
  const out = new Map<string, { file: string; line: number; text: string }>();
  for (const n of [...names].slice(0, 50)) {
    const found = await bibliographies.resolve(context, n);
    if ('status' in found || found.size > READ_LIMIT) continue;
    // named from the project folder; outside it, as the document names it
    const shown = isWithin(ws.root, found.lexical) ? toFileId(ws.root, found.lexical) : path.isAbsolute(n) ? n : path.relative(ws.root, found.lexical).split(path.sep).join('/');
    let t: string;
    try {
      t = await fs.promises.readFile(found.path, 'utf8');
    } catch {
      continue;
    }
    for (const b of scanBib(t).blocks) {
      if (b.kind !== 'entry' || !b.key || out.has(b.key)) continue;
      out.set(b.key, { file: shown, line: lineAt(t, b.from), text: t.slice(b.from, b.to) });
    }
  }
  return out;
}

// ------------------------------------------------------------------ render_snippet

/** The name of the snippet's buffer: a file name the project does not have, beside the document (never written). */
function snippetName(dir: string, exists: (f: string) => boolean): FileId {
  for (let i = 0; ; i++) {
    const f = path.posix.join(dir, `texforge-mcp-snippet${i ? `-${i}` : ''}.tex`);
    if (!exists(f)) return f;
  }
}

let snippetVersion = 0;

async function renderSnippet(ws: Workspace, o: ToolsOptions, args: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult> {
  const link = await liveLink(o);
  // With none named, the window's document, as for the other tools: in a folder of several papers
  // the project's main document may be another one
  let named = args.document as string | undefined;
  if (named === undefined && link) {
    try {
      const shown = ((await link.request({ op: 'doc', wait: false }, ctx.signal)) as { document?: unknown }).document;
      if (typeof shown === 'string' && /\.(tex|ltx|latex|dtx)$/i.test(shown)) named = shown;
    } catch {
      // the window says no: the project's main document
    }
  }
  const { main, engine, info } = await ws.document(named);
  if (engine === 'context') return toolError('The document is ConTeXt: render_snippet needs a LaTeX preamble.');
  // The side bar's own rules: the preamble is read and typeset too, so a hidden document's is not
  // used, and the snippet's TeX reads what the rules give (own-reading.ts)
  if (o.own && main.split('/').some(isHidden)) return toolError(`${main} is hidden or in a hidden folder, so a snippet cannot use its preamble; name another document.`);
  const { abs } = await ws.resolve(main);
  // the preamble as the window has it (unsaved changes included) when the main file is open there
  let source: string | null = null;
  if (link) {
    try {
      const b = (await link.request({ op: 'read', file: main }, ctx.signal)) as { text?: unknown };
      if (typeof b.text === 'string') source = b.text;
    } catch {
      // not open in the window
    }
  }
  source ??= await fs.promises.readFile(abs, 'utf8');
  const begin = /^([^%\n]*?)\\begin\s*\{document\}/m.exec(source);
  if (!begin || texFacts(source).kind !== 'latex') return toolError(`${main} has no LaTeX preamble (\\documentclass … \\begin{document}).`);
  const preamble = source.slice(0, begin.index + begin[1]!.length);
  const head = `${preamble.replace(/\s*$/, '\n')}\\begin{document}\\pagestyle{empty}\\thispagestyle{empty}%\n`;
  const offset = head.split('\n').length - 1;
  const doc = `${head}${args.latex as string}\n\\end{document}\n`;
  const { build } = (await import('./workspace.ts')).serverBuild(info.build);
  // the snippet runs nothing on the computer and keeps everything in memory
  const snippetBuild = {
    ...build,
    shellEscape: build.shellEscape === 'off' ? ('off' as const) : ('restricted' as const),
    nativePrograms: false,
    figures: 'memory' as const,
    // outside the project only what the user has allowed for it, whatever the setting says
    ...(o.own ? { outside: grantedOutside(ws.options.userData, ws.root) } : {}),
  };
  const dir = path.posix.dirname(main) === '.' ? '' : path.posix.dirname(main);
  const name = snippetName(dir, (f) => fs.existsSync(path.join(ws.root, ...f.split('/'))));
  // (“Files outside the project: only those you allow” also keeps a linked bibliography back)
  const linkedBib = o.own === true && ws.allowed().outside === 'any';
  const key = JSON.stringify(['snippet', main, name, engine, snippetBuild, o.own === true, linkedBib]);
  const outsideAccess = o.own ? ownReading(ws.root, linkedBib) : undefined;
  // the session of the snippet before, for the same document, engine, settings and rules; but not
  // for another text once its runs have written files that this one would find and not write
  const session = ws.extra(
    key,
    () => new DocSession({ root: ws.root, main: name, engine, build: snippetBuild, resources: ws.options.resources, cacheDir: ws.cacheDir, ...(outsideAccess ? { outsideAccess } : {}), log: ws.options.log }),
    (s) => lastSnippet.get(s) === doc || !s.holdsWrittenFiles,
  );
  const t0 = performance.now();
  const bytes = new TextEncoder().encode(doc);
  const changed = lastSnippet.get(session) !== doc;
  // the run that has this text, or what is now on disk, is of a later epoch than this
  const since = session.epoch;
  if (changed) {
    lastSnippet.set(session, doc);
    session.session.receive({ type: 'files', changes: [{ file: name, version: ++snippetVersion, text: bytes }] });
  }
  // what it has read, as it is on disk now; nothing is awaited between this and the wait for the run
  const anew = session.lookAgain() > 0 || changed;
  const outcome = await session.rest(anew, waitMs(args), ctx.signal, since);
  // a warm session still holds the pages and errors of the texts before, until a run tells of this one
  const made = session.madeSince(anew ? since : -1);
  const pages = made ?? 0;
  // (under the side bar's own rules the window asks nobody about a file outside the project, so
  // the model is told that it is kept back, not how it could be allowed)
  const keptOut = (d: Diagnostic): boolean => o.own === true && d.needs === 'outside-file';
  const errors = (made === null ? [] : session.diagnostics)
    .filter((d) => d.severity === 'error' || (d.severity === 'warning' && d.file === name) || keptOut(d))
    .slice(0, 30)
    .map((d) => {
      if (keptOut(d)) return { severity: d.severity, kind: d.kind, message: `${d.path} is outside the project folder, and a snippet does not read it under the side bar’s own rules; leave it out or tell the user.` };
      const x = diagnosticOut(d);
      if (d.file === name) {
        delete x.file;
        if (d.line !== undefined) x.snippet_line = Math.max(1, d.line - offset);
        delete x.line;
      }
      return x;
    });
  const result: Record<string, unknown> = { status: outcome, meaning: statusWords(outcome), seconds: Math.round(performance.now() - t0) / 1000, pages, errors };
  if (pages === 0 || !session.pages.get(0)) return { content: [json({ ...result, note: 'Nothing was typeset.' })], isError: errors.length > 0 };
  const { pdf, pageInFile } = await session.pagePdf(0);
  const scale = ((args.dpi as number | undefined) ?? 150) / 72;
  const drawn = drawPdfPage(pdf, pageInFile, scale, MAX_PIXELS);
  const box = inkBox(drawn.img);
  if (!box) return { content: [json({ ...result, note: 'The snippet drew nothing on its page.' })], isError: errors.length > 0 };
  let img = crop(drawn.img, box, Math.round(4 * drawn.scale));
  let png = encodePng(img);
  for (let i = 0; png.length > MAX_PNG_BYTES && i < 3; i++) {
    const smaller = drawPdfPage(pdf, pageInFile, drawn.scale * 0.6 ** (i + 1), MAX_PIXELS);
    const b = inkBox(smaller.img);
    if (!b) break;
    img = crop(smaller.img, b, 4);
    png = encodePng(img);
  }
  if (pages > 1) result.note = `The snippet ran over ${pages} pages; the first is shown.`;
  result.pixels = [img.width, img.height];
  return { content: [{ type: 'image', data: Buffer.from(png).toString('base64'), mimeType: 'image/png' }, json(result)] };
}

const lastSnippet = new WeakMap<DocSession, string>();
