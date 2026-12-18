/**
 * Shell escape that starts a program on this computer (docs/10 §6): only with the project's
 * native-programs grant, the one biber needs. Under `full` a command of the document's own runs
 * through /bin/sh; under `restricted` a program on TeX Live's list that TeXforge does not have
 * inside runs from TeX Live's bin directory. Without the grant the request is refused with a
 * diagnostic that asks for it (`needs: 'native-programs'`, which the application turns into its
 * Allow for This Project… notice). What a program writes goes into the overlay, not the folder.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { EngineName } from '@texforge/protocol';
import { REPO_ROOT } from '../../src/host/tree.ts';
import { LOG_ENGINE } from '../../src/session/logs.ts';
import { bundleDoc, openSession, pageText } from './session-driver.ts';
import type { Opened } from './session-driver.ts';

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-shell-escape-'));
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));
const cacheDir = path.join(scratch, 'cache');

const FULL = String.raw`\documentclass{article}
\usepackage{shellesc}
\begin{document}
\ShellEscape{echo Hello from the shell > out.txt}
\IfFileExists{out.txt}{\input{out.txt}}{No output.}
\end{document}
`;

const LISTED = String.raw`\documentclass{article}
\usepackage{shellesc}
\begin{document}
\ShellEscape{extractbb bars17.pdf}
\IfFileExists{bars17.xbb}{Bounding box made.}{No bounding box.}
\end{document}
`;

const texlive = fs.existsSync('/usr/local/texlive/2025/bin') || !!process.env.PATH?.split(':').some((d) => fs.existsSync(path.join(d, 'extractbb')));

let dirs = 0;
function project(files: Record<string, string | Uint8Array>): string {
  const dir = path.join(scratch, `p${++dirs}`);
  fs.mkdirSync(dir, { recursive: true });
  for (const [k, v] of Object.entries(files)) fs.writeFileSync(path.join(dir, k), v);
  return dir;
}

function text(o: Opened): string {
  const b = o.client.currentBundles()[0]!;
  if (b.output.kind !== 'pdf-objects') throw new Error('expected PDF objects');
  const doc = bundleDoc(b.output, o.shared);
  const t = pageText(doc, 0);
  doc.destroy();
  return t;
}

const asking = (o: Opened) => o.client.diagnostics.filter((d) => d.needs === 'native-programs');

describe.each<EngineName>(['pdflatex', 'lualatex'])('native shell escape with %s', (engine) => {
  it('full, with the grant: a command of the document runs through the shell; its file is in the overlay', { timeout: 600_000 }, async () => {
    const dir = project({ 'main.tex': FULL });
    const o = await openSession(dir, { cacheDir, engine, settings: { shellEscape: 'full', nativePrograms: true } });
    try {
      expect(o.client.phase).toBe('settled');
      expect(text(o)).toContain('Hello from the shell');
      expect(asking(o)).toEqual([]);
      expect(fs.readdirSync(dir)).toEqual(['main.tex']);
    } finally {
      o.session.dispose();
    }
  });

  it('full, without the grant: refused, with a diagnostic that asks for it', { timeout: 600_000 }, async () => {
    const dir = project({ 'main.tex': FULL });
    const o = await openSession(dir, { cacheDir, engine, settings: { shellEscape: 'full', nativePrograms: false } });
    try {
      expect(o.client.phase).toBe('settled');
      expect(text(o)).toContain('No output.');
      expect(asking(o).length).toBe(1);
      expect(asking(o)[0]!.message).toMatch(/echo/);
    } finally {
      o.session.dispose();
    }
  });

  it.skipIf(!texlive)('restricted: a listed program runs from TeX Live with the grant, and asks for it without', { timeout: 600_000 }, async () => {
    const pdf = fs.readFileSync(path.join(REPO_ROOT, 'corpus/pdf-figures/figures/bars17.pdf'));
    const granted = project({ 'main.tex': LISTED, 'bars17.pdf': pdf });
    const a = await openSession(granted, { cacheDir, engine, settings: { shellEscape: 'restricted', nativePrograms: true } });
    try {
      expect(a.client.phase).toBe('settled');
      expect(text(a)).toContain('Bounding box made.');
      expect(asking(a)).toEqual([]);
      expect(fs.readdirSync(granted).sort()).toEqual(['bars17.pdf', 'main.tex']);
    } finally {
      a.session.dispose();
    }
    const refused = project({ 'main.tex': LISTED, 'bars17.pdf': pdf });
    const b = await openSession(refused, { cacheDir, engine, settings: { shellEscape: 'restricted', nativePrograms: false } });
    try {
      expect(b.client.phase).toBe('settled');
      expect(text(b)).toContain('No bounding box.');
      expect(asking(b).length).toBe(1);
      expect(asking(b)[0]!.message).toMatch(/extractbb/);
    } finally {
      b.session.dispose();
    }
  });

  it('restricted: a command off TeX Live’s list is refused by the engine itself, said in the log, with no request for the grant', { timeout: 600_000 }, async () => {
    const dir = project({ 'main.tex': FULL });
    const o = await openSession(dir, { cacheDir, engine, settings: { shellEscape: 'restricted', nativePrograms: true } });
    try {
      expect(o.client.phase).toBe('settled');
      expect(text(o)).toContain('No output.');
      expect(asking(o)).toEqual([]);
      const n = o.messages.length;
      o.session.receive({ type: 'resource', objects: [LOG_ENGINE] });
      const r = o.messages.slice(n).find((m) => m.type === 'resources');
      const log = r && r.type === 'resources' ? new TextDecoder().decode(r.objects.find((x) => x.num === LOG_ENGINE)?.bytes ?? new Uint8Array(0)) : '';
      // pdfTeX: "...disabled (restricted)."; LuaTeX: "...(Command execution disabled via shell_escape='p')."
      expect(log).toMatch(engine === 'pdflatex'
        ? /runsystem\(echo Hello from the shell > out\.txt\)\.\.\.disabled \(restricted\)\./
        : /runsystem\(echo Hello from the shell > out\.txt\)\.\.\.\(Command execution disabled via shell_escape='p'\)\./);
      expect(fs.readdirSync(dir)).toEqual(['main.tex']);
    } finally {
      o.session.dispose();
    }
  });
});
