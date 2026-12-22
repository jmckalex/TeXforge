/**
 * Formatted text pasted as LaTeX typesets (editor src/assist/paste-rich.ts, docs/09 §7): every
 * clipboard fixture of the editor's tests (Word for the Mac and for Windows, Google Docs, TextEdit,
 * Word's RTF through Cocoa, LibreOffice, a web page) pasted into one document loading hyperref, as
 * the editor pastes it (hard wrap's fill, booktabs added by the paste itself). The document settles
 * under pdfLaTeX with no error, and each source's text is on the page as it was written.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { history } from '@codemirror/commands';
import { EditorState } from '@codemirror/state';
import { afterAll, describe, expect, it } from 'vitest';
import { bundleDoc, openSession, pageText } from './session-driver.ts';
import { editorExtensions } from '../../../editor/src/setup.ts';
import { richPaste } from '../../../editor/src/assist/paste-rich.ts';
import { readRich } from '../../../editor/src/assist/rich-read.ts';
import { RICH_SOURCES } from '../../../editor/test/assist/rich-fixtures.ts';

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-paste-rich-'));
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));
const cacheDir = path.join(scratch, 'cache');

const NO_COMPLETION = { labels: () => [], citations: () => [], files: () => [], current: () => null };

/** `doc` with the clipboard's `html` pasted on an empty line at `at`, as the editor pastes it. */
function pasted(doc: string, at: number, html: string): string {
  const state = EditorState.create({
    doc,
    selection: { anchor: at },
    extensions: [editorExtensions({ wrap: { mode: 'fill', column: 80 }, keymap: 'default', fontSize: 13, completion: NO_COMPLETION }), history()],
  });
  const p = richPaste(state, readRich(html), { plain: '' });
  if ('none' in p) throw new Error(p.none);
  return p.tr.state.doc.toString();
}

describe('formatted text pasted as LaTeX', () => {
  it('typesets under pdfLaTeX with hyperref and booktabs, with no error, the text as it was written', { timeout: 600_000 }, async () => {
    let doc = '\\documentclass{article}\n\\usepackage{hyperref}\n\\begin{document}\n\\section{Pasted}\n\n\\end{document}\n';
    for (const s of RICH_SOURCES) {
      // an empty line before \end{document}, a page of its own for each source
      doc = doc.replace('\\end{document}', `\\clearpage\n% ${s.name}\n\n\\end{document}`);
      doc = pasted(doc, doc.indexOf('\n\\end{document}'), s.html);
    }
    expect(doc).toContain('\\usepackage{hyperref}\n\\usepackage{booktabs}\n\\begin{document}');
    expect(doc.match(/\\begin\{table\}/g)).toHaveLength(4);
    expect(doc.match(/\\label\{tab:\d\}/g)).toEqual(['\\label{tab:1}', '\\label{tab:2}', '\\label{tab:3}', '\\label{tab:4}']);

    const dir = path.join(scratch, 'p');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'main.tex'), doc);
    const o = await openSession(dir, { cacheDir, engine: 'pdflatex' });
    try {
      expect(o.client.phase).toBe('settled');
      expect(o.client.diagnostics.filter((d) => d.severity === 'error').map((d) => d.message)).toEqual([]);
      let text = '';
      for (const b of o.client.currentBundles()) {
        if (b.output.kind !== 'pdf-objects') throw new Error('expected PDF objects');
        const d = bundleDoc(b.output, o.shared);
        text += pageText(d, 0) + '\n';
        d.destroy();
      }
      // one line: words hyphenated at a line's end joined again
      const flat = text.replace(/(\p{L})-\s+(\p{L})/gu, '$1$2').replace(/\s+/g, ' ');
      for (const s of RICH_SOURCES) for (const shown of s.shows) expect(flat, `${s.name}: ${shown}`).toContain(shown);
      // the characters come out as themselves: quotes, dashes, the ellipsis, the escaped specials
      expect(flat).toContain('The “Draft” paper’s claim — that conventions are arbitrary – needs strong support');
      expect(flat).toContain('Costs 5% & $10 #1');
    } finally {
      o.session.dispose();
    }
  });
});
