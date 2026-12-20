/**
 * Tables pasted from a spreadsheet typeset (editor src/assist/paste-table.ts, docs/09 §7): every
 * clipboard fixture of the editor's tests (Excel, Excel with merged cells, Google Sheets, Numbers,
 * LibreOffice, a web page's table, tab-separated text, text full of LaTeX's special characters)
 * pasted into one document as the editor pastes it, booktabs and multirow added to the preamble by
 * the paste itself, plus rows pasted into a tabular already there. The document settles under
 * pdfLaTeX with no error, and the cells' text is on the page as the spreadsheet showed it.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { history } from '@codemirror/commands';
import { EditorState } from '@codemirror/state';
import { afterAll, describe, expect, it } from 'vitest';
import { bundleDoc, openSession, pageText } from './session-driver.ts';
import { editorExtensions } from '../../../editor/src/setup.ts';
import { tablePaste } from '../../../editor/src/assist/paste-table.ts';
import { clipboardTable } from '../../../editor/src/assist/table-read.ts';
import { SOURCES } from '../../../editor/test/assist/table-fixtures.ts';

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-paste-table-'));
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));
const cacheDir = path.join(scratch, 'cache');

const NO_COMPLETION = { labels: () => [], citations: () => [], files: () => [], current: () => null };

/** `doc` with the clipboard `data` pasted at `at`, as the editor pastes it. */
function pasted(doc: string, at: number, data: { html?: string; text?: string }): string {
  const state = EditorState.create({
    doc,
    selection: { anchor: at },
    extensions: [editorExtensions({ wrap: { mode: 'fill', column: 80 }, keymap: 'default', fontSize: 13, completion: NO_COMPLETION }), history()],
  });
  const grid = clipboardTable(data, { minRows: 1 });
  if (!grid) throw new Error('no table on the clipboard');
  const p = tablePaste(state, grid, { plain: data.text ?? '' });
  if ('none' in p) throw new Error(p.none);
  return p.tr.state.doc.toString();
}

describe('tables pasted from a spreadsheet', () => {
  it('typeset under pdfLaTeX with booktabs and multirow, with no error', { timeout: 600_000 }, async () => {
    let doc = '\\documentclass{article}\n\\begin{document}\n\\section{Tables}\n\n\\end{document}\n';
    for (const s of SOURCES) {
      const at = doc.indexOf('\\end{document}');
      doc = pasted(doc, at, s);
      // a paragraph between the floats, at the place the next one goes
      doc = doc.replace('\\end{document}', `\\clearpage\n% ${s.name}\n\\end{document}`);
    }
    // rows pasted into a tabular already in the document
    doc = doc.replace('\\end{document}', '\\begin{tabular}{lr}\n  \\toprule\n  Name & Count \\\\\n  \\midrule\n\n  \\bottomrule\n\\end{tabular}\n\\end{document}');
    doc = pasted(doc, doc.indexOf('\\midrule\n\n') + '\\midrule\n'.length, { text: 'Quill_3\t42\nInk & pot\t7\n' });

    expect(doc).toContain('\\usepackage{booktabs}\n\\usepackage{multirow}\n\\begin{document}');
    expect(doc).toContain('  \\midrule\n  Quill\\_3   & 42 \\\\\n  Ink \\& pot & 7  \\\\\n  \\bottomrule');
    expect(doc.match(/\\begin\{table\}/g)).toHaveLength(SOURCES.length);

    const dir = path.join(scratch, 'p');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'main.tex'), doc);
    const o = await openSession(dir, { cacheDir, engine: 'pdflatex' });
    try {
      expect(o.client.phase).toBe('settled');
      expect(o.client.diagnostics.filter((d) => d.severity === 'error').map((d) => d.message)).toEqual([]);
      const pages = o.client.currentBundles();
      expect(pages.length).toBeGreaterThanOrEqual(SOURCES.length);
      let text = '';
      for (const b of pages) {
        if (b.output.kind !== 'pdf-objects') throw new Error('expected PDF objects');
        const d = bundleDoc(b.output, o.shared);
        text += pageText(d, 0) + '\n';
        d.destroy();
      }
      const flat = text.replace(/\s+/g, ' ');
      // (OT1's underscore is a rule and its tilde and circumflex accents: the text has a space, ˜ and ˆ)
      for (const shown of ['Beta & Gamma', 'Yield (%)', 'R&D site', '50% up on last year', '$12.00', 'T 01', '#C˜2', 'warm-up', 'Totals', 'Neptune', 'alpha 1', 'Quill 3 42', 'Ink & pot 7']) {
        expect(flat, shown).toContain(shown);
      }
      // the special characters come out as themselves
      expect(flat).toContain('& % $ # specials {a} ˜ ˆ \\\\ < > |');
      // merged cells: the heading once, the label once
      expect(flat).toContain('Trial Site First Second North 1.5 2.0 1.75 South');
    } finally {
      o.session.dispose();
    }
  });
});
