/**
 * Code listings (docs/17): minted, whose `latexminted` TeXforge answers in-process under
 * restricted shell escape (docs/10 §6), and listings, which needs none. The pages settle with no
 * error, the code is on them in Pygments' colours, and an edit inside a listing is highlighted
 * again. With pdfTeX and LuaTeX: each reaches the runner by its own path (\write18 through
 * runsystem(), \ShellEscape through os.execute).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as mupdf from 'mupdf';
import { afterAll, describe, expect, it } from 'vitest';
import type { EngineName } from '@texforge/protocol';
import { bundleDoc, openSession, pageText } from './session-driver.ts';
import type { Opened } from './session-driver.ts';

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-listings-'));
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));
const cacheDir = path.join(scratch, 'cache');

const MINTED = String.raw`\documentclass{article}
\usepackage{minted}
\begin{document}
\begin{minted}{python}
def greet(name):
    return "hello " + name
\end{minted}
Inline: \mintinline{c}{int main(void);} and
\inputminted{python}{code.py}
\end{document}
`;

const LISTINGS = String.raw`\documentclass{article}
\usepackage{xcolor}
\usepackage{listings}
\lstset{keywordstyle=\color{blue}, stringstyle=\color{red}}
\begin{document}
\begin{lstlisting}[language=Python]
def greet(name):
    return "hello " + name
\end{lstlisting}
\end{document}
`;

let dirs = 0;
function project(files: Record<string, string>): string {
  const dir = path.join(scratch, `p${++dirs}`);
  fs.mkdirSync(dir, { recursive: true });
  for (const [k, v] of Object.entries(files)) fs.writeFileSync(path.join(dir, k), v);
  return dir;
}

/** The text drawn on page 1, run by run, with its fill colour (DeviceRGB, two decimals). */
function coloured(o: Opened): Array<{ text: string; rgb: string }> {
  const bundles = o.client.currentBundles();
  const b = bundles[0]!;
  if (b.output.kind !== 'pdf-objects') throw new Error('expected PDF objects');
  const doc = bundleDoc(b.output, o.shared);
  const runs: Array<{ text: string; rgb: string }> = [];
  const page = doc.loadPage(0);
  const device = new mupdf.Device({
    fillText(text, _ctm, _cs, color) {
      let s = '';
      text.walk({ showGlyph: (_f, _m, _g, u) => (s += u > 0 ? String.fromCodePoint(u) : '') });
      runs.push({ text: s, rgb: color.map((c) => c.toFixed(2)).join(' ') });
    },
  });
  page.run(device, mupdf.Matrix.identity);
  device.close();
  page.destroy();
  doc.destroy();
  return runs;
}

function colourOf(runs: Array<{ text: string; rgb: string }>, word: string): string | undefined {
  return runs.find((r) => r.text.includes(word))?.rgb;
}

function errors(o: Opened): string[] {
  return o.client.diagnostics.filter((d) => d.severity === 'error').map((d) => d.message);
}

function text(o: Opened): string {
  const b = o.client.currentBundles()[0]!;
  if (b.output.kind !== 'pdf-objects') throw new Error('expected PDF objects');
  const doc = bundleDoc(b.output, o.shared);
  const t = pageText(doc, 0);
  doc.destroy();
  return t;
}

describe.each<EngineName>(['pdflatex', 'lualatex'])('code listings with %s', (engine) => {
  it('minted: highlighted in-process under restricted shell escape, and again after an edit', { timeout: 600_000 }, async () => {
    const dir = project({ 'main.tex': MINTED, 'code.py': 'class Point:\n    pass\n' });
    const o = await openSession(dir, { cacheDir, engine, settings: { shellEscape: 'restricted' } });
    try {
      expect(o.client.phase).toBe('settled');
      expect(errors(o)).toEqual([]);
      const runs = coloured(o);
      // Pygments' default style: keywords #008000, function and class names #0000FF, strings #BA2121.
      expect(colourOf(runs, 'def')).toBe('0.00 0.50 0.00');
      expect(colourOf(runs, 'greet')).toBe('0.00 0.00 1.00');
      expect(colourOf(runs, 'hello')).toBe('0.73 0.13 0.13');
      expect(colourOf(runs, 'Point')).toBe('0.00 0.00 1.00');
      expect(text(o)).toContain('main');
      // Nothing written into the project folder: minted's files are in the overlay.
      expect(fs.readdirSync(dir).sort()).toEqual(['code.py', 'main.tex']);

      // An edit inside the listing: the new code, highlighted.
      const at = o.text('main.tex').indexOf('greet(name)');
      o.edit('main.tex', at, at + 'greet'.length, 'welcome');
      await o.quiet();
      expect(o.client.phase).toBe('settled');
      expect(errors(o)).toEqual([]);
      const again = coloured(o);
      expect(colourOf(again, 'welcome')).toBe('0.00 0.00 1.00');
      expect(again.some((r) => r.text.includes('greet'))).toBe(false);
    } finally {
      o.session.dispose();
    }
  });

  it('minted with shell escape off: minted says why, and typesets the code plain', { timeout: 600_000 }, async () => {
    const dir = project({ 'main.tex': MINTED, 'code.py': 'pass\n' });
    const o = await openSession(dir, { cacheDir, engine, settings: { shellEscape: 'off' } });
    try {
      expect(o.client.phase).toBe('settled');
      expect(errors(o).some((m) => /minted executable is unavailable or disabled/.test(m))).toBe(true);
      expect(text(o)).toContain('greet');
    } finally {
      o.session.dispose();
    }
  });

  it('listings: typeset with its own colours, no shell escape needed', { timeout: 600_000 }, async () => {
    const dir = project({ 'main.tex': LISTINGS });
    const o = await openSession(dir, { cacheDir, engine, settings: { shellEscape: 'off' } });
    try {
      expect(o.client.phase).toBe('settled');
      expect(errors(o)).toEqual([]);
      const runs = coloured(o);
      expect(colourOf(runs, 'def')).toBe('0.00 0.00 1.00');
      expect(colourOf(runs, 'hello')).toBe('1.00 0.00 0.00');
    } finally {
      o.session.dispose();
    }
  });
});
