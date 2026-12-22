/**
 * Project → Extract Cited References… in main (docs/11 §5f; shared/bib-tools-api.ts): the window
 * gives the cited keys and the data files its document names; this reads those `.bib` files as
 * the bibliography panel does (main/assist/bib-service.ts: beside the main file, then the
 * project's folder, under the outside rule), makes the new file (shared/bib-extract.ts), asks
 * where to save it (the main file's folder, `refs-cited.bib`), and writes it. Never over one of
 * the files it was made from. The document is not changed.
 */

import { readFile, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { ipcMain } from 'electron';

import { bytesToText } from '../shared/bib-cited.ts';
import { extractCited, extractedName, type BibSource } from '../shared/bib-extract.ts';
import { BIB_TOOLS_INVOKE, EXTRACT_MAX_DATA, EXTRACT_MAX_KEYS, type ExtractReply, type ExtractRequest } from '../shared/bib-tools-api.ts';
import type { BibService } from './assist/bib-service.ts';
import { isWithin } from './paths.ts';
import { pickSave } from './prompt.ts';
import type { WindowManager, WindowRecord } from './windows.ts';

export interface BibToolsContext {
  windows: WindowManager;
  bibs: BibService;
  headless: boolean;
}

const isName = (s: unknown): s is string => typeof s === 'string' && s.length > 0 && s.length <= 4096 && !s.includes('\0');

/** The request, if it has the shape it should; null otherwise. */
export function validExtractRequest(raw: unknown): ExtractRequest | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (!isName(r.job) || /[/\\]/.test(r.job) || typeof r.all !== 'boolean') return null;
  if (!Array.isArray(r.data) || r.data.length > EXTRACT_MAX_DATA || !r.data.every(isName)) return null;
  if (!Array.isArray(r.keys) || r.keys.length > EXTRACT_MAX_KEYS || !r.keys.every(isName)) return null;
  return { job: r.job, data: r.data as string[], keys: r.keys as string[], all: r.all };
}

export function registerBibTools(ctx: BibToolsContext): void {
  ipcMain.handle(BIB_TOOLS_INVOKE.extract, async (event, raw: unknown) => {
    const record = ctx.windows.fromSender(event.sender, event.senderFrame?.url);
    if (!record) throw new Error('refused: the request did not come from a TeXforge window');
    if (!record.project) throw new Error('this window has no project');
    const request = validExtractRequest(raw);
    if (!request) throw new Error('refused: not a request for cited references');
    return extract(ctx, record, request);
  });
}

async function extract(ctx: BibToolsContext, record: WindowRecord, request: ExtractRequest): Promise<ExtractReply> {
  const p = record.project!;
  const bibContext = { root: p.root, main: p.main, outside: p.build.outside ?? 'any', covers: (f: string) => ctx.windows.outside.covers(p.root, f) };
  const sources: BibSource[] = [];
  const read = new Set<string>();
  const unread: Array<{ name: string; message: string }> = [];
  for (const raw of request.data) {
    const name = bytesToText(raw);
    const found = await ctx.bibs.resolve(bibContext, name);
    if ('status' in found) {
      unread.push({ name, message: found.message ?? found.status });
      continue;
    }
    if (read.has(found.path)) continue;
    read.add(found.path);
    try {
      sources.push({ name: /\.bib$/i.test(name) ? name : `${name}.bib`, text: (await readFile(found.path)).toString('latin1') });
    } catch (err) {
      unread.push({ name, message: err instanceof Error ? err.message : String(err) });
    }
  }
  if (sources.length === 0) {
    const message = request.data.length === 0 ? 'The document names no .bib file.' : 'None of the document’s .bib files could be read.';
    return { kind: 'refused', message, unread };
  }
  const mainName = p.main ? path.basename(p.main) : `${request.job}.tex`;
  const header = `The entries ${mainName} cites, taken from ${sources.map((s) => s.name).join(', ')} by TeXforge.`;
  const result = extractCited(sources, { keys: request.keys, all: request.all }, header);

  const folder = path.join(p.root, path.dirname(p.main ?? '.'));
  const to = await pickSave(ctx.headless, 'extract-bib', record.win, {
    title: 'Save Cited References',
    buttonLabel: 'Save',
    defaultPath: path.join(folder, extractedName(request.data.map(bytesToText), request.job)),
    filters: [{ name: 'BibTeX files', extensions: ['bib'] }],
  });
  if (!to) return { kind: 'cancelled' };
  const target = path.resolve(to);
  const targetReal = await realpath(target).catch(() => target);
  if (read.has(target) || read.has(targetReal)) return { kind: 'refused', message: `${path.basename(target)} is one of the files the references are taken from: choose another name.`, unread };
  await writeFile(target, Buffer.from(result.text, 'latin1'));
  const inProject = isWithin(p.root, target);
  return {
    kind: 'saved',
    file: inProject ? path.relative(p.root, target).split(path.sep).join('/') : target,
    inProject,
    entries: result.entries,
    strings: result.strings,
    preambles: result.preambles,
    missing: result.missing,
    linkedMissing: result.linkedMissing,
    unread,
    problems: result.problems,
  };
}
