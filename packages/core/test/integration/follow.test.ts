// Follow (forward search from the cursor) on a list at the top of a page, the shape a tester's
// paper showed: soft-wrapped paragraphs under running heads, a paragraph ending at the foot of one
// page and an enumerate list at the top of the next, items with inline maths, one wrapping, the
// last with a footnote. The line of the first item was the line being read when the page before
// was shipped, and its running head had that line: Follow showed the top of the page before. Each
// item's line ended the item before it, and had the start of that item's typeset lines: Follow
// showed the item before. Each item's line must show the item, in pdfLaTeX and LuaLaTeX.
//
// And in tables with footnotes (2026-12-18): a row with a footnote showed the end of the row
// before it or the footnote's place for the cells after the mark. Each word of the cells, and
// of a longtable's footnote, must be in the place shown; the text of a footnote LaTeX drops in a
// tabular shows its mark's row.
//
// And in macros' arguments over many lines (2026-12-18): inline todo notes made by a macro of
// two arguments. TeX reads an argument whole before typesetting any of it, so all of a note's
// text has the line where the argument ends, and its other lines have no records. Follow took
// the nearest line with records instead, which for the note's first lines was the line of
// `\onehalfspacing` just before it, whose only record is a copy of `\strutbox` made there, used
// by a `\strut` in maths pages later: the preview jumped to that page. Each word of a note must
// show the note, on the word's page, its own typeset line for most.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as mupdf from 'mupdf';
import { afterAll, describe, expect, it } from 'vitest';
import { bundleDoc, openSession } from './session-driver.ts';
import type { Opened } from './session-driver.ts';

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-follow-'));
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));

/** Made-up words, each once; `lead` words in the paragraph before the list (166 puts the list at a page's top). */
function listDoc(lead: number): { tex: string; first: string[] } {
  const C = 'bdgklmnprstvz', V = 'aeiou';
  let n = 0;
  const word = () => {
    let k = n++, w = '';
    for (let s = 0; s < 3 || k > 0; s++) {
      w += C[k % C.length]! + V[Math.floor(k / C.length) % V.length]!;
      k = Math.floor(k / (C.length * V.length));
    }
    return w;
  };
  const words = (k: number) => Array.from({ length: k }, word).join(' ');
  const first: string[] = []; // the first word of each item
  const item = (rest: string) => {
    const w = word();
    first.push(w);
    return `  \\item ${w} ${rest}\n`;
  };
  let t = '\\documentclass[11pt]{article}\n\\usepackage{amssymb}\n\\pagestyle{headings}\n\\lefthyphenmin=62\n\\begin{document}\n';
  t += `\\section{${words(3)}}\n\n`;
  for (let i = 0; i < 4; i++) t += words(120 + 17 * i) + '\n\n';
  t += words(lead) + ' $S$:\n\n\\begin{enumerate}\n';
  t += item(`$A \\wedge S \\equiv T$.`);
  t += item(`$A$ ${words(8)}, ${words(4)} $O$, if $A\\models O$ then $\\models O$ (${words(6)}).`);
  t += item(`$S$ ${words(5)} $T$, ${words(3)} $O$, $S\\models O \\Leftrightarrow T\\models O$.`);
  t += item(`$S$ ${words(5)}.\\footnote{${words(30)}}`);
  t += '\\end{enumerate}\n\n';
  for (let i = 0; i < 3; i++) t += words(120) + '\n\n';
  return { tex: t + '\\end{document}\n', first };
}

/** Where `word` is drawn (page, and [left, top, right, bottom] in points from the top left). */
type Box = [number, number, number, number];

function wordAt(o: Opened, word: string): { page: number; box: Box } | null {
  const bundles = o.client.currentBundles();
  const docs =
    bundles.length > 0
      ? bundles.map((b) => ({ index: b.index, open: () => bundleDoc(b.output, o.shared) }))
      : o.client.current().map((p) => ({ index: p.index, open: () => mupdf.Document.openDocument(p.bytes, 'application/pdf') }));
  for (const d of docs) {
    const doc = d.open();
    try {
      const pg = doc.loadPage(0);
      const hits = (pg.search as (needle: string) => mupdf.Quad[][]).call(pg, word);
      pg.destroy();
      if (hits.length === 0) continue;
      const q = hits[0]![0]!;
      return { page: d.index, box: [Math.min(q[0]!, q[4]!), Math.min(q[1]!, q[3]!), Math.max(q[2]!, q[6]!), Math.max(q[5]!, q[7]!)] };
    } finally {
      doc.destroy();
    }
  }
  return null;
}

/** Made-up words, each once, from `start`. */
function wordsFrom(start: number): (k: number) => string[] {
  const C = 'bdgklmnprstvz', V = 'aeiou';
  let n = start;
  return (k) =>
    Array.from({ length: k }, () => {
      let j = n++, w = '';
      for (let s = 0; s < 3; s++) {
        w += C[j % 13]! + V[Math.floor(j / 13) % 5]!;
        j = Math.floor(j / 65);
      }
      return w;
    });
}

/** A tabular, a threeparttable and a longtable, each with a footnote in a row. */
function tableDoc(): { tex: string; cells: string[]; dropped: Array<[string, string]>; notes: string[] } {
  const w = wordsFrom(0);
  const cells: string[] = []; // words of cells after a footnote, on its line
  const dropped: Array<[string, string]> = []; // a dropped footnote's word, the word before its mark
  const notes: string[] = []; // a longtable's footnote's words
  const row = (spec: 'footnote' | 'tnote' | 'long') => {
    const [a, b, c] = [w(2), w(2), w(2)];
    const after = [...w(2), ...w(3)];
    cells.push(...after);
    let mark = '';
    if (spec === 'tnote') mark = '\\tnote{a}';
    else {
      const note = w(8);
      if (spec === 'footnote') dropped.push([note[3]!, b[1]!]);
      else notes.push(...note.slice(2));
      mark = `\\footnote{${note.join(' ')}}`;
    }
    return `  ${a.join(' ')} & ${b.join(' ')}${mark} ${after.slice(0, 2).join(' ')} & ${after.slice(2).join(' ')} \\\\\n  ${c.join(' ')} & ${w(2).join(' ')} & ${w(2).join(' ')} \\\\\n`;
  };
  let t = '\\documentclass[11pt]{article}\n\\usepackage{longtable,threeparttable}\n\\lefthyphenmin=62\n\\begin{document}\n';
  t += w(90).join(' ') + '\n\n\\begin{table}[h]\n\\centering\n\\begin{tabular}{lll}\n' + row('footnote') + '\\end{tabular}\n\\end{table}\n\n';
  t += w(60).join(' ') + '\n\n\\begin{table}[h]\n\\centering\n\\begin{threeparttable}\n\\begin{tabular}{lll}\n' + row('tnote');
  t += '\\end{tabular}\n\\begin{tablenotes}\n\\item[a] ' + w(6).join(' ') + '\n\\end{tablenotes}\n\\end{threeparttable}\n\\end{table}\n\n';
  t += w(60).join(' ') + '\n\n\\begin{longtable}{p{3.2cm}p{3.6cm}p{3.2cm}}\n' + row('long') + '\\end{longtable}\n\n' + w(60).join(' ') + '\n\n\\end{document}\n';
  return { tex: t, cells, dropped, notes };
}

/** Inline todo notes from a macro of two arguments over many lines, a list of them first, `\onehalfspacing` just before the first, a strut in maths pages later, and a `\parbox` in an `\fbox`. */
function notesDoc(): { tex: string; body: string[]; edit: string; same: string } {
  const w = wordsFrom(5000);
  const body: string[] = []; // the words of the notes' second arguments and of the \parbox, each drawn once
  const lines = (n: number) =>
    Array.from({ length: n }, () => {
      const l = w(11);
      body.push(...l);
      return l.join(' ');
    }).join('\n');
  const para = () => Array.from({ length: 9 }, () => w(11).join(' ')).join('\n') + '\n\n';
  let t = '\\documentclass[12pt]{article}\n\\usepackage{setspace,amsmath}\n\\usepackage[textsize=small]{todonotes}\n';
  t += '\\newcommand{\\rnote}[2]{\\todo[inline, color=green!10, caption={#1}]{\\emph{#1}: #2}}\n\\lefthyphenmin=62\n\\righthyphenmin=62\n\\begin{document}\n\n';
  t += `{\\small\\listoftodos[${w(2).join(' ')}]}\n\\clearpage\n% a comment\n\\onehalfspacing\n\n\n`;
  let edit = '', same = ''; // a word to type in, in the first note's fourth line, and another of that line
  for (let k = 0; k < 5; k++) {
    const text = lines(k === 0 ? 18 : 8 + 2 * k);
    if (k === 0) [edit, same] = [text.split('\n')[3]!.split(' ')[5]!, text.split('\n')[3]!.split(' ')[0]!];
    t += `\\rnote{${w(3).join(' ')}}{${text}}\n\n\\section{${w(2).join(' ')}}\n\n` + para() + para();
    if (k === 3) t += para() + '\\[\n  \\left( \\strut ' + w(1)[0] + ' \\right)\n\\]\n\n';
  }
  t += '\\noindent\\fbox{\\parbox{0.9\\linewidth}{' + lines(5) + '}}\n\n' + para();
  return { tex: t + '\\end{document}\n', body, edit, same };
}

describe('Follow on a list at the top of a page', () => {
  it.each(['pdflatex', 'lualatex'] as const)('%s: each item line shows the item', { timeout: 600_000 }, async (engine) => {
    const dir = path.join(scratch, engine);
    fs.mkdirSync(dir, { recursive: true });
    const { tex, first } = listDoc(166);
    fs.writeFileSync(path.join(dir, 'main.tex'), tex);
    const o = await openSession(dir, { cacheDir: path.join(scratch, 'cache'), engine });
    try {
      expect(o.client.phase).toBe('settled');
      // The shape: the paragraph before the list ends at the foot of a page, the list begins the next.
      const leadWords = tex.split('\n').find((l) => l.endsWith(' $S$:'))!.split(' ');
      const leadEnd = wordAt(o, leadWords[leadWords.length - 2]!)!;
      const item1 = wordAt(o, first[0]!)!;
      expect([item1.page - leadEnd.page, item1.box[1] < 150, leadEnd.box[1] > 600], 'the list is at the top of a page').toEqual([1, true, true]);
      for (const [i, w] of first.entries()) {
        const at = wordAt(o, w)!;
        const offset = Buffer.byteLength(tex.slice(0, tex.indexOf(` ${w} `) + 2));
        const { hits } = await o.request({ type: 'forward', file: 'main.tex', offset, id: 10 + i }, 'forward', 10 + i);
        const h = hits[0];
        const mid = (at.box[1] + at.box[3]) / 2;
        expect({ item: i + 1, page: h?.page, holds: !!h && h.rect[1] - 1 <= mid && mid <= h.rect[3] + 1 }).toEqual({ item: i + 1, page: at.page, holds: true });
      }
    } finally {
      o.session.dispose();
    }
  });
});

describe('Follow in tables with footnotes', () => {
  it.each(['pdflatex', 'lualatex'] as const)('%s: the cells after a footnote, a longtable\'s footnote, a dropped footnote\'s mark', { timeout: 600_000 }, async (engine) => {
    const dir = path.join(scratch, `tables-${engine}`);
    fs.mkdirSync(dir, { recursive: true });
    const { tex, cells, dropped, notes } = tableDoc();
    fs.writeFileSync(path.join(dir, 'main.tex'), tex);
    const o = await openSession(dir, { cacheDir: path.join(scratch, 'cache'), engine });
    try {
      expect(o.client.phase).toBe('settled');
      let id = 100;
      const shows = async (word: string, at: string) => {
        const box = wordAt(o, at)!;
        const offset = Buffer.byteLength(tex.slice(0, tex.indexOf(word) + 3));
        const { hits } = await o.request({ type: 'forward', file: 'main.tex', offset, id }, 'forward', id++);
        const h = hits[0];
        const [x, y] = [(box.box[0] + box.box[2]) / 2, (box.box[1] + box.box[3]) / 2];
        return !!h && h.page === box.page && h.rect[0] - 1 <= x && x <= h.rect[2] + 1 && h.rect[1] - 1 <= y && y <= h.rect[3] + 1;
      };
      const missed: string[] = [];
      for (const c of [...cells, ...notes]) if (!(await shows(c, c))) missed.push(c);
      // (not drawn: LaTeX drops a footnote in a tabular; the place is its mark's row)
      for (const [n, before] of dropped) if (!(await shows(n, before))) missed.push(n);
      expect(missed).toEqual([]);
    } finally {
      o.session.dispose();
    }
  });
});

describe('Follow in a macro\'s argument over many lines', () => {
  it.each(['pdflatex', 'lualatex'] as const)('%s: each word of an inline todo note shows the note, not a strut pages away', { timeout: 600_000 }, async (engine) => {
    const dir = path.join(scratch, `notes-${engine}`);
    fs.mkdirSync(dir, { recursive: true });
    const { tex, body, edit, same } = notesDoc();
    fs.writeFileSync(path.join(dir, 'main.tex'), tex);
    const o = await openSession(dir, { cacheDir: path.join(scratch, 'cache'), engine });
    try {
      expect(o.client.phase).toBe('settled');
      let id = 200, inside = 0;
      const wrong: string[] = [];
      for (const word of body) {
        const at = wordAt(o, word)!;
        const offset = Buffer.byteLength(tex.slice(0, tex.indexOf(word) + 3));
        const { hits } = await o.request({ type: 'forward', file: 'main.tex', offset, id }, 'forward', id++);
        const h = hits[0];
        const [x, y] = [(at.box[0] + at.box[2]) / 2, (at.box[1] + at.box[3]) / 2];
        // on the word's page, at most a typeset line or two away; most inside it
        if (!h || h.page !== at.page || Math.max(h.rect[1] - y, y - h.rect[3]) > 36) wrong.push(`${word}: page ${at.page}, shown ${h ? h.page : 'none'}`);
        else if (h.rect[0] - 1 <= x && x <= h.rect[2] + 1 && h.rect[1] - 1 <= y && y <= h.rect[3] + 1 && h.rect[3] - h.rect[1] < 40) inside++;
      }
      expect(wrong).toEqual([]);
      expect(inside / body.length).toBeGreaterThan(0.8);
      // Following: a letter typed in the first note, with follow on, shows the note's line.
      const from = o.messages.length;
      const offset = tex.indexOf(edit) + 2;
      o.edit('main.tex', offset, offset, 'x');
      o.view('main.tex', offset + 1, true);
      await o.quiet();
      const follows = o.messages.slice(from).filter((m) => m.type === 'forward' && m.id === 0);
      const asked = await o.request({ type: 'forward', file: 'main.tex', offset: offset + 1, id }, 'forward', id++);
      expect(follows.length).toBeGreaterThan(0);
      const got = follows.at(-1)!;
      expect(got.type === 'forward' && got.hits[0]).toEqual(asked.hits[0]);
      expect(asked.hits[0]!.page).toBe(wordAt(o, same)?.page ?? -1);
    } finally {
      o.session.dispose();
    }
  });
});
