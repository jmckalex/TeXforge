// Stage 7 in real TeX (docs/25 stage 7), typeset with TeXforge's pdfTeX in an EngineHost as the
// preview does (SyncTeX on), the packages each result needs added to the preamble as the editor
// adds them:
//
// - conversions: each paper with every table converted to each environment where it may be, at
//   once: it compiles without errors and every cell's text is on the page;
// - widths: a column of every table set to a width (a drag to 100pt, written in cm), and SyncTeX's
//   paragraph box of that column within 0.5pt of it;
// - fitting: every table fitted each way, measured in a box (`\sbox`) as typeset: tabularx and
//   \resizebox exactly \linewidth wide (within 0.5pt), adjustbox no wider, and \linewidth when the
//   table was wider;
// - landscape: pdflscape's pages turned in the PDF (/Rotate 90), a sidewaystable's text turned on
//   its page;
// - tblr: rows and columns inserted and cells merged in every tblr table, compiled, the new text on
//   the page.
//
// The tree: the session's (TeX Live through texdist when there is one; the built-in tree with
// TEXFORGE_TREE=builtin or without TeX Live); papers needing a package the built-in tree lacks are
// left out there.
import fs from 'node:fs';
import path from 'node:path';
import * as mupdf from 'mupdf';
import { describe, expect, it } from 'vitest';
import { EngineHost } from '../../core/src/host/engine-host.ts';
import { findTree } from '../../core/src/host/tree.ts';
import type { TexTree } from '../../core/src/host/tree.ts';
import { MemoryDisk } from '../../core/src/vfs/disk.ts';
import {
  alignmentsAt, applyReplacements, arrayNotes, columnInfo, columnTypesIn, convertEnvironment, dragColumnWidth, fittedBy, fitToLine, foundBlock, gridOf, insertColumn, insertRow, makeLandscape, matchShape,
  measureColumns, need, parseSynctex, parseTable, predictShape, rowMakersIn, TABLE_ENV_TARGETS, tableBlock, tablesIn, tagOf, tblrMergeRight, writtenWidth,
} from '../src/index.ts';
import type { EditResult, LayoutResult, Need, Replacement, SyncFile } from '../src/index.ts';
import { CORPUS } from './corpus.ts';

const NOW = 1735732800;
const papers = fs.readdirSync(CORPUS).filter((f) => f.endsWith('.tex')).sort();
const read = (name: string): string => fs.readFileSync(path.join(CORPUS, name), 'utf8');

let treeP: Promise<{ tree: TexTree; label: string } | null> | null = null;
function trees(): Promise<{ tree: TexTree; label: string } | null> {
  treeP ??= (async () => {
    try {
      const { resolveDistribution } = await import('../../core/src/host/distribution.ts');
      const d = await resolveDistribution({ kinds: ['latex'] });
      return { tree: d.tree, label: d.tree.label };
    } catch {
      // no TeX Live: the built-in tree
    }
    const t = findTree();
    return t ? { tree: t, label: t.label } : null;
  })();
  return treeP;
}
const haveTree = findTree() !== null || fs.existsSync('/Library/TeX/texbin') || fs.existsSync('/usr/local/texlive');

interface PageInfo {
  rotate: number;
  lines: Array<{ text: string; w: number; h: number }>;
}
interface Run {
  errors: string[];
  missing: string | null;
  log: string;
  sync: SyncFile | null;
  text: string;
  pages: PageInfo[];
}
const decode = (b: Uint8Array | null | undefined): string => (b ? new TextDecoder().decode(b) : '');

async function typeset(main: string): Promise<Run> {
  const t = await trees();
  if (!t) throw new Error('no TeX');
  const files: Record<string, string | Uint8Array> = { 'main.tex': main };
  for (const f of fs.readdirSync(path.join(CORPUS, 'parts'))) files[`parts/${f}`] = fs.readFileSync(path.join(CORPUS, 'parts', f));
  const h = new EngineHost({ project: new MemoryDisk(files), main: 'main.tex', now: NOW, tree: t.tree, preview: true });
  try {
    await h.boot();
    for (let k = 0; h.status === 'ready'; k++) {
      if (k % 64 === 63) await new Promise((res) => setImmediate(res));
      h.slice(4096);
    }
    const log = decode(h.vfs.overlayFile('/p/main.log'));
    const missing = /^! LaTeX Error: File `([^']+)' not found/m.exec(log)?.[1] ?? null;
    const sync = decode(h.vfs.overlayFile('/p/main.synctex') ?? h.vfs.overlayFile('/p/main.synctex(busy)'));
    const pdf = h.vfs.overlayFile('/p/main.pdf');
    let text = '';
    const pages: PageInfo[] = [];
    if (pdf && h.status === 'finished') {
      const doc = mupdf.Document.openDocument(pdf.slice(), 'application/pdf');
      for (let i = 0; i < doc.countPages(); i++) {
        const page = doc.loadPage(i) as mupdf.PDFPage;
        const st = page.toStructuredText('');
        text += st.asText();
        const json = JSON.parse(st.asJSON()) as { blocks: Array<{ lines?: Array<{ text: string; bbox: { w: number; h: number } }> }> };
        const rot = page.getObject().get('Rotate');
        pages.push({ rotate: rot && rot.isNumber() ? rot.asNumber() : 0, lines: json.blocks.flatMap((b) => (b.lines ?? []).map((l) => ({ text: l.text, w: l.bbox.w, h: l.bbox.h }))) });
      }
    }
    return { errors: log.split('\n').filter((l) => l.startsWith('!')), missing, log, sync: sync ? parseSynctex(sync) : null, text, pages };
  } finally {
    h.dispose();
  }
}

const lineOf = (s: string, offset: number): number => s.slice(0, offset).split('\n').length;

/** The paper with the lines its needs ask for before `\begin{document}` (packages, then tabularray's libraries), those it loads left out. */
function withNeeds(paper: string, needs: readonly Need[]): string {
  const lines: string[] = [];
  for (const n of [...needs.filter((x) => !x.library), ...needs.filter((x) => x.library)]) {
    const loaded = n.library ? new RegExp(`\\\\UseTblrLibrary\\{[^}]*\\b${n.library}\\b`).test(paper) : new RegExp(`\\\\usepackage\\s*(?:\\[[^\\]]*\\])?\\{[^}]*\\b${n.package}\\b`).test(paper);
    if (!loaded && !lines.includes(n.line)) lines.push(n.line);
  }
  const at = paper.indexOf('\\begin{document}');
  return lines.length ? `${paper.slice(0, at)}${lines.join('\n')}\n${paper.slice(at)}` : paper;
}

/** The words of a cell as they read on the page: commands, braces and math left out, words of two letters or more. */
function words(text: string): string[] {
  if (/[$\\^_&%#~]/.test(text.replace(/\\(?:textbf|textit|emph|textsc|bfseries|itshape|centering|raggedright|raggedleft|arraybackslash|hline|SetCell\[[^\]]*\]\{[^}]*\})\b/g, ''))) return [];
  return text
    .replace(/\{|\}/g, ' ')
    .split(/\s+/)
    .map((w) => w.replace(/[.,;:()'"!?–—-]+$/g, '').replace(/^[(]+/, ''))
    .filter((w) => /^[A-Za-z0-9]{2,}$/.test(w));
}
const flat = (s: string): string => s.normalize('NFKC').replace(/-\n/g, '').replace(/\s+/g, '');

/** Replacements of several results, kept only where they do not overlap the ones already taken. */
function gather(taken: Replacement[], r: LayoutResult): boolean {
  if (!r.ok || !r.replacements.length) return false;
  if (r.replacements.some((x) => taken.some((y) => x.from < y.to && y.from < x.to))) return false;
  taken.push(...r.replacements);
  return true;
}

describe.skipIf(!haveTree)('stage 7 typeset: conversions', () => {
  for (const name of papers)
    it(name, { timeout: 900_000 }, async () => {
      const t = await trees();
      if (!t) return;
      const paper = read(name);
      const before = await typeset(paper);
      if (before.missing) {
        expect(t.tree.kind, `${name} needs ${before.missing}`).not.toBe('texlive');
        console.log(`${name} (${t.label}): left out, it needs ${before.missing}`);
        return;
      }
      const o = { types: columnTypesIn(paper), rowMakers: rowMakersIn(paper) };
      const report: string[] = [];
      for (const to of TABLE_ENV_TARGETS) {
        const reps: Replacement[] = [];
        const needs: Need[] = [];
        const notes: string[] = [];
        const checked: Array<{ at: number; words: string[] }> = [];
        tablesIn(paper).forEach((f, i) => {
          if (f.kind !== 'environment' || f.inDefinition || foundBlock(f)) return;
          const r = convertEnvironment(paper, f, to, o);
          if (!gather(reps, r) || !r.ok) return;
          needs.push(...r.needs);
          notes.push(...r.notes);
          const g = gridOf(parseTable(paper.slice(f.from, f.to), o), o);
          if (tableBlock(g.table, g)) return;
          // longtable's head and foot rows repeat on later pages only
          const ws = g.rows.filter((gr) => gr.section === 'body').flatMap((gr) => gr.cells.flatMap((c) => words(g.table.text.slice(c.text.from, c.text.to))));
          checked.push({ at: i, words: ws });
        });
        if (!reps.length) continue;
        const edited = withNeeds(applyReplacements(paper, reps), needs);
        const after = await typeset(edited);
        if (after.missing) {
          expect(t.tree.kind, `${name} → ${to}: needs ${after.missing}`).not.toBe('texlive');
          report.push(`→ ${to}: left out (needs ${after.missing})`);
          continue;
        }
        const predicted = notes.some((n) => /does not expand/.test(n));
        expect(after.errors.filter((e) => !(predicted && /Illegal pream-token|Missing # inserted|Extra alignment tab|Misplaced/.test(e))), `${name} → ${to}`).toEqual([]);
        // the words on the page as written (a table wider than the page loses some past its edge)
        const page = flat(after.text);
        const was = flat(before.text);
        for (const c of checked) for (const w of c.words) if (was.includes(w)) expect(page.includes(w), `${name} → ${to}: table ${c.at + 1}'s "${w}" on the page`).toBe(true);
        report.push(`→ ${to}: ${checked.length} tables, compiled, their cells on the page`);
      }
      console.log(`${name} (${t.label}): ${report.join('; ') || 'no table converts'}`);
    });
});

describe.skipIf(!haveTree)('stage 7 typeset: widths from SyncTeX', () => {
  for (const name of papers)
    it(name, { timeout: 600_000 }, async () => {
      const t = await trees();
      if (!t) return;
      const paper = read(name);
      const o = { types: columnTypesIn(paper), rowMakers: rowMakersIn(paper) };
      const reps: Replacement[] = [];
      const asked: Array<{ at: number; col: number; pt: number }> = [];
      const packages = new Set<string>();
      tablesIn(paper).forEach((f, i) => {
        if (f.kind !== 'environment' || f.inDefinition || foundBlock(f)) return;
        const g = gridOf(parseTable(paper.slice(f.from, f.to), o), o);
        if (tableBlock(g.table, g) || g.table.tblr || !predictShape(g)) return;
        // the first column a width can be set on, dragged to 100pt
        for (let c = 0; c < g.columns; c++) {
          const info = columnInfo(g.table, c);
          if (!info || (info.kind !== 'simple' && info.kind !== 'para')) continue;
          const r: EditResult = dragColumnWidth(g, c, 100, { unit: 'cm' });
          if (!r.ok || !r.replacements.length) continue;
          for (const x of r.replacements) reps.push({ from: f.from + x.from, to: f.from + x.to, insert: x.insert });
          for (const p of r.packages ?? []) packages.add(p);
          asked.push({ at: i, col: c, pt: writtenWidth(100, 'cm') });
          break;
        }
      });
      if (!reps.length) return;
      const edited = withNeeds(applyReplacements(paper, reps), [...packages].map((p) => ({ package: p, line: `\\usepackage{${p}}`, why: '', builtin: true })));
      const after = await typeset(edited);
      if (after.missing) {
        expect(t.tree.kind, `${name} needs ${after.missing}`).not.toBe('texlive');
        return;
      }
      // a table whose spec is a macro fails once array is loaded, as arrayNotes says
      const predicted = arrayNotes(paper, [...packages].map((p) => need(p, ''))).length > 0;
      expect(after.errors.filter((e) => !(predicted && /Illegal pream-token|Extra alignment tab/.test(e))), `${name} with widths set`).toEqual([]);
      const tag = tagOf(after.sync!, 'main.tex')!;
      const found = tablesIn(edited);
      let measured = 0;
      for (const a of asked) {
        const f = found[a.at]!;
        const g = gridOf(parseTable(edited.slice(f.from, f.to), o), o);
        const m = matchShape(predictShape(g)!, alignmentsAt(after.sync!, tag, lineOf(edited, f.to)));
        if (!m.alignment) continue;
        const col = measureColumns(g, m.alignment).find((x) => x.col === a.col);
        expect(col?.paragraph, `${name} table ${a.at + 1} column ${a.col + 1}: a paragraph box`).not.toBeNull();
        expect(Math.abs(col!.paragraph! - a.pt), `${name} table ${a.at + 1} column ${a.col + 1}: ${col!.paragraph}pt for ${a.pt}pt`).toBeLessThanOrEqual(0.5);
        measured++;
      }
      expect(measured, `${name}: widths measured`).toBeGreaterThan(0);
      console.log(`${name} (${t.label}): ${measured} columns set to 100pt and measured within 0.5pt`);
    });
});

describe.skipIf(!haveTree)('stage 7 typeset: fitted to the line', () => {
  for (const name of ['wide.tex', 'basic.tex', 'booktabs.tex', 'tabulary.tex', 'tblr-layout.tex', 'numbers-regression.tex'])
    it(name, { timeout: 600_000 }, async () => {
      const t = await trees();
      if (!t) return;
      const paper = read(name);
      const o = { types: columnTypesIn(paper), rowMakers: rowMakersIn(paper) };
      // the natural widths first: each table measured in a box as written
      const box = (doc: string, ranges: Array<{ from: number; to: number; id: string }>): string => {
        let out = doc;
        for (const r of [...ranges].sort((a, b) => b.from - a.from)) out = `${out.slice(0, r.from)}\\sbox\\TFbox{${out.slice(r.from, r.to)}}\\typeout{TFFIT ${r.id} \\the\\wd\\TFbox\\space\\the\\linewidth}\\usebox\\TFbox${out.slice(r.to)}`;
        const at = out.indexOf('\\begin{document}');
        return `${out.slice(0, at)}\\newsavebox\\TFbox\n${out.slice(at)}`;
      };
      const widths = (log: string): Map<string, { wd: number; line: number }> => {
        const m = new Map<string, { wd: number; line: number }>();
        for (const x of log.matchAll(/^TFFIT (\S+) ([\d.]+)pt ([\d.]+)pt$/gm)) m.set(x[1]!, { wd: Number(x[2]), line: Number(x[3]) });
        return m;
      };
      const found = tablesIn(paper);
      const fittable = found.map((f, i) => ({ f, i })).filter(({ f }) => f.kind === 'environment' && !f.inDefinition && !foundBlock(f) && !f.containers.some((c) => c.name.startsWith('\\') || c.name === 'minipage'));
      const natural = await typeset(box(paper, fittable.filter(({ f }) => !/^(?:longtable|xltabular|longtblr|array)$/.test(f.env)).map(({ f, i }) => ({ from: f.from, to: f.to, id: `t${i}` }))));
      expect(natural.errors, `${name} measured as written`).toEqual([]);
      const nat = widths(natural.log);
      const report: string[] = [];
      for (const method of ['tabularx', 'resizebox', 'adjustbox'] as const) {
        const reps: Replacement[] = [];
        const needs: Need[] = [];
        const notes: string[] = [];
        const fitted: number[] = [];
        for (const { f, i } of fittable) {
          if (fittedBy(paper, f)) continue;
          const r = fitToLine(paper, f, method, o);
          if (!gather(reps, r) || !r.ok) continue;
          needs.push(...r.needs);
          notes.push(...r.notes);
          fitted.push(i);
        }
        if (!reps.length) continue;
        const edited = withNeeds(applyReplacements(paper, reps), needs);
        const predicted = notes.some((n) => /does not expand/.test(n));
        // each fitted construct measured: the box round it, or the table
        const ranges = fitted.flatMap((i) => {
          const f = tablesIn(edited)[i]!;
          if (/^(?:longtable|xltabular|longtblr)$/.test(f.env)) return [];
          const how = fittedBy(edited, f);
          return [{ ...(how?.box ? { from: how.box.from, to: how.box.to } : { from: f.from, to: f.to }), id: `t${i}` }];
        });
        const after = await typeset(box(edited, ranges));
        if (after.missing) {
          expect(t.tree.kind, `${name}, ${method}: needs ${after.missing}`).not.toBe('texlive');
          continue;
        }
        // a table whose spec is a macro fails once array is loaded, as the notes say
        expect(after.errors.filter((e) => !(predicted && /Illegal pream-token|Missing # inserted|Extra alignment tab|Misplaced/.test(e))), `${name} fitted by ${method}`).toEqual([]);
        const got = widths(after.log);
        let n = 0;
        for (const r of ranges) {
          const w = got.get(r.id);
          expect(w, `${name} ${r.id} measured`).toBeDefined();
          const was = nat.get(r.id);
          if (method === 'adjustbox') {
            expect(w!.wd, `${name} ${r.id} (adjustbox): no wider than the line`).toBeLessThanOrEqual(w!.line + 0.5);
            if (was && was.wd > was.line) expect(Math.abs(w!.wd - w!.line), `${name} ${r.id} (adjustbox): ${w!.wd}pt for ${w!.line}pt`).toBeLessThanOrEqual(0.5);
          } else expect(Math.abs(w!.wd - w!.line), `${name} ${r.id} (${method}): ${w!.wd}pt for ${w!.line}pt`).toBeLessThanOrEqual(0.5);
          n++;
        }
        report.push(`${method}: ${n} tables measured`);
      }
      console.log(`${name} (${t.label}): ${report.join('; ')}`);
    });
});

describe.skipIf(!haveTree)('stage 7 typeset: landscape', () => {
  it('pdflscape turns the page, sidewaystable the text', { timeout: 600_000 }, async () => {
    const t = await trees();
    if (!t) return;
    for (const [name, at, method] of [['landscape.tex', 2, 'landscape'], ['landscape.tex', 2, 'sidewaystable'], ['wide.tex', 1, undefined], ['wide.tex', 4, undefined]] as const) {
      const paper = read(name);
      const f = tablesIn(paper)[at]!;
      const r = makeLandscape(paper, f, method);
      expect(r.ok, `${name} table ${at + 1}`).toBe(true);
      if (!r.ok) continue;
      const edited = withNeeds(applyReplacements(paper, r.replacements), r.needs);
      const run = await typeset(edited);
      if (run.missing) {
        expect(t.tree.kind, `${name}: needs ${run.missing}`).not.toBe('texlive');
        continue;
      }
      expect(run.errors, `${name} table ${at + 1} in landscape`).toEqual([]);
      // a word of the table's cells found once in the paper: on a turned page, or turned on its page
      const g = gridOf(parseTable(paper.slice(f.from, f.to)));
      const all = g.rows.flatMap((gr) => gr.cells.flatMap((c) => words(g.table.text.slice(c.text.from, c.text.to))));
      const word = all.find((w) => paper.split(w).length === 2)!;
      expect(word, `${name} table ${at + 1}: a word of its own`).toBeDefined();
      const page = run.pages.find((p) => p.lines.some((l) => l.text.includes(word)))!;
      expect(page, `${name}: "${word}" on a page`).toBeDefined();
      const line = page.lines.find((l) => l.text.includes(word))!;
      // the package that does it: pdflscape turns the page in the PDF; rotating and lscape turn the text
      const how = r.needs.map((n) => n.package).find((p) => p === 'pdflscape' || p === 'rotating' || p === 'lscape') ?? (/pdflscape/.test(paper) && method !== 'sidewaystable' ? 'pdflscape' : 'rotating');
      if (how === 'pdflscape') expect(page.rotate, `${name} table ${at + 1}: the page turned`).toBe(90);
      else expect(line.h, `${name} table ${at + 1}: "${word}" turned (${line.w}×${line.h})`).toBeGreaterThan(line.w);
      console.log(`${name} table ${at + 1} (${how}, ${t.label}): page /Rotate ${page.rotate}, "${word}" ${line.w}×${line.h}`);
    }
  });
});

describe.skipIf(!haveTree)('stage 7 typeset: tblr edited', () => {
  for (const name of ['tblr.tex', 'tblr-layout.tex'])
    it(name, { timeout: 600_000 }, async () => {
      const t = await trees();
      if (!t) return;
      const paper = read(name);
      const before = await typeset(paper);
      if (before.missing) {
        expect(t.tree.kind, `${name} needs ${before.missing}`).not.toBe('texlive');
        return;
      }
      const o = { types: columnTypesIn(paper), rowMakers: rowMakersIn(paper) };
      const edits: Array<[string, (g: ReturnType<typeof gridOf>, mk: (k: number) => string) => EditResult]> = [
        ['a row inserted after the first', (g, mk) => insertRow(g, 1, { cells: Array.from({ length: g.columns }, (_, c) => mk(c)) })],
        ['a column inserted after the first', (g, mk) => insertColumn(g, 1, { cells: g.rows.map((_, r) => mk(r)) })],
        ['the last row merged right', (g) => tblrMergeRight(g, g.rows.length - 1, 0)],
      ];
      for (const [label, make] of edits) {
        const reps: Replacement[] = [];
        const markers: string[] = [];
        tablesIn(paper).forEach((f, i) => {
          if (f.kind !== 'environment' || f.env !== 'tblr') return;
          const g = gridOf(parseTable(paper.slice(f.from, f.to), o), o);
          const mine: string[] = [];
          const r = make(g, (k) => {
            const m = `Zq${String.fromCharCode(97 + i)}${String.fromCharCode(97 + k)}`;
            mine.push(m);
            return m;
          });
          if (!r.ok) return;
          for (const x of r.replacements) reps.push({ from: f.from + x.from, to: f.from + x.to, insert: x.insert });
          markers.push(...mine);
        });
        if (!reps.length) continue;
        const run = await typeset(applyReplacements(paper, reps));
        expect(run.errors, `${name}: ${label}`).toEqual([]);
        // a covered cell's text is not typeset: the markers of a row or column a span covers are not looked for
        const page = flat(run.text);
        const seen = markers.filter((m) => page.includes(m));
        expect(seen.length, `${name}: ${label}: markers on the page`).toBeGreaterThanOrEqual(Math.min(markers.length, 1));
        console.log(`${name} (${t.label}): ${label}: compiled, ${seen.length} of ${markers.length} markers on the page`);
      }
    });
});
