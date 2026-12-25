// tf picture report <file>: how the TikZ picture editor would read each picture of a file (docs/22
// §1, §8 stage 1): per picture, how many items are editable or shown, and why; per tikz-cd diagram
// (docs/24 stage C1), its grid, cells and arrows, which arrows are editable and why the rest are shown. Each picture is
// typeset by itself in a session of its own, the job given the capture macros (packages/tikz), and
// the session is stepped only until the capture is closed. The project folder is read, never written:
// the job's main file, the file with the marked picture and the macro file are patches over it, and
// the session's cache goes to a temporary folder.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { SessionMessage } from '@texforge/protocol';
import { Session, vfs } from '@texforge/core';
import {
  CAPTURE_MACROS, captureClosed, captureFile, diagramPlace, foundBlock, formatReport, markPicture, matchAxes, matchDiagram, matchPicture, parsePicture, picturesIn,
  prelude, readCapture, readDiagram, reportDiagram, reportPicture,
} from '@texforge/tikz';
import type { PictureReport } from '@texforge/tikz';
import { parseArgs, projectEngine, resourcesOf } from './args.ts';

const USAGE =
  'usage: tf picture report <file> [--main <main.tex>] [--root dir] [--engine pdflatex|lualatex|xelatex] [--items] [--json] [--resources dir]\n' +
  '  <file>: the file with the pictures; --main: the document that typesets it (default the file itself)\n' +
  '  --items: each item (a diagram: each cell and arrow), its line and why it is shown; --json: the reports as JSON\n' +
  '  The project folder is only read. Pictures inside a definition are reported as blocks.';

/** The project folder with some files replaced (the job's text), read through NodeDisk. */
class PatchedDisk implements vfs.DiskSource {
  readonly #base: vfs.NodeDisk;
  readonly #patches: Map<string, Uint8Array>;
  constructor(root: string, patches: Map<string, Uint8Array>) {
    this.#base = new vfs.NodeDisk(root);
    this.#patches = patches;
  }
  stat(rel: string): vfs.DiskStat | null {
    const p = this.#patches.get(rel);
    return p ? { kind: 'file', size: p.length, mtime: 0 } : this.#base.stat(rel);
  }
  read(rel: string): Uint8Array | null {
    return this.#patches.get(rel) ?? this.#base.read(rel);
  }
  list(rel: string): string[] | null {
    const l = this.#base.list(rel);
    const extra = [...this.#patches.keys()].filter((k) => (rel === '' ? !k.includes('/') : k.startsWith(`${rel}/`) && !k.slice(rel.length + 1).includes('/')));
    if (!l && !extra.length) return null;
    return [...new Set([...(l ?? []), ...extra.map((k) => k.slice(k.lastIndexOf('/') + 1))])];
  }
  failure(rel: string): string | null {
    return this.#patches.has(rel) ? null : (this.#base.failure?.(rel) ?? null);
  }
}

/** A file's text and how to write it back (UTF-8 when it is, else Latin-1, byte for byte). */
function readText(file: string): { text: string; encode: (s: string) => Uint8Array } {
  const bytes = fs.readFileSync(file);
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes), encode: (s) => new TextEncoder().encode(s) };
  } catch {
    return { text: bytes.toString('latin1'), encode: (s) => new Uint8Array(Buffer.from(s, 'latin1')) };
  }
}

export interface PictureReportOptions {
  file: string;
  main: string;
  root: string;
  engine: ReturnType<typeof projectEngine>;
  resources: ReturnType<typeof resourcesOf>;
  /** Stop a picture's session after this long (ms). */
  timeout?: number;
}

/** The reports of every picture of `file`. */
export async function reportPictures(o: PictureReportOptions): Promise<PictureReport[]> {
  const macrosAt = o.resources.tikzDir ? path.join(o.resources.tikzDir, CAPTURE_MACROS) : null;
  if (!macrosAt || !fs.existsSync(macrosAt)) throw new Error(`the capture macros are not in the resources (${macrosAt ?? 'no tikz folder'})`);
  const macros = new Uint8Array(fs.readFileSync(macrosAt));
  const rel = (f: string): string => path.relative(o.root, f).split(path.sep).join('/');
  const src = readText(o.file);
  const main = o.file === o.main ? src : readText(o.main);
  const job = path.basename(o.main).replace(/\.[^.]*$/, '');
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-picture-'));
  const reports: PictureReport[] = [];
  try {
    for (const [i, f] of picturesIn(src.text).entries()) {
      const text = src.text.slice(f.from, f.to);
      const block = foundBlock(f, { inline: true, diagram: true });
      const diagram = f.kind === 'diagram';
      const place = diagram ? diagramPlace(src.text, f.from) : undefined;
      if (block) {
        reports.push(diagram ? reportDiagram(i + 1, f, text, null, { blockWhy: block, place }) : reportPicture(i + 1, f, text, null, block));
        continue;
      }
      const pic = parsePicture(text);
      const marked = markPicture(pic);
      const withPicture = src.text.slice(0, f.from) + marked.text + src.text.slice(f.to);
      const patches = new Map<string, Uint8Array>([[CAPTURE_MACROS, macros]]);
      if (o.file === o.main) patches.set(rel(o.main), src.encode(prelude() + withPicture));
      else {
        patches.set(rel(o.main), main.encode(prelude() + main.text));
        patches.set(rel(o.file), src.encode(withPicture));
      }
      const capture = await captureOf(o, patches, job, cacheDir);
      if (!capture) {
        const why = { code: 'incomplete', text: 'the run did not reach the picture (an error before it, or the file is not typeset by the main file)' } as const;
        reports.push(diagram ? reportDiagram(i + 1, f, text, null, { blockWhy: why, place }) : reportPicture(i + 1, f, text, null, why));
        continue;
      }
      // a diagram is marked with \tfthis alone (markPicture adds no marks inside one: docs/24 §2.2)
      if (diagram) reports.push(reportDiagram(i + 1, f, text, matchDiagram(readDiagram(text), readCapture(capture)), { place }));
      else reports.push(reportPicture(i + 1, f, text, matchPicture(pic, marked, readCapture(capture)), undefined, matchAxes(pic, marked, capture)));
    }
  } finally {
    fs.rmSync(cacheDir, { recursive: true, force: true });
  }
  return reports;
}

/** Step a session of the job until the capture is closed (or the run ends): the capture's bytes. */
async function captureOf(o: PictureReportOptions, patches: Map<string, Uint8Array>, job: string, cacheDir: string): Promise<Uint8Array | null> {
  const session = new Session({ emit: (_m: SessionMessage) => {}, cacheDir }, { resources: o.resources, autoRun: false, project: (root) => new PatchedDisk(root, patches) });
  const deadline = Date.now() + (o.timeout ?? 600_000);
  const at = `/p/${captureFile(job)}`;
  const capture = (): Uint8Array | null => session.host?.vfs.overlayFile(at) ?? null;
  try {
    session.receive({ type: 'open', root: o.root, main: path.relative(o.root, o.main).split(path.sep).join('/'), engine: o.engine, settings: { shellEscape: 'off', bibliography: 'none', date: 'today' } });
    for (let k = 0; Date.now() < deadline; k++) {
      if (k % 50 === 49) await new Promise((r) => setImmediate(r));
      const s = await session.step();
      const c = capture();
      if (c && captureClosed(c)) return c;
      if (s.busy) continue;
      if (s.wakeAt !== undefined) {
        await new Promise((r) => setTimeout(r, Math.max(0, s.wakeAt! - session.clock.now())));
        continue;
      }
      return c;
    }
    return capture();
  } finally {
    session.dispose();
  }
}

export async function picture(argv: string[]): Promise<number> {
  const [sub, ...rest] = argv;
  const a = parseArgs(rest, ['items', 'json']);
  const target = a.positional[0];
  if (sub !== 'report' || !target) {
    console.error(USAGE);
    return 2;
  }
  const file = path.resolve(target);
  const mainFile = path.resolve(a.str('main', file));
  const root = path.resolve(a.str('root', path.dirname(mainFile)));
  if (path.relative(root, file).startsWith('..') || path.relative(root, mainFile).startsWith('..')) {
    console.error(`tf picture report: ${target} and the main file must be inside the project folder ${root}`);
    return 2;
  }
  const reports = await reportPictures({ file, main: mainFile, root, engine: projectEngine(a, root, mainFile), resources: resourcesOf(a) });
  if (a.has('json')) console.log(JSON.stringify(reports, null, 2));
  else {
    console.log(`${path.relative(process.cwd(), file) || file}`);
    console.log(formatReport(reports, { items: a.has('items') }));
  }
  return 0;
}
