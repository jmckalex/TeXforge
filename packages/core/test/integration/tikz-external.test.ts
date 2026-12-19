/**
 * TikZ externalisation (docs/19): figures made by jobs of TeXforge's own engine, answered through
 * shell escape, kept exact under rollback.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { EngineName } from '@texforge/protocol';
import { openSession } from './session-driver.ts';
import { DOC, NAMES } from './tikz-doc.ts';
import type { Opened } from './session-driver.ts';

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-tikz-external-'));
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));
const cacheDir = path.join(scratch, 'cache');


let dirs = 0;
function project(files: Record<string, string | Uint8Array>, folders: string[] = ['figures']): string {
  const dir = path.join(scratch, `p${++dirs}`);
  fs.mkdirSync(dir, { recursive: true });
  for (const f of folders) fs.mkdirSync(path.join(dir, f), { recursive: true });
  for (const [k, v] of Object.entries(files)) fs.writeFileSync(path.join(dir, k), v);
  return dir;
}

function gen(o: Opened): Map<string, Uint8Array> {
  const h = (o.session as unknown as { host: { vfs: { generation: { entries(): Iterable<[string, { bytes: Uint8Array }]> } } } }).host;
  const out = new Map<string, Uint8Array>();
  for (const [p, c] of h.vfs.generation.entries()) out.set(p, c.bytes);
  return out;
}

const errors = (o: Opened) => o.client.diagnostics.filter((d) => d.severity === 'error');

/** How many included PDF pages (form XObjects) the pages delivered show: one per figure. */
function forms(o: Opened): number {
  const dec = new TextDecoder('latin1');
  const objects = [...o.shared.values()];
  for (const b of o.client.currentBundles()) if (b.output.kind === 'pdf-objects') objects.push(...b.output.own);
  return objects.filter((x) => /\/Subtype\s*\/Form/.test(dec.decode(x.bytes.subarray(0, 2000)))).length;
}

const wait = { figureMode: 'wait' as const };
const restricted = { shellEscape: 'restricted' as const };

describe.each<EngineName>(['pdflatex', 'lualatex', 'xelatex'])('TikZ figures with %s', (engine) => {
  it('wait mode: each picture made once, included, in the generation; edits make only what changed', { timeout: 600_000 }, async () => {
    const dir = project({ 'main.tex': DOC });
    const o = await openSession(dir, { cacheDir, engine, settings: restricted, options: wait });
    try {
      expect(o.client.phase).toBe('settled');
      expect(errors(o)).toEqual([]);
      expect(o.session.figures!.jobsRun).toBe(4);
      expect(forms(o)).toBe(NAMES.length);
      // Each job's instance goes when the job ends.
      expect(o.session.figures!.instanceBytes).toBe(0);
      const g = gen(o);
      for (const n of NAMES) for (const x of ['pdf', 'md5', 'dpth']) expect(g.has(`/p/${n}.${x}`), `${n}.${x}`).toBe(true);
      // Nothing written into the folder without BuildSettings.figures = 'write'.
      expect(fs.readdirSync(path.join(dir, 'figures'))).toEqual([]);

      // Text elsewhere, and the preamble: no job.
      const t = o.text('main.tex');
      o.edit('main.tex', t.indexOf('Before the'), t.indexOf('Before the') + 6, 'Ahead of');
      await o.quiet();
      o.edit('main.tex', t.indexOf('\\begin{document}'), t.indexOf('\\begin{document}'), '\\usepackage{amsmath}\n');
      await o.quiet();
      expect(o.client.phase).toBe('settled');
      expect(o.session.figures!.jobsRun).toBe(4);
      expect(errors(o)).toEqual([]);

      // One picture: one job.
      const u = o.text('main.tex');
      const at = u.indexOf('circle (1cm)');
      o.edit('main.tex', at + 8, at + 11, '1.5cm');
      await o.quiet();
      expect(o.client.phase).toBe('settled');
      expect(o.session.figures!.jobsRun).toBe(5);
      expect(errors(o)).toEqual([]);
      expect(forms(o)).toBe(NAMES.length);
    } finally {
      o.session.dispose();
    }
  });

  it('background mode: pictures in place while their figures are made, then the figures', { timeout: 600_000 }, async () => {
    const dir = project({ 'main.tex': DOC });
    const o = await openSession(dir, { cacheDir, engine, settings: restricted });
    try {
      expect(o.client.phase).toBe('settled');
      expect(errors(o)).toEqual([]);
      expect(o.session.figures!.jobsRun).toBe(4);
      expect(forms(o)).toBe(NAMES.length);
      expect(o.messages.some((m) => m.type === 'status' && /Making TikZ figures/.test(m.detail ?? ''))).toBe(true);
      // No page was sent before the figures with TikZ's error about them.
      const said = o.messages.filter((m) => m.type === 'diagnostics').flatMap((m) => (m.type === 'diagnostics' ? m.items : []));
      expect(said.filter((d) => /usable output file/.test(d.message))).toEqual([]);
    } finally {
      o.session.dispose();
    }
  });

  it('an error in a picture: no figure, the figure run\'s error said', { timeout: 600_000 }, async () => {
    const bad = DOC.replace('\\fill[blue, opacity=0.5] (0,0) rectangle (2,1);', '\\fill[blue] (0,0) rectangle (2,1) \\nosuchmacro;');
    const dir = project({ 'main.tex': bad });
    const o = await openSession(dir, { cacheDir, engine, settings: restricted, options: wait });
    try {
      expect(o.client.phase).toBe('settled');
      const g = gen(o);
      expect(g.has('/p/figures/main-figure1.pdf')).toBe(false);
      // The other figures' runs leave that picture out (pgf's `optimize`): they are made.
      expect(g.has('/p/figures/circle.pdf')).toBe(true);
      const said = errors(o).map((d) => d.message);
      expect(said.some((m) => /TikZ figure figures\/main-figure1 was not made: Undefined control sequence/.test(m)), said.join('\n')).toBe(true);
    } finally {
      o.session.dispose();
    }
  });

  // Found by the master oracle (regressions/tikz-external-figure-error-version.json): a failed
  // result used again once the same text is back is told with the file's version now, as a clean
  // run tells it; and it is the error of the job that answered, not of the last job for the name.
  it("a figure run's error, the same text typed again: told at the file's version now, from the job that answered", { timeout: 600_000 }, async () => {
    const bad = DOC.replace('\\fill[blue, opacity=0.5] (0,0) rectangle (2,1);', '\\fill[blue] (0,0) rectangle (2,1) \\nosuchmacro;');
    const line = bad.slice(0, bad.indexOf('\\nosuchmacro')).split('\n').length;
    const dir = project({ 'main.tex': bad });
    const o = await openSession(dir, { cacheDir, engine, settings: restricted, options: wait });
    const told = () => errors(o).find((d) => /TikZ figure figures\/main-figure1 was not made/.test(d.message));
    try {
      const at = bad.indexOf('Before the');
      o.edit('main.tex', at, at, 'x');
      await o.quiet();
      o.edit('main.tex', at, at + 1, '');
      await o.quiet();
      expect(told(), errors(o).map((d) => d.message).join('\n')).toMatchObject({ file: 'main.tex', line, version: 2 });
      // The picture broken otherwise (another error; no figure is ever made, so TikZ has no older
      // one to include), then as it was: the error told is the one of the job whose result
      // answered, not the last job's for that figure.
      const m = o.text('main.tex').indexOf('\\nosuchmacro');
      const other = '\\begin{nosuchenv}\\end{nosuchenv}';
      o.edit('main.tex', m, m + '\\nosuchmacro'.length, other);
      await o.quiet();
      expect(told()?.message, errors(o).map((d) => d.message).join('\n')).toMatch(/was not made: Package tikz Error: Giving up on this path/);
      o.edit('main.tex', m, m + other.length, '\\nosuchmacro');
      await o.quiet();
      expect(told(), errors(o).map((d) => d.message).join('\n')).toMatchObject({ message: expect.stringMatching(/was not made: Undefined control sequence/), line, version: 4 });
    } finally {
      o.session.dispose();
    }
  });
});

describe('TikZ figures saved into the project folder', () => {
  const writing = { shellEscape: 'restricted' as const, figures: 'write' as const };
  const files = (d: string) => fs.readdirSync(path.join(d, 'figures')).sort();
  const all = NAMES.flatMap((n) => ['dpth', 'md5', 'pdf'].map((x) => `${n.slice(8)}.${x}`)).sort();

  it('written at the settled state; a reopened project makes none again', { timeout: 600_000 }, async () => {
    const dir = project({ 'main.tex': DOC });
    const a = await openSession(dir, { cacheDir, settings: writing, options: wait });
    let pages: number;
    try {
      expect(a.client.phase).toBe('settled');
      expect(files(dir)).toEqual(all);
      expect(fs.readdirSync(dir).sort()).toEqual(['figures', 'main.tex']);
      pages = forms(a);
    } finally {
      a.session.dispose();
    }
    const b = await openSession(dir, { cacheDir, settings: writing, options: wait });
    try {
      expect(b.client.phase).toBe('settled');
      expect(b.session.figures!.jobsRun).toBe(0);
      expect(forms(b)).toBe(pages);
      expect(errors(b)).toEqual([]);
    } finally {
      b.session.dispose();
    }
  });

  it("a figure file TeXforge did not make is not replaced: one warning naming it; deleted, it is saved", { timeout: 600_000 }, async () => {
    const dir = project({ 'main.tex': DOC, 'figures/circle.pdf': 'a figure from elsewhere', 'figures/circle.md5': 'not this picture' });
    const o = await openSession(dir, { cacheDir, settings: writing, options: wait });
    try {
      expect(o.client.phase).toBe('settled');
      expect(o.session.figures!.jobsRun).toBe(4);
      expect(fs.readFileSync(path.join(dir, 'figures/circle.pdf'), 'latin1')).toBe('a figure from elsewhere');
      const warned = o.client.diagnostics.filter((d) => /not saved/.test(d.message));
      expect(warned.map((d) => d.message)).toEqual(['TikZ figure files figures/circle.pdf and figures/circle.md5 not saved: TeXforge did not make the files already there']);
      expect(forms(o)).toBe(NAMES.length);
      // Said once: an edit elsewhere settles again without a second warning.
      const t = o.text('main.tex');
      o.edit('main.tex', t.indexOf('Before the'), t.indexOf('Before the') + 6, 'Ahead of');
      await o.quiet();
      expect(o.messages.filter((m) => m.type === 'diagnostics' && m.items.some((d) => /circle\.pdf and/.test(d.message))).length).toBeGreaterThan(0);
      // Deleted (the application tells the session): saved, and the warning goes.
      fs.rmSync(path.join(dir, 'figures/circle.pdf'));
      fs.rmSync(path.join(dir, 'figures/circle.md5'));
      o.session.receive({ type: 'files', changes: [{ file: 'figures/circle.pdf', version: 1, deleted: true }, { file: 'figures/circle.md5', version: 1, deleted: true }] });
      await o.quiet();
      expect(o.client.phase).toBe('settled');
      // Made again: the text it read has changed since (whole files, docs/19 §5.2).
      expect(o.session.figures!.jobsRun).toBe(5);
      expect(files(dir)).toEqual(all);
      expect(o.client.diagnostics.filter((d) => /not saved/.test(d.message))).toEqual([]);
    } finally {
      o.session.dispose();
    }
  });

  it('told of changes on disk (`disk`): its own files change nothing; a figure deleted is made and saved again', { timeout: 600_000 }, async () => {
    const dir = project({ 'main.tex': DOC });
    const o = await openSession(dir, { cacheDir, settings: writing, options: wait });
    try {
      expect(o.client.phase).toBe('settled');
      expect(files(dir)).toEqual(all);
      const circle = fs.readFileSync(path.join(dir, 'figures/circle.pdf'));
      const batches = o.session.conductor!.counts.batches;
      // The watcher sees the writer's own files: they hold the generation's bytes.
      const mark = o.messages.length;
      expect(o.session.diskChanged(all.map((f) => `figures/${f}`))).toBe(0);
      await o.quiet();
      expect(o.messages.length).toBe(mark);
      expect(o.session.conductor!.counts.batches).toBe(batches);
      // Deleted by hand: the figure leaves the generation, is made again (its job's answer, the
      // picture being the same) and saved (docs/19 §6.5).
      fs.rmSync(path.join(dir, 'figures/circle.pdf'));
      expect(o.session.diskChanged(['figures/circle.pdf'])).toBe(1);
      o.client.sentChange();
      await o.quiet();
      expect(o.client.phase).toBe('settled');
      expect(o.session.conductor!.counts.batches).toBe(batches + 1);
      expect(files(dir)).toEqual(all);
      expect(fs.readFileSync(path.join(dir, 'figures/circle.pdf')).equals(circle)).toBe(true);
      expect(forms(o)).toBe(NAMES.length);
      expect(errors(o)).toEqual([]);
    } finally {
      o.session.dispose();
    }
  });

  it('memory: nothing written', { timeout: 600_000 }, async () => {
    const dir = project({ 'main.tex': DOC });
    const o = await openSession(dir, { cacheDir, settings: { shellEscape: 'restricted', figures: 'memory' }, options: wait });
    try {
      expect(o.client.phase).toBe('settled');
      expect(files(dir)).toEqual([]);
    } finally {
      o.session.dispose();
    }
  });
});

describe('TikZ figures in an export', () => {
  it("an export asks for no figure the session has made; one it asks for is the session's", { timeout: 600_000 }, async () => {
    const dir = project({ 'main.tex': DOC });
    const o = await openSession(dir, { cacheDir, settings: restricted });
    try {
      expect(o.session.figures!.jobsRun).toBe(4);
      const a = await o.request({ type: 'export', to: path.join(scratch, `a${dirs}.pdf`), engine: 'wasm', id: 1 }, 'export', 1);
      expect(a.ok).toBe(true);
      expect(o.session.figures!.jobsRun).toBe(4);
      // A picture changed, and the export asked for at once: one job, the export waits for it.
      const t = o.text('main.tex');
      const at = t.indexOf('circle (1cm)');
      o.edit('main.tex', at + 8, at + 11, '2cm');
      const b = await o.request({ type: 'export', to: path.join(scratch, `b${dirs}.pdf`), engine: 'wasm', id: 2 }, 'export', 2);
      expect(b.ok, JSON.stringify(b.diagnostics)).toBe(true);
      if (b.ok) expect(b.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
      await o.quiet();
      expect(o.session.figures!.jobsRun).toBe(5);
    } finally {
      o.session.dispose();
    }
  });
});

describe('TikZ figures without shell escape', () => {
  it('off: no job, the pictures in place, TikZ\'s error', { timeout: 600_000 }, async () => {
    const dir = project({ 'main.tex': DOC });
    const o = await openSession(dir, { cacheDir, settings: { shellEscape: 'off' }, options: wait });
    try {
      expect(o.client.phase).toBe('settled');
      expect(o.session.figures).toBeNull();
      expect(forms(o)).toBe(0);
      const tikz = errors(o).filter((d) => /usable output file/.test(d.message));
      expect(tikz.length).toBeGreaterThan(0);
      expect(tikz[0]!.help).toMatch(/TeXforge makes TikZ's figures itself when shell escape is "restricted"/);
    } finally {
      o.session.dispose();
    }
  });
});
